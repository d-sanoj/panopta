"""Global 10 m wind from NOAA GFS at 1°, for the animated wind layer.

The NOMADS GRIB filter returns just the U and V components at 10 m (about 160 KB). The newest
model run is picked, at the forecast hour closest to now, and kept for an hour in memory and on disk.
"""

import asyncio
from datetime import UTC, datetime, timedelta
import json
from pathlib import Path
from time import time

import httpx

from app.services.feeds.grib import GribError, read_fields
from app.services.feeds.http import FeedError

FILTER = "https://nomads.ncep.noaa.gov/cgi-bin/filter_gfs_1p00.pl"
CACHE = Path(__file__).resolve().parents[3] / ".cache" / "gfs-wind.json"
TTL = 3600


def candidates(now):
    """Model runs from newest to oldest; a run is usually on NOMADS about 4 hours after its start."""
    cycle = now.replace(minute=0, second=0, microsecond=0, hour=now.hour // 6 * 6)
    for back in range(5):
        run = cycle - timedelta(hours=6 * back)
        hours = max(0, round((now - run).total_seconds() / 3600 / 3) * 3)
        yield run, min(hours, 384)


async def download(client, run, hour, overlay):
    params = {
        "dir": f"/gfs.{run:%Y%m%d}/{run:%H}/atmos", "file": f"gfs.t{run:%H}z.pgrb2.1p00.f{hour:03d}",
        "var_UGRD": "on", "var_VGRD": "on", "lev_10_m_above_ground": "on",
    }
    if overlay == "temperature":
        params.update(var_TMP="on", lev_2_m_above_ground="on")
    elif overlay == "pressure":
        params.update(var_PRMSL="on", lev_mean_sea_level="on")
    response = await client.http.get(FILTER, params=params, timeout=httpx.Timeout(60, connect=8))
    if response.status_code != 200 or not response.content.startswith(b"GRIB"):
        return None
    return response.content


def to_grid(data, run, hour, overlay="none"):
    fields = {grid["parameter"]: (grid, values) for grid, values in read_fields(data)}
    if (2, 2) not in fields or (2, 3) not in fields:
        raise GribError("U and V wind were not both present.")
    grid, u = fields[(2, 2)]
    _, v = fields[(2, 3)]
    scalar = None
    if overlay == "temperature":
        _, values = fields[(0, 0)]
        scalar = [round(value - 273.15, 1) for value in values]
    elif overlay == "pressure":
        _, values = fields[(3, 1)]
        scalar = [round(value / 100, 1) for value in values]
    if scalar is not None and len(scalar) != len(u):
        raise GribError("The GFS colour field uses a different grid.")
    return {
        "nx": grid["ni"], "ny": grid["nj"], "lo1": grid["lo1"], "la1": grid["la1"],
        "dx": (grid["lo2"] - grid["lo1"]) / (grid["ni"] - 1), "dy": (grid["la1"] - grid["la2"]) / (grid["nj"] - 1),
        "u": [round(value, 1) for value in u], "v": [round(value, 1) for value in v],
        "scalar": scalar, "overlay": overlay,
        "run": run.isoformat(), "valid": (run + timedelta(hours=hour)).isoformat(),
        "source": "NOAA GFS 1° 10 m wind via NOMADS",
    }


async def global_wind(client, overlay="none"):
    scalar = overlay in {"temperature", "pressure"}
    overlay = overlay if scalar else "none"
    cache = CACHE.with_stem(f"gfs-{overlay}") if scalar else CACHE
    try:
        cached = json.loads(cache.read_text())
        if time() - cached["saved"] < TTL:
            return cached["grid"]
    except (OSError, ValueError, KeyError):
        cached = None

    async def load():
        now = datetime.now(UTC)
        for run, hour in candidates(now):
            data = await download(client, run, hour, overlay)
            if data:
                try:
                    grid = await asyncio.to_thread(to_grid, data, run, hour, overlay)
                except (GribError, KeyError):
                    continue
                cache.parent.mkdir(parents=True, exist_ok=True)
                cache.write_text(json.dumps({"saved": time(), "grid": grid}))
                return grid
        raise FeedError("No recent GFS run was available.")

    try:
        return await client.cached(("gfs-wind", overlay), TTL, load)
    except (FeedError, GribError, httpx.HTTPError):
        if cached:
            return cached["grid"]
        raise FeedError("Global wind is unavailable right now.")
