"""Builders for the place lists: airports, cities, named landmarks and the designed-landmark catalog.

The airport rules and the city query's filters (settlement classes, groupings, former places, dissolved units) are
adapted from an MIT-licensed reference project; see THIRD_PARTY_NOTICES.md. Cities are read through QLever rather
than the Wikidata Query Service: it has no 60-second limit, so the whole population range is one query instead of
dozens of bands. Named landmarks are merged: a refresh asks only for the places edited since the last one.
"""

import csv
import gzip
import io
import json
import math
import re
from datetime import UTC, datetime, timedelta

from app.services import datastore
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


# Airports --------------------------------------------------------------------------------------------------------

OURAIRPORTS = "https://davidmegginson.github.io/ourairports-data/"
SIZES = {"large_airport": "large", "medium_airport": "medium", "small_airport": "small"}
MUST_HAVE_AIRPORTS = ("KAUS", "EGLL", "RJTT", "YSSY", "FAOR", "VOHS", "OPKC")


def read_csv(text):
    return list(csv.DictReader(io.StringIO(text)))


def placeholder_airport(name, iata, size, runways):
    """OurAirports' duplicate, misplaced and closed placeholder rows, which would win a lookup over the real one."""
    if re.search(r"duplicate|misplaced|\[closed\]|\(closed\)", name, re.I):
        return True
    return size == "large" and not iata and not runways


def airport_rows(airports, runways):
    """[ident, iata, name, lat, lon, size, city, country, elevationFt, runways, icao?] for the airports worth naming."""
    open_runways, ends = {}, set()
    for runway in runways:
        if runway.get("closed") == "1":
            continue
        low = (runway.get("le_ident") or "").strip().upper()
        high = (runway.get("he_ident") or "").strip().upper()
        if low.startswith("H") and not high:
            continue  # a helipad
        if low and high:
            key = (runway["airport_ident"], *sorted(re.sub(r"^0+(?=\d)", "", end) for end in (low, high)))
            if key in ends:
                continue  # the same runway listed twice
            ends.add(key)
        open_runways[runway["airport_ident"]] = open_runways.get(runway["airport_ident"], 0) + 1
    rows = []
    for airport in airports:
        size = SIZES.get(airport.get("type"))
        if not size:
            continue
        iata = (airport.get("iata_code") or "").strip()
        if size == "small" and not (iata and airport.get("scheduled_service") == "yes"):
            continue
        try:
            lat, lon = float(airport["latitude_deg"]), float(airport["longitude_deg"])
        except (KeyError, ValueError):
            continue
        if not (math.isfinite(lat) and math.isfinite(lon)) or not airport.get("ident") or not airport.get("name"):
            continue
        count = open_runways.get(airport["ident"], 0)
        if placeholder_airport(airport["name"], iata, size, count):
            continue
        try:
            elevation = int(float(airport["elevation_ft"])) if airport.get("elevation_ft") else None
        except ValueError:
            elevation = None
        row = [airport["ident"], iata, airport["name"], round(lat, 4), round(lon, 4), size,
               airport.get("municipality") or "", airport.get("iso_country") or "", elevation, count]
        icao = (airport.get("icao_code") or "").strip().upper()
        if icao and icao not in (airport["ident"], iata):
            row.append(icao)
        rows.append(row)
    rank = {"large": 0, "medium": 1, "small": 2}
    return sorted(rows, key=lambda row: (rank[row[5]], row[0]))


@dataset("airports", "Airports", ["places/airports.json"], 14, "OurAirports (public domain)")
def airports(fetch, log):
    rows = airport_rows(read_csv(fetch.text(OURAIRPORTS + "airports.csv", timeout=120)),
                        read_csv(fetch.text(OURAIRPORTS + "runways.csv", timeout=120)))
    missing = [ident for ident in MUST_HAVE_AIRPORTS if not any(row[0] == ident for row in rows)]
    if missing:
        raise RefreshError(f"Well-known airports are missing ({', '.join(missing)}): the download was incomplete.")
    if _shrinks("places/airports.json", len(rows)):
        raise RefreshError(f"Only {len(rows):,} airports came back; keeping the current list.")
    payload = {"meta": {"source": "OurAirports (https://ourairports.com/data/)", "license": "Public domain",
                        "built": datetime.now(UTC).isoformat(timespec="seconds"), "count": len(rows),
                        "columns": ["ident", "iata", "name", "lat", "lon", "size", "city", "country", "elevationFt",
                                    "runways", "icao"]},
               "rows": rows}
    log(f"{len(rows):,} airports")
    return {"places/airports.json": _json_bytes(_keep_built("places/airports.json", payload))}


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


# Cities ----------------------------------------------------------------------------------------------------------

SETTLEMENT = "Q486972"
# Groupings of settlements: an item stated as one of these goes, whatever else it is.
GROUPING_TREES = ("Q1907114", "Q159313", "Q245260", "Q1062177", "Q1768043", "Q3175539")
# Left out as stated only: "city in the United States" is a subclass of these.
GROUPING_CLASSES = ("Q702492", "Q2342385", "Q5951278")
# Places that no longer stand: former entities, ghost towns, abandoned villages, archaeological sites.
HISTORICAL_TREES = ("Q15893266", "Q19953632", "Q74047", "Q350895", "Q839954")
MUST_HAVE_CITIES = {"Q1490": "Tokyo", "Q84": "London", "Q16559": "Austin", "Q1355": "Bengaluru", "Q3630": "Jakarta",
                    "Q174": "São Paulo", "Q656": "Saint Petersburg", "Q406": "Istanbul", "Q1345": "Philadelphia",
                    "Q1563": "Havana", "Q1361": "Hyderabad", "Q8660": "Karachi", "Q19491": "Nha Trang"}
MUST_NOT_CITIES = {"Q683705": "New York metropolitan area", "Q665894": "Greater Mexico City", "Q13580": "Metro Manila"}
POINT = re.compile(r"^Point\(([-\d.eE]+) ([-\d.eE]+)\)$", re.I)
SUCCESSOR_KM = 15
RECENT_YEARS = 10
BATCH = 4000


def _classes(fetch, tops):
    values = " ".join(f"wd:{top}" for top in tops)
    rows = fetch.sparql(WIKIDATA, "PREFIX wd: <http://www.wikidata.org/entity/>\n"
                                  "PREFIX wdt: <http://www.wikidata.org/prop/direct/>\n"
                                  f"SELECT ?c WHERE {{ VALUES ?top {{ {values} }} ?c wdt:P279* ?top }}")
    return {_qid(row["c"]) for row in rows}


def distance_km(a, b):
    rad = math.pi / 180
    h = (math.sin((b["lat"] - a["lat"]) * rad / 2) ** 2
         + math.cos(a["lat"] * rad) * math.cos(b["lat"] * rad) * math.sin((b["lon"] - a["lon"]) * rad / 2) ** 2)
    return 2 * 6371 * math.asin(min(1, math.sqrt(h)))


def settle(rows, classes, groupings, former, keep=frozenset()):
    """Places from (item, pop, coord, type) rows: settlements only, groupings and former-only places marked.

    A place in `keep` (already listed) passes the settlement test whatever its classes: Wikidata's class tree is edited
    all the time ("comune of Italy" once stopped reaching "human settlement"), and one such edit must not drop Perugia.
    It still goes if it becomes a grouping, a former place or a dissolved unit, or falls under the cut-off."""
    stated_grouping = set(GROUPING_TREES) | set(GROUPING_CLASSES)
    living, stated, grouped, settled, places = set(), set(), set(), set(), {}
    for row in rows:
        item, kind = _qid(row["item"]), _qid(row["type"])
        if kind in stated_grouping:
            stated.add(item)
        if kind in groupings:
            grouped.add(item)
        if kind not in classes and item not in keep:
            continue
        if kind not in groupings and kind not in former:
            settled.add(item)
        if kind not in former:
            living.add(item)
        match = POINT.match(row.get("coord") or "")
        try:
            pop = round(float(row["pop"]))
        except (TypeError, ValueError):
            continue
        if not match:
            continue
        lon, lat = float(match[1]), float(match[2])
        known = places.get(item)
        if known:
            known["pop"] = max(known["pop"], pop)
            # Of several stated coordinates, the same one on every build.
            if (lat, lon) < (known["lat"], known["lon"]):
                known["lat"], known["lon"] = lat, lon
            continue
        places[item] = {"id": item, "pop": pop, "lon": lon, "lat": lat}
    for item in grouped:
        if not (item in settled and item not in stated):
            places.pop(item, None)
    for item, place in places.items():
        if item not in living:
            place["former_only"] = True
    return places


def drop_ended(places, now_year):
    """Leave out dissolved units another place still names, and places that are only a former kind."""
    standing = [p for p in places.values() if p.get("name") and not p.get("ended") and not p.get("former_only")]
    cells = {}
    for place in standing:
        cells.setdefault((math.floor(place["lat"]), math.floor(place["lon"])), []).append(place)
    recent = now_year - RECENT_YEARS
    for item in list(places):
        place = places[item]
        if place.get("former_only") and not (place.get("ended") and place.get("ended_year", -10**6) >= recent):
            del places[item]
            continue
        if not place.get("ended"):
            continue
        cell = (math.floor(place["lat"]), math.floor(place["lon"]))
        succeeded = any(distance_km(place, other) <= SUCCESSOR_KM
                        for dy in (-1, 0, 1) for dx in (-1, 0, 1)
                        for other in cells.get((cell[0] + dy, cell[1] + dx), ()))
        if succeeded:
            del places[item]
        else:
            place["ended"] = False
    return places


def city_rows(places):
    rows = [[p["name"], round(p["lat"], 3), round(p["lon"], 3), p["pop"], p.get("cc") or "", p["id"]]
            for p in places.values() if p.get("name") and not p.get("ended") and abs(p["lat"]) <= 90 and abs(p["lon"]) <= 180]
    return sorted(rows, key=lambda row: (-row[3], row[5]))


@dataset("cities", "Cities and towns (15,000 people and more)", ["places/cities.json"], 60, "Wikidata via QLever (CC0)")
def cities(fetch, log, min_population=15000):
    prefixes = ("PREFIX wd: <http://www.wikidata.org/entity/>\nPREFIX wdt: <http://www.wikidata.org/prop/direct/>\n"
                "PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>\n")
    classes = _classes(fetch, [SETTLEMENT])
    former = _classes(fetch, HISTORICAL_TREES)
    groupings = _classes(fetch, GROUPING_TREES) | set(GROUPING_CLASSES)
    log(f"{len(classes):,} settlement classes, {len(groupings):,} grouping classes, {len(former):,} former kinds")
    rows = fetch.sparql(WIKIDATA, prefixes + "SELECT ?item ?pop ?coord ?type WHERE { ?item wdt:P1082 ?pop . "
                                             f"FILTER(?pop >= {min_population}) ?item wdt:P625 ?coord ; wdt:P31 ?type . }}")
    # A city already listed whose coordinates have gone from Wikidata (an edit in progress, a vandal) keeps its place:
    # it is asked again without the coordinate, and still has to be a settlement over the cut-off to stay.
    try:
        current = {row[5]: row for row in datastore.read_json("places/cities.json")["rows"]}
    except (OSError, ValueError, KeyError):
        current = {}
    placed = {_qid(row["item"]) for row in rows}
    unplaced = [item for item in current if item not in placed]
    for start in range(0, len(unplaced), BATCH):
        values = " ".join(f"wd:{item}" for item in unplaced[start:start + BATCH])
        for row in fetch.sparql(WIKIDATA, prefixes + f"SELECT ?item ?pop ?type WHERE {{ VALUES ?item {{ {values} }} "
                                                     f"?item wdt:P1082 ?pop ; wdt:P31 ?type . FILTER(?pop >= {min_population}) }}"):
            old = current[_qid(row["item"])]
            rows.append({**row, "coord": f"Point({old[2]} {old[1]})"})
    places = settle(rows, classes, groupings, former, keep=frozenset(current))
    log(f"{len(rows):,} statements, {len(places):,} settlements")
    ids = list(places)
    for start in range(0, len(ids), BATCH):
        values = " ".join(f"wd:{item}" for item in ids[start:start + BATCH])
        for row in fetch.sparql(WIKIDATA, prefixes + f"SELECT ?item ?label ?iso ?ended WHERE {{ VALUES ?item {{ {values} }} "
                                                     "OPTIONAL { ?item rdfs:label ?label . FILTER(LANG(?label) = \"en\") } "
                                                     "OPTIONAL { ?item wdt:P17 ?country . ?country wdt:P297 ?iso } "
                                                     "OPTIONAL { ?item wdt:P576 ?ended } }"):
            place = places.get(_qid(row["item"]))
            if not place:
                continue
            if row.get("label") and not place.get("name"):
                place["name"] = " ".join(row["label"].split())
            if row.get("iso") and (not place.get("cc") or row["iso"] < place["cc"]):
                place["cc"] = row["iso"]
            if row.get("ended"):
                place["ended"] = True
                year = re.match(r"-?\d+", row["ended"])
                if year:
                    place["ended_year"] = max(place.get("ended_year", -10**6), int(year[0]))
    # Likewise a listed city whose English label is missing from this copy of Wikidata keeps the name it had.
    for item, place in places.items():
        if not place.get("name") and item in current:
            place["name"] = current[item][0]
    drop_ended(places, datetime.now(UTC).year)
    # A place whose stated country is a former one takes the country of the area it lies in, a level up at a time.
    for hops in (1, 2, 3):
        missing = [p["id"] for p in places.values() if p.get("name") and not p.get("cc") and not p.get("ended")]
        if not missing:
            break
        path = "/".join(["wdt:P131"] * hops)
        for start in range(0, len(missing), BATCH):
            values = " ".join(f"wd:{item}" for item in missing[start:start + BATCH])
            for row in fetch.sparql(WIKIDATA, prefixes + f"SELECT ?item ?iso WHERE {{ VALUES ?item {{ {values} }} "
                                                         f"?item {path} ?area . ?area wdt:P17 ?c . ?c wdt:P297 ?iso }}"):
                place = places.get(_qid(row["item"]))
                if place and (not place.get("cc") or row["iso"] < place["cc"]):
                    place["cc"] = row["iso"]
    result = city_rows(places)
    present = {row[5] for row in result}
    missing = [f"{name} ({qid})" for qid, name in MUST_HAVE_CITIES.items() if qid not in present]
    intruders = [f"{name} ({qid})" for qid, name in MUST_NOT_CITIES.items() if qid in present]
    if missing or intruders:
        raise RefreshError("The city filter went wrong: " + "; ".join(
            part for part in (missing and "missing " + ", ".join(missing), intruders and "groupings got in: " + ", ".join(intruders)) if part))
    if _shrinks("places/cities.json", len(result), 0.9):
        raise RefreshError(f"Only {len(result):,} cities came back; keeping the current list.")
    payload = {"meta": {"source": "Wikidata (https://www.wikidata.org), via QLever", "license": "CC0 1.0",
                        "built": datetime.now(UTC).isoformat(timespec="seconds"), "minPopulation": min_population,
                        "count": len(result), "columns": ["name", "lat", "lon", "population", "country", "wikidata"]},
               "rows": result}
    log(f"{len(result):,} cities")
    return {"places/cities.json": _json_bytes(_keep_built("places/cities.json", payload))}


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
