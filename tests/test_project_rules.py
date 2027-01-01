"""Rules of the project that no other test would notice being broken."""

import json
from pathlib import Path
import re
import subprocess
import tomllib

import pytest

ROOT = Path(__file__).resolve().parent.parent
VENDOR = ROOT / "app" / "views" / "static" / "vendor"
EARTH = ROOT / "app" / "views" / "static" / "earth"


@pytest.fixture(scope="module")
def tracked():
    done = subprocess.run(["git", "ls-files", "-z"], cwd=ROOT, capture_output=True, text=True)
    if done.returncode:
        pytest.skip("not a git checkout")
    return [name for name in done.stdout.split("\0") if name and (ROOT / name).is_file()]


def test_nothing_private_is_committed(tracked):
    # The local connection file and the keys stay on the computer they belong to.
    assert not [name for name in tracked if Path(name).name in (".env", ".mcp.json")]
    private = re.compile(rb"(?<![\w.])/(?:Users|home)/[a-z][\w.-]+/|[\w.+-]+@(?:gmail|outlook|hotmail|icloud|yahoo)\.[a-z]+|AIza[\w-]{35}|ghp_\w{36}|sk-[A-Za-z0-9_-]{32,}")
    found = [f"{name}: line {data.count(b'\n', 0, hit.start()) + 1}" for name in tracked if "/vendor/" not in name
             for data in [(ROOT / name).read_bytes()] if b"\0" not in data[:4096] for hit in [private.search(data)] if hit]
    assert not found, found  # the place, never the value


def test_the_audited_javascript_is_the_javascript_that_ships():
    # npm audits the numbers in .github/vendored-js; they must be those of the files the browser loads.
    listed = json.loads((ROOT / ".github/vendored-js/package.json").read_text(encoding="utf-8"))["dependencies"]
    locked = {name.rsplit("node_modules/", 1)[-1]: row["version"] for name, row in
              json.loads((ROOT / ".github/vendored-js/package-lock.json").read_text(encoding="utf-8"))["packages"].items() if name}
    assert {name: locked[name] for name in listed} == listed
    cesium = (VENDOR / "cesium/index.js").read_text(encoding="utf-8")
    clipping = (VENDOR / "polygon-clipping/index.mjs").read_text(encoding="utf-8")
    here = {
        "cesium": re.search(r'CESIUM_VERSION="([\d.]+)"', cesium)[1],
        "dompurify": re.search(r"@license DOMPurify ([\d.]+)", cesium)[1],
        "protobufjs": re.search(r"protobuf\.js v([\d.]+)", cesium)[1],
        "urijs": re.search(r"URI\.js.*?Version: ([\d.]+)", cesium, re.S)[1],
        "splaytree": re.search(r"splaytree v([\d.]+)", clipping)[1],
        "hls.js": re.search(r"hls-([\d.]+)\.light", next(VENDOR.glob("hls-*.js")).name)[1],
        "@jtarrio/webrtlsdr": re.search(r"webrtlsdr ([\d.]+)", (VENDOR / "webrtlsdr/VERSION").read_text(encoding="utf-8"))[1],
    }
    assert here == {name: locked[name] for name in here}


def test_every_bundled_library_is_audited_and_credited():
    bundled = {re.sub(r"-[\d.]+.*|-LICENSE.*", "", path.name) for path in VENDOR.iterdir() if not path.name.startswith(".")}
    assert bundled == {"cesium", "hls", "polygon-clipping", "webrtlsdr"}, "a new library also goes into .github/vendored-js/package.json"
    credits = (ROOT / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")
    assert all(f"vendor/{name}" in credits for name in bundled)


def test_the_licence_is_said_the_same_everywhere():
    text = (ROOT / "LICENSE").read_text(encoding="utf-8")
    assert text.startswith("MIT License\n\nCopyright (c) ") and "WITHOUT WARRANTY OF ANY KIND" in text
    project = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))["project"]
    assert project["license"] == "MIT" and all((ROOT / name).is_file() for name in project["license-files"])
    assert "[MIT License](LICENSE)" in (ROOT / "README.md").read_text(encoding="utf-8")
    # The licence of the code that was adapted asks that its notice goes along with every copy, the image too.
    assert "COPY LICENSE THIRD_PARTY_NOTICES.md" in (ROOT / "Dockerfile").read_text(encoding="utf-8")


def test_every_setting_is_explained():
    used = {name for path in (ROOT / "app").rglob("*.py")
            for name in re.findall(r'(?:environ(?:\.get)?[\[(]|getenv\()\s*"([A-Z][A-Z0-9_]+)"', path.read_text(encoding="utf-8"))}
    explained = "".join((ROOT / name).read_text(encoding="utf-8") for name in (".env.example", "docs/CONNECT-THROUGH-MCP.md", "docs/ARCHITECTURE.md"))
    assert len(used) > 30 and not [name for name in sorted(used) if name not in explained]


def test_links_between_the_documents_work(tracked):
    dead = [f"{name} -> {link}" for name in tracked if name.endswith(".md")
            for link in re.findall(r"\]\((?!https?:|#|mailto:)([^)\s#]+)", (ROOT / name).read_text(encoding="utf-8"))
            if not (ROOT / name).parent.joinpath(link).exists()]
    assert not dead, dead


def test_no_new_module_fetches_around_the_shared_reader():
    # getJSON in net.js turns every failure into a readable message. These read pictures, tiles, models or a file instead.
    allowed = {"above-sea.js", "aisreplay.js", "buildings.js", "busy.js", "carmodels.js", "designed-landmarks.js", "fleetset.js", "net.js", "scene.js",
               "street-map-worker.js", "street-relief-worker.js", "street-tiles.js", "terrain-worker.js", "terrain.js", "traffic-worker.js"}
    fetching = {path.name for path in EARTH.rglob("*.js") if re.search(r"(?<![.\w])fetch\(", re.sub(r"^\s*//.*$", "", path.read_text(encoding="utf-8"), flags=re.M))}
    assert fetching <= allowed, f"use getJSON from net.js in {sorted(fetching - allowed)}"


def test_workflows_name_only_checks_that_exist():
    smoke = (ROOT / "scripts/smoke.py").read_text(encoding="utf-8")
    checks = re.findall(r"^@check\ndef (\w+)", smoke, re.M)
    core = re.search(r'^CORE = """(.*?)"""', smoke, re.S | re.M)[1].split()
    assert len(checks) == len(set(checks)) and len(core) == len(set(core)) and set(core) <= set(checks)


def test_a_slow_computer_does_not_fail_the_browser_checks_but_a_page_that_never_draws_does():
    source = (ROOT / "scripts/smoke.py").read_text()
    rule = re.search(r"^def broken\(results\):.*?(?=^def )", source, re.S | re.M)[0]
    most = int(re.search(r"^SLOW_AT_MOST = (\d+)", source, re.M)[1])
    space = {"SLOW_AT_MOST": most}
    exec(rule, space)  # noqa: S102 - our own function, read without Playwright
    slow, fine, wrong = ("a", None, "", 1.0), ("b", True, "", 1.0), ("c", False, "", 1.0)
    assert not space["broken"]([fine, *[slow] * most])
    assert space["broken"]([fine, *[slow] * (most + 1)])
    assert space["broken"]([fine, wrong])
    assert not space["broken"]([fine, *[("d", "live", "", 1.0)] * 9])  # somebody else's service was down
