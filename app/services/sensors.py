"""Imaging sensors of Earth-observation satellites (app/data/imaging-sensors.json): which platform a
satellite is, how wide a strip of ground its sensor images, and how far to the side it can point.

Matched by exact NORAD number first, then by CelesTrak name pattern in file order. The globe draws the
swath along the satellite's ground track (space.js) and the info panel lists the sensor."""

import json
import re
from functools import lru_cache

from app.core.config import APP_DIR

PATH = APP_DIR / "data" / "imaging-sensors.json"


@lru_cache(maxsize=1)
def _index():
    entries = json.loads(PATH.read_text())["entries"]
    by_norad, patterns = {}, []
    for entry in entries:
        match = entry.get("match") or {}
        for norad in match.get("norad") or []:
            by_norad.setdefault(int(norad), entry)
        pattern = match.get("nameRegex")
        if pattern:
            try:
                patterns.append((re.compile(pattern, re.IGNORECASE), entry))
            except re.error:
                continue
    return by_norad, patterns


@lru_cache(maxsize=20000)
def match(norad: int | None, name: str | None):
    """The sensor entry for a satellite, or None."""
    by_norad, patterns = _index()
    if norad is not None and int(norad) in by_norad:
        return by_norad[int(norad)]
    text = (name or "").strip()
    for pattern, entry in patterns:
        if text and pattern.search(text):
            return entry
    return None


def standard_swath_km(entry):
    modes = entry.get("modes") or []
    index = entry.get("standardMode")
    if isinstance(index, int) and 0 <= index < len(modes):
        width = modes[index].get("swathKm")
        if isinstance(width, (int, float)) and width > 0:
            return width
    width = entry.get("narrowestSwathKm")
    return width if isinstance(width, (int, float)) and width > 0 else None


def best_resolution_m(entry):
    values = [mode.get("gsdM") for mode in entry.get("modes") or [] if isinstance(mode.get("gsdM"), (int, float))]
    return min(values) if values else None


MODE_NAMES = {"continuous_pushbroom": "Continuous strip", "tasked_agile": "Tasked, points to targets",
              "side_looking_sar": "Side-looking radar", "geostationary": "Geostationary imager"}


def fields(norad, name):
    """Info-panel rows for a satellite with a known imaging sensor (empty otherwise)."""
    entry = match(norad, name)
    if not entry:
        return {}
    swath = standard_swath_km(entry)
    resolution = best_resolution_m(entry)
    return {
        "Sensor": f"{entry.get('sensor')} ({entry.get('type')})" if entry.get("sensor") else entry.get("type"),
        "Platform": entry.get("label"),
        "Swath (km)": swath,
        "Best resolution (m)": resolution,
        "Imaging": MODE_NAMES.get(entry.get("imagingMode"), entry.get("imagingMode")),
    }
