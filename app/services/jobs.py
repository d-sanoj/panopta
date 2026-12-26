"""One request as a job: its scratchpad, the step it is at, and the gate between each step and the next.

A connected app sends calls. open_job, submit and pad are answered here; every other one belongs to the open map and is
passed on only when the job has come far enough for it and the agent that sends it may use it. What the map reports (rows
found, how many were drawn, how fast, whether a number is really there) is written down here by Panopta itself, so a gate
never rests on what the app says about its own work. Everything lives in memory and goes half an hour after its last use.
"""

from collections import OrderedDict
from dataclasses import dataclass, field
from difflib import get_close_matches, unified_diff
from functools import partial
from hashlib import sha256
import json
from secrets import choice
from time import monotonic, time

from pydantic import ValidationError

from app.models.jobs import RECORDS, Intent, PadUse, Submitted
from app.services import intents, meanings, rules, specialists

KEPT_SECONDS, MOST_JOBS, MOST_FILES, MOST_TEXT, ROUNDS, REUSED_SECONDS = 1800, 24, 120, 1_500_000, 3, 60
HERE = ("open_job", "submit", "pad")  # answered here; every other tool is the map's
LOOKING = {"look_at_map", "find_capability", "describe_layer", "read_rows"}  # part of understanding, so open at any time
FINDING = {"query_data", "run_query", "flight_paths", "earthquake", "disaster", "weather_field"}
MOVING = {"move_camera", "follow", "set_layer", "use_capability", "remove"}

# Which agent may use what. It keeps each to its own work; it is no protection, since the app says itself who is asking.
MAY = {
    "lead": {*LOOKING, *FINDING, *MOVING, *HERE, "run_code"},
    "data": {*LOOKING, *FINDING, "submit", "pad"},
    "visuals": {*LOOKING, "submit", "pad", "run_code", "take_picture", "remove"},
    "critic": {*LOOKING, "submit", "pad", "take_picture"},
    "controls": {*LOOKING, *MOVING, "pad"},
}
WRITES = {"question": ("lead",), "plan": ("lead",), "design": ("visuals", "lead"), "review": ("critic", "lead"), "answer": ("lead",)}
STEPS = ("question", "plan", "query", "design", "draw", "review", "answer", "done")
FILES = {"question": "question.json", "plan": "plan.json", "answer": "answer.json"}


class Refused(Exception):
    """A step that is not open yet, or a record that does not hold. `problems` say what to change."""

    def __init__(self, said, problems=(), **more):
        super().__init__(said)
        self.problems, self.more = [dict(zip(("rule", "where", "change"), one)) for one in problems], more


def readable(error):
    """What pydantic found wrong, a line each, with where, in words an app acts on without knowing Panopta's classes."""
    def said(one):
        if one["type"] == "too_short" and one.get("ctx", {}).get("min_length") == 1:
            return "Give at least one."
        if one["type"] in ("model_type", "dict_type"):
            return "Give an object with named fields here, such as {\"names\": [\"Japan\"]}." if one["loc"][-1:] == ("place",) else "Give an object with named fields here."
        return one["msg"].removeprefix("Value error, ")
    return [("shape", ".".join(str(part) for part in one["loc"]) or "record", said(one)) for one in error.errors()[:8]]


def _shape(model, given):
    try:
        return model.model_validate(given)
    except ValidationError as error:
        raise Refused("This does not have the right form.", readable(error)) from error


@dataclass
class Job:
    id: str
    intent: Intent
    lane: str
    used: float = field(default_factory=monotonic)
    started: float = field(default_factory=time)
    step: str = "question"
    files: OrderedDict = field(default_factory=OrderedDict)  # path -> text
    records: dict = field(default_factory=dict)  # step -> its checked record
    runs: list = field(default_factory=list)
    profiles: dict = field(default_factory=dict)  # result id -> profile, measured by the map
    drawings: dict = field(default_factory=dict)  # design id -> what is on the map for it
    pictures: dict = field(default_factory=dict)  # picture -> the version it shows
    measured: dict = field(default_factory=dict)
    warned: set = field(default_factory=set)  # layers it was told of once
    refined: str | None = None
    rounds: int = 0
    unmeasured: int = 0  # drawings in a row that the map could not measure
    open_problems: list = field(default_factory=list)
    asking: str | None = None

    @property
    def kinds(self):
        return {part.kind for part in self.intent.parts}

    @property
    def must_show(self):
        return self.records["question"].must_show if "question" in self.records else []

    @property
    def tasks(self):
        return self.records["plan"].tasks if "plan" in self.records else []

    def version(self):
        """The drawing as it is now, such as d1.v2, or None."""
        return next((one["version"] for one in reversed(self.drawings.values())), None)

    def status(self):
        return {"id": self.id, "lane": self.lane, "step": self.step, "next": self.next()}

    def next(self):
        if self.asking:
            return f"Ask the person: {self.asking} Then open_job again with their answer."
        if self.step == "done":
            return "Finished. A new request needs a new open_job; a change to this one is kind refine."
        if self.lane == "fast":
            return "Say you cannot, and name the closest thing Panopta has." if self.kinds == {"outside"} else "Do it now."
        if self.lane == "short":
            return "submit the answer, with where each number comes from." if self.profiles else "Query, then submit the answer."
        return {"question": "submit the question.", "plan": "submit the plan.", "query": "Run the queries of the plan, those that need nothing first and at the same time.",
                "design": "submit the design.", "draw": "Write the drawing with run_code.", "review": "take_picture, look at it as the critic, and submit the review.",
                "answer": "submit the answer, with where each number comes from."}[self.step]

    # --- The scratchpad ------------------------------------------------------------------------------------

    def write(self, path, text):
        if path not in self.files and len(self.files) >= MOST_FILES:
            raise Refused(f"The scratchpad holds {MOST_FILES} files at most. Write over one that is no longer needed (the same path replaces it), or start a new job with open_job.")
        if sum(map(len, self.files.values())) - len(self.files.get(path, "")) + len(text) > MOST_TEXT:
            raise Refused(f"The scratchpad is full: it holds {MOST_TEXT:,} characters in all. Write shorter files, or write over ones no longer needed (the same path replaces it); pad with action list shows their sizes.")
        self.files[path] = text

    def keep(self, path, record):
        self.write(path, json.dumps(record, ensure_ascii=False, indent=1, default=str))

    def text(self, path):
        if path not in self.files:
            close = get_close_matches(str(path), self.files, 3, 0.3)
            raise Refused(f"There is no file {path}.{' Close: ' + ', '.join(close) + '.' if close else ''} pad with action list names them all.")
        return self.files[path]

    def edited(self, path, edits):
        """The text of a file with some parts replaced, so a small change needs no whole new file."""
        text = self.text(path)
        for at, edit in enumerate(edits or (), 1):
            find, count = edit.get("find", ""), text.count(edit.get("find", "")) if edit.get("find") else 0
            if count != 1:
                raise Refused(f"Edit {at}: its find text is there {count} times in {path}, and it must be there exactly once.{'' if count else ' Read the file first.'}")
            text = text.replace(find, edit.get("replace", ""))
        return text

    def pack(self):
        """Everything of the job, for the person to save."""
        return {"job": self.id, "asked": self.intent.asked, "lane": self.lane, "step": self.step, "files": dict(self.files)}


@dataclass
class Desk:
    """The jobs of one shared map."""
    jobs: OrderedDict = field(default_factory=OrderedDict)
    news: list = field(default_factory=list)  # (number, step taken), for the person at the map

    def tell(self, said):
        self.news = [*self.news[-19:], (self.news[-1][0] + 1 if self.news else 1, said)]

    def tidy(self):
        now = monotonic()
        for name in [name for name, job in self.jobs.items() if now - job.used > KEPT_SECONDS]:
            del self.jobs[name]
        while len(self.jobs) > MOST_JOBS:
            self.jobs.popitem(last=False)

    def job(self, name=None, needed=True):
        self.tidy()
        found = self.jobs.get(name) if name else next(reversed(self.jobs.values()), None)
        if found:
            found.used = monotonic()
        elif name or needed:
            raise Refused(f"There is no job {name}. It may have ended: a map keeps its {MOST_JOBS} newest jobs, each for half an hour after its last use. "
                          "Start it again with open_job." if name else
                          "Start with open_job: say what kind of request this is, in the person's own words. Nothing else works before it.")
        return found

    # --- open_job: gate 0 ---------------------------------------------------------------------------------

    def open(self, given):
        intent = _shape(Intent, given)
        if wrong := intents.check(intent):
            raise Refused("Classify it again.", wrong, kinds={name: about[0] for name, about in intents.KINDS.items()})
        changes = all(part.kind == "refine" for part in intent.parts)
        earlier = self._earlier(intent) if any(part.kind == "refine" or "refers_to" in part.slots for part in intent.parts) else None
        lane = intents.lane(intent, earlier.lane if earlier and earlier.lane == "full" else None)
        job = Job("job_" + "".join(choice("abcdefghijkmnpqrstuvwxyz23456789") for _ in range(4)), intent, lane)
        if earlier:  # what it found stays at hand
            job.refined, job.files = earlier.id, OrderedDict((path, text) for path, text in earlier.files.items() if changes or "/" in path)
            job.runs, job.profiles = list(earlier.runs), dict(earlier.profiles)
        if earlier and changes:  # and only the step that changes is done again
            job.records, job.drawings, job.pictures, job.measured = dict(earlier.records), dict(earlier.drawings), dict(earlier.pictures), dict(earlier.measured)
            job.records.pop("answer", None)
            job.step = "answer" if "review" in job.records else next((step for step in ("question", "plan", "design") if step not in job.records), "draw")
        job.asking = intent.ask
        job.keep("intent.json", {**intent.model_dump(mode="json", by_alias=True, exclude_none=True), "lane": lane})
        self.jobs[job.id] = job
        self.tidy()
        self.tell(f"Understood: {', '.join(dict.fromkeys(part.kind for part in intent.parts))}")
        subjects = " ".join(value for part in intent.parts if "subject" in part.slots for value in part.slots["subject"].values)
        # A change to an earlier job ("make it blue") is about that job's layers: its words would only match others by chance.
        # One that names a subject of its own ("add ships too") does bring new layers.
        found = [] if job.kinds <= {"control", "refine"} and not subjects.strip() else meanings.rank(f"{subjects} {intent.asked}", most=8)
        whole = meanings.complete([one["layer"] for one in found[:2]], next(iter(job.kinds))) if found and lane == "full" and not earlier else {}
        return {"job": job.id, "lane": lane, "means": intents.LANES[lane], **({"refines": earlier.id, "kept": list(job.files)} if earlier else {}),
                "next": job.next(), **({"layers_that_fit": [{key: one[key] for key in ("layer", "name", "about")} for one in found]} if found else {}),
                **({"a_complete_answer": whole} if whole else {})}

    def _earlier(self, intent):
        named = next((value for part in intent.parts if "refers_to" in part.slots for value in part.slots["refers_to"].values if value in self.jobs), None)
        found = self.jobs.get(named) or next((job for job in reversed(self.jobs.values()) if job.lane != "fast" and (job.records or job.profiles)), None)
        if not found and all(part.kind == "refine" for part in intent.parts):
            raise Refused("There is no earlier job to refine. Choose the kind it would have as a new request.")
        return found

    # --- submit: gates 1 to 6 -----------------------------------------------------------------------------

    async def submit(self, job, role, given, inner, real_place):
        asked = _shape(Submitted, given)
        step = asked.step
        if job.asking:
            raise Refused(job.next())
        if role not in WRITES[step]:
            raise Refused(f"The {step} is written by: {', '.join(WRITES[step])}. You are {role}.")
        self._in_turn(job, step)
        record = _shape(RECORDS[step], asked.record)
        done = await getattr(self, f"_{step}")(job, record, inner, real_place)
        job.records[step] = record
        return {"passed": True, **(done or {}), "step": job.step, "next": job.next()}

    @staticmethod
    def _in_turn(job, step):
        if job.lane == "fast":
            raise Refused("This request needs no records. Do it at once.")
        if job.lane == "short":
            if step != "answer":
                raise Refused("A question that a sentence answers needs only query and answer. If the person wants to see it, open a job of kind show, or refine this one.")
            if not job.profiles and not job.runs:
                raise Refused("Nothing was looked up yet. Query first.")
            return
        needs = {"question": (), "plan": ("question",), "design": ("question", "plan"), "review": ("design",), "answer": ("question",)}[step]
        if lacking := [need for need in needs if need not in job.records]:
            raise Refused(f"First: {', '.join(lacking)}. {job.next()}")
        if step == "review" and not job.drawings:
            raise Refused("Nothing is drawn yet. Write it with run_code first.")
        if step == "answer" and job.step not in ("answer", "done"):
            raise Refused(f"The answer comes last. {job.next()}")

    def _from(self, job, step, *undone):
        """The job goes on from this step, and what came after it has to be done again."""
        job.step = step
        for name in undone:
            job.records.pop(name, None)

    async def _question(self, job, record, _, real_place):
        chosen = [specialists.lookup.WHOLE.get(name, name) for name in record.subject]
        known = specialists.lookup.every_layer()
        # A finding tool may stand for the subject, as flight_paths does for the ways between two places: its answer is known.
        layers = {name: None if name in meanings.TOOLS or name in specialists.lookup.DATASETS or name in known else [one["layer"] for one in meanings.rank(name.replace("-", " "), most=3)] for name in chosen}
        missed = [one for one in meanings.missed(job.intent.asked, chosen) if one["layer"] not in job.warned] if not job.refined else []
        job.warned |= {one["layer"] for one in missed}
        narrowed = any(part.slots.get("limit") and part.slots["limit"].source == "said" for part in job.intent.parts) or bool(job.refined)
        complete = meanings.complete(chosen, next(iter(job.kinds)))
        wrong = rules.question(record, layers, missed, complete, narrowed)
        for name in record.place.names or ():
            if not await real_place(name):
                wrong.append(("question.real", f"place {name}", "No place of that name was found. Write it as it is known, with its country, or give lat, lon and radius_km."))
        if wrong:
            raise Refused("The question does not hold yet.", wrong)
        job.keep(FILES["question"], {"job": job.id, "asked": job.intent.asked, **record.model_dump(mode="json", exclude_none=True)})
        self._from(job, "plan", "plan", "design", "review")
        self.tell("Question is clear")
        return {"complete_answer_adds": {key: complete[key] for key in ("also", "on_click", "say") if complete.get(key)}} if complete else {}

    async def _plan(self, job, record, *_):
        agents = {one["id"]: {"visuals": "visuals", "critic": "critic", "controls": "controls"}.get(one["id"], "data") for one in specialists.team()} | {"lead": "lead"}
        if wrong := rules.plan(record, job.must_show, MAY, agents):
            raise Refused("The plan does not hold yet.", wrong)
        job.keep(FILES["plan"], {"job": job.id, **record.model_dump(mode="json", exclude_none=True)})
        self._from(job, "query", "design", "review")
        if not self._to_query(job, record.tasks):
            job.step = "design"
        self.tell(f"Planned: {len(record.tasks)} task{'s' if len(record.tasks) != 1 else ''}")
        return {"start_now": [task.id for task in record.tasks if not task.needs and task.tool in FINDING]}

    @staticmethod
    def _to_query(job, tasks):
        return rules.data([task for task in tasks if task.tool in FINDING], job.runs)

    async def _design(self, job, record, *_):
        if left := self._to_query(job, job.tasks):
            raise Refused("The data is not complete yet.", left)
        if wrong := rules.design(record, job.profiles, job.kinds, partial(intents.quoted, asked=job.intent.asked)):
            raise Refused("The design does not suit the data yet.", wrong)
        job.keep(f"design/{record.id}.json", record.model_dump(mode="json", exclude_none=True))
        self._from(job, "draw", "review")
        self.tell(f"Designed: {record.claim}")
        return {}

    async def _review(self, job, record, *_):
        current = job.version()
        measured = [*rules.drawing(job.records["design"], job.measured, job.profiles), *rules.readable(job.measured)]
        if wrong := rules.review(record, job.must_show, measured, current, job.pictures):
            raise Refused("The review does not hold.", wrong)
        job.keep(f"reviews/{current}.json", {**record.model_dump(mode="json"), "measured": job.measured})
        if record.verdict == "pass":
            job.step, job.open_problems = "answer", []
            self.tell("Checked: it is right")
            return {}
        return self._again(job, [one.model_dump() for one in record.problems])

    def _again(self, job, problems):
        """A drawing that did not hold: back to the code, three times at most. Then the best one stays, and the answer names what is wrong with it."""
        job.rounds += 1
        if job.rounds >= ROUNDS:
            job.step, job.open_problems = "answer", [f"{one['where']}: {one['change']}" for one in problems]
            return {"kept": "Three rounds are over, so this drawing stays. Name what is not right in the answer.", "open_problems": job.open_problems}
        job.step = "draw"
        self.tell("Checked: it is being improved")
        return {"fix": problems, "round": f"{job.rounds} of {ROUNDS}"}

    async def _answer(self, job, record, inner, _):
        traced = [self._in_run(job, one) for one in record.numbers]
        if ask := [at for at, one in enumerate(record.numbers) if one.source not in {run["id"] for run in job.runs}]:
            found = (await inner("trace", {"numbers": [record.numbers[at].model_dump(by_alias=True, exclude_none=True) for at in ask]})).get("wrong", [])
            for at, wrong in zip(ask, found, strict=False):
                traced[at] = wrong
        question = job.records.get("question")
        known = " ".join([job.intent.asked, json.dumps([part.model_dump(mode="json", by_alias=True) for part in job.intent.parts]), json.dumps(question.model_dump(mode="json")) if question else "",
                          *record.limits, *(warning for profile in job.profiles.values() for warning in profile.get("warnings", ())), *(item.goal for item in job.tasks)])
        if wrong := rules.answer(record, known, traced):
            raise Refused("The answer is held back.", wrong)
        warnings = list(dict.fromkeys(warning for run in job.runs for name in run["results"] for warning in job.profiles.get(name, {}).get("warnings", ())))
        given_up = [f"{task.goal}: could not be found" for task in job.tasks if task.tool in FINDING and not any(run["task"] == task.id and run["status"] == "ok" for run in job.runs)]
        also = {"assumed": list(dict.fromkeys([*(question.assumed if question else intents.told(job.intent)), *record.assumed])),
                "limits": list(dict.fromkeys([*record.limits, *warnings[:6], *given_up])), "not_right_yet": job.open_problems}
        job.keep(FILES["answer"], {"job": job.id, **record.model_dump(mode="json", by_alias=True, exclude_none=True), **also, "drawing": job.version()})
        job.step = "done"
        self.tell("Answered")
        return {"tell_the_person": {"text": record.text, **{key: value for key, value in also.items() if value}}}

    @staticmethod
    def _in_run(job, one):
        """A number a tool said itself, such as a group's count: it must stand in the answer of that run."""
        run = next((run for run in job.runs if run["id"] == one.source), None)
        if not run or any(abs(abs(one.value) - number) <= max(0.0051, 0.01 * number) for number in run["numbers"]):
            return None
        return f"{one.source} never said {one.value:g}."

    # --- pad ------------------------------------------------------------------------------------------------

    @staticmethod
    def pad(job, given):
        use = _shape(PadUse, given)
        need = lambda name: getattr(use, name) or _missing(name, use.action)  # noqa: E731 - read four times just below
        if use.action == "list":
            return {"files": {path: len(text) for path, text in job.files.items()}}
        if use.action == "read":
            return {"path": use.path, "text": job.text(need("path"))}
        if use.action == "diff":
            a, b = job.text(need("path")), job.text(need("to"))
            return {"changes": "\n".join(unified_diff(a.splitlines(), b.splitlines(), use.path, use.to, lineterm="", n=1))[:12_000] or "They are the same."}
        path = need("to") if use.action == "copy" else need("path")
        if use.action == "promote":
            design, _, version = path.removeprefix("code/").removesuffix(".js").rpartition(".v")
            if not version.isdigit() or f"code/{design}.v{version}.js" not in job.files:
                raise Refused(f"promote takes the file of a drawing, such as {next((one for one in job.files if one.startswith('code/')), 'code/d1.v1.js')}.")
            return {"run": f"code/{design}.v{version}.js", "now": f'Run it again: run_code with file "code/{design}.v{version}.js". It takes the place of the one on the map.'}
        folder, name = path.split("/", 1) if "/" in path else ("", path)
        if folder not in ("queries", "code", "notes") or not name or "/" in name or ".." in name or not name.endswith((".js", ".md", ".txt", ".json")):
            raise Refused("Write into queries/, code/ or notes/, such as queries/q2.js. The records are written with submit.")
        if use.action == "copy":
            job.write(path, job.edited(need("path"), use.edits))
        elif use.action == "edit":
            job.write(path, job.edited(path, use.edits))
        else:
            if use.text is None:
                _missing("text", "write")
            job.write(path, use.text)
        return {"path": path, "characters": len(job.files[path])}

    # --- The map's tools ------------------------------------------------------------------------------------

    @staticmethod
    def own_work(role, tool):
        if tool not in MAY[role]:
            who = ", ".join(name for name, own in MAY.items() if tool in own)
            raise Refused(f"{role} may not use {tool}. That is for: {who}. Send role with the call to say who is asking.")

    def allow(self, job, role, tool):
        """Whether the job has come far enough for this tool and the agent may use it."""
        self.own_work(role, tool)
        if tool in LOOKING:
            return
        if not job:
            self.job()
        if tool in HERE:
            return
        if job.asking:
            raise Refused(job.next())
        if job.kinds == {"outside"}:
            raise Refused("You found that Panopta has nothing for this. Say so, and name the closest thing it has.")
        if tool in MOVING or job.lane == "fast":
            if tool == "run_code":
                raise Refused("Drawing belongs to a job of kind show, compare, relate or explain. Open one.")
            return
        if job.step == "done":
            raise Refused(f"{job.id} is finished. {job.next()}")
        if job.lane == "short":
            if tool == "run_code":
                raise Refused("The person asked a question, not for a picture. Answer it and offer to show it; when they say yes, open a job of kind refine or show.")
            return
        needs = "plan" if tool in FINDING else "design"
        if needs not in job.records and not (tool == "take_picture" and job.drawings):
            raise Refused(f"{tool} comes after the {needs}. {job.next()}")

    def prepare(self, job, call):
        """The call as the map gets it: code taken from the scratchpad, a new version in place of the old one."""
        tool, given = call["tool"], dict(call["arguments"])
        if tool not in ("run_code", "run_query") or not job:
            return given
        path, edits = given.pop("file", None), given.pop("edits", None)
        if path and not given.get("code"):
            given["code"] = job.edited(path, edits)
        if not isinstance(given.get("code"), str) or not given["code"].strip():
            raise Refused("Send code, or file with the path of code in the scratchpad.")
        if tool == "run_code":
            design = given.pop("design", None) or job.records["design"].id
            there = job.drawings.get(design)
            if there and not given.get("replace"):
                given["replace"] = there["drawing"]
            call["design"], call["version"] = design, f"{design}.v{1 + sum(name.startswith(f'code/{design}.v') for name in job.files)}"
            job.write(f"code/{call['version']}.js", given["code"])
        else:
            call["path"] = path if path and not edits else f"queries/q{1 + sum(name.startswith('queries/q') and name.endswith('.js') for name in job.files)}.js"
            job.write(call["path"], given["code"])
        return given

    @staticmethod
    def reused(job, call, code):
        """The same code run again within a minute gives the same answer, so it is not run twice."""
        stamp = sha256(code.encode()).hexdigest()
        call["hash"] = stamp
        found = next((run for run in reversed(job.runs) if run.get("code_hash") == stamp and run["status"] == "ok" and time() - run["at"] < REUSED_SECONDS), None)
        return {**found["answer"], "reused": "The same code ran less than a minute ago."} if found else None

    def heard(self, job, call, answer):
        """Write down what the map did with a call that finds things."""
        ok, result = answer["ok"], answer.get("result") or {}
        for name, profile in (answer.get("profiles") or {}).items():
            job.profiles[name] = profile
        if call["tool"] == "run_query":
            ok = ok and result.get("status", "ok") == "ok"
        found = list(answer.get("profiles") or {})
        error = answer.get("error") or (result.get("error") or {}).get("message")
        run = {"id": f"run_{len(job.runs) + 1:02}", "task": self._task(job, call, ok), "tool": call["tool"], "status": "ok" if ok else result.get("status", "failed"), "results": found, "error": error, "at": time(),
               "numbers": set(rules.numbers_in(json.dumps(result))), **({"code": call["path"], "code_hash": call["hash"], "answer": result} if "hash" in call else {})}
        job.runs.append(run)
        if "path" in call:
            job.keep(call["path"].removesuffix(".js") + ".run.json", {key: value for key, value in {**run, **{key: result.get(key) for key in ("took_ms", "read", "log")}}.items() if key not in ("answer", "numbers") and value is not None})
        for name in found:
            job.keep(f"results/{name}.profile.json", {"result": name, **job.profiles[name]})
        if job.lane == "full" and job.step == "query" and not self._to_query(job, job.tasks):
            job.step = "design"
        return run["id"], {name: {**{key: value for key, value in job.profiles[name].items() if key in ("count", "shape", "extent", "above_ground", "moving", "timed", "warnings") and value not in (None, [], False)}, "fits": rules.fits(job.profiles[name])} for name in found} if job.lane == "full" else {}

    @staticmethod
    def _task(job, call, ok):
        """The task of the plan a call belongs to: the one it names, or the first of its tool that is still open."""
        if named := next((task.id for task in job.tasks if task.id == call.get("task")), None):
            return named
        done = {run["task"] for run in job.runs if run["status"] == "ok"}
        mine = [task.id for task in job.tasks if task.tool == call["tool"] or {task.tool, call["tool"]} <= FINDING]
        exact = [task.id for task in job.tasks if task.tool == call["tool"]]
        return next((name for name in [*exact, *mine] if name not in done), None)

    async def drawn(self, job, call, answer, inner):
        """After a drawing: measure it on the map, and send it back to the code while it does not hold."""
        result = answer.get("result") or {}
        design = job.records["design"]
        job.drawings.pop(call["design"], None)
        job.drawings[call["design"]] = {"drawing": result["drawing"], "version": call["version"]}
        job.records.pop("review", None)
        job.measured = {"drawing": call["version"], **await inner("measure", {"drawings": [one["drawing"] for one in job.drawings.values()], "results": design.shows})}
        self.tell(f"Drawn: {call['version']}")
        if job.measured.get("removed"):
            job.step = "draw"
            return {"version": call["version"], "not_measured": "The person cleaned the map while this was drawn, so it is gone. This is not counted as a round. Ask them whether they still want it before you draw it again.", "next": job.next()}
        if job.measured.get("error") and not job.measured.get("drawn") and not job.measured.get("stopped"):
            # The map may only have been too busy, so the first time costs no round. A second time in a row is the drawing's
            # own doing (too slow, or its code fails when measured), and it counts like any other, or it could be sent forever.
            job.unmeasured += 1
            if job.unmeasured < 2:
                job.step = "draw"
                return {"version": call["version"], "not_measured": f"The map could not measure this drawing: {job.measured['error']} This is not counted as a round. Send the same run_code again; a second time in a row counts as one, so if the code does much in each frame, do less.", "next": job.next()}
            change = f"The map could not measure it twice in a row: {job.measured['error']} Do less in each frame, and check that the code runs without an error."
            told = self._again(job, [{"rule": "draw.unmeasured", "where": "the drawing", "change": change}])
            return {"version": call["version"], **told, "next": job.next()}
        job.unmeasured = 0
        wrong = [*rules.drawing(design, job.measured, job.profiles), *rules.readable(job.measured)]
        shown = {key: job.measured[key] for key in ("drawn", "fps", "labels", "off_view") if job.measured.get(key) not in (None, {})}
        if not wrong:
            job.step = "review"
            return {"version": call["version"], "measured": shown, "next": job.next()}
        told = self._again(job, [dict(zip(("rule", "where", "change"), one)) for one in wrong])
        return {"version": call["version"], "measured": shown, **told, "next": job.next()}


def _missing(name, action):
    raise Refused(f"{action} needs {name}.")


async def carry(desk, command, send, real_place):
    """
    Carry out the calls of one command in order. `send(calls)` passes some to the map and gives its report;
    `real_place(name)` says whether a place exists. Calls that only pass through are sent together.
    """
    calls, out, waiting, report = [dict(call) for call in command["calls"]], [], [], {}
    role, job, trouble = command.get("role") or "lead", None, None
    try:
        job = desk.job(command.get("job"), needed=False)
    except Refused as error:  # one that has ended: only looking and open_job still work
        trouble = error

    async def inner(tool, arguments):
        """Something only Panopta asks the map, never the app."""
        heard = await send([{"tool": tool, "arguments": arguments}])
        done = (heard.get("calls") or [{}])[0]
        if not done.get("ok"):
            raise Refused(f"The map could not check this: {done.get('error') or heard.get('note') or 'it did not answer'}.")
        return done.get("result") or {}

    async def flush():
        nonlocal report
        if not waiting:
            return
        sent, waiting[:] = list(waiting), []
        report = await send([{"tool": call["tool"], "arguments": call["sent"]} for call, _ in sent])
        done = report.get("calls") or [{"tool": call["tool"], "ok": report.get("ok", False), **({} if report.get("ok") else {"error": report.get("note", "The map did not say.")})} for call, _ in sent]
        for (call, at), answer in zip(sent, done, strict=False):
            told = {key: value for key, value in answer.items() if key != "profiles"}
            if job and call["tool"] in FINDING:
                told["run"], about = desk.heard(job, call, answer)
                if about:
                    told["results_suit"] = about
            elif job and call["tool"] == "run_code":
                if answer["ok"]:
                    try:
                        told["result"] = {**answer["result"], **await desk.drawn(job, call, answer, inner)}
                    except Refused as error:
                        told["result"] = {**answer["result"], "not_measured": str(error)}
                else:
                    job.write(f"code/{call['version']}.error.txt", str(answer.get("error")))
            elif job and call["tool"] == "take_picture" and answer["ok"] and job.version():
                job.pictures[answer["result"]["picture"]] = job.version()
                job.keep(f"pictures/{answer['result']['picture']}.json", {"shows": job.version()})
            out[at] = told

    for call in calls:
        tool, at = call["tool"], len(out)
        out.append(None)
        try:
            if tool == "open_job":
                desk.own_work(role, tool)
                await flush()
                made = desk.open(call["arguments"])
                job, trouble = desk.job(made["job"]), None
                out[at] = {"tool": tool, "ok": True, "result": made}
                continue
            if trouble and tool not in LOOKING:
                raise trouble
            desk.allow(job, role, tool)
            if tool in ("submit", "pad"):
                await flush()
                done = desk.pad(job, call["arguments"]) if tool == "pad" else await desk.submit(job, role, call["arguments"], inner, real_place)
                out[at] = {"tool": tool, "ok": True, "result": done}
                continue
            call["sent"] = desk.prepare(job, call)
            if tool == "run_query" and job:
                if again := desk.reused(job, call, call["sent"]["code"]):
                    out[at] = {"tool": tool, "ok": True, "result": again}
                    continue
            waiting.append((call, at))
            if tool in ("run_code", "take_picture"):  # what follows depends on how it went
                await flush()
        except Refused as error:
            out[at] = {"tool": tool, "ok": False, "error": str(error), **({"problems": error.problems} if error.problems else {}), **error.more}
    await flush()
    if not calls:
        report = await send([])
    if job and job.lane == "fast" and job.step != "done" and job.kinds != {"outside"} and any(one and one["ok"] and one["tool"] in MOVING for one in out):
        job.step = "done"
    status = {"job": job.status()} if job else {}
    if report and not report.get("calls") and len(out) == len(calls) and not status:
        return report  # nothing here took part in it
    return {"ok": all(one["ok"] for one in out), "calls": out, **{key: value for key, value in report.items() if key not in ("ok", "calls")}, **status}
