"""Canada's active fires: the national service, and the copy that stands in while it does not answer."""

import asyncio

import httpx
import pytest

from app.services.feeds import observations
from app.services.feeds.http import FeedError

NATIONAL = {"features": [{"properties": {"longitude": -115.2, "latitude": 55.1, "national_fire_id": "2027_AB_1",
                                         "stage_of_control_status": "OC", "fire_size": 120.5, "status_date": "2027-06-01T10:00:00Z"}}]}
ROW = {"Agency": "BC", "Fire_Name": "2026_BC_7", "Latitude": 50.5, "Longitude": -122.5, "Start_Date": 1773657180000, "Hectares__Ha_": 28,
       "Stage_of_Control": " UC", "response_type": "MON"}
ABOUT = {"editingInfo": {"dataLastEditDate": 1795539600000}}


def ask(monkeypatch, national, about=None, rows=None):
    async def json_data(_client, url, _params=None):
        found = national if url == observations.CANADA_FIRES else rows if url.endswith("/query") else about
        if isinstance(found, Exception):
            raise found
        return found
    monkeypatch.setattr(observations, "json_data", json_data)
    return asyncio.run(observations.canada_active_fires(None))


def test_the_national_service_comes_first(monkeypatch):
    [fire], note = ask(monkeypatch, NATIONAL)
    assert fire.properties["Status"] == "Out of control" and fire.properties["subtitle"] == "Alberta"
    assert fire.properties["Reported area (ha)"] == 120.5 and "Natural Resources Canada." in note


@pytest.mark.parametrize("trouble", [httpx.ConnectError("offline"), ValueError("a web page"), FeedError("no"), {"error": 1}, {"features": [{}]}])
def test_the_copy_stands_in_and_says_how_old_it_is(monkeypatch, trouble):
    [fire], note = ask(monkeypatch, trouble, ABOUT, {"features": [{"attributes": ROW}, {"attributes": {"Latitude": None}}, {}]})
    assert fire.geometry["coordinates"] == [-122.5, 50.5] and fire.properties["title"] == "2026_BC_7"
    assert (fire.properties["Status"], fire.properties["Response"], fire.properties["subtitle"]) == ("Under control", "Watched", "British Columbia")
    assert fire.properties["Started (UTC)"].startswith("2026-03-16")
    assert "on 24 November 2026" in note and "largest" not in note


def test_a_missing_date_or_a_full_answer_is_told(monkeypatch):
    fires, note = ask(monkeypatch, ValueError(), ValueError(), {"features": [{"attributes": ROW}] * observations.CANADA_FIRES_MOST})
    assert len(fires) == 1000 and "copied it; it is" in note and "1,000 largest" in note


def test_when_both_fail_it_is_a_readable_failure(monkeypatch):
    with pytest.raises(FeedError, match="Neither"):
        ask(monkeypatch, ValueError(), ABOUT, {"error": {"code": 500}})
    with pytest.raises(httpx.ConnectError):
        ask(monkeypatch, ValueError(), ABOUT, httpx.ConnectError("offline"))
