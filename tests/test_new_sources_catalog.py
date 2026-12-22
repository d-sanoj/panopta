"""The catalog entries for the open-data round: every new layer is registered once, in a known category, with
a loader or tiles, and the opt-in and skipped sources stay visible as reference entries with their reason."""

import pytest

from app.services.feeds import catalog
from app.services.feeds.catalog import DATA_LOADERS, LAYERS, local_precision

NEW_DATA = ["sigmets", "g-airmets", "gliders", "fireballs", "meteors", "satnogs", "earth-photos", "moon", "solar-storms",
            "neutrinos", "magnetic-poles", "copernicus-ems", "nsw-fires", "avalanche-danger", "us-drought", "japan-quakes",
            "nz-quakes", "nz-volcanoes", "europe-power", "wind-turbines", "radio-spots", "tor-relays", "route-collectors",
            "argo-floats", "marine-forecast", "ocean-gliders", "marine-life", "ports", "icebergs", "meteorites",
            "ancient-places", "languages", "night-sky", "meteor-showers", "meteor-archive", "orbital-fireballs",
            "close-approaches", "solar-eclipses", "solar-measurements", "global-volcanoes", "landslides",
            "historical-tsunamis", "global-tide-gauges", "climate-stations", "atmospheric-co2", "gbif-occurrences",
            "british-stations", "goes-lightning", "tectonic-plate-boundaries", "rivers-and-lakes", "french-rail-stations",
            "osm-power-network"]
NEW_TILES = ["coral-bleaching", "africa-water", "africa-crops", "roman-empire", "earth-night-lights", "night-radiance", "volcanic-so2",
             "satellite-floods", "surface-water-satellite", "sea-ice", "sea-temperature", "settlement-extent", "forest-cover-loss"]
OPT_IN = {"pilot-reports": "AWC_PIREPS_ENABLED", "ionosphere": "GLOTEC_ENABLED", "smoke-plumes": "HMS_SMOKE_ENABLED"}
SKIPPED = ["gravitational-waves", "neutron-monitors", "home-seismometers",
           "magnetic-observatories", "bird-song", "whale-buoys", "hydrothermal-vents", "food-security",
           "weather-stations", "internet-censorship"]
CATEGORIES = {"Flights & space", "Oceans & nature", "Hazards", "Weather", "Cameras", "Street-level imagery", "Transport",
              "Infrastructure", "News", "Society", "Live radio & streams", "Maps & imagery"}


@pytest.mark.parametrize("layer_id", NEW_DATA)
def test_new_data_layers_have_a_loader_and_attribution(layer_id):
    layer = LAYERS[layer_id]
    assert layer.mode == "data" and layer_id in DATA_LOADERS
    assert layer.category in CATEGORIES
    assert layer.sources and all(source.url.startswith("https://") for source in layer.sources)
    assert layer.color and layer.color.startswith("#") and len(layer.color) == 7  # icons add their own alpha to this hex
    assert layer.refresh and layer.refresh >= 60


@pytest.mark.parametrize("layer_id", NEW_TILES)
def test_new_tile_layers_have_a_tile_template(layer_id):
    layer = LAYERS[layer_id]
    assert layer.mode == "tiles" and layer.tiles
    template = layer.tiles[0]
    assert template.startswith("https://")
    assert "{z}" in template or "{bbox-epsg-3857}" in template or "{bbox-epsg-4326}" in template


def test_the_coral_layer_asks_for_plain_degrees():
    template = LAYERS["coral-bleaching"].tiles[0]
    assert "srs=EPSG:4326" in template and "{bbox-epsg-4326}" in template and "version=1.1.1" in template


@pytest.mark.parametrize("layer_id", list(OPT_IN))
def test_opt_in_sources_are_reference_entries_until_switched_on(layer_id):
    layer = LAYERS[layer_id]
    assert layer.mode == "reference" and layer_id not in DATA_LOADERS
    assert OPT_IN[layer_id] in layer.access and OPT_IN[layer_id] in layer.description


@pytest.mark.parametrize("layer_id", SKIPPED)
def test_skipped_sources_say_why(layer_id):
    layer = LAYERS[layer_id]
    assert layer.mode == "reference" and layer.access.startswith("Not built:") and len(layer.description) > 40


def test_switching_a_source_on_registers_its_loader():
    async def loader(*_):
        return [], ""

    try:
        catalog.switch("test-opt-in", "Test", "Hazards", "Nowhere", "A test layer.", [("Test", "https://example.org/")],
                       "TEST_ENABLED", True, why="", loader=loader, refresh=600, color="#ffffff")
        assert LAYERS["test-opt-in"].mode == "data" and "TEST_ENABLED=1" in LAYERS["test-opt-in"].access
        assert DATA_LOADERS["test-opt-in"] is loader
    finally:
        LAYERS.pop("test-opt-in", None)
        DATA_LOADERS.pop("test-opt-in", None)


def test_a_layer_id_cannot_be_registered_twice():
    with pytest.raises(ValueError, match="twice"):
        catalog.add("sigmets", "Again", "Hazards", "x", "x", [("x", "https://example.org/")], tiles=["https://t.example/{z}/{x}/{y}"])


@pytest.mark.parametrize("layer_id, places", [("gliders", 2), ("wind-turbines", 4), ("marine-forecast", 1), ("ancient-places", 4)])
def test_local_layers_round_the_map_center_to_their_own_grid(layer_id, places):
    assert LAYERS[layer_id].local and local_precision(layer_id) == places


def test_local_layers_have_a_sensible_minimum_zoom():
    for layer_id in ("gliders", "wind-turbines", "marine-forecast", "ancient-places"):
        assert 3 <= LAYERS[layer_id].min_zoom <= 9


def test_no_new_layer_uses_the_orbit_property():
    # The satellite renderer claims any layer whose features carry "Altitude (km)"; a source module must not use it.
    from pathlib import Path

    for name in ("aviation_hazards", "disasters", "space_events", "power", "seas", "networks", "heritage"):
        code = [line for line in Path(f"app/services/feeds/{name}.py").read_text().splitlines() if not line.lstrip().startswith("#")]
        text = "\n".join(code)
        assert '"Altitude (km)":' not in text and "'Altitude (km)'" not in text, name
