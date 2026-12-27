"""Sources whose terms allow personal, non-commercial use, or that publish no terms at all: bird song heard by
BirdWeather stations, OONI's internet censorship tests, INTERMAGNET magnetic observatories, NMDB neutron
monitors, the InterRidge hydrothermal vent database, Meteostat weather stations, WHOI's whale-listening buoys,
FEWS NET food insecurity and LIGO, Virgo and KAGRA gravitational-wave alerts.

Panopta is run for one person's own, non-commercial use, which every one of these allows. Each layer names its
source and licence in its card and note. Everything here is one request per refresh (two for the whale buoys and
the gravitational waves, whose per-item answers are cached for days), and the readings behind a station are
only fetched when someone opens it.
"""

import asyncio
import gzip
import math
import re
import struct
from datetime import UTC, datetime, timedelta
from io import BytesIO
from pathlib import Path

import httpx

from app.services.feeds.datasets import column, distance_km, iso, nearest, overhead, parse_time, read_text, table
from app.services.feeds.geo import collect, finite, json_data, point, shape
from app.services.feeds.http import FeedError

PERSONAL = "Shown for personal, non-commercial use."
DATA = Path(__file__).resolve().parents[2] / "data"


# --- BirdWeather: bird song heard by listening stations ---------------------------------------------------------
BIRDWEATHER = "https://app.birdweather.com/graphql"
BIRD_QUERY = """query Stations($first: Int, $after: String, $period: InputDuration) {
  stations(first: $first, after: $after, period: $period) {
    nodes { id name type country state coords { lat lon } latestDetectionAt
      topSpecies(limit: 3, period: $period) { count species { commonName scientificName } } }
    pageInfo { hasNextPage endCursor }
  }
}"""
BIRD_PAGES = 4  # 250 stations a page: the thousand busiest are plenty for a world view
BIRD_TYPES = {"puc": "BirdWeather PUC", "birdnetpi": "BirdNET-Pi", "mobile": "Phone app", "stream_youtube": "Live stream",
              "stream_audio": "Audio stream"}


def bird_stations(nodes):
    features = []
    for node in nodes:
        coords = node.get("coords") or {}
        top = [row for row in node.get("topSpecies") or [] if isinstance(row, dict)]
        names = [((row.get("species") or {}).get("commonName") or "").strip() for row in top]
        names = [name for name in names if name]
        heard = sum(finite(row.get("count")) or 0 for row in top)
        station_id = str(node.get("id") or "")
        place = ", ".join(part for part in (node.get("state"), node.get("country")) if part)
        features.append(point(coords.get("lon"), coords.get("lat"), names[0] if names else (node.get("name") or "Listening station"),
            " · ".join(part for part in (f"{int(heard):,} detections of the top species today" if heard else "", place) if part),
            url=f"https://app.birdweather.com/stations/{station_id}" if station_id.isdigit() else "https://app.birdweather.com/",
            _tint="#8ce99a",
            **{"Station": (node.get("name") or "").strip() or None, "Station type": BIRD_TYPES.get(node.get("type"), node.get("type")),
               "Most heard (24 h)": ", ".join(names) or None, "Detections of top species": int(heard) if heard else None,
               "Latest detection (UTC)": iso(parse_time(node.get("latestDetectionAt")))}))
    return collect(features)


async def bird_song(client, *_):
    nodes, after = [], None
    for _page in range(BIRD_PAGES):
        variables = {"first": 250, "period": {"count": 24, "unit": "hour"}, **({"after": after} if after else {})}
        try:
            response = await client.http.post(BIRDWEATHER, json={"query": BIRD_QUERY, "variables": variables},
                                              headers={"Content-Type": "application/json"}, timeout=25)
            response.raise_for_status()
            payload = response.json()
        except (httpx.HTTPError, ValueError):
            if nodes:
                break  # keep the pages already read
            raise
        if payload.get("errors") and not payload.get("data"):
            raise FeedError("BirdWeather did not accept the station query.")
        stations = ((payload.get("data") or {}).get("stations") or {})
        nodes.extend(node for node in stations.get("nodes") or [] if isinstance(node, dict))
        page = stations.get("pageInfo") or {}
        after = page.get("endCursor")
        if not page.get("hasNextPage") or not after:
            break
    features = bird_stations(nodes)
    if not features:
        raise FeedError("BirdWeather returned no stations that heard birds today.")
    return features, ("Listening stations that heard birds in the last 24 hours, each with its most heard species, from BirdWeather "
                      "(BirdNET detections). BirdWeather publishes no terms of use for its data. " + PERSONAL)


# --- OONI: internet censorship tests --------------------------------------------------------------------------------
OONI = "https://api.ooni.io/api/v1/aggregation"


def censorship_countries(rows, places):
    """One point per country at its middle: the share of last week's website tests that looked blocked."""
    middles = {code: (name, lat, lon) for _, name, lat, lon, _, code in places if code}
    features = []
    for row in rows:
        code = str(row.get("probe_cc") or "").upper()
        tests = int(finite(row.get("measurement_count")) or 0)
        if code not in middles or tests < 20:
            continue  # a handful of tests says nothing about a country
        anomalies, confirmed = int(finite(row.get("anomaly_count")) or 0), int(finite(row.get("confirmed_count")) or 0)
        share = 100 * (anomalies + confirmed) / tests
        name, lat, lon = middles[code]
        tint = "#c92a2a" if confirmed else "#ff922b" if share >= 10 else "#ffd43b" if share >= 3 else "#69db7c"
        features.append(point(lon, lat, f"{name}: {share:.1f}% of tests look blocked",
            f"{confirmed:,} confirmed blocks · {tests:,} website tests in 7 days",
            url=f"https://explorer.ooni.org/country/{code}", _tint=tint,
            **{"Blocked or anomalous (%)": round(share, 1), "Confirmed blocks": confirmed, "Anomalies": anomalies,
               "Website tests": tests, "Country": code}))
    return collect(features)


async def internet_censorship(client, *_):
    from app.services.places import country_places  # loaded only when needed; it reads the country tables

    today = datetime.now(UTC).date()
    data = await json_data(client, OONI, {"test_name": "web_connectivity", "axis_x": "probe_cc",
                                          "since": (today - timedelta(days=7)).isoformat(), "until": today.isoformat()})
    rows = data.get("result") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        raise FeedError("OONI did not return per-country results.")
    features = await asyncio.to_thread(censorship_countries, rows, country_places())
    if not features:
        raise FeedError("OONI had no country with enough tests this week.")
    return features, ("Share of the last seven days' website tests by OONI Probe volunteers that showed signs of blocking, per country. "
                      "Red marks countries with confirmed blocking. OONI data are CC BY-NC-SA 4.0. " + PERSONAL)


# --- INTERMAGNET: magnetic observatories worldwide ----------------------------------------------------------------
GIN = "https://imag-data.bgs.ac.uk/GIN_V1/GINServices"


async def magnetic_observatories(client, *_):
    from app.services.feeds.observations import card

    data = await json_data(client, GIN, {"Request": "GetCapabilities", "format": "json"})
    features = []
    for row in data.get("ObservatoryList") or []:
        code, name = str(row.get("IagaCode") or ""), str(row.get("Name") or "")
        if not re.fullmatch(r"[A-Z]{3}", code) or "closed" in name.lower():
            continue
        place = re.sub(r"\s*\(.*?\)\s*", " ", name).strip()
        lon = finite(row.get("Longitude"))
        features.append(point(lon - 360 if lon is not None and lon > 180 else lon, row.get("Latitude"), f"{place} ({code})",
            "Magnetic observatory · open for its latest readings", url="https://intermagnet.org/", _tint="#9775fa",
            **{"IAGA code": code, "Elevation (m)": finite(row.get("Elevation")), **card("intermagnet", code)}))
    if not features:
        raise FeedError("The INTERMAGNET observatory list was empty.")
    return collect(features), ("Magnetic observatories in the INTERMAGNET network, worldwide. Open one for the last day of its magnetic field, "
                               "from the Edinburgh INTERMAGNET node (CC BY-NC 4.0). " + PERSONAL)


def iaga2002(text):
    """(time, horizontal field nT) rows from an IAGA-2002 file: H directly, or from the north and east components."""
    names, rows = [], []
    for line in text.splitlines():
        if line.startswith("DATE"):
            names = line.replace("|", " ").split()[3:]
            continue
        if not re.match(r"\d{4}-\d{2}-\d{2} ", line) or len(names) < 2:
            continue
        cells = line.split()
        values = [finite(cell) for cell in cells[3:3 + len(names)]]
        reading = dict(zip([name[-1].upper() for name in names], values, strict=False))
        if "H" in reading and reading["H"] is not None and abs(reading["H"]) < 88000:
            horizontal = reading["H"]
        elif reading.get("X") is not None and reading.get("Y") is not None and abs(reading["X"]) < 88000 and abs(reading["Y"]) < 88000:
            horizontal = math.hypot(reading["X"], reading["Y"])
        else:
            continue
        rows.append((f"{cells[0]}T{cells[1][:8]}Z", round(horizontal, 1)))
    return rows


async def intermagnet_detail(client, code):
    from app.services.feeds.observations import summarize_series

    start = datetime.now(UTC).date() - timedelta(days=1)
    text = await read_text(client, GIN, {"Request": "GetData", "format": "iaga2002", "observatoryIagaCode": code,
                                         "samplesPerDay": "Minute", "dataStartDate": start.isoformat(), "dataDuration": 2,
                                         "publicationState": "best-avail"}, max_bytes=4_000_000)
    rows = iaga2002(text)
    return {"series": [summarize_series("Horizontal magnetic field", "nT", rows)],
            "note": ("The last two days of one-minute readings from the INTERMAGNET node in Edinburgh (CC BY-NC 4.0). Some observatories "
                     "hold back recent data for a few days, so the trace can be empty or end early."),
            "url": f"https://imag-data.bgs.ac.uk/GIN_V1/GINForms2?observatoryIagaCode={code}", "link_label": "Open INTERMAGNET data"}


# --- NMDB: neutron monitors (cosmic rays) ---------------------------------------------------------------------------
NMDB = "https://www.nmdb.eu/nest/draw_graph.php"
NMDB_MIRROR = "https://previ.obspm.fr/nest/draw_graph.php"
# Stations that report in near real time: short name, place, approximate latitude and longitude of the town or base,
# altitude (m) and vertical cutoff rigidity (GV, from NMDB's station list). Cosmic rays below the cutoff cannot reach
# the station, so low numbers are the polar stations that see solar particle storms first.
NEUTRON_MONITORS = (
    ("OULU", "Oulu, Finland", 65.05, 25.47, 15, 0.81), ("APTY", "Apatity, Russia", 67.57, 33.39, 181, 0.65),
    ("KERG", "Kerguelen Islands", -49.35, 70.25, 33, 1.14), ("KIEL2", "Kiel, Germany", 54.34, 10.12, 54, 2.36),
    ("JUNG", "Jungfraujoch, Switzerland", 46.55, 7.98, 3570, 4.49), ("JUNG1", "Jungfraujoch NM64, Switzerland", 46.55, 7.99, 3475, 4.49),
    ("LMKS", "Lomnický štít, Slovakia", 49.20, 20.22, 2634, 3.84), ("ATHN", "Athens, Greece", 37.97, 23.78, 260, 8.53),
    ("MXCO", "Mexico City", 19.33, -99.18, 2274, 8.28), ("NEWK", "Newark, Delaware, US", 39.68, -75.75, 50, 2.40),
    ("INVK", "Inuvik, Canada", 68.36, -133.72, 21, 0.30), ("FSMT", "Fort Smith, Canada", 60.02, -111.93, 180, 0.30),
    ("PWNK", "Peawanuck, Canada", 55.00, -85.44, 53, 0.30), ("NAIN", "Nain, Canada", 56.55, -61.68, 46, 0.30),
    ("THUL", "Thule, Greenland", 76.53, -68.70, 26, 0.30), ("MCMU", "McMurdo, Antarctica", -77.85, 166.67, 48, 0.30),
    ("SOPO", "South Pole", -89.99, 0.0, 2820, 0.10), ("TERA", "Terre Adélie, Antarctica", -66.66, 140.00, 32, 0.01),
    ("DOMC", "Dome C, Antarctica", -75.10, 123.33, 3233, 0.01), ("JBGO", "Jang Bogo, Antarctica", -74.62, 164.23, 29, 0.30),
    ("MWSN", "Mawson, Antarctica", -67.60, 62.87, 30, 0.22), ("SNAE", "SANAE IV, Antarctica", -71.67, -2.84, 856, 0.73),
    ("NEU3", "Neumayer III, Antarctica", -70.67, -8.27, 40, 0.10), ("CALM", "Guadalajara, Spain", 40.63, -3.16, 708, 6.95),
    ("ROME", "Rome, Italy", 41.86, 12.47, 0, 6.27), ("DRBS", "Dourbes, Belgium", 50.10, 4.60, 225, 3.18),
    ("IRKT", "Irkutsk, Russia", 52.47, 104.03, 435, 3.64), ("NVBK", "Novosibirsk, Russia", 54.80, 83.00, 163, 2.91),
    ("MOSC", "Moscow, Russia", 55.47, 37.32, 200, 2.43), ("YKTK", "Yakutsk, Russia", 62.01, 129.43, 105, 1.65),
    ("TXBY", "Tiksi, Russia", 71.60, 128.90, 0, 0.48), ("MGDN", "Magadan, Russia", 60.04, 151.05, 220, 2.10),
    ("PSNM", "Doi Inthanon, Thailand", 18.59, 98.49, 2565, 16.80), ("HRMS", "Hermanus, South Africa", -34.42, 19.23, 26, 4.58),
    ("PTFM", "Potchefstroom, South Africa", -26.68, 27.09, 1351, 6.98), ("AATB", "Almaty, Kazakhstan", 43.04, 76.94, 3340, 5.90),
    ("BKSN", "Baksan, Russia", 43.28, 42.69, 1700, 5.70), ("ESOI", "Mount Hermon, Israel", 33.30, 35.80, 2055, 10.75),
)


def neutron_table(text):
    """{station: [(time, counts per second), ...]} from NEST's ASCII answer: a header naming the stations, then
    `YYYY-MM-DD hh:mm:ss;value;value...` rows."""
    columns, series = [], {}
    for raw in text.replace("\r", "").split("\n"):
        line = re.sub(r"<[^>]+>", "", raw).strip()
        if not line:
            continue
        if re.match(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\s*;", line):
            cells = [cell.strip() for cell in line.split(";")]
            for name, cell in zip(columns, cells[1:], strict=False):
                value = finite(cell) if cell and cell.lower() != "null" else None
                if value is not None and value > 0:
                    series.setdefault(name, []).append((cells[0].replace(" ", "T") + "Z", value))
            continue
        names = [cell.strip() for cell in line.split(";") if cell.strip()]
        if names and all(re.fullmatch(r"[A-Z0-9]{3,6}", name) for name in names):
            columns = names
    return series


def neutron_features(series):
    features = []
    for code, place, lat, lon, altitude, cutoff in NEUTRON_MONITORS:
        rows = series.get(code)
        if not rows or len(rows) < 3:
            continue
        mean = sum(value for _, value in rows) / len(rows)
        latest_time, latest = rows[-1]
        change = 100 * (latest - mean) / mean if mean else 0.0
        tint = "#c92a2a" if change >= 3 else "#ff922b" if change >= 1 else "#4dabf7" if change <= -3 else "#74c0fc" if change <= -1 else "#ced4da"
        features.append(point(lon, lat, f"{place}: {latest:.1f} counts/s", f"{change:+.1f}% against its last 24 hours",
            url="https://www.nmdb.eu/nest/", _tint=tint,
            **{"Change from 24-hour mean (%)": round(change, 2), "Counts per second": round(latest, 2),
               "24-hour mean (counts/s)": round(mean, 2), "Latest hour (UTC)": latest_time, "Station": code,
               "Altitude (m)": altitude, "Cutoff rigidity (GV)": cutoff}))
    return collect(features)


async def neutron_monitors(client, *_):
    end = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    start = end - timedelta(hours=26)
    params = [("formchk", "1"), *[("stations[]", code) for code, *_ in NEUTRON_MONITORS], ("output", "ascii"), ("tabchoice", "revori"),
              ("dtype", "corr_for_efficiency"), ("tresolution", "60"), ("date_choice", "bydate"), ("yunits", "0"),
              *[(f"start_{part}", f"{value:02d}") for part, value in zip(("year", "month", "day", "hour", "min"),
                                                                        (start.year, start.month, start.day, start.hour, 0), strict=True)],
              *[(f"end_{part}", f"{value:02d}") for part, value in zip(("year", "month", "day", "hour", "min"),
                                                                      (end.year, end.month, end.day, end.hour, 59), strict=True)]]
    error = FeedError("NMDB did not answer.")
    for url in (NMDB, NMDB_MIRROR):
        try:
            body = await client.read(url, params, max_bytes=3_000_000, timeout=40)
        except (httpx.HTTPError, FeedError) as problem:
            error = problem
            continue
        features = neutron_features(await asyncio.to_thread(neutron_table, body.decode("utf-8", errors="replace")))
        if features:
            return features, ("Hourly cosmic-ray neutron counts from about 40 neutron monitors over the last day, from NMDB. Red marks a rise "
                              "against the station's own day (a solar particle storm reaches the polar stations first); blue a drop "
                              "(a Forbush decrease after a solar storm). NMDB data are free for non-commercial use. " + PERSONAL)
        error = FeedError("NMDB returned no recent neutron monitor readings.")
    raise error


# --- InterRidge: hydrothermal vent fields ---------------------------------------------------------------------------
VENTS = DATA / "hydrothermal-vents.csv.gz"
VENT_COLORS = {"active, confirmed": "#ff6b6b", "active, inferred": "#ffa94d", "inactive": "#adb5bd"}


def vent_features(text):
    features = []
    for row in table(text):
        activity = (column(row, "Activity") or "").strip()
        depth = finite(column(row, "Maximum or Single Reported Depth", "Max depth (m)"))
        temperature = finite(column(row, "Maximum Temperature", "Max temperature (C)"))
        name = column(row, "Name ID", "Name") or "Vent field"
        features.append(point(column(row, "Longitude"), column(row, "Latitude"), name,
            " · ".join(part for part in (activity.capitalize(), f"{depth:,.0f} m deep" if depth else "") if part),
            url="https://vents-data.interridge.org/", _tint=VENT_COLORS.get(activity.lower(), "#ffa94d"),
            **{"Depth (m)": depth, "Activity": activity or None, "Highest temperature (°C)": temperature,
               "Tectonic setting": column(row, "Tectonic setting"), "Region": column(row, "Region"), "Ocean": column(row, "Ocean"),
               "Jurisdiction": column(row, "National Jurisdiction", "Jurisdiction"), "Discovered": column(row, "Discovered")}))
    return collect(features)


async def hydrothermal_vents(client, *_):
    text = await asyncio.to_thread(lambda: gzip.decompress(VENTS.read_bytes()).decode("utf-8"))
    features = await asyncio.to_thread(vent_features, text)
    return features, ("The 721 known hydrothermal vent fields on the ocean floor: red where venting was seen, orange where a plume suggests it, "
                      "grey where it has stopped. From the InterRidge Vents Database 3.4 (Beaulieu and Szafrański 2020, PANGAEA), "
                      "saved with Panopta. " + PERSONAL)


# --- Meteostat: weather stations ---------------------------------------------------------------------------------------
METEOSTAT_STATIONS = "https://data.meteostat.net/stations.parquet"
METEOSTAT_HOURLY = "https://data.meteostat.net/hourly/{year}/{station}.csv.gz"


def meteostat_stations(payload):
    """(lat, lon, id, name, country, region, elevation) for every station in Meteostat's Parquet list."""
    import pyarrow.parquet as parquet

    source = parquet.ParquetFile(BytesIO(payload))
    present = set(source.schema_arrow.names)
    wanted = [name for name in ("id", "name", "country", "region", "latitude", "longitude", "elevation") if name in present]
    if not {"id", "latitude", "longitude"} <= set(wanted):
        raise FeedError("Meteostat's station list has an unknown layout.")
    data = source.read(columns=wanted).to_pydict()
    count = len(data["id"])
    pick = lambda name, i: data[name][i] if name in data else None  # noqa: E731
    stations = []
    for i in range(count):
        lat, lon = finite(data["latitude"][i]), finite(data["longitude"][i])
        if lat is None or lon is None or not data["id"][i]:
            continue
        name = pick("name", i)
        if isinstance(name, dict):  # a {language: name} map in some versions
            name = name.get("en") or next(iter(name.values()), "")
        stations.append((lat, lon, str(data["id"][i]), str(name or data["id"][i]), pick("country", i) or "", pick("region", i) or "",
                         finite(pick("elevation", i))))
    return stations


async def _meteostat_list(client):
    async def load():
        payload = await client.read(METEOSTAT_STATIONS, max_bytes=60_000_000, timeout=60)
        stations = await asyncio.to_thread(meteostat_stations, payload)
        if not stations:
            raise FeedError("Meteostat's station list was empty.")
        return stations
    return await client.cached(("meteostat-stations",), 7 * 86400, load)


async def weather_stations(client, lat, lon):
    from app.services.feeds.observations import card

    stations = await _meteostat_list(client)
    features = []
    for s_lat, s_lon, station, name, country, region, elevation in nearest(stations, lat, lon, 400, 400):
        features.append(point(s_lon, s_lat, name, f"Weather station · {distance_km(lat, lon, s_lat, s_lon):.0f} km away",
            url=f"https://meteostat.net/en/station/{station}", _tint="#91c9fe",
            **{"Meteostat id": station, "Country": country or None, "Region": region or None, "Elevation (m)": elevation,
               **card("meteostat", station)}))
    return collect(features), ("Weather stations within 400 km of the map center from Meteostat (CC BY 4.0). Open one for its last three days "
                               "of hourly temperature.")


def meteostat_hourly(text):
    rows = []
    for row in table(text):
        year, month, day, hour = (finite(row.get(name)) for name in ("year", "month", "day", "hour"))
        if None in (year, month, day, hour):
            continue
        stamp = f"{int(year):04d}-{int(month):02d}-{int(day):02d}T{int(hour):02d}:00:00Z"
        rows.append((stamp, finite(row.get("temp")), finite(row.get("rhum")), finite(row.get("wspd")), finite(row.get("prcp")),
                     finite(row.get("pres"))))
    return rows


async def meteostat_detail(client, station):
    from app.services.feeds.observations import summarize_series

    now = datetime.now(UTC)
    rows = []
    for year in sorted({now.year, (now - timedelta(days=4)).year}):
        try:
            rows += meteostat_hourly(await read_text(client, METEOSTAT_HOURLY.format(year=year, station=station), max_bytes=8_000_000))
        except httpx.HTTPStatusError as error:
            if error.response.status_code != 404:
                raise
    since = iso(now - timedelta(days=3))
    recent = sorted(row for row in rows if row[0] >= since)
    if not recent:
        return {"note": "Meteostat has no hourly records from this station in the last three days.",
                "url": f"https://meteostat.net/en/station/{station}", "link_label": "Open the station on Meteostat"}
    latest = recent[-1]
    return {"series": [summarize_series("Air temperature", "°C", ((row[0], row[1]) for row in recent))],
            "columns": ["Latest hour (UTC)", "Temperature (°C)", "Humidity (%)", "Wind (km/h)", "Rain (mm)", "Pressure (hPa)"],
            "rows": [[latest[0].replace("T", " ")[:16], *latest[1:]]],
            "note": "Hourly records from Meteostat (CC BY 4.0), gathered from national weather services. Recent hours can still be missing.",
            "url": f"https://meteostat.net/en/station/{station}", "link_label": "Open the station on Meteostat"}


# --- WHOI: whale-listening buoys and gliders -------------------------------------------------------------------------
ERDDAP = "https://erddap.maracoos.org/erddap/tabledap"
WHALES = {"right": "North Atlantic right whale", "humpback": "Humpback whale", "fin": "Fin whale", "sei": "Sei whale"}


def recent_platforms(rows, now):
    """Detection datasets of buoys and gliders that reported in the last week."""
    platforms = []
    for row in rows:
        dataset = str(row.get("datasetID") or "")
        if not re.fullmatch(r"[A-Za-z0-9_]{3,80}_dmon", dataset):
            continue
        last = parse_time(row.get("maxTime"))
        if last and now - last <= timedelta(days=7):
            title = str(row.get("title") or dataset).split(",", 1)[-1].strip()
            platforms.append((dataset, title))
    return platforms


def whale_platform(dataset, title, rows):
    """The platform's latest position and what it heard in the last three days."""
    located = [row for row in rows if finite(row.get("latitude")) is not None and finite(row.get("longitude")) is not None]
    if not located:
        return None
    last = max(located, key=lambda row: str(row.get("time") or ""))
    heard, maybe = [], []
    for key, name in WHALES.items():
        codes = {int(finite(row.get(key)) or 0) for row in rows}
        if 1 in codes:
            heard.append(name)
        elif 2 in codes:
            maybe.append(name)
    tint = "#e03131" if "North Atlantic right whale" in heard else "#4dabf7" if heard else "#a5d8ff" if maybe else "#ced4da"
    return point(last.get("longitude"), last.get("latitude"), title,
        f"Heard: {', '.join(heard)}" if heard else f"Possibly heard: {', '.join(maybe)}" if maybe else "No whales heard in the last 3 days",
        url=f"{ERDDAP}/{dataset}.html", _tint=tint,
        **{"Whales heard (3 days)": ", ".join(heard) or None, "Possibly heard": ", ".join(maybe) or None,
           "Platform": "Glider" if "glider" in dataset.lower() else "Moored buoy", "Last report (UTC)": iso(parse_time(last.get("time"))),
           "Mission": last.get("mission_name")})


async def whale_buoys(client, *_):
    now = datetime.now(UTC)
    # ERDDAP's queries are not key=value pairs, so the address is written out, already escaped.
    listing = table(await read_text(client, f"{ERDDAP}/allDatasets.csv?datasetID,title,maxTime&datasetID=~%22.*_dmon%22", max_bytes=2_000_000))
    platforms = recent_platforms(listing[1:], now)  # ERDDAP's second line holds the units

    async def one(dataset, title):
        async def load():
            text = await read_text(client, f"{ERDDAP}/{dataset}.csv?time,latitude,longitude,sei,fin,right,humpback,mission_name"
                                   "&time%3E=now-3days", max_bytes=2_000_000)
            return whale_platform(dataset, title, table(text)[1:])
        return await client.cached(("whale-platform", dataset), 1800, load)

    results, finished = await client.gather_within(10, [one(dataset, title) for dataset, title in platforms[:20]])
    features = collect(results)
    if not features:
        raise FeedError("No whale-listening buoy or glider has reported in the last three days.")
    note = ("Buoys and gliders listening for whales off the North American coasts, with what their analysts confirmed in the last three days. "
            "Red marks North Atlantic right whales. From WHOI's Robots4Whales, via the MARACOOS data server (CC0).")
    return features, note, None if finished else 30


# --- FEWS NET: food insecurity (IPC phases) ------------------------------------------------------------------------
FEWS = "https://fdw.fews.net/api/ipcphase.geojson"
IPC = {1: ("Minimal", "#cdfacd"), 2: ("Stressed", "#fae61e"), 3: ("Crisis", "#e67800"), 4: ("Emergency", "#c80000"), 5: ("Famine", "#640000")}


def _thin(ring, step=0.02):
    """A polygon ring rounded to about 100 m and without vertices closer than `step` degrees: country-wide maps stay light."""
    out = []
    for vertex in ring:
        if len(vertex) < 2:
            continue
        lon, lat = round(vertex[0], 3), round(vertex[1], 3)
        if not out or abs(lon - out[-1][0]) + abs(lat - out[-1][1]) >= step:
            out.append([lon, lat])
    if len(out) >= 3 and out[0] != out[-1]:
        out.append(out[0])
    return out if len(out) >= 4 else None


def _thin_geometry(geometry):
    kind, coords = (geometry or {}).get("type"), (geometry or {}).get("coordinates")
    if kind == "Polygon":
        rings = [ring for ring in (_thin(ring) for ring in coords or []) if ring]
        return {"type": "Polygon", "coordinates": rings} if rings else None
    if kind == "MultiPolygon":
        polygons = [[ring for ring in (_thin(ring) for ring in polygon) if ring] for polygon in coords or []]
        polygons = [polygon for polygon in polygons if polygon]
        return {"type": "MultiPolygon", "coordinates": polygons} if polygons else None
    return None


def food_areas(data):
    features = []
    for row in (data or {}).get("features") or []:
        props = row.get("properties") or {}
        phase = finite(column(props, "value", "phase", "ipc_phase"))
        if phase is None or int(phase) not in IPC:
            continue
        name, tint = IPC[int(phase)]
        geometry = _thin_geometry(row.get("geometry"))
        area = column(props, "geographic_unit_name", "unit_name", "name") or "Area"
        country = column(props, "country", "country_name") or ""
        features.append(shape(geometry, f"{area}: phase {int(phase)} ({name})", country, url="https://fews.net/", _tint=tint, _fill=0.45,
            **{"IPC phase": int(phase), "Phase": name, "Country": country or None,
               "Period": " to ".join(str(part)[:10] for part in (column(props, "projection_start"), column(props, "projection_end")) if part) or None,
               "Published": str(column(props, "reporting_date", "collection_date") or "")[:10] or None}))
    return collect(features)


async def food_security(client, *_):
    year, month = datetime.now(UTC).year, datetime.now(UTC).month
    months = []
    for _ in range(8):  # FEWS NET classifies three times a year; the newest falls within the last eight months
        months.append((year, month))
        year, month = (year - 1, 12) if month == 1 else (year, month - 1)
    for year, month in months:
        data = await json_data(client, FEWS, {"scenario": "CS", "collection_date": f"{year:04d}-{month:02d}-01"})
        features = await asyncio.to_thread(food_areas, data)
        if features:
            return features, (f"Current acute food insecurity by area, as FEWS NET classified it in {datetime(year, month, 1):%B %Y}, on the IPC "
                              "scale from 1 (minimal) to 5 (famine). Data from the Famine Early Warning Systems Network (FEWS NET); "
                              "FEWS NET does not endorse this map. " + PERSONAL)
    raise FeedError("FEWS NET has published no current food insecurity classification in the last eight months.")


# --- LIGO, Virgo and KAGRA: gravitational-wave alerts -------------------------------------------------------------
GRACEDB = "https://gracedb.ligo.org/api/superevents/"
GPS_EPOCH = datetime(1980, 1, 6, tzinfo=UTC)
GPS_LEAP_SECONDS = 18
SIGNIFICANT_FAR = 1 / (30 * 86400)  # LVK calls an alert significant below one false alarm a month
SKYMAPS = ("Bilby.multiorder.fits", "bayestar.multiorder.fits")
SOURCES = {"BNS": "Two neutron stars", "NSBH": "Neutron star and black hole", "BBH": "Two black holes", "Terrestrial": "Noise on Earth"}


def gps_time(seconds):
    return GPS_EPOCH + timedelta(seconds=float(seconds) - GPS_LEAP_SECONDS)


def _fits_header(data, offset):
    cards, position = {}, offset
    while position + 2880 <= len(data):
        block = data[position:position + 2880].decode("ascii", errors="replace")
        position += 2880
        for i in range(0, 2880, 80):
            card_text = block[i:i + 80]
            key = card_text[:8].strip()
            if key == "END":
                return cards, position
            if card_text[8:10] == "= ":
                value = card_text[10:].strip()
                cards[key] = value.split("'")[1].strip() if value.startswith("'") else value.split("/", 1)[0].strip()
    raise ValueError("The sky map ends inside a header.")


def _healpix_nested(nside, pixel):
    """Colatitude and longitude (radians) of a nested HEALPix pixel's center (Górski et al. 2005)."""
    face, inside = divmod(pixel, nside * nside)
    ix = iy = 0
    for bit in range(30):
        ix |= ((inside >> (2 * bit)) & 1) << bit
        iy |= ((inside >> (2 * bit + 1)) & 1) << bit
    jr = (2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4)[face] * nside - ix - iy - 1
    if jr < nside:
        ring, z, shift = jr, 1 - jr * jr / (3 * nside * nside), 0
    elif jr > 3 * nside:
        ring = 4 * nside - jr
        z, shift = ring * ring / (3 * nside * nside) - 1, 0
    else:
        ring, z, shift = nside, (2 * nside - jr) * 2 / (3 * nside), (jr - nside) & 1
    jp = ((1, 3, 5, 7, 0, 2, 4, 6, 1, 3, 5, 7)[face] * ring + ix - iy + 1 + shift) // 2
    jp = jp - 4 * nside if jp > 4 * nside else jp + 4 * nside if jp < 1 else jp
    return math.acos(max(-1.0, min(1.0, z))), (jp - (shift + 1) * 0.5) * (math.pi / 2 / ring)


def most_likely_sky_position(data):
    """Right ascension and declination (degrees) of the densest pixel of a multi-order HEALPix FITS sky map."""
    if data[:2] == b"\x1f\x8b":
        data = gzip.decompress(data)
    _, offset = _fits_header(data, 0)
    cards, offset = _fits_header(data, offset)
    if cards.get("XTENSION") != "BINTABLE":
        raise ValueError("The sky map has no table.")
    width, count = int(cards["NAXIS1"]), int(cards["NAXIS2"])
    sizes = {"K": 8, "D": 8, "E": 4, "J": 4, "I": 2, "B": 1}
    codes = {"K": "q", "D": "d", "E": "f", "J": "i", "I": "h", "B": "B"}
    position, layout = 0, {}
    for index in range(1, int(cards["TFIELDS"]) + 1):
        form = cards[f"TFORM{index}"]
        repeat, kind = (int(form[:-1]) if form[:-1] else 1), form[-1]
        layout[cards.get(f"TTYPE{index}", "").upper()] = (position, codes[kind], kind)
        position += repeat * sizes[kind]
    if "UNIQ" not in layout or "PROBDENSITY" not in layout or offset + width * count > len(data):
        raise ValueError("The sky map lacks a probability column.")
    (u_at, u_code, _), (p_at, p_code, _) = layout["UNIQ"], layout["PROBDENSITY"]
    best, best_uniq = -1.0, None
    for row in range(count):
        start = offset + row * width
        density = struct.unpack_from(">" + p_code, data, start + p_at)[0]
        if density > best:
            best, best_uniq = density, struct.unpack_from(">" + u_code, data, start + u_at)[0]
    order = (best_uniq.bit_length() - 3) // 2  # UNIQ = 4 * 4**order + pixel
    theta, phi = _healpix_nested(1 << order, best_uniq - 4 * 4 ** order)
    return math.degrees(phi) % 360, 90 - math.degrees(theta)


async def _gravitational_event(client, event):
    identifier = str(event.get("superevent_id") or "")

    async def load():
        files = await json_data(client, f"{GRACEDB}{identifier}/files/", {"format": "json"})
        names = [name for name in SKYMAPS if name in files] or sorted(name for name in files if name.endswith(".multiorder.fits"))
        if not names:
            return None
        sky = await client.read(files[names[0]], max_bytes=12_000_000, timeout=40)
        ra, dec = await asyncio.to_thread(most_likely_sky_position, sky)
        kinds = {}
        if "p_astro.json" in files:
            try:
                kinds = await json_data(client, files["p_astro.json"])
            except (httpx.HTTPError, ValueError):
                kinds = {}
        return ra, dec, names[0].split(".")[0], kinds if isinstance(kinds, dict) else {}

    return await client.cached(("gravitational-wave", identifier), 7 * 86400, load)


def gravitational_feature(event, located):
    ra, dec, pipeline, kinds = located
    moment = gps_time(event["t_0"])
    lon, lat = overhead(ra, dec, moment)
    identifier = event.get("superevent_id")
    likely = max(((finite(value) or 0, key) for key, value in kinds.items() if key in SOURCES), default=(0, ""))
    far = finite(event.get("far"))
    return point(lon, lat, f"{identifier}: {SOURCES.get(likely[1], 'Gravitational-wave candidate')}",
        f"{iso(moment)} · overhead the most likely sky position at that moment",
        url=f"https://gracedb.ligo.org/superevents/{identifier}/view/", _tint="#e599f7",
        **{"Detected (UTC)": iso(moment), "Most likely source": SOURCES.get(likely[1]), "Probability (%)": round(100 * likely[0], 1) if likely[1] else None,
           "False alarms per year": round(far * 365.25 * 86400, 6) if far else None, "Right ascension (°)": round(ra, 2),
           "Declination (°)": round(dec, 2), "Sky map": pipeline, "Event": identifier})


async def gravitational_waves(client, *_):
    data = await json_data(client, GRACEDB, {"query": "is_public: True category: Production", "count": 60, "sort": "-t_0", "format": "json"})
    events = [event for event in (data.get("superevents") or []) if isinstance(event, dict)
              and re.fullmatch(r"[SG]\d{6}[a-z]{1,3}", str(event.get("superevent_id") or ""))
              and finite(event.get("t_0")) is not None and (finite(event.get("far")) or 1) < SIGNIFICANT_FAR
              and "RETRACTED" not in (event.get("labels") or [])][:20]
    results, finished = await client.gather_within(15, [_gravitational_event(client, event) for event in events])
    features = collect(gravitational_feature(event, located) for event, located in zip(events, results, strict=True) if located)
    if not features and events:
        raise FeedError("GraceDB's sky maps could not be read.")
    note = ("Significant gravitational-wave alerts from LIGO, Virgo and KAGRA, newest first. A wave comes from the sky, not from a place on Earth, "
            "so each event is drawn where its most likely sky position was straight overhead when it arrived. Public alerts from GraceDB.")
    return features, note, None if finished else 30
