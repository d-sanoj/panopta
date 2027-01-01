"""The audit that mails the owner: what the tools say is read right, and only something new sends a mail."""

import importlib.util
import json
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "dependency_report.py"
spec = importlib.util.spec_from_file_location("dependency_report", SCRIPT)
report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(report)


def flaw(name="jinja2", version="3.1.2", number="GHSA-1", where="Python", what="A sandbox breakout"):
    return {"id": number, "where": where, "package": name, "version": version, "severity": "high", "what": what, "fixed": "3.1.6", "link": "https://osv.dev/x"}


def issue_after(rows, unasked=None, state="open", before=None):
    """The issue as GitHub holds it once these rows were reported."""
    _, _, text, _ = report.decide("vulnerabilities", "work", rows, unasked or {}, before)
    return {"number": 7, "state": state, "body": text}


def test_uv_audit_is_read():
    rows = list(report.python_findings({"vulnerabilities": [{"dependency": {"name": "jinja2", "version": "3.1.2"}, "id": "GHSA-cpwx", "display_id": "PYSEC-1",
                                                             "summary": "Breakout", "fix_versions": ["3.1.6"]}],
                                        "adverse_statuses": [{"name": "old", "version": "1", "status": "archived"}]}))
    assert [(row["package"], row["fixed"]) for row in rows] == [("jinja2", "3.1.6"), ("old", "")] and "archived" in rows[1]["what"]


def test_npm_audit_names_the_version_that_is_really_here():
    answer = {"vulnerabilities": {"dompurify": {"via": [{"title": "XSS", "url": "https://github.com/advisories/GHSA-vh", "severity": "high", "range": "<3.2.4"}],
                                                "fixAvailable": True},
                                  "@cesium/engine": {"via": ["dompurify"], "fixAvailable": True}}}
    [row] = report.vendored_findings(answer, {"dompurify": "3.0.0"})
    assert (row["id"], row["version"], row["fixed"]) == ("GHSA-vh", "3.0.0", "not in <3.2.4")


def test_only_serious_system_packages_of_the_image_count():
    def match(kind, severity):
        return {"artifact": {"type": kind, "name": f"{kind}-{severity}", "version": "1"}, "vulnerability": {"id": "CVE-1", "severity": severity, "fix": {"versions": ["2"]}}}
    rows = report.image_findings({"matches": [match("deb", "High"), match("deb", "Low"), match("python", "Critical")]})
    assert [row["package"] for row in rows] == ["deb-High"]


def test_a_source_that_fails_is_named_and_the_others_still_count():
    def refused():
        raise report.NotChecked("no route")
    rows, unasked = report.gather({"Python": lambda: [flaw(), flaw()], "JavaScript": refused, "Docker image": lambda: report.image_findings({"new": 1})})
    assert len(rows) == 1 and unasked["JavaScript"] == "no route" and "new form" in unasked["Docker image"]


def test_newer_versions_are_read():
    tree = "panopta v0.1.0\n├── fastapi[standard] v0.168.4 (latest: v0.168.5)\n├── h3 v4.5.1\n└── pytest v9.2.0 (group: dev) (latest: v9.3.0)\n"
    assert [(row["package"], row["latest"]) for row in report.python_updates(tree)] == [("fastapi", "0.168.5"), ("pytest", "9.3.0")]
    assert [row["package"] for row in report.vendored_updates({"hls.js": {"wanted": "1.7.4", "latest": "1.7.5"}, "cesium": {"wanted": "1", "latest": "1"}})] == ["hls.js"]
    assert report.used_actions(["- uses: github/codeql-action/init@v4\n- uses: actions/checkout@v7", "uses: ./.github/workflows/ci.yml"]) == {
        "github/codeql-action": "v4", "actions/checkout": "v7"}
    assert report.pinned_tools(['  RUFF_VERSION: "0.17.7"\n  NODE_VERSION: "24"']) == {"ruff": "0.17.7"}


def test_a_mail_goes_out_only_for_something_new():
    first = issue_after([flaw()])
    assert report.decide("vulnerabilities", "work", [], {}, None)[0] == "nothing"
    assert report.decide("vulnerabilities", "work", [flaw()], {}, None)[0] == "open"
    action, _, _, comment = report.decide("vulnerabilities", "work", [flaw()], {}, first)
    assert (action, comment) == ("update", None)
    action, _, _, comment = report.decide("vulnerabilities", "work", [flaw(), flaw("httpx", number="GHSA-2")], {}, first)
    assert action == "update" and "httpx" in comment and "jinja2" not in comment


def test_it_closes_when_solved_and_opens_again_for_the_next_one():
    solved = report.decide("vulnerabilities", "work", [], {}, issue_after([flaw()]))
    assert solved[0] == "close" and solved[3]
    closed = {"number": 7, "state": "closed", "body": solved[2]}
    assert report.decide("vulnerabilities", "work", [flaw()], {}, closed)[0] == "open"


def test_an_issue_the_owner_closed_stays_closed_until_there_is_news():
    closed = issue_after([flaw()], state="closed")
    assert report.decide("vulnerabilities", "work", [flaw()], {}, closed)[0] == "nothing"
    assert report.decide("vulnerabilities", "work", [flaw(), flaw("httpx")], {}, closed)[0] == "open"


def test_a_silent_source_is_not_taken_for_solved():
    before = issue_after([flaw(), flaw("dompurify", where="JavaScript")])
    action, _, text, comment = report.decide("vulnerabilities", "work", [], {"JavaScript": "timed out"}, before)
    assert action == "update" and comment is None and "Could not be checked this time:** JavaScript" in text
    assert [name.split()[0] for name in report.known({"body": text})["ids"]] == ["JavaScript"]


def test_text_from_outside_cannot_break_out_of_the_issue():
    nasty = flaw(what="| @somebody <!-- --> [x](http://evil) `code`" + "x" * 500, name="a-->b")
    _, _, text, _ = report.decide("vulnerabilities", "work", [nasty], {}, None)
    assert "@somebody" not in text and "](http://evil)" not in text and text.count("-->") == 1
    assert report.known({"body": text})["ids"] == [report.key(nasty)]


def test_only_the_workflows_own_issue_is_touched(monkeypatch):
    asked = []
    body = issue_after([flaw()])["body"]
    theirs = [{"number": 1, "state": "open", "user": {"login": "stranger"}, "body": body}]
    monkeypatch.setenv("GITHUB_REPOSITORY_OWNER", "owner")
    monkeypatch.setattr(report, "github", lambda method, path, data=None: asked.append((method, path, data)) or (theirs if method == "GET" else {"number": 2}))
    assert report.publish("vulnerabilities", "work", [flaw()], {}) == "opened issue 2"
    assert asked[-1][0:2] == ("POST", "issues") and asked[-1][2]["assignees"] == ["owner"]


def test_a_tool_that_fails_is_asked_again_then_named(monkeypatch):
    calls = []
    monkeypatch.setattr(report.time, "sleep", lambda _: None)
    monkeypatch.setattr(report.subprocess, "run", lambda *a, **k: calls.append(a) or report.subprocess.CompletedProcess(a, 1, "<html>busy</html>", "502 Bad Gateway"))
    with pytest.raises(report.NotChecked, match="502"):
        report.run(["npm", "audit"])
    assert len(calls) == 3
    monkeypatch.setattr(report.subprocess, "run", lambda *a, **k: report.subprocess.CompletedProcess(a, 1, json.dumps({"vulnerabilities": {}}), ""))
    assert report.run(["npm", "audit"]) == {"vulnerabilities": {}}  # it exits non-zero when it finds something
