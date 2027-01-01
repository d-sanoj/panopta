"""Back ends for the map tools: walk and cycle routes, and recent Sentinel-2 scene previews."""

from datetime import UTC, datetime, timedelta
import asyncio
import math

from app.services.feeds.geo import finite, json_data
from app.services.feeds.http import FeedError

PROFILES = {
    "car": "https://routing.openstreetmap.de/routed-car/route/v1/driving",
    "foot": "https://routing.openstreetmap.de/routed-foot/route/v1/driving",
    "bike": "https://routing.openstreetmap.de/routed-bike/route/v1/driving",
}


def instruction(step):
    maneuver = step.get("maneuver") or {}
    kind = maneuver.get("type", "")
    modifier = maneuver.get("modifier")
    name = step.get("name") or step.get("ref") or ""
    onto = f" onto {name}" if name else ""
    if kind == "depart":
        return f"Head {direction(maneuver.get('bearing_after'))}{' on ' + name if name else ''}"
    if kind == "arrive":
        return "Arrive at the destination"
    if kind in ("roundabout", "rotary"):
        exit_number = maneuver.get("exit")
        return f"At the roundabout take exit {exit_number}{onto}" if exit_number else f"Go through the roundabout{onto}"
    if kind in ("turn", "end of road", "fork", "on ramp", "off ramp", "merge", "new name", "continue"):
        verb = "Continue" if kind in ("new name", "continue") or modifier == "straight" else "Turn"
        if kind == "fork":
            verb = "Keep"
        side = "" if verb == "Continue" else f" {modifier}" if modifier else ""
        return f"{verb}{side}{onto}".strip()
    return f"{kind.capitalize() or 'Continue'}{onto}"


def direction(bearing):
    if bearing is None:
        return "out"
    names = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"]
    return names[round((bearing % 360) / 45) % 8]


# Longest straight-line trip (km) each profile is asked for. OSRM routes a 1,300 km drive in about 2 s;
# past these, a flight arc says more than a road line. nav.js keeps the same table.
ROUTE_LIMITS_KM = {"car": 2500, "bike": 600, "foot": 150}
# Most points a route line carries to the browser: a 1,300 km drive comes back as 17,000 points (1 MB).
ROUTE_POINTS = 3000


def simplify(coordinates, limit=ROUTE_POINTS):
    """Douglas-Peucker with the smallest doubling of the original tolerance that fits."""
    if len(coordinates) <= limit:
        return coordinates
    if limit < 2:
        raise ValueError("A route needs at least two endpoints.")
    # On long, winding routes each split can shave off just one point. Bound the
    # perpendicular error of whole blocks before scanning their individual points.
    block = 64
    bounds = []
    for start in range(0, len(coordinates), block):
        points = coordinates[start:start + block]
        xs = [p[0] for p in points]
        ys = [p[1] for p in points]
        bounds.append((min(xs), max(xs), min(ys), max(ys)))

    tolerance = 0.00005
    kept = {}
    stack = [(0, len(coordinates) - 1, math.inf)]
    while stack:
        first, last, parent_error = stack.pop()
        if parent_error <= tolerance or last <= first + 1:
            continue
        (ax, ay), (bx, by) = coordinates[first][:2], coordinates[last][:2]
        dx, dy = bx - ax, by - ay
        length = (dx * dx + dy * dy) ** 0.5 or 1e-12
        worst, index = tolerance, None
        for chunk in range((first + 1) // block, (last - 1) // block + 1):
            start = chunk * block
            if start > first and start + block <= last:
                # The signed cross product is linear. Its extremes are at opposite corners.
                x0, x1, y0, y1 = bounds[chunk]
                if dy < 0:
                    x0, x1 = x1, x0
                if dx < 0:
                    y0, y1 = y1, y0
                low = dy * (x0 - ax) - dx * (y1 - ay)
                high = dy * (x1 - ax) - dx * (y0 - ay)
                if max(-low, high) / length <= worst:
                    continue
            for i in range(max(first + 1, start), min(last, start + block)):
                point = coordinates[i]
                distance = abs(dy * (point[0] - ax) - dx * (point[1] - ay)) / length
                if distance > worst:
                    worst, index = distance, i
        if index is None:
            continue
        # A split survives only while every ancestor survives. Once over budget,
        # raise the tolerance in place instead of starting again at the root.
        error = min(parent_error, worst)
        kept[index] = error
        while len(kept) + 2 > limit:
            tolerance *= 2
            kept = {i: value for i, value in kept.items() if value > tolerance}
        if error > tolerance:
            stack.extend(((first, index, error), (index, last, error)))
    return [coordinates[0], *(coordinates[i] for i in sorted(kept)), coordinates[-1]]


async def route_profile(client, profile, start_lat, start_lon, end_lat, end_lon):
    base = PROFILES[profile]
    data = await json_data(client, f"{base}/{start_lon},{start_lat};{end_lon},{end_lat}",
                           {"overview": "full", "geometries": "geojson", "steps": "true"})
    if not data.get("routes"):
        return None
    route = data["routes"][0]
    steps = []
    for leg in route.get("legs", []):
        for step in leg.get("steps", []):
            location = (step.get("maneuver") or {}).get("location")
            steps.append({"text": instruction(step), "distance_m": round(step.get("distance") or 0),
                          "location": location})
    geometry = route["geometry"]
    if geometry.get("type") == "LineString":
        # Off the event loop: a cross-country line takes tens of milliseconds to simplify.
        geometry = {**geometry, "coordinates": await asyncio.to_thread(simplify, geometry.get("coordinates") or [])}
    return {
        "profile": profile,
        "geometry": geometry,
        "distance_km": round(route["distance"] / 1000, 2),
        "duration_min": round(route["duration"] / 60),
        "steps": steps,
        "source": "OSRM on routing.openstreetmap.de, OpenStreetMap data",
    }


# Sentinel-2 previews -----------------------------------------------------------------------------

def utm_to_lonlat(easting, northing, zone, north=True):
    """Inverse transverse Mercator on WGS84 (accurate to well under a meter inside a zone)."""
    a, f, k0 = 6378137.0, 1 / 298.257223563, 0.9996
    e2 = f * (2 - f)
    ep2 = e2 / (1 - e2)
    x = easting - 500000.0
    y = northing if north else northing - 10000000.0
    m = y / k0
    mu = m / (a * (1 - e2 / 4 - 3 * e2**2 / 64 - 5 * e2**3 / 256))
    e1 = (1 - math.sqrt(1 - e2)) / (1 + math.sqrt(1 - e2))
    phi1 = (mu + (3 * e1 / 2 - 27 * e1**3 / 32) * math.sin(2 * mu)
            + (21 * e1**2 / 16 - 55 * e1**4 / 32) * math.sin(4 * mu)
            + (151 * e1**3 / 96) * math.sin(6 * mu) + (1097 * e1**4 / 512) * math.sin(8 * mu))
    sin1, cos1, tan1 = math.sin(phi1), math.cos(phi1), math.tan(phi1)
    n1 = a / math.sqrt(1 - e2 * sin1**2)
    t1 = tan1**2
    c1 = ep2 * cos1**2
    r1 = a * (1 - e2) / (1 - e2 * sin1**2) ** 1.5
    d = x / (n1 * k0)
    lat = phi1 - (n1 * tan1 / r1) * (d**2 / 2 - (5 + 3 * t1 + 10 * c1 - 4 * c1**2 - 9 * ep2) * d**4 / 24
                                     + (61 + 90 * t1 + 298 * c1 + 45 * t1**2 - 252 * ep2 - 3 * c1**2) * d**6 / 720)
    lon = (d - (1 + 2 * t1 + c1) * d**3 / 6
           + (5 - 2 * c1 + 28 * t1 - 3 * c1**2 + 8 * ep2 + 24 * t1**2) * d**5 / 120) / cos1
    central = math.radians((zone - 1) * 6 - 180 + 3)
    return [round(math.degrees(central + lon), 6), round(math.degrees(lat), 6)]


async def recent_imagery(client, lat, lon, days=45, max_cloud=40):
    since = (datetime.now(UTC) - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    body = {
        "collections": ["sentinel-2-l2a"],
        "intersects": {"type": "Point", "coordinates": [lon, lat]},
        "datetime": f"{since}/..",
        "limit": 12,
        "sortby": [{"field": "properties.datetime", "direction": "desc"}],
        "query": {"eo:cloud_cover": {"lt": max_cloud}},
    }
    response = await client.http.post("https://earth-search.aws.element84.com/v1/search", json=body, timeout=40)
    if response.status_code != 200:
        raise FeedError("Earth Search did not answer.")
    items = response.json().get("features") or []
    scenes = []
    for item in items:
        props = item.get("properties") or {}
        epsg = props.get("proj:epsg") or 0
        visual = (item.get("assets") or {}).get("visual") or {}
        transform, shape = visual.get("proj:transform"), visual.get("proj:shape")
        preview = ((item.get("assets") or {}).get("thumbnail") or {}).get("href")
        if not (transform and shape and preview and (32601 <= epsg <= 32660 or 32701 <= epsg <= 32760)):
            continue
        zone, north = epsg % 100, epsg < 32700
        size_x, _, west, _, size_y, top = transform[:6]
        east = west + size_x * shape[1]
        bottom = top + size_y * shape[0]
        corners = [utm_to_lonlat(west, top, zone, north), utm_to_lonlat(east, top, zone, north),
                   utm_to_lonlat(east, bottom, zone, north), utm_to_lonlat(west, bottom, zone, north)]
        scenes.append({
            "id": item.get("id"), "datetime": props.get("datetime"),
            "cloud_cover": finite(props.get("eo:cloud_cover")),
            "nodata": finite(props.get("s2:nodata_pixel_percentage")),
            "preview": preview, "corners": corners,
            "url": f"https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items/{item.get('id')}",
        })
    # Results arrive newest first; a stable sort moves mostly-empty granules to the end.
    scenes.sort(key=lambda scene: (scene["nodata"] or 0) > 40)
    return {"scenes": scenes[:6], "source": "Copernicus Sentinel-2 L2A via Element 84 Earth Search (CC BY-SA 3.0 IGO)"}
