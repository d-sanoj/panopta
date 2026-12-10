"""Helpers for feed tests: answer a loader's upstream calls with canned responses and check what it returns."""

import json
import re
from types import SimpleNamespace

import httpx
import respx

from app.models.layers import Feature

GEOMETRIES = {"Point", "LineString", "MultiLineString", "Polygon", "MultiPolygon"}


def answer(body=None, status=200, **kwargs):
    """A response from a Python object (JSON), bytes or str."""
    if isinstance(body, (bytes, str)):
        return httpx.Response(status, content=body.encode() if isinstance(body, str) else body, **kwargs)
    return httpx.Response(status, json=body, **kwargs)


async def run(loader, feed, *args, routes=(), **kwargs):
    """Call `loader(feed, *args)` with only the listed upstreams reachable: (method, url regex, response or
    callable). An upstream the test did not expect fails the test."""
    with respx.mock(assert_all_mocked=True, assert_all_called=False) as router:
        for method, pattern, response in routes:
            route = router.route(method=method, url__regex=pattern)
            if callable(response) and not isinstance(response, httpx.Response):
                route.mock(side_effect=response)
            else:
                route.mock(return_value=response)
        result = await loader(feed, *args, **kwargs)
        # respx empties its call log when the mock closes: keep a copy for the test to inspect.
        return result, SimpleNamespace(calls=list(router.calls))


def valid(features, at_least=1):
    """Every feature is a GeoJSON feature with a known geometry, finite coordinates and a title."""
    features = list(features)
    assert len(features) >= at_least, f"expected at least {at_least} features, got {len(features)}"
    for feature in features:
        assert isinstance(feature, Feature)
        assert feature.geometry["type"] in GEOMETRIES
        flat = json.dumps(feature.geometry["coordinates"])
        assert "NaN" not in flat and "Infinity" not in flat
        if feature.geometry["type"] == "Point":
            lon, lat = feature.geometry["coordinates"][:2]
            assert -180 <= lon <= 180 and -90 <= lat <= 90
        assert feature.properties["title"]
        for key, value in feature.properties.items():
            if key in ("url", "photo") and value:
                assert value.startswith(("https://", "/api/v1/")), (key, value)
    return features


def by_title(features):
    return {feature.properties["title"]: feature for feature in features}


def url(regex_text):
    return re.escape(regex_text)


def add_routes(router, routes):
    for method, pattern, response in routes:
        route = router.route(method=method, url__regex=pattern)
        if callable(response) and not isinstance(response, httpx.Response):
            route.mock(side_effect=response)
        else:
            route.mock(return_value=response)
