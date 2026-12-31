"""The conversation between the person at a map and the app connected to it, so that they can ask in Panopta itself.

Panopta runs no model and calls none: the connected app asks for the next question and waits (listen), and what it
sends back is shown beside the map. A question is never lost. One that was handed to an app that then went silent is
handed out again the next time the app asks, and one nobody has taken waits, also for the next connection.
"""

import asyncio
from collections import deque
from contextlib import suppress
from dataclasses import dataclass, field
from time import monotonic, time

MOST_QUESTION, MOST_REPLY = 4000, 8000  # characters
MOST_OPEN, MOST_MESSAGES = 10, 100
GAP_SECONDS = 60        # between two short waits a model needs a moment; so long it still counts as listening
ARRIVE_SECONDS = 90     # from connecting to its first wait
SILENT_SECONDS = 240    # at work it may think or write code for a while without calling anything
SHORT_WAIT = 300        # waits up to here cost the app a turn each, so they end sooner when nothing is asked
REST_SHORT, REST_LONG = 600, 4 * 3600
TICK_SECONDS = 5        # how often a wait looks whether its map is still there

HALTED = {"ok": False, "code": "cancelled", "note": ("The person pressed Stop in Panopta, so this was not done. Stop this work now, sub-agents too, and do not finish it. "
                                                      "Then call next_request without a reply to hear what they want instead.")}


class TalkError(ValueError):
    """Why something cannot be said now, in words for whoever tried."""


@dataclass
class Message:
    id: int
    who: str            # person or app
    text: str
    number: int         # the version of the talk that last changed it
    state: str = ""     # of a question: waiting, given, answered, stopped or unanswered
    at: float = field(default_factory=time)
    given: int = 0      # how often it was handed out

    def shown(self):
        return {"id": self.id, "who": self.who, "text": self.text, "state": self.state, "at": round(self.at * 1000)}


class Talk:
    def __init__(self):
        self.messages = deque(maxlen=MOST_MESSAGES)
        self.version = self.made = self.turn = self.waits = self.halts = 0
        self.halted = self.met = False
        self.draft = None                # the answer of a finished job, in case the app forgets to send it
        self.seen = self.quiet = monotonic()
        self.bell = asyncio.Event()

    # --- The person ------------------------------------------------------------------------------------------

    def ask(self, text):
        text = text.strip()
        if not text:
            raise TalkError("Type a question first.")
        if len(text) > MOST_QUESTION:
            raise TalkError(f"That is too long. {MOST_QUESTION:,} characters fit in one message.")
        if len(self._in("waiting")) >= MOST_OPEN:
            raise TalkError("Too many questions are waiting already. Wait for an answer first.")
        self.quiet = monotonic()
        message = self._add("person", text, "waiting")
        self._ring()
        return message

    def stop(self, busy=False):
        """Stop what is being worked on, or take back the last question nobody has taken yet. `busy`: the app is working
        the map, perhaps for something typed in the app itself."""
        given = self._in("given")
        if given or busy:
            for one in given:
                self._mark(one, "stopped")
            self.halted, self.draft = True, None
            self.halts += 1
            return True
        if waiting := self._in("waiting"):
            self._mark(waiting[-1], "stopped")
            return True
        return False

    # --- The app ---------------------------------------------------------------------------------------------

    def arrived(self):
        """Another connection: whatever the last one held is open again."""
        self.met = self.halted = False
        self.seen = self.quiet = monotonic()
        self.draft = None
        for one in self._in("given"):
            one.given = 0
            self._mark(one, "waiting")

    def sign(self):
        self.seen = monotonic()

    def reply(self, text, answers=None):
        """What the app says. `answers` is the id of the question it answers; without it, the one it was given."""
        text = text.strip()[:MOST_REPLY]
        if not text:
            return
        given = [one for one in self._in("given") if answers in (None, one.id)]
        last = next((one for one in reversed(self.messages) if one.who == "app"), None)
        if not given and last and last.text == text:
            return  # the same request again, because its first answer did not reach the app
        for one in given:
            self._mark(one, "answered")
        self._add("app", text)
        self.draft, self.quiet = None, monotonic()

    async def listen(self, seconds, alive=lambda: True):
        """The next question, as {"question", "note"}. Only the newest wait counts: an older one is somebody who gave up."""
        self.turn += 1
        mine = self.turn
        self.met, self.halted, self.seen = True, False, monotonic()
        self._ring()
        again = self._unanswered()
        self.waits += 1
        until = monotonic() + seconds
        try:
            while True:
                if mine != self.turn:
                    return {"question": None, "note": "Another next_request of this connection is waiting now, so this one ended. Do not wait here as well."}
                if not alive():
                    return {"question": None, "ended": True, "note": "The connection to the map has ended: it was closed, or the person pressed Disconnect. Stop waiting and say so."}
                if again or (waiting := self._in("waiting")):
                    return self._give(again or waiting[0], bool(again))
                left = until - monotonic()
                if left <= 0:
                    return self._nothing(seconds)
                bell = self.bell
                with suppress(TimeoutError):
                    await asyncio.wait_for(bell.wait(), min(left, TICK_SECONDS))
        finally:
            self.waits -= 1
            self.seen = monotonic()

    # --- What the page shows -----------------------------------------------------------------------------------

    def state(self, busy=False):
        """arriving, listening, working or away. Time alone can change it."""
        quiet = monotonic() - self.seen
        if busy:
            return "working"
        if self._in("given"):
            return "working" if quiet < SILENT_SECONDS else "away"
        if self.waits:
            return "listening"
        if not self.met:
            return "arriving" if quiet < ARRIVE_SECONDS else "away"
        return "listening" if quiet < GAP_SECONDS else "away"

    def since(self, heard, busy=False):
        """What a page that has seen version `heard` still has to show."""
        return {"version": self.version, "state": self.state(busy), "messages": [one.shown() for one in self.messages if one.number > heard]}

    # --- Inside ------------------------------------------------------------------------------------------------

    def _in(self, state):
        return [one for one in self.messages if one.state == state]

    def _add(self, who, text, state=""):
        self.version += 1
        self.made += 1
        message = Message(self.made, who, text, self.version, state)
        if len(self.messages) == MOST_MESSAGES and self.messages[0].state in ("waiting", "given"):
            self.messages.rotate(-1)  # an open question is not the one to forget
        self.messages.append(message)
        return message

    def _mark(self, message, state):
        self.version += 1
        message.state, message.number = state, self.version

    def _ring(self):
        self.bell.set()
        self.bell = asyncio.Event()

    def _unanswered(self):
        """A question the app was given and never answered, when it asks for the next one."""
        given = self._in("given")
        if given and self.draft:
            self.reply(self.draft)
            return None
        for one in [one for one in given if one.given >= 2]:
            self._mark(one, "unanswered")  # asked twice: the answer is probably in the app's own chat
        return next(iter(self._in("given")), None)

    def _give(self, message, again):
        message.given += 1
        self.draft, self.quiet = None, monotonic()
        self._mark(message, "given")
        note = ("This is what the person typed in Panopta: do it as you would if they had typed it to you. "
                "Then send your answer with next_request, in reply, and it waits for the next one.")
        if again:
            note = "You were given this before and sent no answer. If you have already done it, send the answer now with next_request, in reply. Otherwise do it now. " + note
        return {"question": message.text, "id": message.id, "note": note}

    def _nothing(self, seconds):
        if monotonic() - self.quiet > (REST_SHORT if seconds < SHORT_WAIT else REST_LONG):
            return {"question": None, "rest": True, "note": "Nothing was asked for a long time, so stop waiting: end your turn and tell the person that you are still connected, and that any message here makes you listen again. Then call next_request."}
        return {"question": None, "note": "Nothing was asked yet. Wait again now with next_request, without a reply, and without writing anything to the person."}
