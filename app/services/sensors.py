"""Cameras and radars of imaging satellites (app/data/imaging-sensors.json, which says what its fields mean): which one a
satellite carries, how wide a strip of ground it sees and how far to the side it can look.

The globe draws the strip along the satellite's ground track (swath.js), and its card lists the instrument."""

import json
import re
from functools import lru_cache

from app.core.config import APP_DIR

PATH = APP_DIR / "data" / "imaging-sensors.json"
VIEWS = {"strip": "Continuous strip", "agile": "Tasked, points to targets", "side": "Side-looking radar", "disk": "Geostationary imager"}


@lru_cache(maxsize=1)
def _index():
    """The rows by catalog number, and the name patterns of families that keep growing."""
    rows = json.loads(PATH.read_text(encoding="utf-8"))["sensors"]
    numbers = {number: row for row in rows for number in row.get("norad", ())}
    return numbers, [(re.compile(row["names"], re.IGNORECASE), row) for row in rows if row.get("names")]


@lru_cache(maxsize=20000)
def match(norad: int | None, name: str | None):
    """The sensor of a satellite, or None: by its catalog number, else by its CelesTrak name."""
    numbers, patterns = _index()
    if norad is not None and int(norad) in numbers:
        return numbers[int(norad)]
    text = (name or "").strip()
    return next((row for pattern, row in patterns if pattern.search(text)), None) if text else None


def fields(norad, name):
    """The rows of a satellite's card about its sensor; empty when it has none that is known."""
    row = match(norad, name)
    if not row:
        return {}
    kind = "radar" if row["view"] == "side" else "optical"
    return {"Sensor": f"{row['instrument']} ({kind})", "Platform": row["name"], "Swath (km)": row.get("swath_km"),
            "Best resolution (m)": row.get("best_m"), "Imaging": VIEWS[row["view"]]}


def for_globe(row):
    """What the globe needs to draw where a sensor looks (swath.js)."""
    return row and {"id": row["id"], "name": row["name"], "view": row["view"], "swathKm": row.get("swath_km"), "tiltDeg": row.get("tilt_deg"),
                    "sides": row.get("sides"), "usualSide": row.get("usual"), "reachDeg": row.get("reach_deg"), "stripDeg": row.get("strip_deg")}
