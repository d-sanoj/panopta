"""Every way to fly from one place to another: the direct flights airlines publish, the connections with one layover, and
which of those aircraft are in the air now.

The flights come from the route table (feeds/route_table.py): call sign, airline and both airports. It has no times or
days, so a connection here means that one airline flies both legs, not that a certain pair of flights meets. The answer
says so. What was really heard flying in the last two days (flight_history.py) shows which entries are in use.
"""

import asyncio
import math
import re
import sqlite3
from time import time

from app.services import flight_history, geography, regions
from app.services.feeds import route_table
from app.services.feeds.http import FeedError
from app.services.feeds.route_table import arc_km
from app.services.finder import NotFound, airline_prefix, country, fold, has_phrase

MOST_DETOUR = 1.8       # how much longer than flying direct a connection may be before nobody would take it
MOST_HUBS = 40
STEP_KM = 120           # between the points of a path
NAMED = 12              # flight numbers listed for each path
# Freight airlines carry no passengers who could change planes. The table does not say which they are.
FREIGHT = set("FDX UPS GTI CLX GEC BOX CKS PAC ABX ATN SQC ICL CSS CKK CYZ CAO LHA HKC AZG AHK DHK BCS DAE NCA TAY MPH ABW LCO KYE TGX BDA SRR ICV CJT MSX TNO RCF SHQ".split())

AIRPORTS = """SELECT a.AirportId, a.Iata, a.Icao, a.Name, a.Location, c.Name, a.Latitude, a.Longitude
FROM Airport a LEFT JOIN Country c ON c.CountryId = a.CountryId WHERE a.Latitude IS NOT NULL AND a.Longitude IS NOT NULL"""
LEGS = """SELECT r.FromAirportId, r.ToAirportId, o.Icao, o.Name, r.Callsign FROM Route r JOIN Operator o ON o.OperatorId = r.OperatorId
WHERE r.{side} IN ({marks})"""


class Port:
    __slots__ = ("id", "code", "icao", "name", "city", "country", "lat", "lon")

    def __init__(self, id, iata, icao, name, city, nation, lat, lon):
        self.id, self.code, self.icao, self.name, self.city, self.country, self.lat, self.lon = id, iata or icao or "?", icao or "", name or "", city or "", nation or "", lat, lon

    @property
    def label(self):
        return f"{self.code} {self.city or self.name}".strip()


def _ports(path):
    with sqlite3.connect(f"file:{path}?mode=ro", uri=True) as db:
        return {row[0]: Port(*row) for row in db.execute(AIRPORTS)}


def _legs(path, side, ids):
    """The published flights from (or to) these airports."""
    ids, rows = list(ids), []
    with sqlite3.connect(f"file:{path}?mode=ro", uri=True) as db:
        for start in range(0, len(ids), 900):
            chunk = ids[start:start + 900]
            rows += db.execute(LEGS.format(side=side, marks=",".join("?" * len(chunk))), chunk)
    return rows


def _busiest(path, groups):
    """The key of the group of airports with the most published flights."""
    with sqlite3.connect(f"file:{path}?mode=ro", uri=True) as db:
        def flights(ports):
            return db.execute(f"SELECT count(*) FROM Route WHERE FromAirportId IN ({','.join('?' * len(ports))})", [port.id for port in ports]).fetchone()[0]
        return max(groups, key=lambda one: flights(groups[one]))


async def _end(client, path, ports, value):
    """(airports, what they were taken to be, other countries with a place of that name) for a country, a code, a city or
    any region that has a border."""
    said = str(value).strip()
    first, _, rest = said.partition(",")
    coded = [port for port in ports.values() if said.upper() in (port.code, port.icao)]
    if found := [port for port in ports.values() if country(port.country) == country(said)]:
        return found, found[0].country, None
    if coded and said.isupper():
        return coded, coded[0].label, None
    city, region = re.sub(r" (international|intl|airport)\b", "", fold(first)), None
    found = [port for port in ports.values() if city and fold(port.city) == city]
    if not found and not geography.well_known(said):  # Texas is a state before it is part of an airport's name
        found = [port for port in ports.values() if city and (has_phrase(fold(port.city), city) or has_phrase(fold(port.name), city))]
    if found:
        nations = {}
        for port in found:
            nations.setdefault(port.country, []).append(port)
        nation = country(rest.split(",")[-1]) if rest else None
        if nation and (named := [port for port in found if country(port.country) == nation]):
            return named, said, None
        if nation and any(country(port.country) == nation for port in ports.values()):
            raise NotFound(f"The route table has no airport in {said}. It has {first.strip()} in {' and '.join(sorted(nations))}.")
        if len(nations) == 1:
            return found, first.strip(), None
        # Hyderabad is a city in two countries. The busier one is meant unless the country is said; the other is named.
        nation = await asyncio.to_thread(_busiest, path, nations)
        return nations[nation], f"{first.strip()}, {nation}", ", ".join(sorted(set(nations) - {nation}))
    if coded:
        return coded, coded[0].label, None
    try:
        region = await geography.region(client, said)
    except FeedError:
        pass  # no such region: said below, together with the other ways to name a place
    found = [port for port in ports.values() if region and regions.contains(region, port.lon, port.lat)]
    if not found:
        raise NotFound(f"I know no airport in or called {said}. Name a country, a city, a region or an airport code.")
    return found, region["name"], None


def path_points(a, b, step_km=STEP_KM):
    """The shortest way over the Earth between two airports, as [lon, lat] points."""
    lat1, lon1, lat2, lon2 = (math.radians(value) for value in (a.lat, a.lon, b.lat, b.lon))
    angle = arc_km(a.lat, a.lon, b.lat, b.lon) / 6371
    count = max(2, min(200, math.ceil(angle * 6371 / step_km)))
    if math.sin(angle) < 1e-9:
        return [[a.lon, a.lat], [b.lon, b.lat]]
    points = []
    for at in range(count + 1):
        near, far = math.sin((1 - at / count) * angle) / math.sin(angle), math.sin(at / count * angle) / math.sin(angle)
        x = near * math.cos(lat1) * math.cos(lon1) + far * math.cos(lat2) * math.cos(lon2)
        y = near * math.cos(lat1) * math.sin(lon1) + far * math.cos(lat2) * math.sin(lon2)
        z = near * math.sin(lat1) + far * math.sin(lat2)
        points.append([round(math.degrees(math.atan2(y, x)), 4), round(math.degrees(math.atan2(z, math.hypot(x, y))), 4)])
    return points


def _gather(rows, prefix=None):
    """{(from, to): {airline: {call signs}}} for the published flights of one side."""
    legs = {}
    for start, end, code, name, sign in rows:
        if start != end and (not prefix or code == prefix):
            legs.setdefault((start, end), {}).setdefault((code or "", name or code or ""), set()).add(sign.upper())
    return legs


def _leg_row(ports, pair, airlines, part, heard, detour=None):
    a, b = ports[pair[0]], ports[pair[1]]
    signs = sorted({sign for own in airlines.values() for sign in own}, key=lambda sign: (sign not in heard, len(sign), sign))
    hub = b if part == "first leg" else a if part == "second leg" else None
    return {"type": "Feature", "geometry": {"type": "LineString", "coordinates": path_points(a, b)}, "properties": {
        "title": f"{a.code} to {b.code}", "Part": part, "Hub": hub.code if hub else None, "Hub city": hub.city if hub else None,
        "From code": a.code, "From city": a.city, "From country": a.country, "From lon": a.lon, "From lat": a.lat,
        "To code": b.code, "To city": b.city, "To country": b.country, "To lon": b.lon, "To lat": b.lat,
        "Distance (km)": round(arc_km(a.lat, a.lon, b.lat, b.lon)), "Flights": len(signs), "Heard lately": sum(sign in heard for sign in signs),
        "Airlines": ", ".join(sorted(name for _, name in airlines)), "Flight numbers": ", ".join(signs[:NAMED]) + (f" and {len(signs) - NAMED} more" if len(signs) > NAMED else ""),
        "Freight only": all(code in FREIGHT for code, _ in airlines), **({"Detour": round(detour, 2)} if detour else {})}}


def _work(path, ports, starts, ends, stops, prefix, heard):
    """The paths, the connections by hub and the call signs of each part. Plain Python over a few thousand rows."""
    from_ids, to_ids = {port.id for port in starts}, {port.id for port in ends}
    out = _gather(_legs(path, "FromAirportId", from_ids), prefix)
    into = _gather(_legs(path, "ToAirportId", to_ids), prefix) if stops else {}
    direct = {pair: airlines for pair, airlines in out.items() if pair[1] in to_ids and pair[1] not in from_ids and pair[0] in ports and pair[1] in ports}

    def far(a, b):
        return arc_km(ports[a].lat, ports[a].lon, ports[b].lat, ports[b].lon)
    first, second = {}, {}
    for (start, hub), airlines in out.items():
        if hub in ports and start in ports and hub not in to_ids and hub not in from_ids:
            first.setdefault(hub, {})[start] = airlines
    for (hub, end), airlines in into.items():
        if hub in first and end in ports:
            second.setdefault(hub, {})[end] = airlines
    legs, hubs, trips = {}, [], 0
    home = {(ports[one].city, ports[one].country) for one in from_ids | to_ids}
    for hub, onward in second.items():
        if (ports[hub].city, ports[hub].country) in home:
            continue  # the city's other airport is not a layover
        joined, kept_first, kept_second, best = set(), {}, {}, None
        for start, a_lines in first[hub].items():
            for end, b_lines in onward.items():
                shared = {line for line in a_lines.keys() & b_lines.keys() if line[0] not in FREIGHT}
                if not shared or start == end:
                    continue
                total = far(start, hub) + far(hub, end)
                detour = total / max(1.0, far(start, end))
                if detour > MOST_DETOUR:
                    continue
                trips += 1
                joined |= shared
                for line in shared:
                    kept_first.setdefault((start, hub), {})[line] = a_lines[line]
                    kept_second.setdefault((hub, end), {})[line] = b_lines[line]
                if best is None or detour < best[0]:
                    best = (detour, start, end, total)
        if best:
            flights = [len({sign for kept in part.values() for own in kept.values() for sign in own}) for part in (kept_first, kept_second)]
            hubs.append((hub, joined, kept_first, kept_second, best, flights))
    # The most useful first: little out of the way, and many flights on the thinner of the two legs.
    hubs.sort(key=lambda one: (one[4][0] - 0.12 * math.log1p(min(one[5]))))
    left_out = len(hubs) - MOST_HUBS
    hubs = hubs[:MOST_HUBS]
    rows, signs = [], {}
    for pair, airlines in direct.items():
        rows.append(_leg_row(ports, pair, airlines, "direct", heard))
        for own in airlines.values():
            signs.update(dict.fromkeys(own, "direct"))
    for _, _, kept_first, kept_second, best, _ in hubs:
        for part, kept in (("first leg", kept_first), ("second leg", kept_second)):
            for pair, airlines in kept.items():
                rows.append(_leg_row(ports, pair, airlines, part, heard, best[0]))
                for own in airlines.values():
                    for sign in own:
                        signs.setdefault(sign, part)
        legs.update(kept_first | kept_second)
    used = {}
    for role, ids in (("hub", [one[0] for one in hubs]), ("to", [pair[1] for pair in (*direct, *legs)]), ("from", [pair[0] for pair in (*direct, *legs)])):
        for one in ids:
            if role == "hub" or (one in from_ids if role == "from" else one in to_ids):
                used[one] = role
    airports = [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [ports[one].lon, ports[one].lat]}, "properties": {
        "title": ports[one].label, "Code": ports[one].code, "City": ports[one].city, "Country": ports[one].country, "Part": role,
        "Direct flights": sum(len(own) for pair, airlines in direct.items() if one in pair for own in airlines.values())}} for one, role in used.items()]
    about = [{"hub": ports[hub].label, "country": ports[hub].country, "airlines": sorted(name for _, name in joined), "from": sorted({ports[pair[0]].code for pair in kept_first}),
              "to": sorted({ports[pair[1]].code for pair in kept_second}), "flights_first_leg": flights[0], "flights_second_leg": flights[1],
              "shortest": f"{ports[best[1]].code} {ports[hub].code} {ports[best[2]].code}, {round(best[3]):,} km, {round((best[0] - 1) * 100)}% longer than direct"}
             for hub, joined, kept_first, kept_second, best, flights in hubs]
    lines = {}
    for airlines in direct.values():
        for (code, name), own in airlines.items():
            lines.setdefault(name, [0, code in FREIGHT])[0] += len(own)
    return {"paths": rows, "airports": airports, "signs": signs, "hubs": about, "hubs_left_out": max(0, left_out), "airport_pairs_by_layover": trips,
            "direct": {"flights": sum(sign == "direct" for sign in signs.values()), "airport_pairs": len(direct),
                       "airlines": {name: count for name, (count, _) in sorted(lines.items(), key=lambda one: -one[1][0])},
                       "freight_airlines": sorted(name for name, (_, freight) in lines.items() if freight)}}


def _heard():
    """Call signs that were really received in the last two days."""
    try:
        with sqlite3.connect(f"file:{flight_history.DB_PATH}?mode=ro", uri=True) as db:
            return {row[0].strip().upper() for row in db.execute("SELECT DISTINCT call FROM fixes WHERE t > ? AND call IS NOT NULL", (time() - 48 * 3600,))}
    except sqlite3.Error:
        return set()


async def between(client, read, start, end, stops=1, airline=None):
    """Everything about flying from `start` to `end`. `read(lat, lon)` answers the aircraft in the air now."""
    path = await route_table.ensure(client)
    if not path:
        raise FeedError("The table of airline routes could not be downloaded. Try again in a few minutes.")
    try:
        ports = await asyncio.to_thread(_ports, path)
        prefix = airline_prefix(airline) if airline else None
        (starts, from_name, twin_a), (ends, to_name, twin_b) = await asyncio.gather(_end(client, path, ports, start), _end(client, path, ports, end))
        if {port.id for port in starts} & {port.id for port in ends}:
            raise NotFound(f"{from_name} and {to_name} share airports, so there is no flight from one to the other to look for.")
        # The aircraft feed adds receivers near one spot to its worldwide list, so it is asked about the way between.
        a, b = starts[len(starts) // 2], ends[len(ends) // 2]
        flying = asyncio.ensure_future(read(*reversed(path_points(a, b)[len(path_points(a, b)) // 2])))
        heard = await client.cached(("calls-heard",), 600, lambda: asyncio.to_thread(_heard))
        found = await asyncio.to_thread(_work, path, ports, starts, ends, stops, prefix, heard)
    except sqlite3.Error as error:
        raise FeedError("The table of airline routes could not be read. Try again in a few minutes.") from error
    signs, notes, now = found.pop("signs"), [], []
    try:
        for feature in (await asyncio.wait_for(flying, 25)).features:
            p = feature.properties
            part = signs.get(str(p.get("title") or "").strip().upper())
            if part and p.get("_from_code"):  # the table gives a route only to an aircraft that is near it
                now.append({"type": "Feature", "geometry": feature.geometry, "properties": {**p, "Part": part, "From code": p["_from_code"], "To code": p["_to_code"], "Freight": str(p["title"])[:3].upper() in FREIGHT}})
    except (FeedError, TimeoutError):
        now = None
        notes.append("The aircraft in the air now could not be read, so that part is missing, not zero.")
    for twin in (twin_a, twin_b):
        if twin:
            notes.append(f"There is also a place of that name in {twin}; add the country to mean that one.")
    if not found["paths"]:
        notes.append("The table lists no such flight, direct or with one layover on one airline.")
    return {"from": from_name, "to": to_name, **found, "in_the_air": now, "notes": notes,
            "source": f"{route_table.SOURCE}. It lists flight numbers and airports, with no times or days. "
                      + ("A layover is where one airline flies both legs; whether two flights meet, and tickets that mix airlines, are not known. " if stops else "")
                      + "heard_lately counts those received flying in the last 48 hours; the others may be seasonal, out of range or no longer flown."}
