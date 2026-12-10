"""The Pinokio launcher helper: ENVIRONMENT parsing, the sharing guard, and the app's environment."""

import importlib.util
import json
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("pinokio_helper", ROOT / "scripts" / "pinokio.py")
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)


def test_environment_file_parsing(tmp_path):
    path = tmp_path / "ENVIRONMENT"
    path.write_text('# comment\nexport OPENAI_API_KEY="sk-test"\nGEMINI_API_KEY=\n  TOMTOM_API_KEY = abc \nnot a line\n')
    assert helper.read_environment(path) == {"OPENAI_API_KEY": "sk-test", "GEMINI_API_KEY": "", "TOMTOM_API_KEY": "abc"}
    path.write_bytes("FIRMS_MAP_KEY=x\n".encode("utf-16"))
    assert helper.read_environment(path) == {"FIRMS_MAP_KEY": "x"}
    assert helper.read_environment(tmp_path / "missing") == {}


def test_sharing_must_stay_off():
    assert helper.sharing_problem({}) is None
    assert helper.sharing_problem({"PINOKIO_SHARE_CLOUDFLARE": "false", "PINOKIO_SHARE_VAR": helper.SHARE_SENTINEL}) is None
    assert helper.sharing_problem({"PINOKIO_SHARE_CLOUDFLARE": "true"})
    assert helper.sharing_problem({"PINOKIO_SHARE_LOCAL": "1"})
    assert helper.sharing_problem({"PINOKIO_SHARE_VAR": "PORT"})


def test_file_values_win_and_blanks_remove():
    env = helper.app_environment({"GEMINI_API_KEY": "global", "PATH": "/bin"},
                                 {"GEMINI_API_KEY": "", "OPENAI_API_KEY": "k", "PINOKIO_SHARE_LOCAL": "false"})
    assert env == {"PATH": "/bin", "OPENAI_API_KEY": "k"}


def test_template_is_keyless_and_sharing_off():
    values = helper.read_environment(ROOT / "pinokio" / "_ENVIRONMENT")
    assert {k for k, v in values.items() if v and k not in helper.LAUNCHER_FIELDS} == set()
    assert helper.sharing_problem(values) is None


def test_start_refuses_shared_launch(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(helper, "ENVIRONMENT", tmp_path / "ENVIRONMENT")
    (tmp_path / "ENVIRONMENT").write_text("PINOKIO_SHARE_CLOUDFLARE=true\nOPENAI_API_KEY=sk-secret-value\n")
    assert helper.start("4199") == 1
    out = capsys.readouterr().out
    assert "sharing" in out and "sk-secret-value" not in out


def test_menu_states():
    script = """
      const menu = require('./pinokio/pinokio.js').menu;
      const kernel = (installed) => ({ exists: async () => installed });
      const info = (running, url) => ({ running: (s) => running.includes(s), local: () => (url ? { url } : null) });
      (async () => {
        const out = {
          fresh: await menu(kernel(false), info([])),
          installing: await menu(kernel(false), info(['install.js'])),
          idle: await menu(kernel(true), info([])),
          starting: await menu(kernel(true), info(['start.js'])),
          ready: await menu(kernel(true), info(['start.js'], 'http://127.0.0.1:42003/')),
        };
        console.log(JSON.stringify(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.map((i) => i.text)]))));
      })();"""
    result = subprocess.run(["node", "-e", script], cwd=ROOT, capture_output=True, text=True, check=True)
    assert json.loads(result.stdout) == {
        "fresh": ["Install"], "installing": ["Installing"], "idle": ["Start", "Update", "Repair installation"],
        "starting": ["Starting"], "ready": ["Open Panopta", "Server log"]}
