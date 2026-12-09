from app.models.globe import CityViewpoint, GlobeConfiguration, Viewpoint
from app.services.feeds import optional


def get_globe_configuration(countries_url: str, imagery_tile_url: str) -> GlobeConfiguration:
    return GlobeConfiguration(
        home=Viewpoint(name="World view", longitude=7, latitude=24),
        viewpoints=[
            Viewpoint(name="North America", longitude=-104, latitude=38),
            Viewpoint(name="South America", longitude=-60, latitude=-16),
            Viewpoint(name="Europe", longitude=15, latitude=48),
            Viewpoint(name="Africa", longitude=19, latitude=5),
            Viewpoint(name="Asia", longitude=90, latitude=34),
            Viewpoint(name="Oceania", longitude=146, latitude=-24),
            Viewpoint(name="Antarctica", longitude=0, latitude=-74),
        ],
        cities=[
            CityViewpoint(id="new-york", name="New York", longitude=-73.9857, latitude=40.754, bearing=-25),
            CityViewpoint(id="boston", name="Boston", longitude=-71.0598, latitude=42.3597, bearing=-18),
            CityViewpoint(id="paris", name="Paris", longitude=2.3486, latitude=48.8534, bearing=-22),
            CityViewpoint(id="toronto", name="Toronto", longitude=-79.3805, latitude=43.6476, bearing=-17),
            CityViewpoint(id="hong-kong", name="Hong Kong", longitude=114.1575, latitude=22.2794, bearing=-22),
            CityViewpoint(id="london", name="London", longitude=-0.081, latitude=51.5125, bearing=-28),
            CityViewpoint(id="mumbai", name="Mumbai", longitude=72.8278, latitude=19.0079, bearing=-21),
            CityViewpoint(id="singapore", name="Singapore", longitude=103.853, latitude=1.2812, bearing=-26),
            CityViewpoint(id="tokyo", name="Tokyo", longitude=139.6925, latitude=35.6902, bearing=-29),
        ],
        street_tiles_url="https://tiles.openfreemap.org/planet",
        street_glyphs_url="https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
        elevation_tile_url="https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png",
        satellite_tile_url="https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg",
        countries_url=countries_url,
        imagery_tile_url=imagery_tile_url,
        map_attribution="Natural Earth",
        map_attribution_url="https://www.naturalearthdata.com/",
        traffic_flow_tiles_url="/api/v1/tiles/tomtom-flow/{z}/{x}/{y}.pbf" if optional.TOMTOM_KEY else None,
        photorealistic="google" if (optional.GOOGLE_MAPS_KEY or optional.GOOGLE_MAPS_BROWSER_KEY) else "cesium" if optional.CESIUM_ION_TOKEN else None,
        cesium_ion_token=None if (optional.GOOGLE_MAPS_KEY or optional.GOOGLE_MAPS_BROWSER_KEY) else (optional.CESIUM_ION_TOKEN or None),
        google_browser_key=optional.GOOGLE_MAPS_BROWSER_KEY or None,
    )
