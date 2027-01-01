"""Bounded, keyless station inventories and on-demand observations."""

import asyncio
import csv
import json
import re
from datetime import UTC, datetime, timedelta
from io import StringIO
from urllib.parse import quote, urlencode, urlsplit

import httpx

from app.services.feeds import noncommercial
from app.services.feeds.datasets import iso, parse_time, read_text, summarize_series
from app.services.feeds.geo import card, collect, finite, json_data, point, shape
from app.services.feeds.http import FeedError

NWPS = "https://api.water.noaa.gov/nwps/v1/gauges"
GEOMET = "https://api.weather.gc.ca/collections"
EARTHSCOPE = "https://service.iris.edu/fdsnws"
IRAIL = "https://api.irail.be/v1"
FINTRAFFIC = "https://meri.digitraffic.fi/api/port-call/v2"
DIGITRAFFIC_HEADERS = {"Accept": "application/json", "Accept-Encoding": "gzip", "Digitraffic-User": "Panopta/0.1"}
QUAKES = "https://earthquake.usgs.gov/fdsnws/event/1/query"
GEOMAG = "https://geomag.usgs.gov/ws/data/"
WATER_QUALITY = "https://waterqualitydata.us/data"
DRIFTERS = "https://erddap.ldl.ucsd.edu/erddap/tabledap/GDP_GtsDrifterData"
DRAP = "https://services.swpc.noaa.gov/text/drap_global_frequencies.txt"
NAS = "https://nas.er.usgs.gov/api/v2/occurrence/search"


def bounds(lat, lon, half=1):
    return [max(-180, lon - half), max(-90, lat - half), min(180, lon + half), min(90, lat + half)]


def bbox(lat, lon, half=1):
    return ",".join(f"{coord:.3f}" for coord in bounds(lat, lon, half))


def latest(rows, field="time"):
    return sorted((row for row in rows if parse_time(row.get(field))), key=lambda row: parse_time(row[field]), reverse=True)


async def belgian_trains(client, *_):
    data = await json_data(client, f"{IRAIL}/stations", {"format": "json", "lang": "en"})
    result = []
    for row in data["station"]:
        sid = str(row.get("id", "")).rsplit(".", 1)[-1]
        if re.fullmatch(r"\d{9}", sid):
            result.append(point(row.get("locationX"), row.get("locationY"), row.get("name"), "Belgian rail station",
                url=f"https://irail.be/stations/NMBS/{sid}", **card("rail", sid)))
    return collect(result), "Open any station for current departure times, platforms, and delays from iRail."


async def finnish_ports(client, *_):
    payload = json.loads(await client.read(f"{FINTRAFFIC}/ports", headers=DIGITRAFFIC_HEADERS, max_bytes=8_000_000))
    features = []
    for row in payload["ssnLocations"]["features"]:
        attrs = row["properties"]
        locode = attrs.get("locode") or ""
        if not re.fullmatch(r"FI[A-Z0-9]{3}", locode):
            continue
        features.append(shape(row.get("geometry"), attrs.get("locationName") or locode, "Fintraffic port calls",
            url="https://www.digitraffic.fi/en/marine-traffic/", **{"UN/LOCODE": locode, **card("port", locode)}))
    return collect(features), "Finnish ports from Fintraffic. Select a port to request its published visits."


async def canada_air_quality(client, *_):
    data = await json_data(client, f"{GEOMET}/aqhi-observations-realtime/items", {"latest": "true", "limit": 500, "f": "json"})
    result = []
    seen = set()
    for row in sorted(data["features"], key=lambda row: str(row["properties"].get("observation_datetime") or ""), reverse=True):
        p = row["properties"]
        station, value = p.get("location_id"), finite(p.get("aqhi"))
        if not station or station in seen or value is None:
            continue
        seen.add(station)
        tint = "#a8d96c" if value <= 3 else "#ffc45d" if value <= 6 else "#f88466" if value <= 10 else "#d381e9"
        result.append(shape(row.get("geometry"), p.get("location_name_en"), f"AQHI {value:.1f}",
            url=f"{GEOMET}/aqhi-observations-realtime?f=html", _tint=tint,
            **{"Air Quality Health Index": value, "Observation time": p.get("observation_datetime")}))
    return collect(result), "Latest Canadian Air Quality Health Index observations. Check each station's timestamp."


async def canada_hydrometric(client, lat, lon):
    data = await json_data(client, f"{GEOMET}/hydrometric-stations/items",
        {"bbox": bbox(lat, lon, 2), "REAL_TIME": 1, "limit": 160, "f": "json"})
    found = []
    for row in data["features"]:
        p = row["properties"]
        sid = p.get("STATION_NUMBER") or ""
        if not re.fullmatch(r"[A-Z0-9]{7}", sid):
            continue
        found.append(shape(row.get("geometry"), p.get("STATION_NAME"), p.get("PROV_TERR_STATE_LOC"),
            url=f"https://wateroffice.ec.gc.ca/report/real_time_e.html?stn={sid}",
            **{"Station": sid, **card("canada-water", sid)}))
    return collect(found), "Nearby real-time hydrometric stations. Select a gauge for observed water level and discharge."


async def river_forecasts(client, lat, lon):
    box = dict(zip(("bbox.xmin", "bbox.ymin", "bbox.xmax", "bbox.ymax"), bounds(lat, lon, 2), strict=True))
    data = await json_data(client, NWPS, {**box, "srid": 4326})
    rows = data.get("gauges")
    if not isinstance(rows, list):
        raise FeedError("NOAA did not return a valid gauge inventory.")
    found = []
    for row in rows[:180]:
        sid = row.get("lid") or ""
        x, y = finite(row.get("longitude")), finite(row.get("latitude"))
        if not re.fullmatch(r"[A-Z0-9]{3,8}", sid) or x is None or y is None or not (box["bbox.xmin"] <= x <= box["bbox.xmax"] and box["bbox.ymin"] <= y <= box["bbox.ymax"]):
            continue
        status = row.get("status") or {}
        forecast = status.get("forecast") or {}
        observed = status.get("observed") or {}
        found.append(point(x, y, row.get("name") or sid, "NOAA river gauge",
            url=f"https://water.noaa.gov/gauges/{sid}",
            **{"Gauge": sid, "Observed category": observed.get("floodCategory"),
               "Forecast category": forecast.get("floodCategory"), **card("river", sid)}))
    return collect(found), "Nearby NOAA gauges. Some locations have observations only. Open a gauge for the latest available trace."


async def water_quality(client, lat, lon):
    text = await read_text(client, f"{WATER_QUALITY}/Station/search", {
        "bBox": bbox(lat, lon, .25), "mimeType": "csv", "zip": "no", "characteristicType": "Nutrient",
    }, max_bytes=3_000_000, timeout=30)  # the Water Quality Portal's station search often takes 10 to 20 s
    result = []
    for row in csv.DictReader(StringIO(text)):
        sid = row.get("MonitoringLocationIdentifier") or ""
        if not sid:
            continue
        result.append(point(row.get("LongitudeMeasure"), row.get("LatitudeMeasure"),
            row.get("MonitoringLocationName") or sid, row.get("MonitoringLocationTypeName"),
            url=f"{WATER_QUALITY}/Result/search?{urlencode({'siteid': sid, 'characteristicType': 'Nutrient', 'mimeType': 'csv', 'zip': 'yes'})}",
            **{"Sample station": sid, "Provider": row.get("OrganizationFormalName")}))
        if len(result) >= 180:
            break
    return collect(result), "Nearby sites with reported nutrient sampling. The source link downloads observations, which may be historical."


async def seismic_stations(client, *_):
    since = (datetime.now(UTC) - timedelta(days=45)).date()
    text = await read_text(client, f"{EARTHSCOPE}/station/1/query", {
        "net": "IU,II", "cha": "BHZ", "level": "channel", "format": "text", "endafter": since.isoformat(),
    }, max_bytes=400_000)
    features = {}
    for line in text.splitlines():
        fields = line.split("|")
        if line.startswith("#") or len(fields) < 7:
            continue
        net, sta, loc, channel, lat, lon, elevation = fields[:7]
        key = f"{net}.{sta}.{loc or '--'}.{channel}"
        features.setdefault(f"{net}.{sta}", point(lon, lat, f"{net}.{sta}", "EarthScope • broadband seismometer",
            url="https://service.iris.edu/fdsnws/dataselect/1/", **{"Channel": channel, "Elevation (m)": finite(elevation),
                **card("waveform", key)}))
    return collect(features.values()), "Open EarthScope IU and II broadband stations. Open one to download recent recorded motion."


MAGNETIC = (
    ("BOU", -105.237, 40.137, "Boulder"), ("FRD", -77.373, 38.205, "Fredericksburg"),
    ("FRN", -119.718, 37.091, "Fresno"), ("HON", -158.000, 21.316, "Honolulu"),
    ("CMO", -147.862, 64.874, "College"), ("SIT", -135.327, 57.058, "Sitka"),
    ("SJG", -66.150, 18.113, "San Juan"), ("GUA", 144.869, 13.589, "Guam"),
    ("BRW", -156.622, 71.322, "Barrow"),
)


async def geomagnetic_stations(client, *_):
    return collect(point(lon, lat, name, "USGS magnetic observatory",
        url="https://www.usgs.gov/tools/web-service-geomagnetism-data", **{"IAGA code": code, **card("geomagnetic", code)})
        for code, lon, lat, name in MAGNETIC), "Select an observatory for its recent horizontal magnetic field measurements."


async def radio_absorption(client, *_):
    text = await read_text(client, DRAP, max_bytes=250_000)
    lines = text.splitlines()
    moment = next((row.partition(":")[2].strip() for row in lines if "Product Valid At" in row), "")
    lons = next((line.lstrip("#").split() for line in lines if line.lstrip("# ").startswith("-178 ")), [])
    result = []
    for row in lines:
        north, marker, values = row.partition("|")
        lat = finite(north)
        if not marker or lat is None:
            continue
        for col, (x, freq) in enumerate(zip(lons, values.split())):
            value = finite(freq) or 0
            if col % 2 or value < 1:
                continue
            tint = "#ffe686" if value < 5 else "#ff9a51" if value < 15 else "#ff613d"
            result.append(point(x, lat, "D-region radio absorption", f"{value:g} MHz",
                url="https://www.spaceweather.gov/products/d-region-absorption-predictions-d-rap", _tint=tint,
                **{"Modeled frequency (MHz)": value, "Model valid": moment}))
    if not lons:
        raise FeedError("NOAA D-RAP did not return the predicted grid.")
    return collect(result), "Sampled NOAA model frequencies for HF radio absorption. No points means none met the display threshold."


async def ocean_drifters(client, lat, lon):
    west, south, east, north = bounds(lat, lon, 5)
    query = ("platform_code,time,latitude,longitude,sst&time>=now-3days"
        f"&latitude>={south:.3f}&latitude<={north:.3f}&longitude>={west:.3f}&longitude<={east:.3f}"
        '&orderByMax("platform_code,time")')
    try:
        data = await json_data(client, f"{DRIFTERS}.json?{quote(query, safe=',=&')}")
    except httpx.HTTPStatusError as error:
        if error.response.status_code == 404:
            return [], "No drifter fixes reported in this area over the last three days."
        raise
    features = [
        point(x, y, f"Ocean drifter {identifier}", "NOAA Global Drifter Program",
            url=f"{DRIFTERS}.html",
            **{"Platform ID": identifier, "Observation time": timestamp, "Sea temperature (°C)": finite(sst),
               **card("drifter", str(identifier))})
        for identifier, timestamp, y, x, sst in data["table"]["rows"][:220]
    ]
    return collect(features), "Latest reported ocean drifter positions near the view. Open a drifter for its recent track."


async def invasive_aquatic(client, lat, lon):
    # The API accepts a species/state query, not a geographic nationwide dump. Limit the feed to the
    # region's broadly reported zebra mussel and spatially filter the returned observations.
    try:
        data = await client.cached(("nas-zebra-mussel",), 86400,
            lambda: json_data(client, NAS, {"genus": "Dreissena", "species": "polymorpha", "limit": 800}))
    except httpx.HTTPError as error:
        raise FeedError("The USGS aquatic occurrence service did not answer.") from error
    rows = data.get("results") or data.get("data") if isinstance(data, dict) else data
    if not isinstance(rows, list):
        raise FeedError("The USGS aquatic occurrence service did not return a list.")
    west, south, east, north = bounds(lat, lon, 6)
    result = []
    for row in rows:
        x, y = finite(row.get("decimalLongitude")), finite(row.get("decimalLatitude"))
        if x is not None and y is not None and west <= x <= east and south <= y <= north:
            result.append(point(x, y, "Zebra mussel report", row.get("locality"),
                url="https://nas.er.usgs.gov/queries/factsheet.aspx?speciesid=5",
                **{"Report year": row.get("year"), "Status": row.get("status")}))
    return collect(result[:220]), "A sample of USGS zebra mussel occurrence records. Reporting coverage varies."


def waveform_series(payload):
    from pymseed import MS3TraceList

    rows = []
    with MS3TraceList.from_buffer(payload, unpack_data=True) as traces:
        for ident in traces.sourceids():
            for segment in traces.get_traceid(ident):
                if segment.samprate <= 0:
                    continue
                samples = segment.datasamples
                step = max(1, (len(samples) + 69) // 70)
                for start in range(0, len(samples), step):
                    samples_in_bin = samples[start:start + step]
                    lo = min(range(len(samples_in_bin)), key=samples_in_bin.__getitem__)
                    hi = max(range(len(samples_in_bin)), key=samples_in_bin.__getitem__)
                    for offset in sorted({lo, hi}):
                        when = segment.starttime_seconds + (start + offset) / segment.samprate
                        rows.append((datetime.fromtimestamp(when, UTC).isoformat(), samples_in_bin[offset]))
    return rows


async def detail(client, provider, identifier):
    if provider == "rail":
        data = await json_data(client, f"{IRAIL}/liveboard", {"id": identifier, "format": "json", "lang": "en"})
        rows = []
        for row in (data.get("departures") or {}).get("departure", [])[:14]:
            raw = finite(row.get("time"))
            time = datetime.fromtimestamp(raw, UTC).strftime("%H:%M UTC") if raw and 0 < raw < 4e9 else "—"
            delay = round((finite(row.get("delay")) or 0) / 60)
            rows.append([row.get("station") or "Destination unavailable", time,
                str(row.get("platform") or "—"), "Cancelled" if str(row.get("canceled")) == "1" else f"+{delay} min" if delay > 0 else "On time"])
        return {"columns": ["Destination", "Scheduled", "Platform", "Status"], "rows": rows,
                "note": "Next published departures. Times are UTC."}
    if provider == "port":
        rows = json.loads(await client.read(f"{FINTRAFFIC}/visits", {"portOfCall": identifier},
            headers=DIGITRAFFIC_HEADERS, max_bytes=8_000_000))
        now = datetime.now(UTC) - timedelta(days=1)
        upcoming = [r for r in rows if r.get("status") not in {"Departed", "Cancelled"} and
                    (parse_time(r.get("eta")) or datetime.min.replace(tzinfo=UTC)) >= now]
        recent = sorted(upcoming, key=lambda r: parse_time(r["eta"]))[:14]
        return {"columns": ["Vessel", "Arrival (UTC)", "Departure (UTC)", "Reported status"],
                "rows": [[r.get("vesselName") or r.get("vesselId"), (r.get("ata") or r.get("eta") or "")[:16].replace("T", " "),
                          (r.get("atd") or r.get("etd") or "")[:16].replace("T", " "), r.get("status")] for r in recent],
                "note": "Scheduled and reported times supplied by Fintraffic."}
    if provider == "canada-water":
        d = await json_data(client, f"{GEOMET}/hydrometric-realtime/items",
            {"STATION_NUMBER": identifier, "sortby": "-DATETIME", "limit": 72, "f": "json"})
        rows = [r["properties"] for r in d["features"]]
        return {"series": [
            summarize_series("Observed water level", "m", ((r.get("DATETIME"), r.get("LEVEL")) for r in rows)),
            summarize_series("Observed discharge", "m³/s", ((r.get("DATETIME"), r.get("DISCHARGE")) for r in rows)),
        ], "note": "Provisional station observations from Environment and Climate Change Canada."}
    if provider == "river":
        products = await asyncio.gather(*(json_data(client, f"{NWPS}/{identifier}/stageflow/{name}")
            for name in ("observed", "forecast")), return_exceptions=True)
        series = []
        for name, p in zip(("Observed", "Forecast"), products, strict=True):
            if not isinstance(p, dict):
                continue
            series.append(summarize_series(f"{name} {p.get('primaryName') or 'river level'}",
                p.get("primaryUnits") or "", ((r.get("validTime"), r.get("primary")) for r in p.get("data") or [])))
        return {"series": series, "note": "Forecasts are shown where NOAA publishes them for this gauge."}
    if provider == "geomagnetic":
        now = datetime.now(UTC)
        d = await json_data(client, GEOMAG, {"format": "json", "id": identifier, "elements": "H",
            "starttime": iso(now - timedelta(hours=2)), "endtime": iso(now), "sampling_period": 60})
        value = next((v for v in d.get("values", []) if v.get("id") == "H"), {})
        return {"series": [summarize_series("Horizontal component", "nT", zip(d.get("times") or [], value.get("values") or []))],
                "note": "USGS provisional measurements. A missing trace is possible if that station is offline."}
    if provider == "waveform":
        net, sta, loc, channel = identifier.split(".")
        end = datetime.now(UTC).replace(second=0, microsecond=0) - timedelta(hours=2)
        start = end - timedelta(minutes=2)
        query = urlencode({"net": net, "sta": sta, "loc": loc, "cha": channel, "starttime": iso(start), "endtime": iso(end)})
        url = f"{EARTHSCOPE}/dataselect/1/query?{query}"
        try:
            payload = await client.read(url, max_bytes=1_000_000)
            trace = await asyncio.to_thread(waveform_series, payload) if payload else []
        except (httpx.HTTPError, ValueError, RuntimeError) as error:
            raise FeedError("EarthScope did not return a readable waveform for this interval.") from error
        return {"series": [summarize_series("Vertical ground motion", "counts", trace)],
                "note": "Two minutes of EarthScope data, delayed two hours to allow telemetry to arrive. Raw instrument counts.",
                "url": url, "link_label": "Download miniSEED waveform"}
    if provider == "drifter":
        query = f'time,latitude,longitude,sst&platform_code={identifier}&time>=now-4days&orderBy("time")'
        d = await json_data(client, f"{DRIFTERS}.json?{quote(query, safe=',=&')}")
        rows = d["table"]["rows"]
        coordinates = [[lon, lat] for _, lat, lon, _ in rows if finite(lon) is not None and finite(lat) is not None]
        return {"series": [summarize_series("Measured sea temperature", "°C", ((stamp, sst) for stamp, _, _, sst in rows))],
                "geometry": {"type": "LineString", "coordinates": coordinates[:600]} if len(coordinates) > 1 else None,
                "note": "Last four days of reported fixes. The path is shown on the globe while this section is open."}
    if provider == "shake":
        d = await json_data(client, QUAKES, {"eventid": identifier, "format": "geojson"})
        products = d["properties"].get("products", {}).get("shakemap", [])
        for product in products[:3]:
            asset = (product.get("contents") or {}).get("download/cont_mi.json") or {}
            url = asset.get("url") or ""
            parsed = urlsplit(url)
            if parsed.scheme == "https" and parsed.hostname == "earthquake.usgs.gov" and parsed.path.startswith("/product/shakemap/"):
                contours = json.loads(await client.read(url, max_bytes=1_500_000))
                features = [f for f in contours.get("features", [])[:180]
                            if (f.get("geometry") or {}).get("type") in {"MultiLineString", "LineString"}]
                for feature in features:
                    attrs = feature.setdefault("properties", {})
                    color = attrs.get("color") or attrs.get("stroke")
                    if isinstance(color, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", color):
                        attrs["stroke"] = color
                return {"geometry": {"type": "FeatureCollection", "features": features},
                        "note": "USGS ShakeMap Modified Mercalli Intensity contours. Shaking estimates are preliminary and can be revised.",
                        "url": d["properties"].get("url"), "link_label": "Open USGS ShakeMap event"}
        return {"note": "USGS has not published a contour product for this event.",
                "url": d["properties"].get("url"), "link_label": "Open USGS earthquake event"}
    if provider == "electricity":
        country = (await electricity_data(client)).get(identifier)
        if not country:
            return {"note": "Ember does not publish a country-level generation series for this location."}
        years = country["years"]
        newest = max(years)
        current = years[newest]
        rows = [[fuel, round(value, 3)] for fuel, value in current.items() if fuel != "Total"]
        trace = summarize_series("Annual total generation", "TWh",
            ((f"{year}-01-01T00:00:00Z", y.get("Total")) for year, y in years.items()))
        return {"series": [trace], "columns": ["Source", f"{newest} generation (TWh)"], "rows": rows,
                "note": f"Ember electricity data for {country['name']}. Some rows are aggregates of other categories.",
                "url": "https://ember-energy.org/data/yearly-electricity-data/", "link_label": "Open Ember yearly data"}
    if provider == "intermagnet":
        return await noncommercial.intermagnet_detail(client, identifier)
    if provider == "meteostat":
        return await noncommercial.meteostat_detail(client, identifier)
    raise FeedError("This observation type is unavailable.")


DETAIL_PATTERNS = {
    "rail": r"\d{9}", "port": r"FI[A-Z0-9]{3}", "canada-water": r"[A-Z0-9]{7}", "river": r"[A-Z0-9]{3,8}",
    "geomagnetic": r"[A-Z]{3}", "waveform": r"[A-Z0-9]{2}\.[A-Z0-9]{1,6}\.(?:--|[A-Z0-9]{2})\.[A-Z0-9]{3}",
    "drifter": r"[0-9]{1,16}", "shake": r"[A-Za-z0-9_-]{4,30}", "electricity": r"[A-Z]{3}",
    "intermagnet": r"[A-Z]{3}", "meteostat": r"[A-Z0-9]{4,6}",
}


EMBER = "https://files.ember-energy.org/public-downloads/generation/outputs/release_generation_yearly_global.csv"


def electricity_summary(content):
    results = {}
    wanted = {"Total", "Low carbon", "Renewables", "Solar", "Wind", "Hydro", "Nuclear", "Coal", "Gas", "Other Fossil"}
    for row in csv.DictReader(StringIO(content)):
        iso3, iso2 = row.get("ISO 3 code"), row.get("ISO 2 code")
        fuel, year = row.get("Electricity source"), row.get("Year")
        if not iso3 or fuel not in wanted or not (year and year.isdigit()):
            continue
        total = finite(row.get("Generation (TWh)"))
        if total is not None:
            country = results.setdefault(iso3, {"name": row["Area"], "iso2": iso2, "years": {}})
            country["years"].setdefault(int(year), {})[fuel] = total
    return results


async def electricity_data(client):
    async def load():
        content = await read_text(client, EMBER, max_bytes=50_000_000)
        values = await asyncio.to_thread(electricity_summary, content)
        if not values:
            raise FeedError("Ember did not return electricity generation data.")
        return values
    return await client.cached(("ember-yearly-mix",), 86400, load)


async def electricity_countries(client, *_):
    data = await json_data(client, "https://api.worldbank.org/v2/country", {"format": "json", "per_page": 400})
    result = [
        point(row.get("longitude"), row.get("latitude"), row.get("name"), "Ember yearly electricity data",
              url="https://ember-energy.org/data/yearly-electricity-data/", **card("electricity", row.get("id")))
        for row in data[1] if row.get("capitalCity") and re.fullmatch(r"[A-Z]{3}", row.get("id") or "")
    ]
    return collect(result), "Select a country to open its electricity generation by year. Pins use World Bank capital locations."


CANADA_FIRES = "https://geoserver.cwfif.nrcan.gc.ca/geoserver/ows"
# Esri Canada republishes the same national list, also under the Open Government Licence. It asks for it every three hours,
# but only from April to October.
CANADA_FIRES_COPY = "https://services.arcgis.com/wjcPoefzjpzCgffS/arcgis/rest/services/activefires/FeatureServer/0"
CANADA_FIRES_MOST = 1000  # what the copy gives in one answer
FIRE_CONTROL = {"OC": "Out of control", "BH": "Being held", "UC": "Under control", "EX": "Out"}
FIRE_RESPONSE = {"FUL": "Fought in full", "MOD": "Fought in part", "MON": "Watched"}
FIRE_AGENCIES = {"AB": "Alberta", "BC": "British Columbia", "MB": "Manitoba", "NB": "New Brunswick", "NL": "Newfoundland and Labrador",
    "NS": "Nova Scotia", "NT": "Northwest Territories", "NU": "Nunavut", "ON": "Ontario", "PC": "Parks Canada", "PE": "Prince Edward Island",
    "QC": "Quebec", "SK": "Saskatchewan", "YT": "Yukon"}


def _canada_fire(lon, lat, name, agency, status, hectares, **more):
    code = str(status or "").strip().upper()
    return point(lon, lat, name or "Canadian wildfire", FIRE_AGENCIES.get(str(agency or "").strip().upper()) or "Natural Resources Canada",
        url="https://cwfis.cfs.nrcan.gc.ca/datamart", **{"Status": FIRE_CONTROL.get(code, status), "Reported area (ha)": finite(hectares), **more})


async def canada_active_fires(client, *_):
    try:
        data = await json_data(client, CANADA_FIRES, {
            "service": "WFS", "version": "2.0.0", "request": "GetFeature", "typeNames": "public:cwfif_national_activefires",
            "outputFormat": "application/json", "count": 900, "CQL_FILTER": "record_end IS NULL",
            "sortBy": "status_date D",
        })
        rows = [row["properties"] for row in data["features"]]
    except (FeedError, httpx.HTTPError, ValueError, KeyError, TypeError):
        return await _canada_fires_copy(client)
    # The agency stands inside the national number: 2026_BC_2026-V10755.
    return collect([_canada_fire(p.get("longitude"), p.get("latitude"), p.get("national_fire_id") or p.get("agency_fire_id"),
        "".join(str(p.get("national_fire_id") or "").split("_")[1:2]), p.get("stage_of_control_status"), p.get("fire_size"), **{"Observation time": p.get("status_date")})
        for p in rows]), "Latest national active fire records from Natural Resources Canada."


async def _canada_fires_copy(client):
    about, data = await asyncio.gather(json_data(client, CANADA_FIRES_COPY, {"f": "json"}), json_data(client, f"{CANADA_FIRES_COPY}/query", {
        "where": "Latitude IS NOT NULL", "outFields": "*", "returnGeometry": "false", "orderByFields": "Hectares__Ha_ DESC",
        "resultRecordCount": CANADA_FIRES_MOST, "f": "json"}), return_exceptions=True)
    if isinstance(data, BaseException):
        raise data
    if not isinstance(data, dict) or not isinstance(data.get("features"), list):
        raise FeedError("Neither Natural Resources Canada nor Esri Canada gave the list of active fires.")
    features = []
    for row in data["features"]:
        p = row.get("attributes") or {}
        started = finite(p.get("Start_Date"))
        features.append(_canada_fire(p.get("Longitude"), p.get("Latitude"), p.get("Fire_Name"), p.get("Agency"), p.get("Stage_of_Control"),
            p.get("Hectares__Ha_"), **{"Response": FIRE_RESPONSE.get(p.get("response_type"), p.get("response_type")),
                                       "Started (UTC)": iso(datetime.fromtimestamp(started / 1000, UTC)) if started else None}))
    # Out of season the list stands still for months: say how old it is, so nobody takes it for today's.
    edited = finite((about.get("editingInfo") or {}).get("dataLastEditDate")) if isinstance(about, dict) else None
    note = "Natural Resources Canada does not answer. This is its list as Esri Canada last copied it"
    note += f", on {datetime.fromtimestamp(edited / 1000, UTC):%d %B %Y}" if edited else ""
    note += "; it is updated from April to October only."
    if len(data["features"]) >= CANADA_FIRES_MOST:
        note += f" The {CANADA_FIRES_MOST:,} largest are shown."
    return collect(features), note
