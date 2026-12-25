"""One question about one layer. Limits apply to the returned selection, never to the input snapshot."""

from __future__ import annotations

from datetime import date
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

Name = Annotated[str, Field(min_length=1, max_length=100)]
Latitude = Annotated[float, Field(ge=-90, le=90)]
Longitude = Annotated[float, Field(ge=-180, le=180)]


class ClosedModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


Value = Annotated[str, Field(max_length=200)] | float | bool


class Predicate(ClosedModel):
    """One rule about one field. A row that does not report the field neither passes nor fails it, so "not above
    30,000 feet" never counts an aircraft whose altitude is unknown."""
    field: Name
    op: Literal["=", "!=", ">", ">=", "<", "<=", "contains", "starts", "in", "between", "exists", "missing"] = "="
    value: Value | Annotated[list[Value], Field(min_length=1, max_length=50)] | None = None
    unit: Annotated[str, Field(max_length=20)] | None = None  # the unit `value` is in, when it is not the field's own

    @model_validator(mode="after")
    def check_value(self):
        if self.op in ("exists", "missing"):
            if self.value is not None:
                raise ValueError(f"{self.field} {self.op} takes no value.")
        elif self.op in ("in", "between"):
            if not isinstance(self.value, list) or (self.op == "between" and len(self.value) != 2):
                raise ValueError(f"{self.field} {self.op} needs a list{' of two values' if self.op == 'between' else ''}.")
        elif self.value is None or isinstance(self.value, list):
            raise ValueError(f"{self.field} {self.op} needs one value.")
        return self


class AnyOf(ClosedModel):
    """At least one of these rules holds."""
    any: Annotated[list[Rule], Field(min_length=1, max_length=10)]


class AllOf(ClosedModel):
    """Every one of these rules holds."""
    all: Annotated[list[Rule], Field(min_length=1, max_length=10)]


class NoneOf(ClosedModel):
    """None of these rules holds."""
    none: Annotated[list[Rule], Field(min_length=1, max_length=10)]


Rule = Predicate | AnyOf | AllOf | NoneOf
MAX_RULES, MAX_RULE_DEPTH = 24, 4


def rules_in(rules, depth=1):
    """Every single rule in a nested expression. Raises when it is nested or repeated beyond what one question needs."""
    if depth > MAX_RULE_DEPTH:
        raise ValueError(f"Rules can be nested at most {MAX_RULE_DEPTH} deep.")
    found = []
    for rule in rules:
        inner = next((getattr(rule, kind) for kind in ("any", "all", "none") if hasattr(rule, kind)), None)
        found += [rule] if inner is None else rules_in(inner, depth + 1)
    if len(found) > MAX_RULES:
        raise ValueError(f"Use at most {MAX_RULES} rules in one question.")
    return found


class AreaPart(ClosedModel):
    """One area of a question. Give exactly one of: region, bbox, polygon, lat and lon with radius_km, centers with
    radius_km, within, world, any or all. `without` takes areas away from it."""
    name: Name | None = None  # what to call it in the answer
    region: Name | None = None  # a country, state or city, searched inside its real border
    around_km: float | None = Field(None, gt=0, le=2000)  # also this far outside the region or polygon
    bbox: tuple[Longitude, Latitude, Longitude, Latitude] | None = None
    polygon: Annotated[list[tuple[Longitude, Latitude]], Field(min_length=3, max_length=500)] | None = None
    lat: Latitude | None = None
    lon: Longitude | None = None
    centers: Annotated[list[tuple[Longitude, Latitude]], Field(min_length=1, max_length=200)] | None = None
    radius_km: float | None = Field(None, gt=0, le=20020)
    within: Annotated[str, Field(max_length=64)] | None = None  # only what an earlier search found (its result_id)
    world: Literal[True] | None = None
    any: Annotated[list[AreaPart], Field(min_length=1, max_length=12)] | None = None  # in at least one of these
    all: Annotated[list[AreaPart], Field(min_length=2, max_length=6)] | None = None  # where these overlap
    without: Annotated[list[AreaPart], Field(min_length=1, max_length=6)] | None = None  # but not in these

    @model_validator(mode="after")
    def one_base(self):
        given = [key for key in ("region", "bbox", "polygon", "centers", "within", "world", "any", "all") if getattr(self, key) is not None]
        given += ["lat and lon"] if self.lat is not None or self.lon is not None else []
        if len(given) != 1:
            raise ValueError(f"An area needs exactly one of region, bbox, polygon, lat and lon, centers, within, world, any or all. This one has {', '.join(given) or 'none'}.")
        if (self.lat is None) != (self.lon is None) or (given[0] in ("lat and lon", "centers")) != (self.radius_km is not None):
            raise ValueError("A distance needs lat and lon, or centers, together with radius_km.")
        if self.around_km and given[0] not in ("region", "polygon"):
            raise ValueError("around_km needs a region or a polygon.")
        if self.bbox and self.bbox[1] > self.bbox[3]:
            raise ValueError("Use west, south, east, north.")
        return self


MAX_AREAS, MAX_AREA_DEPTH = 24, 4


def areas_in(parts, depth=1):
    """Every single area in a nested expression, held to the same kind of limit as the rules."""
    if depth > MAX_AREA_DEPTH:
        raise ValueError(f"Areas can be nested at most {MAX_AREA_DEPTH} deep.")
    found = []
    for part in parts:
        inner = part.any or part.all
        found += areas_in(inner, depth + 1) if inner else [part]
        found += areas_in(part.without, depth + 1) if part.without else []
    if len(found) > MAX_AREAS:
        raise ValueError(f"Use at most {MAX_AREAS} areas in one question.")
    return found


class Criteria(ClosedModel):
    day: date | None = None
    time_field: Name | None = None
    since: AwareDatetime | None = None
    until: AwareDatetime | None = None
    last_hours: float | None = Field(None, gt=0, le=24 * 366)  # a window that ends now
    filters: list[Rule] = Field(default_factory=list, max_length=10)  # all of them must hold
    select: list[Name] = Field(default_factory=list, max_length=40)
    sort: Name | None = None
    order: Literal["asc", "desc"] = "desc"
    measure: Name | None = None
    group_by: Name | None = None
    limit: int = Field(20, ge=1, le=100)
    limit_each: bool = False  # `limit` counts in each of `areas` on its own, not over all of them together
    offset: int = Field(0, ge=0, le=10000)
    geometry: bool = True


class DataQuery(Criteria):
    areas: list[AreaPart] = Field(default_factory=list, max_length=12)  # several areas at once: their union, with each one's own matches
    map_selection: bool = False
    lat: Latitude | None = None
    lon: Longitude | None = None
    radius_km: float | None = Field(None, gt=0, le=20020)
    centers: list[tuple[Longitude, Latitude]] = Field(default_factory=list, max_length=200)
    bbox: tuple[Longitude, Latitude, Longitude, Latitude] | None = None
    region: Name | None = None
    polygon: list[tuple[Longitude, Latitude]] = Field(default_factory=list, max_length=500)  # a drawn shape
    around_km: float | None = Field(None, gt=0, le=2000)  # also matches this far outside the region or polygon
    within: Annotated[str, Field(max_length=64)] | None = None  # a result_id: search only what an earlier query found
    name: Name | None = None  # one exact thing: a call sign, registration, number or title
    ids: list[Name] = Field(default_factory=list, max_length=5000)  # only these, by ICAO address, NORAD ID, MMSI or event ID
    raw: bool = False  # return the published features instead of items, for a map to draw
    rows_most: int | None = Field(None, ge=1, le=200_000)  # raw only: every match up to this many, for a query that calculates and draws nothing itself
    fields: list[Name] = Field(default_factory=list, max_length=40)  # raw only: just these properties, with the title and what identifies a row
    save: bool = False  # keep the matches for a while and return their result_id
    outline: bool = False  # add a light outline of the region, to draw
    intersect: bool = False  # search where two areas overlap, only when that is what was asked

    @model_validator(mode="after")
    def check_scope(self):
        rules_in(self.filters)
        areas_in(self.areas)
        if self.areas and (self.region or self.polygon or self.bbox or self.centers or self.radius_km or self.around_km or self.intersect or getattr(self, "place", None)):
            raise ValueError("Give either areas or one area, not both.")
        if self.limit_each and not (self.areas and "limit" in self.model_fields_set):
            raise ValueError("limit_each needs areas and a limit.")
        if self.time_field and not (self.since or self.until):
            raise ValueError("Supply since or until for a time filter.")
        if (self.lat is None) != (self.lon is None):
            raise ValueError("Supply both lat and lon.")
        if self.radius_km and not self.centers and self.lat is None and not getattr(self, "place", None):
            raise ValueError("A radius needs a center.")
        if self.centers and not self.radius_km:
            raise ValueError("Multiple centers need a radius.")
        if self.bbox and self.bbox[1] > self.bbox[3]:
            raise ValueError("Use west, south, east, north.")
        if (self.since or self.until) and not self.time_field:
            raise ValueError("Specify the source time field.")
        if self.last_hours and (self.since or self.until):
            raise ValueError("Use either last_hours or since and until.")
        if self.polygon and len(self.polygon) < 3:
            raise ValueError("A polygon needs at least three points.")
        # Two scopes at once used to overlap silently: "Texas" plus a radius became a circle nobody asked for.
        named = sum((bool(self.region), bool(self.polygon)))
        if not self.intersect and named and (named > 1 or self.radius_km or self.bbox):
            raise ValueError("Choose one area: a region, a polygon, a box or a distance. Set intersect to search where they overlap.")
        if self.around_km and not named:
            raise ValueError("around_km needs a region or a polygon.")
        if self.since and self.until and self.since > self.until:
            raise ValueError("The time window is reversed.")
        return self


for _model in (AnyOf, AllOf, NoneOf, AreaPart, Criteria, DataQuery):
    _model.model_rebuild()
