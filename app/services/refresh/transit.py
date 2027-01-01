"""Builder for the list of live transit feeds (transit-feeds.json).

The Mobility Database, a public catalog, names the vehicle-position feeds of the world. A feed goes on the list when all
of this holds:

- it is open: no account and no key;
- its terms allow reuse. transit-licences.json holds the terms that were read and allow it; a feed under any other terms,
  or under none, stays out until somebody has looked. A few public feeds state no terms and forbid nothing: they were let
  in one by one and say so. The same file holds the few feeds the catalog does not name;
- it works: asked now, it answers with a GTFS-Realtime message that is not left over from an earlier month;
- it brings something new: a feed whose vehicles are all in another one is a double.

Agencies have bad nights, so a listed feed that fails is kept for a few refreshes before it is dropped.
"""

import csv
import io
import json
import math
import re
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from statistics import median
from threading import Semaphore
from urllib.parse import parse_qsl, urlencode, urlsplit

import httpx
from google.protobuf.message import DecodeError
from google.transit import gtfs_realtime_pb2

from app.services import datastore
from app.services.feeds.surface import is_position
from app.services.overviews import country_names
from app.services.refresh import RefreshError, dataset

CATALOG = "https://files.mobilitydatabase.org/feeds_v2.csv"
CATALOG_COLUMNS = {"id", "data_type", "entity_type", "status", "provider", "urls.direct_download", "urls.license",
                   "urls.authentication_type"}
SOURCES, LICENCES = "transit-feeds.json", "transit-licences.json"

MAX_BYTES = 8_000_000
STOPPED_AFTER = 7 * 86_400  # a message this old comes from a feed nobody runs any more
MISSES_ALLOWED = 3          # refreshes in a row a listed feed may fail before it goes
AT_ONCE, AT_ONCE_PER_HOST = 16, 3
OPEN_WITHOUT_CODE = ("proxy.transport.data.gouv.fr",)  # the catalog adds an access code of its own that these do not need
MARGIN_KM = 5               # around the places a feed's vehicles were seen
WIDEST_KM = 1500            # half the width of the largest area taken for one feed; more is a mistake in the catalog
NATIONWIDE_KM = 120         # from here on a feed is named after its country, not a city
SAME_VEHICLE_KM = 1.5       # how far one vehicle gets between two feeds being asked


# Terms -----------------------------------------------------------------------------------------------------------

def bare(url):
    """An address without what varies between spellings of it: the scheme, "www." and a slash at the end."""
    return re.sub(r"^https?://(www\.)?", "", (url or "").strip(), flags=re.I).rstrip("/").lower()


def without_code(url):
    """The address without an access code that was given to somebody else and is not needed."""
    parts = urlsplit(url.strip())
    if parts.hostname not in OPEN_WITHOUT_CODE:
        return parts.geturl()
    return parts._replace(query=urlencode([(key, value) for key, value in parse_qsl(parts.query) if key != "token"])).geturl()


class Terms:
    """The terms that were read and allow reuse, and which feed falls under which."""

    def __init__(self, table):
        self.by_name = {row["name"]: row for row in table["licences"]}
        self.by_feed = {feed: row for row in table["licences"] for feed in row.get("feeds", ())}
        self.by_address = [(start, row) for row in table["licences"] for start in row.get("match", ())]

    def of(self, feed_id, url):
        """The accepted terms of a feed, or None. What was read for this very feed counts before the catalog's link."""
        address = bare(url)
        return self.by_feed.get(feed_id) or next((row for start, row in self.by_address if address.startswith(start)), None)


# The catalog -----------------------------------------------------------------------------------------------------

def is_open_feed(row):
    return (row.get("data_type") == "gtfs_rt" and "vp" in re.split(r"[|, ]+", row.get("entity_type") or "")
            and row.get("status") in ("", "active") and row.get("urls.authentication_type") in ("", "0", "0.0")
            and urlsplit(row.get("urls.direct_download") or "").scheme in ("http", "https"))


def catalog_box(row):
    """(south, west, north, east) the catalog gives for a feed, or None when it gives none that makes sense."""
    try:
        south, west, north, east = (float(row[f"location.bounding_box.{side}"]) for side in
                                    ("minimum_latitude", "minimum_longitude", "maximum_latitude", "maximum_longitude"))
    except (KeyError, TypeError, ValueError):
        return None
    sensible = -90 <= south < north <= 90 and -180 <= west < east <= 180 and not (south <= 0 <= north and west <= 0 <= east)
    return (south, west, north, east) if sensible and reach_km((south, west, north, east)) <= WIDEST_KM else None


def names_of(provider):
    """(short name, full name): "MBTA" and "Massachusetts Bay Transportation Authority (MBTA)"."""
    full = " ".join((provider or "").split(";")[0].split())[:90]
    short = re.search(r"\(([A-Z][A-Za-z]*[A-Z])\)$", full)
    return (short[1] if short and len(short[1]) <= 10 else full), full


def candidates(catalog, table):
    """The open feeds under accepted terms: the catalog's, then the ones only the table names. One for each address."""
    terms, found = Terms(table), {}
    for row in catalog:
        wanted = is_open_feed(row) and row["id"] not in table["skip"]
        licence = terms.of(row["id"], row.get("urls.license")) if wanted else None
        if not licence:
            continue
        name, full = names_of(row.get("provider") or row.get("name") or row["id"])
        url = without_code(row["urls.direct_download"])
        found.setdefault(bare(url), {
            "id": row["id"], "name": name, "credit": full, "country": row.get("location.country_code") or "",
            "place": row.get("location.municipality") or "", "url": url,
            "license": licence["name"], "license_url": licence["url"], "box": catalog_box(row), **table["extras"].get(row["id"], {})})
    for row in table["feeds"]:
        licence = terms.by_name[row["license"]]
        found.setdefault(bare(row["url"]), {"place": "", "box": None, **row, "license_url": licence["url"]})
    return list(found.values())


# Asking a feed ---------------------------------------------------------------------------------------------------

@dataclass(frozen=True)
class Answer:
    """What a feed said when asked: `trouble` says why it does not count as working, None when it does."""
    trouble: str | None = None
    vehicles: dict = field(default_factory=dict)  # (vehicle id, route) -> (lat, lon)
    trips: frozenset = frozenset()                # the trips it speaks of, which tells doubles apart at night too


def read_answer(body, now):
    message = gtfs_realtime_pb2.FeedMessage()
    try:
        message.ParseFromString(body)
    except DecodeError:
        return Answer("sent something else than GTFS-Realtime")
    if not message.IsInitialized():
        return Answer("sent a broken message")
    vehicles, trips, newest = {}, set(), message.header.timestamp
    for entity in message.entity:
        trips.update(filter(None, (entity.vehicle.trip.trip_id, entity.trip_update.trip.trip_id)))
        vehicle, at = entity.vehicle, entity.vehicle.position
        if not vehicle.HasField("position") or not is_position(at):
            continue
        newest = max(newest, vehicle.timestamp)
        vehicles[vehicle.vehicle.id or entity.id, vehicle.trip.route_id] = (at.latitude, at.longitude)
    if newest and now - newest > STOPPED_AFTER:
        return Answer(f"has not changed for {int((now - newest) / 86_400)} days")
    return Answer(vehicles=vehicles, trips=frozenset(trips))


def ask(http, feed, now=None):
    """Ask one feed. Anything that goes wrong is an answer too, never an exception: one feed must not stop the rest."""
    try:
        with http.stream("GET", feed["url"], headers=feed.get("headers"), timeout=httpx.Timeout(20, connect=8)) as response:
            if response.status_code == 204:
                return Answer()  # "no content": nothing is driving now
            if response.status_code != 200:
                return Answer(f"answered {response.status_code}")
            body = bytearray()
            for chunk in response.iter_bytes():
                body.extend(chunk)
                if len(body) > MAX_BYTES:
                    return Answer(f"sent more than {MAX_BYTES // 1_000_000} MB")
    except httpx.TimeoutException:
        return Answer("did not answer in time")
    except (httpx.HTTPError, httpx.InvalidURL) as error:
        return Answer(f"could not be reached ({type(error).__name__})")
    return read_answer(bytes(body), now or time.time())


def ask_all(http, feeds):
    """Every feed's answer, several at once but only a few from one host. A feed that did not answer is asked once more."""
    hosts = {urlsplit(feed["url"]).netloc: Semaphore(AT_ONCE_PER_HOST) for feed in feeds}

    def polite(feed):
        with hosts[urlsplit(feed["url"]).netloc]:
            answer = ask(http, feed)
            return ask(http, feed) if answer.trouble and answer.trouble.startswith(("did not", "could not")) else answer

    with ThreadPoolExecutor(AT_ONCE) as pool:
        return list(pool.map(polite, feeds))


# Where a feed is ---------------------------------------------------------------------------------------------------

def apart_km(one, other):
    east = (one[1] - other[1]) * math.cos(math.radians((one[0] + other[0]) / 2))
    return 111.2 * math.hypot(one[0] - other[0], east)


def reach_km(box):
    """From the middle of a box to its corner."""
    south, west, north, east = box
    return apart_km((south, west), (north, east)) / 2


def seen_box(places):
    """The box around the vehicles a feed showed, without the few whose GPS puts them on another continent."""
    if not places:
        return None
    middle = median(lat for lat, _ in places), median(lon for _, lon in places)
    distances = sorted(apart_km(place, middle) for place in places)
    # Three times as far as nine in ten vehicles go is a wrong position, unless the whole network is tiny.
    limit = max(60, 3 * distances[int(0.9 * (len(distances) - 1))])
    near = [place for place in places if apart_km(place, middle) <= limit]
    up = MARGIN_KM / 111.2
    across = up / max(0.1, math.cos(math.radians(middle[0])))
    box = (min(lat for lat, _ in near) - up, min(lon for _, lon in near) - across,
           max(lat for lat, _ in near) + up, max(lon for _, lon in near) + across)
    return box if reach_km(box) <= WIDEST_KM else None


def joined(*boxes):
    """One box around those given. The first is trusted; one that does not touch it is about somewhere else."""
    result = None
    for box in filter(None, boxes):
        if result is None:
            result = tuple(box)
        elif box[0] <= result[2] and box[2] >= result[0] and box[1] <= result[3] and box[3] >= result[1]:
            south, west, north, east = zip(result, box, strict=True)
            wider = (min(south), min(west), max(north), max(east))
            result = wider if reach_km(wider) <= WIDEST_KM else result
    return result


def country_of(feed, box, cities):
    """The code of the country a feed serves. The catalog's counts while one of its cities is near the middle of the box:
    a line that ends across a border is often filed under the wrong country."""
    middle, reach = ((box[0] + box[2]) / 2, (box[1] + box[3]) / 2), reach_km(box)
    nearest = min(cities, key=lambda row: apart_km((row[1], row[2]), middle), default=None)
    if nearest is None or any(row[4] == feed["country"] and apart_km((row[1], row[2]), middle) <= max(100, reach / 2) for row in cities):
        return feed["country"]
    return nearest[4]


def region_of(feed, box, cities, countries):
    """"Boston, United States": the largest city a feed serves, or only the country when it serves much of one."""
    middle, reach = ((box[0] + box[2]) / 2, (box[1] + box[3]) / 2), reach_km(box)
    code = country_of(feed, box, cities)
    country = countries.get(code, code)
    if reach > NATIONWIDE_KM and country:
        return country
    inside = [row for row in cities if row[4] == code and box[0] <= row[1] <= box[2] and box[1] <= row[2] <= box[3]]
    # A big neighbour at the edge of the box does not lend its name to a small town's buses.
    city = max(inside, key=lambda row: row[3] / (1 + (apart_km((row[1], row[2]), middle) / max(5, reach / 2)) ** 2))[0] \
        if inside else feed["place"]
    return ", ".join(part for part in (city, country) if part) or feed["credit"]


# The list ----------------------------------------------------------------------------------------------------------

def doubles(feeds, answers):
    """The numbers of the feeds that are nearly all in a larger one: the same vehicles on the same routes at the same
    places, or the same trips."""
    order = sorted(range(len(feeds)), key=lambda number: (-len(answers[number].vehicles), -len(answers[number].trips), feeds[number]["id"]))
    places, trips, out = {}, {}, set()
    for number in order:
        answer = answers[number]
        same_vehicles = Counter(other for key, place in answer.vehicles.items() for other, there in places.get(key, ())
                                if apart_km(place, there) <= SAME_VEHICLE_KM)
        same_trips = Counter(other for trip in answer.trips for other in trips.get(trip, ()))
        if mostly(same_vehicles, len(answer.vehicles)) or mostly(same_trips, len(answer.trips)):
            out.add(number)
            continue
        for key, place in answer.vehicles.items():
            places.setdefault(key, []).append((number, place))
        for trip in answer.trips:
            trips.setdefault(trip, []).append(number)
    return out


def mostly(shared, total):
    """Whether one other feed holds four in five of `total` things; fewer than three prove nothing."""
    return total >= 3 and bool(shared) and shared.most_common(1)[0][1] >= 0.8 * total


def listed_feeds(feeds, answers, before, cities, countries):
    """The rows of the new list, and why each feed left out was left out ({reason: [id]})."""
    rows, left_out, twice = [], {}, doubles(feeds, answers)
    for number, (feed, answer) in enumerate(zip(feeds, answers, strict=True)):
        old = before.get(feed["id"], {})
        misses = old.get("misses", 0) + 1 if answer.trouble else 0
        if answer.trouble and (not old or misses > MISSES_ALLOWED or "has not changed" in answer.trouble):
            left_out.setdefault("do not work", []).append(f"{feed['id']} {answer.trouble}")
            continue
        if number in twice:
            left_out.setdefault("are doubles", []).append(feed["id"])
            continue
        # Where vehicles were seen, now or before, says more than the catalog, whose boxes can be of another feed.
        seen = seen_box(list(answer.vehicles.values()))
        box = joined(seen, old.get("box"), feed["box"])
        if not box:
            left_out.setdefault("have no known place", []).append(feed["id"])
            continue
        south, west, north, east = box
        rows.append({
            "id": feed["id"], "name": feed["name"], "region": region_of(feed, seen or box, cities, countries), "url": feed["url"],
            "license": feed["license"], "license_url": feed["license_url"], "credit": feed["credit"],
            "lat": round((south + north) / 2, 4), "lon": round((west + east) / 2, 4), "radius": math.ceil(reach_km(box)),
            "box": [round(side, 3) for side in box],
            **{key: feed[key] for key in ("mode", "headers", "without_routes") if feed.get(key)},
            **({"misses": misses} if misses else {})})
    return sorted(rows, key=lambda row: (row["region"], row["name"], row["id"])), left_out


def read_catalog(text):
    rows = list(csv.DictReader(io.StringIO(text)))
    if len(rows) < 1000 or not CATALOG_COLUMNS <= set(rows[0]):
        raise RefreshError("The Mobility Database catalog came back incomplete; keeping the current list.")
    return rows


@dataset("transit", "Transit vehicle-position feeds", [SOURCES], 14, "Mobility Database catalog and the agencies' own feeds")
def transit(fetch, log):
    table = json.loads((datastore.BUNDLED / LICENCES).read_text(encoding="utf-8"))
    feeds = candidates(read_catalog(fetch.text(CATALOG, timeout=120, max_bytes=40_000_000)), table)
    try:
        before = {row["id"]: row for row in datastore.read_json(SOURCES)}
    except (OSError, ValueError, TypeError, KeyError):
        before = {}
    log(f"{len(feeds)} open feeds whose terms allow reuse; asking each")
    answers = ask_all(fetch.http, feeds)
    working = sum(1 for answer in answers if not answer.trouble)
    if working < 0.6 * len(feeds):
        raise RefreshError(f"Only {working} of {len(feeds)} feeds answered: the network looks down. Keeping the current list.")
    rows, left_out = listed_feeds(feeds, answers, before, datastore.read_json("places/cities.json")["rows"], country_names())
    for reason, which in left_out.items():
        log(f"{len(which)} {reason}: {'; '.join(which[:12])}")
    log(f"{len(rows)} feeds listed")
    return {SOURCES: ("[\n" + ",\n".join(json.dumps(row, ensure_ascii=False) for row in rows) + "\n]\n").encode()}
