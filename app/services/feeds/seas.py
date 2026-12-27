"""The oceans: Argo floats, ocean gliders at sea, wave and current forecasts near the map center, recent
marine species sightings, the world's ports, and the giant Antarctic icebergs.

Each loader reads one provider; the layer's refresh time in the catalog sets how long the server keeps
its answer, so a static table such as the port index is fetched about once a week for every viewer.
"""

import asyncio
import re
from datetime import UTC, datetime, timedelta

from app.services.feeds.datasets import column, iso, parse_time, read_text, table
from app.services.feeds.geo import collect, finite, json_data, point
from app.services.feeds.http import FeedError

# --- Argo floats ---------------------------------------------------------------------------------------------
ARGO_INDEX = "https://data-argo.ifremer.fr/ar_index_this_week_prof.txt"
ARGO_CENTERS = {"AO": "AOML (US)", "BO": "BODC (UK)", "CS": "CSIRO (Australia)", "HZ": "CSIO (China)", "IF": "Ifremer (France)",
                "IN": "INCOIS (India)", "JA": "JMA (Japan)", "KM": "KMA (Korea)", "KO": "KORDI (Korea)", "ME": "MEDS (Canada)", "NM": "NMDIS (China)"}
OCEANS = {"A": "Atlantic", "I": "Indian", "P": "Pacific"}


def argo_floats(text):
    """The newest profile of each float in Argo's weekly index (file,date,latitude,longitude,...)."""
    latest = {}
    for row in table(text):
        path = row.get("file") or ""
        match = re.search(r"/(\d{7})/", path)
        lat, lon = finite(row.get("latitude")), finite(row.get("longitude"))
        if not match or lat is None or lon is None or lat < -90 or lon < -180:
            continue
        when = str(row.get("date") or "")
        float_id = match.group(1)
        if float_id not in latest or when > latest[float_id]["date"]:
            latest[float_id] = {"date": when, "lat": lat, "lon": lon, "ocean": row.get("ocean"),
                                "institution": row.get("institution"), "type": row.get("profiler_type")}
    features = []
    for float_id, row in latest.items():
        moment = _argo_time(row["date"])
        features.append(point(row["lon"], row["lat"], f"Argo float {float_id}", f"Surfaced {iso(moment) or row['date']}",
            url=f"https://fleetmonitoring.euro-argo.eu/float/{float_id}", _tint="#ffd43b",
            **{"Float (WMO)": float_id, "Last profile (UTC)": iso(moment), "Ocean": OCEANS.get(row["ocean"], row["ocean"]),
               "Data center": ARGO_CENTERS.get(row["institution"], row["institution"])}))
    return collect(features)


def _argo_time(text):
    try:
        return datetime.strptime(text[:14], "%Y%m%d%H%M%S").replace(tzinfo=UTC)
    except ValueError:
        return None


async def argo(client, *_):
    features = await asyncio.to_thread(argo_floats, await read_text(client, ARGO_INDEX, max_bytes=40_000_000))
    return features, "Argo floats that surfaced this week, at their latest profile (Argo GDAC, Ifremer; free and open data)."


# --- Open-Meteo marine forecast near the map center ---------------------------------------------------------------
MARINE = "https://marine-api.open-meteo.com/v1/marine"
MARINE_FIELDS = "wave_height,wave_direction,wave_period,swell_wave_height,ocean_current_velocity,ocean_current_direction,sea_surface_temperature"


def marine_grid(lat, lon, step=1.0, size=7):
    half = size // 2
    points = []
    for row in range(-half, half + 1):
        for col in range(-half, half + 1):
            p_lat = round(lat + row * step, 2)
            p_lon = round(((lon + col * step + 180) % 360) - 180, 2)
            if -80 <= p_lat <= 80:
                points.append((p_lat, p_lon))
    return points


async def marine_forecast(client, lat, lon):
    grid = marine_grid(lat, lon)
    data = await json_data(client, MARINE, {"latitude": ",".join(str(p[0]) for p in grid), "longitude": ",".join(str(p[1]) for p in grid),
                                            "current": MARINE_FIELDS, "timezone": "UTC"})
    answers = data if isinstance(data, list) else [data]
    features = []
    for answer in answers:
        if not isinstance(answer, dict):
            continue
        current = answer.get("current") or {}
        height = finite(current.get("wave_height"))
        if height is None:
            continue  # land, or a sea the model does not cover
        direction = finite(current.get("wave_direction"))
        features.append(point(answer.get("longitude"), answer.get("latitude"), f"Waves {height:.1f} m",
            f"Period {finite(current.get('wave_period')) or 0:.0f} s · sea {finite(current.get('sea_surface_temperature')) or 0:.1f} °C",
            url="https://open-meteo.com/en/docs/marine-weather-api",
            _tint="#d0ebff" if height < 1 else "#74c0fc" if height < 2.5 else "#4263eb" if height < 4 else "#e03131",
            # Waves are reported by where they come from; the arrow shows where they travel.
            **{"Heading (°)": (direction + 180) % 360 if direction is not None else None, "Wave height (m)": height,
               "Wave from (°)": direction, "Wave period (s)": finite(current.get("wave_period")),
               "Swell height (m)": finite(current.get("swell_wave_height")), "Current (km/h)": finite(current.get("ocean_current_velocity")),
               "Current toward (°)": finite(current.get("ocean_current_direction")),
               "Sea temperature (°C)": finite(current.get("sea_surface_temperature")), "Forecast for (UTC)": current.get("time")}))
    return collect(features), "Current wave, swell, current and sea temperature forecasts on a 1° grid around the map center (Open-Meteo, CC BY 4.0; non-commercial use)."


# --- IOOS gliders ------------------------------------------------------------------------------------------------
GLIDER_DAC = "https://gliders.ioos.us/providers/api/deployment"
GLIDER_ERDDAP = "https://gliders.ioos.us/erddap/tabledap"


GLIDER_BUDGET = 8


async def _glider_position(client, name, gate):
    async with gate:  # outside the cache, so only a few refreshes are in flight; cached gliders pass straight through
        return await client.cached(("glider-fix", name), 1800, lambda: _glider_fix(client, name))


async def _glider_fix(client, name):
    params = f"time,latitude,longitude&time>={(datetime.now(UTC) - timedelta(days=3)):%Y-%m-%dT%H:%M:%SZ}&orderByMax(%22time%22)"
    data = await json_data(client, f"{GLIDER_ERDDAP}/{name}.json?{params}")
    rows = ((data or {}).get("table") or {}).get("rows") or []
    return rows[-1] if rows else []


async def _glider_deployments(client):
    data = await json_data(client, GLIDER_DAC, {"completed": "false", "limit": 200})
    deployments = data.get("results") if isinstance(data, dict) else data
    if not isinstance(deployments, list):
        raise FeedError("The glider data center did not return its deployments.")
    return [item for item in deployments if isinstance(item, dict) and not item.get("completed")
            and re.fullmatch(r"[\w-]{3,80}", str(item.get("name") or ""))][:80]


async def ocean_gliders(client, *_):
    # ERDDAP has no query across gliders, so each glider's latest fix is its own small request. Each is cached
    # on its own; the layer answers after a short wait with what is in (or each glider's last fix), and gliders
    # still loading on a cold start fill in by themselves while the browser asks again shortly.
    active = await client.cached(("glider-deployments",), 3600, lambda: _glider_deployments(client))
    gate = asyncio.Semaphore(8)  # a handful of small ERDDAP queries at a time, never a burst
    positions, complete = await client.gather_within(GLIDER_BUDGET, (_glider_position(client, item["name"], gate) for item in active))
    features = []
    missing = 0
    for item, position in zip(active, positions, strict=True):
        if position is None:
            position = client.peek(("glider-fix", item["name"]))
        if position is None:
            missing += 1
            continue
        if len(position) < 3:
            continue
        moment = parse_time(position[0])
        features.append(point(position[2], position[1], item["name"], f"Last fix {iso(moment) or position[0]}",
            url=f"https://gliders.ioos.us/map/?deployment={item['name']}", _tint="#3bc9db",
            **{"Operator": item.get("operator"), "Deployed": iso(parse_time(item.get("deployment_date"))), "Last fix (UTC)": iso(moment),
               "WMO id": item.get("wmo_id")}))
    note = "Underwater gliders now at sea, at their latest surfacing, from the US IOOS Glider Data Assembly Center."
    ask_again = None
    if missing and not complete:
        note += f" Still loading {missing} of {len(active)} gliders; they appear in a moment."
        ask_again = 20
    elif len(active) and not features:
        raise FeedError("No glider reported a position in the last three days.")
    return collect(features), note, ask_again


# --- OBIS marine species sightings ------------------------------------------------------------------------------------
OBIS = "https://api.obis.org/v3/occurrence"


async def marine_life(client, *_):
    since = (datetime.now(UTC) - timedelta(days=60)).strftime("%Y-%m-%d")
    data = await json_data(client, OBIS, {"startdate": since, "size": 500,
                                          "fields": "id,scientificName,vernacularName,decimalLatitude,decimalLongitude,eventDate,datasetName,depth"})
    rows = (data or {}).get("results")
    if not isinstance(rows, list):
        raise FeedError("OBIS did not return sightings.")
    features = []
    for row in rows:
        name = row.get("scientificName") or "Unidentified"
        identifier = str(row.get("id") or "")
        features.append(point(row.get("decimalLongitude"), row.get("decimalLatitude"), name,
            str(row.get("eventDate") or "")[:10], url="https://obis.org/" if not re.fullmatch(r"[\w-]+", identifier) else f"https://obis.org/occurrence/{identifier}",
            _tint="#63e6be", **{"Species": name, "Common name": row.get("vernacularName"), "Seen": str(row.get("eventDate") or "")[:19] or None,
                                "Depth (m)": finite(row.get("depth")), "Dataset": row.get("datasetName")}))
    return collect(features), "Up to 500 marine species records from the last 60 days, from OBIS (licences vary by dataset; see each record)."


# --- NGA World Port Index ----------------------------------------------------------------------------------------------
WPI = "https://msi.nga.mil/api/publications/download?key=16920959/SFH00000/UpdatedPub150.csv&type=download"
HARBOR_SIZES = {"L": "Large", "M": "Medium", "S": "Small", "V": "Very small"}


def ports(text):
    features = []
    for row in table(text):
        name = column(row, "Main Port Name", "Port Name")
        lat, lon = finite(column(row, "Latitude")), finite(column(row, "Longitude"))
        if not name or lat is None or lon is None:
            continue
        size = column(row, "Harbor Size")
        features.append(point(lon, lat, name, " · ".join(part for part in (HARBOR_SIZES.get(size, size), column(row, "Country Code")) if part),
            url="https://msi.nga.mil/Publications/WPI", _tint={"L": "#ffd43b", "M": "#ffe066"}.get(size, "#fff3bf"),
            **{"Harbor size": HARBOR_SIZES.get(size, size), "Harbor type": column(row, "Harbor Type"),
               "Channel depth (m)": finite(column(row, "Channel Depth (m)")), "Anchorage depth (m)": finite(column(row, "Anchorage Depth (m)")),
               "Max vessel length (m)": finite(column(row, "Maximum Vessel Length (m)")), "Port number": column(row, "World Port Index Number")}))
    return collect(features)


async def world_ports(client, *_):
    features = await asyncio.to_thread(ports, await read_text(client, WPI, max_bytes=30_000_000, timeout=60))  # msi.nga.mil is slow to start
    if not features:
        raise FeedError("The World Port Index file had no ports in it.")
    return features, "About 3,800 ports from the World Port Index (NGA Pub. 150; US government)."


# --- US National Ice Center: Antarctic icebergs ---------------------------------------------------------------------------
ICEBERGS = "https://usicecenter.gov/File/DownloadCurrent?pId=134"


def coordinate(text, positive="NE"):
    """A latitude or longitude from "66.5", "-66.5", "66 30S" or "6630S"-style text."""
    raw = str(text or "").strip().upper()
    if not raw:
        return None
    sign = -1 if raw[-1:] in {"S", "W"} or raw.startswith("-") else 1
    digits = re.findall(r"\d+(?:\.\d+)?", raw)
    if not digits:
        return None
    if len(digits) == 1:
        value = float(digits[0])
        if value > 180 and "." not in digits[0] and len(digits[0]) >= 4:  # 6630 → 66°30'
            value = int(digits[0][:-2]) + int(digits[0][-2:]) / 60
    else:
        value = float(digits[0]) + float(digits[1]) / 60
    return sign * value


def icebergs_from(text):
    features = []
    for row in table(text):
        name = column(row, "Iceberg", "Name")
        lat = coordinate(column(row, "Latitude", "Lat"))
        lon = coordinate(column(row, "Longitude", "Lon"))
        if not name or lat is None or lon is None:
            continue
        length, width = finite(column(row, "Length (NM)", "Length")), finite(column(row, "Width (NM)", "Width"))
        features.append(point(lon, lat, f"Iceberg {name}", f"{length or '?'} × {width or '?'} nautical miles",
            url="https://usicecenter.gov/Products/AntarcIcebergs", _tint="#e3fafc",
            **{"Length (nmi)": length, "Width (nmi)": width, "Last update": column(row, "Last Update", "Updated", "Date"),
               "Remarks": column(row, "Remarks")}))
    return collect(features)


async def icebergs(client, *_):
    features = icebergs_from(await read_text(client, ICEBERGS))
    if not features:
        raise FeedError("The National Ice Center file listed no icebergs.")
    return features, "Named Antarctic icebergs tracked by the US National Ice Center (weekly; free to use and share)."

