"""The Director (drawings, camera tours, data packs, scene files), Stories (the panel, the story player and its
guided tours) and the first-visit "Where to start" card were removed (December 22). Share links and the orbit
key keep working through scenes.js."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EARTH = ROOT / "app/views/static/earth"


def test_pack_routes_are_gone(app_client):
    assert app_client.get("/api/v1/packs").status_code == 404
    paths = app_client.get("/openapi.json").json()["paths"]
    assert not any(path.startswith("/api/v1/packs") for path in paths)


def test_director_stories_and_first_run_files_are_gone():
    for path in ("director.js", "packs.js", "firstrun.js", "stories.js", "storyplayer.js"):
        assert not (EARTH / path).exists(), path
    assert not (ROOT / "app/services/packs.py").exists()
    assert not (ROOT / "app/controllers/packs.py").exists()
    assert not (ROOT / "app/data/packs").exists()


def test_no_browser_module_uses_the_removed_code():
    for module in [*EARTH.glob("*.js"), ROOT / "app/views/templates/earth.html"]:
        text = module.read_text(encoding="utf-8")
        for name in ("./director.js", "./packs.js", "./firstrun.js", "earth/director.js", "createDirector", "createFirstRun",
                     "createPackSession", '"director"', "first-run",
                     "./stories.js", "./storyplayer.js", "createStories", "createStoryPlayer", "play_story", '"stories"'):
            assert name not in text, (module.name, name)


def test_no_director_or_stories_action_is_offered():
    from app.services.map_tools import ACTIONS

    names = [action[0] for action in ACTIONS]
    assert "director" not in names
    panels = next(action for action in ACTIONS if action[0] == "open_panel")[2]["panel"]["enum"]
    assert "director" not in panels and "stories" not in panels
