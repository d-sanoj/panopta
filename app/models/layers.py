from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field


class Source(BaseModel):
    name: str
    url: str


class Layer(BaseModel):
    id: str
    name: str
    category: str
    mode: Literal["data", "tiles", "reference"]
    coverage: str
    access: str
    sources: list[Source]
    description: str
    color: str = "#78dbc7"
    refresh: int = Field(default=300, ge=10)
    local: bool = False
    tiles: list[str] = Field(default_factory=list)
    tile_size: int = 256
    max_zoom: int = 18
    min_zoom: int = 0
    opacity: float = 0.8
    bbox: tuple[float, float, float, float] | None = None
    library_family: str | None = None
    # A local layer whose data covers only a small box around the view refetches once the view has moved this
    # many degrees; without it the layer engine's general distance applies.
    follow: float | None = None
    # How a tile set's pixels are encoded when they are data, not a picture (terrarium = elevation).
    encoding: str | None = None
    # Aerial photos, and other fixed maps from a slow service: the tiles are kept in the browser, so a place
    # seen once opens at once.
    photo: bool = False
    # Where a layer that covers only part of the world is, in words people know ("Arkansas, United States").
    place: str | None = None
    # The first zoom that has pictures; unset, it follows from the size of the area.
    first_zoom: int | None = None
    # Ready-made pictures (256 px) shown between two zooms, for a source that is slow to draw its own.
    overview_tiles: str | None = None
    overview_min_zoom: int = 0
    overview_max_zoom: int = 0
    # How many days it takes until a day's pictures are published, for a daily tile set.
    lag_days: int = 2
    # A tile set whose far zooms are blank (sea marks): places to see it are marked on the globe instead.
    far_empty: bool = False
    # A layer that is only read near the view, but whose every position is known: from far away it is drawn as clusters
    # that split on the way in (services/positions.py). "all" when the layer goes on as those clusters near the ground;
    # "beside" when it is then drawn in its own way (vehicles, runways) and the clusters stay around it.
    clusters: Literal["all", "beside"] | None = None


class Feature(BaseModel):
    type: Literal["Feature"] = "Feature"
    geometry: dict[str, Any]
    properties: dict[str, str | int | float | bool | None]


class LayerSnapshot(BaseModel):
    type: Literal["FeatureCollection"] = "FeatureCollection"
    features: list[Feature]
    fetched_at: datetime
    stale: bool = False
    note: str = ""
    # Seconds until a fuller answer is ready, when this one is partial (a slow source still filling in).
    retry_after: int | None = None
    # The answer leaves out part of what the source covers here: some of its feeds did not answer, or none covers this
    # place. Then finding nothing is not a count of zero.
    partial: bool = False
