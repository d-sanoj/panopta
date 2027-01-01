"""Helpers for the MCP tests: run the real Panopta app, or Panopta's MCP server over HTTP, on a loopback port in a thread.

Outside hosts stay unreachable: every request that leaves this computer is answered by a failure the test chooses
(refused by default), so the app goes through its real failure paths, and nothing reaches the internet.
"""

import contextlib
import math
import socket
import threading
import time

import httpx
import respx
import uvicorn


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def refused(request):
    raise httpx.ConnectError("refused in tests", request=request)


@contextlib.contextmanager
def serving(app, port=None):
    """An ASGI app on http://127.0.0.1:port in a thread, for as long as the block runs."""
    port = port or free_port()
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning", lifespan="on"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    for _ in range(600):
        if server.started:
            break
        time.sleep(0.05)
    assert server.started, "the server did not start"
    try:
        yield server, port
    finally:
        server.should_exit = True
        thread.join(15)


@contextlib.contextmanager
def real_app(upstream=refused):
    """The real web app on loopback, with every outside host answered by `upstream`. Yields its base URL."""
    from app.main import app

    with respx.mock(assert_all_called=False, assert_all_mocked=True) as router:
        router.route(host="127.0.0.1").pass_through()
        router.route(host="localhost").pass_through()
        router.route().mock(side_effect=upstream)
        with serving(app) as (_, port):
            yield f"http://127.0.0.1:{port}"


def point_at(monkeypatch, mcp, url):
    """Make the MCP server talk to the app at `url`."""
    monkeypatch.setattr(mcp, "GLOBE_URL", url)
    monkeypatch.setattr(mcp, "API", f"{url}/api/v1")


# --- Hostile arguments, by JSON schema type ------------------------------------------------------------------

LONG = "x" * 100_000
TEXTS = ["", " ", "\x00", "\x1b[31m", "../../status", "../../../annotations", "..", ".", "a?b=1#c", "%2e%2e%2fstatus", "/etc/passwd",
         LONG, "🛰️日本語\u202eevil", "'; DROP TABLE x;--", "<script>alert(1)</script>", "{{7*7}}", "\n\r\t", "London"]
NUMBERS = [math.nan, math.inf, -math.inf, 1e308, -1e308, 0, -0.0, 91, -181, 5e-324, "12", True, None, [], {}]
INTEGERS = [-1, 0, 2**63, -(2**63), 10**30, 1.5, "3", True, None]
BOOLEANS = ["yes", 0, None, 2]
ARRAYS = [[], [[]], [[1]], [["a", "b"]], [[math.nan, math.nan], [math.inf, 0], [0, 0]], [[0, 0]] * 50_000, "x", {"a": 1}, [[[[[]]]]], None]
OBJECTS = [{}, [], "x", None, {"a": {"b": {"c": [1] * 10}}}]
PLAIN = {"string": "London", "number": 1.0, "integer": 1, "boolean": True, "array": [[0, 0], [1, 0], [0, 1]], "object": {}}


def kinds(spec):
    """The JSON types a parameter's schema allows."""
    if kind := spec.get("type"):
        return [kind] if isinstance(kind, str) else list(kind)
    found = [kind for one in spec.get("anyOf", ()) for kind in kinds(one)]
    if "$ref" in spec or "properties" in spec:
        found.append("object")
    return found or ["object"]


def hostile(spec):
    values = []
    for kind, options in (("string", TEXTS), ("number", NUMBERS), ("integer", INTEGERS), ("boolean", BOOLEANS), ("array", ARRAYS), ("object", OBJECTS)):
        if kind in kinds(spec):
            values += options
    return values


def cases(schema):
    """Arguments for one tool: each required argument missing, an unknown one, and every hostile value of each in turn."""
    properties, required = schema.get("properties", {}), schema.get("required", [])
    usual = {name: PLAIN[kinds(properties[name])[0]] for name in required}
    yield {**usual, "not_an_argument": 1}
    for name in required:
        yield {key: value for key, value in usual.items() if key != name}
    for name, spec in properties.items():
        for value in hostile(spec):
            yield {**usual, name: value}


# What a model must never read: the library's bare "Error executing tool x" (the reason was hidden), a Python
# internal, a server error, or a wall of what it sent echoed back.
INTERNALS = ("Traceback", "KeyError", "IndexError", "TypeError", "AttributeError", "NoneType", "not subscriptable", "object has no attribute",
             "index out of range", "unsupported operand", "Globe API 500", "This is a bug", "x" * 300)


def unexplained(text):
    """Why an error text fails the model, or None when it is a readable reason."""
    text = text.strip()
    if text.startswith("Error executing tool") and ":" not in text:
        return "the reason was hidden"
    if len(text) > 2000:
        return f"{len(text)} characters"
    return next((f"shows {word!r}" for word in INTERNALS if word in text), None)
