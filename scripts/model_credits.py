"""Write who made each 3D model, and on what terms, from the model files themselves.

Every GLB in app/views/static/models/space/, satellites/, sites/ and fleet/ carries its title, author, licence, source and what was
changed in it (glTF `asset.extras`). This writes them to credits.json (read by the info card) and CREDITS.md
(read by people), so the lists cannot drift from the files.

    uv run python scripts/model_credits.py            # rewrite both
    uv run python scripts/model_credits.py --check    # fail when they are out of date
"""

import json
from pathlib import Path
import re
import struct
import sys

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "app" / "views" / "static" / "models"
FOLDERS = ("space", "satellites", "sites", "fleet")
FIELDS = ("title", "author", "license", "source", "changes")

INTRO = """# 3D model credits

Written by `scripts/model_credits.py` from the model files, which carry the same credits inside them. Do not edit by hand.
The buildings in `landmarks/` are credited in `THIRD_PARTY_NOTICES.md`.
The wind turbine and the solar field are drawn by Panopta's own code.

"""

GROUPS = (
    ("NASA", lambda made: made["author"] == "NASA",
     "From [NASA 3D Resources](https://science.nasa.gov/3d-resources/). NASA material is generally not subject to copyright in the\n"
     "United States ([NASA's guidelines](https://www.nasa.gov/nasa-brand-center/images-and-media/)). NASA does not endorse Panopta."),
    ("Creative Commons Attribution 4.0", lambda made: made["license"].startswith("CC BY 4.0"),
     "From [spacecraft-models](https://github.com/JaswanthKS/spacecraft-models) by Space Curiosity, under\n"
     "[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The Chinese spacecraft come from\n"
     "[\"tianGong\" by w29572227](https://sketchfab.com/3d-models/tiangong-aca22b1dd6d242c1ae7b88de2f483b77), CC BY 4.0, modified by\n"
     "Tiangong Explorer and Space Curiosity. Panopta changed them as listed. The makers do not endorse Panopta."),
    ("Made for Panopta with AI", lambda made: made["ai"],
     "Made with [Tripo AI](https://www.tripo3d.ai/) for this project. They are illustrations of a kind of thing, not copies of a real\n"
     "product or place. Their files keep Tripo's mark that says they are AI-made; leave it in when you change or share them. Under\n"
     "[Tripo's terms](https://www.tripo3d.ai/terms) they may not be used to train a competing AI model."),
)

OURS = """## Made for Panopta

Satellites, rocket stages, aircraft, helicopters, ships, trains, road vehicles, buoys, rockets and things on the map, under Panopta's own
[MIT License](../../../../LICENSE). Their sizes follow published dimensions (see `DATA_SOURCES.md`). They are illustrations for
telling one type from another on a map; the makers and airlines whose types and colours they recall do not endorse Panopta.

| Folder | Models |
|---|---|
"""


def ours(made: dict) -> bool:
    return made["author"] == "Made for Panopta"


def asset(path: Path) -> dict:
    data = path.read_bytes()
    if data[:4] != b"glTF":
        raise ValueError(f"{path.name} is not a GLB file")
    return json.loads(data[20:20 + struct.unpack("<I", data[12:16])[0]])["asset"]


def read() -> dict[str, dict]:
    """Each model file's credits, keyed "space/iss"."""
    credits = {}
    for folder in FOLDERS:
        for path in sorted((MODELS / folder).rglob("*.glb")):
            extras, name = asset(path).get("extras", {}), path.relative_to(MODELS).with_suffix("").as_posix()
            missing = [field for field in FIELDS if not extras.get(field)]
            if missing:
                raise ValueError(f"{name}.glb does not say its {', '.join(missing)}")
            made = {field: extras[field] for field in FIELDS}
            url = re.search(r"\s*(https://\S+)$", made["license"])
            if url:
                made["license"], made["license_url"] = made["license"][:url.start()], url[1]
            made["ai"] = "AIGC" in extras
            credits[name] = made
    return credits


def markdown(credits: dict[str, dict]) -> str:
    out, left = [INTRO], dict(credits)
    for name, belongs, about in GROUPS:
        mine = {key: made for key, made in left.items() if belongs(made)}
        for key in mine:
            del left[key]
        out.append(f"## {name}\n\n{about}\n\n| File | What it shows | Made by | Changed |\n|---|---|---|---|\n")
        out += [f"| `{key}.glb` | [{made['title']}]({made['source']}) | {made['author']} | {made['changes']} |\n" for key, made in mine.items()]
        out.append("\n")
    folders = {}
    for key in [key for key, made in left.items() if ours(made)]:
        folders.setdefault(key.rpartition("/")[0], []).append(left.pop(key)["title"])
    out += [OURS, *(f"| `{folder}/` | {', '.join(sorted(titles, key=str.casefold))} |\n" for folder, titles in folders.items())]
    if left:
        raise ValueError(f"No licence group fits {', '.join(left)}")
    return "".join(out).rstrip() + "\n"


def main() -> int:
    credits = read()
    wanted = {MODELS / "credits.json": json.dumps(credits, ensure_ascii=False, indent=1) + "\n", MODELS / "CREDITS.md": markdown(credits)}
    if "--check" in sys.argv[1:]:
        old = [path.name for path, text in wanted.items() if not path.exists() or path.read_text(encoding="utf-8") != text]
        if old:
            print(f"Out of date: {', '.join(old)}. Run scripts/model_credits.py.")
        return 1 if old else 0
    for path, text in wanted.items():
        path.write_text(text, encoding="utf-8")
    print(f"{len(credits)} models credited")
    return 0


if __name__ == "__main__":
    sys.exit(main())
