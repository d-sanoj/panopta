// The globe's pure geometry and planning helpers: sensor swaths, the CCTV gizmo, the awareness compass,
// orbit colours, the world clock, Smart layers' bands and plans, and the network helpers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { stripOutlines, bearing, destination, reachOnGround, offNadirForIncidence, viewStrips } from "../../app/views/static/earth/swath.js";
import { aimPatch, turnBetween, bearingOf, placeAlong, meetPlane, readHandle, ringAngle } from "../../app/views/static/earth/cctvgizmo.js";
import { compassPoint, compassXY } from "../../app/views/static/earth/awareness.js";
import { regimeColor } from "../../app/views/static/earth/space.js";
import { createMapClock, offsetText, RANGE_MS, solarTime } from "../../app/views/static/earth/clock.js";
import { bandFor, membersAt, nextBand, plan, profileOf } from "../../app/views/static/earth/smart.js";
import { distanceKm, getJSON, HttpError, isShortPlusCode, placeSearchUrl, resolvePlace } from "../../app/views/static/earth/net.js";

const near = (actual, expected, within = 1e-6) => assert.ok(Math.abs(actual - expected) <= within, `${actual} is not within ${within} of ${expected}`);

// --- swaths ---------------------------------------------------------------------------------------

test("ground range and off-nadir angles", () => {
  assert.equal(reachOnGround(700, 0), 0);
  near(reachOnGround(700, 30), 412.1, 0.1);
  assert.equal(reachOnGround(700, 80), null); // past the horizon
  assert.equal(reachOnGround(0, 10), null);
  near(offNadirForIncidence(700, 0), 0);
  assert.ok(offNadirForIncidence(700, 40) < 40);
});

test("swath bands for imagers, radars and geostationary", () => {
  const imager = viewStrips({ view: "strip", swathKm: 290, tiltDeg: 20 }, 786);
  assert.deepEqual(imager.swath, [{ fromKm: -145, toKm: 145 }]);
  near(imager.reach[0].toKm, 290, 10);
  const radar = viewStrips({ view: "side", sides: "right", reachDeg: [20, 45], stripDeg: [29, 46], swathKm: 250 }, 693);
  assert.equal(radar.reach.length, 1);
  assert.ok(radar.reach[0].fromKm > 0 && radar.swath[0].fromKm > 0);
  const both = viewStrips({ view: "side", sides: "both", usualSide: "left", reachDeg: [20, 45], stripDeg: [29, 46], swathKm: 250 }, 693);
  assert.ok(both.reach.length === 2 && both.swath[0].toKm < 0);
  assert.deepEqual(viewStrips({ view: "disk" }, 35786), { swath: [], reach: [] });
  assert.deepEqual(viewStrips(null, 700), { swath: [], reach: [] });
});

test("bearings and destinations on a sphere", () => {
  near(bearing([0, 0], [0, 10]), 0);
  near(bearing([0, 0], [10, 0]), 90);
  const [lon, lat] = destination([0, 0], 90, 111.195);
  near(lon, 1, 1e-3);
  near(lat, 0, 1e-9);
  near(destination([179.5, 0], 90, 111.195)[0], -179.5, 1e-3); // across the antimeridian
});

test("band polygons split at the antimeridian and at gaps", () => {
  const track = [[170, 0, 700, 0], [175, 0, 700, 30], [179, 0, 700, 60], [-177, 0, 700, 90], [-173, 0, 700, 120], [-160, 0, 700, 5000], [-155, 0, 700, 5030]];
  const rings = stripOutlines(track, { fromKm: -50, toKm: 50 });
  assert.equal(rings.length, 3);
  for (const ring of rings) assert.deepEqual(ring[0], ring.at(-1));
});

test("a radar's strip is shown only where it is known, and a reach only below the horizon", () => {
  const radar = { view: "side", sides: "both", reachDeg: [20, 45], stripDeg: [29, 46], swathKm: 250 };
  assert.deepEqual(viewStrips(radar, 693).swath, [], "either side, and neither is the usual one");
  assert.deepEqual(viewStrips({ ...radar, sides: "right", swathKm: 30 }, 693).swath, [], "a range to place a strip in, not a strip");
  const [right, left] = viewStrips(radar, 693).reach;
  assert.deepEqual([left.fromKm, left.toKm], [-right.toKm, -right.fromKm]);
  assert.deepEqual(viewStrips({ view: "side", swathKm: 10 }, 693), { swath: [], reach: [] });
  assert.deepEqual(viewStrips({ view: "agile", swathKm: null, tiltDeg: 80 }, 693), { swath: [], reach: [] });
  assert.deepEqual(viewStrips({ view: "strip", swathKm: 185 }, NaN), { swath: [], reach: [] });
});

test("a band lies at its distances to the right of the flight, and meets itself at the antimeridian", () => {
  const north = Array.from({ length: 5 }, (_, i) => [10, i * 2, 700, i * 30]);
  const [ring] = stripOutlines(north, { fromKm: 100, toKm: 200 });
  assert.equal(ring.length, 11);
  near(distanceKm({ lon: 10, lat: 4 }, { lon: ring[2][0], lat: ring[2][1] }), 100, 0.1);
  near(bearing([10, 4], ring[2]), 90, 0.5);
  const over = stripOutlines([[178, 10, 700, 0], [-179, 12, 700, 30], [-176, 14, 700, 60]], { fromKm: -400, toKm: 400 });
  assert.equal(over.length, 2);
  const cut = (part, side) => part.filter(([lon]) => lon === side).map(([, lat]) => lat).sort();
  const west = over.find((part) => part.some(([lon]) => lon === 180)), east = over.find((part) => part.some(([lon]) => lon === -180));
  assert.ok(new Set(cut(west, 180)).size === 2);
  assert.deepEqual(new Set(cut(west, 180)), new Set(cut(east, -180)));
});

test("a wide band over a pole keeps every ring in order", () => {
  const track = [];
  for (let i = 0; i <= 240; i++) {
    const u = (i / 240) * 2 * Math.PI, tilt = (98 * Math.PI) / 180;
    const lon = (Math.atan2(Math.cos(tilt) * Math.sin(u), Math.cos(u)) * 180) / Math.PI - i * 0.1;
    track.push([((lon + 540) % 360) - 180, (Math.asin(Math.sin(tilt) * Math.sin(u)) * 180) / Math.PI, 700, i * 25]);
  }
  const rings = stripOutlines(track, { fromKm: -1450, toKm: 1450 });
  assert.equal(rings.filter((ring) => ring.length === 5).length, 2, "one step over each pole stands alone");
  for (const ring of rings.filter((part) => part.length > 5)) {
    for (let i = 1; i < ring.length; i++) assert.ok(Math.abs(ring[i][0] - ring[i - 1][0]) < 180.001 && Math.abs(ring[i][0]) <= 180 && Math.abs(ring[i][1]) <= 90);
  }
  assert.deepEqual(stripOutlines(null, { fromKm: 0, toKm: 1 }), []);
  assert.deepEqual(stripOutlines([[0, 0, 700, 0], [0, 0, 700, 30]], { fromKm: 0, toKm: 1 }), []); // it does not move
});

// --- CCTV gizmo and compass ------------------------------------------------------------------------

test("gizmo ray maths", () => {
  const x = { x: 1, y: 0, z: 0 }, y = { x: 0, y: 1, z: 0 }, z = { x: 0, y: 0, z: 1 }, o = { x: 0, y: 0, z: 0 };
  near(placeAlong({ x: 5, y: -3, z: 2 }, y, o, x), 5);
  assert.equal(placeAlong(o, x, { x: 0, y: 1, z: 0 }, x), null);
  assert.deepEqual(meetPlane({ x: 0, y: 0, z: 10 }, { x: 0, y: 0, z: -1 }, o, z), { x: 0, y: 0, z: 0 });
  assert.equal(meetPlane({ x: 0, y: 0, z: 10 }, { x: 0, y: 0, z: 1 }, o, z), null); // behind the ray
  assert.equal(meetPlane(o, x, o, z), null); // grazing
  near(ringAngle({ x: 0, y: 2, z: 0 }, o, x, y), Math.PI / 2);
});

test("gizmo handles read the pointer and change one part of the aim", () => {
  const aim = { heading: 90, pitch: -8, fov: 60, range: 200, mast: 10 };
  const down = { x: 0, y: 0, z: -1 }, above = (x, y) => ({ x, y, z: 50 });
  near(readHandle("heading", above(5, 0), down, aim), 90);
  near(readHandle("range", above(30, 40), down, aim), 50);
  near(readHandle("fov-left", above(0, -9), down, aim), 180);
  near(readHandle("up", { x: 0, y: -20, z: 7 }, { x: 0, y: 1, z: 0 }, aim), 7);
  near(readHandle("pitch", { x: 10, y: -20, z: 10 }, { x: 0, y: 1, z: 0 }, aim), 45); // it looks east, seen from the south
  assert.equal(readHandle("range", above(0, 0), { x: 1, y: 0, z: 0 }, aim), null);
  assert.deepEqual(aimPatch("heading", aim, 270.2), { heading: 0 });
  assert.deepEqual(aimPatch("heading", aim, -100), { heading: 350 });
  assert.deepEqual(aimPatch("pitch", aim, -200), { pitch: -60 });
  assert.deepEqual([aimPatch("range", aim, 1e6), aimPatch("range", aim, 1e6, "alertca-cameras")], [{ range: 3000 }, { range: 30000 }]);
  assert.deepEqual([aimPatch("fov-left", aim, -10), aimPatch("fov-right", aim, -100)], [{ fov: 80 }, { fov: 5 }]);
  assert.deepEqual([aimPatch("up", aim, 1.26), aimPatch("east", aim, -1000), aimPatch("north", aim, 0.04)], [{ mast: 11.3 }, { offsetEast: -900 }, { offsetNorth: 0 }]);
});

test("bearings and compass points", () => {
  near(bearingOf(1, 0), 90);
  near(bearingOf(-1, 0), 270);
  assert.equal(turnBetween(350, 10), 20);
  assert.equal(turnBetween(10, 350), -20);
  assert.equal(turnBetween(0, 180), 180);
  assert.equal(compassPoint(0), "N");
  assert.equal(compassPoint(-45), "NW");
  assert.equal(compassPoint(359), "N");
  assert.equal(compassPoint(200), "SSW");
  assert.deepEqual(compassXY(0, 0, 100), [60, 60]);
  const [east, y] = compassXY(90, 400, 100);
  near(east, 112);
  near(y, 60);
});

test("orbit regime colours", () => {
  assert.deepEqual([400, 20200, 35786, 400000].map(regimeColor), ["#7be5fb", "#8ff0a4", "#ffc56b", "#c79bff"]);
});

// --- world clock ---------------------------------------------------------------------------------

test("the world clock seeks, plays, pauses and goes live", () => {
  let wall = 1_000_000_000_000, perf = 0;
  const clock = createMapClock({ wall: () => wall, perf: () => perf });
  const events = [];
  const stop = clock.subscribe((state, kind) => events.push(kind));
  assert.equal(clock.live, true);
  clock.seek(wall + 2000); // within five seconds of now: still live
  assert.equal(clock.live, true);
  clock.shift(-3600_000);
  assert.equal(clock.offset, -3600_000);
  clock.play(60);
  perf += 1000;
  assert.equal(clock.now(), wall - 3600_000 + 60_000);
  clock.setRate(3600);
  perf += 1000;
  assert.equal(clock.offset, -3600_000 + 60_000 + 3600_000);
  clock.pause();
  clock.pause();
  clock.seek(wall + 5 * RANGE_MS); // clamped to +48 h
  assert.equal(clock.offset, RANGE_MS);
  clock.play(86400);
  perf += 1000;
  clock.tick(); // past the end: it stops there
  assert.equal(clock.playing, false);
  clock.goLive();
  stop();
  clock.shift(-60_000);
  assert.deepEqual(events, ["live", "seek", "play", "rate", "pause", "seek", "play", "pause", "live"]);
});

test("offsets and solar time", () => {
  assert.equal(offsetText(20_000), "now");
  assert.equal(offsetText(-(2 * 3600_000 + 5 * 60_000)), "−2 h 05 min");
  assert.equal(offsetText(27 * 3600_000), "+1 day 3 h");
  assert.equal(offsetText(48 * 3600_000), "+2 days");
  assert.equal(offsetText(-7 * 60_000), "−7 min");
  assert.equal(solarTime(Date.UTC(2026, 0, 1, 12), 90), "18:00");
  assert.equal(solarTime(Date.UTC(2026, 0, 1, 1), -30), "23:00");
});

// --- Smart layers ---------------------------------------------------------------------------------

test("view bands with hysteresis", () => {
  assert.equal(bandFor(10_000_000), 0);
  assert.equal(bandFor(1_000_000), 2);
  assert.equal(bandFor(1000), 6);
  assert.equal(bandFor(NaN), null);
  assert.equal(nextBand(null, 1_000_000), 2);
  assert.equal(nextBand(2, 790_000), 2); // just under a bound: no flapping
  assert.equal(nextBand(2, 600_000), 3);
  assert.equal(nextBand(3, 850_000), 3);
  assert.equal(nextBand(3, 1_000_000), 2);
  assert.equal(nextBand(4, NaN), 4);
});

test("group members follow the view's coverage", () => {
  assert.deepEqual(membersAt("ais", { lat: 60, lon: 20 }), ["baltic-ais", "norway-ships"]);
  assert.deepEqual(membersAt("ais", null), []);
  assert.deepEqual(membersAt("flights", null), ["flights"]);
  assert.ok(membersAt("cameras", { lat: 51.5, lon: -0.1 }).includes("london-cameras"));
});

test("a plan enables by priority within the cap and budget, and retires what no longer fits", () => {
  const city = plan({ band: 6, lookAt: { lat: 51.5, lon: -0.1 } });
  assert.deepEqual(city.enable.slice(0, 4), ["flights", "military-flights", "london-roadworks", "transit"]);
  assert.ok(city.deferred.includes("london-cameras"), "cameras wait for a long dwell");
  assert.ok(city.skipped.some((s) => s.id === "ais" && s.reason === "coverage"));
  const capped = plan({ band: 6, lookAt: { lat: 51.5, lon: -0.1 }, profile: "constrained", includeLongDwell: true });
  assert.ok(capped.skipped.some((s) => s.id === "cameras" && s.reason === "profile"));
  const user = plan({ band: 0, enabled: new Set(["flights"]), lockedOff: new Set(["satellites"]), coolingDown: new Set(["active-fires"]) });
  const reasons = Object.fromEntries(user.skipped.map((s) => [s.id, s.reason]));
  assert.deepEqual([reasons.flights, reasons.satellites, reasons["active-fires"]], ["already-on", "locked-off", "cooldown"]);
  const zoomedOut = plan({ band: 0, auto: new Set(["transit", "bikeshare"]), protectedIds: new Set(["bikeshare"]) });
  assert.deepEqual(zoomedOut.retire, ["transit"]);
  assert.ok(zoomedOut.skipped.some((s) => s.id === "bikeshare" && s.reason === "selected"));
  assert.deepEqual(plan({ band: 9 }), { enable: [], retire: [], deferred: [], skipped: [] });
  const tight = plan({ band: 0, hydrated: new Set(Array.from({ length: 30 }, (_, i) => `x${i}`)), profile: "constrained" });
  assert.ok(tight.skipped.some((s) => s.reason === "budget"));
});

test("device profiles", () => {
  assert.equal(profileOf({ matchMedia: () => ({ matches: true }) }), "constrained");
  assert.equal(profileOf({ navigator: { deviceMemory: 4 } }), "constrained");
  assert.equal(profileOf({ navigator: { deviceMemory: 16 } }), "desktop");
  assert.equal(profileOf({}), "desktop");
});

// --- network helpers ----------------------------------------------------------------------------

function fakeFetch(routes) {
  return async (url) => {
    const reply = routes(String(url));
    if (reply instanceof Error) throw reply;
    return { ok: reply.status < 400, status: reply.status, text: async () => reply.body };
  };
}

test("getJSON turns every kind of failure into a readable message", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = fakeFetch((url) => ({
    "/ok": { status: 200, body: '{"a":1}' }, "/empty": { status: 200, body: "" }, "/html": { status: 200, body: "<html>" },
    "/detail": { status: 502, body: '{"detail":"USGS is down."}' }, "/list": { status: 422, body: '{"detail":[{"msg":"bad lat"},{"msg":"bad lon"}]}' },
    "/busy": { status: 429, body: "<html>" }, "/odd": { status: 418, body: "" },
  })[url] ?? new TypeError("Failed to fetch"));
  assert.deepEqual(await getJSON("/ok"), { a: 1 });
  assert.equal(await getJSON("/empty"), null);
  const message = async (url) => { try { await getJSON(url); } catch (error) { assert.ok(error instanceof HttpError); return [error.status, error.message]; } };
  assert.deepEqual(await message("/html"), [200, "The server sent something that is not data. Try again in a moment."]);
  assert.deepEqual(await message("/detail"), [502, "USGS is down."]);
  assert.deepEqual(await message("/list"), [422, "bad lat; bad lon"]);
  assert.deepEqual(await message("/busy"), [429, "Too many requests just now. Try again in a moment."]);
  assert.deepEqual(await message("/odd"), [418, "The server answered 418."]);
  assert.deepEqual(await message("/down"), [0, "The server could not be reached. Check that it is running."]);
  globalThis.fetch = async () => { throw Object.assign(new Error("stop"), { name: "AbortError" }); };
  await assert.rejects(getJSON("/x"), { name: "AbortError" });
});

test("distances, plus codes and place search URLs", () => {
  near(distanceKm({ lat: 51.5072, lon: -0.1276 }, { lat: 48.8566, lon: 2.3522 }), 344, 1);
  assert.equal(isShortPlusCode("9C3W+XQ London"), true);
  assert.equal(isShortPlusCode("London"), false);
  assert.equal(placeSearchUrl("/api/v1", "Springfield", { lat: 42.1, lon: -72.59 }), "/api/v1/places?q=Springfield&near=42.1000%2C-72.5900");
  assert.equal(placeSearchUrl("/api/v1", "x".repeat(150)).length, "/api/v1/places?q=".length + 100);
});

test("resolvePlace: coordinates, hints and the nearest match", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const point = (lon, lat, title, Kind) => ({ geometry: { type: "Point", coordinates: [lon, lat] }, properties: { title, Kind } });
  globalThis.fetch = fakeFetch((url) => {
    const q = new URL(url, "http://x").searchParams.get("q");
    if (q === "Apple Park") return { status: 200, body: JSON.stringify([point(28.1, -26.1, "Apple Park, South Africa")]) };
    if (q === "Nowhere") return { status: 404, body: '{"detail":"No place."}' };
    if (q === "Down") return { status: 502, body: "" };
    return { status: 200, body: JSON.stringify({ features: [{ geometry: { type: "Polygon" } }, point(2.35, 48.86, "Paris")] }) };
  });
  assert.deepEqual(await resolvePlace("/api", "48.85, 2.35"), { name: "48.85, 2.35", lat: 48.85, lon: 2.35 });
  assert.deepEqual(await resolvePlace("/api", "Paris"), { name: "Paris", lon: 2.35, lat: 48.86, kind: undefined, subtitle: undefined });
  const cupertino = { lat: 37.3349, lon: -122.009 };
  assert.deepEqual(await resolvePlace("/api", "Apple Park", cupertino), { name: "Apple Park", ...cupertino, approximate: true });
  assert.deepEqual(await resolvePlace("/api", "Down", cupertino), { name: "Down", ...cupertino, approximate: true });
  await assert.rejects(resolvePlace("/api", "Nowhere"), /could not find a place called “Nowhere”/);
  await assert.rejects(resolvePlace("/api", "x"), /Which place/);
  assert.deepEqual(await resolvePlace("/api", "", { lat: 1, lon: 2 }), { name: "There", lat: 1, lon: 2 });
  assert.deepEqual((await resolvePlace("/api", "Paris", { lat: 0, lon: 0 })).name, "Paris"); // 0,0 is not a usable hint
});

test("resolvePlace: an address is looked for near the hint but never moved to it", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const asked = [];
  globalThis.fetch = fakeFetch((url) => {
    asked.push(new URL(url, "http://x").searchParams.get("near"));
    return { status: 502, body: "" };
  });
  await assert.rejects(resolvePlace("/api", "6600 McKinney Ranch Pkwy, McKinney TX", { lat: 33.2, lon: -96.7 }));
  assert.deepEqual(asked, ["33.2000,-96.7000"]);
});

test("resolvePlace: a street is not given for a house number that is not on it", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const street = { geometry: { type: "Point", coordinates: [3.71, 51.05] }, properties: { title: "Coupure", missing_number: "9457" } };
  globalThis.fetch = fakeFetch(() => ({ status: 200, body: JSON.stringify([street]) }));
  await assert.rejects(resolvePlace("/api", "Coupure 9457, Gent"), /House number 9457 is not on the map there/);
});
