"""Scene data packs: bundled bundles of GeoJSON, PNG and media for Director scenes.

A pack folder holds a manifest.json and the files it names. The manifest is checked strictly
(the same rules the browser applies to packs inside a scene file), every file's size and SHA-256
must match, and only files a manifest names can be served: a scene cannot reach anything else.
Adapted from MIT-licensed data packs (THIRD_PARTY_NOTICES.md); the bundled pack is Panopta's own.
"""

import hashlib
import json
import os
import re
from pathlib import Path

from app.core.config import APP_DIR, DATA_DIR

BUNDLED_DIR = DATA_DIR / "packs"
# Your own packs: same layout, in this folder (git-ignored).
USER_DIR = Path(os.getenv("SCENE_PACKS_DIR", "").strip() or APP_DIR.parent / "packs")

FORMATS = {"geojson": {"application/geo+json", "application/json"}, "image": {"image/png"},
           "media": {"video/mp4", "video/webm", "audio/mpeg", "audio/ogg", "audio/wav", "audio/webm"}}
SUFFIX_TYPES = {".geojson": "application/geo+json", ".json": "application/json", ".png": "image/png",
                ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav"}
MAX_PACKS = 8
MAX_ASSET_BYTES = 8 * 1024 * 1024
SLUG = re.compile(r"^[a-z0-9][a-z0-9-]{1,63}$")
SAFE_PATH = re.compile(r"^[A-Za-z0-9_-][A-Za-z0-9_.-]*(/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$")


def _https(url):
    return isinstance(url, str) and re.match(r"^https://[^\s/?#]+", url) is not None


def check_pack(pack, anchors=()):
    """Problems with one pack declaration, in plain words."""
    if not isinstance(pack, dict):
        return ["A pack must be a JSON object."]
    problems = []
    if not isinstance(pack.get("id"), str) or not SLUG.match(pack["id"]):
        problems.append("id must be 2-64 lower-case letters, digits or hyphens.")
    if pack.get("version") != 1:
        problems.append("version must be 1.")
    fmt = pack.get("format")
    if fmt not in FORMATS:
        problems.append("format must be geojson, image or media.")
    source = pack.get("source")
    if not isinstance(source, dict) or source.get("adapter") not in {"bundled", "inline"}:
        problems.append("source.adapter must be bundled or inline.")
    elif source["adapter"] == "bundled":
        path = source.get("path")
        if not isinstance(path, str) or not SAFE_PATH.match(path) or ".." in path.split("/"):
            problems.append("source.path must be a plain relative file name (no .., queries or URLs).")
        if not isinstance(source.get("pack"), str) or not SLUG.match(source["pack"]):
            problems.append("source.pack must name a bundled pack.")
        if "byteLength" in source and not (isinstance(source["byteLength"], int) and 0 < source["byteLength"] <= MAX_ASSET_BYTES):
            problems.append("source.byteLength must be a whole number up to 8 MB.")
        if "sha256" in source and not (isinstance(source["sha256"], str) and re.fullmatch(r"[0-9a-f]{64}", source["sha256"])):
            problems.append("source.sha256 must be 64 lower-case hexadecimal characters.")
    attribution = pack.get("attribution")
    if not isinstance(attribution, dict) or not attribution.get("text") or not attribution.get("license"):
        problems.append("attribution needs text and license.")
    elif "url" in attribution and not _https(attribution["url"]):
        problems.append("attribution.url must be an https address.")
    placement = pack.get("placement")
    if not isinstance(placement, dict):
        problems.append("placement is required.")
    elif fmt == "image":
        b = placement.get("bounds")
        if not (isinstance(b, list) and len(b) == 4 and all(isinstance(v, (int, float)) for v in b)
                and -180 <= b[0] < b[2] <= 180 and -90 <= b[1] < b[3] <= 90):
            problems.append("placement.bounds must be [west, south, east, north], increasing, not crossing the date line.")
    elif fmt == "media" and placement.get("anchorId") not in {a.get("id") for a in anchors}:
        problems.append("placement.anchorId must name one of the scene's anchors.")
    return problems


def check_manifest(manifest):
    if not isinstance(manifest, dict):
        return ["The manifest must be a JSON object."]
    problems = []
    if manifest.get("version") != 1 or not isinstance(manifest.get("id"), str) or not SLUG.match(manifest["id"]):
        problems.append("The manifest needs version 1 and a slug id.")
    if not isinstance(manifest.get("title"), str) or not manifest["title"]:
        problems.append("The manifest needs a title.")
    anchors = manifest.get("anchors") or []
    packs = manifest.get("packs")
    if not isinstance(packs, list) or not 1 <= len(packs) <= MAX_PACKS:
        return [*problems, f"packs must list 1 to {MAX_PACKS} packs."]
    ids = [p.get("id") for p in packs if isinstance(p, dict)]
    if len(set(ids)) != len(ids):
        problems.append("Pack ids must be unique.")
    for pack in packs:
        problems += [f"{pack.get('id') if isinstance(pack, dict) else '?'}: {p}" for p in check_pack(pack, anchors)]
    for shot in manifest.get("shots") or []:
        if not set(shot.get("packIds") or []) <= set(ids):
            problems.append("A shot names a pack that is not declared.")
    return problems


def _load_folder(folder, origin):
    found, rejected = {}, []
    if not folder.is_dir():
        return found, rejected
    for path in sorted(folder.glob("*/manifest.json"))[:100]:
        try:
            manifest = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError, UnicodeError) as error:
            rejected.append({"folder": path.parent.name, "problems": [f"Could not read the manifest: {error}"]})
            continue
        problems = check_manifest(manifest)
        if not problems and manifest["id"] != path.parent.name:
            problems = ["The manifest id must match its folder name."]
        for pack in manifest.get("packs", []) if not problems else []:
            source = pack["source"]
            if source["adapter"] != "bundled":
                continue
            if source["pack"] != manifest["id"]:
                problems.append(f"{pack['id']}: source.pack must be this pack's own id.")
                continue
            file = path.parent / source["path"]
            try:
                data = file.read_bytes()
            except OSError:
                problems.append(f"{pack['id']}: the file {source['path']} is missing.")
                continue
            if len(data) > MAX_ASSET_BYTES or source.get("byteLength", len(data)) != len(data):
                problems.append(f"{pack['id']}: {source['path']} is not the size the manifest says.")
            elif source.get("sha256") and hashlib.sha256(data).hexdigest() != source["sha256"]:
                problems.append(f"{pack['id']}: {source['path']} does not match its sha256.")
            elif SUFFIX_TYPES.get(file.suffix.lower()) not in FORMATS[pack["format"]]:
                problems.append(f"{pack['id']}: {source['path']} is not a {pack['format']} file type.")
        if problems:
            rejected.append({"folder": path.parent.name, "problems": problems})
            continue
        found[manifest["id"]] = {**manifest, "origin": origin, "_dir": path.parent}
    return found, rejected


def load_packs(user_dir=None):
    bundled, rejected = _load_folder(BUNDLED_DIR, "bundled")
    mine, rejected_mine = _load_folder(Path(user_dir) if user_dir else USER_DIR, "local")
    for key in list(mine):
        if key in bundled:
            rejected_mine.append({"folder": key, "problems": ["A bundled pack already uses this id."]})
            del mine[key]
    return {**bundled, **mine}, rejected + rejected_mine


PACKS, REJECTED = load_packs()


def public(manifest):
    return {key: value for key, value in manifest.items() if not key.startswith("_")}


def asset(pack_id, path):
    """The file and its type, only when the pack's manifest names exactly this path."""
    manifest = PACKS.get(pack_id)
    if not manifest:
        return None
    for pack in manifest["packs"]:
        source = pack["source"]
        if source["adapter"] == "bundled" and source["path"] == path:
            file = manifest["_dir"] / path
            return file, SUFFIX_TYPES[file.suffix.lower()]
    return None
