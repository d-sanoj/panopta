"""The MCP server as AI apps reach it: over HTTP on this computer and over stdin and stdout, with real clients and with
raw, broken and hostile protocol messages. Whatever arrives, the server answers with a JSON-RPC error or a refusal,
keeps serving, and is reachable from this computer only."""

import asyncio
import json
import os
from pathlib import Path
import queue
import subprocess
import sys
import threading
import time

import httpx
from mcp import Client, StdioServerParameters, stdio_client
import pytest

from mcpkit import free_port, point_at, real_app, serving

from app import mcp_server as mcp

ROOT = Path(__file__).resolve().parent.parent
HEADERS = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}
INIT = {"jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "test", "version": "1"}}}


@pytest.fixture(scope="module")
def mcp_http():
    """Panopta's MCP server over HTTP, as `python -m app.mcp_server --http PORT` serves it. Its globe is not running."""
    port = free_port()
    # Port 9 answers nobody. The usual address would find the developer's own Panopta when that is running.
    with pytest.MonkeyPatch.context() as patch, serving(mcp.http_app(port), port) as (server, _):
        point_at(patch, mcp, "http://127.0.0.1:9")
        yield f"http://127.0.0.1:{port}", port, server


def post(url, *, body=None, content=None, headers=HEADERS, method="POST"):
    return httpx.request(method, url, json=body, content=content, headers=headers, timeout=20)


# (what is sent, status, JSON-RPC error code or None for a result)
PROTOCOL = [
    ("initialize", {"body": INIT}, 200, None),
    ("ping", {"body": {"jsonrpc": "2.0", "id": 9, "method": "ping"}}, 200, None),
    ("not JSON", {"content": b"{not json"}, 400, -32700),
    ("an empty body", {"content": b""}, 400, -32700),
    ("a body nested 100,000 deep", {"content": b"[" * 100_000 + b"]" * 100_000}, 400, -32700),
    ("a lone surrogate", {"content": b'{"jsonrpc":"2.0","id":3,"method":"ping","params":{"x":"\\ud800"}}'}, 400, -32700),
    ("a batch", {"body": [INIT, INIT]}, 400, -32600),
    ("JSON-RPC 1.0", {"body": {**INIT, "jsonrpc": "1.0"}}, 400, -32600),
    ("no method", {"body": {"jsonrpc": "2.0", "id": 3}}, 400, -32600),
    ("params that are a list", {"body": {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": [1, 2]}}, 400, -32600),
    ("an unknown method", {"body": {"jsonrpc": "2.0", "id": 3, "method": "evil/thing"}}, 200, -32601),
    ("arguments that are text", {"body": {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "list_layers", "arguments": "x"}}}, 200, -32602),
    ("a notification", {"body": {"jsonrpc": "2.0", "method": "notifications/initialized"}}, 202, None),
]


@pytest.mark.parametrize(("what", "send", "status", "code"), PROTOCOL, ids=[row[0] for row in PROTOCOL])
def test_raw_protocol_messages(mcp_http, what, send, status, code):
    url, *_ = mcp_http
    response = post(f"{url}/mcp", **send)
    assert response.status_code == status, (what, response.text[:300])
    if status == 202:
        return
    answer = response.json()
    assert answer["jsonrpc"] == "2.0"
    assert (answer.get("error") or {}).get("code") == code, answer


def test_tool_errors_over_raw_http(mcp_http):
    url, *_ = mcp_http
    unknown = post(f"{url}/mcp", body={"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "nope", "arguments": {}}}).json()
    assert unknown["result"]["isError"] and "Unknown tool" in unknown["result"]["content"][0]["text"]
    nan = post(f"{url}/mcp", content=b'{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"show_in_panopta","arguments":{"lat":NaN,"lon":2}}}').json()
    assert nan["result"]["isError"] and "lat must be a finite number" in nan["result"]["content"][0]["text"]
    down = post(f"{url}/mcp", body={"jsonrpc": "2.0", "id": 6, "method": "tools/call", "params": {"name": "provider_status", "arguments": {}}}).json()
    assert down["result"]["isError"] and "not answering at http://127.0.0.1:9" in down["result"]["content"][0]["text"]


@pytest.mark.parametrize(("headers", "status"), [
    ({"Host": "evil.example"}, 421),                       # DNS rebinding: a web page's name pointed at this computer
    ({"Host": "localhost:1"}, 421),
    ({"Origin": "http://evil.example"}, 403),               # a web page in the browser
    ({"Origin": "null"}, 403),
    ({"Origin": "http://localhost:1"}, 403),
    ({"Content-Type": "text/plain"}, 400),
])
def test_only_this_computer_and_no_web_page_may_use_it(mcp_http, headers, status):
    url, *_ = mcp_http
    assert post(f"{url}/mcp", body=INIT, headers={**HEADERS, **headers}).status_code == status


def test_it_listens_on_loopback_only_and_limits_bodies(mcp_http):
    url, port, server = mcp_http
    assert {sock.getsockname()[0] for one in server.servers for sock in one.sockets} == {"127.0.0.1"}
    assert post(f"{url}/mcp", body=INIT, headers={**HEADERS, "Origin": f"http://localhost:{port}"}).status_code == 200
    assert post(f"{url}/mcp", content=b'{"a":"' + b"x" * 2_000_000 + b'"}').status_code == 413
    for method in ("GET", "DELETE", "PUT"):
        assert post(f"{url}/mcp", method=method, body=INIT).status_code == 405
    assert post(f"{url}/", body=INIT).status_code == 404
    assert post(f"{url}/mcp/../etc/passwd", body=INIT).status_code == 404


def test_hundreds_of_requests_at_once_over_http(mcp_http):
    url, *_ = mcp_http

    async def burst():
        async with httpx.AsyncClient(timeout=60, limits=httpx.Limits(max_connections=100)) as client:
            async def one(number):
                body = {"jsonrpc": "2.0", "id": number, "method": "tools/call", "params": {"name": "show_in_panopta", "arguments": {"lat": number % 80, "lon": 1}}}
                return (await client.post(f"{url}/mcp", json=body, headers=HEADERS)).json()
            return await asyncio.gather(*(one(number) for number in range(300)))

    answers = asyncio.run(burst())
    assert sorted(one["id"] for one in answers) == list(range(300))
    assert all(not one["result"]["isError"] and f"c={one['id'] % 80}.0000," in one["result"]["structuredContent"]["url"] for one in answers)


async def test_a_real_http_client_against_the_real_app(monkeypatch):
    """The MCP client library over streamable HTTP, to the MCP server, to the real web app, to failing upstreams."""
    with real_app() as globe:
        point_at(monkeypatch, mcp, globe)
        port = free_port()
        with serving(mcp.http_app(port), port):
            async with Client(f"http://127.0.0.1:{port}/mcp") as client:
                await _check_client(client)


async def _check_client(client):
    tools = (await client.list_tools()).tools
    assert len(tools) >= 50 and all(tool.input_schema.get("additionalProperties") is False for tool in tools)
    layers = await client.call_tool("list_layers", {"category": "hazards"})
    assert not layers.is_error and any(row["id"] == "earthquakes" for row in layers.structured_content["result"])
    down = await client.call_tool("get_earthquakes", {})
    assert down.is_error and "This is not a count of zero" in down.content[0].text
    link = await client.call_tool("show_in_panopta", {"place": "London", "layers": ["flights"]})
    assert not link.is_error and link.structured_content["url"].endswith("layers=flights")
    answers = await asyncio.gather(*(client.call_tool("describe_layer", {"layer": "flights", "lat": 51.5, "lon": -0.1}) for _ in range(30)))
    assert all(answer.content for answer in answers)


# --- stdin and stdout -----------------------------------------------------------------------------------------------

def stdio_server(env):
    return subprocess.Popen([sys.executable, "-m", "app.mcp_server"], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, env={**os.environ, **env})


def test_stdio_survives_garbage_and_ends_with_its_input():
    process = stdio_server({"GLOBE_URL": "http://127.0.0.1:9"})
    lines = [b"garbage{{{", json.dumps(INIT).encode(), json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}).encode(),
             b"\xff\xfe\x00 not UTF-8", b"[1,2,3]", b'{"jsonrpc":"2.0","id":2,"method":"ping"}',
             b'{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_layer_features","arguments":{"layer_id":"x","lat":NaN,"lon":1}}}',
             b'{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"provider_status","arguments":{}}}',
             b'{"jsonrpc":"2.0","id":5,"method":"ping"}']
    answers = {}
    try:
        process.stdin.write(b"\n".join(lines) + b"\n")
        process.stdin.flush()
        said = queue.Queue()  # read in a thread, so a server that stops answering fails the test instead of hanging it
        threading.Thread(target=lambda: [said.put(line) for line in iter(process.stdout.readline, b"")], daemon=True).start()
        deadline = time.monotonic() + 60
        while len(answers) < 5 and time.monotonic() < deadline:
            try:
                one = json.loads(said.get(timeout=max(0.1, deadline - time.monotonic())))
            except queue.Empty:
                break
            if one.get("id") is not None:
                answers[one["id"]] = one
        process.stdin.close()  # the client is gone: the server ends
        assert process.wait(30) == 0
    finally:
        process.kill()
    assert sorted(answers) == [1, 2, 3, 4, 5]
    assert answers[1]["result"]["serverInfo"]["name"] == "panopta"
    assert answers[2]["result"] == {} and answers[5]["result"] == {}
    assert "lat must be a finite number" in answers[3]["result"]["content"][0]["text"]
    assert "not answering at http://127.0.0.1:9" in answers[4]["result"]["content"][0]["text"]


async def test_a_real_stdio_client_against_the_real_app(monkeypatch):
    with real_app() as globe:
        parameters = StdioServerParameters(command=sys.executable, args=["-m", "app.mcp_server"], cwd=str(ROOT),
                                           env={**os.environ, "GLOBE_URL": globe})
        started = time.monotonic()
        async with Client(stdio_client(parameters)) as client:
            await _check_client(client)
        assert time.monotonic() - started < 120
