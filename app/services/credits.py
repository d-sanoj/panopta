"""Everyone Panopta owes its data, models and code to, also those that ask for no credit: the Data credits box shows this.

What a layer, a transit feed or a 3D model says about itself is read from there, so a new one is credited by being added.
The rest (map, buildings, bundled lists, libraries) is written once, in the tables of DATA_SOURCES.md and
THIRD_PARTY_NOTICES.md, and scripts/data_sources.py copies those tables to app/data/credits.json.
"""

import json
from pathlib import Path
import re

from app.services import library
from app.services.feeds import surface
from app.services.feeds.catalog import LAYERS
from app.services.keys import KEYS

ROOT = Path(__file__).resolve().parent.parent
WRITTEN = ROOT / "data" / "credits.json"
MODELS = ROOT / "views" / "static" / "models" / "credits.json"

# "Meteostat (CC BY 4.0)" names its licence; "GDACS (UN / European Commission)" does not.
LICENCE = re.compile(r"\s*\(([^()]*(?:CC[ -]?BY|CC0|ODbL|ODC|OGL|NLOD|[Ll]icen[cs]e|[Ll]icence|public domain|open data|non-commercial|"
                     r"published terms|CDLA)[^()]*)\)$")
MENTIONED = re.compile(r"CC[ -]?BY|CC0|non-?commercial|published terms|personal use", re.I)


# Entries that only point to a provider: nothing of theirs can be shown.
POINTERS = ("not built yet", "Written license", "Provider access", "Authorized key", "Data-sharing agreement",
            "Permission for redistribution", "adapter required")


def shown(layer) -> bool:
    return not any(words in layer.access for words in POINTERS)


def said(text: str, url: str | None = None) -> dict:
    return {"text": text, "url": url} if url else {"text": text}


def row(who: list[dict], use: str = "", terms: list[dict] | None = None) -> dict:
    return {"who": who, "use": use, "terms": terms or []}


def layer_rows(layers) -> list[dict]:
    """One row for each provider, with every layer it feeds."""
    found: dict[tuple, dict] = {}
    for layer in filter(shown, layers):
        for source in layer.sources:
            if source.name.startswith("Licence:"):  # a link to the terms, not a provider: the layer's access says them
                continue
            named = LICENCE.search(source.name)
            name = source.name[:named.start()] if named else source.name
            terms = named[1] if named else layer.access.removeprefix("Keyless · ") if MENTIONED.search(layer.access) else ""
            one = found.setdefault((name, terms), {"url": source.url, "layers": []})
            if layer.name not in one["layers"]:
                one["layers"].append(layer.name)
    return [row([said(name, one["url"])], ", ".join(one["layers"]), [said(terms[0].upper() + terms[1:])] if terms else [])
            for (name, terms), one in sorted(found.items(), key=lambda item: item[0][0].casefold())]


def library_rows() -> list[dict]:
    rows = []
    for entry in library.REGISTER["entries"]:
        provider, credit = entry["provider"], entry["credit"]
        # The credit a provider asks for often names it already; saying it twice helps nobody.
        who = [said(credit, entry.get("credit_url"))]
        if provider.casefold() not in credit.casefold():
            who = [said(provider, entry.get("credit_url")), said(" · "), said(credit)]
        rows.append(row(who, entry["title"], [said(entry["licence"], entry.get("licence_url"))]))
    return sorted(rows, key=lambda one: one["who"][0]["text"].casefold())


def transit_rows() -> list[dict]:
    return [row([said(feed.get("credit") or feed["name"], feed.get("license_url"))], f"{feed['name']}, {feed['region']}",
                [said(feed["license"], feed.get("license_url"))] if feed.get("license") else [])
            for feed in surface.transit_catalog()]


def key_rows() -> list[dict]:
    """Services that only answer with the person's own key."""
    providers = {key.provider: key for key in reversed(KEYS)}
    return [row([said(name, key.signup)], key.unlocks) for name, key in sorted(providers.items(), key=lambda item: item[0].casefold())]


def model_rows() -> list[dict]:
    models = json.loads(MODELS.read_text(encoding="utf-8")).values()
    ours = [made for made in models if made["author"] == "Made for Panopta"]  # hundreds: one row says it
    return [row([said("Panopta", ours[0]["source"])], f"{len(ours)} aircraft, satellites, ships, trains, road vehicles, buoys, rockets and other models", [said(ours[0]["license"])])
            for _ in ours[:1]] + [row([said(made["author"], made["source"])], made["title"], [said(f"{made['license']}. {made['changes']}")])
            for made in sorted((made for made in models if made not in ours), key=lambda made: made["title"].casefold())]


def sections() -> list[dict]:
    """The box, from top to bottom. Every row says who (with links), for what, and on what terms where that is known.
    A section is named by its kind, or by the group of layers it holds; credits.js has the words for the kinds."""
    written = json.loads(WRITTEN.read_text(encoding="utf-8"))
    categories = dict.fromkeys(layer.category for layer in LAYERS.values())
    found = [("base", written["base"]),
             *((category, layer_rows(layer for layer in LAYERS.values() if layer.category == category)) for category in categories),
             ("library", library_rows()),
             ("transit", transit_rows()),
             ("bundled", written["bundled"]),
             ("keys", key_rows()),
             ("special", written["special"]),
             ("models", model_rows()),
             ("software", [*written["libraries"], *written["packages"]])]
    return [{"name": name, "rows": rows} for name, rows in found if rows]
