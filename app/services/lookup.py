"""Finds the one layer a name means, or says which it could be.

The MCP client that asks has already worked out what the person wants and named it; this only matches that name to an id. When
two things fit equally well it answers with both, so the app (or the person) chooses. It never takes a guess.
"""

from difflib import SequenceMatcher
from functools import lru_cache
import re

from app.services import library, map_tools
from app.services.feeds.catalog import LAYERS

# Names for a whole subject that several sources cover, or that the app's own ids put differently.
# The first source that lists a thing names its kind, so the specific lists come before the general ones.
DATASETS = {"vessels": ("baltic-ais", "norway-ships", "wa-ferries"), "radar": ("world-radar",),
            "all-satellites": ("sat-stations", "sat-imaging", "sat-weather", "sat-gnss", "sat-telecom", "sat-starlink", "sat-classified", "sat-active", "satellites"),
            "all-aircraft": ("military-flights", "emergency-squawks", "flights")}
# Columns the sources of one dataset name differently.
SAME_FIELDS = {"vessels": {"Speed (kn)": "Speed (kt)", "Observed (UTC)": "Observed at"}}
DATASET_NAMES = {"vessels": "ships", "all-satellites": "satellites", "all-aircraft": "aircraft"}
# Names layers had before, which people and saved commands still use.
FORMER = {"aircraft": "flights"}
# What a whole subject still leaves out, for its answers to say. One that is not here is complete when every source answers.
DATASET_GAPS = {"vessels": "No source covers every sea."}
# A search for "satellites" means every one of them, though a layer with that id lists only the brightest.
WHOLE = {"satellites": "all-satellites", "satellite": "all-satellites", "brightest-satellites": "satellites", "aircraft": "all-aircraft"}
# Things that mostly happen at sea, where a country's outline ends at its shore. A search inside an outline also says
# what it left out within this many kilometres of the coast.
OFF_THE_COAST = {"earthquakes": 200, "emsc-quakes": 200, "japan-quakes": 200, "nz-quakes": 200, "vessels": 25, "baltic-ais": 25, "norway-ships": 25, "buoys": 200}
_SAME = {"ship": "vessel", "boat": "vessel", "plane": "flight", "aircraft": "flight", "airplane": "flight", "jet": "flight", "quake": "earthquake",
         "fps": "frame", "colour": "color", "wildfire": "fire"}
_IDLE = {"the", "a", "an", "of", "and", "or", "in", "on", "to", "layer", "layers", "data", "map", "live", "all", "show", "turn", "set", "switch", "view", "panel", "button"}


def every_layer():
    return {**LAYERS, **library.LAYERS}


@lru_cache(maxsize=8192)
def tokens(text):
    found = []
    for word in re.findall(r"[a-z0-9]+", str(text).casefold()):
        word = word[:-1] if len(word) > 3 and word.endswith("s") and not word.endswith("ss") else word
        if word not in _IDLE:
            found.append(_SAME.get(word, word))
    return tuple(found)


def _like(a, b):
    if a == b:
        return 1.0
    if len(a) < 4 or len(b) < 4:
        return 0.0
    ratio = SequenceMatcher(None, a, b).ratio()
    return ratio if ratio >= 0.8 else 0.0


def _nearly(a, b):
    """A little for short words one letter apart ("see", "sea"): enough to suggest a name, never to settle one alone."""
    return 0.6 if min(len(a), len(b)) == 3 and a[0] == b[0] and SequenceMatcher(None, a, b).ratio() >= 0.66 else 0.0


def score(name, *texts):
    """How well a name fits something called `texts`: every word it uses must be there, extra words cost a little."""
    asked = tokens(name)
    if not asked:
        return 0.0
    best = 0.0
    for weight, text in zip((1.0, 1.0, 0.85), texts):
        have = tokens(text)
        if not have:
            continue
        if len(asked) / len(have) < 0.2:
            continue  # one word out of a long name is not what it is called
        covered = sum(max((_like(word, other) or _nearly(word, other) for other in have), default=0) for word in asked) / len(asked)
        best = max(best, weight * covered * (0.8 + 0.2 * min(1, len(asked) / len(have))))
    return best


def _choose(ranked):
    """(id, others): the clear winner, or None and what it might have been."""
    ranked = sorted((row for row in ranked if row[0] >= 0.45), key=lambda row: (-row[0], row[1]))
    if not ranked:
        return None, []
    clear = ranked[0][0] >= 0.75 and (len(ranked) == 1 or ranked[0][0] - ranked[1][0] >= 0.05)
    return (ranked[0][1] if clear else None), [row[1] for row in ranked[:6]]


def layer(name):
    """(layer id or dataset name, candidates)."""
    text = str(name).strip()
    if text in DATASETS or text in every_layer():
        return text, []
    if tokens(text) == ("vessel",):
        return "vessels", []
    if text.casefold() in FORMER:
        return FORMER[text.casefold()], []
    for entry in every_layer().values():
        if entry.name.casefold() == text.casefold():
            return entry.id, []
    return _choose([(score(text, entry.name, entry.id.replace("-", " ")), entry.id) for entry in every_layer().values() if entry.mode != "reference"])


def subject(name):
    """What a search for a name covers: the whole subject where a layer of the same name holds only part of it."""
    return (WHOLE[plain], []) if (plain := str(name).strip().casefold()) in WHOLE else layer(name)


def layer_name(layer_id):
    return DATASET_NAMES.get(layer_id) or every_layer()[DATASETS.get(layer_id, (layer_id,))[0]].name


def layer_mode(layer_id):
    return every_layer()[DATASETS.get(layer_id, (layer_id,))[0]].mode


def actions():
    return {name: (about, properties, required) for name, about, properties, required in map_tools.ACTIONS if name not in map_tools.BEHIND}


def search(what):
    """Layers and actions that fit a description, for a model that is unsure of a name."""
    rows = [(score(what, entry.name, entry.id.replace("-", " "), entry.description), f"layer {entry.id}: {entry.name}") for entry in every_layer().values() if entry.mode != "reference"]
    rows += [(score(what, name.replace("_", " "), about), f"action {name}: {about[:100]}") for name, (about, _, _) in actions().items()]
    return [text for value, text in sorted(rows, key=lambda row: -row[0])[:8] if value >= 0.3]
