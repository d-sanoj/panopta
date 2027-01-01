"""Connecting without any setup: the MCP tools the web app serves itself, the add-on for the Claude app, and the way in
for an app that has only a terminal. All of it is for this computer only."""

import io
import json
import shutil
import subprocess
import zipfile

import httpx
import pytest

from mcpkit import free_port, real_app

from app import mcp_server as mcp
from app.controllers import annotations
from app.services import addon, map_tools

HEADERS = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}


def call(name, **arguments):
    return {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": arguments}}


@pytest.fixture(scope="module")
def globe():
    """The real web app at a port of its own, as it runs on someone's computer."""
    with real_app() as url:
        yield url


def test_the_web_app_serves_every_tool_itself(globe):
    listed = httpx.post(f"{globe}/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, headers=HEADERS).json()["result"]["tools"]
    assert {"connect_globe", "control_globe", "query_layer"} <= {one["name"] for one in listed}
    # Its links and its own requests go to the address it was reached at, not to the usual port.
    made = httpx.post(f"{globe}/mcp", json=call("show_in_panopta", lat=48.8, lon=2.3), headers=HEADERS).json()["result"]
    assert json.loads(made["content"][0]["text"])["url"].startswith(f"{globe}/?")
    wrong = httpx.post(f"{globe}/mcp", json=call("connect_globe", code="ZZZZ-ZZZZ"), headers=HEADERS).json()["result"]
    assert wrong["isError"] and "not valid" in wrong["content"][0]["text"]


@pytest.mark.parametrize("headers", [{"Host": "evil.example"}, {"Origin": "https://evil.example"}, {"Origin": "http://127.0.0.1:9"}, {"Origin": "null"}, {"Sec-Fetch-Site": "cross-site"}])
@pytest.mark.parametrize("path", ["/mcp", "/api/v1/live/connect?terminal=true"])
def test_no_web_page_and_no_other_host_gets_in(globe, path, headers):
    if path != "/mcp" and "Origin" in headers:
        pytest.skip("the code is the permission there, and a page elsewhere cannot send JSON without asking first")
    body = call("list_layers") if path == "/mcp" else {"code": "ZZZZ-ZZZZ"}
    assert httpx.post(f"{globe}{path}", json=body, headers={**HEADERS, **headers}).status_code == 403


def test_the_apps_own_token_is_not_lent_to_a_client(globe, monkeypatch):
    monkeypatch.setattr(annotations, "TOKEN", "board-token")
    monkeypatch.setattr(mcp, "TOKEN", "board-token")
    pin = call("add_annotation", lat=1, lon=2, label="test")
    refused = httpx.post(f"{globe}/mcp", json=pin, headers=HEADERS).json()["result"]
    assert refused["isError"] and "token" in refused["content"][0]["text"].lower()
    asked = httpx.post(f"{globe}/mcp", json=call("remove_annotation", annotation_id=999999), headers={**HEADERS, "X-Annotations-Token": "board-token"}).json()["result"]
    assert "404" in asked["content"][0]["text"]  # let in, and there is no such pin


def test_a_terminal_is_told_how_to_go_on(globe):
    made = httpx.post(f"{globe}/api/v1/live/open", json={}, headers={"Origin": globe}).json()
    held = httpx.post(f"{globe}/api/v1/live/connect?terminal=true", json={"code": made["code"]}).json()
    command = next(line for line in held["use_the_tools"].splitlines() if line.startswith("curl"))
    assert f"{globe}/api/v1/live/run" in command and held["connection"] in command
    body = json.loads(command[command.index("-d '") + 4:-1])
    assert body["calls"][0]["tool"] in {one["name"] for one in map_tools.schemas()}
    again = httpx.post(f"{globe}/api/v1/live/open", json={}, headers={"Origin": globe}).json()
    assert "use_the_tools" not in httpx.post(f"{globe}/api/v1/live/connect", json={"code": again["code"]}).json()  # MCP clients have their own way


# --- The add-on for the Claude app -------------------------------------------------------------------------

def bridge(folder, *messages):
    sent = "".join(f"{one if isinstance(one, str) else json.dumps(one)}\n" for one in messages)
    done = subprocess.run([shutil.which("node"), str(folder / "index.js")], input=sent, capture_output=True, text=True, timeout=30)
    assert done.returncode == 0 and not done.stderr, done.stderr
    return {one.get("id"): one for one in map(json.loads, done.stdout.splitlines())}


@pytest.mark.skipif(not shutil.which("node"), reason="needs Node, which the Claude app brings")
def test_the_addon_passes_requests_to_panopta(globe, tmp_path):
    answer = httpx.get(f"{globe}/api/v1/connect/panopta.mcpb")
    assert 'filename="panopta.mcpb"' in answer.headers["content-disposition"]
    with zipfile.ZipFile(io.BytesIO(answer.content)) as pack:
        pack.extractall(tmp_path)
    manifest = json.loads((tmp_path / "manifest.json").read_text())
    assert manifest["server"]["entry_point"] == "index.js" and len(manifest["tools"]) > 50
    heard = bridge(tmp_path, {"jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}},
                   {"jsonrpc": "2.0", "method": "notifications/initialized"}, {"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
                   {**call("show_in_panopta", lat=1, lon=2), "id": 2}, {"jsonrpc": "2.0", "id": 3, "method": "evil/thing"}, "{not json", "[]")
    assert heard[0]["result"]["protocolVersion"] == "2025-06-18" and "query_layer" in heard[0]["result"]["instructions"]
    assert len(heard[1]["result"]["tools"]) == len(manifest["tools"])
    assert globe in heard[2]["result"]["content"][0]["text"]
    assert heard[3]["error"]["code"] == -32601 and heard[None]["error"]["code"] in (-32700, -32600)


@pytest.mark.skipif(not shutil.which("node"), reason="needs Node, which the Claude app brings")
def test_the_addon_says_when_panopta_is_closed(tmp_path):
    with zipfile.ZipFile(io.BytesIO(addon.build(f"http://127.0.0.1:{free_port()}", [{"name": "list_layers", "inputSchema": {"type": "object"}}], ""))) as pack:
        pack.extractall(tmp_path)
    heard = bridge(tmp_path, {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, {**call("list_layers"), "id": 2})
    assert [one["name"] for one in heard[1]["result"]["tools"]] == ["list_layers"]  # Claude still knows what there is
    assert heard[2]["result"]["isError"] and "Panopta is not open" in heard[2]["result"]["content"][0]["text"]
