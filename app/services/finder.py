"""Find exactly what a request names in Panopta's own data: "TV99", "live TV in Telangana", "flights from the USA
to India", "earthquakes near Tokyo above 5".

The assistant's model (or the keyless command parser) fills in a small search plan. Nothing it writes is run: the plan
is data, checked here and carried out by this module. Matches are kept on a scratchpad for a while, so a follow-up
("only the Air India ones") narrows the same list instead of starting again.
"""

import asyncio
import difflib
import json
import math
import re
import unicodedata
from collections import OrderedDict
from secrets import token_urlsafe

from app.core.clock import monotonic
from app.services import regions
from app.services.feeds import media
from app.services.feeds.catalog import DATA_LOADERS, LAYERS
from app.services.feeds.http import FeedError
from app.services.feeds.route_table import arc_km

MAX_FEATURES = 3000     # sent to the globe; the count covers every match
NEAR_KM = 250           # "near Tokyo" with no distance given
WIDER_KM = 1000         # tried, and said, when that finds nothing
LAYER_WAIT = 25         # seconds one source may take
KEEP_SECONDS, KEEP_RESULTS = 1800, 48

TV = "live_tv"
CAMERAS = "cameras"
AIRCRAFT = ("flights", "military-flights", "emergency-squawks")

# Everyday words for what to look for, beyond layer names and ids. Several ids are searched together.
KINDS = {
    TV: ["live tv", "tv", "tvs", "television", "tv channel", "channel", "live channel", "live tv channel", "tv station", "broadcast", "live news"],
    "news-tv": ["news channel", "news tv", "tv news", "live news channel"],
    CAMERAS: ["camera", "live camera", "webcam", "traffic camera", "cctv", "cam", "live cam", "road camera"],
    "flights": ["flight", "plane", "aircraft", "airplane", "aeroplane", "jet", "air traffic"],
    "military-flights": ["military aircraft", "military flight", "military plane", "warplane"],
    ("baltic-ais", "norway-ships"): ["ship", "vessel", "boat", "ais"],
    "earthquakes": ["earthquake", "quake", "seismic"],
    "active-fires": ["fire", "wildfire", "active fire", "hotspot"],
    "cyclones": ["cyclone", "hurricane", "typhoon", "storm", "tropical storm"],
    "volcano-alerts": ["volcano", "volcano alert", "eruption"],
    "tsunami": ["tsunami", "tsunami warning", "tsunami message"],
}

# Other spellings of countries: what people type, and how the data sources write them.
COUNTRIES = {
    "united states": ["us", "usa", "u s", "u s a", "america", "united states of america", "the states"],
    "united kingdom": ["uk", "gb", "great britain", "britain", "u k"],
    "united arab emirates": ["uae", "emirates"], "south korea": ["korea rep", "korea", "republic of korea"],
    "north korea": ["korea dem people s rep", "dprk"], "russia": ["russian federation"], "vietnam": ["viet nam"],
    "turkey": ["turkiye"], "egypt": ["egypt arab rep"], "iran": ["iran islamic rep", "iran islamic republic of"],
    "venezuela": ["venezuela rb"], "yemen": ["yemen rep"], "syria": ["syrian arab republic"], "laos": ["lao pdr"],
    "slovakia": ["slovak republic"], "czechia": ["czech republic"], "kyrgyzstan": ["kyrgyz republic"],
    "hong kong": ["hong kong sar china"], "macau": ["macao sar china", "macao"], "brunei": ["brunei darussalam"],
    "congo kinshasa": ["congo dem rep", "dr congo", "drc", "democratic republic of the congo"], "congo": ["congo rep", "congo brazzaville"],
    "gambia": ["gambia the"], "bahamas": ["bahamas the"], "ivory coast": ["cote d ivoire"], "myanmar": ["burma"],
    "cape verde": ["cabo verde"], "macedonia": ["north macedonia"], "eswatini": ["swaziland"], "netherlands": ["holland", "the netherlands"], "india": ["bharat"],
}
_COUNTRY = {alias: name for name, aliases in COUNTRIES.items() for alias in aliases}

AIRLINES = {  # names and IATA codes → the ICAO prefix of the airline's call signs
    "AAL": "AA american", "UAL": "UA united", "DAL": "DL delta", "SWA": "WN southwest", "ASA": "AS alaska", "JBU": "B6 jetblue",
    "NKS": "NK spirit", "FFT": "F9 frontier", "HAL": "HA hawaiian", "ACA": "AC air canada", "WJA": "WS westjet", "BAW": "BA british airways",
    "VIR": "VS virgin atlantic", "AFR": "AF air france", "KLM": "KL klm", "DLH": "LH lufthansa", "SWR": "LX swiss", "AUA": "OS austrian",
    "IBE": "IB iberia", "ITY": "AZ ita", "SAS": "SK sas", "FIN": "AY finnair", "RYR": "FR ryanair", "EZY": "U2 easyjet", "WZZ": "W6 wizz air",
    "THY": "TK turkish", "UAE": "EK emirates", "QTR": "QR qatar", "ETD": "EY etihad", "SVA": "SV saudia", "AIC": "AI air india",
    "AXB": "IX air india express", "AKJ": "QP akasa air", "SEJ": "SG spicejet", "IGO": "6E indigo", "SIA": "SQ singapore", "CPA": "CX cathay",
    "JAL": "JL japan airlines", "ANA": "NH ana", "KAL": "KE korean", "AAR": "OZ asiana", "CCA": "CA air china", "CES": "MU china eastern",
    "CSN": "CZ china southern", "QFA": "QF qantas", "VOZ": "VA virgin australia", "ANZ": "NZ air new zealand", "LAN": "LA latam",
    "AMX": "AM aeromexico", "AVA": "AV avianca", "CMP": "CM copa", "ETH": "ET ethiopian", "MSR": "MS egyptair", "SAA": "SA south african",
    "UPS": "5X ups", "FDX": "FX fedex", "TAP": "TP tap", "EIN": "EI aer lingus", "LOT": "LO lot", "PAL": "PR philippine", "THA": "TG thai",
    "HVN": "VN vietnam", "GIA": "GA garuda", "MAS": "MH malaysia"}

# The number that ranks a layer's features, biggest first.
MEASURES = ["Magnitude", "Incident acreage", "Fire radiative power (MW)", "Acres", "Severity", "Population", "Wave height (m)",
            "Wind speed (kt)", "AQI", "PM2.5 (µg/m³)"]


class NotFound(Exception):
    """The plan names something that does not exist here; the message is for the user."""

    def __init__(self, message, status="unknown"):
        super().__init__(message)
        self.status = status


# --- Words --------------------------------------------------------------------------------------
def fold(value):
    """Lower case, no accents on Latin letters, punctuation as spaces. Marks in other scripts are part of the word."""
    out, latin = [], False
    for char in unicodedata.normalize("NFKD", str(value or "").casefold()):
        if unicodedata.category(char).startswith("M"):
            if not latin:
                out.append(char)
            continue
        latin = char.isascii() and char.isalpha()
        out.append(char if char.isalnum() else " ")
    return " ".join("".join(out).split())


def tokens(value):
    """Words and numbers on their own: "TV99", "tv 99" and "99TV" all give tv and 99."""
    text = fold(value)
    return re.findall(r"\d+|[a-z]+", text) if text.isascii() else text.split()


def singular(text):
    return " ".join(re.sub(r"(?<=[a-z]{2})s$", "", re.sub(r"ies$", "y", re.sub(r"(ch|sh)es$", r"\1", word))) for word in text.split())


def country(value):
    name = re.sub(r"^the ", "", fold(value))
    return _COUNTRY.get(name, name)


def has_phrase(text, phrase):
    return f" {phrase} " in f" {text} "


FILLER = {"channel", "live", "the", "stream", "broadcast", "station"}


def match_names(rows, name):
    """(matches, how) for the features whose name is `name`. `rows` is [(feature, [names])]. The closest kind of match
    wins: the name itself, the same words in another order, names that contain all its words, then a near spelling."""
    wanted = fold(name)
    words = [word for word in tokens(name) if word not in FILLER] or tokens(name)
    if not words:
        return [], "none"
    squeezed, ordered = "".join(words), sorted(words)
    stages = {"exact": [], "words": [], "part": []}
    spelled = []
    for feature, names in rows:
        best = None
        for label in names:
            if not label:
                continue
            own = [word for word in tokens(label) if word not in FILLER] or tokens(label)
            joined = "".join(own)
            if fold(label) == wanted or joined == squeezed:
                best = "exact"
                break
            if sorted(own) == ordered:
                best = "words"
            elif best is None and set(words) <= set(own):
                best = "part"
            spelled.append((joined, feature))
        if best:
            stages[best].append(feature)
    for how, found in stages.items():
        if found:
            return found, how
    if len(squeezed) < 5:
        return [], "none"
    # Digits are never a typing mistake: "TV9" must not become "TV5".
    digits = re.findall(r"\d+", squeezed)
    alike = [(ratio, feature) for joined, feature in spelled if re.findall(r"\d+", joined) == digits
             and (ratio := difflib.SequenceMatcher(None, squeezed, joined).ratio()) >= 0.84]
    if not alike:
        return [], "none"
    top = max(ratio for ratio, _ in alike)
    unique = {id(feature): feature for ratio, feature in alike if ratio >= top - 0.01}
    return list(unique.values()), "close"


# --- What to search ------------------------------------------------------------------------------
def _searchable(layer_id):
    layer = LAYERS.get(layer_id)
    return bool(layer and layer.mode == "data" and layer_id in DATA_LOADERS)


def resolve_kind(what):
    """The layers (or TV/CAMERAS) a request's noun means."""
    raw = str(what or "").strip()
    if "," in raw:
        groups = [resolve_kind(part) for part in raw.split(",")[:6] if part.strip()]
        if len(groups) > 1 and any(_is_tv(group) or group == (CAMERAS,) for group in groups):
            raise NotFound("Ask for TV channels or cameras on their own, without other layers.", "unknown_kind")
        return tuple(dict.fromkeys(layer_id for group in groups for layer_id in group))
    if raw in (TV, CAMERAS) or raw.startswith("tv-") or raw == "news-tv":
        return (raw,)
    if _searchable(raw):
        return (raw,)
    wanted = singular(fold(raw))
    if not wanted:
        raise NotFound("What should I look for? For example flights, live TV or earthquakes.", "unknown_kind")
    for ids, names in KINDS.items():
        if wanted in names:
            group = ids if isinstance(ids, tuple) else (ids,)
            return tuple(id for id in group if id in (TV, CAMERAS) or id.startswith(("tv-", "news-tv")) or _searchable(id))
    best = None
    for layer in LAYERS.values():
        if not _searchable(layer.id):
            continue
        names = {singular(fold(layer.name)), singular(fold(layer.id)), singular(fold(re.sub(r"\(.*?\)", "", layer.name)))}
        if wanted in names:
            return (layer.id,)
        own = set(" ".join(names).split())
        shared = len(set(wanted.split()) & own)
        if shared == len(set(wanted.split())) and (best is None or len(own) < best[0]):
            best = (len(own), layer.id)
    if best:
        return (best[1],)
    raise NotFound(f"I have no data called “{raw}”.", "unknown_kind")


def _is_tv(kinds):
    return kinds[0] in (TV, "news-tv") or kinds[0].startswith("tv-")


def camera_layers(region):
    """The camera networks that can cover a region: asking all of them for one city would be wasteful."""
    layers = [layer for layer in LAYERS.values() if layer.category == "Cameras" and _searchable(layer.id) and not layer.local]
    if not region:
        return [layer.id for layer in layers]
    places = {country(part) for part in region["label"].split(",")} | {fold(region["name"])}
    chosen = []
    for layer in layers:
        covers = fold(f"{layer.coverage} {layer.name}")
        for alias, full in _COUNTRY.items():
            if len(alias) <= 3 and has_phrase(covers, alias):
                covers += f" {full}"
        own = [country(part) for part in re.split(r"[,()]", layer.coverage)]
        # "Austin, Texas" belongs to a search for Texas, and the Texas network to a search for Austin.
        specific = fold(re.split(r"[,(]", layer.coverage)[0])
        if any(len(place) > 2 and has_phrase(specific, place) for place in places) or country(region["name"]) in own \
                or has_phrase(covers, country(region["name"])):
            chosen.append(layer.id)
    return chosen


# --- The scratchpad -------------------------------------------------------------------------------
_results: OrderedDict = OrderedDict()


def remember(kinds, rows, title):
    now = monotonic()
    while _results and (len(_results) >= KEEP_RESULTS or next(iter(_results.values()))["until"] <= now):
        _results.popitem(last=False)
    token = token_urlsafe(12)
    _results[token] = {"until": now + KEEP_SECONDS, "kinds": kinds, "rows": rows, "title": title}
    return token


def recall(token):
    entry = _results.get(token)
    if not entry or entry["until"] <= monotonic():
        _results.pop(token, None)
        raise NotFound("The earlier results are no longer kept. Ask for them again.", "expired")
    return entry


# --- The search -----------------------------------------------------------------------------------
def point_of(feature):
    geometry = feature.geometry or {}
    if geometry.get("type") == "Point":
        return geometry["coordinates"][:2]
    west, south, east, north = 180, 90, -180, -90

    def walk(item):
        nonlocal west, south, east, north
        if item and isinstance(item[0], (int, float)):
            west, east, south, north = min(west, item[0]), max(east, item[0]), min(south, item[1]), max(north, item[1])
        else:
            for part in item:
                walk(part)

    walk(geometry.get("coordinates") or [])
    return [(west + east) / 2, (south + north) / 2] if west <= east else None


def measure_of(feature):
    for key in MEASURES:
        value = feature.properties.get(key)
        try:
            number = float(value)
        except (TypeError, ValueError):
            continue
        if math.isfinite(number):
            return number
    return None


def names_of(feature):
    p = feature.properties
    names = [p.get("title"), p.get("Registration"), p.get("ICAO address")]
    if p.get("_channel_aliases"):
        names += [alias for alias in json.loads(p["_channel_aliases"]) if isinstance(alias, str)]
    return [name for name in names if isinstance(name, str)]


def text_of(feature):
    return fold(" ".join(str(value) for key, value in feature.properties.items()
                         if not key.startswith("_") and key != "url" and isinstance(value, (str, int, float))))


def airline_prefix(value):
    raw = str(value).strip()
    if raw.upper() in AIRLINES:
        return raw.upper()
    wanted = re.sub(r" (airlines?|airways)$", "", fold(raw))
    for prefix, names in AIRLINES.items():
        iata, _, label = names.partition(" ")
        if raw.upper() == iata or wanted in (label, re.sub(r" (airlines?|airways)$", "", label)):
            return prefix
    if re.fullmatch(r"[A-Z]{3}", raw):
        return raw
    raise NotFound(f"I do not know the airline “{raw}”. Try its three-letter code.", "unknown_airline")


def call_signs(value):
    """"AI 126" is broadcast as AIC126."""
    raw = re.sub(r"[\s-]", "", str(value)).upper()
    signs = {raw}
    found = re.fullmatch(r"([A-Z0-9]{2})(\d{1,4}[A-Z]?)", raw)
    if found:
        signs.update(prefix + found[2] for prefix, names in AIRLINES.items() if names.split(" ")[0] == found[1])
    return signs


async def _end_test(client, rows, value, side):
    """Whether a flight's origin ("_from") or destination ("_to") is in `value`: a country, an airport code, a city, or
    else a region whose outline contains the airport."""
    code, label = f"_{side}_code", side.title()
    routed = [feature for _, feature in rows if feature.properties.get(code)]
    wanted, upper = country(value), str(value).strip().upper()
    tests = [
        lambda p: country(p.get(f"_{side}_country")) == wanted,
        lambda p: p.get(code) == upper or (len(upper) == 4 and upper[0] == "K" and p.get(code) == upper[1:]),
        lambda p: has_phrase(fold(str(p.get(label) or "").partition("·")[2]), re.sub(r" (international|intl|airport)\b", "", fold(value))),
    ]
    for test in tests:
        if any(test(feature.properties) for feature in routed):
            return test
    try:
        region = await regions.outline(client, value)
    except FeedError:
        return lambda p: False
    return lambda p: p.get(code) is not None and regions.contains(region, p[f"_{side}_lon"], p[f"_{side}_lat"])


def _tv_in(rows, region, name):
    """TV channels are placed by the country, state or city they broadcast to, so those names are checked before the map
    position (which is fanned out to keep every channel clickable)."""
    wanted, code = country(name), str(name).strip().upper()
    found = [row for row in rows if country(row[1].properties.get("Country")) == wanted or row[1].properties.get("_country_code") == code]
    if found:
        return found, None
    places = [(row, fold(re.sub(r"\(.*", "", str(row[1].properties.get("Placed at") or "")))) for row in rows]
    found = [row for row, place in places if place == fold(name)]
    if found or not region:
        return found, None
    found = [row for row in rows if regions.contains(region, *point_of(row[1]))]
    if found:
        return found, None
    # Channels are often only known by state: a city then answers with its state, and says so.
    for part in region["label"].split(",")[1:-1]:
        found = [row for row, place in places if place == fold(part)]
        if found:
            return found, part.strip()
    return [], None


def _key(feature):
    p = feature.properties
    return str(p.get("ICAO address") or p.get("_channel_id") or p.get("title") or "")


async def find(client, plan, read):
    """Carry out one plan. `read(layer_id, lat, lon)` answers a layer snapshot. Returns what to show."""
    notes, missing, sources = [], [], {}
    region = near = None

    if plan.get("region"):
        try:
            region = await regions.outline(client, plan["region"])
        except FeedError:
            # Live TV and countries can still match by name; other layers need the outline.
            region = plan.get("region_box") and {"name": plan["region"], "label": plan["region"], "kind": "place",
                                                 "bbox": plan["region_box"], "geometry": None}
    if plan.get("near_lat") is not None and plan.get("near_lon") is not None:
        near = (plan["near_lat"], plan["near_lon"])

    if plan.get("within"):
        earlier = recall(plan["within"])
        kinds, rows = earlier["kinds"], list(earlier["rows"])
    else:
        kinds = resolve_kind(plan.get("what"))
        rows = []
        if _is_tv(kinds):
            groups = await media.placed_channels(client, check_streams=False)
            for group, features in groups.items():
                layer = "news-tv" if group == "news" else f"tv-{group}"
                if kinds[0] in (TV, layer):
                    rows += [(layer, feature) for feature in features]
        else:
            if kinds == ("flights",) and plan.get("name"):
                kinds = ("flights", "military-flights")  # one aircraft may only be in the military feed
            ids = camera_layers(region) if kinds == (CAMERAS,) else list(kinds)
            if region:
                west, south, east, north = region["bbox"]
                centre = ((south + north) / 2, ((west + east) / 2) if west <= east else ((west + east + 360) / 2 + 180) % 360 - 180)
            else:
                centre = near or (plan.get("lat") or 0, plan.get("lon") or 0)
            centre = (max(-85, min(85, centre[0])), centre[1])

            async def load(layer_id):
                return layer_id, await asyncio.wait_for(asyncio.shield(asyncio.ensure_future(read(layer_id, *centre))), LAYER_WAIT)

            answers = await asyncio.gather(*(load(layer_id) for layer_id in ids), return_exceptions=True)
            for layer_id, answer in zip(ids, answers, strict=True):
                if isinstance(answer, (FeedError, TimeoutError)):
                    missing.append(LAYERS[layer_id].name)
                elif isinstance(answer, BaseException):
                    raise answer
                else:
                    snapshot = answer[1]
                    sources[layer_id] = {"fetched_at": snapshot.fetched_at.isoformat(), "stale": snapshot.stale, "note": snapshot.note}
                    rows += [(layer_id, feature) for feature in snapshot.features]
            if ids and len(missing) == len(ids):
                raise FeedError(f"{', '.join(missing[:3])} did not answer. Try again in a moment.")
            if region and any(LAYERS[layer_id].local for layer_id in ids if layer_id not in AIRCRAFT):
                notes.append("This source only answers around one point, so the edges of a large area may be missing.")

    is_tv = _is_tv(kinds)
    is_air = kinds[0] in AIRCRAFT
    total = len(rows)
    scope = []

    if (region or near) and rows and not is_tv and not any(feature.geometry for _, feature in rows[:200]):
        raise NotFound(f"{LAYERS[rows[0][0]].name} is placed by the globe itself, so it cannot be searched by place.", "not_placed")

    # Where: a named region or a distance from a place.
    if plan.get("region"):
        if is_tv:
            rows, wider = _tv_in(rows, region, plan["region"])
            if wider:
                notes.append(f"Channels there are only listed by state, so these are for {wider}.")
        elif region:
            def inside():
                return [row for row in rows if (at := point_of(row[1])) and regions.contains(region, *at)]
            rows = await asyncio.to_thread(inside)
        else:
            raise NotFound(f"I could not find a place called {plan['region']}.", "unknown_region")
        scope.append(f"in {region['name'] if region else plan['region']}")
    distances = {}
    if near:
        for row in rows:
            at = point_of(row[1])
            if at:
                distances[id(row[1])] = arc_km(near[0], near[1], at[1], at[0])
        km = plan.get("radius_km") or NEAR_KM
        close = [row for row in rows if distances.get(id(row[1]), math.inf) <= km]
        if not close and not plan.get("radius_km"):
            km = WIDER_KM
            close = [row for row in rows if distances.get(id(row[1]), math.inf) <= km]
            if close:
                notes.append(f"Nothing within {NEAR_KM} km, so these are within {WIDER_KM:,} km.")
        rows = close
        scope.append(f"within {km:g} km of {plan.get('near') or 'there'}")

    # Flights: the airline and both ends of the route.
    if is_air:
        # "Only the Air India ones" says what to match; for aircraft that is usually an airline.
        for key, other in (("match", "airline"), ("airline", "match")):
            if plan.get(key) and not plan.get(other):
                try:
                    airline_prefix(plan[key])
                    known = "airline"
                except NotFound:
                    known = "match"
                if known != key:
                    plan = {**plan, known: plan[key], key: None}
                break
        seen = set()
        rows = [row for row in rows if not (key := _key(row[1])) or not (key in seen or seen.add(key))]
        if plan.get("airline"):
            prefix = airline_prefix(plan["airline"])
            rows = [row for row in rows if re.match(rf"{prefix}\d", str(row[1].properties.get("title") or "").upper())]
            scope.insert(0, f"by {plan['airline']}")
        if plan.get("from") or plan.get("to"):
            routed = sum(1 for _, feature in rows if feature.properties.get("_from_code"))
            if rows:
                notes.append(f"Routes are known for {round(100 * routed / len(rows))}% of these aircraft, so some flights may be missing.")
            checks = [await _end_test(client, rows, plan[side], side) for side in ("from", "to") if plan.get(side)]
            rows = [row for row in rows if all(check(row[1].properties) for check in checks)]
            scope += [f"{side} {plan[side]}" for side in ("from", "to") if plan.get(side)]

    if plan.get("match"):
        words = [singular(word) for word in fold(plan["match"]).split()]
        rows = [row for row in rows if all(word in text_of(row[1]) for word in words)]
        scope.append(f"matching “{plan['match']}”")
    if plan.get("minimum") is not None:
        rows = [row for row in rows if (value := measure_of(row[1])) is not None and value >= plan["minimum"]]
        scope.insert(0, f"of {plan['minimum']:g} or more")

    if plan.get("name"):
        if is_air:
            signs = call_signs(plan["name"])
            found = [row[1] for row in rows if any(re.sub(r"[\s-]", "", name).upper() in signs for name in names_of(row[1]))]
            how = "exact"  # a call sign is never guessed
        else:
            found, how = await asyncio.to_thread(match_names, [(feature, names_of(feature)) for _, feature in rows], plan["name"])
        chosen = {id(feature) for feature in found}
        rows = [row for row in rows if id(row[1]) in chosen]
        if how == "close" and rows:
            notes.append(f"There is no exact “{plan['name']}”; this is the closest name.")

    if near:
        rows.sort(key=lambda row: distances.get(id(row[1]), math.inf))
    else:
        ranked = {id(feature): measure_of(feature) for _, feature in rows}
        rows.sort(key=lambda row: (math.inf if ranked[id(row[1])] is None else -ranked[id(row[1])], str(row[1].properties.get("title") or "").casefold()))
    if missing:
        notes.append(f"No answer from {', '.join(missing[:3])}.")

    noun = ("live TV channel" if is_tv else "camera" if kinds == (CAMERAS,) else "flight" if kinds[0] == "flights" and len(kinds) <= 2 and is_air
            else " and ".join(LAYERS[layer_id].name for layer_id in kinds[:3]))
    plural = f"{noun}s" if noun in ("live TV channel", "camera", "flight") else noun
    if plural[1:2].islower():
        plural = plural[:1].lower() + plural[1:]  # "Earthquakes" mid-sentence, but "NWS alerts" as it is
    where = " ".join(scope)
    title = " ".join(part for part in (plan.get("name") or plural[:1].upper() + plural[1:], where) if part)
    if not rows:
        asked = f"{noun} called “{plan['name']}”" if plan.get("name") else plural
        return {"status": "none", "count": 0, "searched": total, "title": title, "region": region,
                "note": " ".join([f"I found no {asked}{' ' + where if where else ''} right now.", *notes])}

    token = remember(kinds, rows, title)
    count = len(rows)
    if count == 1:
        title = str(rows[0][1].properties.get("title") or title)  # "99TV", not "tv99" as it was typed
        note = f"Found {rows[0][1].properties.get('title')}."
    elif plan.get("name"):
        options = ", ".join(str(feature.properties.get("title")) for _, feature in rows[:8])
        note = f"{count:,} {plural} match “{plan['name']}”: {options}{' and more' if count > 8 else ''}. Which one do you want?"
    else:
        note = f"Found {count:,} {plural}{' ' + where if where else ''}."
    if count > MAX_FEATURES:
        notes.append(f"The first {MAX_FEATURES:,} are shown.")
    shown = {}
    for layer_id, feature in rows[:MAX_FEATURES]:
        shown.setdefault(layer_id, []).append(feature)
    return {
        "status": "ok", "count": count, "searched": total, "title": title, "note": " ".join([note, *notes]), "caveat": " ".join(notes), "result_id": token,
        "ask_which": bool(plan.get("name")) and count > 1, "region": region, "kind": "tv" if is_tv else "aircraft" if is_air else "feature",
        "layers": [{"id": layer_id, "name": LAYERS[layer_id].name, "features": features, **sources.get(layer_id, {})}
                   for layer_id, features in shown.items()],
        "keys": [_key(feature) for _, feature in rows[:12]],
    }
