"""Build app/data/places/landmarks.json.gz: notable places that are not towns or administrative areas
(buildings, campuses, monuments, bridges, stadiums, parks, mountains, lakes, islands, museums,
universities, stations...), so the app finds them by name with no geocoder.

    uv run python scripts/build_landmarks.py [--min-links 8]

Source: Wikidata (CC0), read once through the QLever SPARQL endpoint (fast for whole-database scans).
Notability is the number of Wikipedia/Wikimedia sitelinks. Cities and airports have their own packs.
"""

import argparse
import gzip
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import UTC, datetime
from pathlib import Path

ENDPOINT = "https://qlever.dev/api/wikidata"
OUT = Path(__file__).resolve().parent.parent / "app" / "data" / "places" / "landmarks.json.gz"

QUERY = """
PREFIX wd: <http://www.wikidata.org/entity/>
PREFIX wdt: <http://www.wikidata.org/prop/direct/>
PREFIX wikibase: <http://wikiba.se/ontology#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX skos: <http://www.w3.org/2004/02/skos/core#>
SELECT ?item ?label (SAMPLE(?coord) AS ?point) (MAX(?links) AS ?n) (GROUP_CONCAT(DISTINCT ?typeLabel; separator="|") AS ?kinds)
       (SAMPLE(?iso) AS ?country) (GROUP_CONCAT(DISTINCT ?alias; separator="|") AS ?aliases) WHERE {
  ?item wdt:P625 ?coord .
  ?item wikibase:sitelinks ?links .
  FILTER(?links >= %(min)d)
  ?item rdfs:label ?label . FILTER(LANG(?label) = "en")
  OPTIONAL { ?item wdt:P31 ?type . ?type rdfs:label ?typeLabel . FILTER(LANG(?typeLabel) = "en") }
  OPTIONAL { ?item wdt:P17 ?land . ?land wdt:P297 ?iso }
  OPTIONAL { ?item skos:altLabel ?alias . FILTER(LANG(?alias) = "en") }
}
GROUP BY ?item ?label
"""

# Wikidata's subclass tree is too tangled to filter by class (it files "observation tower" under
# administrative areas), so settlements and administrative areas are recognised by the names of their own
# types. Broad words such as "urban", "state" or "area" are left out on purpose: they would also drop
# "urban park", "state park" and "protected area". Anything that also has a landmark type stays.
SETTLEMENT = re.compile(
    r"\b(city|cities|town|village|hamlet|municipalit|commune|comune|county|district|province|prefecture|"
    r"oblast|raion|voivodeship|canton|civil parish|borough|suburb|neighbo|settlement|populated place|"
    r"locality|census[- ]designated|township|capital|metropolis|megacity|country|sovereign state|"
    r"administrative|arrondissement|municipio|gemeinde|freguesia|barangay|mukim|union council|tehsil|taluk|"
    r"mandal|subdistrict|sub-district|federal subject|mahalle|kecamatan|desa|kelurahan|frazione|ortsteil|"
    r"stadtteil|aldeia|selo|posyolok|khutor|gmina|okrug|kommune|county seat|conurbation|agglomeration|"
    r"hromada|sołectwo|corregimiento|cadastral|unincorporated community|urban area|metropolitan area|"
    r"region of|state of|province of|department of|territory of)", re.I)
LANDMARK = re.compile(
    r"\b(park|garden|airport|aerodrome|airfield|heliport|station|stadium|arena|building|tower|bridge|museum|"
    r"gallery|church|cathedral|temple|mosque|synagogue|shrine|monastery|castle|fort|fortress|palace|"
    r"monument|memorial|statue|sculpture|university|college|school|campus|headquarters|office|zoo|"
    r"aquarium|lake|river|reservoir|mountain|volcano|peak|island|beach|bay|dam|port|harbou?r|lighthouse|"
    r"tomb|mausoleum|ruins?|archaeological|heritage|site|hotel|hospital|theat(er|re)|library|market|"
    r"mall|square|plaza|street|avenue|road|tunnel|canal|waterfall|glacier|cave|forest|desert|reserve)", re.I)


def settlement(kinds):
    """A place where people live or an administrative unit (the city pack covers those)."""
    if not kinds or any(LANDMARK.search(kind) for kind in kinds):
        return False
    return any(SETTLEMENT.search(kind) for kind in kinds)


POINT = re.compile(r"POINT\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--min-links", type=int, default=8)
    options = parser.parse_args()
    body = urllib.parse.urlencode({"query": QUERY % {"min": options.min_links}}).encode()
    request = urllib.request.Request(ENDPOINT, data=body, headers={
        "Accept": "application/sparql-results+json", "User-Agent": "panopta-gazetteer-build/1.0"})
    data = None
    for attempt in range(6):
        try:
            with urllib.request.urlopen(request, timeout=600) as response:
                # A few labels hold raw control characters, which strict JSON parsing rejects.
                data = json.loads(response.read().decode("utf-8", "replace"), strict=False)
            break
        except urllib.error.HTTPError as error:
            if error.code not in (429, 500, 502, 503, 504) or attempt == 5:
                raise
            wait = 30 * (attempt + 1)
            print(f"QLever answered {error.code}; trying again in {wait} s", file=sys.stderr)
            time.sleep(wait)
    cities = {row[5] for row in json.loads((OUT.parent / "cities.json").read_text())["rows"]}
    rows = []
    for binding in data["results"]["bindings"]:
        match = POINT.match(binding.get("point", {}).get("value", ""))
        # Points on other bodies (the Moon, Mars) carry a globe IRI prefix and do not match.
        if not match:
            continue
        lon, lat = float(match[1]), float(match[2])
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            continue
        if binding["item"]["value"].rsplit("/", 1)[-1] in cities:
            continue
        kinds = [k for k in binding.get("kinds", {}).get("value", "").split("|") if k]
        if settlement(kinds):
            continue
        aliases = [a for a in binding.get("aliases", {}).get("value", "").split("|") if a and len(a) <= 60][:8]
        rows.append([" ".join(binding["label"]["value"].split()), round(lat, 5), round(lon, 5), int(binding["n"]["value"]),
                     (kinds or [""])[0], binding.get("country", {}).get("value", ""),
                     binding["item"]["value"].rsplit("/", 1)[-1], aliases])
    rows.sort(key=lambda row: -row[3])
    payload = {"meta": {"source": "Wikidata (https://www.wikidata.org) via QLever", "license": "CC0 1.0",
                        "built": datetime.now(UTC).isoformat(timespec="seconds"), "minSitelinks": options.min_links,
                        "count": len(rows),
                        "columns": ["name", "lat", "lon", "sitelinks", "kind", "country", "wikidata", "aliases"]},
               "rows": rows}
    OUT.write_bytes(gzip.compress(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode(), 9))
    print(f"{len(rows)} landmarks → {OUT} ({OUT.stat().st_size / 1e6:.1f} MB)", file=sys.stderr)


if __name__ == "__main__":
    main()
