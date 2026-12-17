"""Outlines of named regions, and whether a point lies inside one."""

import json

from app.services.feeds.http import FeedError


async def outline(client, q):
    """The boundary of a country, state, city or park from OpenStreetMap Nominatim, simplified to about 1 km and
    cached for a week (Nominatim asks for caching and at most one request a second)."""
    q = q.strip()

    async def load():
        params = {"q": q, "format": "jsonv2", "polygon_geojson": 1, "polygon_threshold": 0.01, "limit": 1, "accept-language": "en"}
        rows = json.loads(await client.nominatim_search(params, max_bytes=8_000_000))
        if not rows:
            raise FeedError(f"No region called {q}.")
        row = rows[0]
        south, north, west, east = (float(value) for value in row["boundingbox"])
        geometry = row.get("geojson")
        if not geometry or geometry.get("type") not in ("Polygon", "MultiPolygon"):
            geometry = None  # a point or a line: the bounding box is the region
        return {"name": row.get("display_name", q).split(",")[0], "label": row.get("display_name", q),
                "kind": row.get("addresstype") or row.get("type"), "bbox": [west, south, east, north], "geometry": geometry}

    return await client.cached(("region", q.casefold()), 7 * 24 * 3600, load)


def _in_ring(ring, x, y):
    inside = False
    xj, yj = ring[-1][:2]
    for point in ring:
        xi, yi = point[:2]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        xj, yj = xi, yi
    return inside


def contains(region, lon, lat):
    """Bounding box first (it may cross the date line), then the outline: outer rings minus their holes."""
    west, south, east, north = region["bbox"]
    if not south <= lat <= north or not (west <= lon <= east if west <= east else lon >= west or lon <= east):
        return False
    geometry = region.get("geometry")
    if not geometry:
        return True
    polygons = [geometry["coordinates"]] if geometry["type"] == "Polygon" else geometry["coordinates"]
    return any(_in_ring(rings[0], lon, lat) and not any(_in_ring(hole, lon, lat) for hole in rings[1:]) for rings in polygons)
