"""The typed plan the assistant's model writes: what was asked, in fields that code can check before anything runs.

The model reads the request and fills these in. It never writes coordinates, outlines or identities: code resolves
those. `said` holds the person's own words for a part of the plan, so code can tell a constraint that was asked for
from one that was made up (planner.py).
"""

from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field

Text = Annotated[str, Field(min_length=1, max_length=120)]
Unit = Annotated[str, Field(min_length=1, max_length=20)]


class Part(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


# --- Where -------------------------------------------------------------------------------------------

class InPlace(Part):
    """in, over, above or inside a named country, state, city, sea or range: its outline"""
    kind: Literal["region"]
    name: Text
    said: Text


class NearPlace(Part):
    """within a distance of a place"""
    kind: Literal["near"]
    name: Text
    distance: float | None = None
    unit: Unit | None = None
    said: Text


class NearGroup(Part):
    """within a distance of results already found"""
    kind: Literal["near_results"]
    group: Text | None = None
    distance: float | None = None
    unit: Unit | None = None


class NearHere(Part):
    """within a distance of the mouse pointer, or of the middle of the view"""
    kind: Literal["near_pointer", "near_here"]
    distance: float | None = None
    unit: Unit | None = None


class Simple(Part):
    """same: the area of the last request. results: among the things already found. view: what the camera sees.
    world: everywhere. drawn: the shape the person drew"""
    kind: Literal["same", "results", "view", "world", "drawn"]


Scope = Annotated[InPlace | NearPlace | NearGroup | NearHere | Simple, Field(discriminator="kind")]


# --- What --------------------------------------------------------------------------------------------

class Where(Part):
    field: Text
    op: Literal["=", "!=", ">", ">=", "<", "<=", "contains"]
    said: Text
    unit: Unit | None
    value: float | bool | Annotated[str, Field(max_length=120)]


class Rank(Part):
    by: Text
    order: Literal["desc", "asc"]
    said: Text


class When(Part):
    last: float
    unit: Literal["minutes", "hours", "days", "weeks"]
    said: Text


class Query(Part):
    # Always written, as null when the person did not ask, so the model decides them before it thinks of filters.
    # (Local model servers write required fields first, each group in alphabetical order; the names follow from that.)
    layer: Text
    limit: Annotated[int, Field(ge=1, le=100)] | None
    rank: Rank | None
    scope: Scope
    when: When | None = None
    where: Annotated[list[Where], Field(max_length=6)] = Field(default_factory=list)


class Show(Query):
    """put exactly the matches on the globe"""
    do: Literal["show"]
    keep: Text | None  # the person's words that ask to keep what is already shown
    color: Text | None = None


class Read(Query):
    """answer a question from the data without touching the globe"""
    do: Literal["read"]
    group_by: Text | None
    measure: Text | None


class Again(Part):
    """repeat the last search with only the named parts changed"""
    do: Literal["again"]
    scope: Scope | None = None
    layer: Text | None = None
    where: Annotated[list[Where], Field(max_length=6)] | None = None
    when: When | None = None
    rank: Rank | None = None
    limit: Annotated[int, Field(ge=1, le=100)] | None = None
    read: bool = False


class Compare(Part):
    """compare the last results with the window before them, or with another group"""
    do: Literal["compare"]
    with_: Text = Field(alias="with")


# --- Which one ---------------------------------------------------------------------------------------

class It(Part):
    """it, that one: the thing in focus"""
    kind: Literal["it"]


class Item(Part):
    """the second one: a numbered result, 1 is the first"""
    kind: Literal["item"]
    number: Annotated[int, Field(ge=1, le=5000)]


class Those(Part):
    """those, all of them: every result in the last or a named group"""
    kind: Literal["those"]
    group: Text | None = None


class Named(Part):
    """one exact aircraft, satellite, ship or event by its name or number"""
    kind: Literal["named"]
    layer: Text
    name: Text


Target = Annotated[It | Item | Those | Named, Field(discriminator="kind")]


class Act(Part):
    """do one thing to results"""
    do: Literal["fly_to", "follow", "highlight", "isolate", "label", "shaking_outline", "circle", "next_pass", "details"]
    target: Target
    distance: float | None = None
    unit: Unit | None = None
    color: Text | None = None


class Stop(Part):
    do: Literal["stop_following", "undo", "clear_marks"]


# --- The rest of the app -----------------------------------------------------------------------------

class Go(Part):
    """fly the camera to a place"""
    do: Literal["go"]
    place: Text
    said: Text


class LayerSwitch(Part):
    """switch one whole layer, change how see-through it is, or put back how it was"""
    do: Literal["layer"]
    layer: Text
    set: Literal["on", "off", "opacity", "restore"]
    percent: Annotated[float, Field(ge=0, le=100)] | None = None


class Action(Part):
    do: Literal["action"]
    name: Text
    args: dict[str, Any] = Field(default_factory=dict)


class Control(Part):
    do: Literal["control"]
    name: Text
    said: Text
    value: bool | float | Annotated[str, Field(max_length=200)] | None = None


class LookUp(Part):
    do: Literal["look_up"]
    what: Text


class Script(Part):
    do: Literal["script"]


class Say(Part):
    do: Literal["say", "ask"]
    text: Annotated[str, Field(min_length=1, max_length=600)]


Step = Annotated[Show | Read | Again | Compare | Act | Stop | Go | LayerSwitch | Action | Control | LookUp | Script | Say,
                 Field(discriminator="do")]


class Plan(Part):
    steps: Annotated[list[Step], Field(min_length=1, max_length=8)]
