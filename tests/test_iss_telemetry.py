"""ISS telemetry relay: TLCP update decoding, the feed's time stamps, and the off-by-default route."""

from datetime import UTC, datetime

from app.services.feeds import iss_telemetry as iss


def test_parse_update_decodes_unchanged_null_and_runs():
    previous = {1: ["8257.4", "358.7", "24"]}
    assert iss.parse_update("U,1,1,8257.5|359.0|24", previous.get) == (1, ["8257.5", "359.0", "24"])
    assert iss.parse_update("U,1,1,8257.6||", previous.get) == (1, ["8257.6", "358.7", "24"])
    assert iss.parse_update("U,1,1,^2|25", previous.get) == (1, ["8257.4", "358.7", "25"])
    assert iss.parse_update("U,1,1,#|$|%32", previous.get) == (1, [None, "", "2"])
    assert iss.parse_update("U,1,1,1|2|3|4", previous.get) is None
    assert iss.parse_update("U,1,1,^5", previous.get) is None
    assert iss.parse_update("PROBE", previous.get) is None


def test_time_stamp_counts_hours_from_the_day_before_new_year():
    now = datetime(2026, 12, 10, 2, tzinfo=UTC).timestamp()
    at = iss.telemetry_time(344 * 24 + 1.5, now)
    assert datetime.fromtimestamp(at, UTC) == datetime(2026, 12, 10, 1, 30, tzinfo=UTC)
    # A December stamp read in early January belongs to the year before.
    january = datetime(2027, 1, 1, 6, tzinfo=UTC).timestamp()
    assert datetime.fromtimestamp(iss.telemetry_time(365 * 24, january), UTC).year == 2026


def test_relay_reads_updates_and_signal():
    relay = iss.Relay()
    sent = []
    relay._on_line("CONOK,S1,50000,5000,*", sent.append)
    assert sent == ["S1"]
    signal = iss.NAMES.index(iss.SIGNAL_ITEM) + 1
    relay.connected_at = 1.0
    relay._on_line(f"U,1,{signal},8257.4|1|24", sent.append)
    relay._on_line("U,1,1,8257.4|358.7|24", sent.append)
    snap = relay.snapshot()
    assert snap["status"] == "live"
    assert snap["groups"]["Solar arrays"][0]["value"] == 358.7


def test_route_is_off_when_switched_off(app_client, monkeypatch):
    monkeypatch.setenv("ISS_TELEMETRY_ENABLED", "0")
    assert app_client.get("/api/v1/iss/telemetry").json() == {"configured": False}


def test_relay_is_on_by_default(monkeypatch):
    monkeypatch.delenv("ISS_TELEMETRY_ENABLED", raising=False)
    assert iss.enabled()
