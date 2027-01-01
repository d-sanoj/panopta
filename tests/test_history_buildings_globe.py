"""Flight-history watches and routes, OpenStreetMap landmark buildings, and the globe routes (configuration,
countries, keys panel, Wayback releases, the page itself)."""

import asyncio
import json
import time

import pytest

from app.services import buildings, key_store
from app.services import flight_history as fh
from app.services.feeds import more, world
from app.services.feeds.http import FeedError
from feedkit import answer, run


@pytest.fixture(autouse=True)
def history_files(tmp_path, monkeypatch):
    monkeypatch.setattr(fh, "DB_PATH", tmp_path / "history.sqlite3")
    monkeypatch.setattr(fh, "WATCH_PATH", tmp_path / "watches.json")
    monkeypatch.setattr(fh, "_db", None)
    yield tmp_path
    if fh._db is not None:
        fh._db.close()
        fh._db = None


PLANE = {"hex": "abc123", "lat": 51.47, "lon": -0.45, "alt_baro": 3000, "gs": 160, "track": 270, "flight": "BAW1"}


# --- watches -----------------------------------------------------------------------------------

async def test_watches_add_merge_limit_remove(history_files):
    async def fetch(client, lat, lon, nm):
        return []

    watches = fh.Watches(None, fetch)
    first = watches.add(51.47, -0.45, "Heathrow", 2)
    assert first["id"] == "51.470,-0.450" and first["name"] == "Heathrow"
    merged = watches.add(51.48, -0.46, "Heathrow again", 6)  # within 20 km: the same place, recorded longer
    assert merged is first and merged["until"] - merged["since"] == pytest.approx(6 * 3600, abs=2)
    for index in range(3):
        watches.add(10 * index, 100, "", 1)
    with pytest.raises(FeedError, match="At most 4 places"):
        watches.add(-30, -60, "", 1)
    assert len(watches.list()) == 4 and watches.list()[0]["remaining_s"] > 0
    removed, unknown = watches.remove("51.470,-0.450"), watches.remove("nope")
    assert removed and not unknown
    saved = json.loads((history_files / "watches.json").read_text())
    assert len(saved) == 3
    watches.stop()


def test_watches_reload_without_expired_or_broken_files(history_files):
    now = time.time()
    (history_files / "watches.json").write_text(json.dumps([{"id": "a", "until": now + 60, "lat": 0, "lon": 0},
                                                            {"id": "b", "until": now - 60, "lat": 0, "lon": 0}]))
    assert list(fh.Watches(None, None).items) == ["a"]
    (history_files / "watches.json").write_text("not json")
    assert fh.Watches(None, None).items == {}


async def test_watch_loop_records_and_survives_errors(history_files, monkeypatch):
    monkeypatch.setattr(fh, "WATCH_POLL_S", 0)
    calls = []

    async def fetch(client, lat, lon, nm):
        calls.append(nm)
        if len(calls) == 1:
            return [dict(PLANE, seen_pos=0)]
        if len(calls) == 2:
            raise FeedError("adsb.lol is busy.")
        for item in watches.items.values():
            item["until"] = time.time() - 1  # the recording time is over
        return []

    watches = fh.Watches(None, fetch)
    item = watches.add(51.47, -0.45, "Heathrow", 1)
    await asyncio.wait_for(watches.task, 5)
    assert calls == [fh.WATCH_NM] * 3 and item["fixes"] == 1 and watches.items == {}


async def test_tracks_limits_and_coverage(history_files):
    with pytest.raises(FeedError, match="empty"):
        await fh.tracks(-1, 50, 1, 52, 100, 100)
    with pytest.raises(FeedError, match="six hours"):
        await fh.tracks(-1, 50, 1, 52, 0, 7 * 3600)
    now = int(time.time())
    await fh.record(fh.rows_from_adsb([dict(PLANE, seen_pos=0)], now))
    await fh.record(fh.rows_from_adsb([dict(PLANE, hex="def456", lon=179.9, seen_pos=0)], now))
    buckets = (await fh.coverage(-1, 50, 1, 52, now - 60, now + 60))["buckets"]
    assert sum(b["aircraft"] for b in buckets) == 1
    across = (await fh.coverage(179, 50, -179, 52, now - 60, now + 60))["buckets"]  # a box across the antimeridian
    assert sum(b["aircraft"] for b in across) == 1


def test_history_routes(app_with, monkeypatch):
    async def fetch(client, lat, lon, nm):
        return []

    from app.services.feeds import aviation
    monkeypatch.setattr(aviation, "regional_rows", fetch)
    client = app_with()
    now = time.time()
    # The south Pacific: the app records whatever aircraft its startup warm-up loads, so ask where there are none.
    window = {"bbox": "-150,-60,-149,-59", "start": now - 600, "end": now}
    assert client.get("/api/v1/flight-history", params=window).json()["aircraft"] == []
    assert client.get("/api/v1/flight-history", params={**window, "near": "-59.5,-149.5", "radius_km": 10}).status_code == 200
    assert client.get("/api/v1/flight-history", params={**window, "start": now - 7 * 3600}).status_code == 422
    assert client.get("/api/v1/flight-history", params={**window, "bbox": "1,50,-1,40"}).status_code == 422
    assert client.get("/api/v1/flight-history/coverage", params={**window, "start": now - 50 * 3600}).status_code == 422
    assert client.get("/api/v1/flight-history/coverage", params=window).json() == {"buckets": []}
    added = client.post("/api/v1/flight-history/watches", json={"lat": 51.47, "lon": -0.45, "name": "LHR", "hours": 1}).json()
    assert added["name"] == "LHR"
    listing = client.get("/api/v1/flight-history/watches").json()
    assert listing["max"] == 4 and [w["id"] for w in listing["watches"]] == [added["id"]]
    for lat in (10, 20, 30):
        client.post("/api/v1/flight-history/watches", json={"lat": lat, "lon": 0})
    assert client.post("/api/v1/flight-history/watches", json={"lat": 40, "lon": 0}).status_code == 409
    deleted = client.delete(f"/api/v1/flight-history/watches/{added['id']}")
    unknown = client.delete("/api/v1/flight-history/watches/nowhere")
    assert deleted.json() == {"ok": True} and unknown.status_code == 404
    assert client.post("/api/v1/flight-history/watches", json={"lat": 95, "lon": 0}).status_code == 422


# --- landmark buildings ------------------------------------------------------------------------

@pytest.mark.parametrize(("text", "value"), [("12", 12), ("12 m", 12), ("12,5m", 12.5), ("40'", 12.192), ("40 ft", 12.192),
                                             ("10 feet", 3.048), ("tall", None), (None, None)])
def test_meters(text, value):
    assert buildings.meters(text) == (pytest.approx(value) if value is not None else None)


def test_tile_bounds_and_part():
    south, west, north, east = buildings.tile_bounds(8192, 8191)  # the tile just north-east of 0°, 0°
    assert (west, south) == (0, pytest.approx(0, abs=1e-9)) and east == pytest.approx(360 / 2**14) and north == pytest.approx(0.02197, abs=1e-4)
    square = [{"lon": 0, "lat": 0}, {"lon": 0.001, "lat": 0}, {"lon": 0.001, "lat": 0.001}, {"lon": 0, "lat": 0.001}, {"lon": 0, "lat": 0}]
    church = buildings.part({"id": 1, "geometry": square, "tags": {"building": "church", "building:levels": "3", "roof:levels": "1",
                                                                     "roof:shape": " Gabled ", "building:min_level": "1", "building:colour": "#ccc"}})
    assert len(church["ring"]) == 4 and church["roof_shape"] == "gabled" and church["type"] == "church"
    assert church["height"] == pytest.approx(4 * buildings.LEVEL_METERS) and church["min_height"] == pytest.approx(buildings.LEVEL_METERS)
    plain = buildings.part({"id": 2, "geometry": square, "tags": {"building:part": "yes", "height": "20 m", "amenity": "place_of_worship"}})
    assert plain["height"] == 20 and plain["part"] and plain["type"] == "place_of_worship" and plain["roof_shape"] == "flat"
    assert buildings.part({"id": 3, "geometry": square[:3], "tags": {}}) is None


@pytest.fixture
def landmark_state(tmp_path, monkeypatch):
    monkeypatch.setattr(buildings, "CACHE_DIR", tmp_path / "landmarks")
    monkeypatch.setattr(buildings, "_failed", {})
    monkeypatch.setattr(buildings, "_pending", {})
    monkeypatch.setattr(world, "OVERPASS", ["https://overpass.example/api"])
    return tmp_path / "landmarks"


async def test_landmarks_cache_on_disk(feed, landmark_state):
    square = [{"lon": 0, "lat": 0}, {"lon": 0.001, "lat": 0}, {"lon": 0.001, "lat": 0.001}, {"lon": 0, "lat": 0.001}]
    elements = {"elements": [{"type": "way", "id": 7, "geometry": square, "tags": {"building": "yes", "roof:shape": "dome"}},
                             {"type": "way", "id": 7, "geometry": square, "tags": {}}, {"type": "node", "id": 8}]}
    result, calls = await run(buildings.landmarks, feed, 8186, 5448, routes=[("POST", r"overpass\.example", answer(elements))])
    assert [p["roof_shape"] for p in result["parts"]] == ["dome"] and "roof:shape" in calls.calls[0].request.content.decode().replace("%3A", ":")
    again, calls = await run(buildings.landmarks, feed, 8186, 5448)
    assert again == result and calls.calls == [] and (landmark_state / "14-8186-5448.json").exists()


async def test_landmarks_back_off_after_a_failure(feed, landmark_state):
    with pytest.raises(FeedError):
        await run(buildings.landmarks, feed, 1, 1, routes=[("POST", r"overpass\.example", answer("busy", 504))])
    with pytest.raises(FeedError, match="busy"):
        await run(buildings.landmarks, feed, 1, 1)  # no request for ten minutes


# --- globe routes ------------------------------------------------------------------------------

def test_globe_configuration_and_country_hint(app_with):
    client = app_with()
    assert client.get("/api/v1/globe").json().get("country_hint") is None
    assert client.get("/api/v1/globe", headers={"cf-ipcountry": "de"}).json()["country_hint"] == "DE"
    assert client.get("/api/v1/globe", headers={"cf-ipcountry": "XX"}).json().get("country_hint") is None
    countries = client.get("/api/v1/countries")
    assert countries.headers["content-type"] == "application/geo+json" and countries.json()["type"] == "FeatureCollection"


def test_country_facts_route(app_with, monkeypatch):
    client = app_with()

    async def facts(feed, name):
        if name == "Atlantis":
            return None
        if name == "Broken":
            raise RuntimeError("World Bank HTML")
        return {"name": name}

    monkeypatch.setattr(more, "country_facts", facts)
    assert client.get("/api/v1/countries/facts", params={"name": "France"}).json() == {"name": "France"}
    assert client.get("/api/v1/countries/facts", params={"name": "Atlantis"}).status_code == 404
    assert client.get("/api/v1/countries/facts", params={"name": "Broken"}).status_code == 502


def test_keys_panel_is_local_only(app_with, monkeypatch):
    saved = []
    monkeypatch.setattr(key_store, "save", lambda name, value: saved.append((name, value)))
    remote = app_with(local=False)
    assert all(row["editable"] is False for row in remote.get("/api/v1/keys").json())
    assert remote.put("/api/v1/keys/NPS_API_KEY", json={"value": "x"}).status_code == 403
    assert remote.post("/api/v1/keys/NPS_API_KEY/test", json={}).status_code == 403
    assert saved == []


def test_keys_panel_from_this_machine(app_with, monkeypatch):
    saved = []
    monkeypatch.setattr(key_store, "save", lambda name, value: saved.append((name, value)))
    client = app_with()
    rows = client.get("/api/v1/keys").json()
    assert rows and all(row["editable"] for row in rows) and all("value" not in row for row in rows)
    response = client.put("/api/v1/keys/NPS_API_KEY", json={"value": "  nps-test  "})
    assert response.json()["configured"] is True and saved == [("NPS_API_KEY", "nps-test")]
    # A page on another site (or a DNS-rebinding name) may not change keys through the user's browser.
    assert client.put("/api/v1/keys/NPS_API_KEY", json={"value": "x"}, headers={"origin": "https://evil.example"}).status_code == 403
    assert client.put("/api/v1/keys/NPS_API_KEY", json={"value": "x"}, headers={"host": "rebind.example:4173"}).status_code == 403
    assert client.put("/api/v1/keys/lowercase", json={"value": "x"}).status_code == 422

    def refuse(name, value):
        raise key_store.KeyError_("Unknown key name.")

    monkeypatch.setattr(key_store, "save", refuse)
    assert client.put("/api/v1/keys/NOT_A_KEY", json={"value": "x"}).json()["detail"] == "Unknown key name."

    def disk_full(name, value):
        raise OSError("No space left on device")

    monkeypatch.setattr(key_store, "save", disk_full)
    assert client.put("/api/v1/keys/NPS_API_KEY", json={"value": "x"}).status_code == 500

    async def tested(http, name, supplied):
        if name == "NOT_A_KEY":
            raise key_store.KeyError_("Unknown key name.")
        return {"ok": supplied == "pasted"}

    monkeypatch.setattr(key_store, "test", tested)
    assert client.post("/api/v1/keys/NPS_API_KEY/test", json={"value": "pasted"}).json() == {"ok": True}
    assert client.post("/api/v1/keys/NOT_A_KEY/test", json={}).status_code == 422


def test_wayback_releases(app_with):
    config = {"10": {"itemTitle": "World Imagery (Wayback 2026-11-20)", "itemURL": "https://wayback.maptiles.arcgis.com/{level}/{row}/{col}"},
              "11": {"itemTitle": "World Imagery (Wayback 2025-01-02)", "itemURL": "https://wayback.maptiles.arcgis.com/b/{level}/{row}/{col}"},
              "12": {"itemTitle": "Something else", "itemURL": "https://x.example"},
              "13": {"itemTitle": "World Imagery (Wayback 2024-05-05)", "itemURL": "http://insecure.example/{level}"}}
    client = app_with(("GET", r"waybackconfig\.json", answer(config)))
    releases = client.get("/api/v1/imagery/wayback").json()
    assert [r["date"] for r in releases] == ["2026-11-20", "2025-01-02"] and releases[0]["url"].endswith("/{z}/{y}/{x}")


def test_wayback_unavailable(app_with):
    assert app_with(("GET", r"waybackconfig\.json", answer("<html>", 503))).get("/api/v1/imagery/wayback").status_code == 502


def test_earth_page(app_with):
    page = app_with().get("/")
    assert page.status_code == 200 and page.headers["cache-control"] == "no-cache"
    from app.views.globe import _revision
    assert _revision() in page.text and len(_revision()) == 16
