"""One earthquake and everything known about what it did: which one is meant, how hard the ground shook where, the fault
that broke, the towns and people it reached, what people felt and the shocks that followed.

All of it is the U.S. Geological Survey's: its catalog (worldwide, back to 1900) and what it published for that event
(ShakeMap, PAGER, Did You Feel It?). Small or old ones have only some of it, and the answer says what there is not.
"""

import asyncio
from datetime import UTC, datetime, timedelta
import json
import re
from urllib.parse import urlsplit

import httpx

from app.services import geography
from app.services.feeds.geo import json_data
from app.services.feeds.http import FeedError
from app.services.finder import NotFound

CATALOG = "https://earthquake.usgs.gov/fdsnws/event/1/query"
SHAKING = {1: "not felt", 2: "weak", 3: "weak", 4: "light", 5: "moderate", 6: "strong", 7: "very strong", 8: "severe", 9: "violent", 10: "extreme"}
OFF_COAST_KM = 300  # a quake "in Japan" is usually under the sea beside it
MOST_SHOCKS, MOST_CITIES, MOST_FELT = 1000, 500, 1500


def period(when):
    """(start, end) of a year, a month, a day or two of them joined by "to"."""
    said = re.findall(r"(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?", str(when))
    if not said:
        raise ValueError("when must be a year, a month or a day, such as 2023, 2023-02 or 2023-02-06, or two of them such as 2020 to 2023.")

    def edge(parts, last):
        year, month, day = (int(part) if part else None for part in parts)
        start = datetime(year, month or 1, day or 1, tzinfo=UTC)
        if not last:
            return start
        if day:
            return start + timedelta(days=1)
        return datetime(year + (month or 12) // 12, (month or 12) % 12 + 1, 1, tzinfo=UTC)
    try:
        start, end = edge(said[0], False), edge(said[-1], True)
    except ValueError as error:
        raise ValueError(f"There is no such date: {when}.") from error
    if end <= start:
        raise ValueError("when must go from the earlier date to the later one.")
    return start, end


def _row(item):
    """One event as the layer earthquakes has it, so its card and fields are the same."""
    p, place = item["properties"], item["geometry"]["coordinates"]
    when = datetime.fromtimestamp(p["time"] / 1000, UTC).isoformat()
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": place[:2]}, "properties": {
        "title": p.get("place") or "Earthquake", "subtitle": f"M {p.get('mag')} · {when}", "url": p.get("url"), "Magnitude": p.get("mag"), "_observation": "shake", "_observation_id": item.get("id"),
        "Depth (km)": place[2], "Event time": when, **({"Felt reports": p["felt"]} if p.get("felt") else {}), **({"Impact alert": p["alert"]} if p.get("alert") else {})}}


async def _search(client, **asked):
    try:
        found = await json_data(client, CATALOG, {"format": "geojson", "eventtype": "earthquake", **asked})
    except (httpx.HTTPError, ValueError) as error:
        raise FeedError("The USGS earthquake catalog did not answer. Try again in a moment.") from error
    return [one for one in found.get("features") or [] if (one.get("geometry") or {}).get("coordinates") and one["properties"].get("mag") is not None and one["properties"].get("time")]


def _near(area, rows):
    return [one for one in rows if geography.shape_distance_km(area, *one["geometry"]["coordinates"][:2]) <= OFF_COAST_KM]


async def which(client, place=None, spot=None, when=None, minimum=None, latest=False):
    """(the event meant, the next likely ones, how it was chosen). `spot` is (lat, lon, name) for a place without a border."""
    where, area, name = {}, None, "the world"
    if spot:
        where, name = {"latitude": spot[0], "longitude": spot[1], "maxradiuskm": 500}, spot[2]
    elif place:
        region = await geography.region(client, place)
        west, south, east, north = region["bbox"]
        area, name = region["geometry"], region["name"]
        wide = 360 if east < west else 0
        where = {"minlatitude": max(-90, south - 3), "maxlatitude": min(90, north + 3), "minlongitude": max(-360, west - 4), "maxlongitude": min(360, east + wide + 4)}
        if where["maxlongitude"] - where["minlongitude"] >= 360:
            where = {key: value for key, value in where.items() if "latitude" in key}
    now = datetime.now(UTC)
    if when:
        start, end = period(when)
        tries = [(start, end, minimum or 2.5, f"in {when}")]
    else:  # without a time the news is meant; when there was nothing lately, the one everybody remembers
        tries = [(now - timedelta(days=30), now, minimum or 4, "in the last 30 days"), (now - timedelta(days=365), now, minimum or 5, "in the last year"), (datetime(1900, 1, 1, tzinfo=UTC), now, minimum or 6, "since 1900")]
    for start, end, least, said in tries:
        rows = await _search(client, **where, starttime=start.strftime("%Y-%m-%dT%H:%M:%S"), endtime=min(end, now).strftime("%Y-%m-%dT%H:%M:%S"), minmagnitude=least, orderby="time" if latest else "magnitude", limit=400)
        rows = await asyncio.to_thread(_near, area, rows) if area else rows
        if rows:
            return rows[0]["id"], [_row(one) for one in rows[1:6]], f"The {'latest' if latest else 'strongest'} of {len(rows)}{' or more' if len(rows) >= 400 else ''} of magnitude {least} and up {'around' if spot else 'in and near'} {name} {said}."
    raise NotFound(f"The USGS catalog has no earthquake of magnitude {tries[-1][2]} and up in or near {name} {tries[-1][3]}. Try a smaller minimum_magnitude or another time.")


async def _part(client, products, kind, name, most=4_000_000):
    """One file the USGS published for this event, or None."""
    for product in (products.get(kind) or [])[:2]:
        url = ((product.get("contents") or {}).get(name) or {}).get("url") or ""
        parsed = urlsplit(url)
        if parsed.scheme != "https" or parsed.hostname != "earthquake.usgs.gov" or not parsed.path.startswith("/product/"):
            continue
        try:
            return json.loads(await client.read(url, max_bytes=most))
        except (httpx.HTTPError, FeedError, ValueError):
            continue
    return None


def _level(value):
    return SHAKING[min(10, max(1, round(value)))]


def _grid(cover):
    """The shaking as a regular grid, rows from south to north, so code can color or raise it."""
    try:
        x, y = cover["domain"]["axes"]["x"], cover["domain"]["axes"]["y"]
        values = next(iter(cover["ranges"].values()))["values"]
        if x["num"] * y["num"] != len(values) or x["num"] < 2 or y["num"] < 2:
            return None
        rows = [values[at:at + x["num"]] for at in range(0, len(values), x["num"])]
        if y["start"] > y["stop"]:
            rows.reverse()
        return {"west": x["start"], "east": x["stop"], "south": min(y["start"], y["stop"]), "north": max(y["start"], y["stop"]), "width": x["num"], "height": y["num"],
                "values": [None if value is None else round(value, 2) for row in rows for value in row]}
    except (KeyError, TypeError, StopIteration):
        return None


def _shapes(found, kinds, most):
    return [one for one in (found or {}).get("features") or [] if (one.get("geometry") or {}).get("type") in kinds][:most]


def reach_km(magnitude):
    """How far from the start of the break its shocks may lie: about the length of the fault that broke."""
    return round(min(1000, max(25, 10 ** (0.5 * magnitude - 1.6))))


async def about(client, event_id):
    """Everything the USGS published about one event, each part as rows of its own."""
    try:
        event = await json_data(client, CATALOG, {"eventid": event_id, "format": "geojson"})
    except httpx.HTTPStatusError as error:
        if error.response.status_code in (400, 404, 409, 410):
            raise NotFound(f"The USGS catalog has no earthquake with the id {event_id}. Search by place and when instead.") from error
        raise FeedError("The USGS did not answer about this earthquake. Try again in a moment.") from error
    except (httpx.HTTPError, ValueError) as error:
        raise FeedError("The USGS did not answer about this earthquake. Try again in a moment.") from error
    p, (lon, lat, _) = event["properties"], event["geometry"]["coordinates"]
    products, start = p.get("products") or {}, datetime.fromtimestamp(p["time"] / 1000, UTC)
    radius, until = reach_km(p.get("mag") or 5), min(datetime.now(UTC), start + timedelta(days=60))

    async def shocks():
        try:
            return await _search(client, latitude=lat, longitude=lon, maxradiuskm=radius, starttime=(start + timedelta(seconds=1)).strftime("%Y-%m-%dT%H:%M:%S"), endtime=until.strftime("%Y-%m-%dT%H:%M:%S"), minmagnitude=2.5, orderby="magnitude", limit=MOST_SHOCKS)
        except FeedError:
            return None
    after, cover, lines, fault, cities, people, felt = await asyncio.gather(shocks(), _part(client, products, "shakemap", "download/coverage_mmi_low_res.covjson"), _part(client, products, "shakemap", "download/cont_mmi.json"),
        _part(client, products, "shakemap", "download/rupture.json"), _part(client, products, "losspager", "json/cities.json"), _part(client, products, "losspager", "json/exposures.json"), _part(client, products, "dyfi", "dyfi_geo_10km.geojson"))
    quake, title, missing = _row(event), p.get("place") or "this earthquake", []
    quake["properties"].update({key: value for key, value in {"Strongest shaking (MMI)": p.get("mmi"), "Strongest shaking": _level(p["mmi"]) if p.get("mmi") else None, "Tsunami message issued": "yes" if p.get("tsunami") else None}.items() if value is not None})
    parts = {"quake": [quake]}
    grid = _grid(cover) if cover else None
    if grid:
        parts["shaking_field"] = [{"type": "Feature", "geometry": None, "properties": {"title": f"Shaking field of {title}", "Highest (MMI)": max((value for value in grid["values"] if value is not None), default=None), "_grid": grid}}]
    parts["shaking_outlines"] = [{"type": "Feature", "geometry": one["geometry"], "properties": {"title": f"{_level(one['properties']['value']).capitalize()} shaking", "Intensity (MMI)": one["properties"]["value"], "Shaking": _level(one["properties"]["value"]), "USGS color": one["properties"].get("color")}}
                                 for one in _shapes(lines, {"LineString", "MultiLineString"}, 60) if isinstance((one.get("properties") or {}).get("value"), (int, float))]
    parts["fault"] = [{"type": "Feature", "geometry": one["geometry"], "properties": {"title": f"Fault that broke, {title}", "Source": str((fault.get("metadata") or {}).get("reference") or "USGS ShakeMap")[:120]}}
                      for one in _shapes(fault, {"Polygon", "MultiPolygon", "LineString", "MultiLineString"}, 20)]
    towns = sorted((one for one in (cities or {}).get("all_cities") or [] if isinstance(one.get("mmi"), (int, float)) and one["mmi"] >= 3.5), key=lambda one: (-round(one["mmi"]), -(one.get("pop") or 0)))[:MOST_CITIES]
    parts["towns"] = [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [one["lon"], one["lat"]]}, "properties": {"title": one["name"], "Shaking": _level(one["mmi"]), "Intensity (MMI)": round(one["mmi"], 1),
                       **({"Population": one["pop"]} if one.get("pop") else {}), "Country code": one.get("ccode")}} for one in towns]
    parts["aftershocks"] = [_row(one) for one in after or [] if one.get("id") != event.get("id")]
    parts["felt"] = [{"type": "Feature", "geometry": one["geometry"], "properties": {"title": re.sub(r"<[^>]*>", " ", str((one.get("properties") or {}).get("name") or "Felt here")).split(")")[-1].strip()[:80] or "Felt here", "Felt intensity (CDI)": one["properties"].get("cdi"),
                      "Reports": one["properties"].get("nresp"), "Distance (km)": one["properties"].get("dist")}} for one in _shapes(felt, {"Polygon", "MultiPolygon", "Point"}, MOST_FELT)]
    exposed = ((people or {}).get("population_exposure") or {})
    counts = {f"{SHAKING[level]} ({level})": count for level, count in zip(exposed.get("mmi") or [], exposed.get("aggregated_exposure") or [], strict=False) if level in SHAKING and level >= 4 and count}
    if not grid and not parts["shaking_outlines"]:
        missing.append("The USGS published no shaking map for it, so the area it shook was not measured. An own circle has to be called an estimate.")
    if after is None:
        missing.append("The shocks that followed could not be read.")
    return {"event": {"name": title, "magnitude": p.get("mag"), "time": start.isoformat(), "depth_km": event["geometry"]["coordinates"][2], "lon": lon, "lat": lat, **({"strongest_shaking": f"{_level(p['mmi'])} ({round(p['mmi'], 1)} MMI)"} if p.get("mmi") else {}),
                      **({"impact_alert": p["alert"]} if p.get("alert") else {}), **({"felt_reports": p["felt"]} if p.get("felt") else {}), "tsunami_message": bool(p.get("tsunami"))},
            "people_by_shaking": counts, "parts": {name: rows for name, rows in parts.items() if rows},
            "aftershocks_are": f"every shock of magnitude 2.5 and up within {radius} km in the {max(1, (until - start).days)} days after it, strongest first",
            "missing": missing, "source": "U.S. Geological Survey: earthquake catalog, ShakeMap, PAGER and Did You Feel It?. Shaking is an estimate from instruments and reports, on the Modified Mercalli scale from 1 to 10, and may be revised."}
