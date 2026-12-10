"""Military context around a point: military aircraft, military vessels and mapped military installations
within a radius, each with distance and bearing, nearest first.

Follows the idea of God's Eye View's awareness layer and militaryAwarenessEngine.js (MIT): a fixed
250 km radius around the selected subject or the view centre, one cohort per source, and a cohort whose
feed cannot answer reported as unknown rather than zero. Panopta reads its own feeds: adsb.lol military
aircraft, AIS vessels whose ship type is Military (Fintraffic and Norway receivers), and OpenStreetMap
military land use and features."""

import asyncio
import math

from app.services.feeds import world
from app.services.feeds.catalog import DATA_LOADERS, LAYERS
from app.services.feeds.http import FeedError

RADIUS_KM = 250
INSTALLATION_CAP = 1200
MAX_ITEMS = 500  # every contact is drawn on the globe and compass; the panel lists the nearest few
VESSEL_LAYERS = ("baltic-ais", "norway-ships")
EARTH_KM = 6371.0088
# Installations worth naming at this scale. Bunkers (mostly historic), danger areas, checkpoints and
# guard posts are left out: there are thousands, and they would crowd out the bases.
INSTALLATION_TAGS = ("airfield", "naval_base", "base", "barracks", "range", "nuclear_explosion_site")


def distance_bearing(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    km = 2 * EARTH_KM * math.asin(min(1.0, math.sqrt(a)))
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return km, (math.degrees(math.atan2(y, x)) + 360) % 360


def nearby(features, lat, lon, radius_km, layer_id, keep=None):
    rows = []
    for feature in features:
        if hasattr(feature, "model_dump"):
            feature = feature.model_dump()
        geometry, properties = feature.get("geometry") or {}, feature.get("properties") or {}
        if geometry.get("type") != "Point":
            continue
        coordinates = geometry["coordinates"]
        if keep and not keep(properties):
            continue
        km, bearing = distance_bearing(lat, lon, coordinates[1], coordinates[0])
        if km <= radius_km:
            rows.append({"layer": layer_id, "title": properties.get("title"), "subtitle": properties.get("subtitle"),
                         "lon": coordinates[0], "lat": coordinates[1], "km": round(km, 1), "bearing": round(bearing),
                         "properties": properties})
    rows.sort(key=lambda row: row["km"])
    return rows


def cohort(label, source, rows, note=None, capped=False):
    """`capped`: the source stopped at its own limit, so the count is a lower bound."""
    return {"label": label, "source": source, "count": len(rows), "items": rows[:MAX_ITEMS], "truncated": capped, "note": note}


def unknown(label, source, reason):
    return {"label": label, "source": source, "count": None, "items": [], "note": reason}


async def layer_snapshot(client, layer_id):
    info = LAYERS[layer_id]
    snapshot = await client.snapshot((layer_id, None, None), info.refresh, lambda: DATA_LOADERS[layer_id](client, None, None))
    return snapshot.features, snapshot.stale


async def aircraft(client, lat, lon, radius_km):
    label, source = "Military aircraft", "adsb.lol"
    try:
        features, stale = await layer_snapshot(client, "military-flights")
    except FeedError as error:
        return unknown(label, source, f"Military aircraft are unavailable: {error}")
    rows = nearby(features, lat, lon, radius_km, "military-flights")
    return cohort(label, source, rows, "Last good data; the feed is not answering." if stale else
                  "Only aircraft whose transponders broadcast a position; many military flights do not.")


async def vessels(client, lat, lon, radius_km):
    label, source = "Military vessels", "AIS (Fintraffic, Norwegian Coastal Administration)"
    rows, failures = [], []
    for layer_id in VESSEL_LAYERS:
        info = LAYERS.get(layer_id)
        if not info or info.local:
            continue
        try:
            features, _stale = await layer_snapshot(client, layer_id)
        except FeedError as error:
            failures.append(f"{info.name}: {error}")
            continue
        rows += nearby(features, lat, lon, radius_km, layer_id, keep=lambda p: p.get("Ship type") == "Military")
    rows.sort(key=lambda row: row["km"])
    if failures and len(failures) == len(VESSEL_LAYERS):
        return unknown(label, source, "AIS vessel feeds are unavailable.")
    return cohort(label, source, rows, "Keyless AIS covers the Baltic and Norwegian coasts only; warships often "
                  "switch AIS off." + (f" Unavailable: {'; '.join(failures)}." if failures else ""))


async def installations(client, lat, lon, radius_km):
    """Named military installations from OpenStreetMap, on a 1° grid cell so nearby views share a query."""
    label, source = "Military installations", "OpenStreetMap contributors (ODbL)"
    cell = (round(lat), round(lon))
    half_lat = radius_km / 111 + 0.5
    half_lon = min(radius_km / (111 * max(0.2, math.cos(math.radians(lat)))) + 0.5, 12)
    area = f"{cell[0] - half_lat:.3f},{cell[1] - half_lon:.3f},{cell[0] + half_lat:.3f},{cell[1] + half_lon:.3f}"
    tags = "|".join(INSTALLATION_TAGS)

    async def load():
        query = (f'[out:json][timeout:90];(nwr["landuse"="military"]["name"]({area});'
                 f'nwr["military"~"^({tags})$"]({area}););out tags center {INSTALLATION_CAP};')
        payload = await world.overpass(client, query)
        features = []
        for element in payload.get("elements", []):
            element_tags = element.get("tags") or {}
            kind = element_tags.get("military") or "military land use"
            features.append(world.osm_feature(element, f"Military {kind.replace('_', ' ')}", f"Mapped {kind.replace('_', ' ')}",
                                              **{"Military tag": element_tags.get("military"),
                                                 "Land use": element_tags.get("landuse")}))
        return features

    try:
        features = await client.cached(("awareness-installations", *cell, radius_km), 86400, load)
    except FeedError as error:
        return unknown(label, source, f"OpenStreetMap could not be searched: {error}")
    rows = nearby(world.collect(features), lat, lon, radius_km, "installations")
    capped = len(features) >= INSTALLATION_CAP
    return cohort(label, source, rows, "Community-mapped; incomplete by nature, and sensitive sites are often unmapped."
                  + (" OpenStreetMap's answer reached its limit, so there are more." if capped else ""), capped)


async def context(client, lat, lon, radius_km=RADIUS_KM):
    cohorts = await asyncio.gather(aircraft(client, lat, lon, radius_km), vessels(client, lat, lon, radius_km),
                                   installations(client, lat, lon, radius_km))
    return {"center": {"lat": lat, "lon": lon}, "radius_km": radius_km, "cohorts": cohorts}
