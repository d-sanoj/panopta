"""Flight history: every aircraft position Panopta receives, kept for 48 hours, so the world clock can
replay traffic with trails (aircraft streaming out of an airport or a base) instead of only showing now.

No keyless source offers worldwide flight history (the keyless aircraft source in comparable open globes has none
either; OpenSky's history needs an account), so Panopta records its own:

- Everything the live feeds already bring in is stored: OpenSky's worldwide snapshot (one every few
  minutes to ~20 min anonymously) and adsb.lol's 30-second positions around wherever someone is looking.
  Nothing extra is fetched for that.
- "Record traffic here" adds a watch: the server polls adsb.lol around that place every 30 s for up to
  24 hours (four places at most), so an airport or base has dense history even when nobody looks at it.

Stored in SQLite under .cache (one row per aircraft per report time; repeats are ignored), pruned to 48 h.
Queries return tracks per aircraft for an area and time window, optionally only aircraft that came
within a few kilometres of a point (departures, arrivals and overflights of an airfield).
"""

import asyncio
import json
import math
import sqlite3
import threading
import time
from pathlib import Path

from app.core.config import APP_DIR
from app.services.feeds.http import FeedError

DB_PATH = Path(APP_DIR).parent / ".cache" / "flight-history.sqlite3"
WATCH_PATH = Path(APP_DIR).parent / ".cache" / "flight-history-watches.json"
KEEP_S = 48 * 3600
MAX_WATCHES = 4
WATCH_POLL_S = 30
WATCH_MAX_S = 24 * 3600
WATCH_NM = 60  # radius polled around a watched place (nautical miles)
MAX_SPAN_S = 6 * 3600
MAX_AIRCRAFT = 2500

_lock = threading.Lock()
_db: sqlite3.Connection | None = None
_last_prune = 0.0


def _connect() -> sqlite3.Connection:
    global _db
    if _db is None:
        DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        _db = sqlite3.connect(DB_PATH, check_same_thread=False, isolation_level=None)
        _db.execute("PRAGMA journal_mode=WAL")
        _db.execute("PRAGMA synchronous=NORMAL")
        _db.execute("""CREATE TABLE IF NOT EXISTS fixes (
            hex TEXT NOT NULL, t INTEGER NOT NULL, lat REAL NOT NULL, lon REAL NOT NULL,
            alt INTEGER, gs REAL, trk REAL, call TEXT, src TEXT, PRIMARY KEY (hex, t)) WITHOUT ROWID""")
        _db.execute("CREATE INDEX IF NOT EXISTS fixes_time ON fixes (t)")
    return _db


def _number(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def rows_from_adsb(rows: list, now: float, source: str = "adsb.lol") -> list[tuple]:
    """adsb.lol / adsb.fi aircraft rows as fixes (report time = now - seconds since the position)."""
    out = []
    for row in rows or []:
        if not isinstance(row, dict):
            continue
        address = str(row.get("hex") or "").strip().lower()
        lat, lon = _number(row.get("lat")), _number(row.get("lon"))
        if len(address) != 6 or lat is None or lon is None or not (-90 <= lat <= 90 and -180 <= lon <= 180):
            continue
        seen = _number(row.get("seen_pos")) or 0.0
        altitude = row.get("alt_baro")
        alt = 0 if altitude == "ground" else _number(altitude)
        out.append((address, int(now - seen), round(lat, 5), round(lon, 5), None if alt is None else int(alt),
                    _number(row.get("gs")), _number(row.get("track")), str(row.get("flight") or "").strip() or None, source))
    return out


def rows_from_opensky(states: list) -> list[tuple]:
    """OpenSky state vectors as fixes (altitude converted from metres to feet, speed to knots)."""
    out = []
    for row in states or []:
        if not isinstance(row, list) or len(row) < 11:
            continue
        address = str(row[0] or "").strip().lower()
        lon, lat, when = _number(row[5]), _number(row[6]), _number(row[3]) or _number(row[4])
        if len(address) != 6 or lat is None or lon is None or when is None:
            continue
        metres = _number(row[7]) if row[7] is not None else _number(row[13] if len(row) > 13 else None)
        alt = 0 if row[8] else (None if metres is None else int(metres * 3.28084))
        speed = _number(row[9])
        out.append((address, int(when), round(lat, 5), round(lon, 5), alt, None if speed is None else round(speed * 1.94384, 1),
                    _number(row[10]), str(row[1] or "").strip() or None, "opensky"))
    return out


def _store(rows: list[tuple]) -> int:
    global _last_prune
    if not rows:
        return 0
    with _lock:
        db = _connect()
        before = db.total_changes
        db.executemany("INSERT OR IGNORE INTO fixes VALUES (?,?,?,?,?,?,?,?,?)", rows)
        added = db.total_changes - before
        if time.time() - _last_prune > 600:
            _last_prune = time.time()
            db.execute("DELETE FROM fixes WHERE t < ?", (int(time.time() - KEEP_S),))
        return added


async def record(rows: list[tuple]) -> int:
    """Store fixes without holding up the request that brought them (errors are only logged by the caller)."""
    return await asyncio.to_thread(_store, rows)


def _haversine_km(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 12742 * math.asin(min(1.0, math.sqrt(a)))


def _query(west, south, east, north, start, end, near, step):
    with _lock:
        db = _connect()
        cross = west > east  # an area across the antimeridian
        lon_clause = "(lon >= ? OR lon <= ?)" if cross else "lon BETWEEN ? AND ?"
        # Aircraft seen in the area during the window, then their whole track in the window (a little
        # beyond the area, so a trail does not stop at the screen edge).
        hexes = [row[0] for row in db.execute(
            f"SELECT DISTINCT hex FROM fixes WHERE t BETWEEN ? AND ? AND lat BETWEEN ? AND ? AND {lon_clause} LIMIT ?",
            (start, end, south, north, west, east, MAX_AIRCRAFT * 4))]
        tracks = {}
        for chunk in range(0, len(hexes), 500):
            part = hexes[chunk:chunk + 500]
            marks = ",".join("?" * len(part))
            for hex_, t, lat, lon, alt, gs, trk, call, src in db.execute(
                    f"SELECT hex, t, lat, lon, alt, gs, trk, call, src FROM fixes WHERE hex IN ({marks}) AND t BETWEEN ? AND ? ORDER BY hex, t",
                    (*part, start, end)):
                track = tracks.setdefault(hex_, {"call": None, "points": [], "sources": set()})
                points = track["points"]
                if points and t - points[-1][0] < step:
                    continue  # thin dense tracks to one fix per `step` seconds
                points.append([t, lon, lat, alt])
                track["sources"].add(src)
                if call:
                    track["call"] = call
                track.setdefault("gs", gs)
                track.setdefault("trk", trk)
    out = []
    for hex_, track in tracks.items():
        if near:
            lat0, lon0, radius = near
            if not any(_haversine_km(lat0, lon0, p[2], p[1]) <= radius for p in track["points"]):
                continue
        out.append({"hex": hex_, "call": track["call"], "points": track["points"], "sources": sorted(track["sources"])})
    out.sort(key=lambda item: -len(item["points"]))
    return out[:MAX_AIRCRAFT]


async def tracks(west, south, east, north, start, end, near=None):
    if end <= start:
        raise FeedError("The time window is empty.")
    if end - start > MAX_SPAN_S:
        raise FeedError("Ask for at most six hours of history at a time.")
    span = end - start
    step = 10 if span <= 3600 else 20 if span <= 3 * 3600 else 40
    found = await asyncio.to_thread(_query, west, south, east, north, int(start), int(end), near, step)
    return {"start": int(start), "end": int(end), "step": step, "aircraft": found,
            "note": "Recorded by this server from OpenSky (worldwide, every few minutes) and adsb.lol (every 30 s "
                    "near where the map was looked at, or a watched place)."}


def _coverage(west, south, east, north, start, end):
    with _lock:
        db = _connect()
        cross = west > east
        lon_clause = "(lon >= ? OR lon <= ?)" if cross else "lon BETWEEN ? AND ?"
        rows = db.execute(
            f"SELECT (t / 600) * 600 AS bucket, COUNT(*), COUNT(DISTINCT hex) FROM fixes "
            f"WHERE t BETWEEN ? AND ? AND lat BETWEEN ? AND ? AND {lon_clause} GROUP BY bucket ORDER BY bucket",
            (start, end, south, north, west, east)).fetchall()
    return [{"t": bucket, "fixes": fixes, "aircraft": aircraft} for bucket, fixes, aircraft in rows]


async def coverage(west, south, east, north, start, end):
    """Fixes and aircraft per 10 minutes in an area: what the timeline can replay there."""
    return {"buckets": await asyncio.to_thread(_coverage, west, south, east, north, int(start), int(end))}


# --- Watched places ------------------------------------------------------------------------------------
class Watches:
    """Places whose traffic is recorded every 30 s for a while, even with nobody looking."""

    def __init__(self, client, fetch):
        self.client = client
        self.fetch = fetch  # async (client, lat, lon, nm) -> list of adsb rows
        self.items: dict[str, dict] = {}
        self.task: asyncio.Task | None = None
        try:
            saved = json.loads(WATCH_PATH.read_text())
            now = time.time()
            self.items = {item["id"]: item for item in saved if item.get("until", 0) > now}
        except (OSError, ValueError, KeyError, TypeError):
            self.items = {}

    def _save(self):
        try:
            WATCH_PATH.parent.mkdir(parents=True, exist_ok=True)
            WATCH_PATH.write_text(json.dumps(list(self.items.values())))
        except OSError:
            pass  # the watches then last until the restart

    def list(self):
        now = time.time()
        return [dict(item, remaining_s=int(item["until"] - now)) for item in self.items.values() if item["until"] > now]

    def add(self, lat, lon, name, hours):
        now = time.time()
        for item in self.items.values():
            if _haversine_km(lat, lon, item["lat"], item["lon"]) < 20:
                item["until"] = max(item["until"], now + min(WATCH_MAX_S, hours * 3600))
                self._save()
                self.start()
                return item
        live = [item for item in self.items.values() if item["until"] > now]
        if len(live) >= MAX_WATCHES:
            raise FeedError(f"At most {MAX_WATCHES} places can be recorded at once; stop one first.")
        identifier = f"{lat:.3f},{lon:.3f}"
        item = {"id": identifier, "lat": round(lat, 4), "lon": round(lon, 4), "name": (name or "")[:80] or identifier,
                "since": int(now), "until": int(now + min(WATCH_MAX_S, hours * 3600)), "fixes": 0, "error": None}
        self.items[identifier] = item
        self._save()
        self.start()
        return item

    def remove(self, identifier):
        found = self.items.pop(identifier, None)
        self._save()
        return found

    def start(self):
        if self.items and (self.task is None or self.task.done()):
            self.task = asyncio.create_task(self._run())

    async def _run(self):
        while True:
            now = time.time()
            for key in [key for key, item in self.items.items() if item["until"] <= now]:
                self.items.pop(key, None)
                self._save()
            if not self.items:
                return
            for item in list(self.items.values()):
                try:
                    rows = await self.fetch(self.client, item["lat"], item["lon"], WATCH_NM)
                    item["fixes"] += await record(rows_from_adsb(rows, time.time()))
                    item["error"] = None
                    item["last"] = int(time.time())
                except Exception as error:  # an upstream hiccup must never end the recording
                    item["error"] = str(error)[:200] or error.__class__.__name__
            await asyncio.sleep(WATCH_POLL_S)

    def stop(self):
        if self.task:
            self.task.cancel()
