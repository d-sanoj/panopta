"""Recent positions of vessels, recorded from the AIS layers as the app reads them.

The public AIS feeds give only the latest report per ship, so a track is built here: every time a vessel
layer's snapshot is served, each ship's position is added to its trail (when it moved or time passed).
Trails keep the last 12 hours, at most 400 points each, for at most 20,000 ships; a ship not heard for
12 hours is forgotten. Nothing is written to disk, so a restart starts the trails afresh.
"""

from collections import OrderedDict, deque
from time import time

VESSEL_LAYERS = {"baltic-ais", "norway-ships", "wa-ferries", "aisstream"}
KEEP_SECONDS = 12 * 3600
MAX_POINTS = 400
MAX_SHIPS = 20_000

_trails: "OrderedDict[str, deque]" = OrderedDict()
_names: dict[str, str] = {}


def _key(properties) -> str | None:
    mmsi = properties.get("MMSI")
    if mmsi not in (None, ""):
        return str(mmsi)
    title = properties.get("title")
    return f"name:{title}" if title else None


def record(layer_id: str, features, now: float | None = None) -> None:
    """Add each ship's current position to its trail."""
    if layer_id not in VESSEL_LAYERS:
        return
    now = now or time()
    for feature in features:
        geometry = feature.geometry if hasattr(feature, "geometry") else feature.get("geometry")
        properties = feature.properties if hasattr(feature, "properties") else feature.get("properties")
        if not geometry or geometry.get("type") != "Point" or not properties:
            continue
        key = _key(properties)
        if not key:
            continue
        lon, lat = geometry["coordinates"][:2]
        trail = _trails.get(key)
        if trail is None:
            trail = _trails[key] = deque(maxlen=MAX_POINTS)
        else:
            _trails.move_to_end(key)
        if trail and trail[-1][1] == lon and trail[-1][2] == lat and now - trail[-1][0] < 600:
            continue  # the same report again
        trail.append((now, lon, lat, properties.get("Speed (kt)"), properties.get("Course (°)")))
        _names[key] = properties.get("title") or key
    while len(_trails) > MAX_SHIPS:
        old, _ = _trails.popitem(last=False)
        _names.pop(old, None)
    _forget(now)


def _forget(now: float) -> None:
    for key in [key for key, trail in _trails.items() if trail and now - trail[-1][0] > KEEP_SECONDS]:
        del _trails[key]
        _names.pop(key, None)


def track(key: str, now: float | None = None) -> dict | None:
    """A ship's recorded trail by MMSI (or "name:<title>"), oldest first, or None when unknown."""
    now = now or time()
    _forget(now)
    trail = _trails.get(str(key))
    if not trail:
        return None
    points = [{"time": round(t), "lon": lon, "lat": lat, "speed_kt": speed, "course": course}
              for t, lon, lat, speed, course in trail if now - t <= KEEP_SECONDS]
    return {"id": str(key), "name": _names.get(str(key)), "points": points,
            "note": "Recorded from the AIS layers while this app has been reading them; gaps are times nobody looked."}
