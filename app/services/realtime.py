"""Issue short-lived credentials for Panopta's optional local voice session."""

import os
from collections import deque
from app.core.clock import monotonic

import httpx

from app.services.feeds.http import FeedError
from app.services import capabilities, planner
from app.services.feeds import premium

KEY = os.getenv("OPENAI_REALTIME_API_KEY", "").strip()
MODEL = os.getenv("OPENAI_REALTIME_MODEL", "").strip() or "gpt-realtime-2.1"
_last_request = float("-inf")


GEMINI_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_LIVE_MODEL = os.getenv("GEMINI_LIVE_MODEL", "").strip() or "gemini-2.5-flash-native-audio-latest"
_last_gemini = float("-inf")

# Voice asks for data and map changes with the same typed steps as the chat; the older one-purpose data actions
# are left out, so a spoken question cannot get a different answer from a typed one.
_STEPS = capabilities.plain_schema(capabilities.MapSteps)
TOOLS = [("map_steps", "Show, count, rank, follow, highlight, fly to or compare live data on the map, and report what really happened. "
          "Use this for every question about aircraft, ships, earthquakes, fires, satellites and other layers.", _STEPS["properties"], ["steps"]),
         *(tool for tool in premium.TOOLS if tool[0] in ("read_map_state", "find_map_layers") or tool[0] not in planner.COVERED)]

INSTRUCTIONS = ("You are the voice of Panopta, a live 3D globe. Use its tools when asked to move or change the map. "
                "Read the map state for questions about what is selected, what is in view or what the user is pointing at "
                "(\"what's this?\", \"fly there\"). Say only what the tools report: never turn a failed or partial answer into zero. "
                "Speak briefly and distinguish estimates from live measurements.")



class RealtimeBusy(FeedError):
    """A new token was requested too soon."""


def _per_hour():
    try:
        return max(1, int(os.getenv("REALTIME_SESSIONS_PER_HOUR", "").strip() or 20))
    except ValueError:
        return 20


# Voice sessions are paid by the minute, so this server starts at most REALTIME_SESSIONS_PER_HOUR of them
# (both providers together) in any hour. A guard for this app, not a billing cap: provider budgets rule.
_started = deque()


def take_session_slot(now=None):
    now = monotonic() if now is None else now
    while _started and now - _started[0] >= 3600:
        _started.popleft()
    limit = _per_hour()
    if len(_started) >= limit:
        minutes = max(1, round((3600 - (now - _started[0])) / 60))
        raise RealtimeBusy(f"This server has started {limit} voice sessions in the last hour (REALTIME_SESSIONS_PER_HOUR). "
                           f"Try again in about {minutes} min, or type your question.")
    _started.append(now)


async def create_secret(client):
    global _last_request
    now = monotonic()
    if now - _last_request < 15:
        raise RealtimeBusy("Wait a few seconds before starting another voice session.")
    take_session_slot(now)
    _last_request = now
    tools = [{"type": "function", "name": name, "description": description,
              "parameters": {"type": "object", "properties": properties, **({"required": required} if required else {})}}
             for name, description, properties, required in TOOLS]
    session = {
        "type": "realtime",
        "model": MODEL,
        "instructions": INSTRUCTIONS,
        "audio": {
            "input": {"turn_detection": {"type": "server_vad", "interrupt_response": True},
                      "transcription": {"model": "gpt-4o-mini-transcribe"}},
            "output": {"voice": "marin"},
        },
        "tools": tools,
    }
    try:
        response = await client.http.post("https://api.openai.com/v1/realtime/client_secrets",
                                          json={"session": session, "expires_after": {"anchor": "created_at", "seconds": 60}},
                                          headers={"Authorization": f"Bearer {KEY}"}, timeout=12)
        response.raise_for_status()
        value = response.json().get("value")
        if not isinstance(value, str) or not value:
            raise ValueError("Missing realtime client secret")
        return value
    except (httpx.HTTPError, ValueError, AttributeError) as error:
        raise FeedError("OpenAI could not start the realtime voice session.") from error


def _gemini_schema(schema):
    """JSON-schema tool parameters in the upper-case type names the Live API expects."""
    if not isinstance(schema, dict):
        return schema
    out = {}
    for key, value in schema.items():
        if key == "type" and isinstance(value, str):
            out[key] = value.upper()
        elif key == "properties" and isinstance(value, dict):
            out[key] = {name: _gemini_schema(item) for name, item in value.items()}
        elif key == "items":
            out[key] = _gemini_schema(value)
        elif key in ("description", "enum", "required", "minimum", "maximum", "format", "nullable"):
            out[key] = value
    return out


def gemini_setup(language=None):
    declarations = []
    for name, description, properties, required in TOOLS:
        declaration = {"name": name, "description": description}
        if properties:
            declaration["parameters"] = _gemini_schema({"type": "object", "properties": properties, "required": required})
        declarations.append(declaration)
    speak = f" Speak {language}." if language and language != "English" else ""
    return {
        "model": f"models/{GEMINI_LIVE_MODEL}",
        "generationConfig": {"responseModalities": ["AUDIO"]},
        "systemInstruction": {"parts": [{"text": INSTRUCTIONS + speak}]},
        "tools": [{"functionDeclarations": declarations}],
        "inputAudioTranscription": {},
        "outputAudioTranscription": {},
    }


async def create_gemini_token(client):
    """A single-use token that can open one Live session in the next minute and lasts ten; the API key
    itself never reaches the browser."""
    global _last_gemini
    now = monotonic()
    if now - _last_gemini < 5:
        raise RealtimeBusy("Wait a few seconds before starting another voice session.")
    take_session_slot(now)
    _last_gemini = now
    from datetime import UTC, datetime, timedelta
    moment = datetime.now(UTC)
    stamp = lambda delta: (moment + delta).isoformat(timespec="seconds").replace("+00:00", "Z")  # noqa: E731
    body = {"uses": 1, "expireTime": stamp(timedelta(minutes=10)), "newSessionExpireTime": stamp(timedelta(minutes=1)),
            "liveConnectConstraints": {"model": f"models/{GEMINI_LIVE_MODEL}"}}
    try:
        response = await client.http.post("https://generativelanguage.googleapis.com/v1alpha/auth_tokens", json=body,
                                          headers={"x-goog-api-key": GEMINI_KEY}, timeout=12)
        response.raise_for_status()
        name = response.json().get("name")
        if not isinstance(name, str) or not name.startswith("auth_tokens/"):
            raise ValueError("Missing Gemini token")
        return name
    except (httpx.HTTPError, ValueError, AttributeError) as error:
        raise FeedError("Gemini could not start the live voice session.") from error
