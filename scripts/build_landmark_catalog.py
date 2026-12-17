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
# The public release carries OSM IDs but does not bundle the generated replacement polygons.
FOOTPRINT_REVISION = "2f75356bf8737e323c072df567627d20ab4530ca"
FOOTPRINT_URL = (f"https://raw.githubusercontent.com/alexwohlbruck/landmarks/{FOOTPRINT_REVISION}"
                 "/web/replacement-footprints.json")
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

    with urllib.request.urlopen(FOOTPRINT_URL, timeout=25) as response:
        masks = json.load(response)["assets"]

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
        model = {
            "id": key, "name": row["name"], "anchor": row["anchor"], "bounds": row["bounds"],
            "height": row["height"], "elevation": row.get("elevation", 0), "type": row["type"],
            "place": row["place"]["name"], "authors": row["authors"], "osm": ids, "lods": lods,
        }
        geometry = row.get("replacementFootprint")
        if geometry:
            polygons = geometry["coordinates"]
            if geometry["type"] == "Polygon":
                polygons = [polygons]
        else:
            polygons = masks.get(key)
        if polygons:
            model["footprint"] = [
                [[[round(lon, 7), round(lat, 7)] for lon, lat in ring] for ring in polygon]
                for polygon in polygons
            ]
            west, south, east, north = model["bounds"]
            points = [point for polygon in model["footprint"] for ring in polygon for point in ring]
            model["bounds"] = [
                min(west, min(point[0] for point in points)), min(south, min(point[1] for point in points)),
                max(east, max(point[0] for point in points)), max(north, max(point[1] for point in points)),
            ]
        models.append(model)
    data = json.dumps({"release": release["release"], "models": models}, ensure_ascii=False,
                      separators=(",", ":")).encode()
    OUTPUT.write_bytes(gzip.compress(data, mtime=0))
    print(f"{len(models):,} placements in {release['release']}: {OUTPUT.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
