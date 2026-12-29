"""Keep DATA_SOURCES.md and the app's own Data credits box in step.

The layer tables of the document come from the app's list of layers: what stands between the two marks is written here, so
a layer that was added, renamed or removed cannot be missed. The other tables are written by hand, there and in
THIRD_PARTY_NOTICES.md, and copied to app/data/credits.json, which the box reads (app/services/credits.py).

    uv run python scripts/data_sources.py            # rewrite both
    uv run python scripts/data_sources.py --check    # fail when they are out of date
"""

import json
import os
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
# The document describes the app as it ships: without keys, and with the lists that are in the repository.
os.environ["DATA_REFRESH_DIR"] = str(ROOT / "app" / "data" / "nothing-refreshed")

from app.services import library  # noqa: E402
from app.services.credits import shown  # noqa: E402
from app.services.feeds.catalog import LAYERS  # noqa: E402

DOC = ROOT / "DATA_SOURCES.md"
NOTICES = ROOT / "THIRD_PARTY_NOTICES.md"
CREDITS = ROOT / "app" / "data" / "credits.json"
# Links to files of the repository lead to its page: the app does not serve them.
REPOSITORY = "https://github.com/d-sanoj/panopta/blob/main/"
START, END = "<!-- layers: written by scripts/data_sources.py -->", "<!-- end of layers -->"
ORDER = ("Flights & space", "Transport", "Hazards", "Weather", "Oceans & nature", "Cameras", "Street-level imagery",
         "Live radio & streams", "News", "Society", "Infrastructure", "Maps & imagery", "Data Library")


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
    used = [layer for layer in layers if shown(layer)]
    categories = sorted({layer.category for layer in used}, key=lambda name: (ORDER.index(name) if name in ORDER else len(ORDER), name))
    parts = [f"**{len(used)} layers in {len(categories)} groups.** Press a group to open it."]
    for category in categories:
        rows = [row(layer) for layer in used if layer.category == category]
        parts.append(f"<details>\n<summary><b>{category.replace('&', '&amp;')}</b> · {len(rows)} layers</summary>\n\n"
                     "| Layer | Where | Renewed | Access | Source |\n|---|---|---|---|---|\n" + "\n".join(rows) + "\n\n</details>")
    return "\n\n".join(parts)


def said(text: str) -> list[dict]:
    """A table cell as plain text and links, in order."""
    found = []
    for words, link, url in re.findall(r"([^\[]+)|\[([^\]]+)\]\(([^)]+)\)", re.sub(r"[`*]", "", text)):
        found.append({"text": link, "url": url if "://" in url else REPOSITORY + url} if link else {"text": words})
    return found


def written(text: str, heading: str) -> list[dict]:
    """The rows of the table below a heading: what for, who, on what terms."""
    part = text.split(f"\n## {heading}\n", 1)[1].split("\n## ", 1)[0]
    rows = [[cell.strip() for cell in line.strip("| ").split(" | ")] for line in part.splitlines() if line.startswith("| ")][1:]
    if not rows or any(len(cells) not in (2, 3) for cells in rows):
        raise ValueError(f"The table below “{heading}” cannot be read.")
    return [{"who": said(cells[1]), "use": cells[0], "terms": said(cells[2])} if len(cells) == 3
            else {"who": said(cells[0]), "use": "", "terms": said(cells[1])} for cells in rows]


def credits(sources: str, notices: str) -> str:
    tables = {"base": written(sources, "Globe, buildings and search"), "special": written(sources, "Non-commercial and special terms"),
              "bundled": written(sources, "Bundled data and tools"), "libraries": written(notices, "Bundled libraries"),
              "packages": written(notices, "Python packages")}
    return json.dumps(tables, ensure_ascii=False, indent=1) + "\n"


def main() -> int:
    text = DOC.read_text(encoding="utf-8")
    before, rest = text.split(START)
    after = rest.split(END)[1]
    fresh = f"{before}{START}\n\n{tables()}\n\n{END}{after}"
    ready = {DOC: fresh, CREDITS: credits(fresh, NOTICES.read_text(encoding="utf-8"))}
    old = [path for path, content in ready.items() if not path.is_file() or path.read_text(encoding="utf-8") != content]
    if "--check" in sys.argv:
        for path in old:
            print(f"{path.relative_to(ROOT)} is out of date: run uv run python scripts/data_sources.py")
        return int(bool(old))
    for path in old:
        path.write_text(ready[path], encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
