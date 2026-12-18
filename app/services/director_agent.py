"""The Director's one model step: split a request into the separate tasks it asks for, in order.

The Director (app/views/static/earth/agent-director.js) handles fixed phrases and plain commands without a
model. Only a line that mixes them with something else comes here, and only with the local model: a cloud
model plans a whole line in one go. The prompt is short (about 150 tokens) and the answer is a small JSON
list, so it takes about half a second on an M-series Mac once the model is loaded.

The model only splits. Each task must be made of the request's own words: a task with words the request
does not have (an answer, an explanation, an invented step) means the split is not trusted, and the
request goes on whole.
"""

import json
import re

from app.services.feeds import premium

PROMPT = (
    "You split one request to a 3D globe app into the separate things it asks for, in the order asked. "
    "Keep each task in the user's own words. Keep together the words that belong to one thing: a place, a route, "
    "a filter or a question (\"flights from the USA to India\" is one task; \"turn on earthquakes and fly to Tokyo\" is two). "
    "Do not answer, explain, add or reword anything. Reply with JSON only: {\"tasks\": [\"...\"]}."
)
MAX_TASKS = 8
_WORD = re.compile(r"[^\W_]+", re.UNICODE)
_LEAD = re.compile(r"^(?:and|then|also|after that|and then)\s+", re.IGNORECASE)


def tasks_from(answer, text):
    """The tasks in a model answer, or None when the answer cannot be trusted as a split of `text`."""
    try:
        data = json.loads(answer) if isinstance(answer, str) else answer
    except ValueError:
        return None
    tasks = data.get("tasks") if isinstance(data, dict) else data
    if not isinstance(tasks, list):
        return None
    words = {word.lower() for word in _WORD.findall(text)}
    out = []
    for task in tasks:
        if not isinstance(task, str):
            return None
        task = _LEAD.sub("", task.strip().strip(".,;")).strip()
        if not task:
            continue
        own = [word.lower() for word in _WORD.findall(task)]
        # Words the request does not contain: allow one (a pronoun resolved, a plural), not an invented step.
        if len(task) > 300 or sum(word not in words for word in own) > max(1, len(own) // 5):
            return None
        out.append(task)
    if not out or len(out) > MAX_TASKS:
        return None
    return out


async def split(local, text):
    """The tasks in `text`, in order. One task (the whole request) when the model's split is not usable."""
    body = {
        "model": local.model,
        "messages": [{"role": "system", "content": PROMPT}, {"role": "user", "content": text}],
        "format": "json", "stream": False, "think": False, "keep_alive": premium.LOCAL_KEEP_ALIVE,
        "options": {**premium.LOCAL_OPTIONS, "num_predict": 200, "temperature": 0},
    }
    data = await local.chat(body)
    return tasks_from(data["message"].get("content") or "", text) or [text]
