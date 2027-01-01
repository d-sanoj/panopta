"""Keeps the app's bundled snapshots of public data current on a machine that runs Panopta locally.

Each dataset has a builder that asks its public source again and returns the new file contents. A run writes them to
.cache/data (see app/services/datastore.py), never into app/data, so the shipped copies stay as committed and deleting
.cache/data brings them back. Builders check their own answer (well-known rows present, no sudden collapse in size)
and raise RefreshError instead of writing a broken copy; the previous copy then stays in use.

The server does not run builders itself: some answers are tens of megabytes of JSON, and parsing them would stall the
event loop. A while after startup it starts `python -m app.services.refresh --due` as a low-priority child process,
which refreshes whatever is due and exits. One run at a time is enforced with a lock file, so a reloaded dev server
or a manual run from the command line never overlaps another.
"""

import asyncio
import contextlib
import csv
import fcntl
import gzip
import io
import json
import os
import sys
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx

from app.core.config import APP_DIR
from app.services import datastore

STATE = "refresh-state.json"
LOG = "refresh.log"
USER_AGENT = "Panopta-data-refresh/1.0 (keeps a local copy of public open data; one request at a time)"
# A failed dataset is tried again after this long, not after its whole interval.
RETRY_AFTER = timedelta(hours=6)
# The server waits this long after starting before it looks for due datasets, so the opening view loads first.
START_DELAY = 120
CHECK_EVERY = 3600
RUN_LIMIT = 3 * 3600
STOP_GRACE = 5  # seconds a stopped run has to clean up after itself


class RefreshError(Exception):
    """A source answered with something that must not replace the current copy."""


@dataclass(frozen=True)
class Dataset:
    name: str
    title: str
    files: tuple
    every_days: float
    source: str
    build: object = field(repr=False)
    layers: tuple = ()  # map layers that show it; the server forgets their stored answers when it changes


DATASETS = {}


def dataset(name, title, files, every_days, source, layers=()):
    """Register a builder: a function (Fetcher, log) -> {data name: bytes}; an empty answer means nothing changed."""
    def register(build):
        DATASETS[name] = Dataset(name, title, tuple(files), every_days, source, build, tuple(layers))
        return build
    return register


class Fetcher:
    """Polite HTTP for builders: one request at a time, retries on 429 and 5xx, size limits, readable errors."""

    def __init__(self, transport=None, pause=1.0):
        self.http = httpx.Client(headers={"User-Agent": USER_AGENT}, follow_redirects=True, transport=transport,
                                 timeout=httpx.Timeout(60, connect=15))
        self.pause = pause

    def close(self):
        self.http.close()

    def get(self, url, *, params=None, data=None, headers=None, max_bytes=64_000_000, timeout=60, attempts=4,
            method=None):
        method = method or ("POST" if data is not None else "GET")
        for attempt in range(1, attempts + 1):
            try:
                with self.http.stream(method, url, params=params, data=data, headers=headers,
                                      timeout=httpx.Timeout(timeout, connect=15)) as response:
                    if response.status_code in (429, 500, 502, 503, 504) and attempt < attempts:
                        wait = _retry_after(response.headers.get("retry-after"), 20 * attempt)
                        time.sleep(wait)
                        continue
                    if response.status_code >= 400:
                        raise RefreshError(f"{_host(url)} answered {response.status_code}.")
                    body = bytearray()
                    for chunk in response.iter_bytes():
                        body.extend(chunk)
                        if len(body) > max_bytes:
                            raise RefreshError(f"{_host(url)} sent more than {max_bytes // 1_000_000} MB.")
                    time.sleep(self.pause)
                    return bytes(body), response
            except httpx.TimeoutException as error:
                if attempt == attempts:
                    raise RefreshError(f"{_host(url)} did not answer in time.") from error
            except httpx.TransportError as error:
                if attempt == attempts:
                    raise RefreshError(f"{_host(url)} could not be reached ({type(error).__name__}).") from error
            time.sleep(10 * attempt)
        raise RefreshError(f"{_host(url)} kept refusing the request.")

    def download(self, url, target, *, max_bytes=2_000_000_000, timeout=1800):
        """Stream a large file to disk (a raster archive), never holding it in memory. Returns its size."""
        part = Path(f"{target}.part")
        try:
            with self.http.stream("GET", url, timeout=httpx.Timeout(timeout, connect=15)) as response:
                if response.status_code >= 400:
                    raise RefreshError(f"{_host(url)} answered {response.status_code}.")
                size = 0
                with part.open("wb") as out:
                    for chunk in response.iter_bytes(1 << 20):
                        size += len(chunk)
                        if size > max_bytes:
                            raise RefreshError(f"{_host(url)} sent more than {max_bytes // 1_000_000} MB.")
                        out.write(chunk)
            os.replace(part, target)
            return size
        except httpx.TimeoutException as error:
            raise RefreshError(f"{_host(url)} did not answer in time.") from error
        except httpx.TransportError as error:
            raise RefreshError(f"{_host(url)} could not be reached ({type(error).__name__}).") from error
        finally:
            part.unlink(missing_ok=True)

    def json(self, url, **options):
        body, response = self.get(url, **options)
        try:
            # A few sources carry raw control characters in labels, which strict parsing rejects.
            return json.loads(body.decode("utf-8", "replace"), strict=False)
        except ValueError as error:
            kind = response.headers.get("content-type", "unknown content")
            raise RefreshError(f"{_host(url)} did not send JSON ({kind.split(';')[0]}).") from error

    def text(self, url, **options):
        body, _ = self.get(url, **options)
        return body.decode("utf-8", "replace")

    def sparql(self, endpoint, query, *, timeout=600, max_bytes=400_000_000):
        """Rows of a SPARQL SELECT as dicts of plain values."""
        answer = self.json(endpoint, data={"query": query}, timeout=timeout, max_bytes=max_bytes,
                           headers={"Accept": "application/sparql-results+json"})
        try:
            bindings = answer["results"]["bindings"]
        except (KeyError, TypeError) as error:
            raise RefreshError(f"{_host(endpoint)} sent no query results.") from error
        return [{key: cell.get("value") for key, cell in row.items()} for row in bindings]

    def table(self, endpoint, query, columns, *, timeout=600, max_bytes=200_000_000, attempts=3):
        """The same rows asked for as CSV, a quarter of the size. An answer that breaks off part-way is asked for again."""
        for attempt in range(1, attempts + 1):
            body = self.text(endpoint, data={"query": query}, timeout=timeout, max_bytes=max_bytes, headers={"Accept": "text/csv"})
            rows = _whole_table(body, columns)
            if rows is not None:
                return rows
            if attempt < attempts:
                time.sleep(10 * attempt)
        raise RefreshError(f"{_host(endpoint)} sent an answer that broke off part-way.")


def _whole_table(body, columns):
    """The rows of a CSV answer as dicts, or None unless all of it arrived: an error in mid-answer leaves an odd line."""
    if not body.endswith("\n"):
        return None
    try:
        # A quoted field may hold a line break, so the text goes to the reader whole.
        rows = list(csv.reader(io.StringIO(body, newline=""), strict=True))
    except csv.Error:
        return None
    if not rows or rows[0] != list(columns) or any(len(row) != len(columns) for row in rows):
        return None
    return [dict(zip(columns, row, strict=True)) for row in rows[1:]]


def _retry_after(value, fallback):
    try:
        return min(300, max(1, int(value)))
    except (TypeError, ValueError):
        return fallback


def _host(url):
    return httpx.URL(url).host or url


# State ---------------------------------------------------------------------------------------------------------------

def read_state():
    try:
        return json.loads((datastore.FRESH / STATE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _write_atomic(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.part")
    temporary.write_bytes(data)
    os.replace(temporary, path)


def _save_state(state):
    _write_atomic(datastore.FRESH / STATE, json.dumps(state, indent=1, sort_keys=True).encode())


def _parse(stamp):
    try:
        return datetime.fromisoformat(stamp)
    except (TypeError, ValueError):
        return None


def next_due(item, record):
    """When a dataset should next be asked: its interval after the last success, sooner after a failure."""
    last_ok = _parse(record.get("last_ok"))
    last_try = _parse(record.get("last_try"))
    if record.get("ok") is False and last_try:
        retry = last_try + RETRY_AFTER
        return min(retry, last_ok + timedelta(days=item.every_days)) if last_ok else retry
    if last_ok:
        return last_ok + timedelta(days=item.every_days)
    return None


def is_due(item, record, now=None):
    when = next_due(item, record)
    return when is None or when <= (now or datetime.now(UTC))


def is_recent(item, record, now=None):
    """Whether its source was read so lately that asking again would only burden it: a thirtieth of its interval, an hour at least."""
    last_ok = _parse(record.get("last_ok"))
    return last_ok is not None and record.get("ok") is True and \
        (now or datetime.now(UTC)) - last_ok < max(timedelta(hours=1), timedelta(days=item.every_days / 30))


def status():
    """Every dataset: where its data comes from, which copy the app reads and when it is next asked again."""
    _load_builders()
    state = read_state()
    rows = []
    for item in DATASETS.values():
        record = state.get(item.name, {})
        when = next_due(item, record)
        rows.append({
            "name": item.name, "title": item.title, "source": item.source, "every_days": item.every_days,
            "files": [{"name": name, "copy": "refreshed" if datastore.is_fresh(name) else "bundled"} for name in item.files],
            "last_try": record.get("last_try"), "last_ok": record.get("last_ok"), "ok": record.get("ok"),
            "message": record.get("message"), "counts": record.get("counts"),
            "next": when.isoformat(timespec="seconds") if when else "at the next check",
        })
    return {"enabled": enabled(), "folder": ".cache/data", "running": running(), "datasets": rows}


# Running -------------------------------------------------------------------------------------------------------------

def _load_builders():
    # Importing the builder modules registers them; kept here so the server's import of this package stays light.
    from app.services.refresh import catalogs, maps, places, transit  # noqa: F401


@contextlib.contextmanager
def _lock():
    datastore.FRESH.mkdir(parents=True, exist_ok=True)
    handle = open(datastore.FRESH / ".refresh.lock", "w")  # noqa: SIM115
    for attempt in range(5):
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            break
        except BlockingIOError:
            # `running` holds the lock for a moment while it looks, which is not another refresh.
            if attempt == 4:
                handle.close()
                raise RefreshError("Another refresh is already running.") from None
            time.sleep(0.1)
    try:
        yield
    finally:
        fcntl.flock(handle, fcntl.LOCK_UN)
        handle.close()


def running():
    path = datastore.FRESH / ".refresh.lock"
    if not path.exists():
        return False
    with open(path, "w") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return True
        fcntl.flock(handle, fcntl.LOCK_UN)
    return False


def count_of(data):
    """Rows in a refreshed file, for the status page: a list, a {rows}/{entries}/{models} object or JSON lines."""
    try:
        if data[:2] == b"\x1f\x8b":
            data = gzip.decompress(data)
        if data.lstrip()[:1] == b"{" and b"\n{" in data.strip():
            return sum(1 for line in data.splitlines() if line.strip())
        value = json.loads(data)
    except ValueError:
        return None
    if isinstance(value, list):
        return len(value)
    for key in ("rows", "entries", "models", "results"):
        if isinstance(value, dict) and isinstance(value.get(key), (list, dict)):
            return len(value[key])
    return None


def run(names=None, *, force=False, due_only=False, skip_recent=False, log=print, fetcher=None, progress=None):
    """Refresh the named datasets (all when none are named). Returns {name: (ok, message)}.

    `progress(name, state)` hears how each one goes: now, then updated, same, recent (not asked again) or failed.
    """
    progress = progress or (lambda _name, _state: None)
    _load_builders()
    unknown = [name for name in names or () if name not in DATASETS]
    if unknown:
        raise RefreshError(f"Unknown dataset: {', '.join(unknown)}. Known: {', '.join(DATASETS)}.")
    chosen = [DATASETS[name] for name in names] if names else list(DATASETS.values())
    results = {}
    with _lock():
        own = fetcher is None
        fetcher = fetcher or Fetcher()
        try:
            for item in chosen:
                state = read_state()
                record = state.get(item.name, {})
                if due_only and not force and not is_due(item, record):
                    continue
                if skip_recent and is_recent(item, record):
                    progress(item.name, "recent")
                    continue
                progress(item.name, "now")
                started = time.monotonic()
                record["last_try"] = datetime.now(UTC).isoformat(timespec="seconds")
                log(f"{item.name}: asking {item.source}")
                try:
                    outputs = item.build(fetcher, lambda text, name=item.name: log(f"{name}: {text}")) or {}
                    stray = set(outputs) - set(item.files)
                    if stray:
                        raise RefreshError(f"The builder wrote files it does not own: {', '.join(sorted(stray))}.")
                    for name, data in outputs.items():
                        _write_atomic(datastore.FRESH / name, data)
                    counts = {name: count_of(data) for name, data in outputs.items()}
                    message = ("Updated " + ", ".join(f"{name} ({count:,} rows)" if count is not None else name
                                                      for name, count in counts.items())) if outputs else "No change at the source."
                    record.update(ok=True, last_ok=record["last_try"], message=message, counts=counts or record.get("counts"))
                except RefreshError as error:
                    record.update(ok=False, message=str(error))
                except Exception as error:  # noqa: BLE001 - one broken source must not stop the others
                    record.update(ok=False, message=f"{type(error).__name__}: {error}"[:400])
                record["seconds"] = round(time.monotonic() - started, 1)
                state = read_state()
                state[item.name] = record
                _save_state(state)
                results[item.name] = (record["ok"], record["message"])
                progress(item.name, "failed" if not record["ok"] else "updated" if record["message"].startswith("Updated") else "same")
                log(f"{item.name}: {'ok' if record['ok'] else 'failed'}: {record['message']} ({record['seconds']} s)")
        finally:
            if own:
                fetcher.close()
    return results


# The server's schedule -----------------------------------------------------------------------------------------------

def enabled():
    return os.getenv("DATA_REFRESH", "on").strip().lower() not in {"0", "off", "false", "no"}


def anything_due():
    _load_builders()
    state = read_state()
    return any(is_due(item, state.get(item.name, {})) for item in DATASETS.values())


async def run_child(*options, limit=RUN_LIMIT):
    """One run in a low-priority process of its own. Returns its exit code. Cancelling this stops the process too."""
    log_path = datastore.FRESH / LOG
    log_path.parent.mkdir(parents=True, exist_ok=True)
    # Keep the log short: the last run or two is all anyone reads.
    if log_path.exists() and log_path.stat().st_size > 512_000:
        log_path.write_bytes(log_path.read_bytes()[-128_000:])
    with log_path.open("ab") as output:
        output.write(f"\n== {datetime.now(UTC).isoformat(timespec='seconds')} refresh {' '.join(options)}\n".encode())
        output.flush()
        process = await asyncio.create_subprocess_exec(
            sys.executable, "-m", "app.services.refresh", *options, cwd=str(APP_DIR.parent),
            stdout=output, stderr=output, preexec_fn=lambda: os.nice(10))
        try:
            return await asyncio.wait_for(process.wait(), limit)
        except (TimeoutError, asyncio.CancelledError):
            # A server that stops (or a run past its limit) takes its child with it; the lock frees with the process.
            with contextlib.suppress(ProcessLookupError):
                process.terminate()
                try:
                    await asyncio.wait_for(process.wait(), STOP_GRACE)
                except TimeoutError:
                    process.kill()
            raise


async def schedule():
    """Check for due datasets a while after startup and every hour after that; run them in a child process."""
    if not enabled():
        return
    await asyncio.sleep(START_DELAY)
    while True:
        try:
            if anything_due() and not running():
                await run_child("--due")
        except TimeoutError:
            pass  # the refresh took too long and was stopped: it is due again next time
        except OSError as error:
            print(f"Data refresh could not start: {error}", file=sys.stderr)
        await asyncio.sleep(CHECK_EVERY)
