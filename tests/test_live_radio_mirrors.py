"""Live radio skips Radio Browser mirrors that answer with an empty or truncated list."""

import asyncio

import httpx

from app.services.feeds import media


class StubClient:
    """Answers each mirror from a table and runs cached() loaders directly."""

    def __init__(self, answers):
        self.answers = answers
        self.asked = []
        self.http = self

    async def get(self, url, **_):
        server = url.split("//")[1].split(".")[0]
        self.asked.append(server)
        status, body = self.answers.get(server, (503, []))
        return httpx.Response(status, json=body, request=httpx.Request("GET", url))

    async def cached(self, _key, _ttl, load):
        return await load()


def station(index):
    return {"name": f"Station {index}", "url_resolved": f"https://radio.test/{index}.mp3", "lastcheckok": 1,
            "codec": "MP3", "geo_lat": 52.5 + index * 1e-4, "geo_long": 13.4, "votes": index}


def test_empty_mirror_is_skipped_and_never_saved(tmp_path, monkeypatch):
    cache = tmp_path / "radio.json"
    cache.write_text('{"at": 9999999999, "stations": []}')  # an empty list saved by an older build
    monkeypatch.setattr(media, "RADIO_CACHE", cache)
    monkeypatch.setattr(media, "RADIO_SERVERS", ("de2", "fi1", "de1"))
    full = [station(i) for i in range(media.RADIO_MIN_STATIONS + 5)]
    client = StubClient({"de2": (503, []), "fi1": (200, []), "de1": (200, full)})
    collection, _note = asyncio.run(media.live_radio(client))
    assert client.asked == ["de2", "fi1", "de1"]
    features = collection["features"] if isinstance(collection, dict) else collection
    assert len(features) == len(full)
    assert '"stations": []' not in cache.read_text()
