"""The networks people build on top of the planet: amateur radio signals heard across the world
(PSKReporter), Tor relays (Onionoo) and the route collectors that record the internet's routing table
(RIPE RIS, through RIPEstat).
"""

from xml.etree import ElementTree

from app.services.feeds.datasets import iso, maidenhead, parse_time
from app.services.feeds.geo import collect, finite, json_data, point, shape
from app.services.feeds.http import FeedError

# --- PSKReporter ------------------------------------------------------------------------------------------------
PSKREPORTER = "https://retrieve.pskreporter.info/query"
BANDS = [(1.8, 2.0, "160 m"), (3.5, 4.0, "80 m"), (5.25, 5.45, "60 m"), (7.0, 7.3, "40 m"), (10.1, 10.15, "30 m"), (14.0, 14.35, "20 m"),
         (18.068, 18.168, "17 m"), (21.0, 21.45, "15 m"), (24.89, 24.99, "12 m"), (28.0, 29.7, "10 m"), (50.0, 54.0, "6 m"), (144.0, 148.0, "2 m")]
BAND_COLORS = {"160 m": "#862e9c", "80 m": "#5f3dc4", "60 m": "#364fc7", "40 m": "#1c7ed6", "30 m": "#1098ad", "20 m": "#0ca678",
               "17 m": "#37b24d", "15 m": "#74b816", "12 m": "#f59f00", "10 m": "#f76707", "6 m": "#f03e3e", "2 m": "#d6336c"}


def band_of(hertz):
    megahertz = (finite(hertz) or 0) / 1e6
    return next((name for low, high, name in BANDS if low <= megahertz <= high), None)


def reception_paths(text, limit=1500):
    try:
        root = ElementTree.fromstring(text)
    except ElementTree.ParseError as error:
        raise FeedError("PSKReporter answered with something that is not XML.") from error
    features = []
    for report in root.iter("receptionReport"):
        sender = maidenhead(report.get("senderLocator"))
        receiver = maidenhead(report.get("receiverLocator"))
        if not sender or not receiver or sender == receiver:
            continue
        band = band_of(report.get("frequency"))
        seen = parse_time(finite(report.get("flowStartSeconds")))
        features.append(shape({"type": "LineString", "coordinates": [[round(sender[0], 3), round(sender[1], 3)], [round(receiver[0], 3), round(receiver[1], 3)]]},
            f"{report.get('senderCallsign') or '?'} heard by {report.get('receiverCallsign') or '?'}",
            " · ".join(part for part in (report.get("mode"), band, iso(seen)) if part), url="https://pskreporter.info/pskmap.html",
            _tint=BAND_COLORS.get(band, "#adb5bd"),
            **{"Mode": report.get("mode"), "Band": band, "Frequency (MHz)": round((finite(report.get("frequency")) or 0) / 1e6, 4) or None,
               "Signal to noise (dB)": finite(report.get("sNR")), "Heard (UTC)": iso(seen),
               "Sender grid": report.get("senderLocator"), "Receiver grid": report.get("receiverLocator")}))
        if len(features) >= limit:
            break
    return collect(features)


async def radio_spots(client, *_):
    body = await client.read(PSKREPORTER, {"flowStartSeconds": -600, "rronly": 1, "noactive": 1, "rptlimit": 2000})
    return reception_paths(body.decode("utf-8", "replace")), ("Amateur radio signals heard in the last 10 minutes, sender to receiver, "
                                                              "from PSKReporter (Philip Gladstone and Tom Fanning). Polled at most every 10 minutes.")


# --- Tor relays (Onionoo) ------------------------------------------------------------------------------------------
ONIONOO = "https://onionoo.torproject.org/details"


async def tor_relays(client, *_):
    data = await json_data(client, ONIONOO, {"type": "relay", "running": "true",
                                             "fields": "nickname,fingerprint,latitude,longitude,country,observed_bandwidth,flags"})
    relays = (data or {}).get("relays")
    if not isinstance(relays, list):
        raise FeedError("Onionoo did not return relays.")
    features = []
    # Onionoo's GeoIP data (IPFire's location database) now gives most relays a country but no coordinates, so
    # those are counted per country, at the country's middle, instead of being dropped (the layer read empty).
    by_country = {}
    for relay in relays:
        flags = relay.get("flags") or []
        bandwidth = finite(relay.get("observed_bandwidth"))
        exit_relay = "Exit" in flags
        role = "Exit" if exit_relay else "Guard" if "Guard" in flags else "Middle"
        if finite(relay.get("latitude")) is None or finite(relay.get("longitude")) is None:
            country = str(relay.get("country") or "").upper()
            if country:
                tally = by_country.setdefault(country, {"Exit": 0, "Guard": 0, "Middle": 0, "bandwidth": 0.0})
                tally[role] += 1
                tally["bandwidth"] += bandwidth or 0
            continue
        fingerprint = str(relay.get("fingerprint") or "")
        features.append(point(relay.get("longitude"), relay.get("latitude"), relay.get("nickname") or "Relay",
            f"{role} relay · {(bandwidth or 0) / 1e6:.1f} MB/s",
            url=f"https://metrics.torproject.org/rs.html#details/{fingerprint}" if len(fingerprint) == 40 and fingerprint.isalnum() else "https://metrics.torproject.org/",
            _tint="#ff8787" if exit_relay else "#b197fc",
            **{"Role": role, "Bandwidth (MB/s)": round((bandwidth or 0) / 1e6, 2),
               "Country": str(relay.get("country") or "").upper() or None, "Flags": ", ".join(flags)[:200] or None}))
    if by_country:
        from app.services.places import country_places  # loaded only when needed; it reads the country tables

        middles = {code: (name, lat, lon) for _, name, lat, lon, _, code in country_places() if code}
        for code, tally in sorted(by_country.items(), key=lambda item: -sum(item[1][role] for role in ("Exit", "Guard", "Middle"))):
            if code not in middles:
                continue
            name, lat, lon = middles[code]
            total = tally["Exit"] + tally["Guard"] + tally["Middle"]
            features.append(point(lon, lat, f"{total:,} Tor relay{'s' if total != 1 else ''} in {name}",
                f"{tally['Exit']:,} exit · {tally['Guard']:,} guard · {tally['bandwidth'] / 1e6:,.0f} MB/s",
                url=f"https://metrics.torproject.org/rs.html#search/country:{code.lower()}", _tint="#ff8787" if tally["Exit"] else "#b197fc",
                **{"Country": code, "Relays": total, "Exit relays": tally["Exit"], "Guard relays": tally["Guard"],
                   "Middle relays": tally["Middle"], "Bandwidth (MB/s)": round(tally["bandwidth"] / 1e6, 1)}))
    if relays and not features:
        raise FeedError("Onionoo returned relays without any location.")
    note = "Running Tor relays from the Tor Project's Onionoo service (CC0). Locations come from IP geolocation"
    note += "; relays known only by country are counted at the country's middle." if by_country else "."
    return collect(features), note


# --- RIPE RIS route collectors -------------------------------------------------------------------------------------
RRC_INFO = "https://stat.ripe.net/data/rrc-info/data.json"
# Where each collector sits (city of its exchange or host). RIPEstat names the city but gives no coordinates.
COLLECTORS = {
    "RRC00": ("Amsterdam", 4.90, 52.37), "RRC01": ("London", -0.13, 51.51), "RRC03": ("Amsterdam", 4.95, 52.35),
    "RRC04": ("Geneva", 6.14, 46.20), "RRC05": ("Vienna", 16.37, 48.21), "RRC06": ("Tokyo", 139.77, 35.68),
    "RRC07": ("Stockholm", 18.07, 59.33), "RRC10": ("Milan", 9.19, 45.46), "RRC11": ("New York", -74.01, 40.71),
    "RRC12": ("Frankfurt", 8.68, 50.11), "RRC13": ("Moscow", 37.62, 55.76), "RRC14": ("Palo Alto", -122.14, 37.44),
    "RRC15": ("São Paulo", -46.63, -23.55), "RRC16": ("Miami", -80.19, 25.77), "RRC18": ("Barcelona", 2.17, 41.39),
    "RRC19": ("Johannesburg", 28.05, -26.20), "RRC20": ("Zurich", 8.54, 47.37), "RRC21": ("Paris", 2.35, 48.86),
    "RRC22": ("Bucharest", 26.10, 44.43), "RRC23": ("Singapore", 103.82, 1.35), "RRC24": ("Montevideo", -56.16, -34.90),
    "RRC25": ("Amsterdam", 4.88, 52.39), "RRC26": ("Dubai", 55.27, 25.20),
}


async def route_collectors(client, *_):
    data = await json_data(client, RRC_INFO)
    rrcs = ((data or {}).get("data") or {}).get("rrcs")
    if not isinstance(rrcs, list):
        raise FeedError("RIPEstat did not return its route collectors.")
    features = []
    for rrc in rrcs:
        name = str(rrc.get("name") or "").upper()
        if name not in COLLECTORS or rrc.get("deactivated_on"):
            continue
        city, lon, lat = COLLECTORS[name]
        peers = [peer for peer in rrc.get("peers") or [] if isinstance(peer, dict)]
        full = sum(1 for peer in peers if peer.get("is_full_feed"))
        features.append(point(lon, lat, f"{name} · {city}", f"{len(peers)} peers, {full} with full routing tables",
            url="https://ris-live.ripe.net/", _tint="#4dabf7" if not rrc.get("multihop") else "#91a7ff",
            **{"Exchange": rrc.get("topological_location"), "Place": rrc.get("geographical_location") or city,
               "Peers": len(peers), "Full-table peers": full, "Multihop": bool(rrc.get("multihop")),
               "Since": str(rrc.get("activated_on") or "")[:10] or None}))
    return collect(features), "RIPE NCC's Routing Information Service collectors, which record the internet's routing table, with their live peer counts (RIPEstat)."
