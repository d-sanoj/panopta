"""The real outline of one thing on the map: the fence of an airport, the wall of a dam, the border of a country.

A dot says where something is, not what is there. When one is selected, the globe lights up its true shape. Countries,
states and natural areas come from the bundled Natural Earth pack, at once and offline; places from Nominatim; airports,
dams, power plants, bases, ports, stations and buildings from OpenStreetMap through Overpass, asked for one spot only.
"""

import asyncio
import json
import math

import numpy as np

from app.services import geography
from app.services.feeds.http import FeedError
from app.services.feeds.world import overpass

KEEP = 30 * 86400
MOST_POINTS = 4000  # what a highlight needs; the coast of Norway has far more
PATIENCE = 40  # seconds for all mirrors together: the mark on the ground is shown meanwhile
_gate = asyncio.Semaphore(2)  # the public Overpass servers allow a couple of queries at a time per address

# kind: (tags that make one, how far from the dot it may lie in metres, whether the whole is wanted or the innermost part)
SITES = {
    "airport": (('["aeroway"~"^(aerodrome|heliport|airstrip)$"]',), 3000, True),
    "dam": (('["waterway"="dam"]', '["man_made"="dam"]'), 1500, True),
    "power": (('["power"="plant"]',), 1500, True),
    "datacenter": (('["telecom"="data_center"]', '["building"="data_center"]', '["man_made"="data_center"]'), 300, True),
    "military": (('["landuse"="military"]', '["military"~"^(airfield|base|naval_base|barracks|range|training_area)$"]'), 1500, True),
    "port": (('["industrial"="port"]', '["landuse"="port"]', '["landuse"="harbour"]', '["harbour"="yes"]'), 2000, True),
    "station": (('["railway"="station"]', '["public_transport"="station"]', '["building"="train_station"]'), 250, True),
    "launch": (('["aeroway"~"^(launchpad|spaceport)$"]', '["man_made"="launch_pad"]'), 1500, False),
    "historic": (('["historic"]',), 200, False),
    "building": (('["building"]',), 25, False),
}
KINDS = (*SITES, "country", "place")
# Places that carry the name of a bundled area but are not it: New York City lies inside New York State.
SETTLEMENTS = {"city", "town", "village", "hamlet", "suburb", "neighbourhood", "address", "street"}
NOTHING = {"geometry": None}


def _metres(ring, lat, lon):
    """The ring in metres around a point, with the longitudes on the point's side of the date line."""
    ring = np.asarray(ring, dtype=float)
    return np.column_stack([((ring[:, 0] - lon + 180) % 360 - 180) * 111320 * math.cos(math.radians(lat)), (ring[:, 1] - lat) * 110570])


def _around(ring):
    """Whether a ring in metres goes around the origin."""
    x, y = ring[:, 0], ring[:, 1]
    nx, ny = np.roll(x, -1), np.roll(y, -1)
    crossing = (y > 0) != (ny > 0)
    with np.errstate(divide="ignore", invalid="ignore"):
        at = x - y * (nx - x) / (ny - y)
    return bool(np.count_nonzero(crossing & (at > 0)) % 2)


def _distance(line):
    """Metres from the origin to a line in metres."""
    if len(line) < 2:
        return float(np.hypot(*line[0])) if len(line) else math.inf
    a, step = line[:-1], np.diff(line, axis=0)
    length = np.maximum((step ** 2).sum(axis=1), 1e-9)
    along = np.clip(-(a * step).sum(axis=1) / length, 0, 1)
    return float(np.hypot(*(a + step * along[:, None]).T).min())


def _area(ring):
    x, y = ring[:, 0], ring[:, 1]
    return abs(float(np.dot(x, np.roll(y, -1)) - np.dot(np.roll(x, -1), y))) / 2


def join(ways):
    """The closed rings that pieces of an outline make when put end to end, whichever way round each one runs."""
    left = [list(way) for way in ways if len(way) > 1]
    rings = []
    while left:
        ring = left.pop()
        while ring[0] != ring[-1]:
            at = next((i for i, way in enumerate(left) if ring[-1] in (way[0], way[-1])), None)
            if at is None:
                break  # a piece is missing: half an outline would be a wrong one
            way = left.pop(at)
            ring.extend((way if way[0] == ring[-1] else way[::-1])[1:])
        if ring[0] == ring[-1] and len(ring) > 3:
            rings.append(ring)
    return rings


def _points(geometry):
    return [(p["lon"], p["lat"]) for p in geometry or [] if isinstance(p, dict) and "lon" in p and "lat" in p]


def shape_of(element):
    """The GeoJSON shape of an Overpass element answered with `out geom`, or None when it has no whole one."""
    if element.get("type") == "way":
        line = _points(element.get("geometry"))
        if len(line) > 3 and line[0] == line[-1]:
            return {"type": "Polygon", "coordinates": [line]}
        return {"type": "LineString", "coordinates": line} if len(line) > 1 else None
    members = [m for m in element.get("members") or [] if isinstance(m, dict) and m.get("type") == "way"]
    outer = join([_points(m.get("geometry")) for m in members if m.get("role") != "inner"])
    if not outer:
        return None
    parts = [[ring] for ring in outer]
    for hole in join([_points(m.get("geometry")) for m in members if m.get("role") == "inner"]):
        lon, lat = hole[0]
        owner = next((part for part in parts if _around(_metres(part[0], lat, lon))), None)
        if owner:
            owner.append(hole)
    return {"type": "MultiPolygon", "coordinates": parts}


def _parts(geometry):
    kind, coordinates = geometry["type"], geometry["coordinates"]
    return [[coordinates]] if kind == "LineString" else [coordinates] if kind == "Polygon" else coordinates


def _light(geometry, most=MOST_POINTS):
    """The shape with at most about `most` points. Small rings keep all of theirs."""
    count = sum(len(ring) for part in _parts(geometry) for ring in part)
    step = math.ceil(count / most)

    def thin(ring):
        kept = ring if step < 2 or len(ring) <= 12 * step else [*ring[:-1:step], ring[-1]]
        return [[round(float(lon), 6), round(float(lat), 6)] for lon, lat, *_ in kept]

    if geometry["type"] == "LineString":
        return {"type": "LineString", "coordinates": thin(geometry["coordinates"])}
    parts = [[thin(ring) for ring in part] for part in _parts(geometry)]
    return {"type": geometry["type"], "coordinates": parts[0] if geometry["type"] == "Polygon" else parts}


def answer(geometry, name, kind, lat, lon, source, url=None):
    """What the globe draws, and `view`: the box to fly to. That is the part under the dot, or the largest one, so that
    France is framed as France and not together with Guiana and Réunion."""
    parts = _parts(geometry)
    local = [_metres(part[0], lat, lon) for part in parts]
    main = next((at for at, ring in enumerate(local) if _around(ring)), None)
    if main is None:
        main = max(range(len(parts)), key=lambda at: _area(local[at]))
    ring = np.asarray([point[:2] for point in parts[main][0]], dtype=float)
    west, east = float(ring[:, 0].min()), float(ring[:, 0].max())
    wrap = lambda value: (value + 180) % 360 - 180 if abs(value) > 180 else value  # noqa: E731
    return {"geometry": _light(geometry), "name": name, "kind": kind, "source": source, "url": url,
            "view": [round(wrap(west), 6), round(float(ring[:, 1].min()), 6), round(wrap(east), 6), round(float(ring[:, 1].max()), 6)]}


def _words(text):
    return {word for word in geography.plain(str(text or "")).split() if len(word) > 3}


def choose(elements, kind, lat, lon, name):
    """The element a dot stands for: one that carries its name, then one around it, then the nearest."""
    wanted, whole = _words(name), SITES[kind][2]
    best = None
    for element in elements:
        geometry = shape_of(element) if isinstance(element, dict) else None
        if not geometry:
            continue
        tags = element.get("tags") or {}
        rings = [_metres(part[0], lat, lon) for part in _parts(geometry)]
        closed = geometry["type"] != "LineString"
        away = 0 if closed and any(map(_around, rings)) else min(map(_distance, rings))
        size = sum(map(_area, rings)) if closed else 0
        named = len(wanted & _words(" ".join(str(tags.get(key) or "") for key in ("name", "name:en", "official_name", "alt_name", "short_name"))))
        rank = (-named, round(away / 50), -size if whole else size)
        if best is None or rank < best[0]:
            best = (rank, element, geometry)
    return best and best[1:]


async def _site(client, kind, lat, lon, name):
    tags, reach, _ = SITES[kind]
    spot = f"{lat:.5f},{lon:.5f}"
    asked = "".join(f"way(pivot.a){tag};rel(pivot.a){tag};way(around:{reach},{spot}){tag};rel(around:{reach},{spot}){tag};" for tag in tags)
    try:
        async with _gate, asyncio.timeout(PATIENCE):
            payload = await overpass(client, f"[out:json][timeout:20];is_in({spot})->.a;({asked});out geom 20;")
    except TimeoutError as error:
        raise FeedError("OpenStreetMap's public query servers are busy. Try again in a minute.") from error
    found = choose(payload["elements"], kind, lat, lon, name)
    if not found:
        return NOTHING
    element, geometry = found
    return answer(geometry, (element.get("tags") or {}).get("name") or name, kind, lat, lon, "OpenStreetMap",
                  f"https://www.openstreetmap.org/{element.get('type')}/{element.get('id')}")


def _bundled(area, lat, lon):
    return answer(area.geometry, area.label.split(",")[0], area.kind, lat, lon, "Natural Earth")


def _country(lat, lon, name):
    """The country a dot stands for: by its name first, as the middle of an island state often lies at sea."""
    area, _ = geography.find(name) if geography.plain(name) else (None, ())
    if area and area.kind == "country":
        return _bundled(area, lat, lon)
    at = [np.asarray([lon], dtype=float), np.asarray([lat], dtype=float)]
    area = next((area for area in geography._countries() if geography.inside(area, *at)[0]), None)
    return _bundled(area, lat, lon) if area else NOTHING


async def _place(client, lat, lon, name, what):
    if geography.plain(name) and what not in SETTLEMENTS:
        area, _ = await asyncio.to_thread(geography.find, name)
        if area and geography.inside(area, np.asarray([lon], dtype=float), np.asarray([lat], dtype=float))[0]:
            return _bundled(area, lat, lon)
    if not name:
        return NOTHING
    # Only what lies around the spot: a name alone would also find its namesakes elsewhere.
    half = 0.3
    params = {"q": name, "format": "jsonv2", "polygon_geojson": 1, "polygon_threshold": 0.0003, "limit": 6, "accept-language": "en", "bounded": 1,
              "viewbox": f"{max(-180, lon - half):.4f},{min(90, lat + half):.4f},{min(180, lon + half):.4f},{max(-90, lat - half):.4f}"}
    rows = json.loads(await client.nominatim_search(params, max_bytes=8_000_000))
    for row in rows if isinstance(rows, list) else []:
        geometry = row.get("geojson") if isinstance(row, dict) else None
        if not isinstance(geometry, dict) or geometry.get("type") not in ("Polygon", "MultiPolygon"):
            continue
        rings = [_metres(part[0], lat, lon) for part in _parts(geometry)]
        if any(map(_around, rings)) or min(map(_distance, rings)) < 300:
            return answer(geometry, row.get("name") or name, row.get("addresstype") or row.get("type") or "place", lat, lon, "OpenStreetMap",
                          f"https://www.openstreetmap.org/{row.get('osm_type')}/{row.get('osm_id')}")
    return NOTHING


async def outline(client, kind, lat, lon, name="", what=""):
    """The outline of the thing at a spot, or `{"geometry": None}` when none is mapped."""
    lat, lon, name = round(lat, 5), round(lon, 5), " ".join(name.split())[:100]
    if kind == "country":
        return await asyncio.to_thread(_country, lat, lon, name)

    async def load():
        return await (_place(client, lat, lon, name, what) if kind == "place" else _site(client, kind, lat, lon, name))

    return await client.cached(("outline", kind, lat, lon, name.casefold(), what), KEEP, load)
