"""Talk to Panopta's MCP server as a real client would, over stdio and over local HTTP, against a running web app.

    uv run python scripts/mcp_check.py [http://localhost:4173]

Prints one line per check and exits non-zero when one fails. Uses live data, so counts change from run to run; when no
aircraft source answers, the checks that count aircraft say so and are left out, since that is not the connection's fault.
"""

import asyncio
import os
import sys
from time import perf_counter

import httpx
from mcp import Client, StdioServerParameters, stdio_client

GLOBE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:4173"
PORT = 4174
ENV = {**os.environ, "GLOBE_URL": GLOBE}
failed = 0


def say(name, ok, detail=""):
    global failed
    failed += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {name}{f': {detail}' if detail else ''}", flush=True)


def left_out(name):
    print(f"--   {name}: left out, no aircraft source answered", flush=True)


async def ask(client, tool, **arguments):
    started = perf_counter()
    answer = await client.call_tool(tool, arguments)
    return answer, answer.structured_content, round((perf_counter() - started) * 1000)


async def checks(client, how):
    tools = (await client.list_tools()).tools
    say(f"{how}: initialize and list tools", len(tools) > 50, f"{len(tools)} tools, {client.server_info.name}")
    refused, texas, ms = await ask(client, "query_layer", layer="flights", place="Texas")
    flying = bool(texas and texas.get("examined"))
    if flying:
        await aircraft(client, how, texas, ms)
    else:
        left_out(f"{how}: aircraft over Texas, over India and near Dallas")
        say(f"{how}: and that is said in words", bool(refused.content and refused.content[0].text), refused.content[0].text[:110])
    await the_rest(client, how)


async def aircraft(client, how, texas, ms):
    say(f"{how}: aircraft over Texas use its border", texas["place"]["kind"] == "region" and texas["matched"] > 0, f"{texas['matched']} matched of {texas['examined']}, {texas['returned']} returned, {ms} ms")
    if texas.get("result_id"):
        _, follow, ms = await ask(client, "query_layer", within=texas["result_id"], criteria={"sort": "ground_speed_kt", "limit": 1})
        fastest = follow["items"][0]["title"] if follow.get("items") else "none"
        say(f"{how}: a follow-up searches the same results", follow["examined"] == texas["matched"], f"fastest {fastest}, {ms} ms")
    else:  # nothing matched (no flights reachable), so there is no result to search again
        say(f"{how}: a follow-up searches the same results", False, "skipped: the first query matched nothing")
    _, india, _ = await ask(client, "query_layer", layer="flights", place="India")
    inside = all(6 < row["lat"] < 36 and 68 < row["lon"] < 98 for row in india["items"])
    say(f"{how}: India is not Texas", india["place"]["name"] == "India" and inside, f"{india['matched']} matched")
    _, dallas, ms = await ask(client, "query_layer", layer="flights", place="Dallas", radius_km=150, criteria={"sort": "ground_speed_kt", "limit": 5})
    speeds = [row["ground_speed_kt"] for row in dallas["items"]]
    say(f"{how}: five fastest within 150 km of Dallas", len(speeds) == 5 and speeds == sorted(speeds, reverse=True) and all(row["distance_km"] <= 150 for row in dallas["items"]), f"{speeds} of {dallas['matched']}, {ms} ms")


async def the_rest(client, how):
    _, both, ms = await ask(client, "run_workflow", workflow="compare_areas", arguments={"layer": "earthquakes", "places": ["Japan", "Chile", "Indonesia"]})
    say(f"{how}: a workflow", both["status"] == "done", f"{both['summary']}, {ms} ms")
    for name, tool, arguments, said in (
        ("an unknown argument is refused", "query_layer", {"layer": "flights", "regon": "Texas"}, "regon"),
        ("an unknown field lists the real ones", "query_layer", {"layer": "flights", "criteria": {"sort": "warp"}}, "ground_speed_kt"),
        ("an expired result says so", "query_layer", {"within": "long-gone"}, "expired"),
        ("a wrong code is refused", "connect_globe", {"code": "ZZZZ-ZZZZ"}, "not valid"),
    ):
        answer, _, _ = await ask(client, tool, **arguments)
        say(f"{how}: {name}", answer.is_error and said in answer.content[0].text, answer.content[0].text[:110])
    slow = asyncio.ensure_future(client.call_tool("situation_brief", {"place": "Norway"}))
    await asyncio.sleep(0.05)
    slow.cancel()
    await asyncio.gather(slow, return_exceptions=True)
    again, _, _ = await ask(client, "list_layers", category="Hazards")
    say(f"{how}: still answers after a cancelled call", not again.is_error)


async def main():
    async with Client(stdio_client(StdioServerParameters(command=sys.executable, args=["-m", "app.mcp_server"], env=ENV))) as client:
        await checks(client, "stdio")
    server = await asyncio.create_subprocess_exec(sys.executable, "-m", "app.mcp_server", "--http", str(PORT), env=ENV, stderr=asyncio.subprocess.DEVNULL)
    url = f"http://127.0.0.1:{PORT}/mcp"
    try:
        async with httpx.AsyncClient() as http:
            for _ in range(60):
                try:
                    await http.get(url)
                    break
                except httpx.HTTPError:
                    await asyncio.sleep(0.25)
            hello = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
            headers = {"accept": "application/json, text/event-stream"}
            strange = await http.post(url, json=hello, headers={**headers, "host": "evil.example"})
            foreign = await http.post(url, json=hello, headers={**headers, "origin": "https://evil.example"})
            say("http: other host names and pages are refused", strange.status_code in (400, 403, 421) and foreign.status_code == 403, f"{strange.status_code}, {foreign.status_code}")
        async with Client(url) as client:
            await checks(client, "http")
    finally:
        server.terminate()
        await server.wait()


asyncio.run(main())
sys.exit(bool(failed))
