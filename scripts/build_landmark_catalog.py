"""Refresh the compact metadata snapshot for the map's designed landmarks.

    uv run python scripts/build_landmark_catalog.py

Only the catalog is bundled. The server fetches and verifies each model on its first use.
"""
import gzip
import json
import re
import urllib.request
from pathlib import Path

ORIGIN = "https://landmarks.barrelman.dev"
OUTPUT = Path(__file__).resolve().parents[1] / "app/data/designed-landmarks.json.gz"


def get(path):
    if not path.startswith("/") or path.startswith("//"):
        raise ValueError(f"Unexpected catalog path: {path}")
    with urllib.request.urlopen(ORIGIN + path, timeout=25) as response:
        return json.load(response)


def main():
    release = get("/api/v1/latest.json")
    catalog = get(release["catalogue"])
    assets = get(catalog["assets"])["assets"]
    if len(assets) != release["count"]:
        raise ValueError("The release pointer and the catalog contain different asset counts.")

    models = []
    for row in assets:
        key = row["id"]
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", key):
            raise ValueError(f"Unexpected asset ID: {key}")
        if row["artisticLicense"] != "CC0-1.0" or row["axes"] != "X east / Y up / Z south":
            raise ValueError(f"{key} needs a license or placement review before import.")
        lods = {}
        for tier, lod in row["lods"].items():
            digest = lod["sha256"]
            path = lod["url"]
            if (not re.fullmatch(r"/models/[a-z0-9-]+/[a-f0-9]{64}/(?:low|detail)\.glb", path)
                    or path.split("/")[-2:] != [digest, f"{tier}.glb"]):
                raise ValueError(f"Unexpected model path: {path}")
            lods[tier] = {"path": path, "sha256": digest, "bytes": lod["bytes"], "triangles": lod["triangles"]}
        ids = [f"{ref['type']}/{ref['id']}" for ref in [row.get("osm"), *row.get("additionalOsm", [])] if ref]
        models.append({
            "id": key, "name": row["name"], "anchor": row["anchor"], "bounds": row["bounds"],
            "height": row["height"], "elevation": row.get("elevation", 0), "type": row["type"],
            "place": row["place"]["name"], "authors": row["authors"], "osm": ids, "lods": lods,
        })
    data = json.dumps({"release": release["release"], "models": models}, ensure_ascii=False,
                      separators=(",", ":")).encode()
    OUTPUT.write_bytes(gzip.compress(data, mtime=0))
    print(f"{len(models):,} placements in {release['release']}: {OUTPUT.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
