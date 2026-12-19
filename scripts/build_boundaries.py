"""Pack Natural Earth outlines into app/data/boundaries.json.gz, the place areas the app can test points against.

    uv run python scripts/build_boundaries.py <folder>

The folder holds countries.json, states_provinces.json, regions.json and marine.json: Natural Earth 10m layers
(public domain, naturalearthdata.com) already simplified to about a kilometre. Rings are stored open, as whole
numbers of a thousandth of a degree, each vertex relative to the one before, which gzip packs well. Administrative
areas keep their holes; natural areas were published with outer rings only, so an island in a sea counts as sea.
"""

import gzip
import json
from pathlib import Path
import sys

OUT = Path(__file__).resolve().parent.parent / "app" / "data" / "boundaries.json.gz"
SOURCES = [("countries.json", "country"), ("states_provinces.json", "state"), ("regions.json", "natural"), ("marine.json", "water")]


def packed(ring, decimals, encoded):
    """One ring as [x, y, dx, dy, ...] in thousandths of a degree."""
    if encoded:  # already relative, flat, in 10^-decimals degrees
        x = y = 0
        points = []
        for dx, dy in zip(ring[::2], ring[1::2]):
            x, y = x + dx, y + dy
            points.append((round(x * 1000 / 10 ** decimals), round(y * 1000 / 10 ** decimals)))
    else:
        points = [(round(x * 1000), round(y * 1000)) for x, y, *_ in ring]
    flat, before = [], (0, 0)
    for point in points:
        if flat and point == before:
            continue
        flat += [point[0] - before[0], point[1] - before[1]]
        before = point
    return flat


def build(folder):
    rows, about = [], {}
    for name, group in SOURCES:
        data = json.loads((Path(folder) / name).read_text())
        meta = data["meta"]
        about[group] = {"url": meta["url"], "commit": meta["commit"]}
        encoded = group in ("country", "state")
        for item in data["features"]:
            parts = []
            for part in item["polygons"]:
                rings = [part] if not encoded and isinstance(part[0][0], (int, float)) else part
                rings = [packed(ring, item.get("d", meta.get("decimals", 3)), encoded) for ring in rings]
                parts.append([ring for ring in rings if len(ring) >= 6])
            # Answers are read aloud in plain English, so Bayern is listed as Bavaria and still found by either name.
            title = item.get("nameEn") or item["name"]
            row = {"g": group, "n": title, "k": item.get("type") or item.get("featurecla") or group, "p": [p for p in parts if p]}
            names = [item["name"], *item.get("alt", [])]
            for key, value in (("a", [n for n in names if n and n != title]), ("c", item.get("country")), ("i", item.get("iso")),
                               ("i2", item.get("iso2")), ("r", item.get("rank")), ("b", bool(item.get("amb")) or None)):
                if value:
                    row[key] = value
            if row["p"]:
                rows.append(row)
    OUT.write_bytes(gzip.compress(json.dumps({"about": about, "areas": rows}, ensure_ascii=False, separators=(",", ":")).encode(), 9, mtime=0))
    print(f"{len(rows)} areas, {OUT.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    build(sys.argv[1])
