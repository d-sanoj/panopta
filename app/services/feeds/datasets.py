"""Shared plumbing for the open datasets: switches for opt-in sources, text and table reading, picking the
rows near the map center, and the little astronomy needed to put a sky event over the right place on Earth.

Kept apart from the loaders so each rule is written (and tested) once: every feed module below reads its
upstream through these helpers and the FeedClient, never with its own HTTP code.
"""

import asyncio
import csv
import functools
import gzip
import io
import math
import os
from datetime import UTC, datetime

from app.services.feeds.geo import finite
from app.services.feeds.http import FeedError

EARTH_RADIUS_KM = 6371.0088


def switched_on(variable):
    """Whether an opt-in source is enabled in the environment (1, true, yes or on)."""
    return os.getenv(variable, "").strip().lower() in {"1", "true", "yes", "on"}


async def read_text(client, url, params=None, *, max_bytes=16_000_000, headers=None, encoding="utf-8", timeout=None):
    """An upstream body as text, gunzipped when it is gzip, with a readable error for an HTML error page."""
    body = await client.read(url, params, max_bytes=max_bytes, headers=headers, **({"timeout": timeout} if timeout else {}))
    if body[:2] == b"\x1f\x8b":
        body = await asyncio.to_thread(gzip.decompress, body)
    text = body.decode(encoding, errors="replace")
    head = text.lstrip()[:200].lower()
    if head.startswith("<!doctype html") or head.startswith("<html"):
        raise FeedError("The provider answered with a web page instead of data.")
    return text


def table(text, *, delimiter=",", comment="#"):
    """Rows of a delimited text table as dicts, skipping comment lines before the header.

    Each row also carries its columns under their folded names ("Lat (deg)" as "latdeg"), worked out once
    for the header, so `column` finds a value with a dictionary lookup instead of re-folding every key of
    every row: on a 45,000-row file that is the difference between seconds and a fraction of one."""
    lines = [line for line in text.splitlines() if line.strip() and not (comment and line.lstrip().startswith(comment))]
    reader = csv.reader(io.StringIO("\n".join(lines)), delimiter=delimiter)
    header = next(reader, None)
    if not header:
        return []
    header = [name.strip() for name in header]
    extra = [(index, _fold(name)) for index, name in enumerate(header) if _fold(name) and _fold(name) != name]
    rows = []
    for cells in reader:
        row = dict(zip(header, cells, strict=False))
        for index, folded in extra:
            if index < len(cells) and folded not in row:
                row[folded] = cells[index]
        rows.append(row)
    return rows


def column(row, *names):
    """The first non-empty value among several possible column names (case and spacing ignored)."""
    for name in names:
        value = row.get(name)
        if value in (None, ""):
            value = row.get(_fold(name))
        if value not in (None, ""):
            return value.strip() if isinstance(value, str) else value
    return None


@functools.lru_cache(maxsize=512)
def _fold(name):
    return "".join(ch for ch in str(name).lower() if ch.isalnum())


def distance_km(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(min(1.0, math.sqrt(a)))


def box(lat, lon, radius_km):
    """West, south, east, north in degrees around a point (clamped; not wrapped across 180°)."""
    dlat = radius_km / 111.32
    dlon = radius_km / (111.32 * max(0.05, math.cos(math.radians(lat))))
    return max(-180.0, lon - dlon), max(-90.0, lat - dlat), min(180.0, lon + dlon), min(90.0, lat + dlat)


def nearest(items, lat, lon, radius_km, limit, position=lambda item: item[:2]):
    """The items within `radius_km` of a point, nearest first, at most `limit`. A cheap box test runs before
    the exact distance, so a 45,000-row dataset is filtered in a few milliseconds."""
    west, south, east, north = box(lat, lon, radius_km)
    found = []
    for item in items:
        item_lat, item_lon = position(item)
        if item_lat is None or item_lon is None or not (south <= item_lat <= north and west <= item_lon <= east):
            continue
        distance = distance_km(lat, lon, item_lat, item_lon)
        if distance <= radius_km:
            found.append((distance, item))
    found.sort(key=lambda pair: pair[0])
    return [item for _, item in found[:limit]]


def parse_time(value, *, formats=("%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d")):
    """A timestamp from ISO text, `YYYY-MM-DD hh:mm:ss` (read as UTC) or Unix seconds, as an aware datetime."""
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)) and math.isfinite(value):
        return datetime.fromtimestamp(value / 1000 if value > 1e11 else value, UTC)
    text = str(value).strip().replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(text)
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)
    except ValueError:
        pass
    for pattern in formats:
        try:
            parsed = datetime.strptime(text, pattern)
            return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)
        except ValueError:
            continue
    return None


def iso(moment):
    return moment.astimezone(UTC).isoformat(timespec="seconds").replace("+00:00", "Z") if moment else None


# --- Sky positions ---------------------------------------------------------------------------------------
def julian_day(moment):
    return moment.timestamp() / 86400.0 + 2440587.5


def gmst_degrees(moment):
    """Greenwich mean sidereal time in degrees (IAU 1982; good to a fraction of a second this century)."""
    d = julian_day(moment) - 2451545.0
    t = d / 36525.0
    return (280.46061837 + 360.98564736629 * d + 0.000387933 * t * t - t ** 3 / 38710000.0) % 360.0


def wrap_longitude(lon):
    return ((lon + 180.0) % 360.0) - 180.0


def overhead(ra_degrees, dec_degrees, moment):
    """Where on Earth a sky position (right ascension and declination, degrees) is straight overhead."""
    return wrap_longitude(ra_degrees - gmst_degrees(moment)), max(-90.0, min(90.0, dec_degrees))


def subsolar(moment):
    """Longitude and latitude where the Sun is overhead (NOAA's low-precision formulas, about 0.01°)."""
    n = julian_day(moment) - 2451545.0
    mean_lon = (280.460 + 0.9856474 * n) % 360
    anomaly = math.radians((357.528 + 0.9856003 * n) % 360)
    ecliptic = math.radians(mean_lon + 1.915 * math.sin(anomaly) + 0.020 * math.sin(2 * anomaly))
    obliquity = math.radians(23.439 - 0.0000004 * n)
    ra = math.degrees(math.atan2(math.cos(obliquity) * math.sin(ecliptic), math.cos(ecliptic))) % 360
    dec = math.degrees(math.asin(math.sin(obliquity) * math.sin(ecliptic)))
    return overhead(ra, dec, moment)


def maidenhead(locator):
    """The center of a Maidenhead grid locator (2, 4, 6 or 8 characters) as (lon, lat), or None."""
    text = (locator or "").strip()
    if len(text) < 2 or len(text) % 2:
        return None
    text = text[:8]
    try:
        lon, lat = -180.0, -90.0
        size_lon, size_lat = 20.0, 10.0
        lon += (ord(text[0].upper()) - 65) * size_lon
        lat += (ord(text[1].upper()) - 65) * size_lat
        if not (0 <= ord(text[0].upper()) - 65 < 18 and 0 <= ord(text[1].upper()) - 65 < 18):
            return None
        for index in range(2, len(text), 2):
            pair = text[index:index + 2]
            if index % 4 == 2:  # digits: tenfold division
                if not pair.isdigit():
                    return None
                size_lon, size_lat = size_lon / 10, size_lat / 10
                lon += int(pair[0]) * size_lon
                lat += int(pair[1]) * size_lat
            else:  # letters: 24-fold division
                a, b = ord(pair[0].lower()) - 97, ord(pair[1].lower()) - 97
                if not (0 <= a < 24 and 0 <= b < 24):
                    return None
                size_lon, size_lat = size_lon / 24, size_lat / 24
                lon += a * size_lon
                lat += b * size_lat
        return lon + size_lon / 2, lat + size_lat / 2
    except (IndexError, TypeError):
        return None


class Budget:
    """At most `calls` upstream calls per `seconds`, for providers with a strict rate limit. A loader asks
    before each call; a refusal means "use what is cached and try that one later", never a burst."""

    def __init__(self, calls, seconds, clock=None):
        from app.core.clock import monotonic

        self.calls, self.seconds = calls, seconds
        self.clock = clock or monotonic
        self.stamps = []

    def take(self):
        now = self.clock()
        self.stamps = [stamp for stamp in self.stamps if now - stamp < self.seconds]
        if len(self.stamps) >= self.calls:
            return False
        self.stamps.append(now)
        return True


def summarize_series(title, unit, rows):
    series = []
    for stamp, raw in rows:
        when, value = parse_time(stamp), finite(raw)
        if when and value is not None and value != -999 and abs(value) < 1e8:
            series.append([iso(when), value])
    if not series:
        return {"title": title, "unit": unit, "points": []}
    series.sort()
    if len(series) > 180:
        series = [series[round(i * (len(series) - 1) / 179)] for i in range(180)]
    return {"title": title, "unit": unit, "points": series}
