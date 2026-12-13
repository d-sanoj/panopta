"""Electricity (Energy-Charts, US wind turbines) and networks (PSKReporter, Tor, RIPE RIS)."""

import pytest

from feedkit import answer, by_title, run, valid
from app.services.feeds import networks, power
from app.services.feeds.datasets import Budget
from app.services.feeds.http import FeedError

SERIES = {"unix_seconds": [1797150000, 1797150900, 1797151800],
          "production_types": [
              {"name": "Wind onshore", "data": [1000, 1100, None]},
              {"name": "Solar", "data": [0, 200, 210]},
              {"name": "Fossil gas", "data": [3000, 2900, None]},
              {"name": "Load", "data": [9000, 9100, 9200]},
              {"name": "Cross border electricity trading", "data": [5, 5, 5]},
          ]}


def test_summarize_mix_takes_the_newest_filled_quarter_hour():
    summary = power.summarize_mix(SERIES)
    assert summary["time"] == 1797150900
    assert summary["mix"] == {"Wind onshore": 1100.0, "Solar": 200.0, "Fossil gas": 2900.0}
    assert summary["renewable"] == 1300.0 and summary["total"] == 4200.0


@pytest.mark.parametrize("data", [{}, {"unix_seconds": [], "production_types": []}, [], {"unix_seconds": [1], "production_types": [{"name": "Solar", "data": [None]}]}])
def test_summarize_mix_refuses_empty_answers(data):
    with pytest.raises(FeedError):
        power.summarize_mix(data)


async def test_european_mix_stays_inside_the_rate_limit(feed, monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(power, "monotonic", lambda: now[0])
    mix = power.EuropeanMix(budget=Budget(2, 62, clock=lambda: now[0]))
    asked = []

    def reply(request):
        country = request.url.params["country"]
        asked.append(country)
        return answer({"error": "unknown"}, 404) if country == "xk" else answer(SERIES)

    for _ in range(3):  # three calls inside one minute: only two countries may be asked
        _, router = await run(mix.refresh, feed, routes=[("GET", r"api\.energy-charts\.info/public_power", reply)])
    assert len(asked) == 2 and len(mix.countries) == 2
    # Over the next half hour every country is asked once, two a minute, and none is asked twice.
    for minute in range(1, 25):
        now[0] = 1000.0 + 63 * minute
        await run(mix.refresh, feed, routes=[("GET", r"energy-charts", reply)])
    assert sorted(asked) == sorted(set(asked)) and set(asked) == set(power.COUNTRIES)
    assert "xk" in mix.missing and len(mix.countries) == len(power.COUNTRIES) - 1
    features = valid(mix.features(), len(power.COUNTRIES) - 1)
    germany = by_title(features)["Germany: 4.2 GW"].properties
    assert germany["Renewable share (%)"] == pytest.approx(31.0) and germany["_tint"] == "#ffd43b"
    assert germany["Wind onshore (MW)"] == 1100 and "energy-charts.info" in germany["url"]
    # An hour later the oldest are refreshed first; after six hours without an answer a country is dropped.
    now[0] += 7 * 3600
    await run(mix.refresh, feed, routes=[("GET", r"energy-charts", answer("<html>busy</html>", 503))])
    assert mix.countries == {} and "xk" in mix.missing


async def test_europe_power_explains_the_wait(feed, monkeypatch):
    monkeypatch.setattr(power, "EUROPE", power.EuropeanMix())
    (features, note), _ = await run(power.europe_power, feed, routes=[("GET", r"energy-charts", answer(SERIES))])
    assert len(features) == 2 and "more countries arrive" in note
    monkeypatch.setattr(power, "EUROPE", power.EuropeanMix())
    with pytest.raises(FeedError, match="two a minute"):
        await run(power.europe_power, feed, routes=[("GET", r"energy-charts", answer("x", 500))])


async def test_wind_turbines_query_a_box(feed):
    rows = [{"case_id": 3012345, "xlong": -101.2, "ylat": 35.1, "t_hh": 80, "t_rd": 100, "t_cap": 2000, "p_name": "Panhandle",
             "t_manu": "GE Wind", "t_model": "1.5sle", "p_year": 2014},
            {"case_id": 2, "xlong": None, "ylat": 35, "p_name": "No place"}]
    (features, note), router = await run(power.wind_turbines, feed, 35.0, -101.0, routes=[("GET", r"energy\.usgs\.gov/api/uswtdb", answer(rows))])
    props = valid(features)[0].properties
    assert len(features) == 1
    assert props["subtitle"] == "GE Wind 1.5sle · 2 MW · built 2014" and props["Hub height (m)"] == 80
    params = router.calls[0].request.url.params
    assert len(params.get_list("xlong")) == 2 and params.get_list("xlong")[0].startswith("gte.")
    assert params["limit"] == "5000" and "Showing the first" not in note


async def test_wind_turbines_refuse_an_error_object(feed):
    with pytest.raises(FeedError):
        await run(power.wind_turbines, feed, 35.0, -101.0, routes=[("GET", r"uswtdb", answer({"message": "bad"}))])


# --- PSKReporter --------------------------------------------------------------------------------------------

PSK = """<receptionReports>
<receptionReport receiverCallsign="K1ABC" receiverLocator="FN42" senderCallsign="G4XYZ" senderLocator="IO91wm"
  frequency="14074512" flowStartSeconds="1797150000" mode="FT8" sNR="-12"/>
<receptionReport receiverCallsign="SAME" receiverLocator="JN58" senderCallsign="SAME2" senderLocator="JN58"/>
<receptionReport receiverCallsign="NOGRID" senderCallsign="X" senderLocator="JN58"/>
</receptionReports>"""


@pytest.mark.parametrize("hertz, band", [(14074000, "20 m"), (7074000, "40 m"), (144174000, "2 m"), (1000, None), (None, None)])
def test_band_of(hertz, band):
    assert networks.band_of(hertz) == band


def test_reception_paths_link_grid_squares():
    features = valid(networks.reception_paths(PSK))
    assert len(features) == 1
    props = features[0].properties
    assert props["title"] == "G4XYZ heard by K1ABC" and props["Band"] == "20 m" and props["_tint"] == networks.BAND_COLORS["20 m"]
    start, end = features[0].geometry["coordinates"]
    assert start == [-0.125, 51.521] and end[0] == pytest.approx(-71.0)
    with pytest.raises(FeedError):
        networks.reception_paths("<html")


async def test_radio_spots_ask_for_ten_minutes(feed):
    (features, _), router = await run(networks.radio_spots, feed, routes=[("GET", r"retrieve\.pskreporter\.info", answer(PSK))])
    assert len(features) == 1 and router.calls[0].request.url.params["flowStartSeconds"] == "-600"


async def test_tor_relays(feed):
    data = {"relays": [
        {"nickname": "exitA", "fingerprint": "A" * 40, "latitude": 52.5, "longitude": 13.4, "country": "de", "observed_bandwidth": 12_500_000, "flags": ["Exit", "Running"]},
        {"nickname": "mid", "fingerprint": "bad'fp", "latitude": 48.8, "longitude": 2.3, "flags": ["Running"]},
        {"nickname": "nowhere", "fingerprint": "B" * 40, "flags": ["Guard"]}]}
    (features, _), _ = await run(networks.tor_relays, feed, routes=[("GET", r"onionoo\.torproject\.org", answer(data))])
    titles = by_title(valid(features, 2))
    assert titles["exitA"].properties["Role"] == "Exit" and titles["exitA"].properties["Country"] == "DE"
    assert titles["exitA"].properties["url"].endswith("A" * 40)
    assert titles["mid"].properties["url"] == "https://metrics.torproject.org/"


async def test_route_collectors_use_the_city_table(feed):
    data = {"data": {"rrcs": [
        {"name": "RRC00", "geographical_location": "Amsterdam, NL", "topological_location": "Multihop", "multihop": True,
         "activated_on": "1999-10-01T00:00:00", "peers": [{"is_full_feed": True}, {"is_full_feed": False}]},
        {"name": "RRC02", "deactivated_on": "2008-01-01"}, {"name": "RRC99"}]}}
    (features, _), _ = await run(networks.route_collectors, feed, routes=[("GET", r"stat\.ripe\.net", answer(data))])
    props = valid(features)[0].properties
    assert len(features) == 1 and props["Peers"] == 2 and props["Full-table peers"] == 1 and props["Since"] == "1999-10-01"
    with pytest.raises(FeedError):
        await run(networks.route_collectors, feed, routes=[("GET", r"stat\.ripe\.net", answer({"data": {}}))])
