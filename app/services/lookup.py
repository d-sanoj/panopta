"""Finds the one layer, control or action a name means, or says which it could be.

The model has already worked out what the person wants and named it; this only matches that name to an id. When
two things fit equally well it answers with both, so the model (or the person) chooses. It never takes a guess.
"""

from difflib import SequenceMatcher
from functools import lru_cache
import re

from app.services import library
from app.services.feeds import premium
from app.services.feeds.catalog import LAYERS

# Names for a whole subject that several sources cover, or that the app's own ids put differently.
DATASETS = {"vessels": ("baltic-ais", "norway-ships", "wa-ferries"), "radar": ("world-radar",)}
# Columns the sources of one dataset name differently.
SAME_FIELDS = {"vessels": {"Speed (kn)": "Speed (kt)", "Observed (UTC)": "Observed at"}}
DATASET_NAMES = {"vessels": "ships"}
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
    for entry in every_layer().values():
        if entry.name.casefold() == text.casefold():
            return entry.id, []
    return _choose([(score(text, entry.name, entry.id.replace("-", " ")), entry.id) for entry in every_layer().values() if entry.mode != "reference"])


def layer_name(layer_id):
    return DATASET_NAMES.get(layer_id) or every_layer()[DATASETS.get(layer_id, (layer_id,))[0]].name


def layer_mode(layer_id):
    return every_layer()[DATASETS.get(layer_id, (layer_id,))[0]].mode


def speaks_of(request, *names):
    """Whether any word of the request, misspelled or not, belongs to one of these names."""
    own = {word for name in names for word in tokens(name)}
    own |= {said for said, means in _SAME.items() if means in own}
    asked = {word for word in re.findall(r"[a-z0-9]+", str(request).casefold())} | set(tokens(request))
    return any(_like(word, other) for word in asked for other in own)


def control(name, controls):
    """(control id, candidates) from the catalog the page sent."""
    ids = {str(entry.get("id")): entry for entry in controls if isinstance(entry, dict)}
    if str(name).strip() in ids:
        return str(name).strip(), []
    return _choose([(score(name, key.replace(".", " ").replace("-", " "), entry.get("does", ""), entry.get("does", "")), key) for key, entry in ids.items()])


def actions():
    return {name: (about, properties, required) for name, about, properties, required in premium.TOOLS}


def action_problem(name, args):
    """Why an action cannot run as written, or None."""
    known = actions()
    if name not in known:
        return f"there is no action called {name}."
    _, properties, required = known[name]
    if unknown := [key for key in args if key not in properties]:
        return f"{name} has no argument {', '.join(unknown)}. Its arguments: {', '.join(properties) or 'none'}."
    if missing := [key for key in required if args.get(key) in (None, "")]:
        return f"{name} needs {', '.join(missing)}."
    for key, value in args.items():
        spec = properties[key]
        allowed = spec.get("enum")
        values = value if isinstance(value, list) else [value]
        if allowed and any(item not in allowed for item in values):
            return f"{name}: {key} must be one of {', '.join(map(str, allowed))}."
        if spec.get("type") in ("number", "integer") and not isinstance(value, (int, float)):
            return f"{name}: {key} must be a number."
        if spec.get("type") == "boolean" and not isinstance(value, bool):
            return f"{name}: {key} must be true or false."
    return None


def search(what, controls=()):
    """Layers, controls and actions that fit a description, for a model that is unsure of a name."""
    rows = [(score(what, entry.name, entry.id.replace("-", " "), entry.description), f"layer {entry.id}: {entry.name}") for entry in every_layer().values() if entry.mode != "reference"]
    rows += [(score(what, str(entry.get("id", "")).replace(".", " ").replace("-", " "), entry.get("does", ""), entry.get("does", "")),
              f"control {entry.get('id')}: {str(entry.get('does', ''))[:100]}") for entry in controls if isinstance(entry, dict)]
    rows += [(score(what, name.replace("_", " "), about), f"action {name}: {about[:100]}") for name, (about, _, _) in actions().items()]
    return [text for value, text in sorted(rows, key=lambda row: -row[0])[:8] if value >= 0.3]
