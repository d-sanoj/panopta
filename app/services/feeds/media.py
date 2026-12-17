"""Live video and camera feeds: news TV (iptv-org), YouTube live search, NASA video, wildfire and
volcano cameras, national-park and Windy webcams. Keyed sources read their key from the environment."""

import asyncio
import json
import math
import os
import re
import unicodedata
from time import time

from app.services.feeds.http import FeedError
from app.services.feeds.geo import collect, finite, json_data, point, safe_link

YOUTUBE_KEY = os.environ.get("YOUTUBE_API_KEY", "").strip()
NPS_KEY = os.environ.get("NPS_API_KEY", "").strip()
WINDY_KEY = os.environ.get("WINDY_API_KEY", "").strip()

# NASA's own ISS broadcasts on YouTube (exterior cameras, crew and space-to-ground audio).
ISS_STREAMS = ("ROboUHfPUrU", "M3HKLzjvKPc")


# --- Country capitals (World Bank), used to place channels -------------------------------------
_capitals = {"at": 0.0, "rows": {}}


async def capitals(client):
    """ISO2 code -> (country name, capital, lon, lat), refreshed weekly."""
    if time() - _capitals["at"] < 7 * 86400 and _capitals["rows"]:
        return _capitals["rows"]
    data = await json_data(client, "https://api.worldbank.org/v2/country", {"format": "json", "per_page": 400})
    rows = {}
    for row in data[1]:
        lon, lat = finite(row.get("longitude")), finite(row.get("latitude"))
        if lon is not None and lat is not None and row.get("capitalCity"):
            rows[row["iso2Code"].upper()] = (row["name"], row["capitalCity"], lon, lat)
    _capitals.update(at=time(), rows=rows)
    return rows


def _spread(lon, lat, index, total, turn=0.0, step=0.09):
    """Fan points out around a place (golden-angle spiral) so every channel stays clickable."""
    if total <= 1:
        return lon, lat
    radius = step * math.sqrt(index + 0.5)
    angle = index * 2.399963 + turn
    return lon + radius * math.cos(angle) / max(0.2, math.cos(math.radians(lat))), lat + radius * math.sin(angle)


# --- Live news TV (iptv-org) ------------------------------------------------------------------
# Each channel is placed where it broadcasts, from most to least specific:
#   1. the city or state its feed is tagged with (iptv-org broadcast_area ct/ and s/),
#   2. a state, province or city named in the channel's name ("Zee Rajasthan", "Kolkata TV"),
#   3. a few well-known regional channels whose names don't say where they are,
#   4. its language, in countries where a language belongs to one region (Telugu, Tamil, Catalan…),
#   5. otherwise it is national and sits at the capital.
# Positions come from Wikidata (ISO 3166-2 codes and city items), cached on disk.
import pathlib

ISO_FIX = {"UK": "GB"}
IPTV = "https://iptv-org.github.io/api"
PLACE_CACHE = pathlib.Path(__file__).resolve().parents[3] / ".cache" / "news-places.json"
WIKIDATA = "https://query.wikidata.org/sparql"
SUBDIVISION_POINTS = json.loads((pathlib.Path(__file__).resolve().parents[2] / "data" / "places" / "subdivision-points.json").read_text())
WIKIDATA_HEADERS = {"User-Agent": "Panopta/1.0 (local viewer)", "Accept": "application/sparql-results+json"}
# iptv-org and Wikidata spell a few ISO 3166-2 codes differently.
CODE_ALIASES = {"IN-TG": "IN-TS", "IN-OR": "IN-OD", "IN-UT": "IN-UK", "IN-CT": "IN-CG"}
# Short forms used in channel names.
NAME_ALIASES = {"IN": [(r"\bUP\b", "IN-UP"), (r"\bMP\b", "IN-MP"), (r"\bAP\b", "IN-AP"), (r"\bHP\b", "IN-HP"),
                       (r"\bJ ?& ?K\b|\bJK\b", "IN-JK"), (r"\bOdia\b|\bOdisha\b|\bOrissa\b", "IN-OD"), (r"\bBangla\b", "IN-WB"),
                       (r"\bTelangana\b", "IN-TS"), (r"\bNorth[- ]?East\b|\bNE News\b", "IN-AS")],
                "US": [(r"\bBay Area\b", "US-CA"), (r"\bPhilly\b", "US-PA"), (r"\bConn?ecticut\b|\bConneticut\b", "US-CT")],
                "PK": [(r"\bKPK\b", "PK-KP")], "ES": [(r"\bCatalunya\b", "ES-CT"), (r"\bEuskadi\b", "ES-PV")]}
# Regional channels whose names don't say where they broadcast.
KNOWN_REGIONAL = {"ABP Ganga": "IN-UP", "IBC 24": "IN-CG", "Bansal News": "IN-MP", "First India News": "IN-RJ",
                  "Hornbill TV": "IN-NL", "Kashish News": "IN-JH", "Argus News": "IN-OD", "Munsif TV": "IN-TS",
                  "Sakshi TV": "IN-AP", "TV9 Telugu": "IN-TS", "Asianet News": "IN-KL", "Puthiya Thalaimurai": "IN-TN",
                  "Sach Bedhadak": "IN-RJ", "Vistaar News": "IN-MP", "Swadesh News": "IN-MP", "CVR English": "IN-TS",
                  "India Ahead": "IN-TS", "Naxatra News Hindi": "IN-OD", "WSOC Now": "US-NC"}
# Place names that are also ordinary words in channel names ("NTD TV English", "Salem News Channel").
NOT_PLACES = {"english", "congress", "salem", "national", "liberty", "victoria", "mission", "unity", "union", "freedom",
              "independence", "republic", "paradise", "hollywood", "nation", "truth", "global", "world", "prime", "express"}
# Languages spoken mainly in one region of a multilingual country.
REGIONAL_LANGUAGES = {
    "IN": {"tel": "IN-TS", "tam": "IN-TN", "kan": "IN-KA", "mal": "IN-KL", "mar": "IN-MH", "ben": "IN-WB", "guj": "IN-GJ",
           "pan": "IN-PB", "ori": "IN-OD", "asm": "IN-AS", "bho": "IN-BR", "kas": "IN-JK", "kok": "IN-GA", "gom": "IN-GA", "mni": "IN-MN", "hne": "IN-CG"},
    "ES": {"cat": "ES-CT", "eus": "ES-PV", "glg": "ES-GA"},
    "CA": {"fra": "CA-QC"},
    "CH": {"ita": "CH-TI", "fra": "CH-GE"},
    "PK": {"pus": "PK-KP", "snd": "PK-SD", "bal": "PK-BA"},
    "BE": {"nld": "BE-VLG", "fra": "BE-WAL"},
    "RU": {"tat": "RU-TA", "bak": "RU-BA", "che": "RU-CE"},
    "CN": {"yue": "CN-GD", "uig": "CN-XJ", "bod": "CN-XZ"},
    "GB": {"cym": "GB-WLS", "gla": "GB-SCT"},
    "IR": {"kur": "IR-12"}, "IQ": {"kur": "IQ-AR"}, "NG": {"hau": "NG-KN", "yor": "NG-LA", "ibo": "NG-EN"},
}


async def _big_json(client, url, timeout=60):
    response = await client.http.get(url, timeout=timeout)
    response.raise_for_status()
    return response.json()


def _wkt(value):
    match = re.match(r"Point\(([-\d.eE]+) ([-\d.eE]+)\)", value or "")
    return (float(match[1]), float(match[2])) if match else None


async def _place_coordinates(client, city_ids):
    """{"subdivisions": {ISO 3166-2: (lon, lat)}, "cities": {Wikidata id: (lon, lat) or None}}.

    State and province points ship with the app (from Wikidata's ISO 3166-2 items). City points are
    asked from Wikidata once and kept in .cache; if Wikidata is busy the city falls back to its state."""
    saved = {"cities": {}}
    if PLACE_CACHE.exists():
        try:
            saved = json.loads(PLACE_CACHE.read_text())
        except ValueError:
            pass
    cities = saved.setdefault("cities", {})
    missing = sorted({qid for qid in city_ids if qid and re.fullmatch(r"Q\d+", qid)} - set(cities))
    if missing and time() - saved.get("failed_at", 0) > 600:
        try:
            response = await client.http.post(WIKIDATA, data={"query": "SELECT ?item ?coord WHERE { VALUES ?item { %s } ?item wdt:P625 ?coord }"
                                              % " ".join(f"wd:{qid}" for qid in missing)}, headers=WIKIDATA_HEADERS, timeout=60)
            response.raise_for_status()
            for qid in missing:
                cities.setdefault(qid, None)
            for row in response.json()["results"]["bindings"]:
                cities[row["item"]["value"].rsplit("/", 1)[1]] = _wkt(row["coord"]["value"])
        except Exception:
            saved["failed_at"] = time()
        PLACE_CACHE.parent.mkdir(exist_ok=True)
        PLACE_CACHE.write_text(json.dumps(saved))
    return {"subdivisions": SUBDIVISION_POINTS, "cities": cities}


def _first_match(name, candidates):
    """The candidate whose name appears earliest in `name` (whole words), as (key, label)."""
    best = None
    for key, label, pattern in candidates:
        found = pattern.search(name)
        if found and (best is None or found.start() < best[0]):
            best = (found.start(), key, label)
    return best and best[1:]


async def _news_sources(client):
    async def load():
        channels, streams, feeds, subdivisions, cities = await asyncio.gather(*(_big_json(client, f"{IPTV}/{name}.json")
            for name in ("channels", "streams", "feeds", "subdivisions", "cities")))
        return channels, streams, feeds, subdivisions, cities
    return await client.cached(("iptv-news-sources",), 6 * 3600, load)


# Channel groups, one map layer each. A channel joins the first group that matches one of its
# iptv-org categories. Film, series, classic-film, cartoon and comedy channels are left out
# entirely (that is where most rights problems are), and so are channels with no category.
TV_GROUPS = [
    ("parliament", {"legislative"}, "#9ad1ff"),
    ("weather", {"weather"}, "#7fe0ff"),
    ("news", {"news"}, "#ff8a5c"),
    ("business", {"business"}, "#ffd36e"),
    ("sports", {"sports", "outdoor", "auto"}, "#6ee7a8"),
    ("music", {"music"}, "#d58cff"),
    ("kids", {"kids", "family"}, "#ffb3d9"),
    ("culture", {"culture", "documentary", "education", "science", "travel", "cooking", "lifestyle"}, "#b4f07a"),
    ("religious", {"religious"}, "#e8d6a8"),
    ("general", {"general", "public"}, "#8fb8ff"),
    ("entertainment", {"entertainment", "shop", "relax", "interactive"}, "#ffa98f"),
]
TV_EXCLUDED = {"movies", "series", "classic", "animation", "comedy", "xxx"}
TV_LABELS = {"parliament": "parliament TV", "weather": "weather TV", "news": "news TV", "business": "business TV",
             "sports": "sports TV", "music": "music TV", "kids": "kids TV", "culture": "culture and documentary TV",
             "religious": "religious TV", "general": "TV", "entertainment": "entertainment TV"}


def _tv_group(categories):
    categories = set(categories or [])
    if not categories or categories & TV_EXCLUDED:
        return None
    return next((key for key, wanted, _ in TV_GROUPS if categories & wanted), None)


TV_HEALTH = pathlib.Path(__file__).resolve().parents[3] / ".cache" / "tv-health.json"
_health_task = None


async def _check_streams(client, urls):
    """Ask every playlist for its first bytes; a stream counts as live if it answers with #EXTM3U."""
    gate = asyncio.Semaphore(32)

    async def answers(url):
        async with gate:
            try:
                async with client.http.stream("GET", url, timeout=10, headers={"Range": "bytes=0-512"}) as response:
                    if response.status_code >= 400:
                        return False
                    async for chunk in response.aiter_bytes():
                        return b"#EXTM3U" in chunk[:600]
            except Exception:
                return False
            return False

    results = await asyncio.gather(*(answers(url) for url in urls))
    TV_HEALTH.parent.mkdir(exist_ok=True)
    TV_HEALTH.write_text(json.dumps({"at": time(), "live": [url for url, ok in zip(urls, results) if ok],
                                     "checked": list(urls)}))


def _stream_health(client, urls):
    """The set of stream URLs that answered at the last check (None before the first check finishes).
    A fresh check of every stream runs in the background once a day."""
    global _health_task
    saved = None
    if TV_HEALTH.exists():
        try:
            saved = json.loads(TV_HEALTH.read_text())
        except ValueError:
            saved = None
    stale = not saved or time() - saved["at"] > 86400
    if urls and stale and (_health_task is None or _health_task.done()):
        _health_task = asyncio.create_task(_check_streams(client, sorted(urls)))
    if not saved:
        return None
    return set(saved["live"]), set(saved["checked"])


async def _tv_directory(client):
    async def load():
        channels, streams, feeds, subdivisions, cities = await _news_sources(client)
        chosen = {c["id"]: c for c in channels
                  if not c.get("is_nsfw") and not c.get("closed") and _tv_group(c.get("categories"))}
        best = {}
        for stream in streams:
            channel = stream.get("channel")
            url = stream.get("url") or ""
            # Only streams a browser can open directly: HTTPS HLS with no special headers.
            if channel not in chosen or stream.get("referrer") or stream.get("user_agent") or not url.startswith("https://") or ".m3u8" not in url:
                continue
            quality = int(re.sub(r"\D", "", stream.get("quality") or "") or 0)
            if channel not in best or quality > best[channel][0]:
                best[channel] = (quality, stream)
        return chosen, best, feeds, subdivisions, cities
    return await client.cached(("iptv-directory",), 6 * 3600, load)


async def _placed_channels(client, *, check_streams=True):
    """Return playable map features by category, shared with the channel search."""
    (chosen, best, feeds, subdivisions, cities), places = await asyncio.gather(_tv_directory(client), capitals(client))
    # A single lookup can use cached health without triggering a probe of every channel.
    health = _stream_health(client, {stream["url"] for _, stream in best.values()} if check_streams else ())

    async def load():
        available = best
        if health:
            live, checked = health
            available = {key: value for key, value in best.items() if value[1]["url"] in live or value[1]["url"] not in checked}
        placed = await _plan_channels(client, chosen, available, feeds, subdivisions, cities, places)

        groups = {key: {} for key, _, _ in TV_GROUPS}
        for channel_id, (position, country_name, scope, where, stream, feed) in placed.items():
            group = _tv_group(chosen[channel_id].get("categories"))
            groups[group].setdefault(position, []).append((channel_id, country_name, scope, where, stream, feed))
        result = {}
        for turn, (key, _, color) in enumerate(TV_GROUPS):
            features = []
            for (x, y), items in groups[key].items():
                items.sort(key=lambda item: chosen[item[0]]["name"].lower())
                for index, (channel_id, country_name, scope, where, stream, feed) in enumerate(items):
                    # Each group starts its spiral at a different angle, so groups at one place don't sit on top of each other.
                    px, py = _spread(x, y, index, len(items) + (1 if key != "news" else 0), turn * 0.9)
                    channel = chosen[channel_id]
                    features.append(point(px, py, channel["name"], f"{scope} {TV_LABELS[key]} · {country_name}",
                        url=safe_link(channel.get("website")),
                        **{"Live HLS": stream["url"], "Country": country_name, "Coverage": scope, "Placed at": where,
                           "Categories": ", ".join(channel.get("categories") or []), "Quality": stream.get("quality"),
                           "Languages": ", ".join(feed.get("languages") or []) or None,
                           "_color": color if scope == "Regional" or key != "news" else "#ff8a5c",
                           "_channel_id": channel_id, "_channel_aliases": json.dumps(channel.get("alt_names") or [], ensure_ascii=False),
                           "_country_code": ISO_FIX.get(channel.get("country", ""), channel.get("country", ""))}))
            result[key] = features
        return result
    return await client.cached(("iptv-placed",), 3600, load)


def _station_name(value):
    # Ignore spelling punctuation/accents while preserving marks in non-Latin channel names.
    parts = []
    latin = False
    for char in unicodedata.normalize("NFKD", value.casefold()):
        if unicodedata.category(char).startswith("M"):
            if not latin:
                parts.append(char)
        else:
            latin = char.isascii() and char.isalpha()
            if char.isalnum():
                parts.append(char)
    return "".join(parts)


_COUNTRY_ALIASES = {
    "uk": "GB", "greatbritain": "GB", "britain": "GB", "usa": "US", "unitedstatesofamerica": "US",
    "uae": "AE", "southkorea": "KR", "northkorea": "KP", "czechrepublic": "CZ", "turkey": "TR",
}


async def find_live_channel(client, name, country=None):
    groups = await _placed_channels(client, check_streams=False)
    places = await capitals(client)
    country_code = None
    if country:
        wanted = _station_name(country)
        country_code = _COUNTRY_ALIASES.get(wanted) or next(
            (code for code, (label, *_) in places.items() if wanted in {code.lower(), _station_name(label)}), None)
        if not country_code:
            return {"status": "unknown_country", "country": country, "matches": []}

    target = _station_name(name)
    if not target:
        return {"status": "not_found", "matches": []}
    exact, similar = [], []
    for group, features in groups.items():
        layer = "news-tv" if group == "news" else f"tv-{group}"
        for feature in features:
            p = feature.properties
            if country_code and p["_country_code"] != country_code:
                continue
            if name.casefold() == p["_channel_id"].casefold():
                return {"status": "match", "layer": layer, "feature": feature}
            names = (p["title"], *json.loads(p["_channel_aliases"]))
            keys = [_station_name(value) for value in names if isinstance(value, str)]
            if target in keys:
                exact.append((layer, feature))
            elif len(target) >= 3 and any(target in key for key in keys):
                similar.append((layer, feature))

    if len(exact) == 1:
        layer, feature = exact[0]
        return {"status": "match", "layer": layer, "feature": feature}

    def summary(feature):
        p = feature.properties
        return {"name": p["title"], "id": p["_channel_id"], "country": p["Country"], "region": p.get("Placed at")}

    candidates = sorted(exact or similar, key=lambda item: (item[1].properties["title"].casefold(), item[1].properties["_channel_id"]))
    return {"status": "ambiguous" if exact else "not_found", "country": places.get(country_code, (country,))[0],
            "matches": [summary(feature) for _, feature in candidates[:6]]}


async def _plan_channels(client, chosen, best, feeds, subdivisions, cities, places):
    """{channel id: ((lon, lat), country name, "National"/"Regional", why, stream, feed)}."""
    feed_by = {(f["channel"], f["id"]): f for f in feeds if f.get("channel") in best}
    main_feed = {f["channel"]: f for f in feeds if f.get("channel") in best and f.get("is_main")}
    sub_names = {s["code"]: s["name"] for s in subdivisions}
    city_by_code = {c["code"]: c for c in cities}
    city_state = {c["wikidata_id"]: c.get("subdivision") for c in cities if c.get("wikidata_id")}
    countries = {ISO_FIX.get(chosen[c].get("country", ""), chosen[c].get("country", "")) for c in best}
    sub_patterns, city_patterns = {}, {}
    for s in subdivisions:
        if s["country"] in countries and len(s["name"]) >= 4 and s["name"].lower() not in NOT_PLACES:
            sub_patterns.setdefault(s["country"], []).append((s["code"], s["name"], re.compile(rf"\b{re.escape(s['name'])}\b", re.I)))
    for c in cities:
        if c["country"] in countries and len(c["name"]) >= 5 and c.get("wikidata_id") and c["name"].lower() not in NOT_PLACES:
            city_patterns.setdefault(c["country"], []).append((c["wikidata_id"], c["name"], re.compile(rf"\b{re.escape(c['name'])}\b", re.I)))

    # Decide each channel's anchor before looking up coordinates, so Wikidata is asked only for cities in use.
    plans = {}
    for channel_id, (_, stream) in best.items():
        channel = chosen[channel_id]
        country = ISO_FIX.get(channel.get("country", ""), channel.get("country", ""))
        feed = feed_by.get((channel_id, stream.get("feed"))) or main_feed.get(channel_id) or {}
        areas = feed.get("broadcast_area") or []
        name = channel.get("name") or ""
        city_areas = [city_by_code.get(a[3:]) for a in areas if a.startswith("ct/")]
        state_areas = [a[2:] for a in areas if a.startswith("s/")]
        plan = None
        if city_areas and city_areas[0] and city_areas[0].get("wikidata_id"):
            plan = ("city", city_areas[0]["wikidata_id"], city_areas[0]["name"], "the city it broadcasts to", city_areas[0].get("subdivision"))
        elif len(state_areas) == 1:
            plan = ("state", state_areas[0], sub_names.get(state_areas[0], state_areas[0]), "the region it broadcasts to")
        if not plan:
            for pattern, code in NAME_ALIASES.get(country, []):
                if re.search(pattern, name, re.I):
                    plan = ("state", code, sub_names.get(code, code), "its name")
                    break
        if not plan:
            found = _first_match(name, sub_patterns.get(country, []))
            if found:
                plan = ("state", found[0], found[1], "its name")
        if not plan:
            found = _first_match(name, city_patterns.get(country, []))
            if found:
                plan = ("city", found[0], found[1], "its name", city_state.get(found[0]))
        if not plan and name in KNOWN_REGIONAL:
            code = KNOWN_REGIONAL[name]
            plan = ("state", code, sub_names.get(code, code), "where it is based")
        if not plan:
            for language in feed.get("languages") or []:
                code = REGIONAL_LANGUAGES.get(country, {}).get(language)
                if code:
                    plan = ("state", code, sub_names.get(code, code), "its language")
                    break
        plans[channel_id] = (country, plan, stream, feed)

    coords = await _place_coordinates(client, [plan[1] for _, plan, _, _ in plans.values() if plan and plan[0] == "city"])
    placed = {}
    for channel_id, (country, plan, stream, feed) in plans.items():
        if country not in places:
            continue
        country_name, capital, lon, lat = places[country]
        position = None
        if plan and plan[0] == "state":
            position = coords["subdivisions"].get(plan[1]) or coords["subdivisions"].get(CODE_ALIASES.get(plan[1], ""))
        elif plan and plan[0] == "city":
            position = coords["cities"].get(plan[1])
            if not position and plan[4]:  # Wikidata busy: use the city's state for now
                position = coords["subdivisions"].get(plan[4]) or coords["subdivisions"].get(CODE_ALIASES.get(plan[4], ""))
        if position:
            scope, where = "Regional", f"{plan[2]} (from {plan[3]})"
        else:
            position, scope, where = (lon, lat), "National", f"{capital} (country capital)"
        placed[channel_id] = ((round(position[0], 3), round(position[1], 3)), country_name, scope, where, stream, feed)
    return placed


TV_NOTE = ("Public TV streams listed by the iptv-org project. Regional channels sit in their state or city (from their "
           "broadcast area, name or language); national ones sit at the capital. Film and series channels are left out, "
           "and so are streams that did not answer at the last daily check. Streams belong to their broadcasters.")


def live_tv(group):
    async def loader(client, *_):
        return collect((await _placed_channels(client))[group]), TV_NOTE
    loader.__name__ = f"live_tv_{group}"
    return loader


news_tv = live_tv("news")


# --- Live radio (Radio Browser) -----------------------------------------------------------------
RADIO_SERVERS = ("de2", "de1", "fi1", "nl1", "at1")
RADIO_CODECS = {"MP3", "AAC", "AAC+", "OGG", "UNKNOWN"}
RADIO_MIN_STATIONS = 1000  # the geolocated https directory has about 20,000


RADIO_CACHE = pathlib.Path(__file__).resolve().parents[3] / ".cache" / "radio-stations.json"
RADIO_FIELDS = ("name", "url_resolved", "homepage", "favicon", "tags", "country", "state", "language", "codec",
                "bitrate", "hls", "lastcheckok", "votes", "geo_lat", "geo_long")


async def live_radio(client, *_):
    async def load():
        # The community mirrors are often briefly down, so the last good list is kept on disk and used
        # when it is under 12 hours old or when no mirror answers.
        saved = None
        if RADIO_CACHE.exists():
            try:
                saved = json.loads(RADIO_CACHE.read_text())
            except ValueError:
                saved = None
        # A saved list is only good if it is a real directory: an empty one came from a broken mirror.
        if saved and len(saved.get("stations") or []) < RADIO_MIN_STATIONS:
            saved = None
        if saved and time() - saved["at"] < 12 * 3600:
            return saved["stations"]
        for server in RADIO_SERVERS:
            try:
                response = await client.http.get(f"https://{server}.api.radio-browser.info/json/stations/search",
                    params={"hidebroken": "true", "has_geo_info": "true", "is_https": "true", "limit": 100000},
                    headers={"User-Agent": "Panopta/1.0"}, timeout=120)
                response.raise_for_status()
                stations = [{key: row.get(key) for key in RADIO_FIELDS} for row in response.json()]
                # Some mirrors answer 200 with an empty or truncated list (fi1 does); try the next one.
                if len(stations) < RADIO_MIN_STATIONS:
                    continue
                RADIO_CACHE.parent.mkdir(exist_ok=True)
                RADIO_CACHE.write_text(json.dumps({"at": time(), "stations": stations}))
                return stations
            except Exception:  # try the next mirror
                continue
        if saved:
            return saved["stations"]
        raise FeedError("No Radio Browser server answered.")
    stations = await client.cached(("radio-browser",), 12 * 3600, load)

    spots = {}
    for station in stations:
        url = station.get("url_resolved") or ""
        lon, lat = finite(station.get("geo_long")), finite(station.get("geo_lat"))
        if not url.startswith("https://") or station.get("lastcheckok") != 1 or lon is None or lat is None:
            continue
        if (station.get("codec") or "UNKNOWN") not in RADIO_CODECS and not station.get("hls"):
            continue
        spots.setdefault((round(lon, 3), round(lat, 3)), []).append(station)
    features = []
    for (x, y), items in spots.items():
        items.sort(key=lambda s: -(s.get("votes") or 0))
        for index, station in enumerate(items):
            px, py = _spread(x, y, index, len(items), 0, step=0.03)
            tags = [t.strip() for t in (station.get("tags") or "").split(",") if t.strip()][:4]
            bitrate = station.get("bitrate")
            favicon = station.get("favicon") or ""
            features.append(point(px, py, (station.get("name") or "Radio").strip(), f"Live radio · {station.get('country') or ''}",
                url=safe_link(station.get("homepage")), photo=favicon if favicon.startswith("https://") else None,
                **{"Live audio": url, "Genre": ", ".join(tags) or None, "Language": station.get("language") or None,
                   "Region": station.get("state") or None,
                   "Format": " · ".join(x for x in (station.get("codec"), f"{bitrate} kbps" if bitrate else None) if x) or None,
                   "Votes": station.get("votes") or None}))
    return collect(features), ("About 20,000 internet radio stations with a known location and a secure stream, from the "
        "community Radio Browser directory. Click one to listen. Streams belong to their stations.")


# --- YouTube live streams near the map center (free key) ---------------------------------------
async def youtube_live(client, lat, lon):
    found = await json_data(client, "https://www.googleapis.com/youtube/v3/search", {
        "part": "snippet", "type": "video", "eventType": "live", "location": f"{lat:.3f},{lon:.3f}",
        "locationRadius": "100km", "maxResults": 50, "key": YOUTUBE_KEY})
    ids = [item["id"]["videoId"] for item in found.get("items", []) if item.get("id", {}).get("videoId")]
    if not ids:
        return [], "No geotagged live streams within 100 km of the map center."
    details = await json_data(client, "https://www.googleapis.com/youtube/v3/videos", {
        "part": "snippet,recordingDetails", "id": ",".join(ids), "key": YOUTUBE_KEY})
    features = []
    for index, item in enumerate(details.get("items", [])):
        place = (item.get("recordingDetails") or {}).get("location") or {}
        x, y = finite(place.get("longitude")), finite(place.get("latitude"))
        exact = x is not None and y is not None
        if not exact:
            x, y = _spread(lon, lat, index, 50)
        snippet = item.get("snippet") or {}
        features.append(point(x, y, snippet.get("title"), f"YouTube live · {snippet.get('channelTitle', '')}",
            url=f"https://www.youtube.com/watch?v={item['id']}", photo=((snippet.get("thumbnails") or {}).get("medium") or {}).get("url"),
            **{"YouTube": item["id"], "Channel": snippet.get("channelTitle"),
               "Position": "Tagged by the streamer" if exact else "Not tagged; shown near the search center"}))
    return collect(features), "Live YouTube streams the API finds within 100 km of the map center (each search uses 100 of 10,000 daily quota units)."


# --- Wildfire cameras (ALERTCalifornia) --------------------------------------------------------
async def alertcalifornia(client, *_):
    data = await json_data(client, "https://cameras.alertcalifornia.org/public-camera-data/all_cameras-v3.json")
    cutoff = time() - 6 * 3600
    features = []
    for row in data.get("features", []):
        p = row.get("properties") or {}
        coords = (row.get("geometry") or {}).get("coordinates") or []
        ident = str(p.get("id") or "")
        if len(coords) < 2 or not re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", ident) or (p.get("last_frame_ts") or 0) < cutoff:
            continue
        heading = finite(p.get("az_current"))
        features.append(point(coords[0], coords[1], p.get("name") or ident, f"Wildfire camera · {p.get('county', '').title()}, {p.get('state', '')}",
            url="https://ops.alertcalifornia.org/", photo=f"https://cameras.alertcalifornia.org/public-camera-data/{ident}/latest-frame.jpg",
            **{"Heading (°)": heading, "Field of view (°)": finite(p.get("fov")), "Sponsor": p.get("sponsor")}))
    return collect(features), "ALERTCalifornia wildfire cameras that sent a frame in the last 6 hours (UC San Diego)."


# --- Volcano cameras (USGS ash cams) -----------------------------------------------------------
async def volcano_cameras(client, *_):
    data = json.loads(await client.read("https://volcview.wr.usgs.gov/ashcam-api/webcamApi/webcams"))
    cutoff = time() - 2 * 86400
    features = []
    for cam in data.get("webcams", []):
        if (cam.get("lastImageTimestamp") or 0) < cutoff:
            continue
        features.append(point(cam.get("longitude"), cam.get("latitude"), cam.get("webcamName"), f"Volcano camera · {cam.get('vName') or ''}",
            url=safe_link(cam.get("externalUrl")) or "https://avo.alaska.edu/webcam", photo=safe_link(cam.get("currentMediumImageUrl")),
            **{"Volcano": cam.get("vName"), "Heading (°)": finite(cam.get("bearingDeg")), "Last image (UTC)": cam.get("lastImageDate")}))
    return collect(features), "USGS and FAA volcano cameras with an image from the last 2 days."


# --- National park webcams (free key) ----------------------------------------------------------
async def nps_webcams(client, *_):
    data = await json_data(client, "https://developer.nps.gov/api/v1/webcams", {"limit": 500, "api_key": NPS_KEY})
    features = []
    for cam in data.get("data", []):
        if str(cam.get("status", "Active")).lower() != "active":
            continue
        image = next((safe_link(i.get("url")) for i in cam.get("images") or [] if i.get("url")), None)
        parks = ", ".join(p.get("fullName", "") for p in cam.get("relatedParks") or []) or None
        features.append(point(cam.get("longitude"), cam.get("latitude"), cam.get("title"),
            f"National Park webcam{' · streaming' if cam.get('isStreaming') else ''}", url=safe_link(cam.get("url")), photo=image,
            **{"Park": parks, "Streaming": bool(cam.get("isStreaming")), "About": (cam.get("description") or "")[:300] or None}))
    return collect(features), "US National Park Service webcams. Streaming cameras play on the park's page."


# --- Windy webcams near the map center (free key) ----------------------------------------------
async def windy_webcams(client, lat, lon):
    data = json.loads(await client.read("https://api.windy.com/webcams/api/v3/webcams",
        {"nearby": f"{lat:.3f},{lon:.3f},100", "limit": 50, "include": "images,location,player,urls"},
        headers={"x-windy-api-key": WINDY_KEY}))
    features = []
    for cam in data.get("webcams", []):
        place = cam.get("location") or {}
        images = (cam.get("images") or {}).get("current") or {}
        player = cam.get("player") or {}
        features.append(point(place.get("longitude"), place.get("latitude"), cam.get("title"),
            f"Windy webcam · {place.get('city') or ''}", url=safe_link(((cam.get("urls") or {}).get("detail"))) or "https://www.windy.com/webcams",
            photo=safe_link(images.get("preview")),
            **{"Live embed": safe_link(player.get("live")), "Timelapse embed": safe_link(player.get("day")),
               "Country": place.get("country"), "Status": cam.get("status")}))
    return collect(features), "Windy webcams within 100 km of the map center. Free-tier images expire after 10 minutes; reopen the card to refresh."
