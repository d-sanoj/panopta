"""Places people and the planet have left behind: meteorites found on the ground, the ancient Greek and
Roman world (Pleiades), where the world's languages are spoken (Glottolog) and how dark the night sky is
(Globe at Night).

The ancient places run to 40,000 rows, so the full table is downloaded once a week into the shared cache
and the layer serves the few hundred near the map center from that copy. Big tables are parsed on a worker
thread so a monthly download never pauses the server for the other layers.
"""

import asyncio
import gzip
import json
import re
from pathlib import Path

import httpx

from app.services.feeds.datasets import column, distance_km, nearest, read_text, table
from app.services.feeds.geo import collect, finite, point
from app.services.feeds.http import FeedError

# --- Meteorite landings (NASA / Meteoritical Society) ------------------------------------------------------------
# NASA moved its open data portal off Socrata in 2025 and none of the table's listed addresses answers any more.
# The table is a finished historical list, so a copy ships in app/data (see app/data/meteorites.md) and the layer
# needs no network. Without that copy it tries NASA's addresses, then the CC0 TidyTuesday copy of the same table.
METEORITE_SOURCES = (
    "https://data.nasa.gov/docs/legacy/meteorite_landings/Meteorite_Landings.csv",
    "https://data.nasa.gov/docs/legacy/meteorite_landings/Meteorite_Landings.json",
    "https://data.nasa.gov/docs/legacy/meteorite_landings/gh4g-9sfh.json",
    "https://raw.githubusercontent.com/rfordatascience/tidytuesday/main/data/2019/2019-06-11/meteorites.csv",
)
METEORITES = METEORITE_SOURCES[0]
METEORITE_COPY = Path(__file__).resolve().parents[2] / "data" / "meteorites.csv.gz"


def meteorite_rows(text):
    """Rows of the meteorite table, from its CSV or from the API's JSON list of records."""
    head = text.lstrip()[:1]
    if head == "[":
        rows = json.loads(text)
        return [row for row in rows if isinstance(row, dict)]
    if head == "{":
        data = json.loads(text)
        rows = data.get("data") if isinstance(data, dict) else None
        names = [field.get("fieldName") for field in ((data.get("meta") or {}).get("view") or {}).get("columns") or []]
        if isinstance(rows, list) and names:  # Socrata's rows.json: column names in meta, rows as lists
            return [dict(zip(names, row, strict=False)) for row in rows if isinstance(row, list)]
        raise FeedError("The meteorite table came back in a shape Panopta does not know.")
    return table(text)


def meteorite_features(text, min_find_grams=1000):
    """Every observed fall, plus finds of at least a kilogram: about a fifth of the 45,000 rows, all the
    interesting ones, which keeps a world view light."""
    features = []
    for row in meteorite_rows(text):
        lat, lon = finite(column(row, "reclat", "lat")), finite(column(row, "reclong", "long"))
        if lat is None or lon is None or (lat == 0 and lon == 0):
            continue  # 0,0 means "unknown" in this table
        mass = finite(column(row, "mass (g)", "mass"))
        fell = str(column(row, "fall") or "").lower() == "fell"
        if not fell and (mass or 0) < min_find_grams:
            continue
        year = str(column(row, "year") or "")[:4]
        features.append(point(lon, lat, column(row, "name") or "Meteorite",
            " · ".join(part for part in ("Seen falling" if fell else "Found", year if year.isdigit() else "", _mass(mass)) if part),
            url="https://www.lpi.usra.edu/meteor/", _tint="#ff922b" if fell else "#c0a080",
            **{"Class": column(row, "recclass", "class"), "Mass (kg)": round(mass / 1000, 3) if mass else None, "Year": int(year) if year.isdigit() else None,
               "Fall or find": "Fell" if fell else "Found", "Meteoritical Bulletin id": finite(column(row, "id"))}))
    return collect(features)


def _mass(grams):
    if not grams:
        return ""
    return f"{grams / 1000:,.1f} kg" if grams >= 1000 else f"{grams:,.0f} g"


async def meteorites(client, *_):
    note = "Meteorites seen falling, and finds of 1 kg or more, from The Meteoritical Society's table as NASA published it."
    if METEORITE_COPY.is_file():
        text = await asyncio.to_thread(lambda: gzip.decompress(METEORITE_COPY.read_bytes()).decode("utf-8", errors="replace"))
        features = await asyncio.to_thread(meteorite_features, text)
        if features:
            return features, note
    error = FeedError("The meteorite table did not answer.")
    for url in METEORITE_SOURCES:
        try:
            features = await asyncio.to_thread(meteorite_features, await read_text(client, url, max_bytes=20_000_000))
        except (httpx.HTTPError, FeedError, ValueError) as problem:
            error = problem
            continue
        if features:
            return features, note
        error = FeedError("The meteorite table was empty.")
    raise error


# --- Pleiades: the ancient world ---------------------------------------------------------------------------------------
PLEIADES = "https://atlantides.org/downloads/pleiades/dumps/pleiades-places-latest.csv.gz"


def pleiades_places(text):
    """Pleiades places as compact tuples (lat, lon, title, types, path, periods, description)."""
    places = []
    for row in table(text):
        lat, lon = finite(column(row, "reprLat")), finite(column(row, "reprLong"))
        title = column(row, "title")
        if lat is None or lon is None or not title:
            continue
        path = str(column(row, "path", "uid") or "")
        path = path if re.fullmatch(r"/?places/\d+", path) else ""
        places.append((lat, lon, title, column(row, "featureTypes") or "", path, column(row, "timePeriodsKeys", "timePeriods") or "",
                       str(column(row, "description") or "")[:300]))
    return places


async def _pleiades(client):
    async def load():
        places = await asyncio.to_thread(pleiades_places, await read_text(client, PLEIADES, max_bytes=60_000_000))
        if not places:
            raise FeedError("The Pleiades table had no located places.")
        return places
    return await client.cached(("pleiades-table",), 7 * 86400, load)


async def ancient_places(client, lat, lon):
    places = await _pleiades(client)
    near = nearest(places, lat, lon, 250, 1500)
    features = []
    for place in near:
        p_lat, p_lon, title, types, path, periods, description = place
        kind = types.split(",")[0].strip().replace("-", " ") if types else "place"
        features.append(point(p_lon, p_lat, title, f"{kind.capitalize()} · {distance_km(lat, lon, p_lat, p_lon):.0f} km away",
            url=f"https://pleiades.stoa.org/{path.lstrip('/')}" if path else "https://pleiades.stoa.org/", _tint="#e9c46a",
            **{"Kind": types.replace(",", ", ") or None, "Periods": periods.replace(",", ", ")[:200] or None, "About": description or None}))
    return collect(features), "Ancient places within 250 km from Pleiades (CC BY 3.0), the gazetteer of the Greek and Roman world."


# --- Glottolog: the world's languages ----------------------------------------------------------------------------------
GLOTTOLOG = "https://zenodo.org/records/24104033/files/languages_and_dialects_geo.csv?download=1"
MACRO_COLORS = {"Africa": "#ffa94d", "Australia": "#ff8787", "Eurasia": "#74c0fc", "North America": "#69db7c",
                "Papunesia": "#da77f2", "South America": "#ffd43b"}


def language_features(text):
    features = []
    for row in table(text):
        if str(column(row, "level") or "").lower() != "language":
            continue
        code = column(row, "glottocode") or ""
        area = column(row, "macroarea") or ""
        features.append(point(column(row, "longitude"), column(row, "latitude"), column(row, "name") or code, area,
            url=f"https://glottolog.org/resource/languoid/id/{code}" if re.fullmatch(r"[a-z0-9]{8}", code) else "https://glottolog.org/",
            _tint=MACRO_COLORS.get(area, "#dee2e6"), **{"Glottocode": code or None, "ISO 639-3": column(row, "isocodes"), "Macroarea": area or None}))
    return collect(features)


async def languages(client, *_):
    features = await asyncio.to_thread(language_features, await read_text(client, GLOTTOLOG, max_bytes=20_000_000))
    if not features:
        raise FeedError("The Glottolog table had no languages.")
    return features, "Where the world's languages are spoken, one point per language, from Glottolog 5.4 (CC BY 4.0)."


# --- Globe at Night: how dark the sky is -----------------------------------------------------------------------------------
GLOBE_AT_NIGHT = "https://globeatnight.org/documents/1190/GaN2025.csv"


def sky_darkness(text):
    features = []
    for row in table(text):
        magnitude = finite(column(row, "LimitingMag", "Limiting Mag"))
        sqm = finite(column(row, "SQMReading", "SQM Reading"))
        if magnitude is None or magnitude <= 0:
            if sqm is None or sqm <= 0:
                continue
        darkness = magnitude if magnitude and magnitude > 0 else None
        # Blues for dark skies, yellow to orange for bright ones: a near-black dot would vanish on the night globe.
        tint = "#5c7cfa" if (darkness or 0) >= 6 else "#91a7ff" if (darkness or 0) >= 4 else "#ffd43b" if (darkness or 0) >= 2 else "#ff922b"
        features.append(point(column(row, "Longitude"), column(row, "Latitude"),
            f"Faintest stars: magnitude {darkness:g}" if darkness else f"Sky brightness {sqm:g} mag/arcsec²",
            " · ".join(part for part in (column(row, "UTDate", "LocalDate"), column(row, "Country")) if part),
            url="https://globeatnight.org/maps-data/", _tint=tint,
            **{"Faintest star magnitude": darkness, "Sky meter (mag/arcsec²)": sqm if sqm and sqm > 0 else None,
               "Cloud cover": column(row, "CloudCover", "Cloud Cover"), "Constellation": column(row, "Constellation"),
               "Date (UTC)": column(row, "UTDate", "LocalDate")}))
    return collect(features)


async def night_sky(client, *_):
    features = await asyncio.to_thread(sky_darkness, await read_text(client, GLOBE_AT_NIGHT, max_bytes=30_000_000, encoding="utf-8-sig"))
    if not features:
        raise FeedError("The Globe at Night file had no observations.")
    return features, "2025 citizen observations of how many stars can be seen, from Globe at Night (NOIRLab, CC BY 4.0). Blue points mark dark skies; yellow and orange mark skies brightened by light pollution."
