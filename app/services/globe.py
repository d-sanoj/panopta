from app.models.globe import CityMesh, CityViewpoint, GlobeConfiguration, Viewpoint
from app.services import building_tilesets, overture
from app.services.feeds import optional


def _box(west, south, east, north):
    return [(west, south), (east, south), (east, north), (west, north)]


# Coarse outlines (a few km) of where the national building models have data, so they replace the generated
# buildings only there and not across the border (Busan, Antwerp, Cologne, Como stay procedural).
JAPAN = [_box(129.5, 30.9, 135.5, 36.0), _box(135.5, 33.4, 142.2, 41.4), _box(139.3, 41.3, 145.6, 45.6),
         _box(122.9, 24.0, 131.4, 30.9)]
NETHERLANDS = [[(3.36, 51.37), (3.8, 51.25), (4.25, 51.37), (4.8, 51.42), (5.1, 51.43), (5.5, 51.29), (5.69, 50.75),
                (6.02, 50.76), (6.08, 50.9), (6.17, 51.17), (6.2, 51.5), (5.95, 51.8), (6.4, 51.85), (6.83, 51.98),
                (6.7, 52.12), (7.06, 52.24), (6.9, 52.45), (7.05, 52.64), (7.2, 53.0), (7.2, 53.25), (6.9, 53.45),
                (5.5, 53.5), (4.7, 53.2), (4.5, 52.9), (4.4, 52.2), (3.9, 51.85), (3.4, 51.55)]]
SWITZERLAND = [[(5.96, 46.13), (6.8, 46.4), (7.0, 45.92), (7.55, 45.98), (7.9, 45.95), (8.4, 46.45), (8.75, 46.1),
                (9.0, 45.82), (9.25, 46.3), (9.45, 46.5), (10.15, 46.23), (10.45, 46.55), (10.49, 46.85), (9.6, 47.06),
                (9.56, 47.54), (9.0, 47.66), (8.6, 47.8), (8.4, 47.6), (7.6, 47.58), (7.0, 47.5), (6.85, 47.2),
                (6.1, 46.6)]]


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
            # Country-wide building models. Each one covers its whole box, so the procedural buildings step aside
            # anywhere inside it, not only near the city it flies to.
            CityMesh(id="plateau", name="Japan · PLATEAU (Tokyo)", longitude=139.7005, latitude=35.6905, bearing=-29,
                     tileset="/api/v1/buildings/plateau/tileset.json", attribution=building_tilesets.PLATEAU_ATTRIBUTION,
                     terms="https://www.mlit.go.jp/plateau/site-policy/", area=JAPAN, range_m=1600),
            CityMesh(id="3dbag", name="Netherlands · 3DBAG (Rotterdam)", longitude=4.4777, latitude=51.9225, bearing=-20,
                     # The archive keeps each release at one address. The "data" address moves there with the next release,
                     # by a redirect that browsers refuse.
                     tileset="https://archive.3dbag.nl/v20250903/cesium3dtiles/lod22/tileset.json",
                     attribution="3DBAG © 3D geoinformation group, TU Delft (CC BY 4.0)", terms="https://docs.3dbag.nl/en/copyright/",
                     area=NETHERLANDS, lit=True, range_m=1500),
            CityMesh(id="swissbuildings3d", name="Switzerland · swissBUILDINGS3D (Zürich)", longitude=8.5417, latitude=47.3769,
                     bearing=-24, tileset="https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/tileset.json",
                     attribution="swissBUILDINGS3D © swisstopo (open data)", terms="https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices",
                     area=SWITZERLAND, lit=True, range_m=1500),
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
