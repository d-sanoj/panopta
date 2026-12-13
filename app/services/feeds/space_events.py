"""Events from space placed over the globe: fireballs, meteor trajectories, the Moon, whole-Earth photos,
solar storms, neutrino alerts, the wandering magnetic poles and the volunteer stations listening to
satellites.

Sky events have no place on the ground, so each is drawn where it was straight overhead at the time (a
fireball keeps its own ground point, a meteor its measured 3D path). The descriptions say so.
"""

import asyncio
import re
from datetime import UTC, datetime, timedelta
from html import unescape

from app.services.feeds.datasets import iso, overhead, parse_time, read_text, subsolar, switched_on
from app.services.feeds.geo import collect, finite, json_data, point, safe_link, shape
from app.services.feeds.http import FeedError

# Avoid the property name "Altitude (km)": the orbit renderer claims any layer whose features carry it.

# --- NASA CNEOS fireballs -------------------------------------------------------------------------------------
FIREBALLS = "https://ssd-api.jpl.nasa.gov/fireball.api"
_jpl_slot = asyncio.Lock()


async def read_jpl(client, url, params):
    # JPL asks clients to submit only one request at a time across its SSD APIs.
    async with _jpl_slot:
        return await json_data(client, url, params)


def jpl_rows(data):
    """JPL SSD answers as {fields: [...], data: [[...], ...]}: rows as dicts keyed by field name."""
    fields = data.get("fields") if isinstance(data, dict) else None
    if not isinstance(fields, list):
        raise FeedError("The JPL service did not return a table.")
    return [dict(zip(fields, row, strict=False)) for row in data.get("data") or [] if isinstance(row, list)]


async def fireballs(client, *_):
    since = (datetime.now(UTC) - timedelta(days=3 * 365)).strftime("%Y-%m-%d")
    rows = jpl_rows(await read_jpl(client, FIREBALLS, {"date-min": since, "req-loc": "true", "sort": "-date"}))
    features = []
    for row in rows:
        lat, lon = finite(row.get("lat")), finite(row.get("lon"))
        if lat is None or lon is None:
            continue
        lat = -lat if str(row.get("lat-dir") or "N").upper() == "S" else lat
        lon = -lon if str(row.get("lon-dir") or "E").upper() == "W" else lon
        energy = finite(row.get("impact-e"))
        features.append(point(lon, lat, f"Fireball {row.get('date', '')[:10]}", f"{energy:g} kt" if energy is not None else "",
            url="https://cneos.jpl.nasa.gov/fireballs/", _tint="#ffb347" if (energy or 0) < 1 else "#ff5f3d",
            **{"Peak brightness (UTC)": row.get("date"), "Impact energy (kt TNT)": energy,
               "Radiated energy (10¹⁰ J)": finite(row.get("energy")), "Height of peak (km)": finite(row.get("alt")),
               "Speed (km/s)": finite(row.get("vel"))}))
    return collect(features), "Bright fireballs and bolides detected by US government sensors over the last three years (NASA CNEOS)."


# --- Global Meteor Network trajectories ---------------------------------------------------------------------
GMN = "https://globalmeteornetwork.org/data/traj_summary_data/daily/traj_summary_yesterday.txt"


def gmn_columns(header_lines):
    """GMN's summary has one or two '#' header rows of ';'-separated names. Find the columns we need by name."""
    wanted = {"latbeg": "LatBeg", "lonbeg": "LonBeg", "htbeg": "HtBeg", "latend": "LatEnd", "lonend": "LonEnd", "htend": "HtEnd",
              "begin": "Beginning", "iau": "IAU", "peak": "Peak", "vgeo": "Vgeo", "vinit": "Vinit", "id": "Unique"}
    for line in header_lines:
        names = [part.strip().lower() for part in line.lstrip("#").split(";")]
        if not any(name.startswith("latbeg") for name in names):
            continue
        found = {}
        for key, prefix in wanted.items():
            for index, name in enumerate(names):
                if name.startswith(prefix.lower()) and key not in found:
                    found[key] = index
        # Two IAU columns (number then code): keep the code, the one after the number.
        iau = [index for index, name in enumerate(names) if name.startswith("iau")]
        if len(iau) > 1:
            found["iau"] = iau[1]
        return found
    raise FeedError("The meteor summary has no recognisable header.")


def gmn_trajectories(text, limit=2500, *, sample=False):
    lines = text.splitlines()
    columns = gmn_columns([line for line in lines if line.startswith("#")])
    features = []
    if sample:
        lines = [line for line in lines if line.strip() and not line.startswith("#")]
        lines = lines[::max(1, (len(lines) + limit - 1) // limit)]
    for line in lines:
        if line.startswith("#") or not line.strip():
            continue
        cells = [cell.strip() for cell in line.split(";")]

        def value(key, cells=cells):
            index = columns.get(key)
            return cells[index] if index is not None and index < len(cells) else None

        begin = [finite(value("lonbeg")), finite(value("latbeg")), finite(value("htbeg"))]
        end = [finite(value("lonend")), finite(value("latend")), finite(value("htend"))]
        if None in begin or None in end:
            continue
        shower = value("iau") or ""
        shower = "" if shower in {"...", "-1", "0"} else shower
        features.append(shape({"type": "LineString", "coordinates": [
            [round(begin[0], 4), round(begin[1], 4), round(begin[2] * 1000)], [round(end[0], 4), round(end[1], 4), round(end[2] * 1000)]]},
            f"Meteor {shower}".strip() if shower else "Sporadic meteor", value("begin") or "",
            url="https://globalmeteornetwork.org/data/", _tint="#9ad8ff" if not shower else "#ffd8a8",
            **{"Shower": shower or "Sporadic", "Began (UTC)": value("begin"), "Start height (km)": begin[2], "End height (km)": end[2],
               "Speed (km/s)": finite(value("vgeo")) or finite(value("vinit")), "Peak magnitude": finite(value("peak"))}))
        if len(features) >= limit:
            break
    return collect(features)


async def meteors(client, *_):
    text = await read_text(client, GMN, max_bytes=30_000_000)
    return await asyncio.to_thread(gmn_trajectories, text), "Yesterday's meteor trajectories measured by the Global Meteor Network's cameras, drawn at their true height (CC BY 4.0)."


# --- SatNOGS ground stations ---------------------------------------------------------------------------------
SATNOGS = "https://network.satnogs.org/api/stations/"


async def satnogs_stations(client, *_):
    data = await json_data(client, SATNOGS)
    rows = data.get("results") if isinstance(data, dict) else data
    if not isinstance(rows, list):
        raise FeedError("SatNOGS did not return a list of stations.")
    features = []
    for row in rows:
        status = str(row.get("status") or "")
        if status.lower() == "offline":
            continue
        bands = sorted({str(antenna.get("band")) for antenna in row.get("antenna") or [] if isinstance(antenna, dict) and antenna.get("band")})
        identifier = finite(row.get("id"))
        features.append(point(row.get("lng"), row.get("lat"), row.get("name") or "Station", f"{status} · {', '.join(bands)}".strip(" ·"),
            url=f"https://network.satnogs.org/stations/{int(identifier)}/" if identifier else "https://network.satnogs.org/",
            _tint="#69db7c" if status.lower() == "online" else "#ffd43b",
            **{"Status": status, "Bands": ", ".join(bands) or None, "Observations": finite(row.get("observations")),
               "Grid square": row.get("qthlocator"), "Last seen": iso(parse_time(row.get("last_seen")))}))
    return collect(features), "Volunteer SatNOGS stations that are online or testing (CC BY-SA 4.0)."


# --- NASA EPIC: the whole sunlit Earth from DSCOVR -----------------------------------------------------------------
EPIC = "https://epic.gsfc.nasa.gov"


async def earth_photos(client, *_):
    rows = await json_data(client, f"{EPIC}/api/natural")
    if not isinstance(rows, list):
        raise FeedError("NASA EPIC did not return a list of images.")
    features = []
    for row in rows:
        moment = parse_time(row.get("date"))
        image = str(row.get("image") or "")
        if not moment or not re.fullmatch(r"[\w.-]+", image):
            continue
        centre = row.get("centroid_coordinates") or {}
        folder = f"{EPIC}/archive/natural/{moment:%Y/%m/%d}"
        features.append(point(centre.get("lon"), centre.get("lat"), f"Earth from DSCOVR, {moment:%H:%M} UTC",
            "The spacecraft looked straight down on this point", url=f"{folder}/png/{image}.png", photo=f"{folder}/thumbs/{image}.jpg",
            _tint="#91a7ff", **{"Taken (UTC)": iso(moment), "Caption": str(row.get("caption") or "")[:300] or None}))
    return collect(features), "Today's full-disk photos of Earth from NASA's EPIC camera, 1.5 million km away, at the point below the spacecraft."


# --- NASA Dial-A-Moon -------------------------------------------------------------------------------------------
DIAL_A_MOON = "https://svs.gsfc.nasa.gov/api/dialamoon"


async def moon(client, *_):
    now = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    data = await json_data(client, f"{DIAL_A_MOON}/{now:%Y-%m-%dT%H:%M}")
    if not isinstance(data, dict):
        raise FeedError("Dial-A-Moon did not answer with the Moon's data.")
    ra = finite(data.get("j2000_ra"))
    dec = finite(data.get("j2000_dec"))
    if ra is None or dec is None:
        raise FeedError("Dial-A-Moon did not give the Moon's position.")
    # Dial-A-Moon gives right ascension in hours.
    lon, lat = overhead(ra * 15 if ra <= 24 else ra, dec, now)
    image = data.get("image") if isinstance(data.get("image"), dict) else {}
    phase = finite(data.get("phase"))
    feature = point(lon, lat, "The Moon is overhead here", f"{phase:.0f}% lit" if phase is not None else "",
        url="https://svs.gsfc.nasa.gov/gallery/moonphase/", photo=safe_link(image.get("url")), _tint="#f1f3f5",
        **{"Lit (%)": phase, "Age (days)": finite(data.get("age")), "Distance (km)": finite(data.get("distance")),
           "Apparent size (arcsec)": finite(data.get("diameter")), "At (UTC)": iso(now)})
    return collect([feature]), "Where the Moon is straight overhead this hour, with NASA's rendering of its phase (public domain)."


# --- Solar storms: NASA DONKI ---------------------------------------------------------------------------------------
DONKI_HOSTS = ("https://ccmc.gsfc.nasa.gov/DONKI/WS/get", "https://kauai.ccmc.gsfc.nasa.gov/DONKI/WS/get")
FLARE_COLORS = {"X": "#ff3b30", "M": "#ff9f0a", "C": "#ffd60a", "B": "#a5d8ff", "A": "#a5d8ff"}


async def _donki(client, kind, start, end):
    last = None
    for host in DONKI_HOSTS:  # the address checked when this was built first, the CCMC mirror as a fallback
        try:
            data = await json_data(client, f"{host}/{kind}", {"startDate": start, "endDate": end})
            if isinstance(data, list):
                return data
            if data in (None, "", {}):
                return []
            last = FeedError("DONKI did not return a list.")
        except Exception as error:  # noqa: BLE001 - try the mirror before giving up
            last = error
    raise last or FeedError("DONKI is not answering.")


async def solar_storms(client, *_):
    end = datetime.now(UTC).date()
    start = end - timedelta(days=30)
    results = await asyncio.gather(*(_donki(client, kind, start.isoformat(), end.isoformat()) for kind in ("FLR", "CME", "GST")),
                                   return_exceptions=True)
    if all(isinstance(result, Exception) for result in results):
        raise FeedError("NASA DONKI is not answering.")
    flares, cmes, storms = ([] if isinstance(result, Exception) else result for result in results)
    features = []
    for item in flares:
        moment = parse_time(item.get("peakTime") or item.get("beginTime"))
        if not moment:
            continue
        lon, lat = subsolar(moment)
        cls = str(item.get("classType") or "")
        features.append(point(lon, lat, f"{cls or 'Solar'} flare", f"{iso(moment)} · Sun overhead here",
            url=safe_link(item.get("link")) or "https://kauai.ccmc.gsfc.nasa.gov/DONKI/", _tint=FLARE_COLORS.get(cls[:1], "#ffd60a"),
            **{"Kind": "Solar flare", "Class": cls or None, "Peak (UTC)": iso(moment), "Spot on the Sun": item.get("sourceLocation"),
               "Active region": finite(item.get("activeRegionNum"))}))
    for item in cmes:
        moment = parse_time(item.get("startTime"))
        if not moment:
            continue
        lon, lat = subsolar(moment)
        analyses = [entry for entry in item.get("cmeAnalyses") or [] if isinstance(entry, dict)]
        best = next((entry for entry in analyses if entry.get("isMostAccurate")), analyses[0] if analyses else {})
        speed = finite(best.get("speed"))
        features.append(point(lon, lat, "Coronal mass ejection", f"{iso(moment)}{f' · {speed:,.0f} km/s' if speed else ''}",
            url=safe_link(item.get("link")) or "https://kauai.ccmc.gsfc.nasa.gov/DONKI/", _tint="#e599f7",
            **{"Kind": "Coronal mass ejection", "Started (UTC)": iso(moment), "Speed (km/s)": speed, "Type": best.get("type"),
               "Spot on the Sun": item.get("sourceLocation"), "Note": str(item.get("note") or "")[:400] or None}))
    for item in storms:
        moment = parse_time(item.get("startTime"))
        if not moment:
            continue
        lon, lat = subsolar(moment)
        kp = max((finite(entry.get("kpIndex")) or 0 for entry in item.get("allKpIndex") or [] if isinstance(entry, dict)), default=None)
        features.append(point(lon, lat, "Geomagnetic storm", f"{iso(moment)}{f' · Kp {kp:g}' if kp else ''}",
            url=safe_link(item.get("link")) or "https://kauai.ccmc.gsfc.nasa.gov/DONKI/", _tint="#63e6be",
            **{"Kind": "Geomagnetic storm", "Started (UTC)": iso(moment), "Highest Kp": kp}))
    note = ("Solar flares, coronal mass ejections and geomagnetic storms of the last 30 days from NASA DONKI (research data; NOAA SWPC "
            "is the official forecast). Each is drawn where the Sun was overhead at the time.")
    return collect(features), note


# --- IceCube neutrino alerts --------------------------------------------------------------------------------------
ICECUBE = "https://gcn.gsfc.nasa.gov/amon_icecube_gold_bronze_events.html"


def icecube_rows(html):
    """Rows of the AMON Gold/Bronze table as lists of cell text (header rows skipped)."""
    rows = []
    for row in re.findall(r"<tr[^>]*>(.*?)</tr>", html, flags=re.IGNORECASE | re.DOTALL):
        cells = [unescape(re.sub(r"<[^>]+>", "", cell)).strip() for cell in re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", row, flags=re.IGNORECASE | re.DOTALL)]
        if len(cells) >= 7 and re.match(r"\d+_\d+", cells[0]):
            rows.append(cells)
    return rows


def amon_time(date, clock):
    """The AMON table's date ("25/11/30" or "2025/11/30") and time ("18:01:02.34") as an aware datetime."""
    parts = re.split(r"[/-]", str(date or "").strip())
    if len(parts) != 3 or not all(part.isdigit() for part in parts):
        return None
    year = int(parts[0]) + (2000 if len(parts[0]) <= 2 else 0)
    return parse_time(f"{year:04d}-{int(parts[1]):02d}-{int(parts[2]):02d} {str(clock or '').strip()[:8]}")


def icecube_alerts(html, limit=80):
    latest = {}
    for cells in icecube_rows(html):
        event, revision = cells[0], finite(cells[1]) or 0
        if event not in latest or revision >= latest[event][0]:
            latest[event] = (revision, cells)
    features = []
    for _, cells in sorted(latest.values(), key=lambda pair: f"{pair[1][2]} {pair[1][3]}", reverse=True)[:limit]:
        moment = amon_time(cells[2], cells[3])
        ra, dec = finite(cells[5]), finite(cells[6])
        if moment is None or ra is None or dec is None:
            continue
        lon, lat = overhead(ra, dec, moment)
        kind = "Gold" if "gold" in cells[4].lower() else "Bronze" if "bronze" in cells[4].lower() else cells[4]
        features.append(point(lon, lat, f"IceCube {kind} neutrino", f"{iso(moment)} · overhead here at arrival",
            url=ICECUBE, _tint="#ffd43b" if kind == "Gold" else "#e8a87c",
            **{"Event": cells[0], "Revision": finite(cells[1]), "Arrived (UTC)": iso(moment), "Right ascension (°)": ra,
               "Declination (°)": dec, "Error, 90% (arcmin)": finite(cells[7]) if len(cells) > 7 else None,
               "Energy (TeV)": finite(cells[9]) if len(cells) > 9 else None, "Signalness": finite(cells[10]) if len(cells) > 10 else None}))
    return collect(features)


async def neutrinos(client, *_):
    html = (await client.read(ICECUBE, max_bytes=8_000_000)).decode("utf-8", "replace")
    features = icecube_alerts(html)
    if not features and "<table" not in html.lower():
        raise FeedError("The IceCube alert table was not found.")
    return features, "IceCube Gold and Bronze neutrino alerts (NASA GCN), each drawn where its sky position was overhead when it arrived."


# --- Wandering magnetic poles (NOAA NCEI, World Magnetic Model 2025) -----------------------------------------------
POLES = {"North": "https://www.ncei.noaa.gov/sites/default/files/2024-12/WMM2025_NP.txt",
         "South": "https://www.ncei.noaa.gov/sites/default/files/2024-12/WMM2025_SP.txt"}


def pole_track(text):
    """Rows of "lon lat year" as [(year, lon, lat)], sorted by year."""
    track = []
    for line in text.splitlines():
        parts = line.replace(",", " ").split()
        if len(parts) < 3 or line.lstrip().startswith("#"):
            continue
        lon, lat, year = finite(parts[0]), finite(parts[1]), finite(parts[2])
        if None not in (lon, lat, year) and -180 <= lon <= 360 and -90 <= lat <= 90:
            track.append((year, ((lon + 180) % 360) - 180, lat))
    return sorted(track)


def _split_dateline(points):
    """Break a lon/lat path where it crosses 180°, so it is not drawn the long way round."""
    parts, current = [], []
    for lon, lat in points:
        if current and abs(lon - current[-1][0]) > 180:
            parts.append(current)
            current = []
        current.append([round(lon, 3), round(lat, 3)])
    if current:
        parts.append(current)
    return [part for part in parts if len(part) >= 2]


async def magnetic_poles(client, *_):
    texts = await asyncio.gather(*(read_text(client, url) for url in POLES.values()), return_exceptions=True)
    features = []
    year_now = datetime.now(UTC).year + (datetime.now(UTC).timetuple().tm_yday / 366)
    for (name, _), text in zip(POLES.items(), texts, strict=True):
        if isinstance(text, Exception):
            continue
        track = pole_track(text)
        if not track:
            continue
        lines = _split_dateline([(lon, lat) for _, lon, lat in track])
        if lines:
            features.append(shape({"type": "MultiLineString", "coordinates": lines}, f"{name} magnetic pole path",
                f"{track[0][0]:.0f} to {track[-1][0]:.0f}", url="https://www.ncei.noaa.gov/products/wandering-geomagnetic-poles",
                _tint="#ff8787" if name == "North" else "#74c0fc", **{"From year": track[0][0], "To year": track[-1][0]}))
        year, lon, lat = min(track, key=lambda row: abs(row[0] - year_now))
        features.append(point(lon, lat, f"{name} magnetic pole", f"Position in {year:.1f} (World Magnetic Model 2025)",
            url="https://www.ncei.noaa.gov/products/wandering-geomagnetic-poles", _tint="#ff8787" if name == "North" else "#74c0fc",
            **{"Model year": year}))
    if not features:
        raise FeedError("NOAA's magnetic pole tables are not available.")
    return collect(features), "The north and south magnetic poles and their modelled paths, from NOAA NCEI's World Magnetic Model 2025."


# --- SWPC GloTEC ionosphere (opt-in) ---------------------------------------------------------------------------------
GLOTEC_ENABLED = switched_on("GLOTEC_ENABLED")
GLOTEC_INDEX = "https://services.swpc.noaa.gov/products/glotec/geojson_2d_urt.json"
SWPC = "https://services.swpc.noaa.gov"


async def ionosphere(client, *_):
    index = await json_data(client, GLOTEC_INDEX)
    files = [entry.get("url") for entry in index if isinstance(entry, dict) and entry.get("url")] if isinstance(index, list) else []
    if not files:
        raise FeedError("The GloTEC index lists no files.")
    latest = str(files[-1])
    # Only follow a file on SWPC's own server, never an address the index points elsewhere.
    if latest.startswith("/"):
        latest = f"{SWPC}{latest}"
    if not latest.startswith(f"{SWPC}/"):
        raise FeedError("The GloTEC index points outside NOAA SWPC.")
    data = await json_data(client, latest)
    features = []
    for item in (data or {}).get("features", [])[::4]:  # every fourth grid cell keeps the map readable and light
        props = item.get("properties") or {}
        tec = finite(props.get("tec"))
        if tec is None:
            continue
        features.append(shape(item.get("geometry"), f"{tec:.0f} TECU", "Total electron content",
            url="https://www.swpc.noaa.gov/products/glotec", _tint="#ff6b6b" if tec > 60 else "#ffd43b" if tec > 30 else "#74c0fc",
            **{"Electron content (TECU)": tec, "Anomaly (TECU)": finite(props.get("anomaly"))}))
    return collect(features), "Global ionosphere electron content from NOAA SWPC's GloTEC (near real time)."

