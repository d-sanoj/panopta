"""Ship replay from NOAA AccessAIS extracts (CC0): CSV or GeoParquet in, compact vessel tracks out.

NOAA's daily nationwide files are no longer online; AccessAIS (coast.noaa.gov/accessais) cuts an area and
time range on request and emails a download link. A person drops that file on the globe; this module reads
it (any of NOAA's column spellings, a zip around it, positions as columns or as a WKB point geometry),
keeps one fix every 30 s per vessel, and returns tracks the browser interpolates as its replay plays.

Output: {"start": unix s, "end": unix s, "vessels": [{"mmsi", "name", "type", "length",
         "points": [[seconds after start, lon, lat, knots, course], ...]}], "fixes": n, "dropped": n}
"""

import io
import math
import zipfile

import numpy as np

from app.services.feeds.geo import ais_ship_type
from app.services.feeds.http import FeedError

MAX_BYTES = 300 * 1024 * 1024
MAX_VESSELS = 4000
MAX_POINTS = 600_000
STEP_S = 30

# NOAA has spelled its columns several ways over the years (BaseDateTime, base_date_time, ...).
ALIASES = {
    "mmsi": ("mmsi",),
    "time": ("basedatetime", "timestamp", "datetime", "time", "date"),
    "lat": ("lat", "latitude", "y"),
    "lon": ("lon", "long", "longitude", "x"),
    "sog": ("sog", "speed"),
    "cog": ("cog", "course"),
    "heading": ("heading",),
    "name": ("vesselname", "name", "shipname"),
    "type": ("vesseltype", "shiptype", "type"),
    "length": ("length",),
    "geometry": ("geometry", "geom", "wkb_geometry"),
}


def _key(name):
    return "".join(ch for ch in str(name).lower() if ch.isalnum())


def _unwrap(body, name):
    """The CSV or Parquet inside a zip (AccessAIS and older NOAA files come zipped), else the body itself."""
    if body[:4] != b"PK\x03\x04":
        return body, name
    with zipfile.ZipFile(io.BytesIO(body)) as archive:
        members = [m for m in archive.infolist() if m.filename.lower().endswith((".csv", ".parquet", ".geoparquet"))]
        if not members:
            raise FeedError("The zip file holds no CSV or Parquet file.")
        member = max(members, key=lambda m: m.file_size)
        if member.file_size > MAX_BYTES * 3:
            raise FeedError("The file inside the zip is too large to replay (over 900 MB).")
        return archive.read(member), member.filename


def read_table(body, name=""):
    import pyarrow.csv as pacsv
    import pyarrow.parquet as pq

    body, name = _unwrap(body, name)
    try:
        if body[:4] == b"PAR1":
            return pq.read_table(io.BytesIO(body))
        return pacsv.read_csv(io.BytesIO(body))
    except Exception as error:
        raise FeedError("The file could not be read as AIS CSV or Parquet.") from error


def _column(table, field):
    names = {_key(column): column for column in table.column_names}
    for alias in ALIASES[field]:
        if alias in names:
            return table.column(names[alias])
    return None


def _seconds(column):
    import pyarrow as pa
    import pyarrow.compute as pc

    if pa.types.is_timestamp(column.type):
        return pc.cast(pc.cast(column, pa.timestamp("s")), pa.int64()).to_numpy(zero_copy_only=False).astype(np.float64)
    if pa.types.is_integer(column.type) or pa.types.is_floating(column.type):
        values = column.to_numpy(zero_copy_only=False).astype(np.float64)
        return values / 1000 if np.nanmedian(values) > 1e11 else values
    text = pc.cast(column, pa.string())
    for pattern in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y/%m/%d %H:%M:%S", "%d/%m/%Y %H:%M:%S"):
        try:
            parsed = pc.strptime(pc.utf8_slice_codeunits(text, 0, 19), format=pattern, unit="s", error_is_null=True)
        except Exception:
            continue
        if parsed.null_count < len(parsed):
            return pc.cast(parsed, pa.int64()).to_numpy(zero_copy_only=False).astype(np.float64)
    raise FeedError("The file's times are in a format the replay does not understand.")


def _numbers(column, size):
    if column is None:
        return np.full(size, np.nan)
    import pyarrow.compute as pc
    import pyarrow as pa

    try:
        return pc.cast(column, pa.float64(), safe=False).to_numpy(zero_copy_only=False).astype(np.float64)
    except Exception:
        return np.full(size, np.nan)


def _positions(table, size):
    lat, lon = _column(table, "lat"), _column(table, "lon")
    if lat is not None and lon is not None:
        return _numbers(lon, size), _numbers(lat, size)
    geometry = _column(table, "geometry")
    if geometry is None:
        raise FeedError("The file has no LAT/LON columns or point geometry.")
    from app.services.library import wkb_point

    lons, lats = np.full(size, np.nan), np.full(size, np.nan)
    for index, value in enumerate(geometry.to_pylist()):
        point = wkb_point(value) if value else None
        if point:
            lons[index], lats[index] = point
    return lons, lats


def tracks(body, name=""):
    if len(body) > MAX_BYTES:
        raise FeedError("The file is larger than 300 MB; request a smaller area or time range from AccessAIS.")
    table = read_table(body, name)
    size = table.num_rows
    if not size:
        raise FeedError("The file has no rows.")
    mmsi_column, time_column = _column(table, "mmsi"), _column(table, "time")
    if mmsi_column is None or time_column is None:
        raise FeedError("The file has no MMSI or BaseDateTime column, so it is not an AIS extract.")
    mmsi = _numbers(mmsi_column, size)
    seconds = _seconds(time_column)
    lons, lats = _positions(table, size)
    sog, cog = _numbers(_column(table, "sog"), size), _numbers(_column(table, "cog"), size)
    ok = np.isfinite(mmsi) & np.isfinite(seconds) & np.isfinite(lons) & np.isfinite(lats) \
        & (np.abs(lats) <= 90) & (np.abs(lons) <= 180) & ~((lats == 0) & (lons == 0))
    if not ok.any():
        raise FeedError("No row in the file has a usable position and time.")
    order = np.lexsort((seconds, mmsi))
    order = order[ok[order]]
    names = _column(table, "name")
    types = _column(table, "type")
    lengths = _numbers(_column(table, "length"), size)
    names = names.to_pylist() if names is not None else None
    types = _numbers(types, size) if types is not None else None
    start, end = float(seconds[order].min()), float(seconds[order].max())

    vessels, total, dropped = [], 0, 0
    boundaries = np.flatnonzero(np.diff(mmsi[order])) + 1
    groups = np.split(order, boundaries)
    groups.sort(key=len, reverse=True)
    for rows in groups:
        if len(vessels) >= MAX_VESSELS or total >= MAX_POINTS:
            dropped += 1
            continue
        points, last = [], -math.inf
        for row in rows:
            t = seconds[row]
            if t - last < STEP_S:
                continue
            last = t
            speed = sog[row] if np.isfinite(sog[row]) and sog[row] < 102.2 else None
            course = cog[row] if np.isfinite(cog[row]) and cog[row] < 360 else None
            points.append([int(t - start), round(float(lons[row]), 5), round(float(lats[row]), 5),
                           None if speed is None else round(float(speed), 1), None if course is None else round(float(course))])
        if not points:
            continue
        first = rows[0]
        code = types[first] if types is not None and np.isfinite(types[first]) else None
        name = names[first] if names else None
        vessels.append({"mmsi": int(mmsi[first]), "name": str(name).strip() if name else None,
                        "type": ais_ship_type(code) if code is not None else None,
                        "length": round(float(lengths[first])) if np.isfinite(lengths[first]) else None, "points": points})
        total += len(points)
    return {"start": int(start), "end": int(end), "vessels": vessels, "fixes": total, "dropped": dropped,
            "attribution": "NOAA Office for Coastal Management and BOEM, AccessAIS (CC0)"}
