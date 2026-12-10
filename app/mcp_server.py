"""MCP server for the globe: lets an agent read layers, search places, check satellite passes
and drop annotations that appear on every open globe.

Run it next to the web app (it talks to the app's HTTP API):

    uv run python -m app.mcp_server

GLOBE_URL points it at the app (default http://127.0.0.1:4173). ANNOTATIONS_TOKEN is sent if set.
"""

import os
from typing import Any

import logging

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
        "search places, and add annotations that appear on every open globe. Call list_layers first to find layer ids. "
        "Local layers need lat and lon."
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


def main():
    logging.getLogger("httpx").setLevel(logging.WARNING)
    server.run("stdio")


if __name__ == "__main__":
    main()
