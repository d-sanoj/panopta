"""Every data layer and every upstream-backed route must answer each kind of upstream failure with a
readable JSON message (or an empty result), never an unhandled server error."""

import pytest

from app.services.feeds.catalog import LAYERS

DATA_LAYERS = sorted(layer.id for layer in LAYERS.values() if layer.mode == "data")
# Layers that need a point or box get one; the rest ignore the extra parameters.
AROUND = {"lat": 40.7128, "lon": -74.006, "west": -74.1, "south": 40.6, "east": -73.9, "north": 40.8}

ROUTES = [
    ("GET", "/api/v1/places", {"q": "Some Unknown Place Name"}),
    ("GET", "/api/v1/places", {"q": "Eiffel Tower"}),
    ("GET", "/api/v1/sky", {}),
    ("GET", "/api/v1/globe", {}),
    ("GET", "/api/v1/keys", {}),
    ("GET", "/api/v1/countries/facts", {"name": "France"}),
    ("GET", "/api/v1/buildings/overture/14/11762/7380", {}),
    ("GET", "/api/v1/buildings/landmarks/14/4823/6160", {}),
    ("GET", "/api/v1/layers", {}),
    ("GET", "/api/v1/flight/briefing", {"lat": 51.47, "lon": -0.45, "altitude_ft": 35000, "track": 270, "dest_lat": 40.64, "dest_lon": -73.78}),
    ("GET", "/api/v1/annotations", {}),
    ("GET", "/api/v1/aircraft/search", {"q": "UAL123"}),
    ("GET", "/api/v1/aircraft/search", {"q": "a1b2c3"}),
    ("GET", "/api/v1/vessels/230184000/track", {}),
]


def readable(response):
    if response.status_code in (200, 204):
        return True
    assert response.status_code != 500, f"unhandled error: {response.text[:300]}"
    assert response.headers.get("content-type", "").startswith("application/json"), response.text[:200]
    detail = response.json().get("detail")
    assert detail, "an error needs a message"
    return True


@pytest.mark.parametrize("layer_id", DATA_LAYERS)
def test_layer_survives_upstream_failure(failing_upstreams, layer_id):
    response = failing_upstreams.get(f"/api/v1/layers/{layer_id}/features", params=AROUND)
    assert readable(response), (failing_upstreams.failure, layer_id)
    if response.status_code == 200:
        assert "features" in response.json()


@pytest.mark.parametrize(("method", "path", "params"), ROUTES, ids=[f"{path}?{params}" for _, path, params in ROUTES])
def test_route_survives_upstream_failure(failing_upstreams, method, path, params):
    response = failing_upstreams.request(method, path, params=params)
    assert readable(response), (failing_upstreams.failure, path)
