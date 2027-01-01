"""Match numbered streets without treating a nearby house or street centroid as the destination."""
import asyncio
import json
import math
import re

from app.services import places
from app.services.address_text import DIRECTIONS, SUFFIXES, Fit, clean_number, fit, fit_loosely, latin, read, same_number, script, words
from app.services.feeds.geo import point
from app.services.feeds.http import FeedError
from app.services.feeds.surface import distance_km

_STATES = dict(zip(
    "al ak az ar ca co ct de fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ne nv nh nj nm ny nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi wy dc".split(),
    ("alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|"
     "illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|"
     "missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|"
     "ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|"
     "virginia|washington|west virginia|wisconsin|wyoming|district of columbia").split("|"), strict=True))
_STATE_NAMES = set(_STATES.values())

EXACT = "Exact"
ESTIMATED = "Estimated along the block"
BLOCK = "The block, not the door"
_ENGLISH = {"US", "CA", "GB", "IE", "AU", "NZ", "ZA"}
HERE = 2
_TWO_NUMBERS = {"CZ", "SK"}
_BUILDINGS = {"house", "building", "address", "place"}
CENSUS = "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress"
# Lower 48, Alaska, Hawaii and Puerto Rico, as rough boxes (south, north, west, east).
_US_BOXES = ((24.4, 49.5, -125.0, -66.9), (51.0, 71.6, -180.0, -129.9), (18.8, 22.4, -160.3, -154.7),
             (17.8, 18.6, -67.3, -65.2))


def normalize(query):
    """(house number, the text for the geocoders), the number None when the text is not an address."""
    address = read(query)
    return (address.number, address.query) if address else (None, " ".join(query.split()))


def country_of(feature):
    """The country a result is in: its own code, else the last part of the line under its name ("... , Germany" or "8010, AT")."""
    props = feature.properties
    if props.get("Country code"):
        return props["Country code"]
    last = str(props.get("subtitle", "")).rpartition(",")[2].strip()
    return last if re.fullmatch("[A-Z]{2}", last) else places.country_code(last)


def spot(feature):
    lon, lat = feature.geometry["coordinates"][:2]
    return lat, lon


def _city(phrase, lat, lon):
    """Whether a bundled city of this name is around the point: True, False when it is elsewhere, None when no city
    has the name. A bigger city reaches further; Winterthur is not Zürich."""
    rows = [row for name, row in places.cities() if name == phrase]
    if not rows:
        return None
    return any(distance_km(lat, lon, row[1], row[2]) <= 5 + math.sqrt(max(0, row[3] or 0)) / 80 for row in rows)


def _in_place(feature, address, left, trusted):
    """Whether everything written beside the street and number fits where the result is. `trusted`: the service that
    found it matches every word, so a city it writes in another language ("München", "Munich") is no objection. HERE:
    its street was already found in the right town, so only a postal code or a country can still object."""
    props = feature.properties
    lat, lon = spot(feature)
    said = [list(left), *(places.fold(part).split() for part in address.place)]
    said = [part for part in said if part]
    wide = places.fold(props.get("subtitle", "")).split()
    text = " " + " ".join(wide) + " "
    # The parts a city and its districts are named in. "Valencia" in the line may also be the whole province.
    narrow = set(places.fold(f"{props.get('Area') or ''} {str(props.get('subtitle', '')).partition(',')[0]}").split())
    known = set(wide) | narrow
    country = country_of(feature)
    coded = any(any(ch.isdigit() for ch in word) for word in known)
    first_name = True
    for part in said:
        codes = [word for word in part if any(ch.isdigit() for ch in word) and word not in known]
        if codes and (coded or not trusted):
            return False
        names = [word for word in part if not any(ch.isdigit() for ch in word)
                 and not (word in _STATES and (f" {_STATES[word]} " in text or country == "US" and trusted))
                 and not (country == "US" and word in {"us", "usa", "america"})]
        if not names:
            continue
        phrase, leading, first_name = " ".join(names), first_name, False
        missing = [word for word in names if word not in known]
        if not missing and (not leading or set(names) <= narrow or _city(phrase, lat, lon) is not False):
            continue
        code = places.country_code(phrase)
        if code and country and (code == country or not leading):
            if code != country:
                return False
            continue
        around = _city(phrase, lat, lon)
        if trusted != HERE and (around is False and leading or not around and not trusted):
            return False
    return bool(said)


def judge(feature, address, *, trusted=None):
    """How well a result answers a written address: (0 not at all, 1 maybe, 2 this street, and whether the number is
    the mapped one or only covered by it). Marks in the result whether its place is confirmed too."""
    if (feature.geometry or {}).get("type") != "Point":
        return 0, 0
    props = feature.properties
    street = props.get("Street")
    if not street:
        return 0, 0
    country = country_of(feature)
    if address.blocks:
        same = 2 * any(places.fold(town) == places.fold(street) and same_number(props.get("House number"), block, exact=True)
                       for town, block in address.blocks)
        found = Fit(2) if same else Fit(0)
        if not same and props.get("Pin") == EXACT:  # a building that has the whole number: "4-2-8" or its last part
            same = same_number(props.get("House number"), address.number, exact=True)
            found = Fit(1)
    else:
        if country in _ENGLISH and clean_number(props.get("House number")).endswith("/" + address.number):
            # "11/444 Hagley Avenue" is flat 11 of number 444, which is what was asked for.
            props["House number"], props["title"] = address.number, f"{address.number} {street}"
        same = same_number(props.get("House number"), address.number, exact=country == "US", either=country in _TWO_NUMBERS)
        found = fit(street, address)
    grade = found.grade if same else 0
    if not grade:
        return 0, 0
    if trusted is None:
        trusted = "Nominatim" in str(props.get("Source"))
    if grade == 2 and (country in _ENGLISH or not country):
        # "12 Main" may be Main Street or Main Avenue, and "Main Street" is not a road called just "Main".
        if found.said_kind and not found.road_kind:
            return 0, 0
        if found.road_kind and not found.said_kind:
            grade = 1
    if script(street) != script(address.street) and trusted:
        grade = 2
    # Missing locality fields require a choice. A contradictory postal code is never a match.
    codes = {word for word in places.fold(props.get("subtitle", "")).split() if word.isdigit() and len(word) >= 4}
    asked = {word for part in (" ".join(found.left), *address.place) for word in places.fold(part).split() if word.isdigit() and len(word) >= 4}
    if codes and asked and codes.isdisjoint(asked) and not trusted:
        return 0, 0
    props["Locality verified"] = grade == 2 and _in_place(feature, address, found.left, trusted)
    props["Zoom"] = 18
    return grade, same


def settle(judged, address):
    """The results worth showing, best first and one for each building, from (result, grade, same number) rows."""
    if address.place:
        # The town itself before its neighbours: "Zürich" is also the canton around it.
        town = [word for word in places.fold(address.place[0]).split() if not any(ch.isdigit() for ch in word)]
        inside = [row for row in judged if row[0].properties["Locality verified"]
                  and set(town) <= set(places.fold(str(row[0].properties.get("subtitle", "")).partition(",")[0]).split())]
        judged = inside or judged
    if any(same == 2 and grade == 2 for _, grade, same in judged):
        judged = [row for row in judged if row[2] == 2]
    judged = sorted(judged, key=lambda row: (not row[0].properties["Locality verified"], -row[1], -row[2],
                                             row[0].properties.get("Pin") == ESTIMATED,
                                             row[0].properties.get("Kind") not in _BUILDINGS))
    kept = []
    for feature, *_ in judged:
        # Every shop and office of a building has its address.
        if not any(_same_building(feature, other) for other in kept):
            kept.append(feature)
    return kept


def _same_building(one, other):
    apart = distance_km(*spot(one), *spot(other))
    if clean_number(one.properties["House number"]) != clean_number(other.properties["House number"]) \
            or (one.properties.get("Pin") == ESTIMATED) != (other.properties.get("Pin") == ESTIMATED):
        return False
    if all(one.properties.get(key) == other.properties.get(key) for key in ("title", "subtitle")):
        return apart < 0.6  # nothing in the list would tell them apart
    return apart < 0.04 or apart < 0.3 and words(one.properties["Street"]) == words(other.properties["Street"])


def on_street(feature, address):
    """Whether a result is the street an address names, or something on it."""
    props = feature.properties
    if (feature.geometry or {}).get("type") != "Point":
        return False
    if address.blocks:
        towns = [places.fold(town) for town, _ in address.blocks] + [places.fold(address.street)]
        return any(town in places.fold(props.get("title", "")) for town in towns)
    return fit_loosely(props.get("Street") or props.get("title") or "", address).grade > 0


def in_town(feature, address):
    """Whether a street a geocoder found is in the town that was written, as far as its answer tells."""
    left = () if address.blocks else fit_loosely(feature.properties.get("Street") or feature.properties.get("title") or "", address).left
    return not (left or address.place) or _in_place(feature, address, left, "Nominatim" in str(feature.properties.get("Source")))


def sure_pieces(streets, address):
    """The pieces of a street that Nominatim, which matches every word written, found in the right town."""
    return [f for f in streets if "Nominatim" in str(f.properties.get("Source")) and in_town(f, address)]


def beside(feature, pieces):
    return any(distance_km(*spot(feature), *spot(piece)) < 1.5 for piece in pieces)


def _tile_points(streets):
    """One point for each address tile the street's pieces are in, the first ones first."""
    points = {}
    for feature in streets:
        lat, lon = spot(feature)
        if abs(lat) <= 80:
            points.setdefault(places.address_tile(lat, lon), (lat, lon))
    return list(points.values())[:4]


async def tile_houses(client, streets, address):
    """The house in Overture's open address tiles, along the pieces of its street that a geocoder found."""
    def keep(text, street):
        number = text[:len(text) - len(street)]
        if address.blocks:
            return any(places.fold(town) == places.fold(street) and same_number(number, block, exact=True) for town, block in address.blocks)
        return bool(same_number(number, address.number, either=True)) and fit(street, address).grade == 2

    sure = sure_pieces(streets, address)
    points = _tile_points(streets)
    found = []
    # A long street runs on past the tiles its first pieces are in, so those around them are read when they lack it.
    for spots, reach in ((points, 400), (points[:2], 1500)):
        answers = await asyncio.gather(*(asyncio.wait_for(places.overture_addresses(client, lat, lon, keep, reach), 8)
                                         for lat, lon in spots), return_exceptions=True)
        found = [feature for rows in answers if not isinstance(rows, BaseException) for feature in rows]
        if found:
            break
    judged = []
    for feature in found:
        props = feature.properties
        text, street = str(props.get("address", "")), str(props.get("street") or "")
        props["House number"], props["Street"] = clean_number(text[:len(text) - len(street)]), street
        props["Source"], props["Pin"] = "Overture Maps", BLOCK if address.blocks else EXACT
        grade, same = judge(feature, address, trusted=HERE if beside(feature, sure) else False)
        if grade:
            judged.append((feature, grade, same))
            _spell(props, address)
    return settle(judged, address)


def _spell(props, address):
    """Address registers write "1546 MAIPU" and often leave the town out."""
    if address.blocks:
        props["title"] = f"{props['Street']} {props['House number']}"  # Japan writes the larger part first
    elif props["Street"].isupper() and latin(props["Street"]):
        props["title"] = " ".join(word.capitalize() for word in props["title"].split())
    line = str(props.get("subtitle", ""))
    if props["Locality verified"] and address.place and not re.search(r"[^\W\d]{3,}", line):
        props["subtitle"] = ", ".join(filter(None, [re.sub(r"\b\d{4,}\b\s*", "", part).strip() for part in address.place] + [line]))


def us_address(query, near=None):
    """Whether a numbered address is worth one US Census lookup: it ends with a US state or the US, names
    a ZIP code, or the map is over the US. A query that ends with another country never is."""
    words = places.fold(query).split()[1:]
    tail = [word for word in words if not word.isdigit()]
    while tail and tail[-1] in {"us", "usa", "america"}:
        tail.pop()
    text = " " + " ".join(tail) + " "
    # Checked before the country: "New Mexico", "New Jersey" and "Georgia" are also other places' names.
    if len(words) >= 3 and tail and (tail[-1] in _STATES or any(text.endswith(f" {name} ") for name in _STATE_NAMES)):
        return True
    scope = places.country_scope(query)
    if scope:
        return scope[1] == "US"
    if any(len(word) == 5 and word.isdigit() for word in words[1:]):
        return True
    if near:
        lat, lon = near
        return any(south <= lat <= north and west <= lon <= east for south, north, west, east in _US_BOXES)
    return False


def _title(text):
    return " ".join(word.capitalize() for word in str(text).split())


def _census_street(parts):
    """ "PENNSYLVANIA AVE NW" as "Pennsylvania Avenue Northwest", spelled the way OpenStreetMap spells streets."""
    words = " ".join(str(parts.get(key) or "") for key in
                     ("preQualifier", "preDirection", "preType", "streetName", "suffixType", "suffixDirection", "suffixQualifier"))
    return " ".join(DIRECTIONS.get(word, SUFFIXES.get(word, word)).capitalize() for word in words.casefold().split())


def _census_rows(data):
    rows = []
    for row in ((data.get("result") or {}).get("addressMatches") or [])[:6]:
        coordinates, parts = row.get("coordinates") or {}, row.get("addressComponents") or {}
        number = str(row.get("matchedAddress") or "").partition(" ")[0]
        street = _census_street(parts)
        if not number or not street:
            continue
        state = str(parts.get("state") or "").casefold()
        locality = ", ".join(filter(None, (_title(parts.get("city") or ""), _title(_STATES.get(state, state.upper())),
                                           str(parts.get("zip") or ""), "United States")))
        rows.append(point(coordinates.get("x"), coordinates.get("y"), f"{number} {street}", locality,
                          Kind="address", Zoom=18, Source="US Census", Pin=ESTIMATED,
                          **{"House number": number, "Street": street}))
    return [row for row in rows if row is not None]


async def census_places(client, query, near=None):
    """US addresses from the Census Bureau's keyless geocoder. Its points are placed along the TIGER address
    range of the block, so they are estimates; answers are kept for days because the ranges rarely change."""
    async def load():
        body = await client.read(CENSUS, {"address": query, "benchmark": "Public_AR_Current", "format": "json"},
                                 max_bytes=500_000)
        data = json.loads(body)
        if not isinstance(data, dict):
            raise FeedError("The US Census geocoder sent an unreadable answer.")
        return _census_rows(data)

    return await client.cached(("census-address", places.fold(query)), 3 * 86400, load)
