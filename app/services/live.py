"""Lets another app on this computer control one open map, after the person at that map has said so.

The person asks their map to share control and reads out a short code. Whoever has the code can exchange it, once and
within five minutes, for a handle that works for half an hour on that one map. Commands are calls of
the map's tools (map_tools.py), checked against their schemas. Several agents of one app may send them at the same time. Each carries a request ID, so a repeated command is answered from its first run. The map reports what it did,
and that report, not the sending, is the answer. Codes and handles travel in request bodies, so no log has them.
"""

import asyncio
from collections import OrderedDict
from dataclasses import dataclass, field
from secrets import choice, token_urlsafe
from time import monotonic

from app.services.capabilities import CapabilityError

LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"  # none that look alike
CODE_SECONDS, HANDLE_SECONDS = 300, 1800
WAIT_SECONDS = 25     # one long poll by the page
GONE_SECONDS = 40     # a page that has not asked for this long is closed or asleep
ANSWER_SECONDS = 45   # less than the minute many clients wait, so they hear that it needs longer and not nothing
MOST_SESSIONS, MOST_WAITING, MOST_KEPT, MOST_GUESSES, MOST_PICTURES = 8, 24, 80, 10, 6


@dataclass
class Session:
    key: str
    opened: float
    seen: float
    queue: asyncio.Queue = field(default_factory=lambda: asyncio.Queue(MOST_WAITING))
    answers: OrderedDict = field(default_factory=OrderedDict)  # request ID -> (what was asked, its future)
    pictures: OrderedDict = field(default_factory=OrderedDict)  # id -> JPEG, the last few
    handle: str | None = None
    until: float = 0
    waiting: bool = False  # the page is asking for its next command now


class Live:
    def __init__(self):
        self.sessions, self.codes, self.guesses = {}, {}, []

    def open(self):
        """A map starts sharing. Returns its own key and the code to read out."""
        now = monotonic()
        for session in [one for one in self.sessions.values() if now - one.seen > GONE_SECONDS]:
            self.close(session.key)
        if len(self.sessions) >= MOST_SESSIONS:
            raise CapabilityError("busy", "Too many maps are being shared. Stop sharing one first.")
        session = Session(token_urlsafe(24), now, now)
        self.sessions[session.key] = session
        code = "".join(choice(LETTERS) for _ in range(8))
        self.codes[code] = (now + CODE_SECONDS, session.key)
        return {"session": session.key, "code": f"{code[:4]}-{code[4:]}", "code_seconds": CODE_SECONDS}

    def close(self, key):
        session = self.sessions.pop(key, None)
        self.codes = {code: entry for code, entry in self.codes.items() if entry[1] != key}
        for _, answer in (session.answers.values() if session else ()):
            if not answer.done():
                answer.set_result({"ok": False, "code": "unavailable", "note": "The map stopped sharing before it answered."})
        return bool(session)

    def claim(self, code):
        """Exchange a code for a handle. Each code works once, and guessing is stopped."""
        now = monotonic()
        self.guesses = [at for at in self.guesses if now - at < 60]
        if len(self.guesses) >= MOST_GUESSES:
            raise CapabilityError("busy", "Too many wrong codes. Wait a minute.")
        until, key = self.codes.pop("".join(char for char in code.upper() if char.isalnum()), (0, None))
        session = self.sessions.get(key)
        if until <= now or not session:
            self.guesses.append(now)
            raise CapabilityError("expired", "That code is not valid. Ask the person at the map to share it again for a new one.")
        session.handle, session.until = token_urlsafe(24), now + HANDLE_SECONDS
        self._wake(session)
        return {"connection": session.handle, "seconds": HANDLE_SECONDS}

    def _held(self, handle):
        session = next((one for one in self.sessions.values() if handle and one.handle == handle), None)
        if not session or session.until <= monotonic():
            raise CapabilityError("expired", "This connection has ended. Ask the person at the map for a new code.")
        return session

    def release(self, handle):
        session = self._held(handle)
        session.handle = None
        self._wake(session)
        return {"disconnected": True}

    @staticmethod
    def _wake(session):
        """End the page's wait, so it hears at once that an app came or went."""
        if session.waiting and session.queue.empty():
            session.queue.put_nowait(None)

    async def run(self, handle, request_id, command):
        """Send one command and wait for what the map says it did."""
        session = self._held(handle)
        if request_id in session.answers:
            asked, answer = session.answers[request_id]
            if asked != command:
                raise CapabilityError("invalid_arguments", "That request_id was already used for something else.")
        else:
            if monotonic() - session.seen > GONE_SECONDS:
                raise CapabilityError("unavailable", "The map is not answering. Its tab may be closed.")
            if sum(not one.done() for _, one in session.answers.values()) >= MOST_WAITING:
                raise CapabilityError("busy", "The map is still working on earlier commands. Wait for some of them.")
            answer = asyncio.get_running_loop().create_future()
            try:
                session.queue.put_nowait({"request_id": request_id, **command})
            except asyncio.QueueFull as error:
                raise CapabilityError("busy", "The map is still working on earlier commands. Wait for some of them.") from error
            session.answers[request_id] = (command, answer)
            for key in [key for key, (_, one) in session.answers.items() if one.done()][:max(0, len(session.answers) - MOST_KEPT)]:
                del session.answers[key]
        done, _ = await asyncio.wait({answer}, timeout=ANSWER_SECONDS)
        if not done:
            return {"ok": False, "code": "still_working", "request_id": request_id,
                    "note": f'This needs longer. Nothing failed: send the same calls with request_id "{request_id}" again to hear the result. It will not run twice.'}
        return answer.result()

    async def next(self, key):
        """The page's next command, or nothing after a while."""
        session = self._session(key)
        session.waiting = True
        try:
            return await asyncio.wait_for(session.queue.get(), WAIT_SECONDS)
        except TimeoutError:
            return None
        finally:
            session.waiting, session.seen = False, monotonic()

    def report(self, key, request_id, result):
        session = self._session(key)
        _, answer = session.answers.get(request_id, (None, None))
        if not answer:
            raise CapabilityError("unknown", "No command has that request_id.")
        if not answer.done():
            answer.set_result(result)

    def keep_picture(self, key, data):
        """A picture of the map its connected app asked for. Only the last few are kept, in memory, until the sharing ends."""
        session = self._session(key)
        picture = token_urlsafe(9)
        session.pictures[picture] = data
        while len(session.pictures) > MOST_PICTURES:
            session.pictures.popitem(last=False)
        return {"picture": picture}

    def picture(self, handle, picture):
        """One of those pictures, for the app that holds this map's connection and no other."""
        data = self._held(handle).pictures.get(picture)
        if not data:
            raise CapabilityError("expired", "That picture is gone. Use take_picture again.")
        return data

    def connected(self, key):
        """Whether an app holds a handle for this map now, so the page can say so."""
        session = self.sessions.get(key)
        return bool(session and session.handle and session.until > monotonic())

    def _session(self, key):
        session = self.sessions.get(key)
        if not session:
            raise CapabilityError("expired", "Sharing has ended.")
        session.seen = monotonic()
        return session


LIVE = Live()
