"""Which Challenger, Legacy or Praetor an aircraft is."""

import json
import re

import pytest

from app.core.config import APP_DIR
from app.services import aircraft_types, datastore, jet_versions
from app.services.feeds import aviation

LISTED = datastore.read_json(jet_versions.FILE)["versions"]
JET = LISTED["challenger-604"].split()[0]


@pytest.mark.parametrize(("model", "serial", "year", "version"), [
    ("CL-600-1A11", "1029", "1982", "challenger-600"), ("CL-600-2A12(CL-601)", "3052", "1986", "challenger-601"),
    ("CL-600-2B16", "5164", "1994", "challenger-601"), ("CL-600-2B16", "5301", "", "challenger-604"), ("CL-600-2B16(CL-604)", "5734", "2007", "challenger-605"),
    ("CL-600-2B16(CL-604)", "6180", "2022", "challenger-650"), ("CL-600-2B16", "5680", "", None), ("CL-600-2B16", "", "", None),
    ("EMB-550", "55000041", "2016", "legacy-500"), ("EMB-550", "55020164", "2022", "praetor-600"), ("EMB-550", "17", "2016", None),
    ("EMB-545", "55010030", "2017", "legacy-450"), ("EMB-545 LR", "55010099", "2022", "praetor-500"), ("EMB-545", "55010056", "2019", None),
    ("EMB-545", "55010056", "", None), ("EMB-505", "50500001", "2015", None)])
def test_a_registry_entry_tells_the_version_or_nothing(model, serial, year, version):
    assert jet_versions.by_serial(model, serial, year) == version


def test_the_list_holds_addresses_only_each_once_and_every_version_has_its_model():
    addresses = " ".join(LISTED.values()).split()
    assert len(addresses) > 500 and len(set(addresses)) == len(addresses)
    assert all(re.fullmatch(r"[0-9a-f]{6}", address) for address in addresses)
    catalog = json.loads((APP_DIR / "views" / "static" / "models" / "fleet" / "catalog.json").read_text())
    assert {*LISTED, *(version for names in jet_versions.NAMES.values() for _pattern, version in names)} <= set(catalog)


def test_the_list_comes_before_the_name_and_a_loose_name_says_nothing():
    of = jet_versions.version_of
    assert of(JET.upper(), "CL60", "Bombardier Challenger 650") == "challenger-604"
    assert of("000001", "CL60", "Bombardier Challenger 605") == "challenger-605"
    assert of("000001", "E545", "Embraer Legacy 450") == "legacy-450" and of("000001", "E550", "Embraer Legacy 500") == "legacy-500"
    for kind, name in (("CL60", "BOMBARDIER CL-600 Challenger"), ("CL60", "CL-600-2B16(CL-604)"), ("E545", "EMBRAER EMB545 Praetor 500"), ("CL60", None)):
        assert of("000001", kind, name) is None
    assert of(JET, "B738", "Boeing 737") is None


def test_live_aircraft_the_lookup_and_the_card_all_carry_it():
    live = aviation.aircraft({"hex": JET, "t": "CL60", "lat": 40, "lon": -74}).properties
    assert live["_version"] == "challenger-604"
    assert "_version" not in aviation.aircraft({"hex": "a1b2c3", "t": "B738", "lat": 40, "lon": -74}).properties
    aircraft_types.remember_rows([{"hex": JET, "t": "CL60"}, {"hex": "a1b2c3", "t": "B738"}])
    assert aircraft_types.known(JET)["version"] == "challenger-604" and "version" not in aircraft_types.known("a1b2c3")
