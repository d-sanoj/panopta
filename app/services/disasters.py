"""One storm, flood, wildfire, eruption or drought and the area it reached, as GDACS (UN and European Commission) maps it.

The layer gdacs only holds what is going on now, each event as a point. Here is the rest: which event is meant, also years back,
its affected area, and for a storm its whole track with times, how far each strength of wind reached and the forecast cone.
"""

import asyncio
from datetime import UTC, datetime, timedelta
import json
import re
from urllib.parse import urlsplit

import httpx

from app.services import geography
from app.services.feeds.http import FeedError
from app.services.finder import NotFound
from app.services.quakes import period

SEARCH = "https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH"
GEOMETRY = "https://www.gdacs.org/gdacsapi/api/polygons/getgeometry"
KINDS = {"storm": "TC", "flood": "FL", "wildfire": "WF", "volcano": "VO", "drought": "DR"}
NAMES = {code: name for name, code in KINDS.items()}
STAGES = {"TD": "Tropical depression", "TS": "Tropical storm", "HU": "Hurricane or typhoon", "STS": "Severe tropical storm", "TY": "Hurricane or typhoon", "STY": "Super typhoon", "EX": "Extratropical"}
WIND = {"Poly_Green": 60, "Poly_Orange": 90, "Poly_Red": 120}
NEAR_KM = 600  # a storm counts for a country when it came this near, since its event has one point only
FIRST_YEAR = 2004
COUNTRIES = {"United States of America": "United States"}
LEVELS = {"red": 3, "orange": 2, "green": 1}


PAGE, MOST_PAGES = 100, 5


async def _list(client, code, start, end, country=None):
    """Every event of a kind in a time, newest first. GDACS answers with nothing at all when there is none, and with 100 at a time."""
    async def load():
        rows = []
        try:
            for page in range(1, MOST_PAGES + 1):
                body = await client.read(SEARCH, {"eventlist": code, "fromdate": f"{start:%Y-%m-%d}", "todate": f"{end:%Y-%m-%d}", "alertlevel": "Green;Orange;Red", "pagenumber": page, **({"country": country} if country else {})}, timeout=45)
                found = (json.loads(body).get("features") or []) if body.strip() else []
                rows += [one for one in found if (one.get("geometry") or {}).get("type") == "Point" and (one.get("properties") or {}).get("eventid")]
                if len(found) < PAGE:
                    break
            return rows
        except (httpx.HTTPError, ValueError, AttributeError) as error:
            raise FeedError("GDACS did not answer about past disasters. Try again in a moment.") from error
    return await client.cached(("gdacs-list", code, country, f"{start:%Y-%m-%d}", f"{end:%Y-%m-%d}"), 1800, load)


def _words(text):
    return set(re.findall(r"[a-z0-9]+", geography.plain(text or ""))) - {"tropical", "cyclone", "hurricane", "typhoon", "storm", "eruption", "volcano", "flood", "in", "the", "of", "super", "mount", "mt", "wildfire", "drought"}


def _row(event):
    p, kind = event["properties"], NAMES.get(event["properties"].get("eventtype"), "event")
    severity = (p.get("severitydata") or {}).get("severitytext")
    return {"type": "Feature", "geometry": event["geometry"], "properties": {"title": p.get("name") or kind.capitalize(), "subtitle": f"{p.get('alertlevel') or 'No'} alert · {kind}", "url": (p.get("url") or {}).get("report") if isinstance(p.get("url"), dict) else None,
            "Alert level": p.get("alertlevel"), **({"Severity": severity} if severity and not severity.startswith("Magnitude 0") else {}), "Country": p.get("country") or None, "From (UTC)": p.get("fromdate"), "To (UTC)": p.get("todate"),
            "_event_id": f"{p.get('eventtype')}-{p.get('eventid')}-{p.get('episodeid')}"}}


def _weight(event):
    p = event["properties"]
    return LEVELS.get(str(p.get("alertlevel")).lower(), 0), float((p.get("severitydata") or {}).get("severity") or 0), str(p.get("fromdate"))


async def which(client, kind, name=None, place=None, when=None, latest=False):
    """(the event meant, the next likely ones, how it was chosen)."""
    code, now, area, country = KINDS[kind], datetime.now(UTC), None, None
    if place:
        region = await geography.region(client, place)
        area, place = region["geometry"], region["name"]
        country = COUNTRIES.get(place, place) if region.get("kind") == "country" else None  # GDACS can look by country itself
    if when:
        start, end = period(when)
        spans = [[(max(start, datetime(year, 1, 1, tzinfo=UTC)), min(end, datetime(year + 1, 1, 1, tzinfo=UTC), now)) for year in range(max(FIRST_YEAR, start.year), min(end - timedelta(seconds=1), now).year + 1)]]
    else:
        spans = [[(now - timedelta(days=45), now)], [(now - timedelta(days=400), now)], *([[(datetime(year, 1, 1, tzinfo=UTC), datetime(year + 1, 1, 1, tzinfo=UTC)) for year in years] for years in (range(now.year - 6, now.year - 1), range(FIRST_YEAR, now.year - 6))] if name or place else [])]
    wanted, gate = _words(name), asyncio.Semaphore(4)

    async def ask(span):
        async with gate:
            return await _list(client, code, *span, country)
    for step in spans:
        found = {one["properties"]["eventid"]: one for rows in await asyncio.gather(*(ask(span) for span in step if span[1] > span[0])) for one in rows}.values()
        if wanted:
            found = [one for one in found if wanted <= (_words(one["properties"].get("name")) | _words(one["properties"].get("eventname")) | _words(str(one["properties"].get("fromdate"))[:4]))]
        if area:
            far = NEAR_KM if kind == "storm" else 0
            found = found if country else await asyncio.to_thread(lambda rows=tuple(found): [one for one in rows if place.lower() in str(one["properties"].get("country")).lower() or geography.shape_distance_km(area, *one["geometry"]["coordinates"][:2]) <= far])
        newest = latest or not when and not name and step is spans[0]
        found = sorted(found, key=(lambda one: str(one["properties"].get("todate"))) if newest else _weight, reverse=True)
        if found:
            p = found[0]["properties"]
            return p, [_row(one) for one in found[1:6]], f"{'The newest' if newest else 'The most serious'} of {len(found)} found." if len(found) > 1 else "The only one found."
    raise NotFound(f"GDACS has no {kind}{f' called {name}' if name else ''}{f' in or near {place}' if place else ''}{f' in {when}' if when else ''}. Its records begin around {FIRST_YEAR} and hold the more serious ones only.")


def _middle(geometry):
    ring = geometry["coordinates"][0]
    xs, ys = [spot[0] for spot in ring], [spot[1] for spot in ring]
    return round((min(xs) + max(xs)) / 2, 2), round((min(ys) + max(ys)) / 2, 2)


def _track(features, start, known):
    """The places of a storm in order, each with its time, what it was there and whether it had happened yet."""
    stages = {}
    for one in features:
        if one["geometry"]["type"] == "LineString":
            for spot in one["geometry"]["coordinates"]:
                stages.setdefault((round(spot[0], 1), round(spot[1], 1)), str(one["properties"].get("polygonlabel") or ""))
    rows = []
    for one in features:
        label = re.match(r"(\d{1,2})/(\d{1,2}) (\d{1,2}):(\d{2})", str(one["properties"].get("polygonlabel") or ""))
        if not str(one["properties"].get("Class")).startswith("Point_Polygon") or not label:
            continue
        day, month, hour, minute = map(int, label.groups())
        try:
            at = datetime(start.year + (month < start.month - 6), month, day, hour, minute, tzinfo=UTC)
        except ValueError:
            continue
        lon, lat = _middle(one["geometry"])
        stage = min(stages, key=lambda spot: abs(spot[0] - lon) + abs(spot[1] - lat), default=None)
        code = stages.get(stage, "")
        rows.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]}, "properties": {"title": f"{at:%d %b %H:%M} UTC", "Time": at.isoformat(), "Stage": STAGES.get(code, code or "Unknown"), "Forecast": "yes" if known and at > known else "no"}})
    return sorted(rows, key=lambda row: row["properties"]["Time"])


async def about(client, event_id):
    """What GDACS maps of one event, named like TC-1001111-23, each part as rows of its own."""
    code, event, episode = event_id.split("-")
    try:
        body = await client.read(GEOMETRY, {"eventtype": code, "eventid": event, "episodeid": episode}, timeout=45)
        found = json.loads(body) if body.strip() else {}
    except httpx.HTTPStatusError as error:
        if error.response.status_code in (400, 404):
            raise NotFound(f"GDACS has no event {event_id}.") from error
        raise FeedError("GDACS did not answer about this disaster. Try again in a moment.") from error
    except (httpx.HTTPError, ValueError) as error:
        raise FeedError("GDACS did not answer about this disaster. Try again in a moment.") from error
    features = [one for one in found.get("features") or [] if (one.get("geometry") or {}).get("coordinates")]
    middle = next((one for one in features if one["properties"].get("Class") == "Point_Centroid"), None)
    if not middle:
        raise NotFound(f"GDACS has nothing mapped for {event_id}.")
    p, parts, missing = middle["properties"], {}, []
    report = (p.get("url") or {}).get("report") if isinstance(p.get("url"), dict) else None
    row = _row({"geometry": middle["geometry"], "properties": {**p, "eventtype": code, "eventid": event, "episodeid": episode}})
    row["properties"]["url"] = report if report and urlsplit(report).hostname in {"www.gdacs.org", "gdacs.org"} else None
    parts["event"] = [row]
    shapes = lambda *classes: [one for one in features if one["properties"].get("Class") in classes and one["geometry"]["type"] in {"Polygon", "MultiPolygon"}]
    if code == "TC":
        def moment(value):
            try:
                return datetime.fromisoformat(str(value)).replace(tzinfo=UTC)
            except ValueError:
                return None
        start = moment(p.get("fromdate")) or datetime.now(UTC)
        known = moment(next((one["properties"].get("polygondate") for one in features if one["properties"].get("polygondate")), None))
        parts["track"] = _track(features, start, known)
        parts["winds"] = [{"type": "Feature", "geometry": one["geometry"], "properties": {"title": f"Winds above {WIND[one['properties']['Class']]} km/h", "Wind (km/h)": WIND[one["properties"]["Class"]]}} for one in sorted(shapes(*WIND), key=lambda one: WIND[one["properties"]["Class"]])]
        parts["cone"] = [{"type": "Feature", "geometry": one["geometry"], "properties": {"title": "Where its center could go"}} for one in shapes("Poly_Cones")]
        if not parts["winds"]:
            missing.append("How far its winds reached is not mapped.")
    else:
        parts["area"] = [{"type": "Feature", "geometry": one["geometry"], "properties": {"title": f"{'Affected area' if one['properties']['Class'] != 'Poly_Global' else 'Wider area'}, {p.get('name')}", "Kind": "affected" if one["properties"]["Class"] != "Poly_Global" else "wider", "As of (UTC)": one["properties"].get("polygondate")}}
                         for one in shapes("Poly_Affected", "Poly_area", "Poly_Affected_Area", "Poly_Circle", "Poly_Global")]
        if not parts["area"]:
            missing.append("GDACS maps no area for it, only a point. An own circle has to be called an estimate.")
    said = row["properties"]
    return {"event": {"name": said["title"], "kind": NAMES.get(code, code), "alert": said["Alert level"], **({"severity": said["Severity"]} if said.get("Severity") else {}), "country": said["Country"], "from": said["From (UTC)"], "to": said["To (UTC)"], "event_id": event_id,
                      "lon": middle["geometry"]["coordinates"][0], "lat": middle["geometry"]["coordinates"][1]},
            "parts": {name: rows for name, rows in parts.items() if rows}, "missing": missing, "source": "GDACS, the Global Disaster Alert and Coordination System of the UN and the European Commission. Areas are estimates from models and satellites."}
