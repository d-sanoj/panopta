"""Where the app reads its bundled data from: a refreshed copy when one exists, else the copy shipped in app/data.

Refreshed copies live in .cache/data (git-ignored), written there by app/services/refresh. The shipped files are never
touched by a refresh, so deleting .cache/data always brings back the bundled state. Readers that parse a file once and
keep the result ask `follows` for a cache that is dropped when the file they read is replaced.
"""

import functools
import gzip
import json
import os
from pathlib import Path

from app.core.config import APP_DIR, DATA_DIR

BUNDLED = DATA_DIR
FRESH = Path(os.getenv("DATA_REFRESH_DIR", "").strip() or APP_DIR.parent / ".cache" / "data")


def path(name):
    """The file to read for a data name such as "places/airports.json"."""
    fresh = FRESH / name
    return fresh if fresh.is_file() else BUNDLED / name


def is_fresh(name):
    return (FRESH / name).is_file()


def stamp(name):
    """Changes whenever the file to read changes: which copy it is, and when it was written."""
    chosen = path(name)
    try:
        return str(chosen), chosen.stat().st_mtime_ns
    except FileNotFoundError:
        return str(chosen), 0


def read_bytes(name):
    return path(name).read_bytes()


def read_json(name):
    chosen = path(name)
    if chosen.suffix == ".gz":
        with gzip.open(chosen, "rt", encoding="utf-8") as source:
            return json.load(source)
    return json.loads(chosen.read_text(encoding="utf-8"))


def read_lines(name):
    with path(name).open(encoding="utf-8") as handle:
        return [json.loads(line) for line in handle if line.strip()]


def follows(*names):
    """Cache a function's result until one of these data files is replaced (a refresh lands)."""
    def decorate(function):
        held = {}

        @functools.wraps(function)
        def wrapper(*args):
            key = (args, tuple(stamp(name) for name in names))
            if key not in held:
                if len(held) > 32:
                    held.clear()
                held[key] = function(*args)
            return held[key]

        wrapper.cache_clear = held.clear
        return wrapper
    return decorate
