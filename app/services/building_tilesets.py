"""National 3D building tilesets that need a little server help before Cesium can stream them.

Japan's Project PLATEAU publishes two nationwide composites: textured LOD2 buildings for about 290
wards and plain LOD1 blocks for about 440. Neither covers everything the other does, so the server
merges them into one tileset, the textured ward where one exists and the block model elsewhere. The
children point at PLATEAU's own CDN, so only this small index (well under 1 MB) passes through us.
"""

import json
import re

from app.services.feeds.http import FeedError

PLATEAU_CATALOG = "https://api.plateauview.mlit.go.jp/datacatalog/3dtiles"
PLATEAU_TEXTURED = f"{PLATEAU_CATALOG}/all-bldg-lod2-texture-latest/tileset.json"
PLATEAU_BLOCKS = f"{PLATEAU_CATALOG}/all-bldg-lod1-latest/tileset.json"
PLATEAU_ATTRIBUTION = "3D city models © Project PLATEAU, MLIT Japan (CC BY 4.0)"
# A day: PLATEAU adds wards a few times a year, and the merged index is cheap to rebuild.
PLATEAU_TTL = 86400

# A ward's child URI names its five-digit municipality code: ".../13104_shinjuku-ku_..._lod2/tileset.json".
_WARD = re.compile(r"/(\d{5})_[^/]*_bldg_3dtiles_")


def ward_code(child):
    uri = (child.get("content") or {}).get("uri", "")
    match = _WARD.search(uri)
    return match.group(1) if match else uri or None


def _children(tileset):
    if not isinstance(tileset, dict) or not isinstance(tileset.get("root"), dict):
        raise FeedError("PLATEAU returned a tileset without a root.")
    return [child for child in tileset["root"].get("children") or []
            if isinstance(child, dict) and str((child.get("content") or {}).get("uri", "")).startswith("https://")
            and len((child.get("boundingVolume") or {}).get("region") or ()) == 6]


def merge_plateau(textured, blocks):
    """One tileset with each ward once: the textured LOD2 model where PLATEAU has it, else LOD1 blocks."""
    chosen = {}
    for child in _children(textured):
        chosen.setdefault(ward_code(child), child)
    for child in _children(blocks):
        chosen.setdefault(ward_code(child), child)
    if not chosen:
        raise FeedError("PLATEAU listed no building tilesets.")
    children = list(chosen.values())
    regions = [child["boundingVolume"]["region"] for child in children]
    bounds = [min(r[0] for r in regions), min(r[1] for r in regions), max(r[2] for r in regions),
              max(r[3] for r in regions), min(r[4] for r in regions), max(r[5] for r in regions)]
    return {
        "asset": {"version": "1.0", "generator": "Panopta (merged PLATEAU LOD2 and LOD1)"},
        "geometricError": 50000,
        "root": {"boundingVolume": {"region": bounds}, "geometricError": 50000, "refine": "ADD", "children": children},
    }


async def plateau(client):
    """The merged nationwide PLATEAU tileset, as JSON bytes."""
    async def build():
        textured = json.loads(await client.read(PLATEAU_TEXTURED, max_bytes=8_000_000))
        try:
            blocks = json.loads(await client.read(PLATEAU_BLOCKS, max_bytes=8_000_000))
        except Exception:
            # The textured wards alone are still most of Japan's big cities.
            blocks = {"root": {"children": []}}
        return json.dumps(merge_plateau(textured, blocks), separators=(",", ":")).encode()

    return await client.cached("plateau-tileset", PLATEAU_TTL, build)
