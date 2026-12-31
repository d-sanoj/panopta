"""Lets another app on this computer control one open map, after the person at that map has said so.

The person asks their map to share control and reads out a short code. Whoever has the code can exchange it, once and
within five minutes, for a handle that works on that one map until half an hour after its last use. Commands are calls of
the map's tools (map_tools.py), checked against their schemas. Several agents of one app may send them at the same time. Each carries a request ID, so a repeated command is answered from its first run. The map reports what it did,
and that report, not the sending, is the answer. A command may take several trips to the map: jobs.py decides what is sent when. What the person types in Panopta's own chat goes the other way: the app waits for it (talk.py). Codes and handles travel in request bodies, so no log has them.
"""

import asyncio
from collections import OrderedDict
from dataclasses import dataclass, field
from secrets import choice, token_urlsafe
from time import monotonic

from app.services.capabilities import CapabilityError
from app.services.jobs import Desk
from app.services.talk import HALTED, Talk, TalkError

LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"  # none that look alike
CODE_SECONDS, HANDLE_SECONDS = 300, 1800
WAIT_SECONDS = 15     # one long poll by the page; with LOST_SECONDS, a tab that crashed is noticed within one answer time
GONE_SECONDS = 40     # a page that has not asked for this long is closed or asleep
LOST_SECONDS = 20     # a page asks again at once after each answer, so this long without asking in the middle of a command means it is gone
ANSWER_SECONDS = 45   # less than the minute many clients wait, so they hear that it needs longer and not nothing
STOPPED = {"ok": False, "code": "unavailable", "note": "The map stopped sharing before it answered: the person closed or reloaded it, or pressed Stop. Ask them to share it again."}
LOST = {"ok": False, "code": "unavailable", "note": ("The map stopped answering in the middle of this: its tab was closed, reloaded or put to sleep, "
                                                      "or the page ran out of memory, which code that keeps adding to a list without end can do. "
                                                      "Ask the person to open the map and share it again before trying anything else.")}
BACK_SECONDS = 40     # a page that reloads has this long to come back; less than ANSWER_SECONDS, so a command can wait for it
UNSEEN_SECONDS = 120  # an app that waits for a question hears that the map is gone when its page has not asked for this long
RELOADED = "The person reloaded the map since your last call. Your connection and jobs are still here, but earlier results (r1, r2, ...) and drawings are gone from it: find and draw again what you still need."
MOST_SESSIONS, MOST_WAITING, MOST_KEPT, MOST_GUESSES, MOST_PICTURES = 8, 24, 80, 10, 6
LEFT_SECONDS = 1800  # how long the jobs of a map wait for its next prompt, as long as a job lives


@dataclass
class Session:
    key: str
    opened: float
    seen: float
    queue: asyncio.Queue = field(default_factory=lambda: asyncio.Queue(MOST_WAITING))
    answers: OrderedDict = field(default_factory=OrderedDict)  # request ID -> (what was asked, the task that answers it)
    awaited: dict = field(default_factory=dict)  # what the page was sent -> the future its report settles
    desk: Desk = field(default_factory=Desk)  # the jobs of this map
    shown: dict | None = None  # the job as the page was last told of it
    pictures: OrderedDict = field(default_factory=OrderedDict)  # id -> JPEG, the last few
    handle: str | None = None
    until: float = 0
    waiting: int = 0  # how many of the page's asks for its next command are open now
    talk: Talk = field(default_factory=Talk)  # what the person asks in Panopta itself, and the app's answers
    left: float | None = None  # when the page went away, perhaps only to reload
    reloaded: bool = False  # the app has not heard yet that it did


class Live:
    def __init__(self):
        self.sessions, self.codes, self.guesses = {}, {}, []
        self.left = OrderedDict()  # key of a sharing that ended -> (when, its jobs, its pictures, its conversation)

    def open(self, before=None):
        """A map starts sharing. Returns its own key and the code to read out. `before` is the key of the page's last
        sharing: only that page knows it, and with it the jobs of the lost connection go on under the new code."""
        now = monotonic()
        if before in self.sessions:
            self.close(before)  # its own message that it closed may still be on the way
        for session in [one for one in self.sessions.values() if now - one.seen > GONE_SECONDS or self._gone(one)]:
            self.close(session.key)
        if len(self.sessions) >= MOST_SESSIONS:
            raise CapabilityError("busy", "Too many maps are being shared. Stop sharing one first.")
        session = Session(token_urlsafe(24), now, now)
        self._tidy_left(now)
        if held := self.left.pop(before, None):
            _, session.desk, session.pictures, session.talk = held
        self.sessions[session.key] = session
        code = "".join(choice(LETTERS) for _ in range(8))
        self.codes[code] = (now + CODE_SECONDS, session.key)
        return {"session": session.key, "code": f"{code[:4]}-{code[4:]}", "code_seconds": CODE_SECONDS}

    def close(self, key):
        session = self.sessions.pop(key, None)
        self.codes = {code: entry for code, entry in self.codes.items() if entry[1] != key}
        if session and (session.desk.jobs or session.talk.messages):
            self.left[key] = (monotonic(), session.desk, session.pictures, session.talk)
            self._tidy_left(monotonic())
        for answer in (session.awaited.values() if session else ()):
            if not answer.done():
                answer.set_result(dict(STOPPED))
        return bool(session)

    def leave(self, key):
        """The page goes away, perhaps only to reload: its connection is kept for a moment. Nobody else can have it,
        since only that page knows its key."""
        session = self.sessions.get(key)
        if not session or not self.connected(key):
            return self.close(key)
        session.left = monotonic()
        self._drop(session, {"ok": False, "code": "unavailable", "note": "The map was closed or reloaded before it answered. Send this again with a new request_id: it waits for the map to come back."})
        return True

    def back(self, key):
        """The page has reloaded and goes on where it was."""
        session = self.sessions.get(key)
        if not session or not session.left or self._gone(session) or not self.connected(key):
            self.close(key)
            raise CapabilityError("expired", "Sharing has ended.")
        session.left, session.reloaded, session.seen, session.shown = None, True, monotonic(), None
        return {"session": key}

    @staticmethod
    def _gone(session):
        return session.left is not None and monotonic() - session.left > BACK_SECONDS

    def _tidy_left(self, now):
        while self.left and (len(self.left) > MOST_SESSIONS or now - next(iter(self.left.values()))[0] > LEFT_SECONDS):
            self.left.popitem(last=False)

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
        session.talk.arrived()
        self._wake(session)
        going_on = session.desk.going_on()
        return {"connection": session.handle, "seconds": HANDLE_SECONDS, **({"going_on": going_on} if going_on else {})}

    def _held(self, handle):
        session = next((one for one in self.sessions.values() if handle and one.handle == handle), None)
        if session and self._gone(session):
            self.close(session.key)
            session = None
        if not session or session.until <= monotonic():
            raise CapabilityError("expired", "This connection has ended. Ask the person at the map for a new code.")
        session.until = monotonic() + HANDLE_SECONDS  # it lasts as long as it is used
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

    async def run(self, handle, request_id, command, carry=None):
        """Carry out one command and wait for its answer. `carry(session, send)` may answer some of its calls itself and
        send the others to the map in several trips; without it the whole command goes there as it is."""
        session = await self._there(handle)
        session.talk.sign()
        if any(call["tool"] == "open_job" for call in command["calls"]):
            session.talk.halted = False  # a new request, which the person may have typed in the app itself
        elif session.talk.halted and command["calls"]:
            return dict(HALTED)
        if request_id in session.answers:
            asked, answer = session.answers[request_id]
            if asked != command:
                raise CapabilityError("invalid_arguments", "That request_id was already used for something else.")
        else:
            if self.lost(session):
                raise CapabilityError("unavailable", "The map is not answering. Its tab may be closed, reloaded or asleep: ask the person to open it and share it again.")
            if sum(not one.done() for _, one in session.answers.values()) >= MOST_WAITING:
                raise CapabilityError("busy", "The map is still working on earlier commands. Wait for some of them.")
            trips, halts = 0, session.talk.halts

            async def send(calls):
                nonlocal trips
                if session.talk.halts != halts:
                    return dict(HALTED)
                trips += 1
                return await self._trip(session, request_id if trips == 1 else token_urlsafe(12), {**command, "calls": calls})

            answer = asyncio.ensure_future(carry(session, send) if carry else send(command["calls"]))
            session.answers[request_id] = (command, answer)
            for key in [key for key, (_, one) in session.answers.items() if one.done()][:max(0, len(session.answers) - MOST_KEPT)]:
                del session.answers[key]
        until = monotonic() + ANSWER_SECONDS
        while True:
            done, _ = await asyncio.wait({answer}, timeout=max(0, min(1, until - monotonic())))
            if done or monotonic() >= until:
                break
            if self.lost(session) or self._gone(session):
                # What it waits for will not come. The sharing ends too, so a page that was only frozen cannot run these
                # commands later, after the app heard that they failed: "it will not run twice" holds.
                self._settle(session, LOST)
                self.close(session.key)
        if not done:
            return {"ok": False, "code": "still_working", "request_id": request_id,
                    "note": f'This needs longer. Nothing failed: send the same calls with request_id "{request_id}" again to hear the result. It will not run twice.'}
        if self._job(session) != session.shown:
            self._wake(session)  # the person sees at once how far the job is
        session.talk.sign()
        return {**answer.result(), **self._news(session)}

    async def _there(self, handle):
        """The connection's map. One that is just reloading is waited for."""
        session = self._held(handle)
        while session.left is not None:
            await asyncio.sleep(0.2)
            session = self._held(handle)
        return session

    @staticmethod
    def _news(session):
        """What the app has to know about the map beside its answer, said once."""
        if not session.reloaded:
            return {}
        session.reloaded = False
        return {"map_was_reloaded": RELOADED}

    # --- The conversation (talk.py) ---------------------------------------------------------------------------

    def ask(self, key, text):
        """The person typed something in Panopta's own chat."""
        session = self._session(key)
        if not self.connected(key):
            raise CapabilityError("expired", "No MCP client is connected. Copy the prompt into yours first.")
        try:
            message = session.talk.ask(text)
        except TalkError as error:
            raise CapabilityError("invalid_arguments", str(error)) from error
        self._wake(session)
        return {"id": message.id}

    def halt(self, key):
        """The person pressed Stop."""
        session = self._session(key)
        stopped = session.talk.stop(self._busy(session))
        if session.talk.halted:
            self._drop(session, HALTED)
        if stopped:
            self._wake(session)
        return {"stopped": stopped}

    async def listen(self, handle, reply, seconds, answers=None):
        """The app sends its answer to the last question, if it has one, and waits for the next."""
        session = await self._there(handle)
        if reply:
            session.talk.reply(reply, answers)

        def alive():
            if self.sessions.get(session.key) is not session or session.handle != handle:
                return False
            if self._gone(session) or (session.left is None and not session.waiting and monotonic() - session.seen > UNSEEN_SECONDS):
                self.close(session.key)
                return False
            session.until = monotonic() + HANDLE_SECONDS
            return True

        waits = asyncio.ensure_future(session.talk.listen(seconds, alive))
        await asyncio.sleep(0)  # it has begun: the page can say that the app listens
        self._wake(session)
        try:
            found = await waits
        finally:
            waits.cancel()
            self._wake(session)
        return {**found, **self._news(session)}

    def talk(self, key, heard):
        """The conversation since the page last looked, and whether the app is listening."""
        session = self.sessions.get(key)
        if not session:
            return None
        told = session.talk.since(heard, self._busy(session))
        return told if self.connected(key) else {**told, "state": "off"}  # the last connection's conversation, under a new prompt

    @staticmethod
    def _busy(session):
        return any(not answer.done() for _, answer in session.answers.values())

    async def _trip(self, session, trip, command):
        """Hand the page something to do and wait for its report."""
        if session.key not in self.sessions:
            return dict(STOPPED)
        answer = session.awaited[trip] = asyncio.get_running_loop().create_future()
        try:
            session.queue.put_nowait({"request_id": trip, "calls": command["calls"]})
            return await answer
        except asyncio.QueueFull as error:
            raise CapabilityError("busy", "The map is still working on earlier commands. Wait for some of them.") from error
        finally:
            session.awaited.pop(trip, None)

    @staticmethod
    def lost(session):
        """Whether the page has stopped asking for commands: it asks again as soon as one answer comes, unless it is gone."""
        return session.left is None and not session.waiting and monotonic() - session.seen > LOST_SECONDS

    @staticmethod
    def _settle(session, result):
        for answer in session.awaited.values():
            if not answer.done():
                answer.set_result(dict(result))

    def _drop(self, session, result):
        """What the page was sent and what still waits for it gets this answer instead of the page's."""
        self._settle(session, result)
        while not session.queue.empty():
            session.queue.get_nowait()

    @staticmethod
    def _job(session):
        job = session.desk.job(needed=False) if session.desk.jobs else None
        return {**job.status(), "news": session.desk.news[-6:]} if job else None

    def job(self, key):
        """How far the latest job is, for the person at the map."""
        session = self.sessions.get(key)
        if not session:
            return None
        session.shown = self._job(session)
        return session.shown

    def saved(self, key, name=None):
        """Everything of a job as one file. Only the page can ask, and only when the person presses Save."""
        job = self._session(key).desk.job(name)
        return job.pack()

    async def next(self, key, heard=None):
        """The page's next command, or nothing after a while or when the conversation is further than the page has `heard`.
        A wait the page gave up (its tab went away) is cancelled, and then nothing was taken from the queue."""
        session = self._session(key)
        if heard is not None and session.talk.version != heard and session.queue.empty():
            return None
        session.waiting += 1
        try:
            return await asyncio.wait_for(session.queue.get(), WAIT_SECONDS)
        except TimeoutError:
            return None
        finally:
            session.waiting, session.seen = session.waiting - 1, monotonic()

    def report(self, key, request_id, result):
        session = self._session(key)
        answer = session.awaited.get(request_id)
        if not answer:
            if request_id in session.answers:
                return  # reported twice, because the first answer to the page was lost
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
        return bool(session and session.handle and session.until > monotonic() and not self._gone(session))

    def _session(self, key):
        session = self.sessions.get(key)
        if not session or session.left is not None:
            raise CapabilityError("expired", "Sharing has ended.")
        session.seen = monotonic()
        return session


LIVE = Live()
