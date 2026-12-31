"""Builders for the place lists: airports, cities, named landmarks and the designed-landmark catalog.

Cities are read through QLever rather than the Wikidata Query Service: it has no 60-second limit, so the whole population range is one query instead of
dozens of bands. Named landmarks are merged: a refresh asks only for the places edited since the last one.
"""

import csv
import gzip
import io
import json
import math
import re
import unicodedata
from bisect import bisect_left
from datetime import UTC, datetime, timedelta

from app.services import datastore, geography
from app.services.places import country_code
from app.services.refresh import RefreshError, dataset

WIKIDATA = "https://qlever.dev/api/wikidata"


def _json_bytes(payload):
    return (json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n").encode()


def _qid(uri):
    return uri.rsplit("/", 1)[-1]


def _shrinks(name, new_count, floor=0.85):
    """Whether a new list is far smaller than the one in use: a source that dropped rows, not a real change."""
    try:
        current = datastore.read_json(name)
    except (OSError, ValueError):
        return False
    rows = current.get("rows") if isinstance(current, dict) else current
    old = len(rows) if isinstance(rows, (list, dict)) else 0
    return old > 0 and new_count < old * floor


def _keep_built(name, payload):
    """Keep the earlier build time when the rows are the same, so an unchanged source writes an unchanged file."""
    try:
        current = datastore.read_json(name)
    except (OSError, ValueError):
        return payload
    if isinstance(current, dict) and current.get("rows") == payload["rows"]:
        payload["meta"]["built"] = current.get("meta", {}).get("built", payload["meta"]["built"])
    return payload


# Designed landmarks ----------------------------------------------------------------------------------------------

LANDMARKS_ORIGIN = "https://landmarks.barrelman.dev"
# The public release carries OSM IDs but does not bundle the generated replacement polygons.
FOOTPRINT_REVISION = "2f75356bf8737e323c072df567627d20ab4530ca"
FOOTPRINT_URL = (f"https://raw.githubusercontent.com/alexwohlbruck/landmarks/{FOOTPRINT_REVISION}"
                 "/web/replacement-footprints.json")
MODEL_PATH = re.compile(r"/models/[a-z0-9-]+/[a-f0-9]{64}/(?:low|detail)\.glb")


def landmark_models(assets, masks):
    """The catalog rows the map reads, from a release's assets and the replacement footprints."""
    models = []
    for row in assets:
        key = row["id"]
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", key):
            raise RefreshError(f"Unexpected landmark id: {key}")
        if row.get("artisticLicense") != "CC0-1.0" or row.get("axes") != "X east / Y up / Z south":
            raise RefreshError(f"{key} needs a license or placement review before it can be used.")
        lods = {}
        for tier, lod in row["lods"].items():
            digest, path = lod["sha256"], lod["url"]
            if not MODEL_PATH.fullmatch(path) or path.split("/")[-2:] != [digest, f"{tier}.glb"]:
                raise RefreshError(f"Unexpected model path: {path}")
            lods[tier] = {"path": path, "sha256": digest, "bytes": lod["bytes"], "triangles": lod["triangles"]}
        ids = [f"{ref['type']}/{ref['id']}" for ref in [row.get("osm"), *row.get("additionalOsm", [])] if ref]
        model = {"id": key, "name": row["name"], "anchor": row["anchor"], "bounds": row["bounds"],
                 "height": row["height"], "elevation": row.get("elevation", 0), "type": row["type"],
                 "place": row["place"]["name"], "authors": row["authors"], "osm": ids, "lods": lods}
        geometry = row.get("replacementFootprint")
        if geometry:
            polygons = geometry["coordinates"]
            if geometry["type"] == "Polygon":
                polygons = [polygons]
        else:
            polygons = masks.get(key)
        if polygons:
            model["footprint"] = [[[[round(lon, 7), round(lat, 7)] for lon, lat in ring] for ring in polygon]
                                  for polygon in polygons]
            west, south, east, north = model["bounds"]
            points = [point for polygon in model["footprint"] for ring in polygon for point in ring]
            model["bounds"] = [min(west, min(p[0] for p in points)), min(south, min(p[1] for p in points)),
                               max(east, max(p[0] for p in points)), max(north, max(p[1] for p in points))]
        models.append(model)
    return models


def _landmarks_path(path):
    if not isinstance(path, str) or not path.startswith("/") or path.startswith("//"):
        raise RefreshError(f"Unexpected catalog path: {path}")
    return LANDMARKS_ORIGIN + path


@dataset("designed-landmarks", "Designed landmark models (catalog)", ["designed-landmarks.json.gz"], 1,
         "Landmarks release feed (landmarks.barrelman.dev)")
def designed_landmarks(fetch, log):
    release = fetch.json(_landmarks_path("/api/v1/latest.json"))
    try:
        current = datastore.read_json("designed-landmarks.json.gz").get("release")
    except (OSError, ValueError):
        current = None
    if release.get("release") == current:
        log(f"release {current} is still the latest")
        return {}
    catalog = fetch.json(_landmarks_path(release["catalogue"]))
    assets = fetch.json(_landmarks_path(catalog["assets"]))["assets"]
    if len(assets) != release.get("count"):
        raise RefreshError("The release pointer and its catalog list different numbers of models.")
    masks = fetch.json(FOOTPRINT_URL)["assets"]
    models = landmark_models(assets, masks)
    if _shrinks_models(len(models)):
        raise RefreshError(f"The new release has only {len(models)} models; keeping the current catalog.")
    data = json.dumps({"release": release["release"], "models": models}, ensure_ascii=False, separators=(",", ":"))
    log(f"{len(models):,} models in {release['release']} (was {current})")
    return {"designed-landmarks.json.gz": gzip.compress(data.encode(), mtime=0)}


def _shrinks_models(count):
    try:
        return count < 0.85 * len(datastore.read_json("designed-landmarks.json.gz")["models"])
    except (OSError, ValueError, KeyError):
        return False


# Airports ---------------------------------------------------------------------------------------------------------

OURAIRPORTS = "https://davidmegginson.github.io/ourairports-data/"
AIRPORTS_FILE = "places/airports.json"
AIRPORT_SIZES = {"large_airport": "large", "medium_airport": "medium", "small_airport": "small"}
# The source keeps a mistaken or finished entry and says so in its name, and has no field for "not open yet".
MISTAKEN_AIRPORT = re.compile(r"duplicate|misplaced|\bclosed\b", re.I)
UNFINISHED_AIRPORT = re.compile(r"under construction", re.I)
AIRPORT_REMARK = re.compile(r"\(\*\)|[\[(]in-?active[\])]", re.I)
# Some on every continent, by IATA code (the South Pole's has only an ident). Without them the answer was cut short or its columns moved.
MUST_HAVE_AIRPORTS = ("ATL", "JFK", "LAX", "YYZ", "MEX", "LHR", "CDG", "FRA", "IST", "DXB", "DEL", "SIN", "HND", "PEK", "JNB",
                      "CAI", "LOS", "GRU", "EZE", "BOG", "SYD", "AKL", "NZSP")


def read_csv(text):
    """The rows of a CSV file as dicts, in a list: some are gone through twice."""
    return list(csv.DictReader(io.StringIO(text, newline="")))


def _runway_ends(runway):
    """What a runway is called, written one way ("9/27" and "27/09" are one strip); None for a helipad."""
    ends = [(runway.get(end) or "").strip().upper() for end in ("le_ident", "he_ident")]
    if ends[0].startswith("H") and not ends[1]:
        return None
    return tuple(sorted(end.lstrip("0") for end in ends))


def _runways_by_airport(runways):
    """Every airport's number of open runways. One whose runways are all closed has 0; one with none listed is absent."""
    named, unnamed = {}, {}
    for runway in runways:
        airport, ends = runway.get("airport_ident"), _runway_ends(runway)
        if ends is None:
            continue
        strips = named.setdefault(airport, set())
        if runway.get("closed") == "1":
            continue
        if any(ends):
            strips.add(ends)
        else:  # nothing tells two nameless strips apart from one listed twice, and two is the likelier
            unnamed[airport] = unnamed.get(airport, 0) + 1
    return {airport: len(strips) + unnamed.get(airport, 0) for airport, strips in named.items()}


def airport_rows(airports, runways):
    """The airports a person would name: large and medium ones, and small ones an airline flies to."""
    open_runways = _runways_by_airport(runways)
    found = []
    for airport in airports:
        ident, size = airport.get("ident"), AIRPORT_SIZES.get(airport.get("type"))
        name = " ".join(AIRPORT_REMARK.sub(" ", airport.get("name") or "").split())
        iata, icao = ((airport.get(key) or "").strip().upper() for key in ("iata_code", "icao_code"))
        flown = airport.get("scheduled_service") == "yes"
        if not ident or not size or not name or size == "small" and not (flown and iata):
            continue
        if MISTAKEN_AIRPORT.search(name) or UNFINISHED_AIRPORT.search(name) and not flown:
            continue
        # A large airport without any code is one somebody drew by mistake: every real one has at least one.
        if size == "large" and not (iata or icao or (airport.get("gps_code") or "").strip()):
            continue
        # All its runways closed: the airport is, too, whatever its type still says.
        if open_runways.get(ident) == 0:
            continue
        lat, lon = _num(airport.get("latitude_deg"), 4), _num(airport.get("longitude_deg"), 4)
        # No land lies at the North Pole: what the source has there is Santa's.
        if lat is None or lon is None or not (-90 <= lat < 89 and -180 <= lon <= 180):
            continue
        row = [ident, iata, name, lat, lon, size, (airport.get("municipality") or "").strip(), airport.get("iso_country") or "",
               _num(airport.get("elevation_ft")), open_runways.get(ident, 0)]
        found.append(row + [icao] if icao and icao != ident else row)
    order = list(AIRPORT_SIZES.values())
    return sorted(found, key=lambda row: (order.index(row[5]), row[0]))


@dataset("airports", "Airports", [AIRPORTS_FILE], 14, "OurAirports (public domain)")
def airports(fetch, log):
    rows = airport_rows(read_csv(fetch.text(OURAIRPORTS + "airports.csv", timeout=120)),
                        read_csv(fetch.text(OURAIRPORTS + "runways.csv", timeout=120)))
    codes = {code for row in rows for code in row[:2]}
    missing = [code for code in MUST_HAVE_AIRPORTS if code not in codes]
    if missing:
        raise RefreshError("Well-known airports are missing: " + ", ".join(missing))
    if not any(row[9] for row in rows):
        raise RefreshError("No airport has a runway: the runway list did not arrive whole.")
    if _shrinks(AIRPORTS_FILE, len(rows)):
        raise RefreshError(f"Only {len(rows):,} airports came back; keeping the current list.")
    payload = {"meta": {"source": "OurAirports (https://ourairports.com/data/)", "license": "Public domain",
                        "built": datetime.now(UTC).isoformat(timespec="seconds"), "count": len(rows),
                        "columns": ["ident", "iata", "name", "lat", "lon", "size", "city", "country", "elevationFt", "runways",
                                    "icao"]},
               "rows": rows}
    log(f"{len(rows):,} airports")
    return {AIRPORTS_FILE: _json_bytes(_keep_built(AIRPORTS_FILE, payload))}


# Airfields of every size, for drawing their strips ------------------------------------------------------------------

AIRFIELD_TYPES = ("large_airport", "medium_airport", "small_airport", "heliport", "seaplane_base", "balloonport")
AIRFIELD_COLUMNS = ["ident", "type", "name", "lat", "lon", "elevation", "city", "country", "runways"]
RUNWAY_COLUMNS = ["airport", "length_ft", "width_ft", "surface", "lighted", "le_ident", "le_lat", "le_lon", "le_heading",
                  "he_ident", "he_lat", "he_lon"]


def _num(value, digits=None):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return round(number, digits) if digits is not None else int(number) if number == int(number) else number


def airfield_rows(airports, runways):
    """(airfields, runways) for every open airfield of any size and every open runway, for drawing strips."""
    fields, known = [], set()
    counts = {}
    for runway in runways:
        if runway.get("closed") != "1":
            counts[runway.get("airport_ident")] = counts.get(runway.get("airport_ident"), 0) + 1
    for airport in airports:
        kind = airport.get("type")
        name = airport.get("name") or ""
        if kind not in AIRFIELD_TYPES or not airport.get("ident") or re.search(r"duplicate|\[closed\]|\(closed\)", name, re.I):
            continue
        lat, lon = _num(airport.get("latitude_deg"), 5), _num(airport.get("longitude_deg"), 5)
        if lat is None or lon is None or not (-90 <= lat <= 90 and -180 <= lon <= 180):
            continue
        known.add(airport["ident"])
        fields.append([airport["ident"], kind, name, lat, lon, _num(airport.get("elevation_ft")),
                       airport.get("municipality") or "", airport.get("iso_country") or "", counts.get(airport["ident"], 0)])
    strips = []
    for runway in runways:
        if runway.get("closed") == "1" or runway.get("airport_ident") not in known:
            continue
        le, he = (runway.get("le_ident") or "").strip(), (runway.get("he_ident") or "").strip()
        if le.upper().startswith("H") and not he:
            continue  # a helipad, not a strip
        strips.append([runway["airport_ident"], _num(runway.get("length_ft")), _num(runway.get("width_ft")),
                       (runway.get("surface") or "").strip()[:24], 1 if runway.get("lighted") == "1" else 0,
                       le, _num(runway.get("le_latitude_deg"), 6), _num(runway.get("le_longitude_deg"), 6),
                       _num(runway.get("le_heading_degT"), 1), he, _num(runway.get("he_latitude_deg"), 6),
                       _num(runway.get("he_longitude_deg"), 6)])
    return fields, strips


@dataset("airfields", "Airfields and runways", ["places/airfields.json.gz"], 30, "OurAirports (public domain)",
         layers=["airfields", "runways"])
def airfields(fetch, log):
    fields, strips = airfield_rows(read_csv(fetch.text(OURAIRPORTS + "airports.csv", timeout=120)),
                                   read_csv(fetch.text(OURAIRPORTS + "runways.csv", timeout=120)))
    if len(fields) < 30000 or len(strips) < 20000:
        raise RefreshError(f"Only {len(fields):,} airfields and {len(strips):,} runways came back; keeping the current list.")
    try:
        current = datastore.read_json("places/airfields.json.gz")
        if len(fields) < 0.85 * len(current["airports"]):
            raise RefreshError(f"Only {len(fields):,} airfields came back; keeping the current list.")
    except (OSError, ValueError, KeyError):
        pass  # no readable current list to compare with
    payload = {"meta": {"source": "OurAirports (https://ourairports.com/data/)", "license": "Public domain",
                        "built": datetime.now(UTC).isoformat(timespec="seconds"),
                        "airport_columns": AIRFIELD_COLUMNS, "runway_columns": RUNWAY_COLUMNS},
               "airports": fields, "runways": strips}
    log(f"{len(fields):,} airfields, {len(strips):,} runways")
    data = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    return {"places/airfields.json.gz": gzip.compress(data.encode(), mtime=0)}


# Cities -----------------------------------------------------------------------------------------------------------

CITIES_FILE = "places/cities.json"
MIN_PEOPLE = 15000
# What a class of Wikidata says about a thing is in its place in the class tree: each root stands for all below it.
# The first two hold nearly all. The others are towns and communes that the tree files under administrative areas only.
PLACES = """
    Q486972 human settlement | Q15284 municipality
    Q1070990 county-level city of China | Q1044880 subprefecture-level city | Q783930 city or municipality of Serbia
    Q3685430 municipality of Armenia | Q646793 of North Macedonia | Q917092 of Paraguay | Q3345345 of Latvia
    Q2989649 commune of Senegal | Q3327862 urban commune of Morocco | Q27587207 city municipality
    Q102104752 city of Bosnia and Herzegovina | Q70208 municipality of Switzerland | Q1147395 district of Turkey
    Q2225003 special municipality of Taiwan | Q6754979 special-level city in North Korea
    Q105074756 municipal corporation of West Bengal"""
TOWNS = "Q515 city | Q3957 town | Q498162 census-designated place"
# Several settlements taken together, so a spot would be named after the area around the city and not after the city.
GROUPINGS = """
    Q1907114 metropolitan area | Q159313 urban agglomeration | Q245260 conurbation | Q3175539 functional urban area
    Q5951278 urban area of the United States | Q104774075 urbanized area | Q104774089 urban cluster"""
# Parts of a city: the tree files them under settlements, but nobody asks how far it is to a ward.
PARTS = """
    Q123705 neighbourhood | Q4286337 city district | Q2983893 quarter | Q253019 Ortsteil | Q965568 kelurahan
    Q7930614 village (city ward) of Taiwan | Q42619282 municipal okrug of Saint Petersburg | Q15634531 district of Bangkok
    Q2755753 area of London | Q5327369 chōchō of Japan
    Q52154375 district of Los Angeles | Q61492541 urban area in Finland, whose municipality has the row"""
# Reached through "neighbourhood", but towns of their own (and New York's boroughs, each a city of millions).
NOT_PARTS = "Q582706 Israeli settlement | Q10270157 Q65241205 new town | Q519630 township | Q408804 borough of New York City"
# Countryside with its villages, or a county under another name. The tree reaches these through "municipality" or through
# "human settlement"; their people live in the places inside them, which have rows of their own.
AREAS = """
    Q47168 county of the United States | Q1188782 county-equivalent | Q117286571 planning region of Connecticut
    Q17198545 township of Illinois | Q17201685 of Indiana | Q17205621 of Iowa | Q17205735 of Kansas | Q6270791 of Missouri
    Q7132722 paper township | Q14762890 regional municipality of Ontario | Q16295254 upper-tier municipality
    Q85796467 regional district of British Columbia | Q14762205 municipal district of Alberta | Q1815926 rural municipality
    Q13997861 partido of Buenos Aires Province | Q1500352 local municipality of South Africa | Q1589568 district municipality
    Q1530824 metropolitan municipality in South Africa | Q2716259 metropolitan municipality in Turkey
    Q1577513 commune of Burundi | Q17318027 rural commune of Morocco | Q12225020 uzlah of Yemen
    Q13626398 urban okrug in Russia | Q3350075 municipal okrug | Q60849925 municipal district in Russia
    Q634099 rural settlement in Russia | Q104841013 hromada | Q33101426 urban council in Ukraine | Q6148126 jamoat
    Q3491915 urban-rural gmina of Poland | Q3504085 rural gmina of Poland | Q17301072 district municipality of Lithuania
    Q1022469 regional council of Israel | Q16423979 municipality of Greenland
    Q15911903 new area of China | Q106342591 state-level new area of China | Q3191695 regency of Indonesia
    Q60047 mukim of Brunei | Q67925073 mukim of Malaysia | Q620471 upazila | Q19832617 thana of Bangladesh
    Q29467088 rural municipality of Nepal | Q3055118 single entity of population (Spain) | Q11939023 nucleus of population"""
# Filed under counties, but one with its town: Ponce, Augusta.
NOT_AREAS = "Q263639 municipality of Puerto Rico | Q3301053 consolidated city-county"
# A province that somebody also marked as a plain "human settlement", which adds nothing about it.
REGIONS = "Q180673 ceremonial county of England | Q2824648 province of Vietnam | Q215655 department of Colombia"
FORMER = """
    Q22674925 former settlement | Q19953632 former administrative entity | Q19730508 former municipality
    Q152081 concentration camp"""
# The tree files these under "former", but places full of people carry them: a former capital is still a city.
STILL_THERE = """
    Q27554677 former capital | Q129268952 former national capital | Q1025961 capital of Japan | Q148837 polis
    Q2202509 Roman city | Q655593 emporium | Q677678 fortified town | Q57318 free imperial city
    Q3920245 historical city of Russia | Q21869758 delegated commune | Q1530705 ward of Nepal
    Q12015578 urban municipality in Sweden"""
SETTLEMENT = "Q486972"
WELL_KNOWN_PART = 60  # in this many languages, a part of a city is asked for by its own name: Hollywood, Harlem

WIKIDATA_PREFIXES = """
PREFIX wd: <http://www.wikidata.org/entity/>
PREFIX wdt: <http://www.wikidata.org/prop/direct/>
PREFIX p: <http://www.wikidata.org/prop/>
PREFIX ps: <http://www.wikidata.org/prop/statement/>
PREFIX pq: <http://www.wikidata.org/prop/qualifier/>
PREFIX wikibase: <http://wikiba.se/ontology#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
"""
CLASS_QUERY = WIKIDATA_PREFIXES + """
SELECT ?root ?class WHERE { VALUES ?root { %(roots)s } ?class wdt:P279* ?root }
"""
CLASS_COLUMNS = ("root", "class")
# Both ask about everything that ever had that many people, one row each: a tenth of what one row per statement takes.
COUNTED = "{ SELECT DISTINCT ?item WHERE { ?item p:P1082/ps:P1082 ?any . FILTER(?any >= %(people)d) } }"
# Every stated population as "people|when|preferred|of the whole place". Withdrawn ones and "unknown" are left out.
FIGURE_QUERY = WIKIDATA_PREFIXES + """
SELECT ?item (GROUP_CONCAT(?figure; separator=" ") AS ?figures) WHERE {
  """ + COUNTED + """
  ?item p:P1082 ?statement . ?statement ps:P1082 ?people ; wikibase:rank ?rank .
  FILTER(?people > 0) FILTER(?rank != wikibase:DeprecatedRank)
  OPTIONAL { ?statement pq:P585 ?when }
  OPTIONAL { ?statement pq:P518 ?part }
  BIND(CONCAT(STR(?people), "|", COALESCE(STR(?when), ""), "|", IF(?rank = wikibase:PreferredRank, "1", "0"), "|",
              IF(BOUND(?part), "0", "1")) AS ?figure)
} GROUP BY ?item
"""
FIGURE_COLUMNS = ("item", "figures")
# A seat ends in "-" when it is itself counted below the cut. A country's code is read whatever its rank: the Netherlands' is
# marked as withdrawn, since the kingdom has it too. Countries that ended (the Soviet Union) do not count. A point marked as
# withdrawn serves only where there is no other: Huai'an, a city of millions, has just that one.
PLACE_QUERY = WIKIDATA_PREFIXES + """
SELECT ?item (GROUP_CONCAT(DISTINCT ?kind; separator=" ") AS ?kinds) (COALESCE(MIN(?coord), MIN(?withdrawn)) AS ?point)
       (MIN(?label) AS ?english) (MIN(?anywhere) AS ?general) (GROUP_CONCAT(DISTINCT ?iso; separator=" ") AS ?codes) (MAX(?over) AS ?ended)
       (GROUP_CONCAT(DISTINCT ?capital; separator=" ") AS ?seats) (MAX(?links) AS ?known) WHERE {
  """ + COUNTED + """
  ?item wdt:P31 ?type . BIND(STRAFTER(STR(?type), "entity/") AS ?kind)
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item p:P625/ps:P625 ?withdrawn }
  OPTIONAL { ?item rdfs:label ?label . FILTER(LANG(?label) = "en") }
  OPTIONAL { ?item rdfs:label ?anywhere . FILTER(LANG(?anywhere) = "mul") }
  OPTIONAL { ?item wdt:P17 ?land . ?land p:P297/ps:P297 ?iso . FILTER NOT EXISTS { ?land wdt:P576 ?gone } }
  OPTIONAL { ?item wdt:P576 ?over }
  OPTIONAL { ?item wdt:P36 ?seat . OPTIONAL { ?seat wdt:P1082 ?count }
             BIND(COALESCE(?count, %(people)d) AS ?counted)
             BIND(CONCAT(STRAFTER(STR(?seat), "entity/"), IF(?counted < %(people)d, "-", "")) AS ?capital) }
  OPTIONAL { ?item wikibase:sitelinks ?links }
} GROUP BY ?item
"""
PLACE_COLUMNS = ("item", "kinds", "point", "english", "general", "codes", "ended", "seats", "known")

RETIRED_CODES = {"BU", "TP"}  # Burma's and East Timor's, before MM and TL
# Land that one country holds and the United Nations counts as another's: (holder, the other).
HELD = (("RU", "UA"), ("MA", "EH"), ("RS", "XK"))
UNLISTED = {"Somaliland": "SO", "Northern Cyprus": "CY"}  # drawn on the map, without a code of their own
HISTORY = 1950  # a place last counted before this was long since swallowed by a city, renamed or left
# The name of a grouping, whatever its type says. "Greater Sudbury" is a city: such a name counts only without a town's type.
GROUPING_NAME = re.compile(r"^greater |\bmetropolitan (?:area|region|district)\b|^(?:metropolis|urban area) of |agglomeration|"
                           r"\bbuilt-up area\b", re.I)
# Words around a place's name that say what kind of unit it is: without them "Monterrey Municipality" is Monterrey.
UNIT_WORDS = frozenset("municipality municipal municipio unit city town township district borough urban area council commune "
                       "hromada partido county settlement subdistrict kota of de del the".split())
UNIT_NAME = re.compile(r"\b(?:municipality|municipio|municipal|partido|hromada|council|settlement|county|district|province)\b", re.I)
SAME_SPOT_KM = 10  # about across a city of 100,000: two entries nearer than this can be one place

MUST_HAVE_CITIES = {
    "Q1490": "Tokyo", "Q84": "London", "Q16559": "Austin", "Q1355": "Bengaluru", "Q1361": "Hyderabad (India)",
    "Q1640079": "Hyderabad (Pakistan)", "Q174": "Sao Paulo", "Q406": "Istanbul", "Q8660": "Karachi", "Q19491": "Nha Trang",
    "Q85": "Cairo", "Q8673": "Lagos", "Q3870": "Nairobi", "Q34647": "Johannesburg", "Q3130": "Sydney", "Q37100": "Auckland",
    "Q90": "Paris", "Q64": "Berlin", "Q649": "Moscow", "Q956": "Beijing", "Q1489": "Mexico City", "Q1486": "Buenos Aires",
    "Q60": "New York City", "Q172": "Toronto", "Q3630": "Jakarta", "Q1461": "Manila", "Q727": "Amsterdam", "Q1764": "Reykjavik"}
MUST_NOT_HAVE_CITIES = {
    "Q683705": "New York metropolitan area", "Q665894": "Greater Mexico City", "Q13580": "Metro Manila",
    "Q23306": "Greater London", "Q998798": "Greater Buenos Aires"}


def _ids(table):
    return re.findall(r"\bQ\d+\b", table)


def stated_population(figures, year):
    """(people, year they were counted or 0) from "people|when|preferred|whole" texts, or None.

    The latest count is the best one, not the largest: cities shrink, and the largest is often the area around.
    """
    counts = []
    for figure in figures.split():
        people, when, preferred, whole = figure.split("|")
        try:
            people, when = int(float(people)), int(re.match(r"-?\d+", when)[0]) if when else 0
        except (ValueError, OverflowError, TypeError):
            continue
        when = 0 if when > year + 100 else when  # a mistyped year; one of the next hundred is a forecast
        if people > 0 and when <= year:
            # Editors who prefer an undated figure mean today's; any other undated one may be of any time.
            counts.append((when or (year if preferred == "1" else 0), preferred == "1", people, when, whole == "1"))
    whole = [count for count in counts if count[4]]
    if not counts:
        return None
    latest = max(count[:2] for count in whole or counts)
    best = [count for count in whole or counts if count[:2] == latest]
    before = max((count for count in whole if count[:2] < latest), default=None)
    chosen = max(best, key=lambda count: count[2])
    if before and before[0]:
        # Two for one year: the city's own and its surroundings'. The one that follows on from the last count is the city's.
        chosen = min(best, key=lambda count: (_times(count[2], before[2]), -count[2]))
        # No place grows fourfold or loses nine in ten within ten years: one of the two has a digit too many, or is of
        # another area. The counts of one lifetime tell which; without any, the larger is likelier than a town that vanished.
        if chosen[0] - before[0] <= 10 and not 0.1 < chosen[2] / before[2] < 4:
            lately = sorted(count[2] for count in whole if chosen[0] - count[0] <= 50)
            usual = lately[len(lately) // 2] if len(lately) > 2 else lately[-1]
            chosen = min(chosen, before, key=lambda count: _times(count[2], usual))
    return chosen[2], chosen[3]


def _times(one, other):
    """How many times larger the larger of two is."""
    return max(one, other) / min(one, other)


def _apart_km(one, other):
    """Near enough for tens of kilometres, and far cheaper than a great circle."""
    middle = math.radians((one["lat"] + other["lat"]) / 2)
    return 111.2 * math.hypot(one["lat"] - other["lat"], math.remainder(one["lon"] - other["lon"], 360) * math.cos(middle))


def settle(rows, classes, groupings, former, keep=frozenset(), towns=frozenset()):
    """The places among rows of one item and one of its types each, by id: {"id", "name", "lat", "lon", "pop", "former_only"}.

    A place already listed (keep) stays when a class edit moves its type out of the settlements; a new one must qualify.
    A grouping goes even then, unless a town's type stands beside it and its name is a city's own.
    """
    seen = {}
    for row in rows:
        spot = WKT_POINT.match(row["coord"] or "")
        if not spot:
            continue
        item = _qid(row["item"])
        place, kinds = seen.setdefault(item, ({"id": item, "name": row.get("name") or "", "lat": float(spot[2]),
                                               "lon": float(spot[1]), "pop": 0}, set()))
        place["pop"] = max(place["pop"], int(float(row["pop"])))
        kinds.add(_qid(row["type"]))
    found = {}
    for item, (place, kinds) in seen.items():
        grouping = GROUPING_NAME.search(place["name"])
        if (grouping or kinds & groupings) and (not kinds & towns or grouping and kinds & groupings):
            continue
        living = kinds & classes
        if not living and item not in keep:
            continue
        place["former_only"] = bool(kinds & former) and living <= former
        found[item] = place
    return found


def drop_ended(found, year):
    """Take out what no longer stands, in place. A dissolved unit stays while no living place of its size is near enough to
    name the spot: many of Vietnam's cities were dissolved as units in 2025, and are as full as before."""
    for item in [item for item, place in found.items() if place.get("former_only")]:
        del found[item]
    ended = [item for item, place in found.items() if place.get("ended") and place["ended"] <= year]
    gone = set(ended)
    # By latitude, so each looks only at the band it can reach.
    living = sorted(((place["lat"], item) for item, place in found.items() if item not in gone))
    band = SAME_SPOT_KM / 111
    for item in ended:
        place = found[item]
        start, stop = bisect_left(living, (place["lat"] - band,)), bisect_left(living, (place["lat"] + band, "~"))
        if any(found[other]["pop"] * 2 >= place["pop"] and _apart_km(place, found[other]) <= SAME_SPOT_KM
               for _, other in living[start:stop]):
            del found[item]


def _bare_name(name):
    """A name without its accents and unit words, for telling whether two entries mean one place."""
    plain = "".join(letter for letter in unicodedata.normalize("NFKD", name.casefold()) if not unicodedata.combining(letter))
    words = re.sub(r"[\W_]+", " ", plain).split()
    return " ".join([word for word in words if word not in UNIT_WORDS] or words)


def merge_copies(found):
    """Take out, in place, the second and third entry of one place: a town and the municipality around it have one each.

    The better known of two stays, and the one that carries just the name before one that names the unit.
    """
    for item, place in list(found.items()):
        for seat in place.get("seats", ()):
            capital = found.get(seat.rstrip("-"))
            if capital is place:
                continue
            # A unit by its own name, and its seat has a row, or is a small town below the cut with villages around it: there
            # is no town of the unit's size. One that carries a town's name goes only when its seat is close and better known.
            unit = UNIT_NAME.search(place["name"]) and not place["city"]
            if unit and (capital or seat.endswith("-")) or capital and (
                    capital["known"] >= place["known"] and _apart_km(place, capital) <= _reach_km(place)):
                found.pop(item, None)
    # The very same point and number of people under two names is one place entered twice: Iași and "Jassy".
    twins = {}
    for item, place in sorted(found.items(), key=lambda entry: (bool(UNIT_NAME.search(entry[1]["name"])), -entry[1]["known"], entry[0])):
        if twins.setdefault((round(place["lat"], 3), round(place["lon"], 3), place["pop"]), item) != item:
            del found[item]
    alike = {}
    for item, place in found.items():
        alike.setdefault(_bare_name(place["name"]), []).append(item)
    for items in alike.values():
        if len(items) < 2:
            continue
        items.sort(key=lambda item: (bool(UNIT_NAME.search(found[item]["name"])), -found[item]["known"], -found[item]["pop"], item))
        stay = []
        for item in items:
            place = found[item]
            # Two of one name that are both well known are two places: Kansas City lies in two states.
            if any(_apart_km(place, other) <= max(_reach_km(place), _reach_km(other))
                   and (place["name"] != other["name"] or place["pop"] == other["pop"] or place["known"] * 3 < other["known"])
                   for other in stay):
                del found[item]
            else:
                stay.append(place)


def _reach_km(place):
    """How far from its middle an entry's other point can lie: a city of a million is some 25 km wider than a town."""
    return SAME_SPOT_KM + math.sqrt(place["pop"]) / 40


def city_rows(found):
    """The rows of the file, largest first."""
    return [[place["name"], round(place["lat"], 3), round(place["lon"], 3), place["pop"], place.get("country", ""), place["id"]]
            for place in sorted(found.values(), key=lambda place: (-place["pop"], place["id"]))]


def _city_classes(fetch):
    """The sets of classes settle() needs, each root's tree put together."""
    tables = (PLACES, TOWNS, GROUPINGS, PARTS, NOT_PARTS, AREAS, REGIONS, FORMER, STILL_THERE)
    roots = sorted({root for table in tables for root in _ids(table)})
    trees = {root: set() for root in roots}
    query = CLASS_QUERY % {"roots": " ".join(f"wd:{root}" for root in roots)}
    for row in fetch.table(WIKIDATA, query, CLASS_COLUMNS, timeout=300):
        trees[_qid(row["root"])].add(_qid(row["class"]))
    empty = [root for root in roots if not trees[root]]
    if empty:
        raise RefreshError("Wikidata's class tree came back without " + ", ".join(empty) + ".")
    places, towns, groupings, parts, not_parts, areas, regions, former, still_there = (
        set().union(*(trees[root] for root in _ids(table))) for table in tables)
    municipalities, cities = trees["Q15284"], trees["Q515"] | trees["Q3957"]
    # The tree crosses itself: a "city" can lie below "metropolitan area". What is surely a town is never an exclusion.
    groupings -= trees["Q515"] | municipalities
    parts -= cities | not_parts
    areas -= (cities | set(_ids(NOT_AREAS))) - set(_ids(AREAS))
    former -= trees["Q515"] | set(_ids(STILL_THERE))
    return {"classes": places - groupings - areas, "cities": cities - areas, "parts": parts, "regions": regions,
            "groupings": groupings, "former": former,
            # The size classes (megacity, largest city, metropolis) are given to the areas around cities, too.
            "towns": (towns | municipalities) - areas - {"Q174844", "Q51929311", "Q200250"}}


def one_country(stated, drawn):
    """The code of a place's country, from the codes stated for it and the country its point is drawn in."""
    codes = set(stated) - RETIRED_CODES
    for holder, other in HELD:
        if {holder, other} <= codes:
            codes.discard(holder)
    on_map = UNLISTED.get(drawn) or country_code(drawn or "") or ""
    return on_map if not codes or on_map in codes else max(codes)


def _implausible(people, known):
    """Millions of people hardly anyone has written about: a mistyped figure, or the city's put on one of its suburbs."""
    return people > 300_000 * (known + 1)


def _city_candidates(fetch, roles, listed, year):
    """({item: what is known of it}, for every place of a settlement's type with enough people today)."""
    populations = {}
    for row in fetch.table(WIKIDATA, FIGURE_QUERY % {"people": MIN_PEOPLE}, FIGURE_COLUMNS, timeout=300):
        stated = stated_population(row["figures"], year)
        if stated and stated[0] >= MIN_PEOPLE and not 0 < stated[1] < HISTORY:
            populations[_qid(row["item"])] = stated
    entries = {_qid(row["item"]): row for row in fetch.table(WIKIDATA, PLACE_QUERY % {"people": MIN_PEOPLE}, PLACE_COLUMNS, timeout=300)}
    # An entry without any type is not in that answer. A listed one stays, as its row says it is.
    for item in listed.keys() & populations.keys() - entries.keys():
        entries[item] = dict.fromkeys(PLACE_COLUMNS, "") | {"codes": listed[item][4], "known": "999"}
    about = {}
    for item, row in entries.items():
        if item not in populations:
            continue
        people, counted = populations[item]
        known, before = int(row["known"] or 0), listed.get(item)
        name = " ".join((row["english"] or row["general"] or (before[0] if before else "")).split())
        point = row["point"] or (f"Point({before[2]} {before[1]})" if before else "")
        kinds = set(row["kinds"].split())
        if known < WELL_KNOWN_PART:
            kinds -= roles["parts"]
        if kinds & roles["regions"]:
            kinds.discard(SETTLEMENT)
        if not name or not point or _implausible(people, known) or not (kinds & roles["classes"] or item in listed):
            continue
        over = re.match(r"-?\d+", row["ended"])
        over = int(over[0]) if over else None
        if over is not None and over < HISTORY and not counted > over:
            continue
        about[item] = {"item": item, "name": name, "pop": people, "coord": point, "kinds": kinds, "known": known,
                       # Counted after its end, it was founded again: Westmount left Montreal after four years.
                       "ended": over if over is not None and not counted > over else None,
                       "seats": row["seats"].split(), "city": bool(kinds & roles["cities"]), "country": row["codes"].split()}
    spots = [WKT_POINT.match(place["coord"]) for place in about.values()]
    drawn = geography.countries_of([float(spot[1]) if spot else 0 for spot in spots], [float(spot[2]) if spot else 0 for spot in spots])
    for place, name in zip(about.values(), drawn, strict=True):
        place["country"] = one_country(place["country"], name)
    return about


@dataset("cities", "Cities and towns (15,000 people and more)", [CITIES_FILE], 60, "Wikidata via QLever (CC0)")
def cities(fetch, log):
    try:
        listed = {row[5]: row for row in datastore.read_json(CITIES_FILE)["rows"]}
    except (OSError, ValueError, LookupError, TypeError):
        listed = {}
    now = datetime.now(UTC)
    roles = _city_classes(fetch)
    about = _city_candidates(fetch, roles, listed, now.year)
    # A type taken off a listed place altogether leaves the empty one, so that settle() still hears of it.
    rows = ({**place, "type": kind} for place in about.values() for kind in place["kinds"] or [""])
    found = settle(rows, roles["classes"], roles["groupings"], roles["former"], listed.keys(), roles["towns"])
    for item, place in found.items():
        place.update({key: about[item][key] for key in ("known", "ended", "seats", "city", "country")})
    drop_ended(found, now.year)
    merge_copies(found)
    missing = [f"{name} ({item})" for item, name in MUST_HAVE_CITIES.items() if item not in found]
    if missing:
        raise RefreshError("Well-known cities are missing: " + ", ".join(missing))
    mistaken = [f"{name} ({item})" for item, name in MUST_NOT_HAVE_CITIES.items() if item in found]
    if mistaken:
        raise RefreshError("Areas around cities came back as cities: " + ", ".join(mistaken))
    if _shrinks(CITIES_FILE, len(found), 0.9):
        raise RefreshError(f"Only {len(found):,} cities came back; keeping the current list.")
    payload = {"meta": {"source": "Wikidata (https://www.wikidata.org) via QLever", "license": "CC0 1.0",
                        "built": now.isoformat(timespec="seconds"), "minPopulation": MIN_PEOPLE, "count": len(found),
                        "columns": ["name", "lat", "lon", "population", "country", "wikidata"]},
               "rows": city_rows(found)}
    log(f"{len(found):,} cities and towns ({len(found.keys() - listed.keys()):,} new, {len(listed.keys() - found.keys()):,} gone)")
    return {CITIES_FILE: _json_bytes(_keep_built(CITIES_FILE, payload))}


# Named landmarks (for finding places by name) --------------------------------------------------------------------

# A river can have a point at its source and one at its mouth: MIN takes the same one every time, SAMPLE any of them.
LANDMARK_QUERY = """
PREFIX wdt: <http://www.wikidata.org/prop/direct/>
PREFIX wikibase: <http://wikiba.se/ontology#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX schema: <http://schema.org/>
PREFIX skos: <http://www.w3.org/2004/02/skos/core#>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
SELECT ?item ?label (MIN(?coord) AS ?point) (MAX(?links) AS ?n) (GROUP_CONCAT(DISTINCT ?typeLabel; separator="|") AS ?kinds)
       (MIN(?iso) AS ?country) (GROUP_CONCAT(DISTINCT ?alias; separator="|") AS ?aliases)
       (MAX(?edited) AS ?changed) WHERE {
  ?item wdt:P625 ?coord .
  ?item wikibase:sitelinks ?links .
  FILTER(%(which)s)
  ?item schema:dateModified ?edited .
  ?item rdfs:label ?label . FILTER(LANG(?label) = "en")
  OPTIONAL { ?item wdt:P31 ?type . ?type rdfs:label ?typeLabel . FILTER(LANG(?typeLabel) = "en") }
  OPTIONAL { ?item wdt:P17 ?land . ?land wdt:P297 ?iso }
  OPTIONAL { ?item skos:altLabel ?alias . FILTER(LANG(?alias) = "en") }
}
GROUP BY ?item ?label
"""
LANDMARK_COLUMNS = ("item", "label", "point", "n", "kinds", "country", "aliases", "changed")
LANDMARK_IDS = """
PREFIX wdt: <http://www.wikidata.org/prop/direct/>
PREFIX wikibase: <http://wikiba.se/ontology#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT DISTINCT ?item WHERE {
  ?item wdt:P625 ?coord .
  ?item wikibase:sitelinks ?links .
  FILTER(?links >= %(min)d)
  ?item rdfs:label ?label . FILTER(LANG(?label) = "en")
}
"""
# The whole list is asked for in bands of sitelinks: one that breaks off is asked for again without the others.
LANDMARK_BANDS = (8, 9, 11, 15, 25, None)
LANDMARK_FILE = "places/landmarks.json.gz"
# A place's date does not move when only the name of its type or its country's code changes, so all is read now and then.
WHOLE_EVERY = timedelta(days=180)
OVERLAP = timedelta(days=1)  # edits can reach the source out of order
UNKNOWN_OVERLAP = timedelta(days=14)  # a list built before this date was kept: the source may have been days behind

# Wikidata's subclass tree is too tangled to filter by class (it files "observation tower" under administrative
# areas), so settlements and administrative areas are recognised by the names of their own types. Broad words such as
# "urban", "state" or "area" are left out on purpose: they would also drop "urban park", "state park" and "protected
# area". Anything that also has a landmark type stays.
SETTLEMENT_KIND = re.compile(
    r"\b(city|cities|town|village|hamlet|municipalit|commune|comune|county|district|province|prefecture|"
    r"oblast|raion|voivodeship|canton|civil parish|borough|suburb|neighbo|settlement|populated place|"
    r"locality|census[- ]designated|township|capital|metropolis|megacity|country|sovereign state|"
    r"administrative|arrondissement|municipio|gemeinde|freguesia|barangay|mukim|union council|tehsil|taluk|"
    r"mandal|subdistrict|sub-district|federal subject|mahalle|kecamatan|desa|kelurahan|frazione|ortsteil|"
    r"stadtteil|aldeia|selo|posyolok|khutor|gmina|okrug|kommune|county seat|conurbation|agglomeration|"
    r"hromada|sołectwo|corregimiento|cadastral|unincorporated community|urban area|metropolitan area|"
    r"region of|state of|province of|department of|territory of)", re.I)
LANDMARK_KIND = re.compile(
    r"\b(park|garden|airport|aerodrome|airfield|heliport|station|stadium|arena|building|tower|bridge|museum|"
    r"gallery|church|cathedral|temple|mosque|synagogue|shrine|monastery|castle|fort|fortress|palace|"
    r"monument|memorial|statue|sculpture|university|college|school|campus|headquarters|office|zoo|"
    r"aquarium|lake|river|reservoir|mountain|volcano|peak|island|beach|bay|dam|port|harbou?r|lighthouse|"
    r"tomb|mausoleum|ruins?|archaeological|heritage|site|hotel|hospital|theat(er|re)|library|market|"
    r"mall|square|plaza|street|avenue|road|tunnel|canal|waterfall|glacier|cave|forest|desert|reserve)", re.I)
WKT_POINT = re.compile(r"POINT\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)", re.I)
MUST_HAVE_LANDMARKS = {"Q243": "Eiffel Tower", "Q9202": "Statue of Liberty", "Q12501": "Great Wall of China",
                       "Q9141": "Taj Mahal", "Q9188": "Empire State Building"}


def is_settlement(kinds):
    """A place where people live or an administrative unit (the city list covers those)."""
    if not kinds or any(LANDMARK_KIND.search(kind) for kind in kinds):
        return False
    return any(SETTLEMENT_KIND.search(kind) for kind in kinds)


def landmark_rows(bindings, city_ids):
    rows = []
    for binding in bindings:
        match = WKT_POINT.match(binding.get("point") or "")
        # Points on other bodies (the Moon, Mars) carry a globe IRI prefix and do not match.
        if not match:
            continue
        lon, lat = float(match[1]), float(match[2])
        item = _qid(binding["item"])
        if not (-90 <= lat <= 90 and -180 <= lon <= 180) or item in city_ids:
            continue
        # The source lists a place's types in any order; sorted, the one shown stays the same.
        kinds = sorted(kind for kind in (binding.get("kinds") or "").split("|") if kind)
        if is_settlement(kinds):
            continue
        aliases = [alias for alias in (binding.get("aliases") or "").split("|") if alias and len(alias) <= 60][:8]
        try:
            links = int(binding["n"])
        except (KeyError, TypeError, ValueError):
            continue
        rows.append([" ".join(binding["label"].split()), round(lat, 5), round(lon, 5), links, (kinds or [""])[0],
                     binding.get("country") or "", item, aliases])
    return _by_fame(rows)


def _by_fame(rows):
    # Equally known places keep one order, whichever way they came in.
    return sorted(rows, key=lambda row: (-row[3], int(row[6][1:])))


def _whole_landmarks(fetch, min_links):
    """Every place with its details, band by band."""
    found = []
    starts = [min_links, *[edge for edge in LANDMARK_BANDS[:-1] if edge > min_links], None]
    for low, high in zip(starts, starts[1:], strict=False):
        which = f"?links >= {low}" + (f" && ?links < {high}" if high else "")
        found += fetch.table(WIKIDATA, LANDMARK_QUERY % {"which": which}, LANDMARK_COLUMNS, timeout=300)
    return found


def _changed_landmarks(fetch, min_links, since):
    """The places edited since then with their details, and the ids of all there are now."""
    which = f'?links >= {min_links} && ?edited >= "{since:%Y-%m-%dT%H:%M:%SZ}"^^xsd:dateTime'
    changed = fetch.table(WIKIDATA, LANDMARK_QUERY % {"which": which}, LANDMARK_COLUMNS, timeout=300)
    ids = fetch.table(WIKIDATA, LANDMARK_IDS % {"min": min_links}, ("item",), timeout=300)
    return changed, {_qid(row["item"]) for row in ids}


def _landmarks_known(min_links):
    """The list in use as (rows, read up to, last read whole), or None when it cannot be built on."""
    try:
        current = datastore.read_json(LANDMARK_FILE)
        meta, rows = current["meta"], current["rows"]
        if meta["minSitelinks"] != min_links or not rows:
            return None
        built = datetime.fromisoformat(meta["built"])
        through = datetime.fromisoformat(meta["through"]) - OVERLAP if "through" in meta else built - UNKNOWN_OVERLAP
        return rows, through, datetime.fromisoformat(meta.get("whole") or meta["built"])
    except (OSError, ValueError, LookupError, TypeError):
        return None


@dataset("named-landmarks", "Named landmarks for search", [LANDMARK_FILE], 7, "Wikidata via QLever (CC0)")
def named_landmarks(fetch, log, min_links=8):
    """Only what was edited since the last time is asked for and merged in; now and then the whole list is read again."""
    now = datetime.now(UTC)
    known = _landmarks_known(min_links)
    city_ids = {row[5] for row in datastore.read_json("places/cities.json")["rows"]}
    if known and now - known[2] < WHOLE_EVERY:
        old, since, whole = known
        bindings, there = _changed_landmarks(fetch, min_links, since)
        edited = {_qid(binding["item"]) for binding in bindings}
        fresh = landmark_rows(bindings, city_ids)
        kept = [row for row in old if row[6] in there and row[6] not in edited and row[6] not in city_ids]
        rows = _by_fame(kept + fresh)
        before, after = {row[6]: row for row in old}, {row[6]: row for row in rows}
        log(f"{len(bindings):,} places edited since {since:%Y-%m-%d}: {len(after.keys() - before.keys()):,} landmarks new, "
            f"{sum(before[key] != after[key] for key in before.keys() & after.keys()):,} changed, "
            f"{len(before.keys() - after.keys()):,} gone")
    else:
        whole, since = now, None
        bindings = _whole_landmarks(fetch, min_links)
        rows = landmark_rows(bindings, city_ids)
    present = {row[6] for row in rows}
    missing = [f"{name} ({qid})" for qid, name in MUST_HAVE_LANDMARKS.items() if qid not in present]
    if missing:
        raise RefreshError("Well-known landmarks are missing: " + ", ".join(missing))
    if _shrinks(LANDMARK_FILE, len(rows), 0.9):
        raise RefreshError(f"Only {len(rows):,} landmarks came back; keeping the current list.")
    # The source's own newest edit, not this computer's clock: the source can be behind.
    through = max((binding["changed"] for binding in bindings), default=None)
    if through is None:
        through = (since + OVERLAP).isoformat(timespec="seconds")
    payload = {"meta": {"source": "Wikidata (https://www.wikidata.org) via QLever", "license": "CC0 1.0",
                        "built": now.isoformat(timespec="seconds"), "through": through,
                        "whole": whole.isoformat(timespec="seconds"), "minSitelinks": min_links, "count": len(rows),
                        "columns": ["name", "lat", "lon", "sitelinks", "kind", "country", "wikidata", "aliases"]},
               "rows": rows}
    log(f"{len(rows):,} landmarks")
    return {LANDMARK_FILE: gzip.compress(_json_bytes(_keep_built(LANDMARK_FILE, payload)), 9, mtime=0)}
