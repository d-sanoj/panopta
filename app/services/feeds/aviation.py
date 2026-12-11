import asyncio
from asyncio import gather
import math
from datetime import UTC, datetime
import json
import logging
import os
from pathlib import Path
import re
from time import time

import httpx
from sgp4.api import Satrec, WGS72, jday

from app.services.feeds import orbits, route_table, satcat
from app.services.feeds.geo import collect, json_data, point, safe_link
from app.services import aircraft_types, flight_history
from app.services.feeds.http import FeedError


logger = logging.getLogger(__name__)

# extended=1 adds each aircraft's ADS-B emitter category (index 17) at no extra credit cost: the only
# hint the worldwide snapshot gives of what an aircraft is, helicopters (rotorcraft) included.
OPENSKY_URL = "https://opensky-network.org/api/states/all?extended=1"
# OpenSky's category numbers as the emitter categories adsb.lol sends (DO-260B sets A, B and C).
OPENSKY_CATEGORY = {2: "A1", 3: "A2", 4: "A3", 5: "A4", 6: "A5", 7: "A6", 8: "A7", 9: "B1", 10: "B2", 11: "B3",
                    12: "B4", 14: "B6", 15: "B7", 16: "C1", 17: "C2", 18: "C3", 19: "C4", 20: "C5"}
OPENSKY_TOKEN_URL = "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token"
OPENSKY_CLIENT_ID = os.environ.get("OPENSKY_CLIENT_ID", "").strip()
OPENSKY_CLIENT_SECRET = os.environ.get("OPENSKY_CLIENT_SECRET", "").strip()
# Anonymous OpenSky allows 400 credits a day and a worldwide call costs 4: about 100 calls. A free account
# gets 4,000. Without a known balance the refresh is one per 20 minutes anonymously, 90 s with an account;
# once OpenSky reports the balance (X-Rate-Limit-Remaining), the rest of the day's calls are spread evenly
# until the midnight UTC reset (credit governor after God's Eye View's server/providers/aircraft/opensky.js).
OPENSKY_ANON_TTL = 1200
OPENSKY_ACCOUNT_TTL = 90
OPENSKY_MIN_TTL = {False: 120, True: 30}
OPENSKY_CREDITS_PER_CALL = 4
OPENSKY_CACHE = Path(__file__).resolve().parents[3] / ".cache" / "opensky-states.json"
MAX_REPORT_AGE = 1800
REGIONAL_NM = 250  # the live ring around the map center: adsb.lol's and adsb.fi's largest radius

_opensky_token = {"value": None, "expires": 0.0}
# What the last calls taught: the reported balance, a 429 cooldown, and the last answer (for the layer note).
_opensky = {"remaining": None, "cooldown_until": 0.0, "last_ok": None, "last_error": None}
_opensky_auth_failed_at = 0.0


def opensky_account_active():
    """True when account credentials are set and have not just been rejected."""
    return bool(OPENSKY_CLIENT_ID and OPENSKY_CLIENT_SECRET) and time() - _opensky_auth_failed_at > 3600


def opensky_ttl(now=None):
    """Seconds between worldwide refreshes: the day's remaining credits spread to the UTC reset."""
    account = opensky_account_active()
    remaining = _opensky["remaining"]
    if remaining is None:
        return OPENSKY_ACCOUNT_TTL if account else OPENSKY_ANON_TTL
    now = time() if now is None else now
    until_reset = 86400 - now % 86400
    calls = max(1, remaining // OPENSKY_CREDITS_PER_CALL - 2)  # two calls kept in hand
    return round(min(OPENSKY_ANON_TTL, max(OPENSKY_MIN_TTL[account], until_reset / calls)))


def opensky_cooldown(response, now=None):
    """Seconds to wait after a 429: OpenSky's retry-after, bounded to 30 s .. 30 min (2 min without it)."""
    try:
        wait = float(response.headers.get("x-rate-limit-retry-after-seconds") or "nan")
    except ValueError:
        wait = float("nan")
    return min(1800.0, max(30.0, wait if math.isfinite(wait) else 120.0))


async def opensky_headers(client, renew=False):
    """Bearer header from the OAuth2 client-credentials flow, or None to call anonymously."""
    global _opensky_auth_failed_at
    if not opensky_account_active():
        return None
    if renew or not _opensky_token["value"] or time() > _opensky_token["expires"] - 60:
        try:
            response = await client.http.post(OPENSKY_TOKEN_URL, timeout=30, data={
                "grant_type": "client_credentials",
                "client_id": OPENSKY_CLIENT_ID,
                "client_secret": OPENSKY_CLIENT_SECRET,
            })
            response.raise_for_status()
            payload = response.json()
            _opensky_token["value"] = payload["access_token"]
            _opensky_token["expires"] = time() + float(payload.get("expires_in") or 1800)
        except (httpx.HTTPError, ValueError, KeyError):
            # Wrong or revoked credentials: fall back to anonymous (and its slower refresh) for an hour.
            _opensky_auth_failed_at = time()
            logger.warning("OpenSky sign-in failed; using anonymous access for the next hour.")
            return None
    return {"Authorization": f"Bearer {_opensky_token['value']}"}


async def opensky_states(client):
    """Worldwide state vectors, kept on disk so restarts do not spend the daily allowance."""
    ttl = opensky_ttl()
    try:
        cached = json.loads(OPENSKY_CACHE.read_text())
        if time() - cached["saved"] < ttl:
            return cached["states"]
    except (OSError, ValueError, KeyError):
        cached = None

    async def fetch(headers):
        # One retry when an attempt times out or the connection drops (the snapshot normally takes ~1.5 s).
        for attempt in (1, 2):
            try:
                async with client.http.stream("GET", OPENSKY_URL, headers=headers, timeout=httpx.Timeout(25, connect=6)) as response:
                    if response.status_code == 429:
                        _opensky["cooldown_until"] = time() + opensky_cooldown(response)
                        raise FeedError("OpenSky is rate limiting this server; worldwide positions resume after its cooldown.")
                    response.raise_for_status()
                    body = bytearray()
                    async for chunk in response.aiter_bytes():
                        body.extend(chunk)
                        if len(body) > 40_000_000:
                            raise FeedError("OpenSky's answer exceeded its size limit.")
                    remaining = response.headers.get("x-rate-limit-remaining")
                    if remaining and remaining.isdigit():
                        _opensky["remaining"] = int(remaining)
                    return bytes(body)
            except (httpx.TimeoutException, httpx.TransportError):
                if attempt == 2:
                    raise

    async def load():
        headers = await opensky_headers(client)
        try:
            body = await fetch(headers)
        except httpx.HTTPStatusError as error:
            if error.response.status_code != 401 or not headers:
                raise
            # Token expired early: get a new one and try once more.
            body = await fetch(await opensky_headers(client, renew=True))
        payload = json.loads(body)
        states = [row for row in payload.get("states") or [] if isinstance(row, list) and len(row) >= 11]
        OPENSKY_CACHE.parent.mkdir(parents=True, exist_ok=True)
        OPENSKY_CACHE.write_text(json.dumps({"saved": time(), "states": states}))
        _opensky.update(last_ok=time(), last_error=None)
        return states

    if time() < _opensky["cooldown_until"] and cached:
        return cached["states"]
    try:
        return await client.cached(("opensky-states",), ttl, load)
    except (FeedError, httpx.HTTPError, ValueError) as error:
        _opensky["last_error"] = time()
        logger.warning("OpenSky worldwide refresh failed (%s); keeping the last snapshot.", type(error).__name__)
        if cached:
            return cached["states"]
        raise


def estimated_aircraft(row, now):
    """An OpenSky report moved forward along its track to the current time."""
    address = str(row[0] or "").strip().lower()
    lon, lat, reported = row[5], row[6], row[3]
    if row[8] or lon is None or lat is None or not reported or len(address) != 6:
        return None
    age = now - reported
    if age > MAX_REPORT_AGE:
        return None
    speed, track = row[9], row[10]
    if speed and track is not None and age > 0:
        distance = speed * age  # meters
        bearing = math.radians(track)
        lat = lat + math.degrees(distance * math.cos(bearing) / 6_371_000)
        lon = lon + math.degrees(distance * math.sin(bearing) / (6_371_000 * max(0.05, math.cos(math.radians(lat)))))
        lon = (lon + 180) % 360 - 180
        lat = max(-89.9, min(89.9, lat))
    call_sign = str(row[1] or "").strip()
    altitude = row[7] if row[7] is not None else row[13] if len(row) > 13 else None
    category = OPENSKY_CATEGORY.get(row[17]) if len(row) > 17 and isinstance(row[17], int) else None
    typed = aircraft_types.known(address) or {}
    return point(
        lon, lat, call_sign or address.upper(), f"{typed.get('name') or row[2] or 'Aircraft'} · worldwide estimate",
        **{
            "ICAO address": address,
            "Registration": typed.get("registration"),
            "Type": typed.get("type"),
            "Category": category,
            "Barometric altitude (ft)": round(altitude * 3.28084) if altitude is not None else None,
            "Ground speed (kt)": round(speed * 1.94384) if speed is not None else None,
            "Track (°)": round(track) if track is not None else None,
            "Vertical rate (ft/min)": round(row[11] * 196.85) if len(row) > 11 and row[11] is not None else None,
            "Position": f"estimated from an OpenSky report {round(age / 60)} min ago",
        },
    )


# Flight history: what the live feeds bring in is also recorded (flight_history.py), without extra
# requests. The worldwide snapshot is stored once per new snapshot, not once per page refresh.
_recorded = {"snapshot": None}


def _remember(rows):
    async def store():
        try:
            await flight_history.record(rows)
        except Exception as error:  # recording must never break the live feed
            logging.getLogger(__name__).warning("Flight history could not be stored: %s", error)
    if rows:
        asyncio.get_running_loop().create_task(store())


async def regional_rows(client, lat, lon, nm=REGIONAL_NM):
    """adsb.lol aircraft rows around a point, adsb.fi when adsb.lol does not answer."""
    try:
        payload = await json_data(client, f"https://api.adsb.lol/v2/lat/{lat}/lon/{lon}/dist/{nm}")
    except Exception:
        payload = await json_data(client, f"https://opendata.adsb.fi/api/v2/lat/{lat}/lon/{lon}/dist/{nm}")
    rows = payload.get("ac", payload.get("aircraft")) if isinstance(payload, dict) else None
    if not isinstance(rows, list):
        raise FeedError("The aircraft service sent no aircraft list.")
    return rows


async def flights(client, lat, lon):
    """Every airborne aircraft OpenSky tracks, plus live adsb.lol positions around the map center."""
    url = f"https://api.adsb.lol/v2/lat/{lat}/lon/{lon}/dist/{REGIONAL_NM}"
    worldwide, regional = await gather(opensky_states(client), json_data(client, url), return_exceptions=True)
    regional_source = "adsb.lol"
    if not isinstance(regional, dict):
        # adsb.lol is down or slow: the adsb.fi community network publishes the same format (max 250 nm).
        try:
            regional = await json_data(client, f"https://opendata.adsb.fi/api/v2/lat/{lat}/lon/{lon}/dist/{REGIONAL_NM}")
            regional_source = "adsb.fi"
        except Exception as error:
            regional = error
    features = {}
    notes = []
    if isinstance(worldwide, list):
        if worldwide is not _recorded["snapshot"]:
            _recorded["snapshot"] = worldwide
            _remember(flight_history.rows_from_opensky(worldwide))
        now = time()
        for row in worldwide:
            feature = estimated_aircraft(row, now)
            if feature:
                features[feature.properties["ICAO address"]] = feature
        if features:
            minutes = max(1, round(opensky_ttl(now) / 60))
            cadence = f"about every {minutes} min ({'OpenSky account' if opensky_account_active() else 'anonymous OpenSky'})"
            notes.append(f"Worldwide positions are OpenSky reports refreshed {cadence}, moved forward along each track")
        else:
            # Every report in the last snapshot is too old to move forward honestly: say so instead of a bare 0.
            since = datetime.fromtimestamp(_opensky["last_ok"], UTC).strftime("%H:%M UTC") if _opensky["last_ok"] else None
            notes.append("worldwide positions are unavailable right now (OpenSky has not answered"
                         + (f" since {since}" if since else "") + ")")
    elif worldwide is not None:
        notes.append("worldwide positions are unavailable right now (OpenSky did not answer)")
    rows = regional.get("ac", regional.get("aircraft")) if isinstance(regional, dict) else None
    if isinstance(rows, list):
        _remember(flight_history.rows_from_adsb(rows, time(), regional_source))
        aircraft_types.remember_rows(rows)
        for row in rows[:900]:
            feature = aircraft(row)
            if feature:
                features[feature.properties["ICAO address"]] = feature
        notes.append(f"live {regional_source} positions within {REGIONAL_NM} nautical miles of the map center")
    if not features and not notes:
        raise FeedError("Aircraft data was missing.")
    if not isinstance(rows, list):
        notes.append("live positions near the map center are unavailable right now")
    if await add_routes(client, features.values()):
        notes.append(f"routes from {route_table.SOURCE}")
    note = "; ".join(notes)
    return collect(features.values()), note[:1].upper() + note[1:] + "."


CALL_SIGN = re.compile(r"^[A-Z]{3}[0-9][A-Z0-9]{0,4}$")


async def add_routes(client, features):
    """Attach origin and destination airports to every airline flight with a plausible published route."""
    by_sign = {}
    for feature in features:
        sign = str(feature.properties.get("title") or "").strip().upper()
        if CALL_SIGN.match(sign):
            by_sign.setdefault(sign, []).append(feature)
    routes = await route_table.lookup(client, by_sign)
    added = 0
    for sign, (origin, destination) in routes.items():
        for feature in by_sign.get(sign, []):
            lon, lat = feature.geometry["coordinates"][:2]
            if not route_table.plausible(origin, destination, lat, lon):
                continue
            feature.properties.update({
                "From": f"{origin['code']} · {origin['place']}".strip(" ·"),
                "To": f"{destination['code']} · {destination['place']}".strip(" ·"),
                "_from_lon": origin["lon"], "_from_lat": origin["lat"], "_from_code": origin["code"],
                "_to_lon": destination["lon"], "_to_lat": destination["lat"], "_to_code": destination["code"],
            })
            added += 1
    return added


def aircraft(row):
    address = str(row.get("hex") or "").strip().lower()
    if len(address) != 6 or any(char not in "0123456789abcdef" for char in address):
        return None
    call_sign = str(row.get("flight") or "").strip()
    return point(
        row.get("lon"), row.get("lat"), call_sign or row.get("r") or address.upper(),
        row.get("desc") or row.get("t") or "Aircraft report",
        **{
            "ICAO address": address,
            "Registration": row.get("r"),
            "Type": row.get("t"),
            "Category": row.get("category"),
            "Barometric altitude (ft)": row.get("alt_baro"),
            "Ground speed (kt)": row.get("gs"),
            "Track (°)": row.get("track"),
            "Vertical rate (ft/min)": row.get("baro_rate", row.get("geom_rate")),
            "Seconds since position": row.get("seen_pos"),
        },
    )


AIRCRAFT_QUERY = re.compile(r"^[A-Z0-9-]{2,10}$")


async def find_aircraft(client, query):
    """Aircraft anywhere by ICAO address (6 hex digits), call sign or registration, from adsb.lol.

    A query can be several of these at once (a short hex string is also a plausible call sign), so the
    lookups that fit run together; the first answer with aircraft wins, hex before call sign before
    registration.
    """
    text = str(query or "").strip().upper().replace(" ", "")
    if not AIRCRAFT_QUERY.match(text):
        raise FeedError("Give a call sign (UAL123), a registration (N123AB) or a 6-digit ICAO address.")
    lookups = []
    if re.fullmatch(r"[0-9A-F]{6}", text):
        lookups.append(("hex", text.lower()))
    if "-" not in text:
        lookups.append(("callsign", text))
    lookups.append(("reg", text))
    answers = await gather(*(json_data(client, f"https://api.adsb.lol/v2/{kind}/{value}") for kind, value in lookups),
                           return_exceptions=True)
    failures = 0
    for answer in answers:
        if isinstance(answer, Exception):
            failures += 1
            continue
        rows = answer.get("ac") if isinstance(answer, dict) else None
        features = [feature for row in rows or [] if isinstance(row, dict) and (feature := aircraft(row))]
        if features:
            return collect(features)
    if failures == len(answers):
        raise FeedError("adsb.lol did not answer; try again in a minute.")
    return collect([])


async def aircraft_details(client, address):
    """Registry details of one aircraft from adsbdb. Its photo is asked of Planespotters by the browser
    (planespotters.js): Planespotters refuses server requests that name no contact address."""
    try:
        info = await json_data(client, f"https://api.adsbdb.com/v0/aircraft/{address}")
    except httpx.HTTPStatusError as error:
        if error.response.status_code != 404:
            raise FeedError("adsbdb did not answer; try again in a minute.") from error
        info = None
    except (httpx.HTTPError, ValueError) as error:
        raise FeedError("adsbdb did not answer; try again in a minute.") from error
    response = info.get("response") if isinstance(info, dict) else None
    aircraft_info = response.get("aircraft") if isinstance(response, dict) else None
    aircraft_types.remember_details(address, aircraft_info if isinstance(aircraft_info, dict) else None)
    return {
        "type_code": (aircraft_info or {}).get("icao_type") if isinstance(aircraft_info, dict) else None,
        "details": {
            key.replace("_", " ").capitalize(): aircraft_info[key]
            for key in ("manufacturer", "type", "registration", "registered_owner", "registered_owner_country_name")
            if isinstance(aircraft_info, dict) and aircraft_info.get(key)
        },
    }


async def satellites(client, *_):
    async def read_elements():
        rows = []
        for group in ("stations", "visual"):
            url = f"https://celestrak.org/NORAD/elements/gp.php?GROUP={group}&FORMAT=TLE"
            try:
                lines = [line.strip() for line in (await client.read(url)).decode("ascii", "replace").splitlines() if line.strip()]
            except httpx.HTTPError:
                continue
            for index in range(len(lines) - 2):
                name, line1, line2 = lines[index:index + 3]
                if line1.startswith("1 ") and line2.startswith("2 "):
                    rows.append((name, line1, line2))
        if not rows:
            raise FeedError("CelesTrak did not return orbital elements.")
        return rows

    # Cache elements independently of the 15-second position refresh.
    elements = await client.cached(("satellite-elements",), 7200, read_elements)
    # Shared with the world clock's positions at other times (orbits.positions_at).
    from app.services.feeds import orbits
    for name, line1, line2 in elements:
        orbits.ELEMENTS.setdefault(int(line2[2:7]), (name, line1, line2))
    sizes = await satcat.table(client)

    now = datetime.now(UTC)
    jd, fraction = jday(now.year, now.month, now.day, now.hour, now.minute, now.second + now.microsecond / 1e6)
    delta = jd - 2451545.0 + fraction
    days = delta / 36525
    sidereal = math.radians((280.46061837 + 360.98564736629 * delta + 0.000387933 * days**2 - days**3 / 38710000) % 360)
    result = {}
    for name, line1, line2 in elements:
        try:
            model = Satrec.twoline2rv(line1, line2, WGS72)
            error, (x, y, z), velocity = model.sgp4(jd, fraction)
        except (ValueError, RuntimeError):
            continue
        if error:
            continue
        r = math.hypot(x, y)
        longitude = (math.degrees(math.atan2(y, x) - sidereal) + 180) % 360 - 180
        lat = math.atan2(z, r)
        for _ in range(5):
            curvature = 6378.137 / math.sqrt(1 - 0.00669438 * math.sin(lat)**2)
            lat = math.atan2(z + curvature * 0.00669438 * math.sin(lat), r)
        altitude = math.hypot(r, z) - math.hypot(curvature * math.cos(lat), curvature * (1 - 0.00669438) * math.sin(lat))
        result[model.satnum] = point(
            longitude, math.degrees(lat), name, "Position predicted from orbital elements",
            url=f"https://celestrak.org/satcat/table-satcat.php?CATNR={model.satnum}",
            **{"NORAD ID": model.satnum, "Altitude (km)": round(altitude, 1), "Position time": now.isoformat(),
               **orbits.ahead(model, now), **satcat.fields(model.satnum, name, sizes)},
        )
    return collect(result.values()), "CelesTrak stations and visually bright satellites. Dots are calculated subpoints."


async def iss(client, *_):
    rows, _note = await satellites(client)
    result = []
    for item in rows:
        if item.properties.get("NORAD ID") == 25544:
            item.properties.update({
                "title": "International Space Station",
                "subtitle": "Predicted ISS subpoint · NASA live video",
                "url": "https://www.youtube.com/watch?v=ROboUHfPUrU",
                "YouTube": "ROboUHfPUrU",
            })
            result.append(item)
    return result, "Predicted from CelesTrak; the card links to the NASA live camera."


async def aircraft_track(client, address):
    """The flight's path so far from OpenSky: [[unix time, lon, lat, barometric altitude m, heading]]."""
    payload = await json_data(client, f"https://opensky-network.org/api/tracks/all?icao24={address}&time=0")
    path = payload.get("path") if isinstance(payload, dict) else None
    if not isinstance(path, list):
        raise FeedError("No track for this aircraft.")
    points = [
        [row[0], row[2], row[1], row[3], row[4]]
        for row in path
        if isinstance(row, list) and len(row) >= 5 and row[1] is not None and row[2] is not None
    ]
    return {"callsign": str(payload.get("callsign") or "").strip(), "start": payload.get("startTime"), "path": points}
