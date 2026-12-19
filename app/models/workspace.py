"""One question about one layer. Limits apply to the returned selection, never to the input snapshot."""

from datetime import date
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

Name = Annotated[str, Field(min_length=1, max_length=100)]
Latitude = Annotated[float, Field(ge=-90, le=90)]
Longitude = Annotated[float, Field(ge=-180, le=180)]


class ClosedModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Predicate(ClosedModel):
    field: Name
    op: Literal["=", "!=", ">", ">=", "<", "<=", "contains"] = "="
    value: Annotated[str, Field(max_length=200)] | float | bool
    unit: Annotated[str, Field(max_length=20)] | None = None  # the unit `value` is in, when it is not the field's own


class Criteria(ClosedModel):
    day: date | None = None
    time_field: Name | None = None
    since: AwareDatetime | None = None
    until: AwareDatetime | None = None
    last_hours: float | None = Field(None, gt=0, le=24 * 366)  # a window that ends now
    filters: list[Predicate] = Field(default_factory=list, max_length=10)
    select: list[Name] = Field(default_factory=list, max_length=40)
    sort: Name | None = None
    order: Literal["asc", "desc"] = "desc"
    measure: Name | None = None
    group_by: Name | None = None
    limit: int = Field(20, ge=1, le=100)
    offset: int = Field(0, ge=0, le=10000)
    geometry: bool = True


class DataQuery(Criteria):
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
    save: bool = False  # keep the matches for a while and return their result_id
    outline: bool = False  # add a light outline of the region, to draw
    intersect: bool = False  # search where two areas overlap, only when that is what was asked

    @model_validator(mode="after")
    def check_scope(self):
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
