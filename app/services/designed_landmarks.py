"""The locally indexed Landmarks release, with on-demand model downloads."""

import gzip
import json
import math
import struct
from collections import defaultdict
from functools import lru_cache
from hashlib import sha256
from pathlib import Path

from app.services.feeds.http import FeedError

ORIGIN = "https://landmarks.barrelman.dev"
SNAPSHOT = Path(__file__).resolve().parents[1] / "data" / "designed-landmarks.json.gz"
WORLD = 2**14
REGION = 2**6  # z14 tiles along one side of a z8 region
# Panopta attaches its animated display to this bundled copy of the Landmarks Sphere.
LOCAL_MODELS = {"lv-sphere"}


def tile_of(lon, lat):
    rad = math.radians(max(-85.05, min(85.05, lat)))
    return int((lon + 180) / 360 * WORLD) % WORLD, int((1 - math.asinh(math.tan(rad)) / math.pi) / 2 * WORLD)


@lru_cache(maxsize=1)
def catalog():
    with gzip.open(SNAPSHOT, "rt", encoding="utf-8") as source:
        release = json.load(source)
    tiles = defaultdict(list)
    by_id = {}
    for row in release["models"]:
        by_id[row["id"]] = row
        if row["id"] not in LOCAL_MODELS:
            tiles[tile_of(*row["anchor"])].append(row)
    return tiles, by_id


def nearby(x, y, reach):
    tiles, _ = catalog()
    return [row for dy in range(-reach, reach + 1) for dx in range(-reach, reach + 1)
            for row in tiles.get(((x + dx) % WORLD, y + dy), ())]


@lru_cache(maxsize=1)
def regions():
    grouped = defaultdict(list)
    for (x, y), rows in catalog()[0].items():
        grouped[(x // REGION, y // REGION)].extend(rows)
    return grouped


def around(x, y):
    """The landmarks in a z8 tile and its neighbours: everything within about 100 km, for views from the air."""
    size = WORLD // REGION
    return [row for dy in (-1, 0, 1) for dx in (-1, 0, 1) for row in regions().get(((x + dx) % size, y + dy), ())]


def light_model(body):
    """Use the catalog's named light materials and report whether uplight is needed."""
    size, chunk = struct.unpack_from("<II", body, 12)
    if chunk != 0x4E4F534A or size > len(body) - 20:
        raise FeedError("The landmark has an invalid GLB header.")
    doc = json.loads(body[20:20 + size])
    extras = [entry for mesh in doc.get("meshes", []) for entry in mesh.get("primitives", [])]
    flood = any("_FLOODLIGHT" in primitive["attributes"] for primitive in extras)
    authored = flood
    rest = body[20 + size:]
    modified = False
    # Cesium compiles the same custom shader for every primitive in a model.
    # Preserve the artist's floodlight values, giving unlit primitives a zero attribute.
    missing = [primitive["attributes"] for primitive in extras
               if "POSITION" in primitive["attributes"] and "_FLOODLIGHT" not in primitive["attributes"]]
    if flood and missing:
        length, kind = struct.unpack_from("<II", rest)
        if kind != 0x004E4942 or length != len(rest) - 8:
            raise FeedError("The landmark has an invalid GLB geometry chunk.")
        positions = doc["accessors"]
        counts = {positions[attributes["POSITION"]]["count"] for attributes in missing}
        zeros = 4 * max(counts)
        views = doc.setdefault("bufferViews", [])
        zero_view = len(views)
        views.append({"buffer": 0, "byteOffset": length, "byteLength": zeros, "target": 34962})
        zero_accessors = {}
        for count in sorted(counts):
            zero_accessors[count] = len(positions)
            positions.append({"bufferView": zero_view, "componentType": 5126, "count": count, "type": "SCALAR"})
        for attributes in missing:
            attributes["_FLOODLIGHT"] = zero_accessors[positions[attributes["POSITION"]]["count"]]
        doc["buffers"][0]["byteLength"] = length + zeros
        rest = struct.pack("<II", length + zeros, kind) + rest[8:] + bytes(zeros)
        modified = True
    for material in doc.get("materials", []):
        if material.get("emissiveTexture") is not None or any(material.get("emissiveFactor", [])):
            authored = True
            continue
        name = material.get("name", "").lower()
        if name.startswith(("window", "lamp")) or name == "entrance":
            emissive = [0.64, 0.34, 0.12]
        elif name.startswith("neon"):
            rgb = material.get("pbrMetallicRoughness", {}).get("baseColorFactor", [1, 1, 1, 1])
            emissive = [min(1, value * 0.8 + 0.025) for value in rgb[:3]]
        else:
            continue
        material["emissiveFactor"] = emissive
        authored = modified = True
    if modified:
        encoded = json.dumps(doc, separators=(",", ":")).encode()
        encoded += b" " * (-len(encoded) % 4)
        size = len(encoded)
        body = struct.pack("<4sIIII", b"glTF", 2, 20 + size + len(rest), size, chunk) + encoded + rest
    return body, "flood" if flood else "authored" if authored else "uplight"


async def model(client, landmark_id, digest, tier):
    _, by_id = catalog()
    lod = by_id.get(landmark_id, {}).get("lods", {}).get(tier)
    if not lod or lod["sha256"] != digest:
        return None

    async def load():
        body = await client.read(ORIGIN + lod["path"], max_bytes=lod["bytes"])
        if len(body) < 20 or body[:4] != b"glTF" or sha256(body).hexdigest() != digest:
            raise FeedError("The landmark download did not match the catalog.")
        return light_model(body)

    return await client.cached(("designed-landmark-v2", digest), 86400, load)
