"""Live road speeds in the Netherlands from NDW (Nationaal Dataportaal Wegverkeer), keyless DATEX II v3.

Two files on opendata.ndw.nu:
  snelheden_en_intensiteiten_configuratie_meetlocaties.xml.gz  every measurement site (position, travel
      bearing, name); about 2 MB compressed but 150 MB of XML, so it is read once a day, streaming.
  snelheden_en_intensiteiten_meetgegevens.xml.gz  the last minute's per-lane speeds and flows at about
      30,000 sites; about 1 MB compressed, 70 MB of XML, read at most every 90 seconds.

Both are parsed with iterparse straight from the gzip stream, keeping a few numbers per site, so memory
stays small. Speeds are averaged over the lanes that saw vehicles; flow is the sum over the lanes and
vehicle classes in vehicles an hour.
"""

import asyncio
import gzip
import io
import json
import math
import os
import time
from pathlib import Path
from xml.etree import ElementTree

import httpx

from app.services.feeds.geo import collect, point
from app.services.feeds.http import FeedError

BASE = "https://opendata.ndw.nu"
SITES = f"{BASE}/snelheden_en_intensiteiten_configuratie_meetlocaties.xml.gz"
MEASURED = f"{BASE}/snelheden_en_intensiteiten_meetgegevens.xml.gz"
ATTRIBUTION = "NDW, Nationaal Dataportaal Wegverkeer (open data)"
SITES_TTL = 86400
# The site table is kept on disk too: the dev server restarts often, and NDW answers repeated downloads of
# the big file with 429.
SITES_FILE = Path(os.getenv("PANOPTA_CACHE_DIR", ".cache")) / "ndw-sites.json"
MEASURED_TTL = 90


def _local(tag):
    return tag.rsplit("}", 1)[-1]


def parse_sites(stream):
    """{site id: (lon, lat, bearing or None, name)} from the measurement site table."""
    sites = {}
    for _event, element in ElementTree.iterparse(stream, events=("end",)):
        if _local(element.tag) != "measurementSite":
            continue
        site_id = element.get("id")
        values = {}
        for child in element.iter():
            name = _local(child.tag)
            if name in ("latitude", "longitude", "bearing", "value") and name not in values and child.text:
                values[name] = child.text.strip()
        try:
            lat, lon = float(values["latitude"]), float(values["longitude"])
        except (KeyError, ValueError):
            element.clear()
            continue
        try:
            bearing = float(values["bearing"]) % 360
        except (KeyError, ValueError):
            bearing = None
        if site_id and 50 < lat < 54 and 3 < lon < 8:
            sites[site_id] = (round(lon, 6), round(lat, 6), bearing, values.get("value", "")[:120])
        element.clear()
    return sites


def parse_measurements(stream):
    """{site id: (km/h, vehicles an hour)} for sites where at least one lane measured a speed this minute."""
    result = {}
    for _event, element in ElementTree.iterparse(stream, events=("end",)):
        if _local(element.tag) != "siteMeasurements":
            continue
        site_id = None
        speeds, flow = [], 0.0
        for child in element.iter():
            name = _local(child.tag)
            if name == "measurementSiteReference":
                site_id = child.get("id")
            elif name == "speed" and child.text:
                try:
                    value = float(child.text)
                except ValueError:
                    continue
                # -1 marks a lane with no vehicles this minute; above 250 km/h is a fault.
                if 0 < value < 250:
                    speeds.append(value)
            elif name == "vehicleFlowRate" and child.text:
                try:
                    flow += max(0.0, float(child.text))
                except ValueError:
                    pass  # a lane without a readable count adds nothing
        if site_id and speeds:
            result[site_id] = (round(sum(speeds) / len(speeds), 1), round(flow))
        element.clear()
    return result


def _read_disk():
    try:
        age = time.time() - SITES_FILE.stat().st_mtime
        return {key: tuple(value) for key, value in json.loads(SITES_FILE.read_text()).items()}, age
    except (OSError, ValueError, AttributeError):
        return None, None


def _write_disk(sites):
    try:
        SITES_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = SITES_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(sites, separators=(",", ":")))
        tmp.replace(SITES_FILE)
    except OSError:
        pass  # a read-only disk only costs the cache


async def _sites(client):
    async def load():
        saved, age = await asyncio.to_thread(_read_disk)
        if saved and age < SITES_TTL:
            return saved
        try:
            body = await client.read(SITES, max_bytes=40_000_000)
            sites = await asyncio.to_thread(lambda: parse_sites(gzip.GzipFile(fileobj=io.BytesIO(body))))
        except (httpx.HTTPError, OSError, EOFError, ElementTree.ParseError) as error:
            if saved:
                return saved  # a day-old site table is still right for nearly every sensor
            if isinstance(error, httpx.HTTPStatusError) and error.response.status_code == 429:
                raise FeedError("NDW is limiting downloads right now; live Dutch speeds will return in a few minutes.") from error
            raise FeedError("NDW's measurement site table is unavailable right now.") from error
        if not sites:
            raise FeedError("NDW's site table listed no measurement sites.")
        await asyncio.to_thread(_write_disk, sites)
        return sites

    return await client.cached("ndw-sites", SITES_TTL, load)


async def speeds(client):
    """[(lon, lat, bearing, km/h, vehicles an hour, name)] for every NDW site with a speed this minute."""
    async def load():
        sites = await _sites(client)
        try:
            body = await client.read(MEASURED, max_bytes=40_000_000)
        except httpx.HTTPStatusError as error:
            if error.response.status_code == 429:
                raise FeedError("NDW is limiting downloads right now; live Dutch speeds will return in a few minutes.") from error
            raise
        measured = await asyncio.to_thread(lambda: parse_measurements(gzip.GzipFile(fileobj=io.BytesIO(body))))
        rows = [(*sites[key][:3], kmh, flow, sites[key][3]) for key, (kmh, flow) in measured.items() if key in sites]
        if not rows:
            raise FeedError("NDW published no speeds this minute.")
        return rows

    return await client.cached("ndw-speeds", MEASURED_TTL, load)


def within(rows, west, south, east, north, limit=6000):
    return [row for row in rows if west <= row[0] <= east and south <= row[1] <= north][:limit]


def speed_colour(kmh):
    return "#3ccf7a" if kmh >= 80 else "#f2c94c" if kmh >= 50 else "#f2994a" if kmh >= 25 else "#eb5757"


async def layer(client, lat, lon):
    """Sensor points around the map center for the "Netherlands live road speeds" layer."""
    rows = await speeds(client)
    dlat = 0.45
    dlon = dlat / max(0.2, math.cos(math.radians(lat)))
    near = within(rows, lon - dlon, lat - dlat, lon + dlon, lat + dlat, limit=4000)
    note = f"{len(rows):,} NDW sensors reported a speed in the last minute; showing those within about 50 km."
    return collect(point(lon_, lat_, f"{kmh:.0f} km/h", name or "NDW road sensor",
                         url="https://www.ndw.nu/", color=speed_colour(kmh), **{"Speed (km/h)": kmh, "Vehicles an hour": flow,
                         "Travel bearing": bearing})
                   for lon_, lat_, bearing, kmh, flow, name in near), note
