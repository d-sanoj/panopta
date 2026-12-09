"""Physical size of each orbiting object, for drawing satellites at true scale.

Sources, best first:
1. Published dimensions for a few large, well-documented spacecraft.
2. CelesTrak SATCAT radar cross-section (RCS, m²), turned into the diameter of a sphere with the
   same cross-section. Radar sees the body more than thin solar arrays, so this tends to understate
   spacecraft with large panels.
3. A typical size for the object type (payload, rocket body, debris) when no RCS is published.
"""

import asyncio
import csv
import io
import math
from pathlib import Path
from time import time

URL = "https://celestrak.org/pub/satcat.csv"
CACHE = Path(__file__).resolve().parents[3] / ".cache" / "satcat.csv"
MAX_AGE = 24 * 3600

# NORAD ID -> (largest dimension in meters, basis)
PUBLISHED = {
    25544: (109.0, "Published: ISS truss span (NASA)"),
    20580: (13.2, "Published: Hubble length (NASA)"),
    48274: (55.0, "Published: Tiangong span, approximate (CMSA)"),
}
TYPICAL = {"PAY": 3.0, "R/B": 10.0, "DEB": 0.5, "UNK": 1.0}

_lock = asyncio.Lock()
_table = None  # NORAD ID -> (rcs or None, object type)
_loaded_at = 0.0
_failed_at = 0.0


def _parse(text):
    table = {}
    for row in csv.DictReader(io.StringIO(text)):
        if row.get("DECAY_DATE"):
            continue
        try:
            norad = int(row["NORAD_CAT_ID"])
        except (KeyError, ValueError):
            continue
        try:
            rcs = float(row["RCS"]) if row.get("RCS") else None
        except ValueError:
            rcs = None
        table[norad] = (rcs, row.get("OBJECT_TYPE") or "UNK")
    return table


async def table(client):
    """Catalog rows for objects in orbit, refreshed daily and kept on disk."""
    global _table, _loaded_at, _failed_at
    if _table is not None and time() - _loaded_at < MAX_AGE:
        return _table
    async with _lock:
        if _table is not None and time() - _loaded_at < MAX_AGE:
            return _table
        text = None
        if CACHE.exists() and time() - CACHE.stat().st_mtime < MAX_AGE:
            text = CACHE.read_text()
        elif time() - _failed_at > 1800:
            try:
                response = await client.http.get(URL, timeout=90)
                response.raise_for_status()
                if not response.text.startswith("OBJECT_NAME"):
                    raise ValueError("Unexpected SATCAT format.")
                text = response.text
                CACHE.parent.mkdir(parents=True, exist_ok=True)
                CACHE.write_text(text)
            except Exception:  # noqa: BLE001 - fall back to the previous copy
                _failed_at = time()
        if text is None and CACHE.exists():
            text = CACHE.read_text()
        _table = await asyncio.to_thread(_parse, text) if text else {}
        _loaded_at = time()
    return _table


def size(norad, name, rows):
    """(meters, basis) for one object."""
    if norad in PUBLISHED:
        return PUBLISHED[norad]
    upper = (name or "").upper()
    if upper.startswith("STARLINK"):
        # V2 Mini satellites (from early 2023, NORAD IDs above about 56000) span about 30 m with
        # both arrays; earlier V1.x satellites are about 11 m end to end.
        return (30.0, "Family estimate: Starlink V2 Mini span") if norad >= 56000 else (11.0, "Family estimate: Starlink V1 length")
    rcs, kind = rows.get(norad, (None, "UNK"))
    if rcs and rcs > 0:
        return (round(2 * math.sqrt(rcs / math.pi), 2), "Radar cross-section (CelesTrak SATCAT)")
    return (TYPICAL.get(kind, 1.0), f"Typical for its type ({kind})")


def fields(norad, name, rows):
    meters, basis = size(norad, name, rows)
    return {"Size (m)": meters, "Size basis": basis, "_size_m": meters}
