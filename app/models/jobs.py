"""The records of one job, from what the person said to the answer they got. A connected app writes them and Panopta
checks each against these shapes before it lets the job go on (services/rules.py). Nothing here is ever run."""

from typing import Annotated, Any, Literal

from pydantic import AwareDatetime, Field, model_validator

from app.models.workspace import ClosedModel, Latitude, Longitude

Kind = Literal["control", "follow", "find", "show", "compare", "relate", "explain", "refine", "outside"]
SlotName = Literal["subject", "place", "time", "limit", "refers_to"]
Role = Literal["lead", "data", "visuals", "critic", "controls"]

Words = Annotated[str, Field(min_length=1, max_length=300)]
Long = Annotated[str, Field(min_length=1, max_length=2000)]
Id = Annotated[str, Field(min_length=1, max_length=40, pattern=r"^[A-Za-z0-9_.-]+$")]


class Slot(ClosedModel):
    value: Words | Annotated[list[Words], Field(min_length=1, max_length=12)]
    source: Literal["said", "seen", "inferred", "assumed"] = Field(alias="from")
    because: Words | None = None

    @property
    def values(self):
        return self.value if isinstance(self.value, list) else [self.value]


class Part(ClosedModel):
    kind: Kind
    because: Words  # the words of the request this reading rests on
    slots: dict[SlotName, Slot] = Field(default_factory=dict)


class Intent(ClosedModel):
    asked: Annotated[str, Field(min_length=1, max_length=4000)]  # the person's own words
    parts: Annotated[list[Part], Field(min_length=1, max_length=4)]
    second_choice: Kind | None = None
    ask: Words | None = None  # one question, only when two readings would give different answers
    settled: Words | None = None  # what decides between two readings: the person's words, or what is on their map


class Place(ClosedModel):
    """Where: names (borders where they have one), a circle, a box, what is in view, or the world."""
    world: Literal[True] | None = None
    names: Annotated[list[Words], Field(min_length=1, max_length=12)] | None = None
    lat: Latitude | None = None
    lon: Longitude | None = None
    radius_km: Annotated[float, Field(gt=0, le=20020)] | None = None
    bbox: tuple[Longitude, Latitude, Longitude, Latitude] | None = None
    view: Literal[True] | None = None
    result: Id | None = None

    @model_validator(mode="before")
    @classmethod
    def plainly(cls, given):
        """"world", "view", a name or a list of names, as people write them, mean what they say: no round for the form."""
        if isinstance(given, list) and len(given) == 1 and isinstance(given[0], str):
            given = given[0]
        if isinstance(given, str):
            said = " ".join(given.split())
            plain = said.lower().removeprefix("the ").removeprefix("my ").removeprefix("current ").removeprefix("this ")
            return {"world": True} if plain in ("world", "whole world", "globe") else {"view": True} if plain in ("view", "map view", "current view") else {"names": [said]}
        if isinstance(given, list) and given and all(isinstance(one, str) for one in given):
            return {"names": [" ".join(one.split()) for one in given]}
        return given

    @model_validator(mode="after")
    def one_way(self):
        spot = self.lat is not None or self.lon is not None
        if sum((bool(self.world), bool(self.names), spot, bool(self.bbox), bool(self.view), bool(self.result))) != 1:
            raise ValueError("Say one of: world, names, lat with lon and radius_km, bbox, view, result.")
        if spot and (self.lat is None or self.lon is None or not self.radius_km):
            raise ValueError("A circle needs lat, lon and radius_km.")
        return self


class Time(ClosedModel):
    last_hours: Annotated[float, Field(gt=0, le=1_000_000)] | None = None
    since: AwareDatetime | None = None
    until: AwareDatetime | None = None

    @model_validator(mode="after")
    def a_window(self):
        if (self.last_hours is None) == (self.since is None and self.until is None):
            raise ValueError("Give last_hours, or since and until.")
        if self.since and self.until and self.since > self.until:
            raise ValueError("The time window is reversed.")
        return self


class LeftOut(ClosedModel):
    item: Words
    because: Words


class Question(ClosedModel):
    subject: Annotated[list[Id], Field(min_length=1, max_length=8)]  # layer ids
    place: Place
    time: Time | Literal["now", "any"]
    must_show: Annotated[list[Words], Field(min_length=1, max_length=12)]
    left_out: Annotated[list[LeftOut], Field(max_length=8)] = Field(default_factory=list)
    assumed: Annotated[list[Words], Field(max_length=12)] = Field(default_factory=list)
    unclear: Annotated[list[Words], Field(max_length=4)] = Field(default_factory=list)


class Task(ClosedModel):
    id: Id
    agent: Id  # a specialist
    tool: Id
    goal: Words
    covers: Annotated[list[Words], Field(max_length=12)] = Field(default_factory=list)  # items of must_show
    needs: Annotated[list[Id], Field(max_length=11)] = Field(default_factory=list)
    done_when: Words


class Plan(ClosedModel):
    tasks: Annotated[list[Task], Field(min_length=1, max_length=12)]


class DrawnLayer(ClosedModel):
    role: Literal["field", "area", "path", "flow", "things", "words"]
    block: Id  # one of the building blocks, or "own"
    what: Words
    result: Id | None = None
    value: Annotated[str, Field(max_length=80)] | None = None
    most: Annotated[int, Field(ge=1, le=25_000)] | None = None
    counts_by_area: bool | None = None  # it shows how many are over each area, not the things themselves


class Motion(ClosedModel):
    means: Words


class Design(ClosedModel):
    id: Id
    claim: Annotated[str, Field(min_length=8, max_length=300)]  # what is clear in two seconds
    form: Id  # the block that carries the picture, or "own"
    shows: Annotated[list[Id], Field(min_length=1, max_length=12)]
    layers: Annotated[list[DrawnLayer], Field(min_length=1, max_length=8)]
    ramp: Literal["heat", "cool", "split", "kinds"]
    motion: Motion | Literal["none"] = "none"
    camera: Literal["stay", "offer", "go"] = "stay"
    camera_because: Words | None = None  # the person's words that ask to be taken there
    same_scale: bool | None = None  # for a comparison


class Problem(ClosedModel):
    rule: Words
    where: Words
    change: Words


class Review(ClosedModel):
    drawing: Id
    picture: Annotated[str, Field(min_length=1, max_length=40)]
    must_show: dict[Words, bool]
    verdict: Literal["pass", "fix"]
    problems: Annotated[list[Problem], Field(max_length=12)] = Field(default_factory=list)


class Traced(ClosedModel):
    """One number of the answer and where it comes from: a row's field, or a count, total, mean, most or least of a result."""
    value: float
    source: Id = Field(alias="from")
    row: Annotated[int, Field(ge=1)] | None = None
    field: Annotated[str, Field(max_length=80)] | None = None
    times: float | None = None  # what the field was multiplied by, for another unit


class Answer(ClosedModel):
    text: Long
    numbers: Annotated[list[Traced], Field(max_length=40)] = Field(default_factory=list)
    assumed: Annotated[list[Words], Field(max_length=12)] = Field(default_factory=list)
    limits: Annotated[list[Words], Field(max_length=12)] = Field(default_factory=list)
    drawing: Id | None = None


RECORDS = {"question": Question, "plan": Plan, "design": Design, "review": Review, "answer": Answer}


class PadUse(ClosedModel):
    action: Literal["list", "read", "write", "copy", "edit", "diff", "run", "promote"]
    path: Annotated[str, Field(max_length=80)] | None = None
    to: Annotated[str, Field(max_length=80)] | None = None
    text: Annotated[str, Field(max_length=100_000)] | None = None
    edits: Annotated[list[dict[Literal["find", "replace"], str]], Field(max_length=40)] | None = None
    lines: Annotated[int, Field(ge=1, le=2000)] | None = None  # of a file, when its first ones are enough
    task: Id | None = None  # the task of the plan a run is for


class Submitted(ClosedModel):
    step: Literal["question", "plan", "design", "review", "answer"]
    record: dict[str, Any]
