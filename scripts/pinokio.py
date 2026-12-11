"""Panopta under Pinokio (pinokio.computer): install, start, update and reset for the scripts in pinokio/.

Standard library only, so it runs before the project's environment exists. Keys come from the app-scoped
pinokio/ENVIRONMENT file (copied from pinokio/_ENVIRONMENT on install); this helper never prints a value.
Panopta works with no keys at all, so every key there starts commented out.

Sharing stays off: Pinokio's tunnel sharing can expose the app and logs login passcodes, so start refuses
to run when it is switched on. The launcher design follows MIT-licensed prior work (THIRD_PARTY_NOTICES.md).
"""

from __future__ import annotations

import argparse
import os
import pathlib
import shutil
import signal
import subprocess
import sys
import time
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
PINOKIO = ROOT / "pinokio"
ENVIRONMENT = PINOKIO / "ENVIRONMENT"
TEMPLATE = PINOKIO / "_ENVIRONMENT"
INSTALLED = PINOKIO / ".installed"
SHARE_SENTINEL = "__panopta_sharing_disabled__"
# Launcher settings, not app configuration: they stay out of the app's environment.
LAUNCHER_FIELDS = {"PINOKIO_SHARE_CLOUDFLARE", "PINOKIO_SHARE_LOCAL", "PINOKIO_SHARE_VAR"}


def say(text: str) -> None:
    print(f"[Pinokio] {text}", flush=True)


def read_environment(path: pathlib.Path | None = None) -> dict[str, str]:
    """KEY=value lines of an ENVIRONMENT file. Blank values are kept: they switch a key off."""
    path = path or ENVIRONMENT
    values: dict[str, str] = {}
    if not path.exists():
        return values
    raw = path.read_bytes()
    text = raw.decode("utf-16") if raw[:2] in (b"\xff\xfe", b"\xfe\xff") else raw.decode("utf-8-sig")
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip().removeprefix("export ").strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        if key.isidentifier():
            values[key] = value
    return values


def sharing_problem(env: dict[str, str]) -> str | None:
    """Why the launch must stop, when Pinokio sharing is switched on."""
    on = lambda key: env.get(key, "").strip().lower() in {"1", "true", "yes"}  # noqa: E731
    if on("PINOKIO_SHARE_CLOUDFLARE") or on("PINOKIO_SHARE_LOCAL") or env.get("PINOKIO_SHARE_VAR", SHARE_SENTINEL) != SHARE_SENTINEL:
        return ("Pinokio sharing is switched on. Panopta only runs locally under Pinokio: set PINOKIO_SHARE_CLOUDFLARE=false, "
                f"PINOKIO_SHARE_LOCAL=false and PINOKIO_SHARE_VAR={SHARE_SENTINEL} in pinokio/ENVIRONMENT.")
    return None


def app_environment(base: dict[str, str], file_values: dict[str, str]) -> dict[str, str]:
    """The app's environment: the file's values win over inherited ones, blank values remove a key."""
    env = dict(base)
    for key, value in file_values.items():
        if key in LAUNCHER_FIELDS:
            continue
        if value:
            env[key] = value
        else:
            env.pop(key, None)
    return env


def uv() -> str:
    found = shutil.which("uv")
    if found:
        return found
    say("Installing uv (the Python project manager Panopta uses)…")
    subprocess.run([sys.executable, "-m", "pip", "install", "--quiet", "uv"], check=True)
    found = shutil.which("uv") or str(pathlib.Path(sys.executable).with_name("uv"))
    if not pathlib.Path(found).exists():
        raise SystemExit("[Pinokio] uv could not be installed. Install it from https://docs.astral.sh/uv/ and try again.")
    return found


def install() -> None:
    if not ENVIRONMENT.exists() and TEMPLATE.exists():
        shutil.copyfile(TEMPLATE, ENVIRONMENT)
        os.chmod(ENVIRONMENT, 0o600)
    say("Installing Python and Panopta's packages…")
    subprocess.run([uv(), "sync", "--locked"], cwd=ROOT, check=True)
    INSTALLED.write_text("ok\n")
    say("Installed. Press Start.")


def update() -> None:
    if (ROOT / ".git").exists():
        dirty = subprocess.run(["git", "status", "--porcelain", "--untracked-files=no"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
        if dirty:
            say("Local changes found, so the code was not updated. Commit or stash them, then update again.")
        else:
            subprocess.run(["git", "pull", "--ff-only"], cwd=ROOT, check=False)
    install()


def reset() -> None:
    say("Removing the Python environment and reinstalling…")
    shutil.rmtree(ROOT / ".venv", ignore_errors=True)
    INSTALLED.unlink(missing_ok=True)
    install()


def start(port: str | None) -> int:
    file_values = read_environment()
    problem = sharing_problem({**os.environ, **file_values})
    if problem:
        say(problem)
        return 1
    try:
        number = int(port or os.environ.get("PORT", ""))
        assert 0 < number < 65536
    except (ValueError, AssertionError):
        say("Pinokio did not give a valid local port.")
        return 1
    env = app_environment(dict(os.environ), file_values)
    env["PANOPTA_LAUNCHER"] = "pinokio"
    keys = sorted(k for k, v in file_values.items() if v and k not in LAUNCHER_FIELDS)
    say(f"Local-only launch. Keys set in pinokio/ENVIRONMENT: {', '.join(keys) if keys else 'none (keyless mode)'}.")
    server = subprocess.Popen([uv(), "run", "--no-sync", "fastapi", "run", "app/main.py", "--host", "127.0.0.1", "--port", str(number)],
                              cwd=ROOT, env=env)

    def stop(*_):
        server.terminate()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, stop)
    url = f"http://127.0.0.1:{number}/"
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline and server.poll() is None:
        try:
            with urllib.request.urlopen(url + "healthz", timeout=2) as answer:
                if answer.status == 200:
                    say(f"Ready at {url}")
                    break
        except OSError:
            time.sleep(0.5)
    else:
        if server.poll() is None:
            say("The server did not answer within three minutes; see the log above.")
    return server.wait()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("command", choices=("install", "start", "update", "reset"))
    parser.add_argument("--port")
    args = parser.parse_args(argv)
    if args.command == "start":
        return start(args.port)
    {"install": install, "update": update, "reset": reset}[args.command]()
    return 0


if __name__ == "__main__":
    sys.exit(main())
