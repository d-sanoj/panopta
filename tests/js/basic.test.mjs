// The search box: places and one layer's switch, and no way to anything else.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADDRESS_NOTES, PRESS_ENTER, createBasic, layerState } from "../../app/views/static/earth/basic.js";

const place = (title, subtitle, lon = 1, lat = 2) => ({ properties: { title, subtitle, Zoom: 5 }, geometry: { type: "Point", coordinates: [lon, lat] } });
function harness(answer) {
  const did = [], states = { earthquakes: { layer: { id: "earthquakes", name: "Earthquakes" }, selected: false, status: "off" } };
  const basic = createBasic({ lookUp: async () => { if (answer instanceof Error) throw answer; return answer; }, layerOf: (id) => states[id],
    setLayer: (id, on) => { did.push([id, on]); states[id].selected = on; states[id].status = on ? "loading" : "off"; return true; }, flyToPlace: (to) => did.push(["fly", to.title]) });
  return { basic, did, states };
}

test("one exact place is picked, several are offered and none is travelled to", async () => {
  const one = harness({ places: [place("India", "Country")], layers: [], exact: 0 });
  const found = await one.basic.search("India", { submitted: true });
  assert.deepEqual(one.did, [], "searching moves nothing");
  assert.equal(found.pick.run(), "Going to India.");
  assert.deepEqual(one.did, [["fly", "India"]]);
  const two = harness({ places: [place("Hyderabad", "City · IN"), place("Hyderabad", "City · PK")], layers: [], exact: null });
  const choice = await two.basic.search("Hyderabad", { submitted: true });
  assert.equal(choice.pick, null);
  assert.deepEqual(choice.rows.map((row) => row.sub), ["City · IN", "City · PK"]);
  assert.equal(choice.note, "Choose one of these.");
});

test("a switch says what changed, works twice the same way and does not claim the data came", async () => {
  const { basic, did, states } = harness({ switch: { layer: "earthquakes", on: true } });
  const { pick } = await basic.search("turn on Earthquakes", { submitted: true });
  assert.equal(pick.run(), "Earthquakes switched on.");
  assert.equal((await basic.search("turn on Earthquakes", { submitted: true })).pick.run(), "Earthquakes was already switched on.");
  assert.deepEqual(did, [["earthquakes", true], ["earthquakes", true]]);
  assert.equal(layerState(states.earthquakes), "On · loading");
  assert.equal(layerState({ selected: true, status: "error", error: "USGS did not answer" }), "On · not loading: USGS did not answer");
  assert.equal(layerState({ selected: false }), "Off");
  assert.equal(layerState(undefined), "Unavailable");
});

test("a bare layer name lists the switch without using it", async () => {
  const { basic, did } = harness({ layers: ["earthquakes"], places: [], exact: null });
  const { rows, pick } = await basic.search("earthquakes", { submitted: true });
  assert.equal(pick, null);
  assert.deepEqual([rows[0].sub, rows[0].hint], ["Off", "Turn on"]);
  assert.deepEqual(did, []);
});

test("a request, an empty answer and a failed lookup are three different things, and none of them acts", async () => {
  for (const [answer, note] of [[{ notice: "Search finds places." }, "Search finds places."], [{ places: [], layers: [] }, "No place or layer has that name."],
    [{ places: [], layers: [], failed: "The place search failed: timeout" }, "The place search failed: timeout"], [new Error("The server could not be reached."), "The search failed: The server could not be reached."]]) {
    const { basic, did } = harness(answer);
    const found = await basic.search("show flights in India and Japan only", { submitted: true });
    assert.deepEqual([found.rows, found.pick, found.note], [[], null, note]);
    assert.deepEqual(did, []);
  }
});

test("an answer naming an action, a plan or an unknown layer gives nothing to run", async () => {
  const { basic, did } = harness({ steps: [{ do: "show" }], action: "navigate", layers: ["no-such-layer"], places: [{ properties: {}, geometry: null }], exact: 0 });
  assert.deepEqual((await basic.search("x", { submitted: true })).rows, []);
  assert.deepEqual(did, []);
});

test("a confirmed house flies with its pin, a missing number says so, and typing never reports a failure", async () => {
  const house = place("8 Marienplatz", "Munich, Germany");
  Object.assign(house.properties, { "House number": "8", "Locality verified": true, Source: "OpenStreetMap (Nominatim)", Pin: "Exact" });
  const went = [];
  const make = (answer) => createBasic({ lookUp: async () => answer, layerOf: () => null, setLayer: () => false, flyToPlace: (to) => went.push(to) });
  const { pick } = await make({ places: [house], exact: 0, address: "found" }).search("Marienplatz 8, München", { submitted: true });
  assert.equal(pick.run(), "Located 8 Marienplatz · Munich, Germany · OpenStreetMap, exact");
  assert.equal(went[0].address, true);
  assert.equal((await make({ places: [house], exact: null, address: "found" }).search("x", { submitted: true })).note, ADDRESS_NOTES.found);
  assert.equal((await make({ places: [place("Coupure", "Ghent")], exact: null, address: "missing" }).search("x", { submitted: true })).note, ADDRESS_NOTES.missing);
  for (const answer of [{ places: [], failed: "The place search failed: Photon" }, { places: [] }]) assert.equal((await make(answer).search("Marienplatz 8")).note, PRESS_ENTER);
  assert.equal((await make({ places: [place("Berlin", "City")] }).search("Berl")).note, "");
});
