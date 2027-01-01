"""Spacecraft too far out for the orbit lists: TESS, which goes half way to the Moon, and the James Webb telescope.

CelesTrak publishes no elements for them, since the usual orbit model (SGP4) does not hold that far from the Earth. NASA JPL
Horizons gives their tracked and planned positions instead. A table of these, joined by smooth curves, answers the same calls as
an SGP4 satellite, so every orbit, ring, pass and world-clock position is worked out in one way for all.
"""

import asyncio
import json
import math
from datetime import UTC, datetime, timedelta
from time import time
from typing import NamedTuple

import httpx
import numpy as np

from app.core.config import APP_DIR
from app.services.feeds.http import FeedError
from app.services.feeds.space_events import read_jpl

HORIZONS = "https://ssd.jpl.nasa.gov/api/horizons.api"
CACHE_DIR = APP_DIR.parent / ".cache" / "horizons"
FRESH = 3 * 86400  # the tables reach weeks ahead, and the plans behind them change slowly
RETRY = 3600


class Craft(NamedTuple):
    norad: int
    name: str
    target: str     # its number at Horizons
    period: float   # days
    window: float   # days of positions on either side of now
    step: str
    place: str


# A table has to hold one whole round centred on now, and the 30 days either way that the world clock can go.
CRAFT = (
    Craft(43435, "TESS", "-95", 13.70, 34, "1 h", "A long orbit half way to the Moon and back, twice for each round of the Moon"),
    Craft(50463, "JWST (JAMES WEBB)", "-170", 365.25, 190, "12 h",
          "Around the point L2, some 1.5 million km from the Earth on the side away from the Sun; it goes round the Sun with the Earth"),
)
BY_NORAD = {craft.norad: craft for craft in CRAFT}


def of_date(jd, vectors):
    """Vectors on the J2000 equator turned to the equator of their own day (IAU 1976 precession), which sidereal time counts from."""
    t = (np.asarray(jd) - 2451545.0) / 36525
    zeta, z, theta = (np.radians(seconds / 3600) for seconds in (
        2306.2181 * t + 0.30188 * t**2, 2306.2181 * t + 1.09468 * t**2, 2004.3109 * t - 0.42665 * t**2))
    x, y, up = vectors.T
    x, y = x * np.cos(zeta) - y * np.sin(zeta), x * np.sin(zeta) + y * np.cos(zeta)
    x, up = x * np.cos(theta) - up * np.sin(theta), x * np.sin(theta) + up * np.cos(theta)
    return np.column_stack([x * np.cos(z) - y * np.sin(z), x * np.sin(z) + y * np.cos(z), up])


class Track:
    """Positions of one craft over time, asked like an SGP4 satellite (`sgp4.api.Satrec`)."""

    def __init__(self, norad, period_days, jd, positions, velocities):
        self.satnum = norad
        self.no_kozai = 2 * math.pi / (period_days * 1440)  # radians a minute
        self.jd = jd
        self.positions, self.velocities = of_date(jd, positions), of_date(jd, velocities)
        turning = np.cross(self.positions, self.velocities).mean(axis=0)
        self.inclo = math.acos(max(-1.0, min(1.0, turning[2] / np.linalg.norm(turning))))

    def sgp4_array(self, jd, fraction):
        """Errors (0 or 1), positions (km) and velocities (km/s) at many times; 1 is a time outside the table."""
        # The two parts of the time are kept apart until the start is taken off: added up first, they lose half a millisecond.
        since = (np.asarray(jd, dtype=float) - self.jd[0]) + np.asarray(fraction, dtype=float)
        steps = self.jd - self.jd[0]
        errors = ((since < 0) | (since > steps[-1])).astype(np.uint8)
        at = np.clip(np.searchsorted(steps, since, side="right") - 1, 0, len(steps) - 2)
        width = steps[at + 1] - steps[at]
        u, seconds = ((since - steps[at]) / width)[:, None], (width * 86400)[:, None]
        p0, p1, v0, v1 = self.positions[at], self.positions[at + 1], self.velocities[at] * seconds, self.velocities[at + 1] * seconds
        a, b = 2 * p0 - 2 * p1 + v0 + v1, -3 * p0 + 3 * p1 - 2 * v0 - v1
        positions = ((a * u + b) * u + v0) * u + p0
        velocities = ((3 * a * u + 2 * b) * u + v0) / seconds
        positions[errors == 1] = velocities[errors == 1] = np.nan
        return errors, positions, velocities

    def sgp4(self, jd, fraction):
        errors, positions, velocities = self.sgp4_array([jd], [fraction])
        return int(errors[0]), tuple(positions[0].tolist()), tuple(velocities[0].tolist())


def read_table(craft, text):
    """The craft's Track from a Horizons vector table; FeedError when the text holds none."""
    body = str(text).partition("$$SOE")[2].partition("$$EOE")[0]
    rows = []
    for line in body.splitlines():
        cells = line.split(",")
        try:
            row = [float(cells[0]), *(float(cell) for cell in cells[2:8])]
        except (ValueError, IndexError):
            continue
        if len(row) == 7 and all(map(math.isfinite, row)) and (not rows or row[0] > rows[-1][0]):
            rows.append(row)
    if len(rows) < 10:
        raise FeedError(f"JPL Horizons sent no positions for {craft.name}.")
    table = np.array(rows)
    return Track(craft.norad, craft.period, table[:, 0], table[:, 1:4], table[:, 4:7])


async def track(client, craft):
    """The craft's positions around now: from memory, from disk, or from Horizons."""
    file = CACHE_DIR / f"{craft.norad}.json"

    def kept():
        try:
            return read_table(craft, json.loads(file.read_text())["result"])
        except (OSError, ValueError, KeyError, TypeError, FeedError):
            return None

    def useful(held):
        today = time() / 86400 + 2440587.5
        return held is not None and held.jd[0] < today < held.jd[-1] - 1

    async def load():
        held = await asyncio.to_thread(kept)
        if useful(held) and time() - file.stat().st_mtime < FRESH:
            return held
        now = datetime.now(UTC)
        start, stop = (now + timedelta(days=sign * craft.window) for sign in (-1, 1))
        try:
            data = await read_jpl(client, HORIZONS, {
                "format": "json", "COMMAND": f"'{craft.target}'", "OBJ_DATA": "NO", "EPHEM_TYPE": "VECTORS", "CENTER": "'500@399'",
                "REF_PLANE": "FRAME", "OUT_UNITS": "KM-S", "VEC_TABLE": "2", "CSV_FORMAT": "YES", "TIME_TYPE": "UT",
                "START_TIME": f"'{start:%Y-%m-%d %H:%M}'", "STOP_TIME": f"'{stop:%Y-%m-%d %H:%M}'", "STEP_SIZE": f"'{craft.step}'",
            })
            found = read_table(craft, data.get("result") if isinstance(data, dict) else "")
        except (httpx.HTTPError, FeedError, ValueError) as error:
            if useful(held):
                return held
            raise FeedError(f"JPL Horizons did not send the positions of {craft.name}. They will be asked for again.") from error
        try:
            CACHE_DIR.mkdir(parents=True, exist_ok=True)
            file.write_text(json.dumps({"result": data["result"]}))
        except OSError:
            pass  # it is kept in memory
        return found

    return await client.cached(("horizons-craft", craft.norad), RETRY * 6, load)


async def tracks(client):
    """(craft, track) of every one that could be had. One that is missing leaves the others."""
    answers = await asyncio.gather(*(track(client, craft) for craft in CRAFT), return_exceptions=True)
    return [(craft, answer) for craft, answer in zip(CRAFT, answers, strict=True) if isinstance(answer, Track)]
