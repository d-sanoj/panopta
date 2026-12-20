"""The areas of one question as tests on positions. An area is a border, a box, a drawn shape, a distance or an earlier
result; areas can be joined, overlapped, or taken away from one another, a few levels deep.

Every name is looked up once, whatever it is used for. An area that cannot be settled keeps its reason: it is reported
as failed, and is never counted as an area with nothing in it.
"""

import asyncio
from dataclasses import dataclass, field
import math

import numpy as np

from app.services import fields, geography
from app.services.feeds.http import FeedError

KM_PER_DEGREE = 110.574


@dataclass(eq=False)
class Scope:
    name: str
    kind: str                       # region, box, shape, distance, results, world, any, all
    areas: list = field(default_factory=list)
    centres: list = field(default_factory=list)
    radius: float | None = None
    around: float | None = None
    members: frozenset | None = None  # the rows of an earlier result
    parts: list = field(default_factory=list)
    without: list = field(default_factory=list)
    error: str = ""

    @property
    def measured(self):
        """Whether this area gives its rows a distance."""
        return bool(self.centres) or any(part.measured for part in self.parts)

    def boxes(self):
        """What a camera must show to show this area: west, south, east, north for each separate piece."""
        if self.kind == "any":
            return [box for part in self.parts for box in part.boxes()]
        if self.kind == "all":
            return min((part.boxes() for part in self.parts if part.boxes()), key=lambda boxes: sum(map(_size, boxes)), default=[])
        if self.areas:
            return [_padded(area.bbox, self.around or 0) for area in self.areas]
        return [_padded((lon, lat, lon, lat), self.radius) for lon, lat in self.centres]

    def spots(self):
        """Where a feed that only reads around a point should be asked about this area."""
        if self.kind == "any":
            return [spot for part in self.parts for spot in part.spots()]
        if self.kind == "all":
            return min((part.spots() for part in self.parts if part.boxes()), key=lambda spots: len(spots), default=[]) if not any(part.centres for part in self.parts) \
                else next(part.spots() for part in self.parts if part.centres)
        if self.areas:
            return [area.centre for area in self.areas]
        return list(self.centres)

    def saved(self):
        """Whether only earlier results are searched, so no feed has to be read."""
        return self.members is not None if not self.parts else all(part.saved() for part in self.parts)

    def summary(self):
        about = {"name": self.name, "kind": self.kind}
        if self.areas:
            about |= {key: value for key, value in self.areas[0].summary().items() if key in ("source", "detail", "could_also_be", "bbox")} | {"area_kind": self.areas[0].kind}
        if self.radius or self.around:
            about["radius_km"] = self.radius or self.around
        if self.centres:
            about["centres"] = len(self.centres)
        if self.parts:
            about["of"] = [part.summary() for part in self.parts]
        if self.without:
            about["without"] = [part.summary() for part in self.without]
        return about


def _size(box):
    west, south, east, north = box
    return (east - west + (360 if west > east else 0)) * (north - south)


def _padded(box, km):
    west, south, east, north = box
    if not km:
        return [round(float(value), 4) for value in box]
    up = km / KM_PER_DEGREE
    south, north = max(-90.0, south - up), min(90.0, north + up)
    wide = km / (111.32 * max(0.01, math.cos(math.radians(min(89.0, max(abs(south), abs(north)))))))
    if wide * 2 + (east - west + (360 if west > east else 0)) >= 360:
        return [-180.0, round(south, 4), 180.0, round(north, 4)]
    return [round((west - wide + 180) % 360 - 180, 4), round(south, 4), round((east + wide + 180) % 360 - 180, 4), round(north, 4)]


def row_key(row):
    """What makes a row itself: its source's own ID, or for a source without one its title and exact spot."""
    known = fields.identity(row.properties)
    return known or (str(row.properties.get("title")), str(row.geometry.get("coordinates"))[:200])


# --- From the request to areas ---------------------------------------------------------------------------

async def settle(client, parts, results, layer):
    """(the scopes, the earlier snapshots they use). Raises only when no area at all could be settled."""
    names, used = {}, []

    def outline(name):
        key = geography.plain(name)
        if key not in names:
            names[key] = asyncio.ensure_future(geography.resolve(client, name))
        return names[key]

    async def build(part):
        scope = await base(part)
        if part.without:
            scope.without = await asyncio.gather(*(build(one) for one in part.without))
        return scope

    async def base(part):
        if part.any or part.all:
            inner = await asyncio.gather(*(build(one) for one in part.any or part.all))
            return Scope(part.name or (" or " if part.any else " and ").join(one.name for one in inner), "any" if part.any else "all", parts=list(inner))
        if part.world:
            return Scope(part.name or "the world", "world")
        if part.within:
            snapshot, held = results.get(part.within)
            if not snapshot:
                raise ValueError("Those results have expired. Run the search again.")
            if held != layer:
                raise ValueError(f"Those results are {held}, not {layer}.")
            used.append(snapshot)
            return Scope(part.name or "the earlier results", "results", members=frozenset(map(row_key, snapshot.features)))
        if part.region:
            area = await outline(part.region)
            if area is None:
                return Scope(part.name or "the world", "world")
            return Scope(part.name or area.label, "region", areas=[area], around=part.around_km)
        if part.bbox:
            return Scope(part.name or "the box", "box", areas=[geography.box(*part.bbox)])
        if part.polygon:
            return Scope(part.name or "the drawn shape", "shape", around=part.around_km,
                         areas=[geography.from_geometry({"type": "Polygon", "coordinates": [part.polygon]}, part.name or "the drawn shape", "drawn shape")])
        centres = part.centers or [(part.lon, part.lat)]
        label = f"{len(centres)} places" if len(centres) > 1 else f"{centres[0][1]:.3f}, {centres[0][0]:.3f}"
        return Scope(part.name or f"within {part.radius_km:g} km of {label}", "distance", centres=[tuple(spot) for spot in centres], radius=part.radius_km)

    done = await asyncio.gather(*(build(part) for part in parts), return_exceptions=True)
    scopes = []
    for part, one in zip(parts, done):
        if isinstance(one, (FeedError, ValueError)):
            scopes.append(Scope(part.name or part.region or "one area", "failed", error=str(one)))
        elif isinstance(one, BaseException):
            raise one
        else:
            scopes.append(one)
    if all(scope.error for scope in scopes):
        raise next(one for one in done if isinstance(one, BaseException))
    return scopes, used


# --- Which rows lie in them ------------------------------------------------------------------------------

def locate(scope, rows, want_distance=False):
    """(mask, distance or None) for every row."""
    if scope.parts:
        found = [locate(part, rows, want_distance) for part in scope.parts]
        keep = (np.logical_or if scope.kind == "any" else np.logical_and).reduce([mask for mask, _ in found])
        distance = np.fmin.reduce([gap for _, gap in found])
    elif scope.members is not None:
        keep = np.array([row_key(row) in scope.members for row in rows], dtype=bool)
        distance = np.full(len(rows), np.nan)
    else:
        keep, distance = located(rows, scope.areas, scope.centres, scope.radius, want_distance, scope.around)
    for part in scope.without:
        keep = keep & ~locate(part, rows)[0]
    return keep, distance


def located(rows, areas, centres, radius, want_distance, around=None):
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
