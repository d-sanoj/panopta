"""Satellite classes, orbit ground tracks and pass predictions from CelesTrak elements (SGP4).

The elements are read as CSV. The older two-line form has room for five digits, so a list in that form leaves out, without a
word, every satellite catalogued since the numbers passed 99,999 in 2026. Only the amateur observers still write it."""

import asyncio
import csv
import io
import math
import zipfile
from datetime import UTC, datetime, timedelta
from time import time
from typing import Any, NamedTuple

import httpx
import numpy as np
from sgp4.alpha5 import from_alpha5
from sgp4.api import WGS72, Satrec, SatrecArray, jday

from app.core.config import APP_DIR
from app.services import sensors
from app.services.feeds import far_spacecraft, satcat
from app.services.feeds.geo import collect, point
from app.services.feeds.http import FeedError

CACHE_DIR = APP_DIR.parent / ".cache" / "tle"

EARTH_RADIUS = 6378.137
FLATTENING_E2 = 0.00669438
AU_KM = 149_597_870.7

# Keep the former aggregate layer ID so saved scenes and API callers still resolve it.
UNGROUPED = "sat-active"

# One map layer per class. Values are CelesTrak GP groups.
CLASSES = {
    "sat-stations": ("Space stations and visiting craft", ("stations",)),
    "sat-imaging": ("Earth-imaging satellites", ("resource", "planet", "spire")),
    "sat-weather": ("Weather satellites", ("weather",)),
    "sat-gnss": ("Navigation satellites (GPS and others)", ("gnss",)),
    "sat-telecom": ("Telecom satellites (geostationary)", ("geo",)),
    "sat-starlink": ("Starlink satellites", ("starlink",)),
    "sat-debris": ("Satellite debris", ("cosmos-2251-debris", "iridium-33-debris", "fengyun-1c-debris", "cosmos-1408-debris")),
    UNGROUPED: ("Other working satellites", ("active",)),
}

# Satellites the public catalogues leave out (USA-xxx, NROL, NOSS...), from amateur visual observers.
CLASSIFIED = "sat-classified"


class Element(NamedTuple):
    """One satellite's orbit, ready to be asked where it is: `model` is an SGP4 satellite, or a far_spacecraft.Track."""
    name: str
    norad: int
    model: Any


# NORAD ID -> Element, filled as groups load; used for orbit and pass lookups.
ELEMENTS: dict[int, Element] = {}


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


def from_lines(name, line1, line2):
    """An Element from a two-line element set."""
    norad = from_alpha5(line2[2:7].strip())
    return Element(name.strip() or str(norad), norad, Satrec.twoline2rv(line1, line2, WGS72))


SGP4_EPOCH = datetime(1949, 12, 31)
SGP4_NUMBERS = 339_999  # the most the library can write down; it uses the number for nothing else
TURNS = 2 * math.pi / 1440  # revolutions a day -> radians a minute


def from_fields(row):
    """An Element from one row of CelesTrak's CSV (an Orbit Mean-Elements Message); ValueError or KeyError when it is not one."""
    norad = int(row["NORAD_CAT_ID"])
    epoch = datetime.fromisoformat(row["EPOCH"]).replace(tzinfo=None) - SGP4_EPOCH
    model = Satrec()
    model.sgp4init(
        WGS72, "i", norad if norad <= SGP4_NUMBERS else 0, epoch.total_seconds() / 86400, float(row["BSTAR"]),
        float(row["MEAN_MOTION_DOT"]) * TURNS / 1440, float(row["MEAN_MOTION_DDOT"]) * TURNS / 1440**2,
        float(row["ECCENTRICITY"]), math.radians(float(row["ARG_OF_PERICENTER"])), math.radians(float(row["INCLINATION"])),
        math.radians(float(row["MEAN_ANOMALY"])), float(row["MEAN_MOTION"]) * TURNS, math.radians(float(row["RA_OF_ASC_NODE"])))
    return Element((row.get("OBJECT_NAME") or "").strip() or f"NORAD {norad}", norad, model)


def parse_elements(text):
    """Every satellite in CelesTrak's CSV. Its refusals and "No GP data found" are plain sentences, which hold none."""
    if not text.lstrip("\ufeff \r\n").startswith("OBJECT_NAME,"):
        return []
    rows = []
    for row in csv.DictReader(io.StringIO(text.lstrip("\ufeff \r\n"))):
        try:
            rows.append(from_fields(row))
        except (KeyError, TypeError, ValueError, OverflowError, RuntimeError):
            continue  # a line cut short takes nothing else with it
    return rows


async def group_elements(client, group):
    # CelesTrak refuses a repeat download of an unchanged group within about two hours,
    # so elements persist on disk across restarts and serve as a fallback.
    cached_file = CACHE_DIR / f"{group}.csv"
    older_file = cached_file.with_suffix(".tle")  # saved before the newer form was read; it goes once there is a new copy

    def kept():
        try:
            return parse_elements(cached_file.read_text())
        except (OSError, ValueError):
            return []

    def kept_older():
        rows = []
        try:
            for lines in parse_tle(older_file.read_text()):
                rows.append(from_lines(*lines))
        except (OSError, ValueError, IndexError, RuntimeError):
            pass  # what could be read up to the damaged place still helps
        return rows

    async def load():
        # The larger groups take a good part of a second to read, during which the server has to go on answering.
        if cached_file.exists() and time() - cached_file.stat().st_mtime < 7200 and (rows := await asyncio.to_thread(kept)):
            return rows
        urls = [f"https://celestrak.org/NORAD/elements/gp.php?GROUP={group}&FORMAT=CSV"]
        if group == "starlink":
            urls.append("https://celestrak.org/NORAD/elements/supplemental/sup-gp.php?FILE=starlink&FORMAT=CSV")
        for url in urls:
            try:
                text = (await client.read(url, max_bytes=16_000_000)).decode("utf-8", "replace")
            except (httpx.HTTPError, FeedError):
                continue
            if rows := await asyncio.to_thread(parse_elements, text):
                CACHE_DIR.mkdir(parents=True, exist_ok=True)
                cached_file.write_text(text)
                older_file.unlink(missing_ok=True)
                return rows
        if rows := await asyncio.to_thread(kept) or await asyncio.to_thread(kept_older):
            return rows
        raise FeedError("CelesTrak returned no elements for this group. It limits repeat downloads; try again later.")

    rows = await client.cached(("elements-group", group), 7200, load)
    ELEMENTS.update((row.norad, row) for row in rows)
    return rows


async def far_elements(client):
    """The spacecraft no element list holds, with positions from JPL Horizons. None at all is no failure."""
    rows = [Element(craft.name, craft.norad, track) for craft, track in await far_spacecraft.tracks(client)]
    ELEMENTS.update((row.norad, row) for row in rows)
    return rows


async def ungrouped_elements(client):
    # Subtract catalog membership before propagating any orbits. Enabled layers do not affect membership.
    groups = tuple(dict.fromkeys(("visual", *(group for key, (_, entries) in CLASSES.items()
                                             if key != UNGROUPED for group in entries))))

    async def load():
        try:
            active, far, *named = await asyncio.gather(
                group_elements(client, "active"),
                far_elements(client),
                *(group_elements(client, group) for group in groups),
                amateur_elements(client),
            )
        except FeedError as error:
            raise FeedError("Satellite membership is temporarily unavailable. Other working satellites will retry when the catalogs return.") from error
        excluded = {row.norad for group in named for row in group}
        excluded.add(25544)  # The dedicated ISS layer has its own card.
        listed = {row.norad for row in active}
        return [row for row in (*active, *(row for row in far if row.norad not in listed)) if row.norad not in excluded]

    return await client.cached(("elements-ungrouped",), 900, load)


# The two stations, and the modules the catalogue lists by names of their own.
STATIONS = {25544: "International Space Station", 48274: "Tiangong space station"}
MODULES = {36086: 25544, 49044: 25544, 53239: 48274, 54216: 48274}
DOCKED_WITHIN = 1000  # m: a docked ship is given its station's own orbit


def dock(features):
    """Say which craft are docked at a space station, both ways. They all stand at one point, so the map shows the station
    and its card leads to the ships."""
    def place(feature):
        lon, lat = (math.radians(value) for value in feature.geometry["coordinates"][:2])
        reach = (EARTH_RADIUS + feature.properties["Altitude (km)"]) * 1000
        return reach * math.cos(lat) * math.cos(lon), reach * math.cos(lat) * math.sin(lon), reach * math.sin(lat)

    by_norad = {feature.properties["NORAD ID"]: feature for feature in features}
    for norad, name in STATIONS.items():
        station = by_norad.get(norad)
        if station is None:
            continue
        here, ships = place(station), []
        for other in by_norad.values():
            number = other.properties["NORAD ID"]
            if number in STATIONS or math.dist(here, place(other)) > DOCKED_WITHIN:
                continue
            other.properties["_docked_at"] = norad
            other.properties["Part of" if MODULES.get(number) == norad else "Docked at"] = name
            if number not in MODULES:
                ships.append(other)
        ships.sort(key=lambda ship: ship.properties["title"])
        if ships:
            station.properties["Docked here"] = ", ".join(ship.properties["title"] for ship in ships)
            station.properties["_docked"] = [{"norad": ship.properties["NORAD ID"], "title": ship.properties["title"]} for ship in ships]
    return features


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
    label = "Classified satellites (amateur-tracked)" if layer_id == CLASSIFIED else CLASSES[layer_id][0]
    rows = await _rows_for(client, layer_id, [])
    sizes = await satcat.table(client)
    now = datetime.now(UTC)
    jd, fraction = julian(now)
    sidereal = gmst(jd, fraction)
    seen = {}
    for name, norad, model in rows:
        if norad in seen:
            continue
        try:
            error, position, _velocity = model.sgp4(jd, fraction)
        except (ValueError, RuntimeError):
            continue
        if error:
            continue
        lat, lon, altitude = geodetic(position, sidereal)
        period = 2 * math.pi / model.no_kozai if model.no_kozai else None
        craft = far_spacecraft.BY_NORAD.get(norad)
        seen[norad] = point(
            lon, lat, name, f"{label} · predicted position",
            url=f"https://celestrak.org/satcat/table-satcat.php?CATNR={norad}",
            **{"NORAD ID": norad, "Class": label, "Altitude (km)": round(altitude, 1),
               "Period (min)": round(period, 1) if period else None,
               "Inclination (°)": round(math.degrees(model.inclo), 1), "Position time": now.isoformat(),
               **({"Orbit": craft.place, "Position source": "NASA JPL Horizons"} if craft else {}),
               **sensors.fields(norad, name),
               **ahead(model, now), **satcat.fields(norad, name, sizes)},
        )
    features = dock(collect(seen.values())) if layer_id == "sat-stations" else collect(seen.values())
    if layer_id == CLASSIFIED:
        return features, (f"{len(features):,} objects the public catalogues leave out, from element sets kept by amateur "
                          "observers (SeeSat-L, Mike McCants). Positions are SGP4 predictions and can be off by minutes.")
    if layer_id == UNGROUPED:
        return features, f"{len(features):,} working satellites that no other satellite layer lists. Positions are SGP4 predictions."
    return features, f"{len(features):,} {label} from CelesTrak. Positions are SGP4 predictions."


async def elements_for(client, norad):
    if norad in ELEMENTS:
        return ELEMENTS[norad]

    if craft := far_spacecraft.BY_NORAD.get(norad):
        ELEMENTS[norad] = Element(craft.name, norad, await far_spacecraft.track(client, craft))
        return ELEMENTS[norad]

    async def load():
        url = f"https://celestrak.org/NORAD/elements/gp.php?CATNR={norad}&FORMAT=CSV"
        rows = parse_elements((await client.read(url)).decode("utf-8", "replace"))
        if not rows:
            raise FeedError("No orbital elements for that NORAD ID.")
        return rows[0]

    row = await client.cached(("elements-one", norad), 7200, load)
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


async def orbit_track(client, norad, start=None):
    """One orbit (at most a day) from `start` (default now): the ground track for drawing, and the samples
    with altitude and time for the sensor swath."""
    name, _norad, model = await elements_for(client, norad)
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
        "ring": orbit_ring(model, start, period),
        "ring_epoch": start.timestamp(),
        "ring_seconds": round(period * 60, 3),
        "type": "Feature",
        "geometry": {"type": "MultiLineString", "coordinates": lines},
        "properties": {"title": name, "NORAD ID": norad, "Period (min)": round(period, 1), "start": start.isoformat()},
        "track": track,
        "sensor": sensors.for_globe(sensors.match(norad, name)),
    }


def orbit_ring(model, epoch, period_min, steps=360):
    """The orbit itself, as a closed ring in space: one period centred on `epoch`, every sample turned into
    Earth-fixed coordinates with the Earth's rotation frozen at `epoch`. A ground track turned at each sample's
    own time drifts west by the Earth's turn during the orbit (about 24 degrees for a low orbit) and never
    closes; this does, at the satellite's real height all round (an elliptical orbit is not a circle). The
    browser turns it with the Earth (7.292e-5 rad/s about the pole) as time passes since `epoch`, so the
    satellite stays on it. The ring drifts only by the slow J2 precession."""
    jd0, fraction0 = julian(epoch)
    sidereal = gmst(jd0, fraction0)
    # Only the Earth-relative forecast is limited to a day. CXO takes over two.
    span = period_min * 60
    ring = []
    for step in range(steps):
        moment = epoch + timedelta(seconds=span * (step / steps - 0.5))
        jd, fraction = julian(moment)
        error, position, _ = model.sgp4(jd, fraction)
        if error:
            continue
        lat, lon, alt = geodetic(position, sidereal)
        ring.append([round(lon, 6), round(lat, 6), round(alt * 1000, 1)])  # to a decimetre: the camera can be this close
    # Repeat the first vertex so orbital precession leaves no visible seam.
    if len(ring) == steps and ring:
        ring.append(ring[0].copy())
    return ring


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
    name, _norad, model = await elements_for(client, norad)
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
    if layer_id == UNGROUPED:
        return await ungrouped_elements(client)
    if layer_id == CLASSIFIED:
        return await amateur_elements(client)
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


MAX_CLASS_RINGS = 240


async def class_rings(client, layer_id, when, steps=96, limit=MAX_CLASS_RINGS):
    """The orbits of a whole class at once (every GPS satellite, every weather satellite...), as closed rings
    like `orbit_ring`: Earth's rotation frozen at `when`, so the browser turns them all with one angle.
    Shows the shape of a constellation: its planes, inclinations and heights. A class larger than `limit`
    (Starlink, debris) is thinned evenly by NORAD number, and says so."""
    rows = await _rows_for(client, layer_id, [])
    by_norad = {}
    for row in rows:
        if row.model.no_kozai:
            by_norad.setdefault(row.norad, row)
    if not by_norad:
        raise FeedError("No usable orbital elements for this class.")
    order = [by_norad[norad] for norad in sorted(by_norad)]
    total = len(order)
    if total > limit:
        order = [order[round(k * (total - 1) / max(1, limit - 1))] for k in range(limit)]
    jd0, fraction0 = julian(when)
    sidereal = gmst(jd0, fraction0)
    rings = []
    for name, norad, model in order:
        period = 2 * math.pi / model.no_kozai * 60  # seconds
        offsets = (np.arange(steps) / steps - 0.5) * period / 86400.0
        errors, positions, _ = model.sgp4_array(np.full(steps, jd0), fraction0 + offsets)
        good = (errors == 0) & np.isfinite(positions).all(axis=1)
        if good.sum() < steps * 0.8:
            continue
        lat, lon, alt = _geodetic_many(positions[good], sidereal)
        flat = np.column_stack([np.round(lon, 3), np.round(lat, 3), np.round(alt * 1000)]).ravel().tolist()
        if good.all():
            flat.extend(flat[:3])
        rings.append({"id": norad, "name": name, "alt_km": round(float(np.median(alt)), 1), "points": flat})
    return {"layer": layer_id, "epoch": when.timestamp(), "total": total, "shown": len(rings), "rings": rings}


async def positions_at(client, layer_id, when, ahead=60, ids=()):
    """Every satellite of a layer at `when` (UTC datetime) and `ahead` seconds later, for the world clock.

    Returns {"time", "ahead", "ids", "now", "next"}: `now` and `next` are flat [lon, lat, alt_km, ...]
    lists in the order of `ids` (NORAD numbers). Satellites SGP4 cannot place at that time are left out.
    """
    shift = abs((when - datetime.now(UTC)).total_seconds())
    if shift > MAX_SHIFT_DAYS * 86400:
        raise ValueError(f"Satellite positions are only predicted within {MAX_SHIFT_DAYS} days of now.")
    rows = await _rows_for(client, layer_id, list(ids))
    out = {"time": round(when.timestamp(), 3), "ahead": ahead, "ids": [], "now": [], "next": []}
    if not rows and layer_id == UNGROUPED:
        return out
    by_norad = {}
    for row in rows:
        by_norad.setdefault(row.norad, row)
    if not by_norad:
        raise FeedError("No usable orbital elements for this layer.")
    # SGP4 satellites go through the library all at once; those with a table of positions answer one by one.
    near = [row for row in by_norad.values() if isinstance(row.model, Satrec)]
    far = [row for row in by_norad.values() if not isinstance(row.model, Satrec)]
    norads = [row.norad for row in (*near, *far)]
    times = [when, when + timedelta(seconds=ahead)]
    jds = np.array([julian(moment)[0] for moment in times])
    fractions = np.array([julian(moment)[1] for moment in times])
    parts = [SatrecArray([row.model for row in near]).sgp4(jds, fractions)[:2]] if near else []
    parts += [tuple(part[None] for part in row.model.sgp4_array(jds, fractions)[:2]) for row in far]
    errors, positions = (np.concatenate(column) for column in zip(*parts, strict=True))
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


# --- Classified satellites from amateur observers -------------------------------------------------

AMATEUR_FILES = (("classfd", "classfd.tle"), ("inttles", "inttles.tle"))  # every object seen; those followed now
AMATEUR_FRESH = 12 * 3600
AMATEUR_RETRY = 2 * 3600
MAX_ELEMENT_AGE = 30 * 86400   # older element sets drift too far to place a satellite
MAX_ELEMENT_LEAD = 86400       # an epoch further ahead is a typo that would always win as newest
_amateur = {"failed": 0.0}      # when the observers' server last failed


def tle_epoch(line1):
    """A TLE epoch (line 1 columns 19-32, YYDDD.DDDDDDDD) as a Unix time, or None."""
    field = str(line1)[18:32].strip()
    try:
        year, day = int(field[:2]), float(field[2:])
    except ValueError:
        return None
    if not 1 <= day < 367:
        return None
    year += 1900 if year >= 57 else 2000
    return datetime(year, 1, 1, tzinfo=UTC).timestamp() + (day - 1) * 86400


def merge_amateur(texts, now):
    """The newest current element set of each catalogue number across the observers' files."""
    newest = {}
    for text in texts:
        for name, line1, line2 in parse_tle(text):
            epoch = tle_epoch(line1)
            if epoch is None or now - epoch > MAX_ELEMENT_AGE or epoch - now > MAX_ELEMENT_LEAD:
                continue
            try:
                element = from_lines(name, line1, line2)
            except (ValueError, IndexError, RuntimeError):
                continue
            held = newest.get(element.norad)
            if not element.model.error and (held is None or epoch > held[0]):
                newest[element.norad] = (epoch, element, (name.strip(), line1, line2))
    if not newest:
        raise FeedError("The amateur observers' files hold no element sets from the last 30 days.")
    return [(element, lines) for _number, (_epoch, element, lines) in sorted(newest.items())]


async def amateur_elements(client):
    """Element sets for classified satellites, merged from Mike McCants' SeeSat-L files.

    A hobbyist server: it is asked at most every 12 hours, one file after the other, and after a failure
    not again for two hours. The last good copy on disk is used meanwhile (and after a failure)."""
    cached_file = CACHE_DIR / "classified.tle"

    async def load():
        fresh = cached_file.exists() and time() - cached_file.stat().st_mtime < AMATEUR_FRESH
        cooling = time() - _amateur["failed"] < AMATEUR_RETRY
        if not fresh and not cooling:
            try:
                texts = []
                for name, entry in AMATEUR_FILES:
                    body = await client.read(f"https://www.mmccants.org/tles/{name}.zip", max_bytes=2_000_000)
                    with zipfile.ZipFile(io.BytesIO(body)) as archive:
                        member = next((info for info in archive.infolist() if info.filename.lower().endswith(entry)), None)
                        if member is None or member.file_size > 8_000_000:
                            raise FeedError(f"{name}.zip has no {entry}.")
                        text = archive.read(member).decode("ascii", "replace")
                    if not parse_tle(text):
                        raise FeedError(f"{entry} holds no element sets.")
                    texts.append(text)
                rows = merge_amateur(texts, time())
                CACHE_DIR.mkdir(parents=True, exist_ok=True)
                cached_file.write_text("\n".join("\n".join(lines) for _element, lines in rows) + "\n")
                return [element for element, _lines in rows]
            except (httpx.HTTPError, zipfile.BadZipFile, FeedError, OSError):
                _amateur["failed"] = time()
        if cached_file.exists():
            try:
                return [element for element, _lines in merge_amateur([cached_file.read_text()], time())]
            except FeedError:
                pass
        raise FeedError("The amateur observers' element sets (mmccants.org) are unavailable; try again in a couple of hours.")

    rows = await client.cached(("amateur-elements",), 3600, load)
    ELEMENTS.update((row.norad, row) for row in rows)
    return rows
