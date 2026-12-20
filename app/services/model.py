"""Which model answers: the local AI, or a cloud model whose key the person set, and whether it can be used now.

agent.py holds the conversation with it. A request never moves to another provider by itself.
"""

from functools import partial
from time import monotonic

import httpx

from app.services import realtime
from app.services.feeds import premium

# The model call's limits. One context size for every local call (a different one reloads the model).
LOCAL_OPTIONS = {"num_ctx": 16384, "temperature": 0.1}
NOTICE = "This needs an AI assistant. Enable a provider in Ask or use a connected external AI client."
CHECK_SECONDS = 300  # a cloud key that answered this recently is not asked again
_checked = {}
LABELS = {"local": "Local", "openai": "OpenAI", "gemini": "Gemini"}


async def _gemini(send, action="", **options):
    """Ask Google about or through the Gemini model. The default model being closed to this key moves to the next one."""
    def ask():
        return send(f"https://generativelanguage.googleapis.com/v1beta/models/{premium.GEMINI_MODEL}{action}",
                    headers={"x-goog-api-key": premium.GEMINI_KEY}, **options)
    response = await ask()
    if response.status_code == 404 and premium.GEMINI_MODEL == premium.GEMINI_CHEAPEST and not premium.env("GEMINI_MODEL"):
        premium.GEMINI_MODEL = premium.GEMINI_NEXT
        response = await ask()
    return response


def use_key(name, value):
    """Put a key saved in the keys panel to work at once. True when the assistant now uses it, False when it needs a restart."""
    if name == "GEMINI_API_KEY":
        premium.GEMINI_KEY = realtime.GEMINI_KEY = value
        if not premium.env("GEMINI_MODEL"):
            premium.GEMINI_MODEL = premium.GEMINI_CHEAPEST  # another account may be allowed the cheapest model
        failed("gemini")
        return True
    return False


async def cloud_state(client, provider):
    """Whether a cloud model can really be used now: its key is accepted and it names the model. Reading a model's
    description costs nothing and sends nothing of the person's."""
    at, state = _checked.get(provider, (0, None))
    if state and monotonic() - at < (CHECK_SECONDS if state["state"] == "ready" else 20):
        return state
    if provider == "openai":
        ask = partial(client.http.get, f"https://api.openai.com/v1/models/{premium.OPENAI_MODEL}", headers={"Authorization": f"Bearer {premium.OPENAI_KEY}"})
    else:
        ask = partial(_gemini, client.http.get)
    try:
        status = (await ask(timeout=6)).status_code
        state = ({"state": "ready", "detail": ""} if status == 200
                 else {"state": "error", "detail": "The provider rejected the configured key."} if status in (400, 401, 403)
                 else {"state": "error", "detail": "The provider does not offer the configured model to this key."} if status == 404
                 else {"state": "error", "detail": f"The provider is not answering ({status})."})
    except httpx.HTTPError:
        state = {"state": "error", "detail": "The provider could not be reached."}
    _checked[provider] = (monotonic(), state)
    return state


def failed(provider):
    """A cloud request failed, so its state is read again before it is called ready."""
    _checked.pop(provider, None)
