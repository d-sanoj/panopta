"""Known vulnerabilities and newer versions of everything Panopta is built on, told to the owner by mail.

    uv run python scripts/dependency_report.py                       # print what is known, change nothing
    uv run python scripts/dependency_report.py --updates             # newer versions too
    uv run python scripts/dependency_report.py --updates --publish   # in GitHub Actions: keep the GitHub issues up to date

Vulnerabilities come from `uv audit` (Python, uv.lock), `npm audit` (the JavaScript copied into app/views/static/vendor/,
listed in .github/vendored-js/) and, with --image FILE, a Grype report on the Docker image. A finding never fails the run.

Nothing here knows a mail address. The report is a GitHub issue assigned to the repository's owner, and GitHub mails the
owner. It is one issue per branch: a new finding adds a comment, which is a new mail; the same findings again send none;
when all are gone the issue closes itself. A source that could not be asked is named, is never taken for "nothing found",
and is the only thing that makes this script fail.
"""

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent
VENDORED = ROOT / ".github" / "vendored-js"
WORKFLOWS = ROOT / ".github" / "workflows"
BOT = "github-actions[bot]"
MARK = re.compile(r"<!-- panopta-report (\{.*?\}) -->", re.S)
LONGEST = 60  # rows in one table; an issue holds 65,536 characters


class NotChecked(Exception):
    """A source gave no usable answer."""


def run(command, cwd=ROOT, tries=3):
    """The JSON a command prints. These tools exit non-zero when they find something, so only the output counts."""
    said = ""
    for attempt in range(tries):
        if attempt:
            time.sleep(5 * attempt)
        try:
            done = subprocess.run(command, cwd=cwd, capture_output=True, text=True, timeout=180)
        except (OSError, subprocess.TimeoutExpired) as error:
            said = str(error)
            continue
        said = (done.stderr or done.stdout).strip()
        try:
            answer = json.loads(done.stdout or ("{}" if done.returncode == 0 else ""))
        except ValueError:
            continue
        if not (isinstance(answer, dict) and answer.get("error")):
            return answer
        said = str(answer["error"])
    raise NotChecked(" ".join(said.split())[-200:] or "no answer")


def fetch(url):
    request = Request(url, headers={"Accept": "application/json", "User-Agent": "dependency-report"})
    for attempt in range(3):
        try:
            with urlopen(request, timeout=30) as answer:
                return json.load(answer)
        except (OSError, ValueError) as error:
            if attempt == 2:
                raise NotChecked(str(error)[:200]) from error
            time.sleep(2 + 3 * attempt)


# --- Vulnerabilities: each finding is {id, where, package, version, severity, what, fixed, link} ---


def python_findings(report):
    for row in report["vulnerabilities"]:
        package = row["dependency"]
        yield {"id": row["id"], "where": "Python", "package": package["name"], "version": package["version"], "severity": "",
               "what": row.get("summary") or row.get("display_id") or row["id"], "fixed": ", ".join(row.get("fix_versions") or []),
               "link": f"https://osv.dev/vulnerability/{row['id']}"}
    for row in report.get("adverse_statuses") or []:  # a project its authors gave up or PyPI put in quarantine
        package = row.get("dependency") or row
        status = str(row.get("status") or "no longer maintained")
        yield {"id": f"status-{status}", "where": "Python", "package": package.get("name", "?"), "version": package.get("version", ""),
               "severity": "", "what": f"The project is marked: {status}", "fixed": "", "link": f"https://pypi.org/project/{package.get('name', '')}/"}


def vendored_findings(report, versions):
    for name, row in report["vulnerabilities"].items():
        for advisory in row["via"]:
            if not isinstance(advisory, dict):
                continue  # only the name of the package inside it that is affected, which has its own row
            fix = row.get("fixAvailable")
            yield {"id": advisory["url"].rsplit("/", 1)[-1], "where": "JavaScript", "package": name, "version": versions.get(name, ""),
                   "severity": advisory.get("severity", ""), "what": advisory["title"], "link": advisory["url"],
                   "fixed": f"not in {advisory.get('range', '')}" if fix else ""}


def image_findings(report):
    for match in report["matches"]:
        package, flaw = match["artifact"], match["vulnerability"]
        if package.get("type") != "deb" or flaw.get("severity") not in ("High", "Critical"):
            continue  # the Python packages in the image come from uv.lock, which is asked about above
        yield {"id": flaw["id"], "where": "Docker image", "package": package["name"], "version": package["version"],
               "severity": flaw["severity"].lower(), "what": flaw.get("description") or flaw["id"],
               "fixed": ", ".join((flaw.get("fix") or {}).get("versions") or []), "link": flaw.get("dataSource") or ""}


def vulnerabilities(image=None):
    """Every finding once, and the sources that could not be asked."""
    lock = json.loads((VENDORED / "package-lock.json").read_text(encoding="utf-8"))["packages"]
    versions = {name.rsplit("node_modules/", 1)[-1]: row.get("version", "") for name, row in lock.items() if name}
    sources = {
        "Python": lambda: python_findings(run(["uv", "audit", "--locked", "--output-format", "json", "--preview-features", "audit-command,json-output"])),
        "JavaScript": lambda: vendored_findings(run(["npm", "audit", "--package-lock-only", "--json"], VENDORED), versions),
    }
    if image:
        sources["Docker image"] = lambda: image_findings(read_image(image))
    return gather(sources)


def read_image(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise NotChecked(f"the scan of the image left no report ({error})") from error


def gather(sources):
    found, unasked = {}, {}
    for name, ask in sources.items():
        try:
            for row in ask():
                found.setdefault((row["where"], row["package"], row["version"], row["id"]), row)
        except NotChecked as error:
            unasked[name] = str(error)
        except (KeyError, TypeError, AttributeError) as error:  # the tools call their JSON a preview: it may change
            unasked[name] = f"its answer has a new form ({type(error).__name__}: {error})"
    return [found[key] for key in sorted(found)], unasked


# --- Newer versions: each is {id, where, package, version, latest, link} ---


def numbers(version):
    return tuple(int(part) for part in re.findall(r"\d+", version)[:4])


def python_updates(text):
    for name, version, latest in re.findall(r"^[├└]── ([\w.-]+)(?:\[[^\]]*\])? v(\S+).*?\(latest: v([^)\s]+)\)", text, re.M):
        yield {"id": latest, "where": "Python", "package": name, "version": version, "latest": latest, "link": f"https://pypi.org/project/{name}/#history"}


def ask_uv_tree():
    done = subprocess.run(["uv", "tree", "--locked", "--outdated", "--depth", "1"], cwd=ROOT, capture_output=True, text=True, timeout=180)
    if done.returncode:
        raise NotChecked(" ".join(done.stderr.split())[-200:])
    return done.stdout


def vendored_updates(report):
    for name, row in report.items():
        if row["wanted"] != row["latest"]:
            yield {"id": row["latest"], "where": "JavaScript", "package": name, "version": row["wanted"], "latest": row["latest"],
                   "link": f"https://www.npmjs.com/package/{name}"}


def pinned_tools(texts):
    """The tools the workflows and the Dockerfile name a version of, as {PyPI name: version}."""
    names = {"RUFF_VERSION": "ruff", "PLAYWRIGHT_VERSION": "playwright", "UV_VERSION": "uv", "ZIZMOR_VERSION": "zizmor"}
    found = {}
    for text in texts:
        for variable, version in re.findall(r'(\w+_VERSION): "([\d.]+)"', text):
            if variable in names:
                found[names[variable]] = version
    return found


def tool_updates():
    for name, version in pinned_tools(path.read_text(encoding="utf-8") for path in WORKFLOWS.glob("*.yml")).items():
        latest = fetch(f"https://pypi.org/pypi/{name}/json")["info"]["version"]
        if numbers(latest) > numbers(version):
            yield {"id": latest, "where": "CI tool", "package": name, "version": version, "latest": latest, "link": f"https://pypi.org/project/{name}/#history"}


def used_actions(texts):
    """The actions the workflows use, as {owner/repo: tag}; an action in a folder of its repository counts once."""
    return {"/".join(name.split("/")[:2]): tag for text in texts for name, tag in re.findall(r"uses: ([\w.-]+/[\w./-]+)@(v[\d.]+)", text)}


def action_updates():
    for name, tag in used_actions(path.read_text(encoding="utf-8") for path in WORKFLOWS.glob("*.yml")).items():
        tags = [row["ref"].removeprefix("refs/tags/") for row in run(["gh", "api", f"repos/{name}/git/matching-refs/tags/v"])]
        same = [other for other in tags if re.fullmatch(r"v\d+" + r"\.\d+" * tag.count("."), other)]
        latest = max(same, key=numbers, default=tag)
        if numbers(latest) > numbers(tag):
            yield {"id": latest, "where": "GitHub action", "package": name, "version": tag, "latest": latest, "link": f"https://github.com/{name}/releases"}


def updates():
    return gather({
        "Python": lambda: python_updates(ask_uv_tree()),
        "JavaScript": lambda: vendored_updates(run(["npm", "outdated", "--json", "--package-lock-only"], VENDORED)),
        "CI tool": tool_updates,
        "GitHub action": action_updates,
    })


# --- The report and its issue ---

ADVICE = {
    "Python": "Python: `uv lock --upgrade-package NAME`, then run the tests.",
    "JavaScript": "JavaScript: copy the new version into `app/views/static/vendor/` and write its number in `.github/vendored-js/package.json`; "
                  "`npm install --package-lock-only` there renews the lock file. A package that is not in that file came inside Cesium or "
                  "another library: wait for that library's own new version.",
    "Docker image": "Docker image: build it again; the base image `python:3.13-slim` gets Debian's fixes by itself.",
    "CI tool": "CI tools: change the version at the top of the workflow file.",
    "GitHub action": "GitHub actions: change the tag after `@` in `.github/workflows/`.",
}


def plain(text, longest=140):
    """Text from an advisory as one table cell: it must not break the table, run as HTML or mention anybody."""
    text = " ".join(str(text).split())
    text = text if len(text) <= longest else text[:longest - 1] + "…"
    for sign, safe in (("&", "&amp;"), ("<", "&lt;"), (">", "&gt;"), ("|", "&#124;"), ("@", "&#64;"), ("[", "&#91;"), ("]", "&#93;"), ("`", "'")):
        text = text.replace(sign, safe)
    return text


def key(row):
    return " ".join((row["where"], row["package"], row["version"], row["id"]))


def table(rows):
    if "latest" in rows[0]:
        lines = ["| Kind | Name | Now | Newest |", "|---|---|---|---|"]
        lines += [f"| {row['where']} | [{plain(row['package'])}]({row['link']}) | {plain(row['version'])} | {plain(row['latest'])} |" for row in rows[:LONGEST]]
    else:
        lines = ["| Kind | Name | Version | How bad | What | Fixed in |", "|---|---|---|---|---|---|"]
        lines += [f"| {row['where']} | {plain(row['package'])} | {plain(row['version'])} | {row['severity'] or 'see link'} "
                  f"| [{plain(row['what'])}]({row['link']}) | {plain(row['fixed']) or 'no fix yet'} |" for row in rows[:LONGEST]]
    if len(rows) > LONGEST:
        lines.append(f"\n…and {len(rows) - LONGEST} more; the run's log lists all.")
    return "\n".join(lines)


def body(rows, unasked, seen):
    parts = [table(rows)] if rows else ["Nothing found."]
    parts += [f"**Could not be checked this time:** {name} ({plain(why)})" for name, why in unasked.items()]
    parts += ["What to do:\n" + "\n".join(f"- {ADVICE[where]}" for where in ADVICE if any(row["where"] == where for row in rows))] if rows else []
    # What was reported before, so that the next run mails only what is new. "--" would end the hidden comment early.
    return "\n\n".join(parts) + "\n\n<!-- panopta-report " + json.dumps(seen).replace("--", "-\\u002d") + " -->"


def decide(kind, branch, rows, unasked, issue):
    """What to do: (action, title, body, comment). `issue` is the newest one of this kind, open or closed, or None."""
    title = f"{'Vulnerable libraries' if kind == 'vulnerabilities' else 'Newer versions'} ({branch})"
    now, before = {key(row) for row in rows}, set(known(issue).get("ids", [])) if issue else set()
    # A source that did not answer has not said that its findings are gone.
    kept = {old for old in before - now if any(old.startswith(f"{name} ") for name in unasked)}
    seen = {"kind": kind, "branch": branch, "ids": sorted(now | kept)}
    fresh = [row for row in rows if key(row) not in before]
    if not issue or issue["state"] == "closed":
        # Somebody who closed the issue has read it: the same findings do not come back, a new one does.
        return ("open", title, body(rows, unasked, seen), None) if fresh else ("nothing", title, None, None)
    if not now and not kept:
        return "close", title, body(rows, unasked, seen), "All of it is solved. This closes by itself, and a new one opens when something new is found."
    return "update", title, body(rows, unasked, seen), f"New since the last report:\n\n{table(fresh)}" if fresh else None


def known(issue):
    found = MARK.search(issue.get("body") or "")
    try:
        return json.loads(found[1]) if found else {}
    except ValueError:
        return {}


def github(method, path, data=None):
    command = ["gh", "api", "--method", method, f"repos/{os.environ['GITHUB_REPOSITORY']}/{path}"]
    done = subprocess.run([*command, *(["--input", "-"] if data else [])], input=json.dumps(data) if data else None,
                          capture_output=True, text=True, timeout=60)
    if done.returncode:
        sys.exit(f"GitHub refused {method} {path}: {done.stderr.strip()[:300]}")
    return json.loads(done.stdout or "null")


def publish(kind, branch, rows, unasked):
    # Anybody can open an issue in a public repository, so only the workflow's own ones are read.
    issues = [row for row in github("GET", f"issues?state=all&sort=created&direction=desc&per_page=100&creator={BOT.replace('[', '%5B').replace(']', '%5D')}")
              if row["user"]["login"] == BOT and (known(row).get("kind"), known(row).get("branch")) == (kind, branch)]
    action, title, text, comment = decide(kind, branch, rows, unasked, issues[0] if issues else None)
    if action == "open":
        # Being assigned is what makes GitHub write the owner a mail.
        made = github("POST", "issues", {"title": title, "body": text, "assignees": [os.environ["GITHUB_REPOSITORY_OWNER"]]})
        return f"opened issue {made['number']}"
    if action == "nothing":
        return "nothing new to report"
    number = issues[0]["number"]
    github("PATCH", f"issues/{number}", {"body": text})
    if comment:
        github("POST", f"issues/{number}/comments", {"body": comment})
    if action == "close":
        github("PATCH", f"issues/{number}", {"state": "closed", "state_reason": "completed"})
    return f"{'closed' if action == 'close' else 'updated'} issue {number}{' with a comment' if comment else ', nothing new'}"


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--image", help="a Grype JSON report on the Docker image")
    parser.add_argument("--updates", action="store_true", help="also look for newer versions")
    parser.add_argument("--publish", action="store_true", help="keep the GitHub issues up to date (needs GH_TOKEN)")
    options = parser.parse_args()
    branch = os.environ.get("REPORT_BRANCH") or os.environ.get("GITHUB_REF_NAME") or "this copy"
    summary, broken = [], False
    for kind, heading, ask in (("vulnerabilities", "Known vulnerabilities", lambda: vulnerabilities(options.image)), ("updates", "Newer versions", updates)):
        if kind == "updates" and not options.updates:
            continue
        rows, unasked = ask()
        broken |= bool(unasked)
        print(f"{heading}: {len(rows)}")
        for row in rows:
            print("  " + key(row) + (f" -> {row['latest']}" if "latest" in row else f": {' '.join(row['what'].split())[:120]}"))
        for name, why in unasked.items():
            print(f"  could not check {name}: {why}")
        done = publish(kind, branch, rows, unasked) if options.publish else "not published"
        print(f"  {done}")
        summary += [f"### {heading}: {len(rows)}", "", table(rows) if rows else "Nothing found.", "",
                    *(f"Could not check {name}: {plain(why)}\n" for name, why in unasked.items()), f"_{done}_", ""]
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as out:
            out.write("\n".join(summary) + "\n")
    sys.exit(1 if broken else 0)


if __name__ == "__main__":
    main()
