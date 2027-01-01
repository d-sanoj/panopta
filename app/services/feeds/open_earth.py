"""Keyless Earth observations served through the ordinary cached layer API."""

import asyncio
import csv
import json
from datetime import UTC, datetime, timedelta
from operator import itemgetter

from app.services.feeds.datasets import read_text, wrap_longitude
from app.services.feeds.geo import collect, finite, json_data, point, shape
from app.services.feeds.http import FeedError

GVP = "https://webservices.volcano.si.edu/geoserver/GVP-VOTW/ows"
GVP_CREDIT = "https://doi.org/10.5479/si.GVP.VOTW5-2026.5.4"
# NASA's landslide reports (the Global Landslide Catalog, 2007-2016, and newer Landslide Reporter submissions) are now
# served only through the COOLR map service; the old data.nasa.gov CSV export is gone. One query per view.
LANDSLIDES = "https://gis.earthdata.nasa.gov/portal/rest/services/Landslides/COOLR_Reports_Points/FeatureServer/0/query"
LANDSLIDE_FIELDS = ("event_title,event_date,country_name,source_link,landslide_category,landslide_trigger,landslide_size,"
                    "location_accuracy,fatality_count,event_import_source")
TSUNAMIS = "https://www.ngdc.noaa.gov/hazel/hazard-service/api/v1/tsunamis/events"
UHSLC = "https://uhslc.soest.hawaii.edu/erddap/tabledap/global_daily_rqds.json"
GHCN = "https://www.ncei.noaa.gov/pub/data/ghcn/daily"
CO2 = "https://gml.noaa.gov/webdata/ccgg/trends/co2/co2_mm_mlo.csv"
NAPTAN = "https://naptan.api.dft.gov.uk/v1/access-nodes"
GBIF = "https://api.gbif.org/v1/occurrence/search"


async def volcanoes(client, *_):
    body = await client.read(GVP, {
        "service": "WFS", "version": "1.0.0", "request": "GetFeature",
        "typeName": "GVP-VOTW:Smithsonian_VOTW_Holocene_Volcanoes", "outputFormat": "application/json",
        "maxFeatures": 2500,
    }, headers={"User-Agent": "Panopta/0.1"})
    data = await asyncio.to_thread(json.loads, body)
    if not isinstance(data.get("features"), list):
        raise FeedError("Smithsonian did not return its volcano catalog.")
    features = []
    for row in data["features"]:
        p = row["properties"]
        features.append(shape(row["geometry"], p["Volcano_Name"], p.get("Country"),
            url=f"https://volcano.si.edu/volcano.cfm?vn={p['Volcano_Number']}",
            **{"Volcano type": p.get("Primary_Volcano_Type"), "Last known eruption year": p.get("Last_Eruption_Year"),
               "Summit elevation (m)": p.get("Elevation")}))
    return collect(features), "Smithsonian Global Volcanism Program Holocene catalog. Historical records, not active alerts."


def landslide_features(data):
    """NASA COOLR landslide reports (GeoJSON from the map service) as points, newest first."""
    rows = data.get("features") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        raise FeedError("NASA's landslide service did not return GeoJSON.")
    features = []
    for row in rows:
        coordinates = (row.get("geometry") or {}).get("coordinates") or [None, None]
        p = row.get("properties") or {}
        when = p.get("event_date")
        date = datetime.fromtimestamp(when / 1000, UTC).strftime("%Y-%m-%d") if isinstance(when, (int, float)) else None
        catalog = "NASA Global Landslide Catalog" if str(p.get("event_import_source") or "").upper() == "GLC" else "Landslide Reporter"
        features.append(point(coordinates[0], coordinates[1], p.get("event_title") or "Landslide",
            " · ".join(part for part in (p.get("country_name"), date) if part),
            url=p.get("source_link"), **{"Event time": date, "Category": p.get("landslide_category"),
                "Trigger": p.get("landslide_trigger"), "Size": p.get("landslide_size"),
                "Location accuracy": p.get("location_accuracy"), "Fatalities": finite(p.get("fatality_count")),
                "Catalog": catalog}))
    return collect(features)


async def landslides(client, latitude, longitude):
    south, north = max(-90, latitude - 6), min(90, latitude + 6)
    west, east = max(-180, longitude - 8), min(180, longitude + 8)
    data = await json_data(client, LANDSLIDES, {
        "where": "1=1", "geometry": f"{west},{south},{east},{north}", "geometryType": "esriGeometryEnvelope",
        "inSR": 4326, "spatialRel": "esriSpatialRelIntersects", "outFields": LANDSLIDE_FIELDS, "outSR": 4326,
        "orderByFields": "event_date DESC", "resultRecordCount": 2000, "f": "geojson",
    })
    features = landslide_features(data)
    note = "Up to 2,000 of the newest nearby landslide reports from NASA's Global Landslide Catalog (2007 to 2016) and Landslide Reporter."
    return features, note + " Cite Kirschbaum et al. 2010 and Stanley & Kirschbaum 2016 for catalog records."


async def historical_tsunamis(client, *_):
    data = await json_data(client, TSUNAMIS, {"minYear": 1900})
    if not isinstance(data.get("items"), list):
        raise FeedError("NOAA did not return its tsunami event catalog.")
    features = []
    rows = data["items"]
    total = min(data.get("totalPages", 1), 15)
    for first in range(2, total + 1, 3):
        pages = await asyncio.gather(*(json_data(client, TSUNAMIS, {"minYear": 1900, "page": page})
            for page in range(first, min(total + 1, first + 3))))
        for page in pages:
            rows.extend(page["items"])
    for row in rows:
        if (row.get("year") or 0) < 1900:
            continue
        date = "-".join(str(row[key]).zfill(2) for key in ("year", "month", "day") if row.get(key))
        features.append(point(row.get("longitude"), row.get("latitude"), row.get("locationName"), date,
            url=f"https://www.ngdc.noaa.gov/hazel/view/hazards/tsunami/event-more-info/{row['id']}",
            **{"Event time": date, "Country": row.get("country"), "Earthquake magnitude": row.get("eqMagnitude"),
               "Maximum reported water height (m)": row.get("maxWaterHeight"), "Run-up records": row.get("numRunups")}))
    return collect(features), "Historical tsunami origins since 1900. Select an event for NOAA's observations and run-up records."


async def world_tide_gauges(client, *_):
    query = "uhslc_id,latitude,longitude&distinct()"
    data = await json_data(client, f"{UHSLC}?{query}")
    features = []
    seen = set()
    for station, lat, lon in data["table"]["rows"]:
        if station in seen or finite(lon) is None:
            continue
        seen.add(station)
        features.append(point(wrap_longitude(lon), lat, f"Sea-level gauge {station}", "UHSLC research-quality archive",
            url=f"https://uhslc.soest.hawaii.edu/stations/?stn={int(station):03d}", **{"Station ID": station}))
    return collect(features), "International stations with research-quality sea-level records. Open a station for its time series."


def nearest_weather_records(text, latitude, longitude):
    candidates = []
    for line in text.splitlines():
        lat, lon = finite(line[12:20]), finite(line[21:30])
        if lat is None or lon is None or abs(lat - latitude) > 2 or abs(wrap_longitude(lon - longitude)) > 3:
            continue
        distance = (lat - latitude) ** 2 + wrap_longitude(lon - longitude) ** 2
        candidates.append((distance, lat, lon, line))
    return sorted(candidates, key=itemgetter(0))[:100]


async def weather_records(client, latitude, longitude):
    text = await client.cached(("ghcn-stations",), 86400,
        lambda: read_text(client, f"{GHCN}/ghcnd-stations.txt", max_bytes=20_000_000))
    rows = await asyncio.to_thread(nearest_weather_records, text, latitude, longitude)
    return collect(point(lon, lat, line[41:71].strip(), "NOAA GHCN daily archive",
        url=f"{GHCN}/by_station/{line[:11]}.csv.gz",
        **{"Station ID": line[:11], "Elevation (m)": finite(line[31:37])})
        for _, lat, lon, line in rows), "Up to 100 nearby climate stations. Station links download their daily historical observations."


async def atmospheric_co2(client, *_):
    text = await read_text(client, CO2)
    lines = (line for line in text.splitlines() if line and not line.startswith("#"))
    rows = [r for r in csv.DictReader(lines) if (finite(r.get("average")) or 0) > 0]
    if not rows:
        raise FeedError("NOAA's Mauna Loa carbon dioxide series was empty.")
    latest = rows[-1]
    return [point(-155.576, 19.536, "Mauna Loa atmospheric CO₂", f"{float(latest['average']):.2f} ppm",
        url="https://gml.noaa.gov/ccgg/trends/data.html",
        **{"Latest monthly mean (ppm)": finite(latest["average"]), "Month": f"{latest['year']}-{int(latest['month']):02d}",
           "Deseasonalized (ppm)": finite(latest.get("deseasonalized")), "Full CSV": CO2})],         "NOAA's monthly mean carbon dioxide series at Mauna Loa. The card links to the complete archive."


async def gbif_occurrences(client, latitude, longitude):
    if abs(latitude) > 89.5:
        return [], "Move away from the pole to search nearby GBIF observations."
    west, east = wrap_longitude(longitude - 0.35), wrap_longitude(longitude + 0.35)
    boxes = [(west, east)] if west < east else [(west, 180), (-180, east)]
    since = (datetime.now(UTC) - timedelta(days=365 * 5)).date()
    results = await asyncio.gather(*(json_data(client, GBIF, {
        "hasCoordinate": "true", "hasGeospatialIssue": "false", "license": ["CC0_1_0", "CC_BY_4_0"],
        "decimalLatitude": f"{latitude - .35},{latitude + .35}",
        "decimalLongitude": f"{left},{right}", "eventDate": f"{since},{datetime.now(UTC).date()}", "limit": 100,
    }) for left, right in boxes))
    features = []
    for result in results:
        for row in result["results"]:
            license_url = str(row.get("license") or "").replace("http://", "https://", 1)
            if not license_url.startswith(("https://creativecommons.org/publicdomain/zero/1.0/",
                                           "https://creativecommons.org/licenses/by/4.0/")):
                continue
            features.append(point(row.get("decimalLongitude"), row.get("decimalLatitude"), row.get("species") or row.get("scientificName"),
                row.get("basisOfRecord", "").replace("_", " ").title(), url=f"https://www.gbif.org/occurrence/{row['key']}",
                **{"Observation time": row.get("eventDate"), "Dataset": row.get("datasetName") or row.get("datasetKey"),
                   "Rights holder": row.get("rightsHolder"), "Recorded by": row.get("recordedBy"), "License": license_url}))
    return collect(features), "Nearby GBIF records from the last five years. Original records carry their own credits and license."


async def british_stops(client, *_):
    # NaPTAN's Rail, Metro, Tram and Underground authorities avoid a national download of every bus stop.
    text = await read_text(client, NAPTAN, {"atcoAreaCodes": "910,920,940", "dataFormat": "csv"})
    rows = csv.DictReader(text.splitlines())
    features = collect(point(row["Longitude"], row["Latitude"], row["CommonName"], row.get("LocalityName"),
        url="https://naptan.dft.gov.uk/",
        **{"Stop type": {"RLY": "Rail station", "MET": "Metro or tram station", "FER": "Ferry terminal"}.get(row.get("StopType"), row.get("StopType")),
           "ATCO code": row["ATCOCode"], "Street": row.get("Street")})
        for row in rows if row.get("Status") == "active" and row.get("StopType") in {"RLY", "MET", "FER"})
    if not features:
        raise FeedError("DfT NaPTAN did not return railway, metro or ferry stops.")
    return features, "Great Britain transport access points from DfT NaPTAN (Open Government Licence)."


PLATE_MODEL = "https://raw.githubusercontent.com/fraxen/tectonicplates/master/GeoJSON/PB2002_boundaries.json"
NATURAL_EARTH = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson"
SNCF = "https://ressources.data.sncf.com/api/explore/v2.1/catalog/datasets/liste-des-gares/exports/json"


async def tectonic_boundaries(client, *_):
    data = await json_data(client, PLATE_MODEL)
    features = []
    for row in data["features"]:
        p = row["properties"]
        features.append(shape(row["geometry"], f"Plate boundary {p['Name']}", p.get("Type") or "PB2002",
            url="https://doi.org/10.1029/2001GC000252",
            **{"Plates": f"{p['PlateA']} – {p['PlateB']}", "Source study": p.get("Source")}))
    return collect(features), "Plate boundaries from the Peter Bird PB2002 model, adapted by Hugo Ahlenius and csterling (ODC-By)."


async def rivers_and_lakes(client, *_):
    data = await asyncio.gather(*(json_data(client, f"{NATURAL_EARTH}/{name}.geojson")
        for name in ("ne_50m_rivers_lake_centerlines", "ne_50m_lakes")))
    features = []
    for layer in data:
        for row in layer["features"]:
            p = row["properties"]
            features.append(shape(row["geometry"], p.get("name") or p.get("featurecla") or "Inland water",
                p.get("featurecla"), url="https://www.naturalearthdata.com/",
                **{"Classification": p.get("featurecla")}))
    return collect(features), "Generalized river centerlines and lakes at Natural Earth's 1:50 million scale."


async def french_stations(client, *_):
    rows = await json_data(client, SNCF,
        {"select": "code_uic,libelle,voyageurs,commune,departemen,geo_point_2d", "where": "voyageurs = 'O'"})
    if not isinstance(rows, list):
        raise FeedError("SNCF did not return its station export.")
    features = []
    seen = set()
    for row in rows:
        code = row.get("code_uic")
        g = row.get("geo_point_2d") or {}
        feature = point(g.get("lon"), g.get("lat"), row.get("libelle"), row.get("commune"),
            url="https://transport.data.gouv.fr/datasets/horaires-sncf",
            **{"UIC code": code, "Department": row.get("departemen")})
        if feature and code not in seen:
            seen.add(code)
            features.append(feature)
    return features, "SNCF passenger stations. The source link includes public route timetables and schedule feeds."


async def power_network(client, latitude, longitude):
    from app.services.feeds.world import box, osm_feature, overpass

    area = box(latitude, longitude, .045)
    data = await overpass(client, f'[out:json][timeout:12];way["power"="line"]({area});out geom({area}) 160;'
        f'nwr["power"="substation"]({area});out center 60;')
    features = []
    for row in data["elements"]:
        tags = row.get("tags") or {}
        if tags.get("power") == "substation":
            features.append(osm_feature(row, "Electrical substation", "OpenStreetMap", Voltage=tags.get("voltage")))
            continue
        parts, chunk = [], []
        for p in row.get("geometry") or []:
            if p and finite(p.get("lon")) is not None and finite(p.get("lat")) is not None:
                chunk.append([p["lon"], p["lat"]])
            else:
                if len(chunk) >= 2:
                    parts.append(chunk)
                chunk = []
        if len(chunk) >= 2:
            parts.append(chunk)
        features.append(shape({"type": "MultiLineString", "coordinates": parts},
            tags.get("name") or "Electricity transmission line", tags.get("operator"),
            url=f"https://www.openstreetmap.org/way/{row['id']}", Voltage=tags.get("voltage"), Circuits=tags.get("circuits")))
    return collect(features), "Public OpenStreetMap transmission lines and substations near the map center."
