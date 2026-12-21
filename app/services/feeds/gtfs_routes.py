"""Bus routes from operators' own published timetables (GTFS), found through the Mobility Database.

For the view, the smallest keyless, active timetable feeds whose service area holds the map center are
downloaded once (the Mobility Database's hosted latest copy), read in a worker thread and kept on disk as
a compact route file, so later views of the same city answer from disk. Only the shapes a feed itself draws
(shapes.txt) are used; a feed without them has no route lines and is skipped with a note.

Each route carries the operator's own colour, short and long name, and the feed's licence link.
"""

import asyncio
import csv
import gzip
import io
import json
import math
import os
import time
import zipfile
from pathlib import Path

from app.services.feeds.geo import collect, point, shape
from app.services.feeds.http import FeedError
from app.services.feeds.ways import css_color

CATALOG = "https://files.mobilitydatabase.org/feeds_v2.csv"
CACHE = Path(os.environ.get("GTFS_CACHE_DIR") or Path(__file__).resolve().parents[3] / ".cache" / "gtfs")
MAX_ZIP = 160_000_000
KEEP_DAYS = 7
REACH_KM = 1500
VIEW_KM = 18
# GTFS route_type codes that are buses: 3 bus, 11 trolleybus, 700-716 extended bus types, 800 trolleybus.
BUS_TYPES = {3, 11, 800, *range(700, 717)}
SIMPLIFY = 0.00003  # about 3 m: keeps every corner a bus turns, drops the GPS jitter between them
_prepare = asyncio.Semaphore(2)
_pending: dict[str, asyncio.Task] = {}


def _float(value):
    try:
        number = float(value)
        return number if math.isfinite(number) else None
    except (TypeError, ValueError):
        return None


def parse_catalog(text):
    """Keyless, active GTFS schedule feeds with a hosted copy and a service area, from the catalog CSV."""
    feeds = []
    for row in csv.DictReader(io.StringIO(text)):
        if row.get("data_type") != "gtfs" or row.get("status") not in ("", "active"):
            continue
        if row.get("urls.authentication_type") not in ("", "0") or row.get("redirect.id"):
            continue
        url = row.get("urls.latest") or row.get("urls.direct_download")
        box = [_float(row.get(f"location.bounding_box.{edge}")) for edge in
               ("minimum_latitude", "maximum_latitude", "minimum_longitude", "maximum_longitude")]
        if not url or None in box or not url.startswith("https://"):
            continue
        south, north, west, east = box
        feeds.append({"id": row["id"], "provider": row.get("provider") or row.get("name") or row["id"],
                      "name": row.get("name") or "", "url": url, "license": row.get("urls.license") or "",
                      "country": row.get("location.country_code") or "", "box": (west, south, east, north)})
    return feeds


def reach_km(box):
    west, south, east, north = box
    mid = math.cos(math.radians((south + north) / 2))
    return math.hypot((east - west) * 111.32 * mid, (north - south) * 111.32)


def candidates(feeds, lat, lon, limit=3):
    """The feeds whose service area holds the point, smallest area first (a city's own feed before a region's)."""
    pad = .02
    found = [feed for feed in feeds
             if feed["box"][1] - pad <= lat <= feed["box"][3] + pad and feed["box"][0] - pad <= lon <= feed["box"][2] + pad
             and reach_km(feed["box"]) <= REACH_KM]
    return sorted(found, key=lambda feed: reach_km(feed["box"]))[:limit]


async def catalog(client):
    async def load():
        return parse_catalog((await client.read(CATALOG, max_bytes=40_000_000)).decode("utf-8", "replace"))

    return await client.cached(("gtfs-catalog",), 86400, load)


def simplify(points, tolerance=SIMPLIFY):
    """Douglas-Peucker on [lon, lat] points, iteratively (long shapes would recurse too deep)."""
    if len(points) < 3:
        return points
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        first, last = stack.pop()
        (x1, y1), (x2, y2) = points[first], points[last]
        dx, dy = x2 - x1, y2 - y1
        length = math.hypot(dx, dy) or 1e-12
        worst, at = 0.0, None
        for i in range(first + 1, last):
            x, y = points[i]
            distance = abs(dy * x - dx * y + x2 * y1 - y2 * x1) / length
            if distance > worst:
                worst, at = distance, i
        if at is not None and worst > tolerance:
            keep[at] = True
            stack.extend(((first, at), (at, last)))
    return [p for p, kept in zip(points, keep) if kept]


def _rows(archive, name):
    """A GTFS table as dicts, read as it streams (a city's shapes.txt can be hundreds of megabytes)."""
    member = next((info for info in archive.infolist() if info.filename.rsplit("/", 1)[-1] == name), None)
    if member is None:
        return
    with archive.open(member) as raw:
        yield from csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8-sig", errors="replace", newline=""))


def read_feed(path):
    """{"routes": [...], "stops": [...], "note": str} from a GTFS zip, bus routes only."""
    with zipfile.ZipFile(path) as archive:
        routes = {}
        for row in _rows(archive, "routes.txt"):
            try:
                kind = int(float(row.get("route_type") or -1))
            except ValueError:
                continue
            if kind in BUS_TYPES:
                routes[row.get("route_id")] = {
                    "short": (row.get("route_short_name") or "").strip(), "long": (row.get("route_long_name") or "").strip(),
                    "color": css_color(row.get("route_color")), "agency": row.get("agency_id") or "", "shapes": set(),
                }
        all_bus = True
        for row in _rows(archive, "routes.txt"):
            if row.get("route_id") not in routes:
                all_bus = False
                break
        if not routes:
            return {"routes": [], "stops": [], "note": "no bus routes"}
        shape_route = {}
        for row in _rows(archive, "trips.txt"):
            route, shape_id = row.get("route_id"), row.get("shape_id")
            if route in routes and shape_id and shape_id not in shape_route:
                shape_route[shape_id] = route
                routes[route]["shapes"].add(shape_id)
        points = {}
        for row in _rows(archive, "shapes.txt"):
            shape_id = row.get("shape_id")
            if shape_id not in shape_route:
                continue
            lat, lon = _float(row.get("shape_pt_lat")), _float(row.get("shape_pt_lon"))
            seq = _float(row.get("shape_pt_sequence"))
            if lat is None or lon is None or seq is None or not (-90 <= lat <= 90 and -180 <= lon <= 180):
                continue
            points.setdefault(shape_id, []).append((seq, lon, lat))
        if not points:
            return {"routes": [], "stops": [], "note": "no shapes"}
        agencies = {row.get("agency_id") or "": row.get("agency_name") or "" for row in _rows(archive, "agency.txt")}
        out = []
        for route_id, route in routes.items():
            lines, seen = [], set()
            for shape_id in sorted(route["shapes"]):
                if shape_id not in points:
                    continue
                line = simplify([[lon, lat] for _, lon, lat in sorted(points[shape_id])])
                line = [[round(x, 5), round(y, 5)] for x, y in line]
                key = (tuple(line[0]), tuple(line[-1]), len(line))
                if len(line) < 2 or key in seen:
                    continue
                seen.add(key)
                lines.append(line)
            if not lines:
                continue
            xs = [x for line in lines for x, _ in line]
            ys = [y for line in lines for _, y in line]
            out.append({"id": route_id, "short": route["short"], "long": route["long"], "color": route["color"],
                        "agency": agencies.get(route["agency"]) or next(iter(agencies.values()), ""),
                        "box": [min(xs), min(ys), max(xs), max(ys)], "lines": lines[:8]})
        stops = []
        if all_bus:
            for row in _rows(archive, "stops.txt"):
                if (row.get("location_type") or "0") not in ("0", ""):
                    continue
                lat, lon = _float(row.get("stop_lat")), _float(row.get("stop_lon"))
                if lat is not None and lon is not None:
                    stops.append([(row.get("stop_name") or "Stop").strip()[:80], round(lat, 5), round(lon, 5)])
        return {"routes": out, "stops": stops, "note": ""}


async def _download(client, feed, target):
    part = target.with_suffix(".part")
    size = 0
    try:
        async with client.http.stream("GET", feed["url"], timeout=180, follow_redirects=True) as response:
            response.raise_for_status()
            with part.open("wb") as out:
                async for chunk in response.aiter_bytes():
                    size += len(chunk)
                    if size > MAX_ZIP:
                        raise FeedError(f"{feed['provider']}'s timetable is larger than {MAX_ZIP // 1_000_000} MB.")
                    out.write(chunk)
        os.replace(part, target)
    finally:
        part.unlink(missing_ok=True)


async def prepared(client, feed):
    """The feed's route file, downloading and reading the timetable when there is none or it is a week old."""
    CACHE.mkdir(parents=True, exist_ok=True)
    routes_file = CACHE / f"{feed['id']}.routes.json.gz"
    if routes_file.exists() and time.time() - routes_file.stat().st_mtime < KEEP_DAYS * 86400:
        return json.loads(gzip.decompress(routes_file.read_bytes()))
    async with _prepare:
        if routes_file.exists() and time.time() - routes_file.stat().st_mtime < KEEP_DAYS * 86400:
            return json.loads(gzip.decompress(routes_file.read_bytes()))
        archive = CACHE / f"{feed['id']}.zip"
        try:
            await _download(client, feed, archive)
            data = await asyncio.to_thread(read_feed, archive)
        except (OSError, zipfile.BadZipFile, csv.Error) as error:
            if routes_file.exists():
                return json.loads(gzip.decompress(routes_file.read_bytes()))  # keep last week's copy
            raise FeedError(f"{feed['provider']}'s timetable could not be read.") from error
        finally:
            archive.unlink(missing_ok=True)
        tmp = routes_file.with_suffix(".tmp")
        tmp.write_bytes(gzip.compress(json.dumps(data, separators=(",", ":")).encode(), mtime=0))
        os.replace(tmp, routes_file)
        return data


def _task(client, feed):
    task = _pending.get(feed["id"])
    if task is None or task.done():
        task = asyncio.create_task(prepared(client, feed))
        _pending[feed["id"]] = task
    return task


def view_box(lat, lon, km=VIEW_KM):
    dlat = km / 111.32
    dlon = km / (111.32 * max(.05, math.cos(math.radians(lat))))
    return lon - dlon, lat - dlat, lon + dlon, lat + dlat


def overlaps(box, view):
    return not (box[2] < view[0] or box[0] > view[2] or box[3] < view[1] or box[1] > view[3])


async def bus_routes(client, lat, lon):
    feeds = candidates(await catalog(client), lat, lon)
    if not feeds:
        return [], "No open bus timetable in the Mobility Database covers this area."
    tasks = {feed["id"]: _task(client, feed) for feed in feeds}
    # A first visit downloads the timetables; wait a while, then answer with what is ready.
    await asyncio.wait([asyncio.shield(task) for task in tasks.values()], timeout=100)
    view = view_box(lat, lon)
    features, used, waiting, failed = [], [], [], []
    for feed in feeds:
        task = tasks[feed["id"]]
        if not task.done():
            waiting.append(feed["provider"])
            continue
        if task.exception():
            failed.append(feed["provider"])
            continue
        data = task.result()
        shown = 0
        for route in data["routes"]:
            if not overlaps(route["box"], view):
                continue
            title = " · ".join(filter(None, (route["short"], route["long"]))) or "Bus route"
            features.append(shape({"type": "MultiLineString", "coordinates": route["lines"]}, title,
                                  " · ".join(filter(None, ("Bus route", route["agency"] or feed["provider"]))),
                                  url=feed["license"] or "https://mobilitydatabase.org/", _draw="bus", _tint=route["color"],
                                  _ref=route["short"] or None,
                                  **{"Route": route["short"] or None, "Name": route["long"] or None, "Operator": route["agency"] or feed["provider"],
                                     "Timetable": f"{feed['provider']} (Mobility Database {feed['id']})", "Licence": feed["license"] or None}))
            shown += 1
        stops = [stop for stop in data["stops"] if view[1] <= stop[1] <= view[3] and view[0] <= stop[2] <= view[2]]
        for name, s_lat, s_lon in stops[:2500]:
            features.append(point(s_lon, s_lat, name, f"Bus stop · {feed['provider']}", _draw="stop"))
        if shown:
            used.append(feed["provider"])
    note = f"Bus routes from the published timetables of {', '.join(used)}." if used else "No bus route lines in the open timetables here."
    if waiting:
        note += f" Still downloading {', '.join(waiting)}'s timetable; more routes appear on the next refresh."
    if failed:
        note += f" {', '.join(failed)}'s timetable could not be read."
    return collect(features), note
