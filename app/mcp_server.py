"""MCP server for the globe: lets an agent read layers, search places, check satellite passes
and drop annotations that appear on every open globe.

Run it next to the web app (it talks to the app's HTTP API):

    uv run python -m app.mcp_server

GLOBE_URL points it at the app (default http://127.0.0.1:4173). ANNOTATIONS_TOKEN is sent if set.
"""

import asyncio
from collections import Counter
import logging
import math
import os
import re
from typing import Any
from urllib.parse import urlencode

import httpx
from mcp.server.mcpserver import MCPServer

GLOBE_URL = os.environ.get("GLOBE_URL", "http://127.0.0.1:4173").rstrip("/")
API = f"{GLOBE_URL}/api/v1"
TOKEN = os.environ.get("ANNOTATIONS_TOKEN", "").strip()

server = MCPServer(
    name="panopta",
    log_level="WARNING",
    title="Panopta",
    instructions=(
        "Read live public-data layers from the Panopta globe (aircraft, satellites, earthquakes, fires, cameras and more), "
        "search places, and add annotations that appear on every open globe. Most tools take either a place name or lat/lon. "
        "Use the area tools (aircraft_in_area, vessels_in_area, get_earthquakes, situation_brief, ...) for questions; "
        "list_layers and get_layer_features read any layer directly. show_in_panopta returns a link to a view."
    ),
)


async def call(method: str, path: str, **kwargs) -> Any:
    headers = {"X-Annotations-Token": TOKEN} if TOKEN else {}
    async with httpx.AsyncClient(timeout=120, headers=headers) as client:
        response = await client.request(method, f"{API}{path}", **kwargs)
    if response.status_code >= 400:
        try:
            detail = response.json().get("detail")
        except ValueError:
            detail = response.text[:200]
        raise ValueError(f"Globe API {response.status_code}: {detail}")
    return response.json()


def summarize(feature: dict) -> dict:
    geometry = feature.get("geometry") or {}
    props = dict(feature.get("properties") or {})
    summary = {"title": props.pop("title", None), "subtitle": props.pop("subtitle", None), "geometry": geometry.get("type")}
    if geometry.get("type") == "Point":
        summary["lon"], summary["lat"] = geometry["coordinates"][:2]
    props.pop("photo", None)
    summary["details"] = {key: value for key, value in props.items() if value not in (None, "")}
    return summary


@server.tool(description="List the globe's data layers with ids, categories and whether they need lat/lon.")
async def list_layers(category: str | None = None) -> list[dict]:
    layers = await call("GET", "/layers")
    rows = [{"id": layer["id"], "name": layer["name"], "category": layer["category"], "coverage": layer["coverage"],
             "needs_location": layer["local"], "kind": layer["mode"]} for layer in layers if layer["mode"] == "data"]
    if category:
        rows = [row for row in rows if category.lower() in row["category"].lower()]
    return rows


@server.tool(description="Read current features from one layer. Local layers need lat and lon. Returns at most `limit` features.")
async def get_layer_features(layer_id: str, lat: float | None = None, lon: float | None = None, limit: int = 50) -> dict:
    params = {key: value for key, value in (("lat", lat), ("lon", lon)) if value is not None}
    snapshot = await call("GET", f"/layers/{layer_id}/features", params=params)
    features = snapshot.get("features", [])
    return {"layer": layer_id, "total": len(features), "fetched_at": snapshot.get("fetched_at"), "stale": snapshot.get("stale"),
            "note": snapshot.get("note"), "features": [summarize(item) for item in features[: max(1, min(limit, 500))]]}


@server.tool(description="Search for a place, airport code or coordinates. Returns candidates with lat/lon.")
async def search_places(query: str) -> list[dict]:
    results = await call("GET", "/places", params={"q": query})
    return [summarize(item) for item in results[:10]]


@server.tool(description="Add a labeled pin to every open globe. Set fly to move the globes' cameras to it.")
async def add_annotation(lat: float, lon: float, label: str, note: str = "", color: str = "#ff6bd6",
                         fly: bool = True, zoom: float = 10) -> dict:
    return await call("POST", "/annotations", json={"lat": lat, "lon": lon, "label": label, "note": note,
                                                     "color": color, "fly": fly, "zoom": zoom, "author": "mcp"})


@server.tool(description="Draw a line (kind='line', 2+ points) or a filled area (kind='area', 3+ points) on every open "
                         "globe. points are [lon, lat] pairs. lat/lon is where the label sits (for example the centre).")
async def add_drawing(kind: str, points: list[list[float]], label: str, note: str = "", color: str = "#ff6bd6",
                      fly: bool = True, zoom: float = 8) -> dict:
    lon = sum(point[0] for point in points) / max(1, len(points))
    lat = sum(point[1] for point in points) / max(1, len(points))
    return await call("POST", "/annotations", json={"kind": kind, "points": points, "lat": lat, "lon": lon, "label": label,
                                                     "note": note, "color": color, "fly": fly, "zoom": zoom, "author": "mcp"})


@server.tool(description="Remove one annotation by its id.")
async def remove_annotation(annotation_id: int) -> dict:
    return await call("DELETE", f"/annotations/{annotation_id}")


@server.tool(description="Remove every annotation from the shared board.")
async def clear_annotations() -> dict:
    return await call("DELETE", "/annotations")


@server.tool(description="Next passes of a satellite (by NORAD id, 25544 is the ISS) over a location in the next 48 hours.")
async def satellite_passes(norad: int, lat: float, lon: float) -> dict:
    return await call("GET", f"/satellites/{norad}/passes", params={"lat": lat, "lon": lon})


@server.tool(description="Published origin and destination for an airline call sign such as UAL123.")
async def flight_route(call_sign: str) -> dict:
    return await call("GET", f"/flights/{call_sign}/route")


@server.tool(description="Health of each data provider since the web app started.")
async def provider_status() -> dict:
    status = await call("GET", "/status")
    return {"counts": status["counts"], "problems": [row for row in status["layers"] if row["state"] in ("error", "stale")]}



# ---------------------------------------------------------------------------------------------------
# Area tools. Each takes a place name or lat/lon, reads the globe's own layers and answers nearest
# first, so an agent never has to know layer ids or filter thousands of features itself.

EARTH_KM = 6371.0
VESSEL_LAYERS = ("baltic-ais", "norway-ships", "wa-ferries")


def distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_KM * math.asin(min(1.0, math.sqrt(a)))


def anchor(feature: dict) -> tuple[float, float] | None:
    """A feature's [lon, lat]: the point itself, else the first vertex of its line or area."""
    geometry = feature.get("geometry") or {}
    coords = geometry.get("coordinates")
    while isinstance(coords, list) and coords and isinstance(coords[0], list):
        coords = coords[0]
    if isinstance(coords, list) and len(coords) >= 2 and all(isinstance(v, (int, float)) for v in coords[:2]):
        return coords[0], coords[1]
    return None


async def where(place: str | None, lat: float | None, lon: float | None) -> tuple[float, float, str]:
    """Resolve a place name or lat/lon to (lat, lon, label)."""
    if lat is not None and lon is not None:
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            raise ValueError("lat must be within ±90 and lon within ±180.")
        return lat, lon, f"{lat:.3f}, {lon:.3f}"
    if not place or not place.strip():
        raise ValueError("Give a place name, or lat and lon.")
    results = await call("GET", "/places", params={"q": place.strip()})
    for item in results or []:
        point = anchor(item)
        if point:
            return point[1], point[0], (item.get("properties") or {}).get("title") or place
    raise ValueError(f"No place called '{place}' was found. Try a city, airport code or lat/lon.")


async def layer(layer_id: str, lat: float | None = None, lon: float | None = None) -> dict:
    params = {"lat": round(lat, 4), "lon": round(lon, 4)} if lat is not None and lon is not None else {}
    try:
        return await call("GET", f"/layers/{layer_id}/features", params=params)
    except (ValueError, httpx.HTTPError) as error:
        return {"features": [], "error": str(error)}


def nearest(features: list[dict], lat: float, lon: float, radius_km: float, limit: int | None = None) -> list[dict]:
    rows = []
    for feature in features:
        point = anchor(feature)
        if not point:
            continue
        d = distance_km(lat, lon, point[1], point[0])
        if d <= radius_km:
            row = summarize(feature)
            row["distance_km"] = round(d, 1)
            rows.append(row)
    rows.sort(key=lambda row: row["distance_km"])
    return rows[:limit] if limit else rows


def number(value: Any) -> float | None:
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) else None


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def grouped(rows: list[dict], field: str) -> dict:
    counts = Counter(str(row["details"].get(field) or "unknown") for row in rows)
    return dict(counts.most_common(25))


def view_link(lat: float, lon: float, zoom: float = 10, layers: list[str] | None = None) -> str:
    query = {"c": f"{lat:.4f},{lon:.4f},{zoom:g},0,0"}
    if layers:
        query["layers"] = ",".join(layers)
    return f"{GLOBE_URL}/?{urlencode(query, safe=',')}"


@server.tool(description="Aircraft in an area, nearest first. military=true reads the worldwide military feed instead. "
                         "group_by ('Type' or 'Category') adds counts over every match.")
async def aircraft_in_area(place: str | None = None, lat: float | None = None, lon: float | None = None,
                           radius_km: float = 50, military: bool = False, limit: int = 25, group_by: str | None = None) -> dict:
    lat, lon, label = await where(place, lat, lon)
    radius = clamp(radius_km, 1, 500)
    snapshot = await layer("military-flights") if military else await layer("flights", lat, lon)
    rows = nearest(snapshot.get("features", []), lat, lon, radius)
    result = {"area": label, "radius_km": radius, "total": len(rows), "aircraft": rows[: clamp(limit, 1, 200)],
              "note": snapshot.get("note"), "view": view_link(lat, lon, 8, ["military-flights" if military else "flights"])}
    if group_by:
        result["counts"] = grouped(rows, group_by)
    if snapshot.get("error"):
        result["error"] = snapshot["error"]
    return result


@server.tool(description="Find aircraft anywhere by call sign (UAL123), registration (N123AB) or 6-digit ICAO address.")
async def find_aircraft(query: str) -> dict:
    snapshot = await call("GET", "/aircraft/search", params={"q": query})
    return {"query": query, "aircraft": [summarize(item) for item in snapshot.get("features", [])[:20]], "note": snapshot.get("note")}


@server.tool(description="The path one aircraft has flown so far (by 6-digit ICAO address), thinned to 200 points.")
async def get_aircraft_track(address: str) -> dict:
    if not re.fullmatch(r"[0-9a-fA-F]{6}", address.strip()):
        raise ValueError("Give the 6-digit ICAO address (find_aircraft returns it).")
    track = await call("GET", f"/aircraft/{address.strip().lower()}/track")
    points = track.get("path") or track.get("points") or track.get("track") or []
    step = max(1, len(points) // 200)
    return {**{k: v for k, v in track.items() if k not in ("path", "points", "track")}, "points": points[::step]}


@server.tool(description="Aircraft type code, registration and owner, by 6-digit ICAO address.")
async def get_aircraft_info(address: str) -> dict:
    if not re.fullmatch(r"[0-9a-fA-F]{6}", address.strip()):
        raise ValueError("Give the 6-digit ICAO address (find_aircraft returns it).")
    return await call("GET", f"/aircraft/{address.strip().lower()}")


@server.tool(description="Ships reported by AIS in an area, nearest first (Baltic, Norway, Washington ferries without a key). "
                         "ship_type filters by type text (cargo, tanker, passenger...). group_by='Ship type' adds counts.")
async def vessels_in_area(place: str | None = None, lat: float | None = None, lon: float | None = None, radius_km: float = 50,
                          ship_type: str | None = None, limit: int = 25, group_by: str | None = None) -> dict:
    lat, lon, label = await where(place, lat, lon)
    radius = clamp(radius_km, 1, 1000)
    snapshots = await asyncio.gather(*(layer(layer_id) for layer_id in VESSEL_LAYERS))
    rows = nearest([f for snap in snapshots for f in snap.get("features", [])], lat, lon, radius)
    if ship_type:
        rows = [row for row in rows if ship_type.lower() in str(row["details"].get("Ship type") or row.get("subtitle") or "").lower()]
    result = {"area": label, "radius_km": radius, "total": len(rows), "vessels": rows[: clamp(limit, 1, 200)],
              "coverage": "Keyless AIS covers the Baltic (Fintraffic), Norway (Kystverket) and Washington State ferries."}
    if group_by:
        result["counts"] = grouped(rows, group_by)
    return result


@server.tool(description="Find ships by MMSI or name in the AIS layers.")
async def find_vessel(query: str) -> dict:
    text = query.strip().lower()
    snapshots = await asyncio.gather(*(layer(layer_id) for layer_id in VESSEL_LAYERS))
    hits = [summarize(f) for snap in snapshots for f in snap.get("features", [])
            if text == str((f.get("properties") or {}).get("MMSI", "")).lower() or text in str((f.get("properties") or {}).get("title", "")).lower()]
    return {"query": query, "vessels": hits[:20]}


@server.tool(description="Recent positions of one ship by MMSI, recorded while the globe has been reading its AIS layer.")
async def get_vessel_track(mmsi: str) -> dict:
    return await call("GET", f"/vessels/{mmsi.strip()}/track")


SATELLITE_LAYERS = ("sat-stations", "sat-imaging", "sat-weather", "sat-gnss", "sat-telecom", "sat-starlink", "sat-active")


@server.tool(description="Next passes of a satellite by name (default the ISS) or NORAD id over a place, in the next 48 hours.")
async def next_satellite_pass(place: str | None = None, lat: float | None = None, lon: float | None = None,
                              satellite: str = "ISS", norad: int | None = None) -> dict:
    lat, lon, label = await where(place, lat, lon)
    if norad is None:
        name = satellite.strip().lower()
        if name in ("iss", "international space station"):
            norad = 25544
        else:
            for layer_id in (*SATELLITE_LAYERS, "satellites"):
                snapshot = await layer(layer_id)
                match = next((f for f in snapshot.get("features", []) if name in str((f.get("properties") or {}).get("title", "")).lower()), None)
                if match:
                    norad = int((match.get("properties") or {}).get("NORAD ID"))
                    break
        if norad is None:
            raise ValueError(f"No satellite named '{satellite}' in the globe's satellite groups; give its NORAD id.")
    passes = await call("GET", f"/satellites/{norad}/passes", params={"lat": lat, "lon": lon})
    return {"place": label, "norad": norad, **(passes if isinstance(passes, dict) else {"passes": passes})}


def elevation_deg(lat: float, lon: float, sat_lat: float, sat_lon: float, altitude_km: float) -> float:
    """Elevation of a satellite above the horizon at a ground point (spherical Earth)."""
    central = distance_km(lat, lon, sat_lat, sat_lon) / EARTH_KM
    r = EARTH_KM + altitude_km
    slant = math.sqrt(EARTH_KM**2 + r**2 - 2 * EARTH_KM * r * math.cos(central))
    if slant == 0:
        return 90.0
    return math.degrees(math.asin(clamp((r * math.cos(central) - EARTH_KM) / slant, -1, 1)))


@server.tool(description="Satellites above a place right now, highest first. group: stations, imaging, weather, gnss, telecom, "
                         "starlink or ungrouped. min_elevation in degrees above the horizon.")
async def satellites_overhead(place: str | None = None, lat: float | None = None, lon: float | None = None,
                              group: str = "stations", min_elevation: float = 10, limit: int = 25) -> dict:
    lat, lon, label = await where(place, lat, lon)
    group = group.strip().lower()
    layer_id = "sat-active" if group == "ungrouped" else f"sat-{group}"
    if layer_id not in SATELLITE_LAYERS:
        raise ValueError("group must be one of: stations, imaging, weather, gnss, telecom, starlink, ungrouped")
    snapshot = await layer(layer_id)
    rows = []
    for feature in snapshot.get("features", []):
        point, props = anchor(feature), feature.get("properties") or {}
        altitude = number(props.get("Altitude (km)"))
        if not point or altitude is None:
            continue
        elevation = elevation_deg(lat, lon, point[1], point[0], altitude)
        if elevation >= min_elevation:
            row = summarize(feature)
            row["elevation_deg"] = round(elevation, 1)
            rows.append(row)
    rows.sort(key=lambda row: -row["elevation_deg"])
    return {"place": label, "group": "ungrouped" if layer_id == "sat-active" else group,
            "total": len(rows), "satellites": rows[: clamp(limit, 1, 200)]}


@server.tool(description="Earthquakes of the last 7 days (USGS, M2.5+), strongest first; with a place, only those within radius_km.")
async def get_earthquakes(place: str | None = None, lat: float | None = None, lon: float | None = None,
                          radius_km: float = 500, min_magnitude: float = 2.5, limit: int = 25) -> dict:
    snapshot = await layer("earthquakes")
    features = [f for f in snapshot.get("features", []) if (number((f.get("properties") or {}).get("Magnitude")) or 0) >= min_magnitude]
    if place or (lat is not None and lon is not None):
        lat, lon, label = await where(place, lat, lon)
        rows = nearest(features, lat, lon, clamp(radius_km, 1, 20000))
    else:
        label, rows = "worldwide", [summarize(f) for f in features]
    rows.sort(key=lambda row: -(number(row["details"].get("Magnitude")) or 0))
    return {"area": label, "total": len(rows), "earthquakes": rows[: clamp(limit, 1, 200)], "note": snapshot.get("note")}


@server.tool(description="Satellite fire detections (NASA FIRMS, last 24 hours) near a place, highest radiative power first.")
async def get_active_fires(place: str | None = None, lat: float | None = None, lon: float | None = None,
                           radius_km: float = 100, limit: int = 25) -> dict:
    lat, lon, label = await where(place, lat, lon)
    snapshot = await layer("active-fires")
    rows = nearest(snapshot.get("features", []), lat, lon, clamp(radius_km, 1, 2000))
    rows.sort(key=lambda row: -(number(row["details"].get("Fire radiative power (MW)")) or 0))
    return {"area": label, "total": len(rows), "fires": rows[: clamp(limit, 1, 200)], "note": snapshot.get("note")}


@server.tool(description="Current weather at a place (Open-Meteo model) plus the nearest airport report (METAR).")
async def get_weather(place: str | None = None, lat: float | None = None, lon: float | None = None) -> dict:
    lat, lon, label = await where(place, lat, lon)
    weather, metar = await asyncio.gather(layer("weather", lat, lon), layer("metar", lat, lon))
    return {"place": label, "model": [summarize(f) for f in weather.get("features", [])[:1]],
            "nearest_metar": nearest(metar.get("features", []), lat, lon, 150, 1)}


@server.tool(description="Air quality at a place: the model estimate and the nearest sensors.")
async def get_air_quality(place: str | None = None, lat: float | None = None, lon: float | None = None) -> dict:
    lat, lon, label = await where(place, lat, lon)
    model, sensors = await asyncio.gather(layer("air-quality", lat, lon), layer("air-sensors"))
    return {"place": label, "model": [summarize(f) for f in model.get("features", [])[:1]],
            "sensors": nearest(sensors.get("features", []), lat, lon, 50, 5)}


@server.tool(description="Model wind 10 m above ground at a place. model: gfs (NOAA) or ecmwf (IFS).")
async def get_wind(place: str | None = None, lat: float | None = None, lon: float | None = None, model: str = "gfs") -> dict:
    lat, lon, label = await where(place, lat, lon)
    layer_id = "ecmwf-wind" if model.lower().startswith(("ecmwf", "ifs")) else "gfs-wind"
    snapshot = await layer(layer_id, lat, lon)
    return {"place": label, "model": layer_id, "wind": nearest(snapshot.get("features", []), lat, lon, 300, 1)}


@server.tool(description="Points of interest of a kind (cafe, hospital, airport, museum...) around a place, from OpenStreetMap.")
async def places_nearby(kind: str, place: str | None = None, lat: float | None = None, lon: float | None = None) -> dict:
    lat, lon, label = await where(place, lat, lon)
    results = await call("GET", "/osm-places", params={"q": kind, "lat": lat, "lon": lon})
    items = results.get("features", results) if isinstance(results, dict) else results
    return {"near": label, "kind": kind, "places": [summarize(f) for f in (items or [])[:25]]}


@server.tool(description="Walking, cycling or driving route between two places (OpenStreetMap), with distance, time and steps.")
async def plan_route(start: str, end: str, profile: str = "driving") -> dict:
    aliases = {"walk": "foot", "walking": "foot", "cycling": "bike", "cycle": "bike", "driving": "car", "drive": "car"}
    profile = aliases.get(profile.lower(), profile.lower())
    if profile not in ("foot", "bike", "car"):
        raise ValueError("profile must be walking, cycling or driving.")
    (a_lat, a_lon, a_label), (b_lat, b_lon, b_label) = await asyncio.gather(where(start, None, None), where(end, None, None))
    route = await call("GET", f"/routes/{profile}", params={"start_lat": a_lat, "start_lon": a_lon, "end_lat": b_lat, "end_lon": b_lon})
    if isinstance(route, dict):
        geometry = route.pop("geometry", None)
        if isinstance(geometry, dict) and isinstance(geometry.get("coordinates"), list):
            coords = geometry["coordinates"]
            route["path"] = coords[:: max(1, len(coords) // 100)]
        steps = route.get("steps")
        if isinstance(steps, list):
            route["steps"] = steps[:40]
    return {"from": a_label, "to": b_label, "profile": profile, "route": route}


@server.tool(description="The most recent clear satellite images (Sentinel-2 10 m, NASA HLS 30 m, VIIRS) of a place.")
async def get_recent_imagery(place: str | None = None, lat: float | None = None, lon: float | None = None, days: int = 30) -> dict:
    lat, lon, label = await where(place, lat, lon)
    d = 0.05
    result = await call("GET", "/imagery/latest", params={"bbox": f"{lon - d},{lat - d},{lon + d},{lat + d}", "days": clamp(days, 1, 120)})
    return {"place": label, **(result if isinstance(result, dict) else {"images": result})}


async def camera_layers() -> list[str]:
    layers = await call("GET", "/layers")
    return [item["id"] for item in layers if item["mode"] == "data" and item["category"] == "Cameras"
            and not item["local"] and item["id"] not in ("commons-photos",)]


@server.tool(description="Public traffic, river, volcano and wildfire cameras near a place, nearest first, with image links.")
async def find_cctv_cameras(place: str | None = None, lat: float | None = None, lon: float | None = None,
                            radius_km: float = 10, limit: int = 20) -> dict:
    lat, lon, label = await where(place, lat, lon)
    ids = await camera_layers()
    limiter = asyncio.Semaphore(6)

    async def read(layer_id):
        async with limiter:
            return await layer(layer_id)

    snapshots = await asyncio.gather(*(read(layer_id) for layer_id in ids))
    rows = nearest([f for snap in snapshots for f in snap.get("features", [])], lat, lon, clamp(radius_km, 0.5, 200))
    return {"area": label, "total": len(rows), "cameras": rows[: clamp(limit, 1, 100)]}


@server.tool(description="OpenStreetMap-mapped license plate reader cameras (US and Canada) near a place.")
async def find_alpr_cameras(place: str | None = None, lat: float | None = None, lon: float | None = None, radius_km: float = 10) -> dict:
    lat, lon, label = await where(place, lat, lon)
    snapshot = await layer("alpr", lat, lon)
    rows = nearest(snapshot.get("features", []), lat, lon, clamp(radius_km, 0.5, 150))
    return {"area": label, "total": len(rows), "cameras": rows[:50], "note": snapshot.get("note")}


@server.tool(description="Internet radio stations with stream links: near a place, and/or matching words (genre, name, language).")
async def find_radio_stations(query: str | None = None, place: str | None = None, lat: float | None = None,
                              lon: float | None = None, radius_km: float = 300, limit: int = 20) -> dict:
    snapshot = await layer("radio")
    features = snapshot.get("features", [])
    if query:
        words = query.lower().split()
        features = [f for f in features if all(w in " ".join(str(v) for v in (f.get("properties") or {}).values()).lower() for w in words)]
    if place or (lat is not None and lon is not None):
        lat, lon, label = await where(place, lat, lon)
        rows = nearest(features, lat, lon, clamp(radius_km, 1, 20000))
    else:
        label, rows = "worldwide", [summarize(f) for f in features]
    return {"area": label, "total": len(rows), "stations": rows[: clamp(limit, 1, 100)]}


@server.tool(description="Bike share stations near a place, with bikes and empty docks available now.")
async def get_bike_share(place: str | None = None, lat: float | None = None, lon: float | None = None,
                         radius_km: float = 2, limit: int = 20) -> dict:
    lat, lon, label = await where(place, lat, lon)
    snapshot = await layer("bikeshare", lat, lon)
    rows = nearest(snapshot.get("features", []), lat, lon, clamp(radius_km, 0.1, 50))
    return {"area": label, "total": len(rows), "stations": rows[: clamp(limit, 1, 100)], "note": snapshot.get("note")}


@server.tool(description="Live bus, tram and train positions near a place (registered GTFS-Realtime cities), optionally one route.")
async def get_transit_vehicles(place: str | None = None, lat: float | None = None, lon: float | None = None,
                               radius_km: float = 5, route: str | None = None, limit: int = 30) -> dict:
    lat, lon, label = await where(place, lat, lon)
    snapshot = await layer("transit", lat, lon)
    rows = nearest(snapshot.get("features", []), lat, lon, clamp(radius_km, 0.2, 100))
    if route:
        rows = [row for row in rows if str(row["details"].get("Route", "")).lower() == route.lower()]
    return {"area": label, "total": len(rows), "vehicles": rows[: clamp(limit, 1, 200)], "note": snapshot.get("note") or snapshot.get("error")}


TRAFFIC_LAYERS = ("finland-traffic", "california-traffic", "london-roadworks", "autobahn", "airport-delays")


@server.tool(description="Road speeds, closures and disruptions near a place (Finland sensors, California closures, "
                         "London roadworks, German motorways, US airport delays).")
async def get_traffic_flow(place: str | None = None, lat: float | None = None, lon: float | None = None,
                           radius_km: float = 30, limit: int = 30) -> dict:
    lat, lon, label = await where(place, lat, lon)
    snapshots = await asyncio.gather(*(layer(layer_id) for layer_id in TRAFFIC_LAYERS))
    rows = []
    for layer_id, snap in zip(TRAFFIC_LAYERS, snapshots):
        for row in nearest(snap.get("features", []), lat, lon, clamp(radius_km, 1, 300)):
            row["source"] = layer_id
            rows.append(row)
    rows.sort(key=lambda row: row["distance_km"])
    return {"area": label, "total": len(rows), "items": rows[: clamp(limit, 1, 200)],
            "coverage": "Keyless traffic covers Finland, California, London, Germany and US airports."}


@server.tool(description="Active tropical cyclones (NOAA advisories, JTWC warnings and forecast tracks), optionally near a place.")
async def get_cyclones(place: str | None = None, lat: float | None = None, lon: float | None = None, radius_km: float = 3000) -> dict:
    snapshots = await asyncio.gather(layer("cyclones"), layer("jtwc"), layer("cyclone-forecasts"))
    features = [f for snap in snapshots for f in snap.get("features", [])]
    if place or (lat is not None and lon is not None):
        lat, lon, label = await where(place, lat, lon)
        rows = nearest(features, lat, lon, clamp(radius_km, 10, 20000))
    else:
        label, rows = "worldwide", [summarize(f) for f in features]
    return {"area": label, "total": len(rows), "cyclones": rows[:50]}


@server.tool(description="Mapped US wildfire perimeters, largest first, optionally near a place.")
async def get_fire_perimeters(place: str | None = None, lat: float | None = None, lon: float | None = None, radius_km: float = 500) -> dict:
    snapshot = await layer("fire-perimeters")
    features = snapshot.get("features", [])
    if place or (lat is not None and lon is not None):
        lat, lon, label = await where(place, lat, lon)
        rows = nearest(features, lat, lon, clamp(radius_km, 1, 5000))
    else:
        label, rows = "United States", [summarize(f) for f in features]
    rows.sort(key=lambda row: -(number(row["details"].get("Incident acreage")) or 0))
    return {"area": label, "total": len(rows), "perimeters": rows[:50], "note": snapshot.get("note")}


@server.tool(description="Recent and upcoming orbital launches (The Space Devs).")
async def get_recent_launches(limit: int = 15) -> dict:
    snapshot = await layer("launches")
    return {"launches": [summarize(f) for f in snapshot.get("features", [])[: clamp(limit, 1, 60)]], "note": snapshot.get("note")}


@server.tool(description="Submarine cables and landing points near a place, or by cable name.")
async def find_submarine_cables(name: str | None = None, place: str | None = None, lat: float | None = None,
                                lon: float | None = None, radius_km: float = 200) -> dict:
    snapshot = await layer("submarine-cables")
    features = snapshot.get("features", [])
    if name:
        features = [f for f in features if name.lower() in str((f.get("properties") or {}).get("title", "")).lower()]
    if place or (lat is not None and lon is not None):
        lat, lon, label = await where(place, lat, lon)
        rows = nearest(features, lat, lon, clamp(radius_km, 1, 5000))
    else:
        label, rows = "worldwide", [summarize(f) for f in features]
    return {"area": label, "total": len(rows), "cables": rows[:40]}


@server.tool(description="Datacenters, dams or power plants near a place. kind: datacenters, dams or power-plants.")
async def find_infrastructure(kind: str, place: str | None = None, lat: float | None = None, lon: float | None = None,
                              radius_km: float = 50, limit: int = 30) -> dict:
    words = "-".join(kind.lower().replace("_", " ").split())  # "power plants", "power_plants" and "Power-Plants" alike
    layer_id = {"datacenter": "datacenters", "data-center": "datacenters", "dam": "dams", "power": "power-plants",
                "power-plant": "power-plants"}.get(words.rstrip("s"), words)
    if layer_id not in ("datacenters", "dams", "power-plants"):
        raise ValueError("kind must be datacenters, dams or power-plants.")
    lat, lon, label = await where(place, lat, lon)
    snapshot = await layer(layer_id)
    rows = nearest(snapshot.get("features", []), lat, lon, clamp(radius_km, 1, 2000))
    return {"area": label, "kind": layer_id, "total": len(rows), "sites": rows[: clamp(limit, 1, 200)]}


@server.tool(description="OpenStreetMap military sites near a place.")
async def find_military_installations(place: str | None = None, lat: float | None = None, lon: float | None = None,
                                      radius_km: float = 100) -> dict:
    lat, lon, label = await where(place, lat, lon)
    snapshot = await layer("installations", lat, lon)
    rows = nearest(snapshot.get("features", []), lat, lon, clamp(radius_km, 1, 500))
    return {"area": label, "total": len(rows), "installations": rows[:50], "note": snapshot.get("note") or snapshot.get("error")}


@server.tool(description="GNSS (GPS) interference cells near a place from aircraft navigation accuracy (GPSJAM). "
                         "High rates suggest, but do not prove, jamming.")
async def get_gnss_integrity(place: str | None = None, lat: float | None = None, lon: float | None = None, radius_km: float = 400) -> dict:
    lat, lon, label = await where(place, lat, lon)
    snapshot = await layer("gnss-interference")
    rows = nearest(snapshot.get("features", []), lat, lon, clamp(radius_km, 10, 3000))
    order = {"High": 0, "Medium": 1, "Low": 2}
    rows.sort(key=lambda row: (order.get(str(row["details"].get("Level")), 3), row["distance_km"]))
    return {"area": label, "total": len(rows), "cells": rows[:40], "note": snapshot.get("note")}


ALERT_LAYERS = ("nws-alerts", "europe-warnings", "canada-alerts", "gdacs", "uk-floods", "germany-warnings", "tsunami", "volcano-alerts")


@server.tool(description="Official weather, flood, volcano, tsunami and disaster alerts near a place.")
async def get_alerts(place: str | None = None, lat: float | None = None, lon: float | None = None, radius_km: float = 200) -> dict:
    lat, lon, label = await where(place, lat, lon)
    snapshots = await asyncio.gather(*(layer(layer_id) for layer_id in ALERT_LAYERS))
    rows = []
    for layer_id, snap in zip(ALERT_LAYERS, snapshots):
        for row in nearest(snap.get("features", []), lat, lon, clamp(radius_km, 1, 3000)):
            row["source"] = layer_id
            rows.append(row)
    rows.sort(key=lambda row: row["distance_km"])
    return {"area": label, "total": len(rows), "alerts": rows[:50]}


@server.tool(description="Local headlines and mapped news (GDELT) near a place.")
async def get_news(place: str | None = None, lat: float | None = None, lon: float | None = None, radius_km: float = 100) -> dict:
    lat, lon, label = await where(place, lat, lon)
    local, mapped = await asyncio.gather(layer("google-news", lat, lon), layer("gdelt"))
    return {"area": label, "headlines": [summarize(f) for f in local.get("features", [])[:15]],
            "mapped": nearest(mapped.get("features", []), lat, lon, clamp(radius_km, 1, 2000), 15)}


@server.tool(description="What and where a place is, its weather and recent headlines.")
async def get_regional_brief(place: str | None = None, lat: float | None = None, lon: float | None = None) -> dict:
    lat, lon, label = await where(place, lat, lon)
    weather, news, wiki = await asyncio.gather(get_weather(lat=lat, lon=lon), get_news(lat=lat, lon=lon), layer("wikipedia", lat, lon))
    return {"place": label, "lat": lat, "lon": lon, "about": nearest(wiki.get("features", []), lat, lon, 20, 5),
            "weather": weather, "headlines": news["headlines"][:8], "view": view_link(lat, lon, 11)}


@server.tool(description="A situation brief for an area: weather, alerts, earthquakes, fires, aircraft, ships and cyclones, by section.")
async def situation_brief(place: str | None = None, lat: float | None = None, lon: float | None = None, radius_km: float = 150) -> dict:
    lat, lon, label = await where(place, lat, lon)
    radius = clamp(radius_km, 10, 1000)
    sections = await asyncio.gather(
        get_weather(lat=lat, lon=lon), get_alerts(lat=lat, lon=lon, radius_km=radius),
        get_earthquakes(lat=lat, lon=lon, radius_km=radius, limit=10), get_active_fires(lat=lat, lon=lon, radius_km=radius, limit=10),
        aircraft_in_area(lat=lat, lon=lon, radius_km=min(radius, 250), limit=10, group_by="Type"),
        vessels_in_area(lat=lat, lon=lon, radius_km=radius, limit=10), get_cyclones(lat=lat, lon=lon, radius_km=2000),
        return_exceptions=True)
    names = ("weather", "alerts", "earthquakes", "fires", "aircraft", "vessels", "cyclones")
    return {"area": label, "radius_km": radius, "view": view_link(lat, lon, 7),
            **{name: (str(value) if isinstance(value, Exception) else value) for name, value in zip(names, sections)}}


@server.tool(description="Military aircraft, military and law-enforcement ships and military installations within 250 km of a place.")
async def military_awareness(place: str | None = None, lat: float | None = None, lon: float | None = None, radius_km: float = 250) -> dict:
    lat, lon, label = await where(place, lat, lon)
    radius = clamp(radius_km, 10, 500)
    air, sea, sites = await asyncio.gather(aircraft_in_area(lat=lat, lon=lon, radius_km=radius, military=True, limit=50, group_by="Type"),
                                           vessels_in_area(lat=lat, lon=lon, radius_km=radius, limit=500),
                                           find_military_installations(lat=lat, lon=lon, radius_km=min(radius, 250)),
                                           return_exceptions=True)
    ships = [] if isinstance(sea, Exception) else [row for row in sea["vessels"]
                                                    if re.search(r"military|law|naval|patrol|coast ?guard", str(row["details"].get("Ship type") or row.get("subtitle") or ""), re.I)]
    return {"area": label, "radius_km": radius, "view": view_link(lat, lon, 7, ["military-flights", "installations"]),
            "aircraft": str(air) if isinstance(air, Exception) else air,
            "ships": {"total": len(ships), "vessels": ships[:30]},
            "installations": str(sites) if isinstance(sites, Exception) else sites}


@server.tool(description="Winds aloft at an altitude and the nearest airport reports, for a flight at a point.")
async def get_flight_briefing(lat: float, lon: float, altitude_ft: float = 35000, track: float | None = None) -> dict:
    params = {"lat": lat, "lon": lon, "altitude_ft": altitude_ft}
    if track is not None:
        params["track"] = track
    return await call("GET", "/flight/briefing", params=params)


@server.tool(description="A link that opens the Panopta globe at a place, with chosen layer ids turned on. zoom is a web-map zoom (2 world, 10 city, 16 street).")
async def show_in_panopta(place: str | None = None, lat: float | None = None, lon: float | None = None,
                          zoom: float = 10, layers: list[str] | None = None) -> dict:
    lat, lon, label = await where(place, lat, lon)
    return {"place": label, "url": view_link(lat, lon, clamp(zoom, 1, 19), layers)}


def main():
    logging.getLogger("httpx").setLevel(logging.WARNING)
    server.run("stdio")


if __name__ == "__main__":
    main()
