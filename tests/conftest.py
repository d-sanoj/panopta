"""Shared test setup: no test may reach the internet, and upstream answers are simulated with respx."""

import ipaddress
import os
import socket
import tempfile
from pathlib import Path

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

# Tests read the data as shipped, never this machine's refreshed copies, and never start a refresh.
os.environ["DATA_REFRESH"] = "off"
os.environ["DATA_REFRESH_DIR"] = tempfile.mkdtemp(prefix="panopta-data-")

_connect = socket.socket.connect


def _local_only(self, address):
    host = address[0] if isinstance(address, tuple) else address
    try:
        if isinstance(host, str) and (host == "localhost" or ipaddress.ip_address(host).is_loopback):
            return _connect(self, address)
    except ValueError:
        pass  # a name, not an address: refused below
    raise ConnectionRefusedError(f"tests may not reach the network ({host})")


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    monkeypatch.setattr(socket.socket, "connect", _local_only)


# The aircraft type table is kept on disk; tests (and the app they start) never touch the real one.
from app.services import aircraft_types  # noqa: E402

aircraft_types.reset_for_tests(Path(tempfile.mkdtemp(prefix="panopta-types-")) / "aircraft-types.json")

# So are the last worldwide aircraft positions: with them, a test's answer would depend on what flew here a moment ago.
from app.services.feeds import aviation  # noqa: E402

# Orbits kept from the last visit to CelesTrak or Horizons are this machine's too.
from app.services.feeds import far_spacecraft, orbits  # noqa: E402

orbits.CACHE_DIR = Path(tempfile.mkdtemp(prefix="panopta-orbits-"))
far_spacecraft.CACHE_DIR = Path(tempfile.mkdtemp(prefix="panopta-horizons-"))
aviation.OPENSKY_CACHE = Path(tempfile.mkdtemp(prefix="panopta-opensky-")) / "opensky-states.json"


@pytest.fixture(autouse=True)
def fresh_aircraft_types(tmp_path):
    aircraft_types.reset_for_tests(tmp_path / "aircraft-types.json")
    yield


HTML_PAGE = b"<!doctype html><html><head><title>502 Bad Gateway</title></head><body><h1>Bad Gateway</h1></body></html>"

# Every way an upstream misbehaves that the app must turn into a readable answer.
FAILURES = {
    "timeout": lambda request: (_ for _ in ()).throw(httpx.ReadTimeout("simulated timeout", request=request)),
    "connect_error": lambda request: (_ for _ in ()).throw(httpx.ConnectError("simulated refusal", request=request)),
    "rate_limited": lambda request: httpx.Response(429, headers={"Retry-After": "1"}, text="Too Many Requests"),
    "server_error_html": lambda request: httpx.Response(502, headers={"Content-Type": "text/html"}, content=HTML_PAGE),
    "html_instead_of_data": lambda request: httpx.Response(200, headers={"Content-Type": "text/html"}, content=HTML_PAGE),
    "empty_body": lambda request: httpx.Response(200, content=b""),
    "empty_json": lambda request: httpx.Response(200, json={}),
}


@pytest.fixture(params=list(FAILURES), scope="module")
def failing_upstreams(request):
    """The app with every outbound HTTP request answered by one failure mode."""
    from app.main import app

    with respx.mock(assert_all_called=False, assert_all_mocked=True) as router:
        router.route().mock(side_effect=FAILURES[request.param])
        with TestClient(app, raise_server_exceptions=False) as client:
            client.failure = request.param
            yield client


@pytest.fixture(scope="module")
def app_client():
    """The app with outbound HTTP refused, for routes that should not need the network."""
    from app.main import app

    with respx.mock(assert_all_called=False) as router:
        router.route().mock(side_effect=FAILURES["connect_error"])
        with TestClient(app, raise_server_exceptions=False) as client:
            yield client


@pytest.fixture
async def feed():
    """A fresh FeedClient (empty cache) for one test; upstreams are mocked with respx in the test."""
    from app.services.feeds.http import FeedClient

    client = FeedClient()
    yield client
    await client.http.aclose()


@pytest.fixture
def app_with():
    """Start the app with chosen upstreams answering (everything else refused), seen from a local browser:
    `client = app_with(("GET", r"regex", answer(...)), ...)`. The client's `calls` lists outbound requests."""
    import contextlib

    from app.main import app
    from feedkit import add_routes

    stack = contextlib.ExitStack()

    def start(*routes, local=True):
        router = stack.enter_context(respx.mock(assert_all_called=False))
        add_routes(router, routes)
        router.route().mock(side_effect=FAILURES["connect_error"])
        where = {"base_url": "http://127.0.0.1:4173", "client": ("127.0.0.1", 50000)} if local else {}
        client = stack.enter_context(TestClient(app, raise_server_exceptions=False, **where))
        client.calls = router.calls
        return client

    yield start
    stack.close()


@pytest.fixture
def globe(monkeypatch):
    """The address of the real web app on this computer, with the MCP server pointed at it."""
    from app import mcp_server as mcp
    from app.services import live
    from mcpkit import point_at, real_app

    live.LIVE.__init__()  # one fresh pairing board per test
    monkeypatch.setattr(live, "WAIT_SECONDS", 1)  # short long polls, so the server stops at once
    with real_app() as url:
        point_at(monkeypatch, mcp, url)
        yield url
    live.LIVE.__init__()
