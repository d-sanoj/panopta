"""Read-only analysis of one cached layer. Never mutate a feature shared with the globe.

Scope, filters and time are applied to the whole snapshot before anything is ranked or cut, so "the five fastest"
are the five fastest there are. Every count in the answer says what it counts: rows examined, rows matched, rows
that have the ranked measurement, rows returned.
"""

import asyncio
from collections import Counter
from datetime import UTC, datetime, timedelta
from difflib import get_close_matches
import json
import operator

import numpy as np

from app.models.layers import LayerSnapshot
from app.models.workspace import AllOf, AnyOf, DataQuery, NoneOf, rules_in
from app.services import computed, fields, finder, geography, lookup, scopes
from app.services.feeds.geo import finite
from app.services.feeds.http import FeedError
from app.services.fields import field_name  # noqa: F401 - the name other modules know it by

COMPARISONS = {">": operator.gt, "<": operator.lt, ">=": operator.ge, "<=": operator.le}
NAME_FIELDS = {"title", "callsign", "call_sign", "registration", "icao_address", "norad_id", "mmsi", "imo", "flight", "name", "iata", "icao", "code", "event_id", "_observation_id"}
SATELLITES = {"iss": "25544", "international space station": "25544", "space station": "25544", "hubble": "20580", "hubble space telescope": "20580", "tiangong": "48274"}
MAP_ROWS = 25_000  # the most rows one map selection draws: about where a drawing of moving things starts to stutter


def _sizes(value, *wanted):
    """What a comparison compares: numbers, or moments when the rule names one ("2026-12-26T18:00Z")."""
    numbers = [finite(one) for one in wanted]
    if None not in numbers:
        return finite(value), *numbers
    return tuple(moment.timestamp() if (moment := fields.parse_time(one)) else None for one in (value, *wanted))


def matches(value, rule):
    """Whether a value passes one rule, or None when the row does not say: unknown is neither yes nor no."""
    if rule.op in ("exists", "missing"):
        return (value not in (None, "")) == (rule.op == "exists")
    if value is None:
        return None
    if rule.op in COMPARISONS:
        a, b = _sizes(value, rule.value)
        return None if a is None or b is None else COMPARISONS[rule.op](a, b)
    if rule.op == "between":
        number, *ends = _sizes(value, *rule.value)
        return None if number is None or None in ends else min(ends) <= number <= max(ends)
    if rule.op == "contains":
        return str(rule.value).casefold() in str(value).casefold()
    if rule.op == "starts":
        return str(value).casefold().startswith(str(rule.value).casefold())
    equal = any(finite(value) == one if isinstance(one, float) else str(value).casefold() == str(one).casefold()
                for one in (rule.value if rule.op == "in" else [rule.value]))
    return equal if rule.op != "!=" else not equal


def holds(rule, get):
    """A nested rule for one row: True, False, or None when a missing measurement leaves it open."""
    if not isinstance(rule, (AnyOf, AllOf, NoneOf)):
        return matches(get(rule.field), rule)
    found = [holds(one, get) for one in (rule.all if isinstance(rule, AllOf) else rule.any if isinstance(rule, AnyOf) else rule.none)]
    if isinstance(rule, AllOf):
        return False if False in found else None if None in found else True
    some = True if True in found else None if None in found else False
    return some if isinstance(rule, AnyOf) or some is None else not some


def _told(rule):
    """A rule as the answer repeats it."""
    for kind in ("any", "all", "none"):
        if hasattr(rule, kind):
            return {kind: [_told(one) for one in getattr(rule, kind)]}
    return {"field": rule.field, "op": rule.op, "value": rule.value, "unit": rule.unit}


def _area(value):
    """An Area, also from the {bbox, geometry, label} form the region route uses."""
    if value is None or isinstance(value, geography.Area):
        return value
    if value.get("geometry"):
        return geography.from_geometry(value["geometry"], value.get("label", "the region"), value.get("kind") or "area")
    return geography.box(*value["bbox"], label=value.get("label", "the region"))


def _names(feature):
    """What one thing is called: its title, call sign, registration and numbers, without spaces or case."""
    found = set()
    for key, value in feature.properties.items():
        if value is not None and (field_name(key) in NAME_FIELDS or key in fields.IDENTITIES.values()):
            found.add(_bare(value))
    return found


def _bare(value):
    return "".join(char for char in str(value).casefold() if char.isalnum())


def named(rows, name):
    """(positions, how, similar): the rows this name means. An exact name or number wins over words in a title."""
    wanted = {_bare(sign) for sign in finder.call_signs(name)} | {_bare(SATELLITES.get(str(name).casefold().strip(), name))}
    exact = [at for at, row in enumerate(rows) if wanted & _names(row)]
    if exact:
        return exact, "exact", []
    words = set(finder.tokens(name))
    titles = [set(finder.tokens(row.properties.get("title") or "")) for row in rows]
    found = [at for at, title in enumerate(titles) if words and words <= title]
    if found:
        return found, "words", []
    close = get_close_matches(str(name).casefold(), [str(row.properties.get("title") or "").casefold() for row in rows], 4, 0.75)
    return [], "none", list(dict.fromkeys(str(row.properties["title"]) for row in rows if str(row.properties.get("title") or "").casefold() in close))[:4]


def _scope(query, region):
    """The areas and circles every match must lie in, and how to say so."""
    areas = [area for area in (
        region, geography.box(*query.bbox) if query.bbox else None,
        geography.from_geometry({"type": "Polygon", "coordinates": [query.polygon]}, "the drawn shape", "drawn shape") if query.polygon else None) if area]
    centres = query.centers or ([(query.lon, query.lat)] if query.lat is not None else [])
    about = {"type": "world"}
    if areas:
        about = {"type": "area", "areas": [area.summary() for area in areas]}
    if query.around_km:
        about["around_km"] = query.around_km
    if query.radius_km:
        about = {**about, "type": "overlap" if areas else "distance", "radius_km": query.radius_km, "centres": len(centres)}
    return areas, centres, about


def _off_coast(rows, keep, area, reach, passing, value, order):
    """What the search left out because it lies at sea, up to `reach` km from the outline. Never part of the matches."""
    near = [at for at in np.flatnonzero(~keep) if rows[at].geometry.get("type") == "Point"]
    if near:
        spots = np.array([rows[at].geometry["coordinates"][:2] for at in near], dtype=float)
        close = np.isfinite(geography.edge_distances_km(area, spots[:, 0], spots[:, 1], reach))
        near, spots = [at for at, one in zip(near, close) if one], spots[close]
    if near:
        near = [at for at, country in zip(near, geography.countries_of(spots[:, 0], spots[:, 1])) if not country]
    near, *_ = passing(near)
    about = {"within_km": reach, "matched": len(near)}
    ranked = sorted(((number, at) for at in near if value and (number := value(at)) is not None), reverse=order == "desc")
    if ranked:
        about["first"] = {"title": rows[ranked[0][1]].properties.get("title"), "value": ranked[0][0]}
    return about


def _unique(features):
    """Every thing once. Of two reports of one aircraft, ship or event the newer one stands."""
    place, rows, again = {}, [], []
    for row in features:
        known = fields.identity(row.properties)
        if known and known in place:
            again.append((place[known], row))
            continue
        if known:
            place[known] = len(rows)
        rows.append(row)
    when = fields.time_field(rows, fields.names_of(rows)) if again else None
    if when:
        key = fields.names_of(rows)[when]
        for at, row in again:
            old, new = fields.parse_time(rows[at].properties.get(key)), fields.parse_time(row.properties.get(key))
            if new and (not old or new > old):
                rows[at] = row
    return rows, len(again)


def analyze(snapshot: LayerSnapshot, query: DataQuery, region=None, off_coast_km=0, parts=()):
    """`parts` are the settled areas (scopes.py) of a question about several areas at once."""
    rows, duplicates = _unique(snapshot.features)
    names = fields.names_of(rows)
    shapes = Counter(row.geometry.get("type") for row in rows)
    areas, centres, scope = _scope(query, _area(region))
    good = [part for part in parts if not part.error]
    measured = bool(centres) or any(part.measured for part in good)
    if parts:
        scope = {"type": "areas", "areas": [part.summary() for part in parts]}
    time_field = query.time_field
    if (query.last_hours and not time_field) or time_field == "auto":
        time_field = fields.time_field(rows, names)
        if rows and not time_field:
            raise ValueError("This layer does not say when its observations happened, so it cannot be searched by time. It holds what is there now: leave last_hours out to search that.")

    wanted_fields = query.fields if query.raw else []
    requested = [query.sort, query.measure, query.group_by, time_field, *query.select, *wanted_fields, *(rule.field for rule in rules_in(query.filters))]
    aliases, countries = {}, None
    if query.group_by and field_name(query.group_by) == "country" and not fields.match("country", names) and shapes.get("Point"):
        countries = {}  # worked out from each point's position, once the matches are known
    worked_out = {}  # fields read off the rows themselves, such as the airline in a call sign
    for name in filter(None, requested):
        if name_of := computed.field(field_name(name), names):
            worked_out[field_name(name)] = name_of
            continue
        if countries is not None and field_name(name) == "country":
            continue
        if not rows or field_name(name) in names or (measured and name == "distance_km"):
            continue
        meant = fields.match(name, names)
        if not meant:
            where = " To search in a country, state or city, name it as an area instead of a filter." if field_name(name) in {"country", "state", "city", "region"} else ""
            raise ValueError(f"Unknown field {name}. Available fields: {', '.join(list(names)[:80])}.{where}")
        aliases[field_name(name)] = meant

    def column(name):
        key = field_name(name)
        return aliases.get(key, key)

    def exact(rule):
        """The rule with its number in the field's own unit, and its name written the way the field writes it."""
        inner = next((kind for kind in ("any", "all", "none") if hasattr(rule, kind)), None)
        if inner:
            return rule.model_copy(update={inner: [exact(one) for one in getattr(rule, inner)]})
        if name := worked_out.get(field_name(rule.field)):
            same = [computed.wanted(name, one) for one in rule.value] if isinstance(rule.value, list) else computed.wanted(name, rule.value)
            return rule.model_copy(update={"value": same, "unit": None, "op": "=" if rule.op in ("contains", "starts") and name == "airline" else rule.op})
        numbers = rule.value if rule.op == "between" else [rule.value]
        if rule.op in (*COMPARISONS, "between") and any(finite(one) is None for one in numbers):
            now = datetime.now(UTC).isoformat(timespec="seconds")
            moments = [now if str(one).strip().lower() == "now" else one for one in numbers]
            if any(fields.parse_time(one) is None for one in moments):
                raise ValueError(f"Use a number for {rule.field} {rule.op}, or for a time a moment such as {now}, or \"now\".")
            return rule.model_copy(update={"value": moments if rule.op == "between" else moments[0], "unit": None})
        if rule.unit and rows and all(finite(one) is not None for one in numbers) and rule.op not in ("exists", "missing"):
            own = "km" if rule.field == "distance_km" else fields.unit_of(names[column(rule.field)])
            turned = [fields.convert(float(one), rule.unit, own) for one in numbers]
            return rule.model_copy(update={"value": turned if rule.op == "between" else turned[0], "unit": own})
        return rule

    rules = [exact(rule) for rule in query.filters]

    projected = {column(name) for name in query.select}
    shown = {name: key for name, key in names.items() if not projected or name in projected or name == "title" or name in fields.IDENTITIES}
    by_distance = "distance_km" in requested or bool(measured and query.sort)
    keep, distance = scopes.located(rows, areas, centres, query.radius_km, by_distance, query.around_km)
    member = None  # which of the areas each row lies in, one line per area
    if good:
        found_in = [scopes.locate(part, rows, by_distance) for part in good]
        member = np.array([mask for mask, _ in found_in], dtype=bool).reshape(len(good), len(rows))
        keep &= member.any(axis=0)
        if any(part.measured for part in good):
            distance = np.fmin.reduce([gap for _, gap in found_in])
    name_match = None
    if query.name:
        chosen, how, similar = named(rows, query.name)
        name_match = {"name": query.name, "how": how, "similar": similar}
        only = np.zeros(len(rows), bool)
        only[chosen] = True
        keep &= only

    def get(at, name):
        if name == "distance_km" and measured:
            return None if np.isnan(distance[at]) else float(distance[at])
        if known := worked_out.get(field_name(name)):
            return computed.value(known, rows[at].properties)
        code = column(name)
        row = rows[at]
        if code in {"lat", "lon"} and names.get(code) in {"Latitude", "Longitude"}:
            return row.geometry["coordinates"][1 if code == "lat" else 0] if row.geometry.get("type") == "Point" else None
        return row.properties.get(names.get(code, code))

    since, until = query.since, query.until
    if query.last_hours:
        until = datetime.now(UTC)
        since = until - timedelta(hours=query.last_hours)
    if query.ids:
        wanted = {str(value).casefold() for value in query.ids}
        keep &= np.array([(fields.identity(row.properties) or ("", ""))[1] in wanted for row in rows], dtype=bool)

    def passing(candidates):
        """(rows that pass the filters and the time window, how many had no time, how many do not say)"""
        passed, undated, silent = [], 0, 0
        for at in map(int, candidates):
            told = [holds(rule, lambda name, at=at: get(at, name)) for rule in rules]
            if False in told or None in told:
                silent += False not in told
                continue
            if time_field:
                stamp = fields.parse_time(get(at, time_field))
                if not stamp:
                    undated += 1
                    continue
                if (since and stamp < since) or (until and stamp > until):
                    continue
            passed.append(at)
        return passed, undated, silent

    found, undated, silent = passing(np.flatnonzero(keep))

    if countries is not None:
        points = [at for at in found if rows[at].geometry.get("type") == "Point"]
        spots = [rows[at].geometry["coordinates"] for at in points]
        countries = dict(zip(points, geography.countries_of([spot[0] for spot in spots], [spot[1] for spot in spots])))
    groups, values = Counter(), []
    for at in found:
        if query.group_by:
            value = get(at, query.group_by) if countries is None else countries.get(at) or "At sea"
            groups["Not reported" if value is None else str(value)[:100]] += 1
        if query.measure and (value := finite(get(at, query.measure))) is not None:
            values.append(value)

    rankable = None
    ordered = found
    if query.sort:
        ranked = [(value, at) for at in found if (value := finite(get(at, query.sort))) is not None]
        rankable = len(ranked)
        # Equal values keep one order however the feed shuffles its rows: by identity, then by title.
        ranked.sort(key=lambda pair: (fields.identity(rows[pair[1]].properties) or ("", ""), str(rows[pair[1]].properties.get("title")), pair[1]))
        ranked.sort(key=lambda pair: pair[0], reverse=query.order == "desc")
        ordered = [at for _, at in ranked]
    unlimited = "limit" not in query.model_fields_set
    all_rows = query.rows_most if query.raw else None  # a query's code reads far more rows than a map can draw
    expanded = (query.map_selection or all_rows) and unlimited
    if expanded and query.sort:
        ordered = ordered + sorted(set(found) - set(ordered))  # nothing is dropped for lacking the measurement; it comes last
    limit = (all_rows or MAP_ROWS) if expanded else query.limit
    if query.limit_each and member is not None:
        # The first few of each area, area by area. One thing in two areas is listed once.
        # The nearest of each is measured from that area's own point, not from whichever point is closer.
        def first(number, line):
            inside = [at for at in ordered if line[at]]
            if query.sort == "distance_km" and good[number].measured:
                inside.sort(key=lambda at: found_in[number][1][at], reverse=query.order == "desc")
            return inside[:limit]
        tops = [first(number, line) for number, line in enumerate(member)]
        chosen = list(dict.fromkeys(at for top in tops for at in top))
    elif member is not None and unlimited and len(ordered) > limit and (expanded or not query.sort):
        chosen = _fair(ordered, member, limit)
    else:
        chosen = ordered[query.offset:query.offset + limit]
    items, size, raw = [], 0, []
    cut = _only(wanted_fields, names, column, worked_out) if wanted_fields else None
    for at in chosen:
        row = rows[at]
        if query.raw:
            raw.append({"type": "Feature", "geometry": row.geometry, "properties": cut(row.properties) if cut else row.properties,
                        **({} if not measured or np.isnan(distance[at]) else {"distance_km": round(float(distance[at]), 3)}),
                        **({} if member is None else {"areas": _in(parts, good, member, at)})})
            continue
        item = {name: row.properties[key] for name, key in shown.items() if key in row.properties}
        if member is not None:
            item["in_areas"] = [parts[one].name for one in _in(parts, good, member, at)]
        if measured and not np.isnan(distance[at]):
            item["distance_km"] = round(float(distance[at]), 3)
        if row.geometry.get("type") == "Point":
            item["lon"], item["lat"] = row.geometry["coordinates"][:2]
        elif query.geometry:
            item["geometry"] = row.geometry
        size += len(json.dumps(item))
        if expanded and items and size > 3_000_000:
            break
        if size > (3_000_000 if expanded else 750000):
            raise ValueError("Selection too large. Reduce limit or query with geometry=false.")
        items.append(item)
    total = sum(values)
    if values and finite(total) is None:
        raise ValueError("These values are too large to summarize.")
    if found and query.sort and not items and not raw and not query.offset:
        raise ValueError("No numeric values to rank. Choose a numeric sort field.")
    result = dict(examined=len(rows), matched=len(found), returned=len(items) or len(raw), offset=query.offset,
                  fields=names, shapes=shapes, skipped_nonpoints=sum(1 for at in np.flatnonzero(~keep) if rows[at].geometry.get("type") != "Point"),
                  limited=not unlimited, scope=scope, items=items, fetched_at=snapshot.fetched_at, stale=snapshot.stale, note=snapshot.note)
    if query.raw:
        result["features"] = raw
    if silent:
        result["without_value"] = silent  # in the area, but the row does not report what a rule asks about
    if parts:
        listed = chosen[:len(items) or len(raw)]
        if query.limit_each:
            result["limit_each"] = True
        result["areas"] = [_one_area(part, None if part.error else member[good.index(part)], found, listed, query, get) for part in parts]
        if member is not None and (shared := int((member[:, found].sum(axis=0) > 1).sum())):
            result["in_several_areas"] = shared
    if duplicates:
        result["duplicates_removed"] = duplicates
    if query.sort:
        result.update(ranked_by=column(query.sort), order=query.order, rankable=rankable, without_measurement=len(found) - rankable)
    if rules:
        result["applied_filters"] = [{**_told(rule), **({"field": column(rule.field)} if rows and hasattr(rule, "field") else {})} for rule in rules]
    if time_field:
        result["time_window"] = {"field": time_field, "since": since, "until": until, "without_time": undated,
                                 "oldest": min((stamp for row in rows if (stamp := fields.parse_time(row.properties.get(names.get(time_field, time_field))))), default=None)}
    if off_coast_km and region and not (query.around_km or query.radius_km or query.bbox or query.polygon or query.name or query.ids):
        result["off_coast"] = _off_coast(rows, keep, areas[0], off_coast_km, passing, (lambda at: finite(get(at, query.sort))) if query.sort else None, query.order)
    if aliases:
        result["resolved_fields"] = aliases
    if name_match:
        result["name_match"] = name_match
    if countries is not None or worked_out:
        result["computed_fields"] = {**({"country": "from each point's position"} if countries is not None else {}),
                                     **{name: computed.FIELDS[name][2] for name in worked_out.values()}}
    if areas:
        if region:
            result["region"] = areas[0].label
        if query.outline:
            result["outline"] = areas[0].outline()
    if query.save:
        # The rows "those" will mean: the ones returned when a number was asked for, otherwise every match.
        keeping = chosen if not unlimited else found
        result["kept"] = [rows[at] for at in keeping]
        for about, part in zip(result.get("areas", []), parts):
            if not part.error:
                line = member[good.index(part)]
                about["kept"] = [rows[at] for at in keeping if line[at]]
    if query.measure:
        result["stats"] = dict(field=query.measure, count=len(values), minimum=min(values, default=None), maximum=max(values, default=None),
                               mean=total / len(values) if values else None, total=total if values else None)
    if query.group_by:
        result["groups"] = dict(groups.most_common(30))
        result["group_count"] = len(groups)
    return result


def _only(wanted, names, column, worked_out):
    """Cuts a row's properties to the wanted fields, so that a long answer stays small. What a row is called, what
    identifies it and the hidden parts a map needs always stay. A field that is worked out is added under its name."""
    keys = {"title", "Source layer", *(names[code] for name in wanted if (code := column(name)) in names), *fields.IDENTITIES.values()}
    made = {name.replace("_", " ").capitalize(): name for name in (worked_out.get(field_name(one)) for one in wanted) if name}

    def cut(properties):
        return {**{key: value for key, value in properties.items() if key in keys or key.startswith("_")},
                **{label: computed.value(name, properties) for label, name in made.items()}}
    return cut


def _in(parts, good, member, at):
    """The numbers of the areas a row lies in, counted over every area asked about, also one that failed."""
    return [parts.index(part) for part, line in zip(good, member) if line[at]]


def _fair(ordered, member, most):
    """Too many rows to draw: every area gives its rows in turn, so none is dropped because another was listed first."""
    queues = [iter([at for at in ordered if line[at]]) for line in member]
    picked = {}
    while queues and len(picked) < most:
        for queue in list(queues):
            at = next((at for at in queue if at not in picked), None)
            if at is None:
                queues.remove(queue)
            elif len(picked) < most:
                picked[at] = True
    return [at for at in ordered if at in picked]


def _one_area(part, line, found, listed, query, get):
    """What one area of several holds. An area that failed has a reason and no count: it is not an empty one."""
    if line is None:
        return {"name": part.name, "error": part.error, "matched": None, "returned": 0}
    mine = [at for at in found if line[at]]
    about = {**part.summary(), "matched": len(mine), "returned": sum(1 for at in listed if line[at]), "frame": part.boxes()}
    if query.sort:
        values = [(value, at) for at in mine if (value := finite(get(at, query.sort))) is not None]
        about["rankable"] = len(values)
        if values:
            value, at = max(values) if query.order == "desc" else min(values)
            about["first"] = {"title": get(at, "title"), "value": value}
    if query.measure and (numbers := [value for at in mine if (value := finite(get(at, query.measure))) is not None]):
        about["stats"] = {"count": len(numbers), "minimum": min(numbers), "maximum": max(numbers), "mean": sum(numbers) / len(numbers)}
    return about


async def answer(client, layer_id, query, *, read, info, results):
    """Run one query: settle the area, read the source or sources, analyze, and say what the sources cover.

    `read(layer_id, lat, lon)` returns a snapshot. `layer_id` may be a dataset several layers make up."""
    lat, lon = query.lat, query.lon
    settled, earlier = await scopes.settle(client, query.areas, results, layer_id) if query.areas else ((), ())
    if query.within or (settled and all(one.saved() for one in settled if not one.error)):
        if query.within:
            snapshot, layer = results.get(query.within)
            if not snapshot:
                raise ValueError("Those results have expired. Run the search again.")
            if layer != layer_id:
                raise ValueError(f"Those results are {layer}, not {layer_id}.")
        else:
            snapshot = _together(earlier)
        region = await boundary(client, query.region) if query.region else None
        result = await asyncio.to_thread(analyze, snapshot, query, region, 0, settled)
        result["coverage"] = _with_failures({"complete": True, "reason": "", "source_area": "the earlier results", "stale": snapshot.stale,
                                             "age_seconds": _age(snapshot)}, settled)
        return _keep(result, snapshot, layer_id, results)
    if query.areas:
        return await _many_areas(client, layer_id, query, settled, earlier, read=read, info=info, results=results)
    # The area is settled before any feed is read: a local feed must be asked about the area, not the view.
    region = await boundary(client, query.region) if query.region else None
    parts = lookup.DATASETS.get(layer_id, (layer_id,))
    infos = [info(part) for part in parts]
    if any(one and one.local for one in infos):
        if query.centers and lat is None:
            lon, lat = query.centers[0]
        elif (region or query.bbox or query.polygon) and not query.radius_km:
            lon, lat = centre_of(region, query)
        if lat is None and layer_id == "flights":
            lat, lon = 0.0, 0.0  # the feed is worldwide; a position only matters when its worldwide source is down
        if lat is not None and abs(lat) > 85:
            raise ValueError("Local feeds support latitudes between -85 and 85.")
    if len(parts) == 1:
        snapshot, missing = await read(parts[0], lat, lon), []
    else:
        snapshot, missing = await _merged(layer_id, parts, infos, read, lat, lon)
    result = await asyncio.to_thread(analyze, snapshot, query, region, lookup.OFF_THE_COAST.get(layer_id, 0))
    if len(parts) == 1:
        result["coverage"] = coverage(infos[0], snapshot, region, query, result.get("time_window"))
    else:
        result["coverage"] = _merged_coverage(layer_id, parts, infos, missing, snapshot)
    if any(one and one.local for one in infos):
        result["source_center"] = {"lat": lat, "lon": lon}
    if not result["coverage"]["complete"]:
        result["partial_coverage"] = True
        result["note"] = f"{result['coverage']['reason']} {snapshot.note}".strip()
    result["sources"] = [source.model_dump() if hasattr(source, "model_dump") else source for part, one in zip(parts, infos) if part not in missing for source in one.sources[:2]]
    return _keep(result, snapshot, layer_id, results)


PATIENCE = 18  # seconds the slower sources of a subject get
MOST_SPOTS = 8  # how many places one question may ask a local feed about


async def _many_areas(client, layer_id, query, settled, earlier, *, read, info, results):
    """One question over several areas: one reading of a worldwide source, or one per area of a local source."""
    sources = lookup.DATASETS.get(layer_id, (layer_id,))
    infos = [info(source) for source in sources]

    async def once(source, spot=(None, None)):
        return await read(source, spot[1], spot[0])

    async def around(source):
        """A local source asked about each area on its own. An area whose reading failed is failed, not empty."""
        spots, owner = [], {}
        for at, one in enumerate(settled):
            for lon, lat in (one.spots() if not one.error else []):
                spot = (round(float(lon), 4), max(-85.0, min(85.0, round(float(lat), 4))))
                owner.setdefault(spot, set()).add(at)
                spots += [spot] if spot not in spots else []
        kept = spots[:MOST_SPOTS]
        answers = await asyncio.gather(*(once(source, spot) for spot in kept), return_exceptions=True)
        for at, one in enumerate(settled):
            tried = [reply for spot, reply in zip(kept, answers) if at in owner[spot]]
            if tried and all(isinstance(reply, BaseException) for reply in tried) and len(sources) == 1:
                one.error = str(tried[0])
        good = [reply for reply in answers if not isinstance(reply, BaseException)]
        if not good:
            raise next((reply for reply in answers if isinstance(reply, BaseException)), FeedError("There is no area to read this source around."))
        said = "Local coverage may be partial across these areas."
        if len(spots) > len(kept):
            said += f" Only {len(kept)} of {len(spots)} places were read."
        return _together(good), said

    async def reading(source, one):
        """(the source's snapshot, why it covers only part of the areas)."""
        if one and one.local and source != "flights":
            return await around(source)
        # The flights feed is worldwide; a position only matters when its worldwide source is down.
        snapshot = await once(source, (0.0, 0.0) if source == "flights" else (None, None))
        if source == "flights" and "orldwide positions are unavailable" in (snapshot.note or ""):
            return (await around(source))[0], "Worldwide aircraft positions are unavailable right now, so only aircraft near the centre of each area were checked."
        return snapshot, ""

    answers = await _in_time([reading(source, one) for source, one in zip(sources, infos)])
    if len(sources) == 1 and isinstance(answers[0], BaseException):
        raise answers[0]
    for one in answers:
        if isinstance(one, BaseException) and not isinstance(one, FeedError):
            raise one
    missing = [source for source, one in zip(sources, answers) if isinstance(one, BaseException)]
    readings = [(source, one[0]) for source, one in zip(sources, answers) if not isinstance(one, BaseException)]
    partial = next((one[1] for one in answers if not isinstance(one, BaseException) and one[1]), "")
    snapshot = _merged_parts(layer_id, readings) if len(sources) > 1 else readings[0][1]
    if earlier:
        snapshot = _together([snapshot, *earlier])
    result = await asyncio.to_thread(analyze, snapshot, query, None, 0, settled)
    if len(sources) > 1:
        about = _merged_coverage(layer_id, sources, infos, missing, snapshot)
    else:
        about = coverage(infos[0], snapshot, None, query, result.get("time_window"))
        if partial:
            about |= {"complete": False, "reason": partial}
    result["coverage"] = _with_failures(about, settled)
    if not result["coverage"]["complete"]:
        result["partial_coverage"] = True
        result["note"] = f"{result['coverage']['reason']} {snapshot.note}".strip()
    result["sources"] = [source.model_dump() if hasattr(source, "model_dump") else source for name, one in zip(sources, infos) if name not in missing for source in one.sources[:2]]
    return _keep(result, snapshot, layer_id, results)


def _merged_coverage(layer_id, parts, infos, missing, snapshot):
    """Whether several sources together speak for the whole subject. One that is down, or a known gap, means they do not."""
    covered = "; ".join(dict.fromkeys(one.coverage for part, one in zip(parts, infos) if part not in missing))
    reason = f"{gap} These were checked: {covered}." if (gap := lookup.DATASET_GAPS.get(layer_id)) else ""
    if missing:
        reason += f" Not answering now: {', '.join(one.name for part, one in zip(parts, infos) if part in missing)}."
    return {"complete": not reason, "reason": reason.strip(), "source_area": covered, "stale": snapshot.stale, "age_seconds": _age(snapshot)}


def _with_failures(about, settled):
    """Coverage that names every area that could not be searched, so the rest is never taken for the whole answer."""
    failed = [f"{one.name} was not searched: {one.error}" for one in settled if one.error]
    return {**about, "complete": False, "reason": " ".join(filter(None, [*failed, about["reason"]]))} if failed else about


def _together(snapshots):
    """Several readings of one source as one. A row without an ID of its own counts once by its title and spot."""
    if len(snapshots) == 1:
        return snapshots[0]
    rows, seen = [], set()
    for snapshot in snapshots:
        for row in snapshot.features:
            if not fields.identity(row.properties):
                key = scopes.row_key(row)
                if key in seen:
                    continue
                seen.add(key)
            rows.append(row)
    return snapshots[0].model_copy(update={"features": rows, "fetched_at": min(one.fetched_at for one in snapshots), "stale": any(one.stale for one in snapshots)})


def _age(snapshot):
    return max(0, round((datetime.now(UTC) - snapshot.fetched_at).total_seconds()))


def _keep(result, snapshot, layer_id, results):
    rows = result.pop("kept", None)
    if rows:
        result["result_id"] = results.save(snapshot.model_copy(update={"features": rows}), layer_id)
    for area in result.get("areas", []):
        # Each area on its own, so "the fastest of those in Japan" and "take Japan away" have something exact to mean.
        if own := area.pop("kept", None):
            area["result_id"] = results.save(snapshot.model_copy(update={"features": own}), layer_id)
    return result


async def _in_time(readings):
    """What each source of one question gave, read at the same time: its answer or its error. Once one has answered, the
    others get PATIENCE seconds in all. One still silent then counts as not answering now, so it cannot hold back the rest;
    its reading goes on and is there for the next question."""
    tasks = [asyncio.ensure_future(one) for one in readings]
    try:
        _, waiting = await asyncio.wait(tasks, timeout=PATIENCE if len(tasks) > 1 else None)
        while waiting and not any(task.done() and not task.exception() for task in tasks):
            _, waiting = await asyncio.wait(waiting, return_when=asyncio.FIRST_COMPLETED)
    except asyncio.CancelledError:
        for task in tasks:
            task.cancel()
        raise
    for task in waiting:
        task.add_done_callback(lambda one: one.cancelled() or one.exception())  # heard, so it is not logged as lost
    return [FeedError("This source is slow to answer right now.") if task in waiting else task.exception() or task.result() for task in tasks]


async def _merged(layer_id, parts, infos, read, lat, lon):
    """Several sources of one subject as one snapshot, with the same field names. A source that is down is named, not counted as empty."""
    answers = await _in_time([read(part, lat, lon) for part in parts])
    missing = [part for part, one in zip(parts, answers) if isinstance(one, BaseException)]
    good = [(part, one) for part, one in zip(parts, answers) if not isinstance(one, BaseException)]
    return _merged_parts(layer_id, good), missing


def _merged_parts(layer_id, good):
    if not good:
        raise FeedError(f"None of the {lookup.DATASET_NAMES.get(layer_id, layer_id)} sources answered.")
    same = lookup.SAME_FIELDS.get(layer_id, {})
    rows = [row.model_copy(update={"properties": {**{same.get(key, key): value for key, value in row.properties.items()}, "Source layer": part}})
            for part, one in good for row in one.features]
    first = good[0][1]
    return first.model_copy(update={"features": rows, "fetched_at": min(one.fetched_at for _, one in good),
                                    "stale": any(one.stale for _, one in good), "note": ""})


async def boundary(client, name):
    """The outline of a named region, or None for the whole world. A place without an outline raises."""
    return await geography.resolve(client, name)


def centre_of(region, query):
    area = _area(region) or _scope(query, None)[0][0]
    lon, lat = area.centre
    return round(lon, 6), max(-85.0, min(85.0, round(lat, 6)))


def coverage(info, snapshot, region, query, window=None):
    """Whether a snapshot can speak for the whole area asked about. Without that, nothing found is not zero."""
    note = snapshot.note or ""
    source = {"source_area": info.coverage, "age_seconds": _age(snapshot), "stale": snapshot.stale}
    reason = ""
    # The flights feed is worldwide except when its worldwide source is down; its note then says so.
    worldwide = info.id == "flights" and "orldwide positions are unavailable" not in note
    if info.id == "flights" and not worldwide:
        reason = "Worldwide aircraft positions are unavailable right now, so only aircraft near the centre of the search were checked."
    elif snapshot.partial:
        reason = f"Only part of this source answered, or it does not cover this place. {note}".strip()
    elif info.local and (region or query.bbox or query.polygon) and not worldwide:
        reason = "Local coverage may be partial across this area."
    elif info.local and not worldwide and len(query.centers) > 1:
        reason = "One local snapshot centered on the first point. Coverage may be partial."
    elif snapshot.stale:
        reason = "The source did not answer, so this is its last good reading."
    elif worldwide and "ive positions near the map center are unavailable" in note and (region or query.bbox or query.polygon or query.centers or query.lat is not None):
        reason = "The live aircraft source did not answer, so these are older worldwide reports moved forward. An aircraft that took off since then is missing."
    if not reason and window and window["since"] and window["oldest"] and not query.until:
        if (window["oldest"] - window["since"]) > (datetime.now(UTC) - window["since"]) / 10:
            reason = f"The source's oldest record is from {window['oldest']:%d %b %H:%M} UTC, so it does not reach back over the whole period."
    return {"complete": not reason, "reason": reason, **source}
