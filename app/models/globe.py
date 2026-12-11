from typing import Literal

from pydantic import BaseModel, Field


class Viewpoint(BaseModel):
    name: str
    longitude: float = Field(ge=-180, le=180)
    latitude: float = Field(ge=-85, le=85)


class CityViewpoint(Viewpoint):
    id: str
    bearing: float = Field(ge=-180, le=180)


class CityMesh(CityViewpoint):
    tileset: str
    attribution: str
    terms: str
    range_m: int = 2200
    # Outline rings ([lon, lat] in degrees) a country-wide tileset covers; None means the city box around the center.
    area: list[list[tuple[float, float]]] | None = None
    # Plain building models (no photo texture) take the scene's sun; photo meshes keep their baked light.
    lit: bool = False


class GlobeConfiguration(BaseModel):
    home: Viewpoint
    viewpoints: list[Viewpoint]
    cities: list[CityViewpoint]
    city_meshes: list[CityMesh] = Field(default_factory=list)
    local_building_archive: bool = False
    street_tiles_url: str
    street_glyphs_url: str
    elevation_tile_url: str
    satellite_tile_url: str
    countries_url: str
    map_attribution: str
    map_attribution_url: str
    # Vector traffic-flow tiles (relative speed per road), set when a TomTom key is configured.
    traffic_flow_tiles_url: str | None = None
    # Two-letter country code a CDN or proxy in front of the app reports for the visitor (for example
    # Cloudflare's CF-IPCountry). None when the app runs without one; the page then uses the time zone.
    country_hint: str | None = None
    # Google Photorealistic 3D Tiles: "google" when GOOGLE_MAPS_API_KEY is set (tiles come through this
    # server at /v1/3dtiles/root.json), "cesium" when only CESIUM_ION_TOKEN is set, otherwise None.
    photorealistic: Literal["google", "cesium"] | None = None
    # Only with "cesium": the ion token, which the browser needs to open the asset.
    cesium_ion_token: str | None = None
    # A referrer-restricted Google key for the browser: with it the 3D tiles load straight from Google
    # (HTTP/2, many at once) instead of one by one through this server.
    google_browser_key: str | None = None
    street_view_browser_key: str | None = None


class Health(BaseModel):
    status: Literal["ok"] = "ok"
