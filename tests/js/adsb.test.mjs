// ADS-B decoding (adsb.js), checked against the worked examples of "The 1090 MHz Riddle" (Junzi Sun):
// the same frames, the same call sign, position and velocity a published decoder gets.
import { test } from "node:test";
import assert from "node:assert/strict";
import { crc, decode, extractFrames, globalPosition, hexToBytes, localPosition, magnitude, nl, synthesize, Tracker } from "../../app/views/static/earth/adsb.js";

const IDENT = "8D4840D6202CC371C32CE0576098";
const EVEN = "8D40621D58C382D690C8AC2863A7";
const ODD = "8D40621D58C386435CC412692AD6";
const VELOCITY = "8D485020994409940838175B284F";
const near = (actual, expected, within, what) => assert.ok(Math.abs(actual - expected) <= within, `${what}: ${actual} is not within ${within} of ${expected}`);

test("CRC-24 is zero for a clean frame and not for a corrupted one", () => {
  assert.equal(crc(hexToBytes(IDENT)), 0);
  const broken = hexToBytes(IDENT);
  broken[5] ^= 0x10;
  assert.notEqual(crc(broken), 0);
  assert.equal(decode(broken), null);
});

test("identification gives the call sign", () => {
  assert.deepEqual(decode(hexToBytes(IDENT)), { icao: "4840D6", kind: "ident", callsign: "KLM1023" });
});

test("airborne position frames carry altitude and CPR halves", () => {
  const even = decode(hexToBytes(EVEN));
  const odd = decode(hexToBytes(ODD));
  assert.equal(even.icao, "40621D");
  assert.equal(even.altitude, 38000);
  assert.equal(even.odd, false);
  assert.equal(odd.odd, true);
  assert.equal(even.lat, 93000);
  assert.equal(odd.lat, 74158);
});

test("a global fix from an even and odd pair", () => {
  const even = { ...decode(hexToBytes(EVEN)), at: 1 };
  const odd = { ...decode(hexToBytes(ODD)), at: 0 };
  const fix = globalPosition(even, odd);
  near(fix.lat, 52.2572, 0.0001, "latitude");
  near(fix.lon, 3.9194, 0.0001, "longitude");
});

test("a local fix against a nearby reference", () => {
  const fix = localPosition(decode(hexToBytes(EVEN)), { lat: 52.258, lon: 3.918 });
  near(fix.lat, 52.2572, 0.0001, "latitude");
  near(fix.lon, 3.9194, 0.0001, "longitude");
});

test("airborne velocity gives speed, track and climb", () => {
  const v = decode(hexToBytes(VELOCITY));
  assert.equal(v.kind, "velocity");
  assert.equal(v.speed, 159);
  near(v.track, 182.9, 0.05, "track");
  assert.equal(v.vertical, -832);
});

test("longitude zones", () => {
  assert.equal(nl(0), 59);
  assert.equal(nl(52.25), 36);
  assert.equal(nl(87), 2);
  assert.equal(nl(-89), 1);
});

test("frames survive the radio: synthesize, then find them again in the samples", () => {
  const frames = [IDENT, EVEN, ODD, VELOCITY].map(hexToBytes);
  const found = extractFrames(magnitude(synthesize(frames)));
  assert.deepEqual(found.map((bytes) => Buffer.from(bytes).toString("hex").toUpperCase()), [IDENT, EVEN, ODD, VELOCITY]);
});

test("the tracker builds one track per aircraft and refuses impossible jumps", () => {
  const tracker = new Tracker();
  tracker.add(decode(hexToBytes(EVEN)), 1000);
  const track = tracker.add(decode(hexToBytes(ODD)), 2000);
  near(track.position.lat, 52.2659, 0.001, "paired latitude");
  assert.equal(track.altitude, 38000);
  assert.equal(tracker.add(null), null);
  // A position 400 km away one second later is a bad decode, not a jet.
  const before = { ...track.position };
  tracker.add({ icao: "40621D", kind: "position", altitude: 38000, odd: false, lat: 1000, lon: 1000 }, 3000);
  assert.deepEqual(tracker.tracks.get("40621D").position, before);
  tracker.add(decode(hexToBytes(IDENT)), 2500);
  assert.equal(tracker.list().find((t) => t.icao === "4840D6").callsign, "KLM1023");
  assert.ok(!("even" in tracker.list()[0]), "CPR halves stay inside the tracker");
  tracker.prune(2500 + 61_000);
  assert.equal(tracker.tracks.size, 0);
});

test("with a receiver, one frame is enough, and a far-off global fix is refused", () => {
  const amsterdam = new Tracker({ receiver: { lat: 52.3, lon: 4.76 } });
  const first = amsterdam.add(decode(hexToBytes(EVEN)), 1000);
  near(first.position.lat, 52.2572, 0.0001, "local latitude");
  // A receiver in Sydney decodes the lone frame locally (CPR is ambiguous, so it lands near Sydney); the
  // Dutch position the pair implies is 16,000 km off, beyond radio range, and is not taken.
  const sydney = new Tracker({ receiver: { lat: -33.9, lon: 151.2 } });
  const local = { ...sydney.add(decode(hexToBytes(EVEN)), 1000).position };
  assert.deepEqual(sydney.add(decode(hexToBytes(ODD)), 2000).position, local);
  assert.ok(local.lat < 0);
});
