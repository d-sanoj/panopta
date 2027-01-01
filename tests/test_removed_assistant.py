"""The built-in assistant (its chat, its voice, the models and keys behind it and the sandbox for code they wrote) was
removed on December 22. An MCP client works the map only by connecting to it (controllers/capabilities.py). Code such a
client sends runs in visual-sandbox.js, which the owner asked for on December 24."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EARTH = ROOT / "app/views/static/earth"


def test_the_assistant_routes_are_gone(app_client):
    paths = app_client.get("/openapi.json").json()["paths"]
    assert not any("/assistant" in path for path in paths)
    assert app_client.post("/api/v1/assistant/turn", json={"messages": []}).status_code == 404
    assert app_client.get("/api/v1/assistant/sandbox.js").status_code == 404


def test_its_files_are_gone():
    for name in ("agent", "model", "realtime", "local_assistant"):
        assert not (ROOT / f"app/services/{name}.py").exists(), name
    for name in ("assistant", "agent", "agent-tools", "agent-operator", "agent-state", "agent-sandbox", "code-runner", "figure", "realtime", "spotlight"):
        assert not (EARTH / f"{name}.js").exists(), name


def test_nothing_contacts_a_model_or_listens():
    sources = [*(ROOT / "app").rglob("*.py"), *EARTH.glob("*.js"), ROOT / "app/views/templates/earth.html", ROOT / ".env.example"]
    for source in sources:
        text = source.read_text(encoding="utf-8")
        for word in ("generativelanguage.googleapis.com", "api.openai.com", "ollama", "GEMINI_API_KEY", "OPENAI_API_KEY", "getUserMedia", "SpeechRecognition", "RTCPeerConnection", "speechSynthesis", "/assistant/"):
            # The sandbox names what it takes away from the code it runs.
            assert word not in text or (source.name, word) == ("visual-sandbox.js", "RTCPeerConnection"), (source.name, word)


def test_no_voice_or_sharing_action_is_offered():
    from app.services import map_tools

    names = {action[0] for action in map_tools.ACTIONS}
    assert not names & {"stop_listening", "share_map_control"} and "show_figure" not in map_tools.TOOLS
