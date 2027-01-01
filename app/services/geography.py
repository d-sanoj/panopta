"""Named areas and exact membership: which observations lie in a country, a state, a circle, a box or a drawn shape.

Countries, states, natural areas and seas come from a bundled Natural Earth pack (scripts/build_boundaries.py), so
"Texas" always means the same outline, offline and at once. Cities, parks and anything else come from OpenStreetMap
(regions.py). A place without an outline is refused: a box or a circle around it would be a different question.
"""

from dataclasses import dataclass, field
from difflib import get_close_matches
from functools import lru_cache
import gzip
import json
from pathlib import Path
import re
import unicodedata

import numpy as np
from pyproj import Geod

from app.services import regions
from app.services.feeds.http import FeedError

PACK = Path(__file__).resolve().parent.parent / "data" / "boundaries.json.gz"
GEOD = Geod(ellps="WGS84")
EDGE = 1e-9  # degrees, about 0.1 mm: a point on the outline is inside
CHUNK = 2_000_000  # point x edge pairs tested at once, to bound memory
WORLD = {"world", "worldwide", "global", "globe", "earth", "the world", "whole world", "everywhere"}
# Everyday names that are neither the official name nor a code in the pack.
COMMON_NAMES = {"usa": "united states of america", "us": "united states of america", "america": "united states of america",
                "uk": "united kingdom", "britain": "united kingdom", "great britain": "united kingdom", "uae": "united arab emirates",
                "holland": "netherlands", "czech republic": "czechia", "ivory coast": "cote d ivoire", "burma": "myanmar",
                "dc": "district of columbia", "washington dc": "district of columbia", "mediterranean": "mediterranean sea"}
_GROUPS = {"country": 0, "state": 1, "natural": 2, "water": 3}


class AreaError(ValueError):
    """The named area cannot be used as asked. `choices` are areas it might be."""

    def __init__(self, message, choices=()):
        super().__init__(message)
        self.choices = list(choices)


@dataclass(frozen=True, eq=False)
class Area:
    label: str
    kind: str
    parts: list  # one list per polygon: the outer ring, then its holes, as (n, 2) arrays with unwrapped longitudes
    source: str = "The request"
    detail: str = ""
    alternatives: tuple = ()
    shares_city: bool = False  # a city elsewhere, or inside it, has the same name
    boxes: list = field(default_factory=list)  # one (west, south, east, north) per polygon, west may be below -180

    def __post_init__(self):
        if not self.boxes:
            self.boxes.extend((*ring.min(axis=0), *ring.max(axis=0)) for ring, *_ in self.parts)

    @property
    def bbox(self):
        """West, south, east, north in -180..180; west is greater than east when the area crosses the date line."""
        south, north = min(b[1] for b in self.boxes), max(b[3] for b in self.boxes)
        spans = sorted((_wrap(b[0]), b[2] - b[0]) for b in self.boxes)
        # The widest empty stretch of longitude is the outside, so Fiji spans 5 degrees and not 360.
        reach, gap, start = spans[0][0] + spans[0][1], -1.0, spans[0][0]
        for west, width in [*spans[1:], (spans[0][0] + 360, spans[0][1])]:
            if west - reach > gap:
                gap, start, end = west - reach, west, reach
            reach = max(reach, west + width)
        if gap <= 0:
            return (-180.0, float(south), 180.0, float(north))
        return (round(_wrap(start), 6), float(south), round(_wrap(end, top=True), 6), float(north))

    @property
    def centre(self):
        west, south, east, north = self.bbox
        east += 360 if west > east else 0
        return _wrap((west + east) / 2), (south + north) / 2

    @property
    def geometry(self):
        return {"type": "MultiPolygon", "coordinates": [[[*map(list, ring.round(5).tolist()), ring[0].round(5).tolist()] for ring in part]
                                                        for part in self.parts]}

    def outline(self, most=3000):
        """A light outline to draw: the largest parts, thinned out. Never used to decide what is inside."""
        order = sorted(range(len(self.parts)), key=lambda at: -(self.boxes[at][2] - self.boxes[at][0]) * (self.boxes[at][3] - self.boxes[at][1]))[:60]
        step = max(1, round(sum(len(self.parts[at][0]) for at in order) / most + 0.49))
        rings = [self.parts[at][0][::step if len(self.parts[at][0]) > 12 * step else 1] for at in order]
        return {"type": "MultiPolygon", "coordinates": [[[*ring.round(3).tolist(), ring[0].round(3).tolist()]] for ring in rings]}

    def summary(self):
        return {"name": self.label, "kind": self.kind, "source": self.source, "detail": self.detail,
                "bbox": [round(v, 4) for v in self.bbox], "could_also_be": list(self.alternatives)}


def _wrap(lon, top=False):
    lon = (float(lon) + 180) % 360 - 180
    return 180.0 if top and lon == -180 else lon


def _ring(points):
    """An open ring whose longitudes run on past 180 instead of jumping, so a date-line crossing stays one shape."""
    ring = np.asarray([point[:2] for point in points], dtype=float)
    if ring.ndim != 2 or len(ring) < 3 or not np.isfinite(ring).all():
        raise AreaError("An area needs at least three points.")
    steps = np.diff(ring[:, 0])
    # A pole-spanning ring steps exactly 360 along the map's edge on purpose; leave those alone.
    jumps = np.where((np.abs(steps) > 180) & (np.abs(steps) < 360 - EDGE), -np.sign(steps) * 360, 0)
    ring[1:, 0] += np.cumsum(jumps)
    return ring[:-1] if len(ring) > 3 and np.allclose(ring[0], ring[-1], atol=EDGE) else ring


def from_geometry(geometry, label, kind="area", **about):
    if geometry.get("type") not in ("Polygon", "MultiPolygon"):
        raise AreaError("An area must be a polygon.")
    polygons = [geometry["coordinates"]] if geometry["type"] == "Polygon" else geometry["coordinates"]
    return Area(label, kind, [[_ring(ring) for ring in rings if len(ring) >= 3] for rings in polygons if rings], **about)


def box(west, south, east, north, label="the box"):
    east += 360 if west > east else 0
    ring = np.array([(west, south), (east, south), (east, north), (west, north)], dtype=float)
    return Area(label, "box", [[ring]])


# --- Membership ------------------------------------------------------------------------------------

def _in_ring(ring, x, y):
    """Even-odd test of many points against one ring; a point on an edge counts as inside."""
    nxt = np.roll(ring, -1, axis=0)
    inside, edge = np.zeros(len(x), bool), np.zeros(len(x), bool)
    for at in range(0, len(x), max(1, CHUNK // len(ring))):
        chosen = slice(at, at + max(1, CHUNK // len(ring)))
        px, py = x[chosen, None], y[chosen, None]
        x1, y1, x2, y2 = ring[:, 0], ring[:, 1], nxt[:, 0], nxt[:, 1]
        crossing = (y1 > py) != (y2 > py)
        with np.errstate(divide="ignore", invalid="ignore"):
            cut = (x2 - x1) * (py - y1) / (y2 - y1) + x1
        inside[chosen] = (np.count_nonzero(crossing & (px < cut), axis=1) % 2) == 1
        dx, dy = x2 - x1, y2 - y1
        length = dx * dx + dy * dy
        t = np.clip(np.divide((px - x1) * dx + (py - y1) * dy, length, out=np.zeros(np.broadcast_shapes(px.shape, dx.shape)), where=length > 0), 0, 1)
        edge[chosen] = ((px - x1 - t * dx) ** 2 + (py - y1 - t * dy) ** 2 <= EDGE ** 2).any(axis=1)
    return inside, edge


def inside(area, lons, lats):
    """A mask of the points in the area: in an outer ring and not in one of its holes. Edges belong to the area."""
    lons, lats = np.asarray(lons, dtype=float), np.asarray(lats, dtype=float)
    found = np.zeros(len(lons), bool)
    for rings, (west, south, east, north) in zip(area.parts, area.boxes):
        for shift in (0, 360, -360):
            x = lons + shift
            near = np.flatnonzero(~found & (x >= west - EDGE) & (x <= east + EDGE) & (lats >= south - EDGE) & (lats <= north + EDGE))
            if not len(near):
                continue
            px, py = x[near], lats[near]
            within, edge = _in_ring(rings[0], px, py)
            keep = within | edge
            for hole in rings[1:]:
                hole_within, hole_edge = _in_ring(hole, px, py)
                keep &= ~hole_within | hole_edge
            found[near[keep]] = True
    return found


def distances_km(lons, lats, centres):
    """Distance on the WGS84 ellipsoid from each point to its nearest centre, given as (lon, lat) pairs."""
    lons, lats = np.asarray(lons, dtype=float), np.asarray(lats, dtype=float)
    best = np.full(len(lons), np.inf)
    if len(lons):
        for lon, lat in centres:
            _, _, metres = GEOD.inv(np.full(len(lons), lon), np.full(len(lons), lat), lons, lats)
            best = np.minimum(best, np.asarray(metres) / 1000)
    return best


def edge_distances_km(area, lons, lats, most):
    """Distance from each point to the area, 0 inside it. Points further than `most` km read as infinity.

    The nearest spot on the outline is found on a flat map centred on each point; the distance to it is geodesic."""
    lons, lats = np.asarray(lons, dtype=float), np.asarray(lats, dtype=float)
    within = inside(area, lons, lats)
    best = np.where(within, 0.0, np.inf)
    reach = most / 110.0
    for rings, (west, south, east, north) in zip(area.parts, area.boxes):
        ring = rings[0]
        step = np.roll(ring, -1, axis=0) - ring
        for shift in (0, 360, -360):
            x = lons + shift
            wide = reach / np.maximum(0.02, np.cos(np.radians(np.minimum(89, np.abs(lats) + reach))))
            near = np.flatnonzero(~within & (x >= west - wide) & (x <= east + wide) & (lats >= south - reach) & (lats <= north + reach))
            size = max(1, CHUNK // (4 * len(ring)))
            for at in range(0, len(near), size):
                chosen = near[at:at + size]
                px, py = x[chosen, None], lats[chosen, None]
                scale = np.maximum(0.01, np.cos(np.radians(py)))
                ax, ay, dx, dy = (ring[:, 0] - px) * scale, ring[:, 1] - py, step[:, 0] * scale, step[:, 1]
                length = dx * dx + dy * dy
                t = np.clip(np.divide(-(ax * dx + ay * dy), length, out=np.zeros_like(ax), where=length > 0), 0, 1)
                pick = np.argmin((ax + t * dx) ** 2 + (ay + t * dy) ** 2, axis=1)
                part = t[np.arange(len(chosen)), pick]
                spot = ring[pick] + part[:, None] * step[pick]
                _, _, metres = GEOD.inv(lons[chosen], lats[chosen], spot[:, 0], spot[:, 1])
                best[chosen] = np.minimum(best[chosen], np.asarray(metres) / 1000)
    return np.where(best <= most, best, np.inf)


def _lines(geometry):
    """(points, closed) for each line or ring of a geometry."""
    kind, value = geometry.get("type"), geometry.get("coordinates") or []
    if kind == "LineString":
        return [(value, False)]
    if kind == "MultiLineString":
        return [(line, False) for line in value]
    if kind == "Polygon":
        return [(ring, True) for ring in value]
    return [(ring, True) for rings in value for ring in rings] if kind == "MultiPolygon" else []


def _cross(a, b, c, d):
    """Whether any segment a-b crosses any segment c-d (arrays of points)."""
    def side(p, q, r):
        return (q[..., 0] - p[..., 0]) * (r[..., 1] - p[..., 1]) - (q[..., 1] - p[..., 1]) * (r[..., 0] - p[..., 0])
    a, b = a[:, None], b[:, None]
    return bool(((side(a, b, c) * side(a, b, d) <= 0) & (side(c, d, a) * side(c, d, b) <= 0)
                 & (np.minimum(a[..., 0], b[..., 0]) <= np.maximum(c[..., 0], d[..., 0])) & (np.maximum(a[..., 0], b[..., 0]) >= np.minimum(c[..., 0], d[..., 0]))
                 & (np.minimum(a[..., 1], b[..., 1]) <= np.maximum(c[..., 1], d[..., 1])) & (np.maximum(a[..., 1], b[..., 1]) >= np.minimum(c[..., 1], d[..., 1]))).any())


def touches(area, geometry):
    """Whether a line or polygon meets the area at all: a vertex inside, an edge crossing, or the area within it."""
    lines = [(_unwrapped(points), closed) for points, closed in _lines(geometry) if len(points) >= 2]
    if any(inside(area, line[:, 0], line[:, 1]).any() for line, _ in lines):
        return True
    for line, closed in lines:
        path = np.vstack([line, line[:1]]) if closed else line
        for rings, (west, south, east, north) in zip(area.parts, area.boxes):
            for shift in (0, 360, -360):
                a = path[:-1] + (shift, 0)
                b = path[1:] + (shift, 0)
                near = ((np.maximum(a[:, 0], b[:, 0]) >= west) & (np.minimum(a[:, 0], b[:, 0]) <= east)
                        & (np.maximum(a[:, 1], b[:, 1]) >= south) & (np.minimum(a[:, 1], b[:, 1]) <= north))
                if near.any() and any(_cross(a[near][at:at + 200], b[near][at:at + 200], ring, np.roll(ring, -1, axis=0))
                                      for ring in rings for at in range(0, int(near.sum()), 200)):
                    return True
    if geometry.get("type") in ("Polygon", "MultiPolygon"):
        around = from_geometry(geometry, "")
        return any(bool(inside(around, rings[0][:1, 0], rings[0][:1, 1])[0]) for rings in area.parts)
    return False


def _unwrapped(points):
    line = np.asarray([point[:2] for point in points], dtype=float)
    steps = np.diff(line[:, 0])
    line[1:, 0] += np.cumsum(np.where(np.abs(steps) > 180, -np.sign(steps) * 360, 0))
    return line


def shape_distance_km(geometry, lon, lat):
    """Nearest distance from a point to a line or polygon, 0 inside it. Edges are straight on a local flat map."""
    if geometry.get("type") in ("Polygon", "MultiPolygon") and inside(from_geometry(geometry, ""), [lon], [lat])[0]:
        return 0.0
    best = np.inf
    for points, closed in _lines(geometry):
        if len(points) < 2:
            continue
        line = _unwrapped(points)
        line = np.vstack([line, line[:1]]) if closed else line
        x = ((line[:, 0] - lon + 180) % 360 - 180) if np.ptp(line[:, 0]) < 180 else line[:, 0] - lon
        flat = np.column_stack([x * max(0.01, np.cos(np.radians(lat))), line[:, 1] - lat])
        a, d = flat[:-1], np.diff(flat, axis=0)
        length = (d * d).sum(axis=1)
        t = np.clip(np.divide(-(a * d).sum(axis=1), length, out=np.zeros(len(a)), where=length > 0), 0, 1)
        nearest = line[:-1] + t[:, None] * np.diff(line, axis=0)
        pick = int(np.argmin(((a + t[:, None] * d) ** 2).sum(axis=1)))
        _, _, metres = GEOD.inv(lon, lat, _wrap(nearest[pick, 0]), nearest[pick, 1])
        best = min(best, metres / 1000)
    return float(best)


# --- Names -----------------------------------------------------------------------------------------

def plain(name):
    """A name without accents, case, punctuation or a leading "the"."""
    text = unicodedata.normalize("NFKD", str(name)).encode("ascii", "ignore").decode() or str(name)
    text = re.sub(r"[\W_]+", " ", text.casefold()).strip()
    return text[4:] if text.startswith("the ") else text


@lru_cache(maxsize=1)
def _pack():
    """The bundled areas and an index from every plain name to the areas that carry it, best known first."""
    rows = json.loads(gzip.decompress(PACK.read_bytes()))["areas"]
    index = {}
    for at, row in enumerate(rows):
        for name in {plain(n) for n in (row["n"], *row.get("a", []))} | ({row["i"].casefold()} if row["g"] == "country" and row.get("i") else set()):
            if name:
                index.setdefault(name, []).append(at)
    for found in index.values():
        # A name that is the area's own beats one that is only an abbreviation or an old name.
        found.sort(key=lambda at: (_GROUPS[rows[at]["g"]], rows[at].get("r", 5)))
    return rows, index


@lru_cache(maxsize=256)
def _area(at):
    row = _pack()[0][at]
    parts = []
    for rings in row["p"]:
        parts.append([np.cumsum(np.asarray(ring, dtype=float).reshape(-1, 2), axis=0) / 1000 for ring in rings])
    coarse = "Outer edge only, so islands and lakes within it count." if row["g"] in ("natural", "water") else "Outline accurate to about 1 to 2 km; islands under about 20 km² are not in it."
    return parts, coarse


def _called(row):
    where = row.get("c")
    return f"{row['n']}, {where}" if row["g"] == "state" and where else row["n"]


def _kind(row):
    return {"country": "country", "state": str(row["k"]).lower()}.get(row["g"], str(row["k"]).lower())


def find(name, said=""):
    """(area, other meanings) from the bundled pack, or (None, names spelled like it).

    `said` is how the person put it: "the state of Georgia" is the state, though Georgia alone is the country."""
    rows, index = _pack()
    pieces = [piece for piece in (plain(part) for part in str(name).split(",")) if piece]
    if not pieces:
        raise AreaError("Which area?")
    first = COMMON_NAMES.get(pieces[0], pieces[0])
    found = index.get(first, [])
    if len(pieces) > 1:
        # "Georgia, USA" and "Punjab, Pakistan": the rest of the name must hold the area.
        owners = {rows[at]["n"] for piece in pieces[1:] for at in index.get(COMMON_NAMES.get(piece, piece), []) if rows[at]["g"] == "country"}
        found = [at for at in found if rows[at].get("c") in owners and rows[at]["g"] != "country"]
    if not found:
        return None, get_close_matches(first, index, 4, 0.8)
    if said and len(found) > 1:
        kinds = set(plain(said).split())
        found = sorted(found, key=lambda at: _kind(rows[at]) not in kinds)
    best = found[0]
    parts, detail = _area(best)
    others = [_called(rows[at]) + ("" if rows[at]["g"] in ("country", "state") else f" ({_kind(rows[at])})") for at in found[1:6] if at != best]
    if rows[best].get("b") and rows[best]["g"] == "state":
        others.append(f"the city or place called {rows[best]['n']}")
    return Area(_called(rows[best]), _kind(rows[best]), parts, "Natural Earth", detail, tuple(dict.fromkeys(others)),
                bool(rows[best].get("b") or (rows[best]["g"] == "state" and len(pieces) == 1 and rows[best].get("r", 9) > 7))), []


def well_known(name):
    """The area's name when `name` is exactly a country, or a state or natural area that maps label early."""
    rows, index = _pack()
    name = plain(name)
    at = next(iter(index.get(COMMON_NAMES.get(name, name), [])), None)
    if at is not None and (rows[at]["g"] == "country" or (rows[at]["g"] == "state" and rows[at].get("r", 9) <= 4)):
        return _called(rows[at])
    return None


@lru_cache(maxsize=1)
def _countries():
    return [Area(_called(row), "country", _area(at)[0]) for at, row in enumerate(_pack()[0]) if row["g"] == "country"]


def country_outlines():
    """(three-letter code, name, parts) of each country, its parts as in Area."""
    return [(row["i"], row["n"], _area(at)[0]) for at, row in enumerate(_pack()[0]) if row["g"] == "country" and row.get("i")]


def countries_at():
    """(name, other names, latitude, longitude, size in km) of each country's largest part."""
    out = []
    for at, row in enumerate(_pack()[0]):
        if row["g"] != "country":
            continue
        def size(ring):
            x, y = (ring[:, 0] - ring[0, 0]) * np.cos(np.radians(ring[:, 1].mean())), ring[:, 1] - ring[0, 1]
            return abs(np.dot(x, np.roll(y, -1)) - np.dot(np.roll(x, -1), y))
        ring = max((part[0] for part in _area(at)[0]), key=size)
        west, east, south, north = ring[:, 0].min(), ring[:, 0].max(), ring[:, 1].min(), ring[:, 1].max()
        lat, lon = float(south + north) / 2, float(west + east) / 2
        out.append((row["n"], row.get("a", []), lat, (lon + 180) % 360 - 180,
                    111 * float(max(north - south, (east - west) * np.cos(np.radians(lat))))))
    return out


def countries_of(lons, lats):
    """The country each point lies in, or None at sea."""
    lons, lats = np.asarray(lons, dtype=float), np.asarray(lats, dtype=float)
    names = [None] * len(lons)
    for area in _countries():
        for hit in np.flatnonzero(inside(area, lons, lats)):
            names[hit] = names[hit] or area.label
    return names


async def resolve(client, name):
    """The outline of a named area, or None for the whole world."""
    if plain(name) in WORLD:
        return None
    area, similar = find(name)
    if area and (well_known(name) or not area.shares_city):
        return area
    try:
        # Los Angeles is also a province of Chile: a name that a large city carries is asked of the place search first.
        region = await regions.outline(client, name)
        if area and not region["geometry"]:
            return area
    except FeedError as error:
        if area:
            return area
        hint = f" Did you mean {', '.join(s.title() for s in similar)}?" if similar else ""
        raise AreaError(f"{error}{hint}", similar) from error
    if not region["geometry"]:
        raise AreaError(f"No outline is published for {region['name']}. Ask for a distance around it, such as within 50 km.", ["near"])
    return from_geometry(region["geometry"], region["label"], str(region["kind"] or "area"), source="OpenStreetMap",
                         detail="Outline simplified to about 1 km.")


async def region(client, name):
    """The same outline in the form the older region routes use, with its Area beside it so "inside" is decided exactly."""
    area, _ = find(name)
    if area and (well_known(name) or not area.shares_city):
        return {"name": area.label.split(",")[0], "label": area.label, "kind": area.kind, "bbox": list(area.bbox), "geometry": area.geometry}
    return await regions.outline(client, name)


def iso3_at(lon, lat):
    """The ISO 3166 alpha-3 code of the country at a point, or None at sea (Natural Earth outlines)."""
    rows = _pack()[0]
    for at, row in enumerate(rows):
        if row["g"] != "country" or not row.get("i") or row["i"] == "-99":
            continue
        if inside(Area(row["n"], "country", _area(at)[0]), np.asarray([lon], dtype=float), np.asarray([lat], dtype=float))[0]:
            return row["i"]
    return None
