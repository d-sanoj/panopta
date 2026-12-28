"""NASA's public ISS telemetry (the ISSLive feed), relayed as a small snapshot.

The feed is a Lightstreamer push stream. This module holds ONE session to it for the whole server and
gives browsers the latest value of each item at /api/v1/iss/telemetry, so many viewers cost the public
server one subscriber. It speaks Lightstreamer's text protocol (TLCP) over HTTP streaming with httpx, so
it needs no WebSocket library.

On by default, for the owner's personal, non-commercial use: the feed publishes no terms of use, and the
operator can switch it off with ISS_TELEMETRY_ENABLED=0 (the route then answers {"configured": false}). The
session opens on the first request and closes again after two minutes with no one asking, so nothing contacts
the feed until someone opens the ISS telemetry panel or layer.

Follows MIT-licensed prior work (THIRD_PARTY_NOTICES.md): the items, the update decoding
and the signal and retry rules."""

import asyncio
import logging
import os
import urllib.parse
from datetime import UTC, datetime
from time import time

import httpx

logger = logging.getLogger(__name__)

FEED = "https://push.lightstreamer.com/lightstreamer"
PROTOCOL = "TLCP-2.4.0"
ADAPTER_SET = "ISSLIVE"
CLIENT_ID = "mgQkwtwdysogQz2BJ4Ji%20kOj2Bg"  # the id Lightstreamer gives custom TLCP clients
FIELDS = ("TimeStamp", "Value", "Status.Class")

SIGNAL_ITEM = "TIME_000001"  # the station clock; it ticks only while the ground has signal
SIGNAL_CLASS = "24"          # Status.Class of an item received with signal

# name -> (label, unit, group). Joints as the station relays them, plus a few cabin readings.
ITEMS = {
    "S0000004": ("Port solar alpha joint", "°", "Solar arrays"),
    "S0000003": ("Starboard solar alpha joint", "°", "Solar arrays"),
    "P4000007": ("Array 2A beta", "°", "Solar arrays"),
    "P4000008": ("Array 4A beta", "°", "Solar arrays"),
    "P6000008": ("Array 2B beta", "°", "Solar arrays"),
    "P6000007": ("Array 4B beta", "°", "Solar arrays"),
    "S4000007": ("Array 1A beta", "°", "Solar arrays"),
    "S4000008": ("Array 3A beta", "°", "Solar arrays"),
    "S6000008": ("Array 1B beta", "°", "Solar arrays"),
    "S6000007": ("Array 3B beta", "°", "Solar arrays"),
    "S0000002": ("Port radiator joint", "°", "Radiators"),
    "S0000001": ("Starboard radiator joint", "°", "Radiators"),
    "Z1000014": ("Ku-band dish elevation", "°", "Communications"),
    "Z1000015": ("Ku-band dish cross-elevation", "°", "Communications"),
    "Z1000013": ("Ku-band transmitting", "", "Communications"),
    "CSASSRMS004": ("Canadarm2 shoulder roll", "°", "Canadarm2"),
    "CSASSRMS005": ("Canadarm2 shoulder yaw", "°", "Canadarm2"),
    "CSASSRMS006": ("Canadarm2 shoulder pitch", "°", "Canadarm2"),
    "CSASSRMS007": ("Canadarm2 elbow pitch", "°", "Canadarm2"),
    "CSASSRMS008": ("Canadarm2 wrist pitch", "°", "Canadarm2"),
    "CSASSRMS009": ("Canadarm2 wrist yaw", "°", "Canadarm2"),
    "CSASSRMS010": ("Canadarm2 wrist roll", "°", "Canadarm2"),
    "USLAB000058": ("Cabin pressure (Destiny lab)", "mmHg", "Cabin"),
    "USLAB000059": ("Cabin temperature (Destiny lab)", "°C", "Cabin"),
    "NODE3000005": ("Urine tank", "%", "Cabin"),
    "NODE3000009": ("Clean water tank", "%", "Cabin"),
}
NAMES = (*ITEMS, SIGNAL_ITEM)

SIGNAL_STALE = 20     # no station clock tick for this long: the signal is gone
SILENCE = 30          # no line at all for this long (the server sends NOOPs): reconnect
IDLE = 120            # nobody asking for this long closes the session
RETRY_LADDER = (5, 15, 60, 300)
STABLE_SESSION = 60   # a session this old has proved itself and resets the ladder
MAX_LINE = 64 * 1024


def enabled():
    return os.getenv("ISS_TELEMETRY_ENABLED", "1").strip() != "0"


def telemetry_time(hours, now):
    """The feed's stamp (hours since the day before 1 January, no year) as a Unix time."""
    if hours is None or hours < 0:
        return None
    year = datetime.fromtimestamp(now, UTC).year
    start = datetime(year, 1, 1, tzinfo=UTC).timestamp() - 86400
    at = start + hours * 3600
    if at > now + 86400:  # a value last sent in December, read in January
        at = datetime(year - 1, 1, 1, tzinfo=UTC).timestamp() - 86400 + hours * 3600
    return at


def parse_update(line, previous_of, field_count=len(FIELDS)):
    """Decode a TLCP update `U,<sub>,<item>,<f1>|<f2>|...` against the item's previous fields.

    An empty field is unchanged, `#` is null, `$` the empty string, `^n` n unchanged fields. Returns
    (item, fields) or None for a malformed line."""
    if not line.startswith("U,"):
        return None
    parts = line.split(",", 3)
    if len(parts) != 4:
        return None
    try:
        item = int(parts[2])
    except ValueError:
        return None
    if item < 1:
        return None
    previous = previous_of(item) or []
    fields = []
    for raw in parts[3].split("|"):
        if len(fields) >= field_count:
            return None
        if raw == "":
            fields.append(previous[len(fields)] if len(fields) < len(previous) else None)
        elif raw == "#":
            fields.append(None)
        elif raw == "$":
            fields.append("")
        elif raw.startswith("^"):
            try:
                run = int(raw[1:])
            except ValueError:
                return None
            if run < 1 or len(fields) + run > field_count:
                return None
            for _ in range(run):
                fields.append(previous[len(fields)] if len(fields) < len(previous) else None)
        else:
            fields.append(urllib.parse.unquote(raw))
    return (item, fields) if len(fields) == field_count else None


class Relay:
    """One Lightstreamer session, opened on demand and kept while anyone asks."""

    def __init__(self, transport=None):
        self.transport = transport
        self.values = {}       # name -> (value, unix time it was true at)
        self.fields = {}       # item index -> raw fields, for decoding the next update
        self.task = None
        self.last_demand = None
        self.last_line = None
        self.signal_at = None
        self.signal_class = None
        self.connected_at = None
        self.failures = 0
        self.retry_at = 0.0
        self.error = None

    def demand(self):
        self.last_demand = time()
        if self.task is None or self.task.done():
            self.task = asyncio.create_task(self._run())

    def status(self):
        if self.connected_at is None:
            return "reconnecting" if self.failures else "connecting"
        if self.signal_at is None:
            return "connecting"
        live = self.signal_class == SIGNAL_CLASS and time() - self.signal_at < SIGNAL_STALE
        return "live" if live else "no-signal"

    def snapshot(self):
        groups = {}
        for name, (label, unit, group) in ITEMS.items():
            if name in self.values:
                value, at = self.values[name]
                groups.setdefault(group, []).append({"id": name, "label": label, "unit": unit, "value": value, "at": at})
        return {"configured": True, "status": self.status(), "generated": time(), "groups": groups,
                "error": self.error, "source": "NASA ISSLive (Lightstreamer)"}

    def _reset(self):
        self.fields.clear()
        self.values.clear()
        self.signal_at = self.signal_class = self.connected_at = None

    def _on_line(self, line, send_control):
        self.last_line = time()
        if line.startswith("CONOK,"):
            return send_control(line.split(",")[1])
        if line.startswith(("CONERR,", "END,", "LOOP,", "REQERR,")):
            raise ConnectionError(line[:80])
        update = parse_update(line, self.fields.get)
        if not update:
            return None
        item, fields = update
        if item > len(NAMES):
            return None
        name = NAMES[item - 1]
        self.fields[item] = fields
        if self.connected_at and time() - self.connected_at >= STABLE_SESSION:
            self.failures = 0
        stamp, raw, status_class = fields
        if name == SIGNAL_ITEM:
            self.signal_at, self.signal_class = time(), status_class
            return None
        try:
            value = float(raw)
        except (TypeError, ValueError):
            return None
        try:
            at = telemetry_time(float(stamp), time()) if stamp else None
        except ValueError:
            at = None
        self.values[name] = (value, at)
        return None

    async def _session(self, client):
        create = (f"LS_adapter_set={ADAPTER_SET}&LS_cid={CLIENT_ID}&LS_send_sync=false&LS_cause=api"
                  "&LS_content_length=50000000&LS_keepalive_millis=5000")
        headers = {"Content-Type": "application/x-www-form-urlencoded"}
        pending = []

        def send_control(session):
            group = urllib.parse.quote(" ".join(NAMES))
            schema = urllib.parse.quote(" ".join(FIELDS))
            body = (f"LS_reqId=1&LS_op=add&LS_subId=1&LS_mode=MERGE&LS_group={group}&LS_schema={schema}"
                    "&LS_snapshot=true")
            pending.append(client.post(f"{FEED}/control.txt?LS_protocol={PROTOCOL}&LS_session={session}",
                                       content=body, headers=headers))

        async with client.stream("POST", f"{FEED}/create_session.txt?LS_protocol={PROTOCOL}",
                                 content=create, headers=headers) as response:
            response.raise_for_status()
            self.connected_at = self.last_line = time()
            async for line in response.aiter_lines():
                if len(line) > MAX_LINE:
                    continue
                self._on_line(line, send_control)
                while pending:
                    answer = await pending.pop()
                    if not answer.text.startswith("REQOK"):
                        raise ConnectionError(f"Subscription refused: {answer.text[:80]}")
                if time() - self.last_demand > IDLE:
                    return "idle"
        raise ConnectionError("The feed ended the stream.")

    async def _run(self):
        """Keep a session while wanted; back off along the retry ladder after a failure."""
        while self.last_demand and time() - self.last_demand < IDLE:
            wait = self.retry_at - time()
            if wait > 0:
                await asyncio.sleep(min(wait, 5))
                continue
            try:
                timeout = httpx.Timeout(10, read=SILENCE)
                async with httpx.AsyncClient(timeout=timeout, transport=self.transport,
                                             headers={"User-Agent": "Panopta/1.0 (ISS telemetry relay)"}) as client:
                    if await self._session(client) == "idle":
                        break
            except (httpx.HTTPError, ConnectionError, OSError) as error:
                logger.info("ISS telemetry: %s", error)
                self.error = "the connection was lost" if isinstance(error, ConnectionError) else "no connection"
                self._reset()
                self.retry_at = time() + RETRY_LADDER[min(self.failures, len(RETRY_LADDER) - 1)]
                self.failures += 1
        self._reset()


RELAY = Relay()


async def telemetry_layer(client, *_):
    """The ISS at its predicted subpoint with the latest telemetry in its card, for the catalog layer. The first
    answer after the relay wakes up can be empty, so it asks the browser to come back in ten seconds."""
    from app.services.feeds import aviation
    from app.services.feeds.http import FeedError

    if not enabled():
        raise FeedError("ISS telemetry is switched off on this server (ISS_TELEMETRY_ENABLED=0).")
    RELAY.demand()
    features, _ = await aviation.iss(client)
    if not features:
        raise FeedError("The ISS position is not available right now.")
    snap = RELAY.snapshot()
    readings = {}
    for group in snap["groups"].values():
        for item in group:
            value = item["value"]
            readings[f"{item['label']} ({item['unit']})" if item["unit"] else item["label"]] = round(value, 2) if isinstance(value, float) else value
    station = features[0].model_copy(deep=True)
    station.properties.update({"title": "ISS live telemetry", "subtitle": STATUS_LINE.get(snap["status"], snap["status"]),
                               "Telemetry status": snap["status"], **readings})
    note = ("NASA's public ISSLive telemetry (solar array and radiator joints, the Ku-band dish, Canadarm2 and cabin readings), "
            "relayed by this server from one shared feed session. ISSLive publishes no terms of use; shown for personal, non-commercial use.")
    return [station], note, None if readings and snap["status"] in ("live", "no-signal") else 10


STATUS_LINE = {"live": "Live: the station has signal", "no-signal": "Loss of signal: values are the last received",
               "connecting": "Connecting to NASA's feed…", "reconnecting": "Reconnecting to NASA's feed…"}
