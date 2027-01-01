"""Ask every data layer once and write down which sources answer.

    uv run python scripts/source_health.py [http://localhost:4173] [--out docs/SOURCE-HEALTH.md]

Goes through the running app, so its caches and limits apply. A layer that needs a key or a place is asked the way the
app would ask it. "Answered, empty" is not a fault: there may be no storm today. Nothing here is guessed: a layer that
was not asked says so.
"""

import argparse
import asyncio
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path

import httpx

TOGETHER, SECONDS = 4, 45
# Local layers are asked somewhere their source covers, when the catalog's own box does not say where.
PLACES = {"default": (40.75, -73.98)}


async def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("base", nargs="?", default="http://127.0.0.1:4173")
    parser.add_argument("--out", default=str(Path(__file__).parent.parent / "docs" / "SOURCE-HEALTH.md"))
    options = parser.parse_args()
    gate, rows = asyncio.Semaphore(TOGETHER), []
    async with httpx.AsyncClient(base_url=f"{options.base}/api/v1", timeout=SECONDS) as client:
        layers = {layer["id"]: layer for layer in (await client.get("/layers")).raise_for_status().json()}
        kinds = (await client.get("/capabilities/layers")).raise_for_status().json()

        async def ask(kind):
            layer = layers.get(kind["id"], {})
            if "count" not in kind["operations"]:
                rows.append((kind["id"], "Not asked", "", kind["reason"] or "a picture without rows; its tiles load in the browser"))
                return
            box = layer.get("bbox")
            lat, lon = ((box[1] + box[3]) / 2, (box[0] + box[2]) / 2) if box else PLACES["default"]
            async with gate:
                started = asyncio.get_running_loop().time()
                try:
                    answer = await client.get(f"/layers/{kind['id']}/features", params={"lat": round(lat, 3), "lon": round(lon, 3)})
                except httpx.HTTPError as error:
                    rows.append((kind["id"], "Failed", "", type(error).__name__))
                    return
                took = asyncio.get_running_loop().time() - started
            if answer.status_code != 200:
                detail = answer.json().get("detail", "") if "json" in answer.headers.get("content-type", "") else ""
                rows.append((kind["id"], "Needs a key" if answer.status_code == 503 and "key" in str(detail).lower() else "Failed", f"{took:.1f}", f"{answer.status_code}: {str(detail)[:140]}"))
                return
            found = answer.json()
            count = len(found["features"])
            rows.append((kind["id"], "Last good reading" if found.get("stale") else "Answered" if count else "Answered, empty", f"{took:.1f}", f"{count:,} records"))
        await asyncio.gather(*(ask(kind) for kind in kinds))
    rows.sort(key=lambda row: (["Failed", "Last good reading", "Needs a key", "Answered, empty", "Answered", "Not asked"].index(row[1]), row[0]))
    tally = Counter(row[1] for row in rows)
    lines = ["# Source health", "", f"Asked through the app on {datetime.now(UTC):%d %B %Y, %H:%M} UTC by `scripts/source_health.py`. One request per layer, so a failure can be a passing one.",
             "Layers that work around a point were asked in the middle of their area, or in New York when the catalog gives none.", "",
             "| Result | Layers |", "|---|---|", *(f"| {name} | {count} |" for name, count in tally.most_common()), "", "| Layer | Result | Seconds | Detail |", "|---|---|---|---|",
             *(f"| {name} | {state} | {took} | {detail.replace('|', '/')} |" for name, state, took, detail in rows), ""]
    Path(options.out).write_text("\n".join(lines), encoding="utf-8")
    print(dict(tally))


asyncio.run(main())
