"""Short-lived snapshot links. Store serialized data so a live refresh cannot change a selection."""

from secrets import token_urlsafe
from time import monotonic

from pydantic_core import to_json

MAX_BYTES = 12_000_000
TTL = 600


class Selections:
    def __init__(self):
        self.entries = {}

    def save(self, result):
        data = to_json(result)
        if len(data) > MAX_BYTES:
            raise ValueError("Selection too large to save. Narrow the search.")
        now = monotonic()
        remaining = MAX_BYTES - len(data)
        used = sum(len(payload) for _, payload in self.entries.values())
        while self.entries:
            oldest = next(iter(self.entries))
            expires, payload = self.entries[oldest]
            if expires > now and used <= remaining and len(self.entries) < 32:
                break
            used -= len(payload)
            del self.entries[oldest]
        key = token_urlsafe(24)
        self.entries[key] = (now + TTL, data)
        return key

    def get(self, key):
        expires, data = self.entries.get(key, (0, None))
        if expires <= monotonic():
            self.entries.pop(key, None)
            return None
        return data


class ResultSets:
    """What recent queries matched, so "which of those is highest" asks about exactly those and not a fresh feed.

    Rows are kept by reference and never changed. The oldest sets go first when too many rows are held."""

    MOST_ROWS, MOST_SETS, KEEP = 40_000, 24, 1800

    def __init__(self):
        self.entries = {}

    def save(self, snapshot, layer):
        now = monotonic()
        key = token_urlsafe(12)
        self.entries[key] = (now + self.KEEP, snapshot, layer)
        while len(self.entries) > 1 and (len(self.entries) > self.MOST_SETS or next(iter(self.entries.values()))[0] <= now
                                         or sum(len(entry[1].features) for entry in self.entries.values()) > self.MOST_ROWS):
            del self.entries[next(iter(self.entries))]
        return key

    def get(self, key):
        expires, snapshot, layer = self.entries.get(key, (0, None, None))
        if expires <= monotonic():
            self.entries.pop(key, None)
            return None, None
        return snapshot, layer
