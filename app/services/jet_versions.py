"""Which version of a business jet an aircraft is, where one ICAO type code stands for several.

CL60 is every Challenger from the 600 to the 650, E545 the Legacy 450 and the Praetor 500, E550 the Legacy 500 and the
Praetor 600. Two things tell them apart: the serial number, which for US aircraft comes from the FAA registry
(app/data/jet-versions.json, written by scripts/build_jet_versions.py), and a registry name that is exact. The names in
the live feeds mostly are not: they call every E545 a Praetor 500. Without either, the map draws the usual model of the type.
"""

import re

from app.services import datastore

FILE = "jet-versions.json"

# Serial numbers of the CL-600-2B16: FAA airworthiness directive 2024-07-10 names those of the 604, the 605 and the 650;
# the ones before them are the 601-3A and 601-3R.
CHALLENGERS = ((5001, 5300, "challenger-601"), (5301, 5665, "challenger-604"), (5701, 5990, "challenger-605"), (6050, 9999, "challenger-650"))

# "CL-604" alone is no proof: it is the certified name of the 605 and the 650 too.
NAMES = {
    "CL60": ((re.compile(r"CL-?600-?1A|Challenger 600\b", re.I), "challenger-600"), (re.compile(r"CL-?600-?2A|CL-?601|Challenger 601", re.I), "challenger-601"),
             (re.compile(r"Challenger 604\b", re.I), "challenger-604"), (re.compile(r"Challenger 605\b", re.I), "challenger-605"),
             (re.compile(r"Challenger 650\b", re.I), "challenger-650")),
    "E545": ((re.compile(r"Legacy 450\b", re.I), "legacy-450"),),
    "E550": ((re.compile(r"Legacy 500\b", re.I), "legacy-500"),),
}


def by_serial(model, serial, year=""):
    """The version of a registry entry: its certified model, serial number and year of manufacture. None when unsure."""
    if model.startswith("CL-600-1A"):
        return "challenger-600"
    if model.startswith("CL-600-2A"):
        return "challenger-601"
    number = int(serial) if serial.isdecimal() else 0
    if model.startswith("CL-600-2B16"):
        return next((version for first, last, version in CHALLENGERS if first <= number <= last), None)
    # Legacy 500s (5500....) cannot be made into Praetor 600s, which have serial numbers of their own (5502....).
    if model.startswith("EMB-550"):
        return {"5500": "legacy-500", "5502": "praetor-600"}.get(serial[:4]) if len(serial) == 8 else None
    # The two EMB-545s share one row of numbers. The Praetor 500 was certified in 2019, a year that built both.
    if model.startswith("EMB-545") and year.isdecimal() and int(year) != 2019:
        return "legacy-450" if int(year) < 2019 else "praetor-500"
    return None


@datastore.follows(FILE)
def _listed():
    try:
        listed = datastore.read_json(FILE)["versions"]
        return {address: version for version, addresses in listed.items() for address in addresses.split()}
    except (OSError, ValueError, KeyError, AttributeError):
        return {}


def version_of(address, kind, name=None):
    """The model of `address` (24-bit address in hex) with ICAO type `kind`, or None: then the type's usual one is right."""
    if kind not in NAMES:
        return None
    listed = _listed().get(str(address or "").lower())
    return listed or next((version for pattern, version in NAMES[kind] if pattern.search(str(name or ""))), None)
