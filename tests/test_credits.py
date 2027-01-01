"""Everyone whose data, models or code Panopta uses is credited, also those that ask for nothing."""

import json
from pathlib import Path
import re
import tomllib
from urllib.parse import urlsplit

from fastapi.testclient import TestClient
import pytest

from app.main import app
from app.models.layers import Layer, Source
from app.services import credits, library
from app.services.feeds import surface
from app.services.feeds.catalog import LAYERS
from app.services.keys import KEYS

ROOT = Path(__file__).resolve().parent.parent


def words(parts):
    return "".join(part["text"] for part in parts)


@pytest.fixture(scope="module")
def sections():
    return {section["name"]: section["rows"] for section in credits.sections()}


@pytest.fixture(scope="module")
def everything(sections):
    return json.dumps(sections, ensure_ascii=False)


def test_the_page_gets_every_section_with_rows():
    answer = TestClient(app).get("/api/v1/credits")
    assert answer.status_code == 200
    for section in answer.json():
        assert section["rows"], section["name"]
        for row in section["rows"]:
            assert words(row["who"]).strip(), (section["name"], row)
            assert all(part.get("url", "https://").startswith(("https://", "http://")) for part in row["who"] + row["terms"]), row


def test_every_layer_credits_every_provider(sections):
    for layer in filter(credits.shown, LAYERS.values()):
        rows = [row for row in sections[layer.category] if layer.name in row["use"]]
        providers = [source for source in layer.sources if not source.name.startswith("Licence:")]
        assert providers, layer.id
        for source in providers:
            assert any(source.name.startswith(words(row["who"])) for row in rows), (layer.id, source.name)


def test_library_transit_models_and_keys_are_credited(sections):
    assert len(sections["library"]) == len(library.REGISTER["entries"])
    assert all(row["terms"] for row in sections["library"])
    assert len(sections["transit"]) == len(surface.transit_catalog())
    made = json.loads(credits.MODELS.read_text(encoding="utf-8"))
    ours = [name for name, one in made.items() if one["author"] == "Made for Panopta"]
    assert len(made) == sum(1 for folder in ("space", "satellites", "sites", "fleet") for _ in (credits.MODELS.parent / folder).rglob("*.glb"))
    # Everyone else's models have a row each; the hundreds of its own share one that counts them.
    assert len(sections["models"]) == len(made) - len(ours) + 1
    assert sections["models"][0]["use"].startswith(f"{len(ours)} ")
    assert {words(row["who"]) for row in sections["keys"]} == {key.provider for key in KEYS}


def test_a_licence_in_a_name_becomes_the_terms():
    def layer(name, access, *sources):
        return Layer(id=name, name=name, category="X", mode="data", coverage="World", access=access, description="",
                     sources=[Source(name=source, url="https://example.org/") for source in sources])
    rows = credits.layer_rows([
        layer("One", "Keyless", "Meteostat (CC BY 4.0)", "GDACS (UN / European Commission)"),
        layer("Two", "Keyless", "Meteostat (CC BY 4.0)"),
        layer("Three", "Keyless · CC BY-NC-SA 3.0", "TeleGeography", "Licence: CC BY-NC-SA 3.0"),
        layer("Four", "Data-sharing agreement", "Nobody")])
    assert [(words(row["who"]), row["use"], words(row["terms"])) for row in rows] == [
        ("GDACS (UN / European Commission)", "One", ""), ("Meteostat", "One, Two", "CC BY 4.0"), ("TeleGeography", "Three", "CC BY-NC-SA 3.0")]


def test_every_package_and_bundled_library_is_credited(sections):
    needed = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))["project"]["dependencies"]
    software = json.dumps(sections["software"]).lower()
    assert not [name for name in (re.match(r"[\w-]+", line)[0].lower() for line in needed) if f"/{name}/" not in software]


# Hosts whose name does not show whose they are: the credit that covers each.
WHOSE = {
    "amtrak.com": "Amtraker", "atlantides.org": "Pleiades", "autobahn.de": "Autobahn GmbH", "alaska.edu": "Volcano Hazards Program",
    "barrelman.dev": "alexwohlbruck/landmarks", "digitalearth.africa": "Digital Earth Africa", "drivetexas.org": "Texas Department of Transportation",
    "economie.gouv.fr": "Ministère de l'Économie", "emodnet-humanactivities.eu": "EMODnet", "entur.io": "Entur", "entur.no": "Entur",
    "euro-argo.eu": "Argo GDAC", "ifremer.fr": "Argo GDAC", "fintraffic.fi": "Fintraffic", "globalfloods.eu": "GloFAS",
    "gu.se": "Digital Atlas of the Roman Empire", "jma.go.jp": "JMA data", "junalahdot.fi": "Fintraffic", "ktmb.com.my": "KTMB",
    "kystverket.no": "Norwegian Coastal Administration", "livetraffic.com": "Transport for NSW", "nationalmap.gov": "USGS 3DEP",
    "openstreetmap.fr": "CyclOSM", "panoramax.xyz": "Panoramax", "queenslandrail.com.au": "Queensland Rail",
    "service.gov.uk": "Environment Agency", "trafficnz.info": "NZ Transport Agency", "umferdin.is": "Vegagerðin",
    "vliz.be": "Marine Regions", "waterqualitydata.us": "Water Quality Portal", "zenodo.org": "Glottolog", "ooni.io": "OONI",
    "openaq.org": "OpenAQ", "openchargemap.io": "Open Charge Map", "mapillary.com": "Mapillary", "grandlyon.com": "Métropole de Lyon",
    "map.gov.hk": "Hong Kong Lands Department", "obspm.fr": "NMDB", "lightstreamer.com": "NASA ISSLive", "data.gov.my": "KTMB",
    "mail.ru": "Overpass", "overpass-api.de": "Overpass", "kumi.systems": "Overpass", "private.coffee": "Overpass",
    "githubusercontent.com": "Global Power Plant Database", "youtube-nocookie.com": "YouTube", "youtube.com": "YouTube",
    "renfe.com": "Renfe",
}
# Names of file formats and vocabularies, and stores that hold several credited sources: nobody's data.
NOT_A_SOURCE = {"w3.org", "opengis.net", "opengeospatial.net", "topografix.com", "schema.org", "wikiba.se", "amazonaws.com",
                "googleapis.com", "example.com", "example.org"}


def owner(host):
    parts = host.lower().split(".")
    wide = len(parts) > 2 and len(parts[-1]) == 2 and parts[-2] in {"co", "gov", "com", "org", "go", "ac", "gouv", "or", "net"}
    return ".".join(parts[-3 if wide else -2:])


def test_every_host_the_server_reads_is_credited(everything):
    credited = {owner(urlsplit(url).hostname) for url in re.findall(r"https?://[^\s\"\\]+", everything)}
    unknown = {}
    for path in [*(ROOT / "app/services").rglob("*.py"), *(ROOT / "app/controllers").glob("*.py")]:
        for host in re.findall(r"https?://([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[a-z]{2,})", path.read_text(encoding="utf-8")):
            name = owner(host)
            if name not in credited and name not in NOT_A_SOURCE and WHOSE.get(name, "?") not in everything:
                unknown.setdefault(name, path.name)
    assert not unknown, "Credit these: a layer's sources, or a table of DATA_SOURCES.md"
