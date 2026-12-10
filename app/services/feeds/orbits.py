"""Satellite classes, orbit ground tracks and pass predictions from CelesTrak elements (SGP4)."""

import math
from datetime import UTC, datetime, timedelta
from time import time

import httpx
import numpy as np
from sgp4.api import WGS72, Satrec, SatrecArray, jday

from app.core.config import APP_DIR
from app.services import sensors
from app.services.feeds import satcat
from app.services.feeds.geo import collect, point
from app.services.feeds.http import FeedError

CACHE_DIR = APP_DIR.parent / ".cache" / "tle"

EARTH_RADIUS = 6378.137
FLATTENING_E2 = 0.00669438
AU_KM = 149_597_870.7

# One map layer per class. Values are CelesTrak GP groups.
CLASSES = {
    "sat-active": ("All active", ("active",)),
    "sat-stations": ("Stations", ("stations",)),
    "sat-imaging": ("Imaging", ("resource", "planet", "spire")),
    "sat-weather": ("Weather", ("weather",)),
    "sat-gnss": ("Navigation (GNSS)", ("gnss",)),
    "sat-telecom": ("Telecom (GEO)", ("geo",)),
    "sat-starlink": ("Starlink", ("starlink",)),
    "sat-debris": ("Debris", ("cosmos-2251-debris", "iridium-33-debris", "fengyun-1c-debris", "cosmos-1408-debris")),
}

# NORAD ID -> (name, line1, line2), filled as groups load; used for orbit and pass lookups.
ELEMENTS = {}


def julian(moment):
    jd, fraction = jday(moment.year, moment.month, moment.day, moment.hour, moment.minute,
                        moment.second + moment.microsecond / 1e6)
    return jd, fraction


def gmst(jd, fraction):
    delta = jd - 2451545.0 + fraction
    centuries = delta / 36525
    return math.radians((280.46061837 + 360.98564736629 * delta + 0.000387933 * centuries**2
                         - centuries**3 / 38710000) % 360)


def geodetic(position, sidereal):
    x, y, z = position
    r = math.hypot(x, y)
    longitude = (math.degrees(math.atan2(y, x) - sidereal) + 180) % 360 - 180
    lat = math.atan2(z, r)
    curvature = EARTH_RADIUS
    for _ in range(5):
        curvature = EARTH_RADIUS / math.sqrt(1 - FLATTENING_E2 * math.sin(lat) ** 2)
        lat = math.atan2(z + curvature * FLATTENING_E2 * math.sin(lat), r)
    altitude = r / math.cos(lat) - curvature if abs(lat) < 1.5 else abs(z) / math.sin(abs(lat)) - curvature * (1 - FLATTENING_E2)
    return math.degrees(lat), longitude, altitude


def parse_tle(text):
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    rows = []
    for index in range(len(lines) - 2):
        name, line1, line2 = lines[index:index + 3]
        if line1.startswith("1 ") and line2.startswith("2 ") and not name.startswith(("1 ", "2 ")):
            rows.append((name, line1, line2))
    return rows


async def group_elements(client, group):
    # CelesTrak refuses a repeat download of an unchanged group within about two hours,
    # so elements persist on disk across restarts and serve as a fallback.
    cached_file = CACHE_DIR / f"{group}.tle"

    async def load():
        if cached_file.exists() and time() - cached_file.stat().st_mtime < 7200:
            return parse_tle(cached_file.read_text())
        urls = [f"https://celestrak.org/NORAD/elements/gp.php?GROUP={group}&FORMAT=TLE"]
        if group == "starlink":
            urls.append("https://celestrak.org/NORAD/elements/supplemental/sup-gp.php?FILE=starlink&FORMAT=tle")
        text, rows = "", []
        for url in urls:
            try:
                text = (await client.read(url, max_bytes=8_000_000)).decode("ascii", "replace")
            except httpx.HTTPError:
                continue
            rows = parse_tle(text)
            if rows:
                break
        if rows:
            CACHE_DIR.mkdir(parents=True, exist_ok=True)
            cached_file.write_text(text)
            return rows
        if cached_file.exists():
            return parse_tle(cached_file.read_text())
        raise FeedError("CelesTrak returned no elements for this group. It limits repeat downloads; try again later.")

    rows = await client.cached(("tle-group", group), 7200, load)
    for name, line1, line2 in rows:
        ELEMENTS[int(line2[2:7])] = (name, line1, line2)
    return rows


AHEAD_SECONDS = 60


def ahead(model, now, seconds=AHEAD_SECONDS):
    """Hidden fields with the predicted position `seconds` later, so the globe can move the
    satellite smoothly between refreshes."""
    later = now + timedelta(seconds=seconds)
    jd, fraction = julian(later)
    try:
        error, position, _velocity = model.sgp4(jd, fraction)
    except (ValueError, RuntimeError):
        return {}
    if error:
        return {}
    lat, lon, altitude = geodetic(position, gmst(jd, fraction))
    return {"_next_lon": round(lon, 5), "_next_lat": round(lat, 5), "_next_alt_km": round(altitude, 2),
            "_next_seconds": seconds, "_time": round(now.timestamp(), 3)}


async def satellite_class(client, *_, layer_id):
    label, groups = CLASSES[layer_id]
    rows = []
    for group in groups:
        try:
            rows.extend(await group_elements(client, group))
        except FeedError:
            continue
    if not rows:
        raise FeedError("CelesTrak did not return elements for this class.")
    sizes = await satcat.table(client)
    now = datetime.now(UTC)
    jd, fraction = julian(now)
    sidereal = gmst(jd, fraction)
    seen = {}
    for name, line1, line2 in rows:
        try:
            model = Satrec.twoline2rv(line1, line2, WGS72)
            error, position, _velocity = model.sgp4(jd, fraction)
        except (ValueError, RuntimeError):
            continue
        if error or model.satnum in seen:
            continue
        lat, lon, altitude = geodetic(position, sidereal)
        period = 2 * math.pi / model.no_kozai if model.no_kozai else None
        seen[model.satnum] = point(
            lon, lat, name, f"{label} · predicted position",
            url=f"https://celestrak.org/satcat/table-satcat.php?CATNR={model.satnum}",
            **{"NORAD ID": model.satnum, "Class": label, "Altitude (km)": round(altitude, 1),
               "Period (min)": round(period, 1) if period else None,
               "Inclination (°)": round(math.degrees(model.inclo), 1), "Position time": now.isoformat(),
               **sensors.fields(model.satnum, name.strip()),
               **ahead(model, now), **satcat.fields(model.satnum, name, sizes)},
        )
    features = collect(seen.values())
    return features, f"{len(features):,} {label.lower()} objects from CelesTrak. Positions are SGP4 predictions."


async def elements_for(client, norad):
    if norad in ELEMENTS:
        return ELEMENTS[norad]

    async def load():
        url = f"https://celestrak.org/NORAD/elements/gp.php?CATNR={norad}&FORMAT=TLE"
        rows = parse_tle((await client.read(url)).decode("ascii", "replace"))
        if not rows:
            raise FeedError("No orbital elements for that NORAD ID.")
        return rows[0]

    row = await client.cached(("tle-one", norad), 7200, load)
    ELEMENTS[norad] = row
    return row


def split_antimeridian(points):
    lines, current = [], []
    for lon, lat in points:
        if current and abs(lon - current[-1][0]) > 180:
            lines.append(current)
            current = []
        current.append([round(lon, 4), round(lat, 4)])
    if current:
        lines.append(current)
    return [line for line in lines if len(line) > 1]


def sensor_for_client(entry):
    """The parts of a sensor entry the globe needs to draw its swath and reach."""
    if not entry:
        return None
    modes = entry.get("modes") or []
    index = entry.get("standardMode")
    standard = modes[index] if isinstance(index, int) and 0 <= index < len(modes) else {}
    return {
        "id": entry.get("id"), "label": entry.get("label"), "sensor": entry.get("sensor"), "type": entry.get("type"),
        "imagingMode": entry.get("imagingMode") or ("continuous_pushbroom" if entry.get("type") != "SAR" else None),
        "swathKm": sensors.standard_swath_km(entry), "maxOffNadirDeg": entry.get("maxOffNadirDeg"),
        "lookSide": entry.get("lookSide"), "usualLookSide": entry.get("usualLookSide"),
        "incidenceDeg": entry.get("incidenceDeg"), "standardIncidenceDeg": standard.get("incidenceDeg"),
        "needsDaylight": entry.get("needsDaylight"), "tasked": entry.get("tasked"),
    }


async def orbit_track(client, norad, start=None):
    """One orbit (at most a day) from `start` (default now): the ground track for drawing, and the samples
    with altitude and time for the sensor swath."""
    name, line1, line2 = await elements_for(client, norad)
    model = Satrec.twoline2rv(line1, line2, WGS72)
    period = 2 * math.pi / model.no_kozai if model.no_kozai else 95.0
    span = min(period, 24 * 60)
    start = start or datetime.now(UTC)
    samples, track = [], []
    for step in range(241):
        seconds = span * 60 * step / 240
        moment = start + timedelta(seconds=seconds)
        jd, fraction = julian(moment)
        error, position, _ = model.sgp4(jd, fraction)
        if error:
            continue
        lat, lon, alt = geodetic(position, gmst(jd, fraction))
        samples.append((lon, lat))
        track.append([round(lon, 4), round(lat, 4), round(alt, 1), round(seconds, 1)])
    lines = split_antimeridian(samples)
    if not lines:
        raise FeedError("The orbit could not be propagated.")
    return {
        "type": "Feature",
        "geometry": {"type": "MultiLineString", "coordinates": lines},
        "properties": {"title": name, "NORAD ID": norad, "Period (min)": round(period, 1), "start": start.isoformat()},
        "track": track,
        "sensor": sensor_for_client(sensors.match(norad, name)),
    }


def sun_vector(jd, fraction):
    n = jd - 2451545.0 + fraction
    mean_longitude = (280.460 + 0.9856474 * n) % 360
    anomaly = math.radians((357.528 + 0.9856003 * n) % 360)
    ecliptic = math.radians(mean_longitude + 1.915 * math.sin(anomaly) + 0.020 * math.sin(2 * anomaly))
    obliquity = math.radians(23.439 - 0.0000004 * n)
    distance = (1.00014 - 0.01671 * math.cos(anomaly) - 0.00014 * math.cos(2 * anomaly)) * AU_KM
    return (distance * math.cos(ecliptic), distance * math.cos(obliquity) * math.sin(ecliptic),
            distance * math.sin(obliquity) * math.sin(ecliptic))


def observer_frame(lat, lon, sidereal):
    phi, theta = math.radians(lat), sidereal + math.radians(lon)
    curvature = EARTH_RADIUS / math.sqrt(1 - FLATTENING_E2 * math.sin(phi) ** 2)
    position = (curvature * math.cos(phi) * math.cos(theta), curvature * math.cos(phi) * math.sin(theta),
                curvature * (1 - FLATTENING_E2) * math.sin(phi))
    up = (math.cos(phi) * math.cos(theta), math.cos(phi) * math.sin(theta), math.sin(phi))
    east = (-math.sin(theta), math.cos(theta), 0.0)
    north = (-math.sin(phi) * math.cos(theta), -math.sin(phi) * math.sin(theta), math.cos(phi))
    return position, up, east, north


def dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def look_angles(sat, lat, lon, sidereal):
    position, up, east, north = observer_frame(lat, lon, sidereal)
    rho = (sat[0] - position[0], sat[1] - position[1], sat[2] - position[2])
    distance = math.sqrt(dot(rho, rho))
    elevation = math.degrees(math.asin(dot(rho, up) / distance))
    azimuth = math.degrees(math.atan2(dot(rho, east), dot(rho, north))) % 360
    return elevation, azimuth, distance


def sunlit(sat, sun):
    sun_length = math.sqrt(dot(sun, sun))
    unit = (sun[0] / sun_length, sun[1] / sun_length, sun[2] / sun_length)
    along = dot(sat, unit)
    if along > 0:
        return True
    perpendicular = (sat[0] - along * unit[0], sat[1] - along * unit[1], sat[2] - along * unit[2])
    return math.sqrt(dot(perpendicular, perpendicular)) > EARTH_RADIUS


def compass(azimuth):
    return ("N", "NE", "E", "SE", "S", "SW", "W", "NW")[round(azimuth / 45) % 8]


async def passes(client, norad, lat, lon, hours=48, minimum=10.0):
    name, line1, line2 = await elements_for(client, norad)
    model = Satrec.twoline2rv(line1, line2, WGS72)
    start = datetime.now(UTC)
    step = 20
    results, current = [], None
    for index in range(int(hours * 3600 / step) + 1):
        moment = start + timedelta(seconds=index * step)
        jd, fraction = julian(moment)
        error, sat, _ = model.sgp4(jd, fraction)
        if error:
            continue
        sidereal = gmst(jd, fraction)
        elevation, azimuth, distance = look_angles(sat, lat, lon, sidereal)
        if elevation >= 0:
            if current is None:
                current = {"rise": moment, "rise_az": azimuth, "peak": moment, "peak_el": elevation,
                           "peak_az": azimuth, "visible": False, "range_km": distance}
            if elevation > current["peak_el"]:
                current.update(peak=moment, peak_el=elevation, peak_az=azimuth, range_km=distance)
            sun = sun_vector(jd, fraction)
            sun_elevation, _, _ = look_angles(sun, lat, lon, sidereal)
            if elevation >= minimum and sun_elevation < -6 and sunlit(sat, sun):
                current["visible"] = True
        elif current is not None:
            current.update(set=moment, set_az=azimuth)
            if current["peak_el"] >= minimum:
                results.append(current)
            current = None
            if len(results) >= 8:
                break
    return {
        "name": name,
        "norad": norad,
        "observer": {"lat": lat, "lon": lon},
        "passes": [
            {
                "rise": item["rise"].isoformat(), "rise_direction": compass(item["rise_az"]),
                "peak": item["peak"].isoformat(), "peak_elevation": round(item["peak_el"], 1),
                "peak_direction": compass(item["peak_az"]),
                "set": item["set"].isoformat(), "set_direction": compass(item["set_az"]),
                "visible": item["visible"], "range_km": round(item["range_km"]),
            }
            for item in results
        ],
        "note": "Visible means the satellite is sunlit, at least 10° up, and the sky is dark (sun below −6°).",
    }


# --- Positions at any time (the world clock) ------------------------------------------------------

MAX_SHIFT_DAYS = 30  # SGP4 from current elements drifts by kilometres a day; past a month it misleads
_MODELS: dict[tuple[str, str], Satrec] = {}


def _model(line1, line2):
    key = (line1, line2)
    model = _MODELS.get(key)
    if model is None:
        if len(_MODELS) > 60_000:
            _MODELS.clear()
        model = _MODELS[key] = Satrec.twoline2rv(line1, line2, WGS72)
    return model


def _geodetic_many(positions, sidereal):
    """Vectorised `geodetic`: positions (n, 3) in km (TEME) -> lat, lon, alt arrays."""
    x, y, z = positions[:, 0], positions[:, 1], positions[:, 2]
    r = np.hypot(x, y)
    lon = (np.degrees(np.arctan2(y, x) - sidereal) + 180) % 360 - 180
    lat = np.arctan2(z, r)
    curvature = np.full_like(lat, EARTH_RADIUS)
    for _ in range(5):
        curvature = EARTH_RADIUS / np.sqrt(1 - FLATTENING_E2 * np.sin(lat) ** 2)
        lat = np.arctan2(z + curvature * FLATTENING_E2 * np.sin(lat), r)
    with np.errstate(divide="ignore", invalid="ignore"):
        altitude = np.where(np.abs(lat) < 1.5, r / np.cos(lat) - curvature,
                            np.abs(z) / np.sin(np.abs(lat)) - curvature * (1 - FLATTENING_E2))
    return np.degrees(lat), lon, altitude


async def _rows_for(client, layer_id, ids):
    if layer_id in CLASSES:
        rows = []
        for group in CLASSES[layer_id][1]:
            try:
                rows.extend(await group_elements(client, group))
            except FeedError:
                continue
        if not rows:
            raise FeedError("CelesTrak did not return elements for this class.")
        return rows
    rows = []
    for norad in ids[:2000]:
        row = ELEMENTS.get(norad)
        if row is None and len(ids) <= 3:
            try:
                row = await elements_for(client, norad)
            except FeedError:
                row = None
        if row:
            rows.append(row)
    if not rows:
        raise FeedError("No orbital elements are loaded for those satellites yet.")
    return rows


async def positions_at(client, layer_id, when, ahead=60, ids=()):
    """Every satellite of a layer at `when` (UTC datetime) and `ahead` seconds later, for the world clock.

    Returns {"time", "ahead", "ids", "now", "next"}: `now` and `next` are flat [lon, lat, alt_km, ...]
    lists in the order of `ids` (NORAD numbers). Satellites SGP4 cannot place at that time are left out.
    """
    shift = abs((when - datetime.now(UTC)).total_seconds())
    if shift > MAX_SHIFT_DAYS * 86400:
        raise ValueError(f"Satellite positions are only predicted within {MAX_SHIFT_DAYS} days of now.")
    rows = await _rows_for(client, layer_id, list(ids))
    seen, models, norads = set(), [], []
    for _name, line1, line2 in rows:
        try:
            model = _model(line1, line2)
        except (ValueError, RuntimeError):
            continue
        if model.satnum in seen:
            continue
        seen.add(model.satnum)
        models.append(model)
        norads.append(model.satnum)
    if not models:
        raise FeedError("No usable orbital elements for this layer.")
    times = [when, when + timedelta(seconds=ahead)]
    jds = np.array([julian(moment)[0] for moment in times])
    fractions = np.array([julian(moment)[1] for moment in times])
    errors, positions, _velocities = SatrecArray(models).sgp4(jds, fractions)
    out = {"time": round(when.timestamp(), 3), "ahead": ahead, "ids": [], "now": [], "next": []}
    columns = []
    for step in range(2):
        lat, lon, alt = _geodetic_many(positions[:, step, :], gmst(jds[step], fractions[step]))
        columns.append((lon, lat, alt))
    ok = (errors[:, 0] == 0) & (errors[:, 1] == 0) & np.isfinite(columns[0][2]) & np.isfinite(columns[1][2])
    for index in np.flatnonzero(ok):
        out["ids"].append(norads[index])
        for key, (lon, lat, alt) in zip(("now", "next"), columns):
            out[key].extend((round(float(lon[index]), 4), round(float(lat[index]), 4), round(float(alt[index]), 1)))
    return out
