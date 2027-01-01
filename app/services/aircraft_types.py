"""Which aircraft type each ICAO address is, so the globe can draw the right model and symbol.

OpenSky's worldwide snapshot, where almost every aircraft on the globe comes from, carries no type, only
the ADS-B emitter category. Types come from two places:

- adsb.lol's live rows already name each aircraft's type, registration and description. Every one seen is
  remembered here at no extra cost, so an aircraft keeps its type after it leaves adsb.lol's range and is
  seen only in the OpenSky snapshot.
- adsbdb (api.adsbdb.com) looks up an address on request: the globe asks for the untyped aircraft nearest
  the camera, a few dozen at a time, and the card asks for the one it shows.

Answers are kept on disk: a found type for 60 days, a known-unknown address for 7 days. Temporary errors
(timeouts, 5xx, rate limits) are not remembered, so the address is asked again later. adsbdb is a free
community service, so this server sends it at most LOOKUPS_PER_MINUTE requests, four at a time.
"""

import asyncio
import json
import logging
import time
from pathlib import Path

import httpx

from app.core.config import APP_DIR
from app.services import jet_versions

CACHE_PATH = Path(APP_DIR).parent / ".cache" / "aircraft-types.json"
FOUND_S = 60 * 86400
MISSING_S = 7 * 86400
MAX_ENTRIES = 300_000
LOOKUPS_PER_MINUTE = 120
MAX_PER_REQUEST = 40
ADSBDB = "https://api.adsbdb.com/v0/aircraft/"

logger = logging.getLogger(__name__)
_entries: dict[str, dict] | None = None
_dirty = False
_saving: asyncio.Task | None = None
_spent: list[float] = []
_gate = asyncio.Semaphore(4)
_inflight: dict[str, asyncio.Task] = {}


def _valid(address) -> str | None:
    text = str(address or "").strip().lower()
    return text if len(text) == 6 and all(c in "0123456789abcdef" for c in text) else None


def _load() -> dict[str, dict]:
    global _entries
    if _entries is None:
        try:
            saved = json.loads(CACHE_PATH.read_text())
            _entries = saved if isinstance(saved, dict) else {}
        except (OSError, ValueError):
            _entries = {}
    return _entries


def _fresh(entry) -> bool:
    if not isinstance(entry, dict):
        return False
    age = time.time() - entry.get("at", 0)
    return age < (FOUND_S if entry.get("type") else MISSING_S)


def _clean_type(value) -> str | None:
    text = str(value or "").strip().upper()
    return text if 2 <= len(text) <= 4 and text.isalnum() else None


def _store(address, entry):
    global _dirty
    entries = _load()
    entries.pop(address, None)
    entries[address] = entry
    if len(entries) > MAX_ENTRIES:
        for key in list(entries)[: len(entries) - MAX_ENTRIES]:
            entries.pop(key, None)
    _dirty = True


def _save_later():
    """Write the cache a few seconds after the last change, off the event loop."""
    global _saving
    if _saving and not _saving.done():
        return

    async def save():
        global _dirty
        await asyncio.sleep(5)
        if not _dirty:
            return
        _dirty = False
        snapshot = dict(_load())
        try:
            await asyncio.to_thread(_write, snapshot)
        except OSError as error:
            logger.warning("Aircraft types could not be saved: %s", error)

    try:
        _saving = asyncio.get_running_loop().create_task(save())
    except RuntimeError:  # no loop (a script or a test): write now
        _write(dict(_load()))


def _write(snapshot):
    CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
    temporary = CACHE_PATH.with_suffix(".tmp")
    temporary.write_text(json.dumps(snapshot, separators=(",", ":")))
    temporary.replace(CACHE_PATH)


def known(address) -> dict | None:
    """The remembered type of an address: {"type", "registration", "name"}, or None. Where one type code stands for several
    jets and this one is known, also its "version"."""
    entry = _load().get(_valid(address) or "")
    if not _fresh(entry) or not entry.get("type"):
        return None
    found = {key: entry.get(key) for key in ("type", "registration", "name")}
    version = jet_versions.version_of(address, entry["type"], entry.get("name"))
    return {**found, "version": version} if version else found


def remember_rows(rows) -> int:
    """Remember the type of every adsb.lol row that names one. Returns how many were new or changed."""
    changed = 0
    for row in rows or []:
        if not isinstance(row, dict):
            continue
        address, kind = _valid(row.get("hex")), _clean_type(row.get("t"))
        if not address or not kind:
            continue
        entry = {"type": kind, "registration": (str(row.get("r") or "").strip() or None),
                 "name": (str(row.get("desc") or "").strip()[:80] or None), "at": time.time()}
        previous = _load().get(address)
        if previous and previous.get("type") == kind and time.time() - previous.get("at", 0) < 86400:
            continue
        _store(address, entry)
        changed += 1
    if changed:
        _save_later()
    return changed


def remember_details(address, aircraft: dict | None):
    """Remember what an adsbdb answer said (the card's own lookup), found or not."""
    address = _valid(address)
    if not address:
        return
    kind = _clean_type((aircraft or {}).get("icao_type"))
    name = " ".join(str(part).strip() for part in ((aircraft or {}).get("manufacturer"), (aircraft or {}).get("type")) if part).strip()
    _store(address, {"type": kind, "registration": (aircraft or {}).get("registration") or None, "name": name[:80] or None, "at": time.time()})
    _save_later()


def _allowed() -> bool:
    now = time.monotonic()
    while _spent and now - _spent[0] > 60:
        _spent.pop(0)
    if len(_spent) >= LOOKUPS_PER_MINUTE:
        return False
    _spent.append(now)
    return True


async def _ask(client, address):
    async with _gate:
        try:
            response = await client.http.get(ADSBDB + address, timeout=8, headers={"Accept": "application/json"})
        except httpx.HTTPError:
            return None
        if response.status_code == 404:
            remember_details(address, None)
            return None
        if response.status_code != 200:
            return None  # temporary: asked again later
        try:
            payload = response.json()
        except ValueError:
            return None
        inner = payload.get("response") if isinstance(payload, dict) else None
        aircraft = inner.get("aircraft") if isinstance(inner, dict) else None
        remember_details(address, aircraft if isinstance(aircraft, dict) else None)
        return known(address)


async def lookup(client, addresses) -> dict:
    """Types for up to MAX_PER_REQUEST addresses: {address: {"type", "registration", "name"} | None}.

    Remembered answers come straight from the cache; the rest are asked of adsbdb while this minute's
    budget lasts. An address left out of the budget answers None now and can be asked again.
    """
    wanted = list(dict.fromkeys(filter(None, (_valid(a) for a in addresses))))[:MAX_PER_REQUEST]
    answer, ask = {}, []
    for address in wanted:
        entry = _load().get(address)
        if _fresh(entry):
            answer[address] = known(address)
        else:
            ask.append(address)
    tasks = {}
    for address in ask:
        task = _inflight.get(address)
        if task is None:
            if not _allowed():
                answer[address] = None
                continue
            task = asyncio.ensure_future(_ask(client, address))
            _inflight[address] = task
            task.add_done_callback(lambda _t, key=address: _inflight.pop(key, None))
        tasks[address] = task
    if tasks:
        results = await asyncio.gather(*tasks.values(), return_exceptions=True)
        for address, result in zip(tasks, results):
            answer[address] = None if isinstance(result, BaseException) else result
    return answer


def reset_for_tests(path: Path | None = None):
    """Forget the in-memory cache (and point it at another file)."""
    global _entries, _dirty, _gate, CACHE_PATH
    _entries, _dirty = None, False
    _gate = asyncio.Semaphore(4)
    _spent.clear()
    _inflight.clear()
    if path is not None:
        CACHE_PATH = path
