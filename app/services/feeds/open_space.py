"""Keyless observations and predictions near Earth."""

import asyncio
import json
import math
import re
from datetime import UTC, date, datetime, timedelta
from urllib.parse import quote

import httpx

from app.services.feeds.datasets import gmst_degrees, iso, julian_day, overhead, parse_time, read_text, subsolar, wrap_longitude
from app.services.feeds.geo import collect, finite, json_data, point, shape
from app.services.feeds.http import FeedError
from app.services.feeds.space_events import gmn_trajectories, jpl_rows, read_jpl

IAU = "https://iaumdc.astro.sk/downloads/lists_shw_data/streamestablisheddata.json"
USNO = "https://aa.usno.navy.mil/api/rstt/oneday"
GMN_ARCHIVE = "https://globalmeteornetwork.org/data/traj_summary_data/daily/"
BOLIDES = "https://neo-bolide.ndc.nasa.gov"
CAD = "https://ssd-api.jpl.nasa.gov/cad.api"
HORIZONS = "https://ssd.jpl.nasa.gov/api/horizons.api"
SWPC = "https://services.swpc.noaa.gov/json"
ECLIPSES = (
    ("2027-02-06", "Annular", "A"), ("2027-08-02", "Total", "T"),
    ("2028-01-26", "Annular", "A"), ("2028-07-22", "Total", "T"),
    ("2029-06-12", "Partial", "P"), ("2030-06-01", "Annular", "A"),
    ("2030-11-25", "Total", "T"),
)


def solar_longitude(moment):
    days = julian_day(moment) - 2451545.0
    anomaly = math.radians((357.528 + 0.9856003 * days) % 360)
    return (280.460 + 0.9856474 * days + 1.915 * math.sin(anomaly) + .020 * math.sin(2 * anomaly)) % 360


def radiant_angles(ra, dec, moment, latitude, longitude):
    hour = math.radians(wrap_longitude(gmst_degrees(moment) + longitude - ra))
    dec, lat = math.radians(dec), math.radians(latitude)
    east = -math.cos(dec) * math.sin(hour)
    north = math.sin(dec) * math.cos(lat) - math.cos(dec) * math.cos(hour) * math.sin(lat)
    up = math.sin(lat) * math.sin(dec) + math.cos(lat) * math.cos(dec) * math.cos(hour)
    return math.degrees(math.atan2(east, north)) % 360, math.degrees(math.asin(max(-1, min(1, up))))


def event_times(rows):
    return {row["phen"]: row["time"] for row in (rows or []) if row.get("time")}


async def meteor_showers(client, latitude, longitude):
    now = datetime.now(UTC)
    data, sky = await asyncio.gather(
        client.cached(("iau-established-showers",), 86400, lambda: json_data(client, IAU)),
        json_data(client, USNO, {"date": now.date().isoformat(), "coords": f"{latitude},{longitude}", "tz": 0}),
    )
    times = sky["properties"]["data"]
    sun, moon = event_times(times.get("sundata")), event_times(times.get("moondata"))
    solar = solar_longitude(now)
    candidates = []
    for shower in data["data"]:
        choices = []
        for orbit in shower.get("solution") or []:
            if orbit.get("activity") != "annual":
                continue
            peak, ra, dec = (finite(orbit.get(key)) for key in ("LoS", "Ra", "De"))
            if None in (peak, ra, dec):
                continue
            delta = wrap_longitude(solar - peak)
            start, end = finite(orbit.get("LoSb")), finite(orbit.get("LoSe"))
            if start is not None and end is not None:
                active = (solar - start) % 360 <= (end - start) % 360
            else:
                active = abs(delta) <= 4
            if active:
                choices.append((abs(delta), delta, ra, dec, orbit))
        if not choices:
            continue
        _, delta, ra, dec, orbit = min(choices, key=lambda choice: choice[0])
        candidates.append((abs(delta), delta, shower, ra, dec, orbit))
    features = []
    # Test the coming 24 hours at 30-minute intervals. Require astronomical darkness at the actual location.
    samples = [now + timedelta(minutes=30 * i) for i in range(49)]
    dark = []
    for sample in samples:
        sun_lon, sun_lat = subsolar(sample)
        _, elevation = radiant_angles((gmst_degrees(sample) + sun_lon) % 360, sun_lat, sample, latitude, longitude)
        if elevation <= -18:
            dark.append(sample)
    if not dark:
        return [], "No astronomical darkness at the map center in the next 24 hours."
    for index, (_, delta, shower, ra, dec, orbit) in enumerate(sorted(candidates, key=lambda row: row[0])[:12]):
        def direction(at, ra=ra, dec=dec, orbit=orbit):
            offset = wrap_longitude(solar_longitude(at) - float(orbit["LoS"]))
            return radiant_angles(ra + (finite(orbit.get("dRa")) or 0) * offset,
                max(-90, min(90, dec + (finite(orbit.get("dDe")) or 0) * offset)), at, latitude, longitude)
        best = max(dark, key=lambda at: direction(at)[1])
        bearing, elevation = direction(best)
        if elevation <= 0:
            continue
        horizontal = max(.12, min(2.5, (90 - elevation) / 35)) + index * .12
        end_lat = max(-89.95, min(89.95, latitude + horizontal * math.cos(math.radians(bearing))))
        end_lon = wrap_longitude(longitude + horizontal * math.sin(math.radians(bearing)) /
            max(.1, math.cos(math.radians(latitude))))
        peak_time = now - timedelta(days=delta / .9856)
        features.append(point(end_lon, end_lat, shower["Name"], f"Look {bearing:.0f}° from north at {best:%H:%M} UTC",
            url="https://iaumdc.astro.sk/tools/tools_active_showers",
            **{"Best viewing time (UTC)": iso(best), "Bearing (°)": round(bearing), "Elevation above horizon (°)": round(elevation),
               "Approximate activity reference date": peak_time.date().isoformat(), "Shower code": shower.get("Code"),
               "Geocentric speed (km/s)": orbit.get("Vg"), "Parent body": orbit.get("Parent body") or None,
               "Moon illumination": times.get("fracillum"), "Moonrise (UTC)": moon.get("Rise"), "Moonset (UTC)": moon.get("Set"),
               "Civil dusk (UTC, current day)": sun.get("End Civil Twilight")}))
    return collect(features), "At the map center, follow each pin's compass bearing. The pins indicate viewing direction, not meteor impact sites. Times are UTC."


async def meteor_archive(client, *_, day: date | None = None):
    async def archive_files():
        index = (await client.read(GMN_ARCHIVE, max_bytes=2_000_000)).decode("utf-8", errors="replace")
        return sorted(set(re.findall(r'href="(traj_summary_\d{8}_solrange_[\d.-]+\.txt)"', index)))
    files = await client.cached(("gmn-archive-index",), 3600, archive_files)
    if day is not None:
        files = [name for name in files if name.startswith(f"traj_summary_{day:%Y%m%d}_")]
        if not files:
            return [], f"No GMN summary is published for {day.isoformat()}."
    else:
        today = datetime.now(UTC).date().strftime("%Y%m%d")
        files = [name for name in files if name[13:21] < today][-7:]
    if not files:
        raise FeedError("The Global Meteor Network archive did not list any dated files.")
    async def day_tracks(name):
        text = await read_text(client, GMN_ARCHIVE + name, max_bytes=40_000_000)
        return await asyncio.to_thread(gmn_trajectories, text, 1000 if day else 250, sample=True)
    features, days = [], 0
    for start in range(0, len(files), 2):
        results = await asyncio.gather(*(day_tracks(name) for name in files[start:start + 2]), return_exceptions=True)
        for result in results:
            if isinstance(result, list):
                features.extend(result)
                days += 1
    if not days:
        raise FeedError("The recent Global Meteor Network files could not be read.")
    if day:
        return features, f"Observed 3D tracks on {day.isoformat()} UTC, sampled to at most 1,000."
    return features, f"Observed 3D tracks sampled across {days} recent GMN archive days, up to 250 per day."


async def satellite_fireballs(client, *_):
    body = await client.read(f"{BOLIDES}/service/event/public", max_bytes=50_000_000)
    return await asyncio.to_thread(bolide_features, body)


def bolide_features(body):
    data = json.loads(body)
    rows = data.get("data")
    if not isinstance(rows, list):
        raise FeedError("NASA's GLM portal did not return its public detections.")
    events = []
    for row in rows:
        if row.get("status") != "PUBLISHED" or str(row.get("humanClassification") or "").casefold() not in {"bolide", ""}:
            continue
        value = row.get("datetime")
        stamp = finite(value)
        time = datetime.fromtimestamp(stamp / 1000, UTC) if stamp and 0 < stamp < 4.1e12 else parse_time(value)
        if time:
            events.append((time, row))
    features = []
    for time, row in sorted(events, key=lambda entry: entry[0], reverse=True)[:1200]:
        features.append(point(row.get("longitude"), row.get("latitude"), row.get("name") or "Orbital fireball", time.strftime("%d %b %Y · %H:%M UTC"),
            url=f"{BOLIDES}/#/eventdetail/{quote(str(row.get('_id') or ''), safe='')}" if row.get("_id") else BOLIDES,
            **{"Event time": iso(time), "Satellite": row.get("detectedBy"),
                "Classification": row.get("humanClassification"), "Confidence": row.get("confidenceRating"),
                "Duration (s)": row.get("duration"), "Beginning height (km)": row.get("beginningAltitude")}))
    return collect(features), "Published fireballs detected by the GOES Geostationary Lightning Mapper. Event locations are reported estimates."


def vector_path(result, epoch):
    match = re.search(r"\$\$SOE\s*(.*?)\s*\$\$EOE", result, re.S)
    path = []
    for line in match[1].splitlines() if match else []:
        columns = line.split(",")
        if len(columns) < 5:
            continue
        x, y, z = (finite(v) for v in columns[2:5])
        if None in (x, y, z):
            continue
        radius = math.sqrt(x*x + y*y + z*z)
        if radius < 6378:
            continue
        lon, lat = overhead(math.degrees(math.atan2(y, x)), math.degrees(math.atan2(z, math.hypot(x, y))), epoch)
        path.append([round(lon, 5), round(lat, 5), round((radius - 6378.137) * 1000)])
    return path


async def flyby_path(client, designation, when):
    async def fetch():
        moment = parse_time(when)
        if moment is None:
            raise FeedError("JPL returned an unknown encounter date.")
        start, end = moment - timedelta(hours=24), moment + timedelta(hours=24)
        data = await read_jpl(client, HORIZONS, {
            "format": "json", "COMMAND": f"'{designation};'", "CENTER": "'500@399'", "EPHEM_TYPE": "VECTORS",
            "REF_PLANE": "FRAME", "OUT_UNITS": "KM-S", "VEC_TABLE": 2, "CSV_FORMAT": "YES",
            # Horizons reads a space as the end of a value unless it stands in quotes.
            "START_TIME": f"'{start:%Y-%m-%d %H:%M}'", "STOP_TIME": f"'{end:%Y-%m-%d %H:%M}'", "STEP_SIZE": "'30 m'",
        })
        path = vector_path(data.get("result") or "", moment)
        if len(path) < 2:
            raise FeedError("JPL Horizons did not supply enough flyby coordinates.")
        return path
    return await client.cached(("horizons-flyby", designation, when), 7 * 86400, fetch)


async def asteroid_flybys(client, *_):
    today = datetime.now(UTC).date()
    rows = jpl_rows(await read_jpl(client, CAD, {"date-min": today.isoformat(),
        "date-max": (today + timedelta(days=30)).isoformat(), "dist-max": "0.015", "sort": "dist",
        "limit": 5, "fullname": "true", "diameter": "true"}))
    features = []
    for row in rows:
        designation = str(row.get("des") or "")
        if not re.fullmatch(r"[\w /-]{1,32}", designation) or not row.get("cd"):
            continue
        when = str(row["cd"])
        # CAD's calendar time is TDB. Convert its month name before sending it to Horizons.
        try:
            moment = datetime.strptime(when, "%Y-%b-%d %H:%M").replace(tzinfo=UTC)
        except ValueError:
            continue
        try:
            coords = await flyby_path(client, designation, iso(moment))
        except (FeedError, httpx.HTTPError, ValueError):
            continue
        distance = finite(row.get("dist"))
        features.append(shape({"type": "LineString", "coordinates": coords},
            (row.get("fullname") or designation).strip(), f"Closest approach {when} TDB",
            url=f"https://ssd.jpl.nasa.gov/tools/sbdb_lookup.html#/?sstr={quote(designation)}",
            **{"Closest approach (TDB)": when, "Distance (lunar distances)": round(distance * 389.172, 2) if distance is not None else None,
               "Relative speed (km/s)": finite(row.get("v_rel")), "Estimated diameter (km)": finite(row.get("diameter"))}))
    if rows and not features:
        raise FeedError("JPL listed close approaches but Horizons did not provide their paths.")
    return collect(features), "Up to five closest encounters over the next month. Each arc spans 48 hours in an Earth-centered frame fixed at the encounter."


def eclipse_lines(text):
    block = re.search(r"<pre[^>]*>(.*?)</pre>", text, re.I | re.S)
    columns = re.compile(r"(\d+)\s+(\d+\.\d)([NS])\s+(\d+)\s+(\d+\.\d)([EW])")
    north, south, middle = [], [], []
    for line in block[1].splitlines() if block else []:
        locations = columns.findall(line)
        if len(locations) != 3:
            continue
        for target, (ld, lm, ns, od, om, ew) in zip((north, south, middle), locations, strict=True):
            target.append([round((float(od) + float(om) / 60) * (-1 if ew == "W" else 1), 5),
                round((float(ld) + float(lm) / 60) * (-1 if ns == "S" else 1), 5)])
    return [north, south, middle] if len(middle) > 3 else []


async def eclipse_paths(client, *_):
    day = datetime.now(UTC).date().isoformat()
    dates = [(date, kind, code) for date, kind, code in ECLIPSES if date >= day and code in {"T", "A"}][:3]
    urls = [f"https://eclipse.gsfc.nasa.gov/SEpath/SEpath2001/SE{datetime.fromisoformat(date):%Y%b%d}{code}path.html"
        for date, _, code in dates]
    async def page(url):
        return (await client.read(url, max_bytes=400_000)).decode("utf-8", errors="replace")
    answers = await asyncio.gather(*(page(url) for url in urls), return_exceptions=True)
    features = []
    for (event_day, kind, _), url, answer in zip(dates, urls, answers, strict=True):
        paths = eclipse_lines(answer) if isinstance(answer, str) else []
        if not paths:
            continue
        features.append(shape({"type": "MultiLineString", "coordinates": paths}, f"{kind} solar eclipse", event_day,
            url=url, **{"Event time": event_day, "Lines": "Northern and southern limits and central path"}))
    if dates and not features:
        raise FeedError("NASA's eclipse path tables did not return usable coordinates.")
    return collect(features), "Upcoming central solar eclipse tracks from NASA. The outer lines mark the visibility limits."


async def solar_measurements(client, *_):
    xray, wind = await asyncio.gather(json_data(client, f"{SWPC}/goes/primary/xrays-6-hour.json"),
        json_data(client, f"{SWPC}/rtsw/rtsw_wind_1m.json"), return_exceptions=True)
    features = []
    for rows, title, accepted, fields in (
        (xray, "GOES X-ray flux", lambda row: row.get("energy") == "0.1-0.8nm" and finite(row.get("flux")) is not None,
            {"X-ray flux (W/m²)": "flux", "Satellite": "satellite"}),
        (wind, "Upstream solar wind", lambda row: row.get("active") and finite(row.get("proton_speed")) is not None,
            {"Proton speed (km/s)": "proton_speed", "Proton density (cm⁻³)": "proton_density", "Proton temperature (K)": "proton_temperature", "Spacecraft": "source"}),
    ):
        matches = [row for row in rows if accepted(row) and parse_time(row.get("time_tag"))] if isinstance(rows, list) else []
        if not matches:
            continue
        row = max(matches, key=lambda row: parse_time(row["time_tag"]))
        moment = parse_time(row["time_tag"])
        lon, lat = subsolar(moment)
        features.append(point(lon, lat, title, f"Sun overhead · {moment:%H:%M} UTC",
            url="https://www.swpc.noaa.gov/products-and-data",
            photo="https://sdo.gsfc.nasa.gov/assets/img/latest/latest_512_0171.jpg" if title == "GOES X-ray flux" else None,
            **{"Observation time": iso(moment),
                **{label: row.get(key) for label, key in fields.items()}}))
    if not features:
        raise FeedError("NOAA did not supply any recent X-ray or solar-wind observations.")
    return collect(features), "Latest GOES X-rays and upstream solar wind, linked to where the Sun was overhead. Measurements were made in space."


WATCH_SOURCES = {
    "scout": ("NASA Scout · unconfirmed objects", "https://cneos.jpl.nasa.gov/scout/"),
    "sentry": ("NASA Sentry · impact monitoring", "https://cneos.jpl.nasa.gov/sentry/"),
    "esa": ("ESA NEOCC · impact monitoring", "https://neo.ssa.esa.int/risk-list"),
    "decays": ("CelesTrak · recent orbital decays", "https://celestrak.org/satcat/decayed-with-last.php"),
}


def risk_row(name, probability, scale, date_range, url):
    risk = finite(probability)
    if not name or risk is None or not 0 <= risk <= 1:
        return None
    return {"name": name, "detail": f"{risk * 100:.3g}% cumulative estimate · Torino {scale or '—'} · {date_range or '—'}", "url": url}


async def watchlist(client, source):
    title, source_url = WATCH_SOURCES[source]
    if source == "scout":
        data = await read_jpl(client, "https://ssd-api.jpl.nasa.gov/scout.api", {})
        notes = "New observations pending confirmation. A Scout NEO score estimates object type, not impact probability."
        rows = [{"name": row["objectName"], "detail": f"{row.get('nObs') or 0} observations · NEO score {row.get('neoScore', '—')}",
                 "url": f"{source_url}#/?desig={quote(row['objectName'])}"} for row in data["data"][:24]]
    elif source == "sentry":
        data = await read_jpl(client, "https://ssd-api.jpl.nasa.gov/sentry.api", {"ps-min": -8})
        notes = "Published cumulative model probabilities for potential future encounters. These values can change with new observations."
        ranked = sorted(data["data"], key=lambda row: finite(row.get("ps_max")) or -100, reverse=True)
        rows = [risk_row(row.get("des"), row.get("ip"), row.get("ts_max"), row.get("range"),
                 f"{source_url}#?des={quote(row.get('des') or '')}") for row in ranked[:24]]
    elif source == "esa":
        url = "https://neo.ssa.esa.int/PSDB-portlet/download?file=esa_risk_list"
        data = await read_text(client, url, max_bytes=1_000_000)
        notes = "ESA's published cumulative impact probabilities. Date ranges refer to the possible encounters in its model."
        rows = []
        for line in data.splitlines()[4:28]:
            columns = [cell.strip() for cell in line.split("|")]
            if len(columns) > 9:
                rows.append(risk_row(columns[0], columns[9], columns[6], columns[8], source_url))
    else:
        from csv import DictReader
        from app.services.feeds.satcat import URL
        text = await read_text(client, URL, max_bytes=12_000_000)
        records = sorted((row for row in DictReader(text.splitlines()) if row.get("DECAY_DATE")),
                         key=lambda row: row["DECAY_DATE"], reverse=True)
        rows = [{"name": row["OBJECT_NAME"], "detail": f"{row['DECAY_DATE']} · NORAD {row['NORAD_CAT_ID']}",
                 "url": f"https://celestrak.org/satcat/table-satcat.php?CATNR={row['NORAD_CAT_ID']}"}
                for row in records[:24]]
        notes = "Cataloged decay dates. The date alone gives no geographic reentry location."
    return {"title": title, "url": source_url, "note": notes, "rows": [row for row in rows if row]}
