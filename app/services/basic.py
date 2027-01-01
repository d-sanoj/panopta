"""What the search box can do: find a place by name, and switch one named layer on or off. Nothing else.

This is an allowlist: no model reads the text. It reads no intent: text is a place's name, one layer's name, a whole
command that switches exactly one layer, or it is none of those and gets one notice and no action. It reads only the
place index, the place search and the layer list, and shares nothing with the tools a connected MCP client uses (map_tools.py).
"""

import re
from functools import lru_cache

from app.services import lookup, places
from app.services.feeds.catalog import LAYERS

NOTICE = "Search finds places and switches layers. For anything more, connect an MCP client with the MCP button."
STATUS = "Places, flights and layer switches"  # as in basic.js
MOST_LAYERS, MOST_PLACES = 5, 6
_SWITCH = re.compile(r"^(?:turn|switch) (?:(on|off) (?:the )?(.+?)|(?:the )?(.+?) (on|off))(?: layer)?", re.IGNORECASE)

# Signs that a text asks for something rather than names a place. They only ever decline: none of them starts an
# action, and a place whose full name has one of them ("Show Low Regional Airport") is found by that name first.
_ASKS = set("show find list turn switch enable disable hide highlight isolate follow track count compare rank filter draw mark pin save undo "
            "restore clear remove add play stop start open close zoom fly go take tell give make set what which where when who why how is are "
            "can could please sort measure simulate navigate directions".split())
_LIMITS = set("near nearby nearest closest within only than fastest slowest highest lowest strongest largest biggest latest newest deepest every".split())
_JOINS = set("in over above below under between from to and or with around inside across by then".split())
_CODE = re.compile(r"[<>{}\[\]=;|\\`]|[a-z]{2,}:\S", re.IGNORECASE)  # markup, JSON and links: no place is called that
_QUANTITY = re.compile(r"\b\d[\d,.]*\s*(?:ft|feet|km|kilomet\w+|miles?|met(?:er|re)s?|knots?|kts?|mph|hours?|days?|minutes?)\b", re.IGNORECASE)


@lru_cache(maxsize=1)
def _layers():
    """(layer, its folded name, its folded id) for every layer that can be switched."""
    return [(layer, places.fold(layer.name), places.fold(layer.id)) for layer in LAYERS.values() if layer.mode != "reference"]


@lru_cache(maxsize=1)
def _layer_words():
    """The words layers are called by, without the places in their names ("Japan earthquakes")."""
    words = {word for _, name, code in _layers() for word in f"{name} {code}".split() if len(word) > 3}
    nations = {word for name in places.countries() for word in name.split()}
    words -= nations
    return words | {word.removesuffix("s") for word in words} | {"plane", "planes", "flight", "ships", "ship"}


def one_layer(name):
    """The layer with exactly this name or ID, when there is exactly one."""
    said = places.fold(name)
    said = places.fold(lookup.FORMER.get(said, said))
    found = {layer.id: layer for layer, title, code in _layers() if said and said in (title, code)}
    return next(iter(found.values())) if len(found) == 1 else None


def switch(text):
    """(is it a command to switch something, the one layer it names or None, on)."""
    said = _SWITCH.fullmatch(" ".join(text.split()).rstrip(".!"))
    if not said:
        return False, None, None
    return True, one_layer(said[2] or said[3]), (said[1] or said[4]).lower() == "on"


def layers_like(text):
    said = places.fold(text)
    if len(said) < 2:
        return []
    def rank(row):
        _, title, code = row
        return (0 if said in (title, code) else 1 if title.startswith(said) else 2 if any(word.startswith(said) for word in title.split()) else 3, len(title))
    found = sorted((row for row in _layers() if said in row[1] or said == row[2]), key=rank)
    return [layer.id for layer, *_ in found[:MOST_LAYERS]]


def asks(text):
    """Whether a text is a request, so it must not go to the place search."""
    words = places.fold(text).split()
    if not words or len(words) > 14 or "?" in text or words[0] in _ASKS or _QUANTITY.search(text) or _CODE.search(text) or _LIMITS & set(words):
        return True
    data = _layer_words() & set(words)
    return bool(data) and (bool(_JOINS & set(words)) or (len(words) == 2 and any(char.isdigit() for char in words[1])))


def alike(feature, text):
    """Whether a found place shares most of the words typed, misspelt or not: a place service answers almost anything."""
    from difflib import SequenceMatcher
    said = feature.properties
    if "Locality verified" in said or said.get("missing_number"):
        return True  # an address was compared part by part already
    about = places.fold(f"{said.get('title', '')} {said.get('subtitle', '')} {said.get('Area') or ''}").split()
    words = places.fold(text).split()
    if not places.same_writing(about, words):
        return bool(about and words)  # another script: the words cannot be compared, and the service matched them
    title = places.fold(said.get("title", ""))
    if len(title) > 1 and not title.isascii() and title in places.fold(text).replace(" ", ""):
        return True  # Chinese and Japanese are written without spaces
    near = sum(any(one.startswith(word) or SequenceMatcher(None, word, one).ratio() >= 0.72 for one in about) for word in words)
    return bool(words) and near * 2 >= len(words) and (len(words) > 1 or near == 1)


def named(features, text):
    """The place the text names in full, when only one does: its index, else None."""
    said = places.fold(text)
    scope = places.country_scope(text)
    head = places.fold(scope[0]) if scope else None
    country = places.country_code(text)
    if len(features) == 1 and features[0].properties.get("Locality verified"):
        return 0
    exact = []
    for at, feature in enumerate(features):
        about = feature.properties
        title = places.fold(re.sub(r" \([A-Z0-9]{3,4}\)$", "", str(about.get("title", ""))))
        inside = scope and title == head and scope[1].casefold() in str(about.get("subtitle", "")).casefold().replace("·", " ").replace(",", " ").split()
        if about.get("Kind") == "coordinates":
            return at
        if title == said or inside or (country and about.get("Kind") == "country" and at == 0):
            exact.append(at)
    return exact[0] if len(exact) == 1 else None


async def search(text, find):
    """Everything basic search says about one text. `find(text)` is the place search; it raises when it is down."""
    text = " ".join(str(text).split())
    empty = {"status": STATUS, "notice": None, "switch": None, "layers": [], "places": [], "exact": None, "failed": None, "address": None}
    command, layer, on = switch(text)
    if command:
        return {**empty, "switch": {"layer": layer.id, "on": on}} if layer else {**empty, "notice": NOTICE}
    found = {**empty, "layers": layers_like(text)}
    here = places.local_places(text, MOST_PLACES)
    known = named(here, text) is not None or any(places.fold(one.properties.get("title", "")) == places.fold(text) for one in here)
    if one_layer(text) and not known:
        return found
    if not known and asks(text):
        return {**empty, "layers": found["layers"], "notice": NOTICE if not found["layers"] else None}
    try:
        # A place service is asked only for a name the bundled index does not know.
        rows = here or [row for row in await find(text) if alike(row, text)]
    except Exception as error:
        return {**found, "failed": f"The place search failed: {error}"}
    rows = rows[:MOST_PLACES]
    about = rows[0].properties if rows else {}
    address = "found" if "Locality verified" in about else "missing" if about.get("missing_number") else None
    return {**found, "places": rows, "exact": named(rows, text) if not one_layer(text) else None, "address": address}
