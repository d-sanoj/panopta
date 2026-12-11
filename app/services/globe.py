from app.models.globe import CityMesh, CityViewpoint, GlobeConfiguration, Viewpoint
from app.services import overture
from app.services.feeds import optional


def get_globe_configuration(countries_url: str) -> GlobeConfiguration:
    return GlobeConfiguration(
        local_building_archive=overture.LOCAL_ARCHIVE is not None,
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
            CityViewpoint(id="helsinki", name="Helsinki", longitude=24.9545, latitude=60.1696, bearing=28),
            CityViewpoint(id="lyon", name="Lyon", longitude=4.829, latitude=45.763, bearing=23),
        ],
        city_meshes=[
            CityMesh(id="hong-kong", name="Hong Kong", longitude=114.1575, latitude=22.2828, bearing=23,
                     tileset="https://data.map.gov.hk/api/3d-data/3dtiles/f2/tileset.json",
                     attribution="3D Visualisation Map © Lands Department, Government of the Hong Kong SAR",
                     terms="https://p1hosting.csdi.gov.hk/csdi-webpage/apidoc/3d-visualisation-map-api"),
            CityMesh(id="helsinki", name="Helsinki", longitude=24.9545, latitude=60.1696, bearing=28,
                     tileset="https://kartta.hel.fi/3d/mesh/Helsinki_2024/tileset.json",
                     attribution="Helsinki 3D Mesh © City of Helsinki (CC BY 4.0)",
                     terms="https://www.hel.fi/en/decision-making/information-on-helsinki/maps-and-geospatial-data/helsinki-3d"),
            CityMesh(id="lyon", name="Lyon", longitude=4.829, latitude=45.763, bearing=23,
                     tileset="https://data.grandlyon.com/files/grandlyon/2023/mesh/tileset.json",
                     attribution="Photomaillage 3D 2023 © Métropole de Lyon (Open Licence 2.0)",
                     terms="https://www.data.gouv.fr/datasets/photomaillage-3d-de-la-metropole-de-lyon"),
        ],
        street_tiles_url="https://tiles.openfreemap.org/planet",
        street_glyphs_url="https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
        elevation_tile_url="https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png",
        satellite_tile_url="https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg",
        countries_url=countries_url,
        map_attribution="Natural Earth",
        map_attribution_url="https://www.naturalearthdata.com/",
        traffic_flow_tiles_url="/api/v1/tiles/tomtom-flow/{z}/{x}/{y}.pbf" if optional.TOMTOM_KEY else None,
        photorealistic="google" if (optional.GOOGLE_MAPS_KEY or optional.GOOGLE_MAPS_BROWSER_KEY) else "cesium" if optional.CESIUM_ION_TOKEN else None,
        cesium_ion_token=None if (optional.GOOGLE_MAPS_KEY or optional.GOOGLE_MAPS_BROWSER_KEY) else (optional.CESIUM_ION_TOKEN or None),
        google_browser_key=optional.GOOGLE_MAPS_BROWSER_KEY or None,
        street_view_browser_key=optional.GOOGLE_STREET_VIEW_EMBED_KEY or None,
    )
