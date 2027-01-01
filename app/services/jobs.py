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
SEEN = {"find", "show", "compare", "relate", "explain"}  # what is drawn for these is asked for to be looked at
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
# What each agent reads in the scratchpad (the lead reads everything) and where it writes files of its own. The critic does not see the code: it judges
# what the person sees. A lead without sub-agents sends the role it takes at the moment.
READS = {"data": ("question.json", "plan.json", "queries/", "results/", "notes/"), "visuals": ("results/", "design/", "code/", "reviews/", "pictures/", "notes/"),
         "critic": ("question.json", "design/", "pictures/", "reviews/"), "controls": ("intent.json", "notes/")}
FOLDERS = {"lead": ("queries", "code", "notes"), "data": ("queries", "notes"), "visuals": ("code", "notes"), "controls": ("notes",)}
RUNS = {"queries": "run_query", "code": "run_code"}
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
    unchanged: bool = False  # a refinement whose change has not been made yet
    measured: dict = field(default_factory=dict)
    warned: set = field(default_factory=set)  # layers it was told of once
    refined: str | None = None
    rounds: int = 0
    switched: bool = False  # a layer, a switch or the camera was changed for it
    flown: bool = False  # the view went to its drawing, or the person wants it to stay: it moves once a job at most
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

    @property
    def bare(self):
        """Whether the plan is carried out and left nothing to draw: nothing was found, no source answered, or what was asked
        for is a layer or a switch of the map's own, which shows itself."""
        if self.step != "design" or "design" in self.records or any(profile.get("count") != 0 for profile in self.profiles.values()):
            return False
        return self.switched if not self.runs else not self.unsaved

    @property
    def placeless(self):
        """Whether what was looked up is about no spot on the Earth, such as how much CO2 is in the air: then words are the answer."""
        return self.lane == "short" and self.step == "design" and bool(self.profiles) and all(profile.get("shape") == "table" for profile in self.profiles.values())

    @property
    def unsaved(self):
        """Whether code of a query ran well and kept nothing that could be drawn."""
        return not self.profiles and any(run["tool"] == "run_query" and run["status"] == "ok" and not run["empty"] for run in self.runs)

    def next(self):
        if self.asking:
            return f"Ask the person: {self.asking} Then open_job again with their answer."
        if self.step == "done":
            return "Finished. A new request needs a new open_job; a change to this one is kind refine."
        if self.lane == "fast":
            return "Say you cannot, and name the closest thing Panopta has." if self.kinds == {"outside"} else "Do it now."
        if self.unchanged and self.step == "answer":
            return "Make the change first: run_code for its look, submit design for another form, a query for other data. If only words are asked for, submit the answer."
        if self.bare:
            return "There is nothing to draw. Submit the answer: say what is on the map now, or that nothing was found and what was looked at."
        if self.step == "design" and self.unsaved:
            return "Your query kept no result. Save what is to be drawn with q.save and run it again. When it found nothing, q.save of the empty list says so."
        if self.step == "design" and not self.profiles:
            return "Do the tasks of the plan, then submit the answer."
        return {"question": "submit the question.", "plan": "submit the plan.",
                "query": "Query for it, then submit the design and draw it." if self.lane == "short" else "Run the queries of the plan, those that need nothing first and at the same time.",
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

    def going_on(self):
        """The latest job, for an app that connects after another connection to this map ended."""
        job = self.job(needed=False)
        if not job:
            return None
        return {"job": job.id, "asked": job.intent.asked, "step": job.step, "files": list(job.files), "next": job.next(),
                "note": "This job was left by an earlier connection to the same map, and everything of it is still here: send its id as job and go on where it stands, unless the person now asks for something else. A finished one can be changed with a job of kind refine."}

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
        unclear, question = intents.doubts(intent, meanings.two_ways(intent.asked))
        if unclear:
            raise Refused("This can be read in two ways.", unclear, **({"ask_for_example": question} if question else {}))
        changes = all(part.kind == "refine" for part in intent.parts)
        earlier = self._earlier(intent) if any(part.kind == "refine" or "refers_to" in part.slots for part in intent.parts) else None
        lane = intents.lane(intent, earlier.lane if earlier and earlier.lane != "fast" else None)
        job = Job("job_" + "".join(choice("abcdefghijkmnpqrstuvwxyz23456789") for _ in range(4)), intent, lane, step="query" if lane == "short" else "question")
        if earlier:  # what it found stays at hand
            job.refined, job.files = earlier.id, OrderedDict((path, text) for path, text in earlier.files.items() if changes or "/" in path)
            job.runs, job.profiles = list(earlier.runs), dict(earlier.profiles)
        if earlier and changes:  # and only the step that changes is done again
            job.records, job.drawings, job.pictures, job.measured = dict(earlier.records), dict(earlier.drawings), dict(earlier.pictures), dict(earlier.measured)
            job.records.pop("answer", None)
            job.step = ("answer" if job.drawings else "query") if lane == "short" else "answer" if "review" in job.records else next((step for step in ("question", "plan", "design") if step not in job.records), "draw")
            job.unchanged = True
        job.asking = intent.ask
        job.keep("intent.json", {**intent.model_dump(mode="json", by_alias=True, exclude_none=True), "lane": lane})
        self.jobs[job.id] = job
        self.tidy()
        self.tell(f"Understood: {', '.join(dict.fromkeys(part.kind for part in intent.parts))}")
        subjects = " ".join(value for part in intent.parts if "subject" in part.slots for value in part.slots["subject"].values)
        # A change to an earlier job ("make it blue") is about that job's layers: its words would only match others by chance.
        # One that names a subject of its own ("add ships too") does bring new layers.
        found = [] if job.kinds <= {"control", "refine"} and not subjects.strip() else meanings.rank(f"{subjects} {intent.asked}", most=8)
        about = [one["layer"] for one in found[:2]]
        if "relate" in job.kinds:  # two things that belong together are two subjects, not two layers of the first
            named = [value for part in intent.parts if "subject" in part.slots for value in part.slots["subject"].values]
            best = [one["layer"] for value in named for one in meanings.rank(value, most=1)] if len(named) > 1 else [one["layer"] for one in found]
            first = {}
            for layer in best:
                first.setdefault(meanings.card(layer)["subject"], layer)
            about = list(first.values())[:2]
        if about and meanings.card(about[0])["subject"] == "flights" and any(len(part.slots["place"].values) > 1 for part in intent.parts if "place" in part.slots):
            about = ["flight_paths"]  # flights between two places are the ways to fly, not only the aircraft in the air
        whole = meanings.complete(about, next(iter(job.kinds))) if found and lane == "full" and not earlier else {}
        return {"job": job.id, "lane": lane, "means": "Only what changes is done again: the change, then the picture and the review if the drawing changed, then the answer." if job.unchanged else intents.LANES[lane], **({"refines": earlier.id, "kept": list(job.files)} if earlier else {}),
                "next": job.next(), **({"layers_that_fit": [{key: one[key] for key in ("layer", "name", "about")} for one in found]} if found else {}),
                **({"a_complete_answer": {"for_subject": about, **whole}} if whole else {})}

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
        job.unchanged = False
        done = await getattr(self, f"_{step}")(job, record, inner, real_place)
        job.records[step] = record
        return {"passed": True, **(done or {}), "step": job.step, "next": job.next()}

    @staticmethod
    def _in_turn(job, step):
        if job.lane == "fast":
            raise Refused("This request needs no records. Do it at once.")
        if job.lane == "short":
            if step not in ("design", "answer"):
                raise Refused(f"A question like this needs only the query, the design, the drawing and the answer. {job.next()}")
            if job.step == "query":
                raise Refused("Nothing was looked up yet. Query first.")
            if step == "answer" and job.step not in ("answer", "done") and not job.bare and not job.placeless:
                raise Refused(f"The person sees a map, so what was found is drawn before it is answered. {job.next()}")
            return
        needs = {"question": (), "plan": ("question",), "design": ("question", "plan"), "review": ("design",), "answer": ("question",)}[step]
        if lacking := [need for need in needs if need not in job.records]:
            raise Refused(f"First: {', '.join(lacking)}. {job.next()}")
        if step == "review" and not job.drawings:
            raise Refused("Nothing is drawn yet. Write it with run_code first.")
        if step == "answer" and job.step not in ("answer", "done") and not job.bare:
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
        if wrong := rules.design(record, job.profiles, job.kinds, partial(intents.quoted, asked=job.intent.asked), job.must_show):
            raise Refused("The design does not suit the data yet.", wrong)
        job.keep(f"design/{record.id}.json", record.model_dump(mode="json", exclude_none=True))
        self._from(job, "draw", "review")
        self.tell(f"Designed: {record.claim}")
        return {}

    async def _review(self, job, record, *_):
        current = job.version()
        if record.drawing == next((one["drawing"] for one in job.drawings.values() if one["version"] == current), None):
            record = record.model_copy(update={"drawing": current})  # the map's own id of the same drawing
        measured = [*rules.drawing(job.records["design"], job.measured, job.profiles), *rules.readable(job.measured, job.records["design"].ramp)]
        if wrong := rules.review(record, job.must_show, measured, current, job.pictures):
            raise Refused("The review does not hold.", wrong)
        job.keep(f"reviews/{current}.json", {**record.model_dump(mode="json"), "measured": job.measured})
        if record.verdict == "pass":
            job.step, job.open_problems = "answer", []
            self.tell("Checked: it is right")
            return {}
        return self._again(job, [one.model_dump() for one in record.problems])

    @staticmethod
    def _few_missing(job):
        """The handful of a large result that is not in the drawing (rules.drawing lets it pass), so that the count is honest."""
        if not job.drawings or "design" not in job.records or any(layer.most for layer in job.records["design"].layers):
            return []
        shown = [one for name, one in (job.measured.get("drawn") or {}).items() if (job.profiles.get(name) or {}).get("shape") != "grid"]
        return [f"{one['rows'] - one['drawn']:,} of {one['rows']:,} have no position or height to draw them at" for one in shown if 0 < one["rows"] - one["drawn"] <= one["rows"] // 100]

    @staticmethod
    def _away(job):
        """What to say when most of the drawing lies outside what the person sees, or nothing."""
        part = job.measured.get("in_view")
        if not job.drawings or part is None or part >= 0.5:
            return None
        return "Nothing of this drawing is in the person's view." if not part else f"Only {part:.0%} of the things in this drawing are in the person's view."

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
        also = {"assumed": list(dict.fromkeys([*(question.assumed if question else intents.told(job.intent)), *([f"read this way because: {job.intent.settled}"] if question and job.intent.settled else []), *record.assumed])),
                "limits": list(dict.fromkeys([*record.limits, *warnings[:6], *given_up, *self._few_missing(job)])), "not_right_yet": job.open_problems}
        if away := self._away(job):
            also["where_it_is"] = f"{away} Say where on the Earth it is, and that Fly there beside its name on the map takes them, or offer to go."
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
    def may_read(role, path):
        return role not in READS or any(path == one or (one.endswith("/") and path.startswith(one)) for one in READS[role])

    @staticmethod
    def to_run(job, given):
        """pad run and pad promote as the tool that carries them out. Promote takes a drawing back to one of its versions."""
        use = _shape(PadUse, given)
        path = use.path or _missing("path", use.action)
        if use.action == "promote" and path.removeprefix("code/") + ".js" in (name.removeprefix("code/") for name in job.files):
            path = f"code/{path.removeprefix('code/')}.js"  # named as the version, d1.v1
        folder = path.split("/", 1)[0]
        if path not in job.files or folder not in (("code",) if use.action == "promote" else RUNS) or not path.endswith(".js"):
            raise Refused(f"{use.action} takes a file of the scratchpad, such as {next((one for one in job.files if one.startswith('code/') and one.endswith('.js')), 'code/d1.v1.js')}{'' if use.action == 'promote' else ' or queries/q1.js'}. pad with action list names them.")
        design = path.removeprefix("code/").removesuffix(".js").rpartition(".v")[0] if folder == "code" else ""
        return RUNS[folder], {"file": path, **({"design": design} if design and design in job.drawings else {}), **({"edits": use.edits} if use.edits else {})}, use.task

    @classmethod
    def pad(cls, job, given, role="lead"):
        use = _shape(PadUse, given)
        for path in (use.path, use.to if use.action == "diff" else None):
            if path and use.action in ("read", "diff", "copy", "edit") and not cls.may_read(role, path):
                raise Refused(f"{role} does not read {path}. It reads: {', '.join(READS[role])}. Ask the lead for what you need from it.")
        need = lambda name: getattr(use, name) or _missing(name, use.action)  # noqa: E731 - read four times just below
        if use.action == "list":
            return {"files": {path: len(text) for path, text in job.files.items() if cls.may_read(role, path)}}
        if use.action == "read":
            text = job.text(need("path"))
            return {"path": use.path, "text": "\n".join(text.splitlines()[:use.lines]) if use.lines else text}
        if use.action == "diff":
            a, b = job.text(need("path")), job.text(need("to"))
            return {"changes": "\n".join(unified_diff(a.splitlines(), b.splitlines(), use.path, use.to, lineterm="", n=1))[:12_000] or "They are the same."}
        path = need("to") if use.action == "copy" else need("path")
        folder, name = path.split("/", 1) if "/" in path else ("", path)
        if folder not in ("queries", "code", "notes") or not name or "/" in name or ".." in name or not name.endswith((".js", ".md", ".txt", ".json")):
            raise Refused("Write into queries/, code/ or notes/, such as queries/q2.js. The records are written with submit.")
        if folder not in FOLDERS.get(role, ()):
            raise Refused(f"{role} does not write into {folder}/. {'It writes into: ' + ', '.join(one + '/' for one in FOLDERS[role]) + '.' if role in FOLDERS else 'It hands in its record with submit.'}")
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
            raise Refused(f"{role} may not use {tool}. That is for: {who}. Say who is asking with \"role\", beside \"calls\" in the request, such as \"role\": \"{who.split(', ')[0]}\".")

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
        if job.lane == "short" and tool in FINDING:
            return
        needs = "plan" if tool in FINDING else "design"
        if needs not in job.records and not (tool == "take_picture" and job.drawings):
            raise Refused(f"{tool} comes after the {needs}. {job.next()}")

    def prepare(self, job, call):
        """The call as the map gets it: code taken from the scratchpad, a new version in place of the old one."""
        tool, given = call["tool"], dict(call["arguments"])
        if tool not in ("run_code", "run_query") or not job:
            return given
        job.unchanged = False
        path, edits = given.pop("file", None), given.pop("edits", None)
        if path and not given.get("code"):
            given["code"] = job.edited(path, edits)
        if not isinstance(given.get("code"), str) or not given["code"].strip():
            raise Refused("Send code, or file with the path of code in the scratchpad.")
        if tool == "run_code":
            design = given.pop("design", None) or job.records["design"].id
            job.flown = bool(given.pop("keep_view", None)) or job.flown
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
        run = {"id": f"run_{len(job.runs) + 1:02}", "task": self._task(job, call, ok), "tool": call["tool"], "status": "ok" if ok else result.get("status", "failed"), "results": found, "error": error, "at": time(), "empty": "there was nothing to save" in json.dumps(result),
               "numbers": set(rules.numbers_in(json.dumps(result))), **({"code": call["path"], "code_hash": call["hash"], "answer": result} if "hash" in call else {})}
        job.runs.append(run)
        if "path" in call:
            job.keep(call["path"].removesuffix(".js") + ".run.json", {key: value for key, value in {**run, **{key: result.get(key) for key in ("took_ms", "read", "log")}}.items() if key not in ("answer", "numbers") and value is not None})
        for name in found:
            job.keep(f"results/{name}.profile.json", {"result": name, **job.profiles[name]})
        if job.lane != "fast" and job.step == "query" and not self._to_query(job, job.tasks):
            job.step = "design"
        elif job.refined and job.step == "answer" and found and job.kinds == {"refine"}:  # "only the big ones": the map has to show it too
            job.step = "design"
        return run["id"], {name: {**{key: value for key, value in job.profiles[name].items() if key in ("count", "shape", "extent", "above_ground", "moving", "timed", "warnings") and value not in (None, [], False)}, "fits": rules.fits(job.profiles[name])} for name in found} if job.lane != "fast" else {}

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
        there = [one["drawing"] for one in job.drawings.values()]

        async def measure():
            job.measured = {"drawing": call["version"], **await inner("measure", {"drawings": there, "results": design.shows})}
        await measure()
        # "Show me ..." is no answer when nothing of it can be seen, so the view goes there, and what is judged is what the
        # person then sees. Once a job: after that they may have looked elsewhere on purpose. A change (refine) never moves it.
        moved = {}
        if job.kinds & SEEN and not job.flown and job.measured.get("in_view") == 0 and not job.measured.get("error") and not rules.drawing(design, job.measured, job.profiles):
            went = await inner("go_to_drawing", {"drawings": there})
            if went.get("went"):
                job.flown = True
                moved = {"camera": "Nothing of it was in the person's view, so the map flew there. Say so in a word; remove \"last_change\" takes them back."}
                await measure()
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
        wrong = [*rules.drawing(design, job.measured, job.profiles), *rules.readable(job.measured, design.ramp)]
        shown = {key: job.measured[key] for key in ("drawn", "fps", "labels", "off_view", "in_view") if job.measured.get(key) not in (None, {})}
        if away := self._away(job):
            shown["not_in_view"] = away + (" A picture shows the part that is; judge the rest by what was measured." if job.measured["in_view"] else
                                           " A picture shows the map without it. Take one all the same, and pass or fix by what was measured. Do not say it was seen.")
        if not wrong:
            job.step = "answer" if job.lane == "short" else "review"
            return {"version": call["version"], **moved, "measured": shown, "next": job.next()}
        told = self._again(job, [dict(zip(("rule", "where", "change"), one)) for one in wrong])
        return {"version": call["version"], **moved, "measured": shown, **told, "next": job.next()}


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
            if tool == "pad" and call["arguments"].get("action") in ("run", "promote"):
                await flush()  # what it runs may have been written just before
                tool, arguments, task = desk.to_run(job, call["arguments"])
                call = {**call, "tool": tool, "arguments": arguments, **({"task": task} if task else {})}
                desk.allow(job, role, tool)
            if tool in ("submit", "pad"):
                await flush()
                done = desk.pad(job, call["arguments"], role) if tool == "pad" else await desk.submit(job, role, call["arguments"], inner, real_place)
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
    if job and any(one and one["ok"] and one["tool"] in MOVING for one in out):
        job.switched = True
    if job and job.lane == "fast" and job.step != "done" and job.kinds != {"outside"} and any(one and one["ok"] and one["tool"] in MOVING for one in out):
        job.step = "done"
    status = {"job": job.status()} if job else {}
    if report and not report.get("calls") and len(out) == len(calls) and not status:
        return report  # nothing here took part in it
    return {"ok": all(one["ok"] for one in out), "calls": out, **{key: value for key, value in report.items() if key not in ("ok", "calls")}, **status}
