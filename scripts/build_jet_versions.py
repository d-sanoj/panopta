"""Write app/data/jet-versions.json: which version of its type each US-registered Challenger, Legacy and Praetor is.

One ICAO type code can stand for several jets: CL60 is the Challenger 600, 601, 604, 605 and 650. The live feeds send
only that code, but the serial number tells the version. The Aircraft Registry of the US Federal Aviation
Administration (a US government work, public domain) lists serial numbers and transponder addresses. Only the address and
the version are kept: no owner, no name, no place.

The registry is one file of about 75 MB, so this is run by hand now and then, not by the data refresh:

    uv run python scripts/build_jet_versions.py                 # download the registry and write the list
    uv run python scripts/build_jet_versions.py registry.zip    # the same from a copy on disk
"""

import csv
import io
import json
from pathlib import Path
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from app.services.jet_versions import by_serial  # noqa: E402
from app.services.refresh import Fetcher  # noqa: E402

REGISTRY = "https://registry.faa.gov/database/ReleasableAircraft.zip"
TARGET = ROOT / "app" / "data" / "jet-versions.json"
MODELS = ("CL-600-1A", "CL-600-2A", "CL-600-2B16", "EMB-545", "EMB-550")


def rows(archive, name):
    with archive.open(name) as raw:
        yield from csv.DictReader(io.TextIOWrapper(raw, "utf-8-sig", errors="replace"))


def versions(archive):
    models = {row["CODE"].strip(): row["MODEL"].strip() for row in rows(archive, "ACFTREF.txt")}
    wanted = {code: model for code, model in models.items() if model.startswith(MODELS)}
    found = {}
    for row in rows(archive, "MASTER.txt"):
        model, address = wanted.get(row["MFR MDL CODE"].strip()), row["MODE S CODE HEX"].strip().lower()
        version = model and address and by_serial(model, row["SERIAL NUMBER"].strip(), row["YEAR MFR"].strip())
        if version:
            found.setdefault(version, []).append(address)
    return found


def main() -> int:
    with tempfile.TemporaryDirectory() as work:
        if len(sys.argv) > 1:
            source = Path(sys.argv[1])
        else:
            source, fetch = Path(work) / "registry.zip", Fetcher()
            try:
                fetch.download(REGISTRY, source, max_bytes=200_000_000)
            finally:
                fetch.close()
        with zipfile.ZipFile(source) as archive:
            found = versions(archive)
    total = sum(map(len, found.values()))
    if total < 500:
        print(f"Only {total} jets were found; the list is left as it was.")
        return 1
    lines = ",\n".join(f'  "{version}": "{" ".join(sorted(found[version]))}"' for version in sorted(found))
    TARGET.write_text('{\n "source": "FAA Aircraft Registry (public domain)",\n "versions": {\n' + lines + "\n }\n}\n", encoding="utf-8")
    json.loads(TARGET.read_text(encoding="utf-8"))
    print(f"{total} jets:", ", ".join(f"{version} {len(found[version])}" for version in sorted(found)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
