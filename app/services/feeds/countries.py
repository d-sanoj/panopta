"""How many people live in each country: the World Bank's open figures on Panopta's own country outlines.

Four requests a day, one for each figure. Only the head count is needed; a country without one of the others is shown
without it. The World Bank has no figure for a few places (Taiwan, Western Sahara, Antarctica), which are left off the map
rather than drawn as empty.
"""

import asyncio
import math

from app.services import geography
from app.services.feeds.geo import collect, finite, json_data, shape
from app.services.feeds.http import FeedError

WORLD_BANK = "https://api.worldbank.org/v2/country/all/indicator/"
HEADS = "SP.POP.TOTL"
OTHERS = {"EN.POP.DNST": ("People per km²", 1), "SP.POP.GROW": ("Growth in a year (%)", 2), "SP.URB.TOTL.IN.ZS": ("Living in towns (%)", 1)}
# Ten times more people is two steps further along, from a tenth of a million to over a billion.
STEPS = ((100_000, "#35506b"), (1_000_000, "#3f7f93"), (5_000_000, "#5fae9b"), (20_000_000, "#b9cf7a"), (60_000_000, "#f2c14d"),
         (200_000_000, "#ee8a3c"), (math.inf, "#d9483b"))
OUR_CODES = {"XKX": "KOS", "SSD": "SDS", "PSE": "PSX"}  # where the outlines (Natural Earth) use a code of their own


def figures(data):
    """{country code: (value, year)} from one World Bank answer, whose first part only tells about its pages."""
    rows = data[1] if isinstance(data, list) and len(data) > 1 else None
    found = {}
    for row in rows or []:
        value, code = finite(row.get("value")), row.get("countryiso3code")
        if value is not None and code:
            found[OUR_CODES.get(code, code)] = (value, str(row.get("date") or "")[:4])
    return found


def outline(parts):
    """A country's border for a map of the world. Corners are moved to a grid, the same for both sides of a border, so
    neighbors still touch; a small country gets a finer grid, or it would vanish."""
    wide = max(max(ring[:, 0].max() - ring[:, 0].min(), ring[:, 1].max() - ring[:, 1].min()) for ring, *_ in parts)
    step = 0.1 if wide > 4 else 0.02 if wide > 0.5 else 0.001
    polygons = []
    for rings in parts:
        kept = []
        for at, ring in enumerate(rings):
            points = []
            for lon, lat in ring:
                spot = [round(round(lon / step) * step, 3), round(round(lat / step) * step, 3)]
                if not points or spot != points[-1]:
                    points.append(spot)
            if points[0] != points[-1]:
                points.append(points[0])
            if len(points) > 3:
                kept.append(points)
            elif at == 0:
                break  # an island smaller than the grid
        if kept:
            polygons.append(kept)
    # Of a large country, islands too small to be seen from space only make the layer slower.
    if step == 0.1:
        large = [polygon for polygon in polygons if max(max(axis) - min(axis) for axis in zip(*polygon[0], strict=True)) > 0.35]
        polygons = large or polygons
    return {"type": "MultiPolygon", "coordinates": polygons} if polygons else None


def in_words(count):
    """1,425,000,000 as "1.43 billion", for a title."""
    for size, name in ((1e9, "billion"), (1e6, "million")):
        if count >= size:
            return f"{count / size:.3g} {name}"
    return f"{count:,.0f}"


def features_of(heads, others):
    ranks = {code: at for at, code in enumerate(sorted((code for code, *_ in geography.country_outlines() if code in heads), key=lambda code: -heads[code][0]), 1)}
    features = []
    for code, name, parts in geography.country_outlines():
        if code not in heads:
            continue
        count, year = heads[code]
        details = {title: round(others[key][code][0], digits) for key, (title, digits) in OTHERS.items() if code in others.get(key, {})}
        features.append(shape(outline(parts), name, f"{in_words(count)} people", url="https://data.worldbank.org/indicator/" + HEADS,
                              _tint=next(tint for most, tint in STEPS if count < most), _fill=0.6,
                              Population=int(count), Rank=ranks[code], **details, Year=year, Country=name))
    return collect(features)


async def population(client, *_):
    async def ask(key):
        return figures(await json_data(client, WORLD_BANK + key, {"format": "json", "mrnev": 1, "per_page": 400}))

    heads, *rest = await asyncio.gather(*(ask(key) for key in (HEADS, *OTHERS)), return_exceptions=True)
    if isinstance(heads, FeedError):
        raise heads
    if isinstance(heads, BaseException) or not heads:
        raise FeedError("The World Bank did not send its population figures. Try again later.") from (heads if isinstance(heads, BaseException) else None)
    others = {key: found for key, found in zip(OTHERS, rest, strict=True) if not isinstance(found, BaseException)}
    features = await asyncio.to_thread(features_of, heads, others)
    if not features:
        raise FeedError("The World Bank's population figures name no country on this map.")
    years = sorted({year for _, year in heads.values() if year})
    missing = "" if len(others) == len(OTHERS) else " Some of the other figures did not arrive this time."
    return features, (f"The World Bank's newest estimate for each country ({years[-1] if years else 'latest year'} for most). It publishes none for "
                      f"Taiwan and a few territories, which are left off.{missing}")
