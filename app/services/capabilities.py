"""Everything Panopta can do for someone asking, in one list: what it is called, what it takes, who may use it.

Chat, voice, MCP and the app's own routes all reach data through the capabilities here, so a question gets the same
answer whichever way it is asked. A capability is called with checked arguments, a time limit and a limit on how far
calls may nest. Something Panopta cannot do is listed too, with the reason, so nobody has to find out by trying.
"""

import asyncio
from collections import OrderedDict
from dataclasses import dataclass
import inspect
import json
from time import monotonic
from typing import Annotated, Any, Literal, get_args

from pydantic import Field, ValidationError, model_validator

from app.models import plan as plans
from app.models.workspace import ClosedModel, Criteria, DataQuery, Latitude, Longitude, Name, Predicate
from app.services import fields, geography, lookup, workspace
from app.services.feeds import premium
from app.services.feeds.http import FeedError

ASSUMED_KM = 50  # "near Tokyo" without a distance; the answer says it was assumed
MAX_DEPTH, MAX_CALLS = 3, 24  # how deep capabilities may call each other, and how many calls one request may make
SURFACES = ("chat", "voice", "mcp", "app")
CODES = {"invalid_arguments": 422, "unknown": 404, "unsupported": 422, "expired": 410, "unavailable": 502, "timeout": 504, "busy": 409, "too_much": 422}


class CapabilityError(ValueError):
    """A failure the caller can act on: a short code, and a sentence that says what to do."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class Capability:
    name: str
    purpose: str
    input: Any = None               # a closed Pydantic model, or a JSON schema for steps and actions
    run: Any = None                 # an async function (context, arguments); None when the browser carries it out
    kind: str = "read"              # read, map (changes one map), shared (seen by every open globe)
    surfaces: tuple = SURFACES
    service: str = ""
    timeout: float = 45
    most: str = ""                  # how much one answer can hold
    reason: str = ""                # why it is not available, when it is not
    version: int = 1

    def schema(self):
        if inspect.isclass(self.input):
            return self.input.model_json_schema()
        return self.input or {"type": "object", "properties": {}, "additionalProperties": False}

    def about(self):
        return {"name": self.name, "version": self.version, "purpose": self.purpose, "kind": self.kind, "surfaces": list(self.surfaces),
                "service": self.service, "timeout_seconds": self.timeout, "limits": self.most, "runs_in": "server" if self.run else "browser",
                "available": not self.reason, "reason": self.reason, "input": self.schema()}


class Registry:
    def __init__(self):
        self.entries, self.metrics = {}, {}

    def add(self, entry):
        if entry.name in self.entries:
            raise ValueError(f"{entry.name} is registered twice.")
        if entry.kind not in ("read", "map", "shared") or set(entry.surfaces) - set(SURFACES):
            raise ValueError(f"{entry.name} has an unknown kind or surface.")
        if entry.schema().get("type") != "object":
            raise ValueError(f"{entry.name} must take named arguments.")
        if entry.run and not (inspect.isclass(entry.input) and entry.input.model_config.get("extra") == "forbid"):
            raise ValueError(f"{entry.name} must refuse arguments it does not know.")
        self.entries[entry.name] = entry
        return entry

    def listed(self, surface=None):
        return [entry.about() for entry in self.entries.values() if not surface or surface in entry.surfaces]

    async def call(self, name, args, context, surface="app"):
        """Run one server capability. Raises CapabilityError; anything else is a bug."""
        entry = self.entries.get(name)
        if entry and (entry.reason or not entry.run):
            raise CapabilityError("unsupported", entry.reason or f"{name} runs in an open Panopta map, not on the server.")
        if not entry or surface not in entry.surfaces:
            raise CapabilityError("unknown", f"There is no capability called {name} here.")
        context.calls += 1
        if context.depth >= MAX_DEPTH or context.calls > MAX_CALLS:
            raise CapabilityError("too_much", "This request led to too many searches. Ask for fewer things at once.")
        try:
            checked = args if isinstance(args, entry.input) else entry.input.model_validate(args)
        except ValidationError as error:
            raise CapabilityError("invalid_arguments", explain(error)) from error
        started, seen = monotonic(), self.metrics.setdefault(name, {"calls": 0, "failed": 0, "total_ms": 0, "slowest_ms": 0})
        seen["calls"] += 1
        context.depth += 1
        try:
            return await asyncio.wait_for(entry.run(context, checked), entry.timeout)
        except CapabilityError:
            seen["failed"] += 1
            raise
        except TimeoutError as error:
            seen["failed"] += 1
            raise CapabilityError("timeout", f"{name} took longer than {entry.timeout:.0f} seconds. Try a smaller area, or again in a moment.") from error
        except FeedError as error:
            seen["failed"] += 1
            raise CapabilityError("unavailable", f"{error} This is not a count of zero.") from error
        except ValueError as error:
            seen["failed"] += 1
            raise CapabilityError("expired" if "expired" in str(error) else "invalid_arguments", str(error)) from error
        finally:
            context.depth -= 1
            took = round((monotonic() - started) * 1000)
            seen["total_ms"] += took
            seen["slowest_ms"] = max(seen["slowest_ms"], took)


class Context:
    """What one request may use: the feeds, the kept results, and how much it has done so far."""

    def __init__(self, client, read, info, results, find_place):
        self.client, self.read, self.info, self.results, self.find_place = client, read, info, results, find_place
        self.depth = self.calls = 0

    def branch(self):
        """For one of several calls made at once: its own depth, the same budget."""
        twin = Context(self.client, self.read, self.info, self.results, self.find_place)
        twin.depth, twin.calls = self.depth, self.calls
        return twin


def explain(error):
    """A validation error as one sentence per problem, without Pydantic's links and echoes of the input."""
    found = []
    for one in error.errors()[:5]:
        where = ".".join(str(part) for part in one["loc"])
        found.append(f"{where}: there is no such argument" if one["type"] == "extra_forbidden" else f"{where + ': ' if where else ''}{one['msg'].removeprefix('Value error, ')}")
    return "; ".join(found).rstrip(".") + "."


REGISTRY = Registry()


def capability(name, purpose, model, **about):
    def add(function):
        REGISTRY.add(Capability(name, purpose, model, function, **about))
        return function
    return add


# --- Questions about data ------------------------------------------------------------------------------

class LayerQuery(DataQuery):
    layer: Name | None = None
    place: Name | None = None  # any place name: one with a border is searched inside it, any other around it

    @model_validator(mode="after")
    def one_place(self):
        if not self.layer and not self.within:
            raise ValueError("Name a layer, or give a result_id in within.")
        if self.place and (self.region or self.bbox or self.polygon or self.centers or self.lat is not None):
            raise ValueError("Give one area: place, region, bbox, polygon or lat and lon.")
        return self


async def spot(context, name):
    """The best-known place a name means, as a point."""
    for row in await context.find_place(name):
        geometry = row.geometry or {}
        if geometry.get("type") == "Point":
            lon, lat = geometry["coordinates"][:2]
            return lat, lon, str(row.properties.get("title") or name)
    raise CapabilityError("invalid_arguments", f"No place called {name} was found. Try a city, an airport code, or lat and lon.")


async def settle(context, place, radius_km=None):
    """A place name as a query scope, and what was decided. A state or country is its border, never a circle around it."""
    area, _ = geography.find(place)
    if geography.plain(place) in geography.WORLD:
        return {}, {"kind": "world"}
    if area and (geography.well_known(place) or not area.shares_city):
        return ({"region": place, "around_km": radius_km} if radius_km else {"region": place}), {"kind": "around" if radius_km else "region", "name": area.label, "radius_km": radius_km}
    lat, lon, label = await spot(context, place)
    return ({"lat": lat, "lon": lon, "radius_km": radius_km or ASSUMED_KM},
            {"kind": "near", "name": label, "lat": lat, "lon": lon, "radius_km": radius_km or ASSUMED_KM, "assumed_distance": radius_km is None})


def the_layer(name):
    found, others = lookup.layer(name)
    if not found:
        hint = f" It could be: {', '.join(others)}." if others else " Use find_layers to search for one."
        raise CapabilityError("invalid_arguments", f"No single layer is called {name}.{hint}")
    if lookup.layer_mode(found) != "data":
        raise CapabilityError("unsupported", f"{lookup.layer_name(found)} is a picture without rows, so it cannot be searched or counted. It can only be shown on the map.")
    return found


@capability("query_layer", "Search, count, filter, rank or group one data layer. A named country, state or city is searched inside its real border; "
            "use radius_km for a distance around a point. Filters and ranking run over the whole snapshot before any limit. "
            "matched is the full count; items are the rows returned. Check coverage before calling an empty answer zero.",
            LayerQuery, service="workspace.answer", most="100 rows, or 5,000 for a map selection")
async def query_layer(context, query):
    decided = None
    if query.within and not query.layer:
        _, layer = context.results.get(query.within)
        if not layer:
            raise CapabilityError("expired", "Those results have expired. Run the search again.")
    else:
        layer = the_layer(query.layer)
    body = query.model_dump(exclude={"layer", "place"}, exclude_unset=True)
    if query.place:
        scope, decided = await settle(context, query.place, query.radius_km)
        body.pop("radius_km", None)
        body.update(scope)
    question = DataQuery.model_validate(body)
    result = await workspace.answer(context.client, layer, question, info=context.info, results=context.results,
                                    read=lambda part, lat, lon: context.read(part, lat, lon, question.day))
    return {"layer": layer, "layer_name": lookup.layer_name(layer), **({"place": decided} if decided else {}), **result}


class LayerName(ClosedModel):
    layer: Name
    lat: Latitude | None = None
    lon: Longitude | None = None


@capability("describe_layer", "What one layer holds now: every field with its unit, range and how many rows report it, the shapes, the time field, "
            "what identifies a row, coverage and refresh. Read this before filtering on a field you have not seen.",
            LayerName, service="fields.profile", most="one layer")
async def describe_layer(context, args):
    layer = the_layer(args.layer)
    part = lookup.DATASETS.get(layer, (layer,))[0]
    info = context.info(part)
    if info.local and args.lat is None and layer != "flights":
        raise CapabilityError("invalid_arguments", f"{info.name} is read around a point. Give lat and lon.")
    snapshot = await context.read(part, args.lat if args.lat is not None else 0.0, args.lon if args.lon is not None else 0.0, None)
    shapes = {}
    for row in snapshot.features:
        shapes[row.geometry.get("type")] = shapes.get(row.geometry.get("type"), 0) + 1
    return {**classify(info), "dataset": layer, "rows": len(snapshot.features), "shapes": shapes, "fetched_at": snapshot.fetched_at, "stale": snapshot.stale,
            "note": snapshot.note, **await asyncio.to_thread(fields.profile, snapshot.features)}


class Words(ClosedModel):
    text: Name


@capability("find_layers", "Find layers and map actions by what they are about, such as \"ships\" or \"volcano\".", Words, service="lookup.search", most="8 names")
async def find_layers(context, args):
    return {"matches": lookup.search(args.text)}


class PlaceName(ClosedModel):
    name: Name


@capability("locate_place", "What a place name means: the border it has and where that comes from, or the point it is at.", PlaceName, service="geography")
async def locate_place(context, args):
    scope, decided = await settle(context, args.name)
    if decided["kind"] != "region":
        return decided
    about = geography.find(args.name)[0].summary()
    return {**about, "kind": "region", "area_kind": about["kind"]}


def classify(info):
    """One catalog entry: what can be done with it, and why not the rest."""
    rows = info.mode == "data"
    return {"id": info.id, "name": info.name, "category": info.category, "kind": {"data": "rows", "tiles": "picture"}.get(info.mode, info.mode),
            "operations": ["show", "hide", "opacity", "count", "filter", "rank", "group", "inspect", "fly to"] if rows else ["show", "hide", "opacity"] if info.mode == "tiles" else [],
            "reads_around_a_point": info.local, "coverage": info.coverage, "refresh_seconds": info.refresh, "sources": [source.name for source in info.sources],
            "reason": "" if rows else "A picture: it has no rows to count or rank." if info.mode == "tiles" else "Listed for reference; Panopta has no feed for it."}


# --- Workflows: several searches as one request ----------------------------------------------------------

class CompareAreas(ClosedModel):
    layer: Name
    places: Annotated[list[Name], Field(min_length=2, max_length=6)]
    criteria: Criteria | None = None


class NearEvents(ClosedModel):
    event_layer: Name
    event_criteria: Criteria | None = None
    event_place: Name | None = None
    layer: Name
    radius_km: Annotated[float, Field(gt=0, le=2000)]
    criteria: Criteria | None = None


class AreaBrief(ClosedModel):
    place: Name
    radius_km: Annotated[float, Field(gt=0, le=2000)] | None = None
    layers: Annotated[list[Name], Field(min_length=1, max_length=10)] = Field(
        default_factory=lambda: ["flights", "vessels", "earthquakes", "active-fires", "cyclones"])


@dataclass(frozen=True)
class Workflow:
    """Steps are (id, what it needs first, function(context, args, earlier results)). Those that need nothing from
    each other run at the same time. A step that fails is reported as failed; only steps that need it are skipped."""
    name: str
    purpose: str
    input: Any
    steps: Any  # a function (args) -> steps, because some workflows take one step per place
    summary: Any


def _criteria(criteria):
    return criteria.model_dump(exclude_unset=True) if criteria else {}


def _read(body):
    async def step(context, done):
        return await REGISTRY.call("query_layer", body(done) if callable(body) else body, context)
    return step


def _around(args):
    def body(done):
        points = [(row["lon"], row["lat"]) for row in done["events"]["items"] if "lon" in row]
        if not points:
            raise CapabilityError("invalid_arguments", "No events were found, so there is nothing to search around.")
        return {"layer": args.layer, "centers": points, "radius_km": args.radius_km, "save": True, **_criteria(args.criteria)}
    return body


def _counts(args, done):
    return "; ".join(f"{key}: {value['matched']:,}{'' if value['coverage']['complete'] else ' found (coverage is partial)'}" if "matched" in value else f"{key}: {value['error']}"
                     for key, value in done.items())


WORKFLOWS = {flow.name: flow for flow in (
    Workflow("compare_areas", "Run the same search in two to six places and put the counts side by side.", CompareAreas,
             lambda args: [(place, (), _read({"layer": args.layer, "place": place, **_criteria(args.criteria)})) for place in dict.fromkeys(args.places)], _counts),
    Workflow("near_events", "Find events, then what lies within a distance of them, such as airports within 30 km of recent earthquakes.", NearEvents,
             lambda args: [("events", (), _read({"layer": args.event_layer, "place": args.event_place or "world", "save": True, "limit": 100, **_criteria(args.event_criteria)})),
                           ("nearby", ("events",), _read(_around(args)))], _counts),
    Workflow("area_brief", "What is happening in one place across several layers at once. A source that is down is named, not counted as zero.", AreaBrief,
             lambda args: [(layer, (), _read({"layer": layer, "place": args.place, "limit": 5, **({"radius_km": args.radius_km} if args.radius_km else {})})) for layer in dict.fromkeys(args.layers)], _counts),
)}


class RunWorkflow(ClosedModel):
    workflow: Literal["compare_areas", "near_events", "area_brief"]
    arguments: dict[str, Any] = Field(default_factory=dict)
    request_id: Annotated[str, Field(min_length=8, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")] | None = None


class Runs:
    """Workflow runs by request ID, so asking twice with one ID gives one run and not two."""

    MOST = 50

    def __init__(self):
        self.entries = OrderedDict()

    def start(self, key, fingerprint, work):
        if key and key in self.entries:
            known, task = self.entries[key]
            if known != fingerprint:
                raise CapabilityError("invalid_arguments", "That request_id was already used for something else.")
            return task
        task = asyncio.ensure_future(work)
        if key:
            self.entries[key] = (fingerprint, task)
            while len(self.entries) > self.MOST:
                self.entries.popitem(last=False)
        return task


RUNS = Runs()
_READS = 4  # searches one workflow runs at the same time


@capability("run_workflow", "Run several searches as one request: " + " ".join(f"{flow.name}: {flow.purpose}" for flow in WORKFLOWS.values())
            + " Give the same request_id to ask again about the same run without repeating it.",
            RunWorkflow, service="capabilities.WORKFLOWS", timeout=90, most="10 searches")
async def run_workflow(context, args):
    flow = WORKFLOWS[args.workflow]
    try:
        inputs = flow.input.model_validate(args.arguments)
    except ValidationError as error:
        raise CapabilityError("invalid_arguments", explain(error)) from error
    work = carry_out(flow, inputs, context)
    fingerprint = json.dumps([args.workflow, inputs.model_dump(mode="json")], sort_keys=True)
    try:
        task = RUNS.start(args.request_id, fingerprint, work)
    except CapabilityError:
        work.close()
        raise
    if args.request_id and task.get_coro() is not work:
        work.close()
    return await (asyncio.shield(task) if args.request_id else task)


async def carry_out(flow, inputs, context):
    done, log, gate = {}, [], asyncio.Semaphore(_READS)
    left = flow.steps(inputs)

    async def one(key, needs, step):
        started = monotonic()
        async with gate:
            try:
                value = await step(context.branch(), done)
            except CapabilityError as error:
                value = {"error": str(error), "code": error.code}
        log.append({"step": key, "needs": list(needs), "ok": "error" not in value, "ms": round((monotonic() - started) * 1000)})
        return key, value

    while left:
        ready = [step for step in left if all(need in done for need in step[1])]
        left = [step for step in left if step not in ready]
        runnable = []
        for key, needs, step in ready:
            if failed := [need for need in needs if "error" in done[need]]:
                done[key] = {"error": f"Not done, because {', '.join(failed)} failed.", "code": "skipped"}
                log.append({"step": key, "needs": list(needs), "ok": False, "ms": 0})
            else:
                runnable.append(one(key, needs, step))
        done.update(await asyncio.gather(*runnable))
    failed = [key for key, value in done.items() if "error" in value]
    order = [key for key, *_ in flow.steps(inputs)]
    return {"workflow": flow.name, "status": "failed" if len(failed) == len(done) else "partial" if failed else "done",
            "summary": flow.summary(inputs, {key: done[key] for key in order}), "steps": log, "results": {key: done[key] for key in order}}


# --- What an open map can do -----------------------------------------------------------------------------

MAP_STEPS = ("show", "read", "again", "compare", "fly_to", "follow", "highlight", "isolate", "label", "shaking_outline", "circle", "next_pass", "details",
             "stop_following", "undo", "clear_marks", "go", "layer")  # what a paired app may ask of a map


class MapStep(ClosedModel):
    """One step for an open map, in the flat form voice models and other apps write. It becomes the same typed step
    Panopta's own model writes (models/plan.py), and is checked and carried out the same way."""
    do: Literal[MAP_STEPS] = Field(description="show: put exactly the matches on the map. read: answer from the data, map untouched. again: the last search with only the given parts changed. "
                                   "go: fly to a place. fly_to, follow, highlight, isolate, label, details, next_pass, shaking_outline, circle: act on a target. layer: a whole layer on, off, opacity or restore. "
                                   "compare: with the period before. undo: the latest change. clear_marks: everything the assistant added.")
    layer: Name | None = Field(None, description="Layer id or name, such as flights, vessels, earthquakes, active-fires, satellites, airports.")
    inside: Name | None = Field(None, description="Search inside the border of this country, state or city.")
    near: Name | None = Field(None, description="Search around this place, with distance_km.")
    distance_km: float | None = Field(None, gt=0, le=20000)
    area: Literal["world", "same", "results", "near_results", "view", "drawn"] | None = Field(None, description="same: the last area. results: among what was found. near_results: around what was found, with distance_km.")
    rank_by: Name | None = Field(None, description="A field, such as ground_speed_kt, barometric_altitude_ft, magnitude, distance_km.")
    order: Literal["desc", "asc"] = "desc"
    limit: int | None = Field(None, ge=1, le=100, description="Only when the person gave a number.")
    filters: list[Predicate] = Field(default_factory=list, max_length=6)
    last_hours: float | None = Field(None, gt=0, le=24 * 366)
    group_by: Name | None = None
    measure: Name | None = None
    keep: bool = Field(False, description="Keep the earlier results on the map too.")
    target: Name | None = Field(None, description="it, those, a result number such as 2, or the exact name of one thing (then also give layer).")
    place: Name | None = Field(None, description="For go.")
    setting: Literal["on", "off", "opacity", "restore"] | None = None
    percent: float | None = Field(None, ge=0, le=100)
    color: Name | None = None

    def planned(self):
        """The same step as Panopta's own model would write it. `said` quotes a person there; this caller speaks for itself."""
        said, out = "-", {"do": self.do}
        if self.do in ("show", "read", "again"):
            if self.inside:
                scope = {"kind": "around" if self.distance_km else "region", "name": self.inside, "said": said}
                scope = scope if scope["kind"] == "region" else {"kind": "near", "name": self.inside, "distance": self.distance_km, "unit": "km", "said": said}
            elif self.near:
                scope = {"kind": "near", "name": self.near, "distance": self.distance_km, "unit": "km" if self.distance_km else None, "said": said}
            elif self.area == "near_results":
                scope = {"kind": "near_results", "distance": self.distance_km, "unit": "km" if self.distance_km else None}
            else:
                scope = {"kind": self.area} if self.area or self.do != "again" else None
                if scope and not scope["kind"]:
                    scope = {"kind": "world"}
            rank = {"by": self.rank_by, "order": self.order, "said": said} if self.rank_by else None
            when = {"last": self.last_hours, "unit": "hours", "said": said} if self.last_hours else None
            where = [{"field": rule.field, "op": rule.op, "value": rule.value, "unit": rule.unit, "said": said} for rule in self.filters]
            out |= {"layer": self.layer, "scope": scope, "rank": rank, "when": when, "limit": self.limit}
            if where or self.do != "again":
                out["where"] = where
            if self.do == "show":
                out |= {"keep": said if self.keep else None, "color": self.color}
            if self.do == "read":
                out |= {"group_by": self.group_by, "measure": self.measure}
        elif self.do == "go":
            out |= {"place": self.place or self.near or self.inside, "said": said}
        elif self.do == "layer":
            out |= {"layer": self.layer, "set": self.setting, "percent": self.percent}
        elif self.do == "compare":
            out["with"] = "previous_window"
        elif self.do not in ("undo", "clear_marks", "stop_following"):
            name = self.target or "it"
            out["target"] = ({"kind": name} if name in ("it", "those") else {"kind": "item", "number": int(name)} if name.isdigit() and not self.layer
                             else {"kind": "named", "layer": self.layer, "name": name})
            out |= {"color": self.color} if self.color else {}
            out |= {"distance": self.distance_km, "unit": "km"} if self.do == "circle" else {}
        return out


class MapSteps(ClosedModel):
    steps: Annotated[list[MapStep], Field(min_length=1, max_length=8)]


def plain_schema(model):
    """A model's JSON schema without references or unions, which some voice services cannot read."""
    whole = model.model_json_schema()

    def simple(part):
        if "$ref" in part:
            part = {**whole["$defs"][part["$ref"].rsplit("/", 1)[1]], **{key: value for key, value in part.items() if key != "$ref"}}
        if "anyOf" in part:
            kinds = [simple(one) for one in part["anyOf"] if one.get("type") != "null"]
            part = {**(kinds[0] if len(kinds) == 1 else {"type": "string"}), **{key: value for key, value in part.items() if key in ("description",)}}
        out = {key: part[key] for key in ("type", "description", "enum", "required") if key in part}
        if "properties" in part:
            out["properties"] = {name: simple(value) for name, value in part["properties"].items()}
        if "items" in part:
            out["items"] = simple(part["items"])
        return out
    return simple(whole)


REGISTRY.add(Capability("map_steps", "Carry out one to eight steps on an open map and report what really happened.", MapSteps.model_json_schema(), kind="map",
                        surfaces=("voice", "mcp"), service="plan-runner.js", timeout=60, most="8 steps"))

for _model in get_args(get_args(plans.Step)[0]):
    for _name in get_args(_model.model_fields["do"].annotation):
        if _name in ("say", "ask", "look_up"):
            continue  # how the model talks, not something the map does
        REGISTRY.add(Capability(f"map.{_name}", " ".join((_model.__doc__ or _name.replace("_", " ")).split()), _model.model_json_schema(), kind="read" if _name in ("read", "details", "next_pass", "compare") else "map",
                                surfaces=("chat",),
                                service="plan-runner.js", most="5,000 drawn rows" if _name == "show" else ""))
for _name, _about, _properties, _required in premium.TOOLS:
    REGISTRY.add(Capability(f"action.{_name}", _about, {"type": "object", "properties": _properties, "required": _required, "additionalProperties": False},
                            kind="read" if _name.startswith(("read_", "find_", "resolve_")) else "map", surfaces=("chat", "voice"), service="assistant.js"))
for _name, _about, _why in (
    ("ships_everywhere", "Every ship in the world", "No free source covers every sea. Panopta has the Baltic, Norway and Washington State ferries."),
    ("shaking_boundary_estimate", "An estimated shaking area when none is published", "Panopta draws only the outline the USGS has measured. It can draw a circle of a distance you choose."),
    ("past_aircraft_search", "Where aircraft were at any past time", "Positions are live. Only places you choose to record have a history."),
    ("run_code_remotely", "Run code or use the app's own controls from another app", "A paired app may only use the map steps listed here."),
):
    REGISTRY.add(Capability(_name, _about, reason=_why))
