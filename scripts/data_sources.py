"""Write the layer tables of DATA_SOURCES.md from the app's own list of layers.

The text around them is written by hand; what stands between the two marks comes from here, so a layer that was added,
renamed or removed cannot be missed.

    uv run python scripts/data_sources.py            # rewrite the tables
    uv run python scripts/data_sources.py --check    # fail when they are out of date
"""

import os
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
# The document describes the app as it ships: without keys, and with the lists that are in the repository.
os.environ["DATA_REFRESH_DIR"] = str(ROOT / "app" / "data" / "nothing-refreshed")

from app.services import library  # noqa: E402
from app.services.feeds.catalog import LAYERS  # noqa: E402

DOC = ROOT / "DATA_SOURCES.md"
START, END = "<!-- layers: written by scripts/data_sources.py -->", "<!-- end of layers -->"
ORDER = ("Flights & space", "Transport", "Hazards", "Weather", "Oceans & nature", "Cameras", "Street-level imagery",
         "Live radio & streams", "News", "Society", "Infrastructure", "Maps & imagery", "Data Library")
# Entries that only point to a provider: nothing of theirs can be shown.
POINTERS = ("not built yet", "Written license", "Provider access", "Authorized key", "Data-sharing agreement",
            "Permission for redistribution", "adapter required")


def every(seconds: int) -> str:
    """How often the server asks again, in words."""
    for size, unit in ((86400, "day"), (3600, "hour"), (60, "min")):
        if seconds >= size:
            count = round(seconds / size)
            return f"{count} {unit}{'s' if count > 1 and unit != 'min' else ''}"
    return f"{seconds} s"


def cell(text: str) -> str:
    return " ".join(str(text).replace("|", "/").split())


def row(layer) -> str:
    sources = ", ".join(f"[{cell(source.name)}]({source.url})" for source in layer.sources)
    fresh = "Map tiles" if layer.mode == "tiles" else "Built in" if layer.access.startswith("Built in") else every(layer.refresh)
    return f"| {cell(layer.name)} | {cell(layer.coverage)} | {fresh} | {cell(layer.access)} | {sources} |"


def tables() -> str:
    layers = [*LAYERS.values(), *library.LAYERS.values()]
    used = [layer for layer in layers if not any(words in layer.access for words in POINTERS)]
    categories = sorted({layer.category for layer in used}, key=lambda name: (ORDER.index(name) if name in ORDER else len(ORDER), name))
    parts = [f"**{len(used)} layers in {len(categories)} groups.** Press a group to open it."]
    for category in categories:
        rows = [row(layer) for layer in used if layer.category == category]
        parts.append(f"<details>\n<summary><b>{category.replace('&', '&amp;')}</b> · {len(rows)} layers</summary>\n\n"
                     "| Layer | Where | Renewed | Access | Source |\n|---|---|---|---|---|\n" + "\n".join(rows) + "\n\n</details>")
    return "\n\n".join(parts)


def main() -> int:
    text = DOC.read_text(encoding="utf-8")
    before, rest = text.split(START)
    after = rest.split(END)[1]
    fresh = f"{before}{START}\n\n{tables()}\n\n{END}{after}"
    if "--check" in sys.argv:
        if fresh != text:
            print("DATA_SOURCES.md is out of date: run uv run python scripts/data_sources.py")
        return int(fresh != text)
    DOC.write_text(fresh, encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
