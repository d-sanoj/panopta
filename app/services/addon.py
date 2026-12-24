"""The Panopta add-on for the Claude app: a .mcpb file, which is a zip with a manifest, a small bridge and an icon.

The Claude app installs it with a double click and runs the bridge with its own Node, so nothing else has to be on the
computer. The bridge passes each request to the running Panopta. It carries the list of tools, so Claude knows them, and
can say what is wrong, even while Panopta is closed."""

import io
import json
import zipfile

from app.core.config import DATA_DIR

FILES = DATA_DIR / "addon"
VERSION = "1.0.0"


def manifest(tools):
    return {
        "manifest_version": "0.3", "name": "panopta", "display_name": "Panopta", "version": VERSION,
        "description": "Search live data about the world and work the Panopta map you have open.",
        "long_description": "Ask about aircraft, ships, satellites, weather, hazards and cameras, and have them shown and marked on your open Panopta map. "
                            "Panopta has to be running on this computer. To let Claude work your map, press the yellow MCP button on it, then Copy prompt, and paste that into a chat.",
        "author": {"name": "Panopta"}, "homepage": "https://github.com/d-sanoj/panopta", "icon": "icon.png",
        "server": {"type": "node", "entry_point": "index.js", "mcp_config": {"command": "node", "args": ["${__dirname}/index.js"]}},
        "tools": [{"name": one["name"], "description": one.get("description", "")} for one in tools],
        "compatibility": {"platforms": ["darwin", "win32", "linux"], "runtimes": {"node": ">=18.0.0"}},
    }


def build(base, tools, instructions):
    held = io.BytesIO()
    with zipfile.ZipFile(held, "w", zipfile.ZIP_DEFLATED) as pack:
        pack.writestr("manifest.json", json.dumps(manifest(tools), ensure_ascii=False, indent=1))
        pack.writestr("panopta.json", json.dumps({"base": base, "version": VERSION, "instructions": instructions, "tools": tools}, ensure_ascii=False))
        for name in ("index.js", "icon.png"):
            pack.write(FILES / name, name)
    return held.getvalue()
