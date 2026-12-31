"""Buoys and beacons one by one, as volunteers mapped them in OpenStreetMap (the seamark:* tags that OpenSeaMap draws).

What a sailor sees is told by the shape and the colours, not by the side: in the Americas, Japan, Korea and the
Philippines (IALA region B) red marks stand to starboard, everywhere else to port. So the globe picks its model from
the hidden `_mark`, which holds the shape and the colours as mapped, and the card says the side as well.
"""

from app.services.feeds.geo import collect, point
from app.services.feeds.world import box, overpass

HALF = 0.25  # degrees north and east of the middle: a harbour and its approach
MOST = 3000

FAMILIES = {"lateral": "Channel mark", "cardinal": "Cardinal mark", "isolated_danger": "Isolated danger mark", "safe_water": "Safe water mark",
            "special_purpose": "Special mark"}
SIDES = {"port": "Port side of the channel", "starboard": "Starboard side of the channel",
         "preferred_channel_port": "Preferred channel to port", "preferred_channel_starboard": "Preferred channel to starboard",
         "north": "Pass to the north", "east": "Pass to the east", "south": "Pass to the south", "west": "Pass to the west"}
MEANS = {"isolated_danger": "A small danger with water all around it", "safe_water": "Safe water on every side"}
TINTS = {"red": "#ff5a52", "green": "#2fc76b", "yellow": "#f4c14b", "orange": "#ff9a3c", "white": "#f1f3f4", "black": "#c9d0d6"}
LIGHT_COLOURS = {"red": "R", "green": "G", "white": "W", "yellow": "Y", "blue": "Bu", "orange": "Or", "violet": "Vi"}


def words(value):
    """A tag's value as words: "no_entry;warning" is "no entry, warning"."""
    return ", ".join(part.strip().replace("_", " ") for part in str(value or "").split(";") if part.strip()) or None


def light(tags):
    """The light as charts write it: "Fl(2) R 6s"."""
    def read(name):
        return str(tags.get(f"seamark:light:{name}") or tags.get(f"seamark:light:1:{name}") or "").strip()
    character = read("character")
    if not character:
        return "Lit" if read("colour") else None
    group, period = read("group"), read("period")
    colour = "".join(LIGHT_COLOURS.get(part.strip(), "") for part in read("colour").split(";"))
    return " ".join(part for part in (character + (f"({group})" if group else ""), colour, f"{period}s" if period else "") if part)


def mark(element):
    tags = element.get("tags") or {}
    kind = str(tags.get("seamark:type") or "")
    thing, _, family = kind.partition("_")
    if thing not in ("buoy", "beacon") or family not in FAMILIES:
        return None
    own = {name: str(tags.get(f"seamark:{kind}:{name}") or "").strip() for name in ("shape", "colour", "category", "system")}
    colours = [part.strip() for part in own["colour"].split(";") if part.strip()]
    side = own["category"] if own["category"] in SIDES else ""
    # "Red can buoy", "Yellow and black pillar buoy", "Stake beacon"
    plain = " ".join(part for part in (" and ".join(dict.fromkeys(colours)) if len(set(colours)) < 3 else "", own["shape"].replace("_", " "), thing) if part)
    name = tags.get("seamark:name") or tags.get("name") or tags.get("ref") or plain[:1].upper() + plain[1:]
    topmark = words(tags.get("seamark:topmark:shape") or tags.get("seamark:daymark:shape"))
    feature = point(
        element.get("lon"), element.get("lat"), name, f"{FAMILIES[family]} · {thing}",
        url=f"https://www.openstreetmap.org/node/{element.get('id')}",
        _tint=TINTS.get(colours[0]) if colours else None,
        **{"Meaning": SIDES.get(side) or MEANS.get(family) or words(own["category"]), "Shape": words(own["shape"]),
           "Colours": words(own["colour"]), "Topmark": topmark, "Light": light(tags),
           "Light range (nmi)": tags.get("seamark:light:range") or tags.get("seamark:light:1:range"),
           "Fog signal": words(tags.get("seamark:fog_signal:category")), "Status": words(tags.get("seamark:status")),
           "Buoyage system": {"iala-a": "IALA region A", "iala-b": "IALA region B"}.get(own["system"].lower()),
           "Note": tags.get("seamark:information")})
    if feature:
        feature.properties["_mark"] = {"family": family, "side": side, "shape": own["shape"], "colour": colours[0] if colours else "",
                                       "beacon": thing == "beacon", "top": bool(topmark)}
    return feature


async def navigation_marks(client, lat, lon):
    query = f'[out:json][timeout:60];node["seamark:type"~"^(buoy|beacon)_"]({box(lat, lon, HALF)});out body {MOST};'
    elements = (await overpass(client, query))["elements"]
    note = "Buoys and beacons mapped by OpenStreetMap contributors around the map center. Not for navigation."
    if len(elements) >= MOST:
        note += f" Only {MOST:,} are shown here; zoom in further."
    return collect(mark(element) for element in elements), note
