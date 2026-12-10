"""Saving keys to .env and the local-machine guard on the key routes."""

import os
import stat

import pytest

from app.services import key_store


@pytest.fixture
def env_file(tmp_path, monkeypatch):
    path = tmp_path / ".env"
    path.write_text("# keep me\nOTHER=1\nexport TOMTOM_API_KEY=old\n")
    monkeypatch.setattr(key_store, "ENV_FILE", path)
    yield path
    os.environ.pop("TOMTOM_API_KEY", None)


def test_save_replaces_one_line_and_locks_the_file(env_file):
    key_store.save("TOMTOM_API_KEY", "new-value_1")
    lines = env_file.read_text().splitlines()
    assert lines == ["# keep me", "OTHER=1", "TOMTOM_API_KEY=new-value_1"]
    assert stat.S_IMODE(env_file.stat().st_mode) == 0o600
    key_store.save("TOMTOM_API_KEY", "")
    assert "TOMTOM_API_KEY" not in env_file.read_text()


@pytest.mark.parametrize("value", ["two words", "line\nbreak", 'quote"', "x" * 600])
def test_bad_values_are_refused(env_file, value):
    with pytest.raises(key_store.KeyError_):
        key_store.save("TOMTOM_API_KEY", value)


def test_unknown_names_are_refused(env_file):
    with pytest.raises(key_store.KeyError_):
        key_store.save("PATH", "x")


def test_routes_refuse_other_origins(app_client):
    response = app_client.put("/api/v1/keys/TOMTOM_API_KEY", json={"value": "x"}, headers={"Origin": "https://evil.example"})
    assert response.status_code == 403
    response = app_client.put("/api/v1/keys/TOMTOM_API_KEY", json={"value": "x"}, headers={"Host": "attacker.example"})
    assert response.status_code == 403


def test_key_list_never_contains_values(app_client, monkeypatch):
    monkeypatch.setenv("TOMTOM_API_KEY", "secret-value-123")
    body = app_client.get("/api/v1/keys").text
    assert "secret-value-123" not in body
