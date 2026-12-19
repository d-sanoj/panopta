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
from app.models.workspace import DataQuery
from app.services import fields, finder, geography, lookup
from app.services.feeds.geo import finite
from app.services.feeds.http import FeedError
from app.services.fields import field_name  # noqa: F401 - the name other modules know it by

COMPARISONS = {">": operator.gt, "<": operator.lt, ">=": operator.ge, "<=": operator.le}
NAME_FIELDS = {"title", "callsign", "call_sign", "registration", "icao_address", "norad_id", "mmsi", "imo", "flight", "name", "iata", "icao", "code", "event_id", "_observation_id"}
SATELLITES = {"iss": "25544", "international space station": "25544", "space station": "25544", "hubble": "20580", "hubble space telescope": "20580", "tiangong": "48274"}
MAP_ROWS = 5000  # the most rows one map selection draws


def matches(value, rule):
    if value is None:
        return False
    if rule.op in COMPARISONS:
        a, b = finite(value), finite(rule.value)
        return a is not None and b is not None and COMPARISONS[rule.op](a, b)
    if rule.op == "contains":
        return str(rule.value).casefold() in str(value).casefold()
    equal = (finite(value) == rule.value if isinstance(rule.value, float)
             else str(value).casefold() == str(rule.value).casefold())
    return equal if rule.op == "=" else not equal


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


def _located(rows, areas, centres, radius, want_distance, around=None):
    """(mask, distance or None) for every row. Points must be inside; lines and areas must touch."""
    count = len(rows)
    keep, distance = np.ones(count, bool), np.full(count, np.nan)
    kinds = [row.geometry.get("type") for row in rows]
    points = np.array([at for at, kind in enumerate(kinds) if kind == "Point"], dtype=int)
    if len(points):
        spots = np.array([rows[at].geometry["coordinates"][:2] for at in points], dtype=float)
        for area in areas:
            if around:
                gap = geography.edge_distances_km(area, spots[:, 0], spots[:, 1], around)
                keep[points] &= np.isfinite(gap)
                distance[points] = gap
            else:
                keep[points] &= geography.inside(area, spots[:, 0], spots[:, 1])
        if centres and (radius or want_distance):
            chosen = points[keep[points]]
            distance[chosen] = geography.distances_km(spots[keep[points], 0], spots[keep[points], 1], centres)
            if radius:
                keep[chosen] &= distance[chosen] <= radius
    for at, kind in enumerate(kinds):
        if kind == "Point":
            continue
        shape = rows[at].geometry
        if kind not in ("LineString", "MultiLineString", "Polygon", "MultiPolygon"):
            keep[at] = False
            continue
        try:
            if around and areas:
                raise ValueError("Distance from an outline works for points only.")
            keep[at] = all(geography.touches(area, shape) for area in areas)
            if keep[at] and centres and (radius or want_distance):
                distance[at] = min(geography.shape_distance_km(shape, lon, lat) for lon, lat in centres)
                keep[at] = not radius or distance[at] <= radius
        except (ValueError, TypeError, IndexError):
            keep[at] = False  # a malformed outline matches nothing
    return keep, distance


def _off_coast(rows, keep, area, reach, passing, value, order):
    """What the search left out because it lies at sea, up to `reach` km from the outline. Never part of the matches."""
    near = [at for at in np.flatnonzero(~keep) if rows[at].geometry.get("type") == "Point"]
    if near:
        spots = np.array([rows[at].geometry["coordinates"][:2] for at in near], dtype=float)
        close = np.isfinite(geography.edge_distances_km(area, spots[:, 0], spots[:, 1], reach))
        near, spots = [at for at, one in zip(near, close) if one], spots[close]
    if near:
        near = [at for at, country in zip(near, geography.countries_of(spots[:, 0], spots[:, 1])) if not country]
    near, _ = passing(near)
    about = {"within_km": reach, "matched": len(near)}
    ranked = sorted(((number, at) for at in near if value and (number := value(at)) is not None), reverse=order == "desc")
    if ranked:
        about["first"] = {"title": rows[ranked[0][1]].properties.get("title"), "value": ranked[0][0]}
    return about


def analyze(snapshot: LayerSnapshot, query: DataQuery, region=None, off_coast_km=0):
    rows, seen, duplicates = [], set(), 0
    for row in snapshot.features:
        known = fields.identity(row.properties)
        if known and known in seen:
            duplicates += 1  # one aircraft heard by two receivers is one aircraft
            continue
        seen.add(known)
        rows.append(row)
    names = fields.names_of(rows)
    shapes = Counter(row.geometry.get("type") for row in rows)
    areas, centres, scope = _scope(query, _area(region))
    time_field = query.time_field
    if (query.last_hours and not time_field) or time_field == "auto":
        time_field = fields.time_field(rows, names)
        if rows and not time_field:
            raise ValueError("This layer does not say when its observations happened, so it cannot be searched by time.")

    requested = [query.sort, query.measure, query.group_by, time_field, *query.select, *(p.field for p in query.filters)]
    aliases, countries = {}, None
    if query.group_by and field_name(query.group_by) == "country" and not fields.match("country", names) and shapes.get("Point"):
        countries = {}  # worked out from each point's position, once the matches are known
    for name in filter(None, requested):
        if countries is not None and field_name(name) == "country":
            continue
        if not rows or field_name(name) in names or (centres and name == "distance_km"):
            continue
        meant = fields.match(name, names)
        if not meant:
            raise ValueError(f"Unknown field {name}. Available fields: {', '.join(list(names)[:80])}")
        aliases[field_name(name)] = meant

    def column(name):
        key = field_name(name)
        return aliases.get(key, key)

    rules = []
    for rule in query.filters:
        if rule.op in COMPARISONS and finite(rule.value) is None:
            raise ValueError(f"Use a number for {rule.field} {rule.op}.")
        if rule.unit and rows and finite(rule.value) is not None:
            own = "km" if rule.field == "distance_km" else fields.unit_of(names[column(rule.field)])
            rule = rule.model_copy(update={"value": fields.convert(float(rule.value), rule.unit, own), "unit": own})
        rules.append(rule)

    projected = {column(name) for name in query.select}
    shown = {name: key for name, key in names.items() if not projected or name in projected or name == "title" or name in fields.IDENTITIES}
    keep, distance = _located(rows, areas, centres, query.radius_km, "distance_km" in requested or bool(centres and query.sort), query.around_km)
    name_match = None
    if query.name:
        chosen, how, similar = named(rows, query.name)
        name_match = {"name": query.name, "how": how, "similar": similar}
        only = np.zeros(len(rows), bool)
        only[chosen] = True
        keep &= only

    def get(at, name):
        if name == "distance_km" and centres:
            return None if np.isnan(distance[at]) else float(distance[at])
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
        """(rows that pass the filters and the time window, how many had no time)"""
        passed, undated = [], 0
        for at in map(int, candidates):
            if rules and not all(matches(get(at, rule.field), rule) for rule in rules):
                continue
            if time_field:
                stamp = fields.parse_time(get(at, time_field))
                if not stamp:
                    undated += 1
                    continue
                if (since and stamp < since) or (until and stamp > until):
                    continue
            passed.append(at)
        return passed, undated

    found, undated = passing(np.flatnonzero(keep))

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
    expanded = query.map_selection and unlimited
    if expanded and query.sort:
        ordered = ordered + sorted(set(found) - set(ordered))  # nothing is dropped for lacking the measurement; it comes last
    limit = MAP_ROWS if expanded else query.limit
    items, size, raw = [], 0, []
    for at in ordered[query.offset:query.offset + limit]:
        row = rows[at]
        if query.raw:
            raw.append({"type": "Feature", "geometry": row.geometry, "properties": row.properties,
                        **({} if not centres or np.isnan(distance[at]) else {"distance_km": round(float(distance[at]), 3)})})
            continue
        item = {name: row.properties[key] for name, key in shown.items() if key in row.properties}
        if centres and not np.isnan(distance[at]):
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
    if duplicates:
        result["duplicates_removed"] = duplicates
    if query.sort:
        result.update(ranked_by=column(query.sort), order=query.order, rankable=rankable, without_measurement=len(found) - rankable)
    if rules:
        result["applied_filters"] = [{"field": column(r.field) if rows else r.field, "op": r.op, "value": r.value, "unit": r.unit} for r in rules]
    if time_field:
        result["time_window"] = {"field": time_field, "since": since, "until": until, "without_time": undated,
                                 "oldest": min((stamp for row in rows if (stamp := fields.parse_time(row.properties.get(names.get(time_field, time_field))))), default=None)}
    if off_coast_km and region and not (query.around_km or query.radius_km or query.bbox or query.polygon or query.name or query.ids):
        result["off_coast"] = _off_coast(rows, keep, areas[0], off_coast_km, passing, (lambda at: finite(get(at, query.sort))) if query.sort else None, query.order)
    if aliases:
        result["resolved_fields"] = aliases
    if name_match:
        result["name_match"] = name_match
    if countries is not None:
        result["computed_fields"] = {"country": "from each point's position"}
    if areas:
        if region:
            result["region"] = areas[0].label
        if query.outline:
            result["outline"] = areas[0].outline()
    if query.save:
        # The rows "those" will mean: the ones returned when a number was asked for, otherwise every match.
        result["kept"] = [rows[at] for at in (ordered[query.offset:query.offset + limit] if not unlimited else found)]
    if query.measure:
        result["stats"] = dict(field=query.measure, count=len(values), minimum=min(values, default=None), maximum=max(values, default=None),
                               mean=total / len(values) if values else None, total=total if values else None)
    if query.group_by:
        result["groups"] = dict(groups.most_common(30))
        result["group_count"] = len(groups)
    return result


async def answer(client, layer_id, query, *, read, info, results):
    """Run one query: settle the area, read the source or sources, analyze, and say what the sources cover.

    `read(layer_id, lat, lon)` returns a snapshot. `layer_id` may be a dataset several layers make up."""
    lat, lon = query.lat, query.lon
    if query.within:
        snapshot, layer = results.get(query.within)
        if not snapshot:
            raise ValueError("Those results have expired. Run the search again.")
        if layer != layer_id:
            raise ValueError(f"Those results are {layer}, not {layer_id}.")
        region = await boundary(client, query.region) if query.region else None
        result = await asyncio.to_thread(analyze, snapshot, query, region)
        result["coverage"] = {"complete": True, "reason": "", "source_area": "the earlier results", "stale": snapshot.stale,
                              "age_seconds": _age(snapshot)}
        return _keep(result, snapshot, layer_id, results)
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
        areas = [one.coverage for part, one in zip(parts, infos) if part not in missing]
        reason = f"No source covers every sea. These were checked: {'; '.join(areas)}."
        if missing:
            reason += f" Not answering now: {', '.join(info(part).name for part in missing)}."
        result["coverage"] = {"complete": False, "reason": reason, "source_area": "; ".join(areas), "stale": snapshot.stale, "age_seconds": _age(snapshot)}
    if any(one and one.local for one in infos):
        result["source_center"] = {"lat": lat, "lon": lon}
    if not result["coverage"]["complete"]:
        result["partial_coverage"] = True
        result["note"] = f"{result['coverage']['reason']} {snapshot.note}".strip()
    result["sources"] = [source.model_dump() if hasattr(source, "model_dump") else source for part, one in zip(parts, infos) if part not in missing for source in one.sources[:2]]
    return _keep(result, snapshot, layer_id, results)


def _age(snapshot):
    return max(0, round((datetime.now(UTC) - snapshot.fetched_at).total_seconds()))


def _keep(result, snapshot, layer_id, results):
    rows = result.pop("kept", None)
    if rows:
        result["result_id"] = results.save(snapshot.model_copy(update={"features": rows}), layer_id)
    return result


async def _merged(layer_id, parts, infos, read, lat, lon):
    """Several sources of one subject as one snapshot, with the same field names. A source that is down is named, not counted as empty."""
    answers = await asyncio.gather(*(read(part, lat, lon) for part in parts), return_exceptions=True)
    missing = [part for part, one in zip(parts, answers) if isinstance(one, BaseException)]
    good = [(part, one) for part, one in zip(parts, answers) if not isinstance(one, BaseException)]
    if not good:
        raise FeedError(f"None of the {lookup.DATASET_NAMES.get(layer_id, layer_id)} sources answered.")
    same = lookup.SAME_FIELDS.get(layer_id, {})
    rows = [row.model_copy(update={"properties": {**{same.get(key, key): value for key, value in row.properties.items()}, "Source layer": part}})
            for part, one in good for row in one.features]
    first = good[0][1]
    return first.model_copy(update={"features": rows, "fetched_at": min(one.fetched_at for _, one in good),
                                    "stale": any(one.stale for _, one in good), "note": ""}), missing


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
    elif info.local and (region or query.bbox or query.polygon) and not worldwide:
        reason = "Local coverage may be partial across this area."
    elif info.local and not worldwide and len(query.centers) > 1:
        reason = "One local snapshot centered on the first point. Coverage may be partial."
    elif snapshot.stale:
        reason = "The source did not answer, so this is its last good reading."
    if not reason and window and window["since"] and window["oldest"] and not query.until:
        if (window["oldest"] - window["since"]) > (datetime.now(UTC) - window["since"]) / 10:
            reason = f"The source's oldest record is from {window['oldest']:%d %b %H:%M} UTC, so it does not reach back over the whole period."
    return {"complete": not reason, "reason": reason, **source}
