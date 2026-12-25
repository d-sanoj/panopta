"""The two scripts a connected app's own code runs in: one that draws (visual-sandbox.js) and one that queries.

Each is put together from the parts sandbox/parts.json names and wrapped in one function, so that what the parts call
each other by cannot be reached from the code that runs in it.
"""

from functools import lru_cache
import json

from app.core.config import VIEWS_DIR

EARTH = VIEWS_DIR / "static" / "earth"
# The policy is the worker's own: no request, no import and no worker of its own; only text it was given may become code.
HEADERS = {"Content-Security-Policy": "default-src 'none'; script-src 'unsafe-eval'", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff"}


def parts(kind):
    return [EARTH / name for name in json.loads((EARTH / "sandbox" / "parts.json").read_text())[kind]]


@lru_cache(maxsize=8)
def _joined(files, _changed):
    body = "\n".join(file.read_text() for file in files)
    return f"(() => {{\n{body}\n}})();\n"


def script(kind):
    """The script of one sandbox. It is read again only when a part has changed."""
    files = tuple(parts(kind))
    return _joined(files, tuple(file.stat().st_mtime_ns for file in files))
