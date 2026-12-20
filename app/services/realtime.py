"""Issue short-lived credentials for Panopta's optional local voice session."""

import os
from collections import deque
from app.core.clock import monotonic

import httpx

from app.services.feeds.http import FeedError
from app.services import agent

KEY = os.getenv("OPENAI_REALTIME_API_KEY", "").strip()
MODEL = os.getenv("OPENAI_REALTIME_MODEL", "").strip() or "gpt-realtime-2.1"
_last_request = float("-inf")


GEMINI_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_LIVE_MODEL = os.getenv("GEMINI_LIVE_MODEL", "").strip() or "gemini-2.5-flash-native-audio-latest"
_last_gemini = float("-inf")

# A spoken request is answered with the same tools and the same way of working as a typed one. Code and figures are left
# out: a conversation has no place to show them.
TOOLS = agent.schemas(without=agent.OWN)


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


async def create_secret(client, locale="en"):
    global _last_request
    now = monotonic()
    if now - _last_request < 15:
        raise RealtimeBusy("Wait a few seconds before starting another voice session.")
    take_session_slot(now)
    _last_request = now
    session = {
        "type": "realtime",
        "model": MODEL,
        "instructions": agent.instructions(locale, voice=True),
        "audio": {
            "input": {"turn_detection": {"type": "server_vad", "interrupt_response": True},
                      "transcription": {"model": "gpt-4o-mini-transcribe"}},
            "output": {"voice": "marin"},
        },
        "tools": [{"type": "function", **tool} for tool in TOOLS],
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
    """JSON-schema tool parameters in the upper-case type names the Live API expects. It wants a type for everything, so
    a value that may be of several kinds is asked for as text, which the tool reads as the number or word it is."""
    if not isinstance(schema, dict):
        return schema
    out = {} if "type" in schema else {"type": "STRING"}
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


def gemini_setup(locale="en"):
    declarations = []
    for tool in TOOLS:
        declaration = {"name": tool["name"], "description": tool["description"]}
        if tool["parameters"]["properties"]:  # the Live API refuses an object without any
            declaration["parameters"] = _gemini_schema(tool["parameters"])
        declarations.append(declaration)
    return {
        "model": f"models/{GEMINI_LIVE_MODEL}",
        "generationConfig": {"responseModalities": ["AUDIO"]},
        "systemInstruction": {"parts": [{"text": agent.instructions(locale, voice=True)}]},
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
