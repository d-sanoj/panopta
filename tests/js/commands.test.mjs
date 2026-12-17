// The keyless command bar (commands.js): typed lines become the assistant's own steps without a model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { clauses, matchLayers, needsModel, normalise, parseClause, parseCommand } from "../../app/views/static/earth/commands.js";

const CATALOG = [
  { id: "flights", name: "Flights" }, { id: "earthquakes", name: "Earthquakes (USGS)" }, { id: "active-fires", name: "Active fires" },
  { id: "military-flights", name: "Military aircraft" }, { id: "metar", name: "Airport weather" }, { id: "ais", name: "Ships" },
];
const STORIES = [{ id: "volcanoes-of-iceland", title: "Volcanoes of Iceland" }];

test("normalise and split into clauses", () => {
  assert.equal(normalise("  Please SHOW me “flights”!  "), "show me flights");
  assert.equal(normalise("black and white"), "noir");
  assert.deepEqual(clauses("thermal and earthquakes near Tokyo, north up; then zoom in"), ["thermal", "earthquakes near tokyo", "north up", "zoom in"]);
});

test("layers by name, id and everyday words", () => {
  assert.deepEqual(matchLayers("earthquakes", CATALOG), ["earthquakes"]);
  assert.deepEqual(matchLayers("planes", CATALOG), ["flights"]);
  assert.deepEqual(matchLayers("the military aircraft", CATALOG), ["military-flights"]);
  assert.deepEqual(matchLayers("airport weather", CATALOG), ["metar"]);
  assert.deepEqual(matchLayers("wildfire", CATALOG), ["active-fires"]);
  assert.deepEqual(matchLayers("unicorns", CATALOG), []);
});

test("camera moves, styles and clearing", () => {
  assert.deepEqual(parseClause("zoom in", CATALOG), [{ name: "camera", args: { action: "zoom_in" } }]);
  assert.deepEqual(parseClause("show the whole earth", CATALOG), [{ name: "camera", args: { action: "whole_earth" } }]);
  assert.deepEqual(parseClause("night vision", CATALOG), [{ name: "set_optics", args: { mode: "nvg" } }]);
  assert.deepEqual(parseClause("noir", CATALOG), [{ name: "set_optics", args: { mode: "mono" } }]);
  assert.deepEqual(parseClause("clear all layers", CATALOG), [{ name: "clear_layers", args: {} }]);
});

test("time shifts", () => {
  assert.deepEqual(parseClause("rewind 3 hours", CATALOG), [{ name: "world_clock", args: { shift_minutes: -180 } }]);
  assert.deepEqual(parseClause("forward 2 days", CATALOG), [{ name: "world_clock", args: { shift_minutes: 2880 } }]);
  assert.deepEqual(parseClause("go live", CATALOG), [{ name: "world_clock", args: { live: true } }]);
});

test("following flights and satellites", () => {
  assert.deepEqual(parseClause("follow baw123", CATALOG), [{ name: "follow_flight", args: { call_sign: "BAW123", view: "chase" } }]);
  assert.deepEqual(parseClause("cockpit view of ual1", CATALOG), [{ name: "follow_flight", args: { call_sign: "UAL1", view: "cockpit" } }]);
  assert.equal(parseClause("follow something", CATALOG), null);
  assert.deepEqual(parseClause("ride along with the iss", CATALOG), [{ name: "follow_satellite", args: { name: "iss" } }]);
  assert.deepEqual(parseClause("track hst", CATALOG), [{ name: "follow_satellite", args: { name: "hubble" } }]);
});

test("tools, stories and analyst questions", () => {
  assert.deepEqual(parseClause("can i fly a drone here", CATALOG), [{ name: "drone_check", args: {} }]);
  assert.deepEqual(parseClause("sonar off", CATALOG), [{ name: "sonar", args: { on: false } }]);
  assert.deepEqual(parseClause("play volcanoes of iceland", CATALOG, STORIES), [{ name: "play_story", args: { id: "volcanoes-of-iceland" } }]);
  assert.deepEqual(parseClause("how many flights are there in view", CATALOG),
    [{ name: "analyst_query", args: { layers: ["flights"], aggregate: "count", scope: "view" } }]);
  assert.deepEqual(parseClause("strongest earthquakes near tokyo", CATALOG),
    [{ name: "analyst_query", args: { layers: ["earthquakes"], aggregate: "max", field: "magnitude", near: "tokyo", radius_km: 100 } }]);
  assert.deepEqual(parseClause("which one is the closest", CATALOG),
    [{ name: "analyst_query", args: { follow_up: true, sort_by: "distance", order: "asc", limit: 5 } }]);
  assert.equal(parseClause("highlight the tankers", CATALOG), null);
});

test("a whole line becomes an ordered plan with places in their typed capitals", () => {
  const plan = parseCommand("Thermal and earthquakes near Tokyo, north up, hide flights", CATALOG);
  assert.equal(plan.complete, true);
  assert.deepEqual(plan.steps.map((step) => step.name), ["fly_to_place", "camera", "set_optics", "set_layers"]);
  assert.equal(plan.steps[0].args.place, "Tokyo");
  assert.deepEqual(plan.steps[3].args, { on: ["earthquakes"], off: ["flights"] });
});

test("a place with 'and' in its name is kept whole", () => {
  const plan = parseCommand("fly to Trinidad and Tobago", CATALOG);
  assert.deepEqual(plan, { steps: [{ name: "fly_to_place", args: { place: "Trinidad and Tobago", view: "city" } }], complete: true, unparsed: [] });
});

test("what does not parse is left for a model or the place search", () => {
  const plan = parseCommand("what is the busiest airport", CATALOG);
  assert.equal(plan.complete, false);
  assert.deepEqual(plan.unparsed, ["what is the busiest airport"]);
  assert.equal(needsModel("what is the busiest airport"), true);
  assert.equal(needsModel("show me the biggest ships"), true);
  assert.equal(needsModel("tokyo"), false);
  assert.equal(parseCommand("", CATALOG).complete, false);
});

test("show and fly verbs with places", () => {
  assert.deepEqual(parseClause("show me paris", CATALOG), [{ name: "mark_place", args: { place: "paris" } }]);
  assert.deepEqual(parseClause("show me the busiest airports", CATALOG), null);
  assert.deepEqual(parseClause("take me to mount fuji", CATALOG), [{ name: "fly_to_place", args: { place: "mount fuji", view: "city" } }]);
  assert.deepEqual(parseClause("ships on", CATALOG), [{ name: "set_layers", args: { on: ["ais"] } }]);
});

test("naming or asking about a place marks it; only fly, go or take me travels there", () => {
  const steps = (text) => parseCommand(text, CATALOG).steps;
  assert.deepEqual(steps("where is the Taj Mahal?"), [{ name: "mark_place", args: { place: "Taj Mahal" } }]);
  assert.deepEqual(steps("Where's Petra"), [{ name: "mark_place", args: { place: "Petra" } }]);
  assert.deepEqual(steps("mark Machu Picchu"), [{ name: "mark_place", args: { place: "Machu Picchu" } }]);
  assert.deepEqual(steps("fly to the Taj Mahal"), [{ name: "fly_to_place", args: { place: "the Taj Mahal", view: "city" } }]);
  assert.deepEqual(steps("fly there"), [{ name: "fly_to_place", args: { place: "there", view: "city" } }]);
  assert.deepEqual(steps("clear the marks"), [{ name: "clear_marks", args: {} }]);
  assert.deepEqual(steps("remove pins"), [{ name: "clear_marks", args: {} }]);
  // A bare name is left for the assistant, which marks it.
  assert.equal(parseCommand("taj mahal", CATALOG).complete, false);
  // "where are the earthquakes" is a layer, not a place to mark.
  assert.notDeepEqual(steps("where are the earthquakes")[0]?.name, "mark_place");
});

test("directions become a route, never a place called “directions from …”", () => {
  const steps = (line) => parseCommand(line, CATALOG).steps;
  assert.deepEqual(steps("show the directions from Taj Mahal to charminar"), [{ name: "navigate", args: { from: "Taj Mahal", to: "charminar", mode: "car" } }]);
  assert.deepEqual(steps("walking route to the Louvre"), [{ name: "navigate", args: { to: "the Louvre", mode: "foot" } }]);
  assert.deepEqual(steps("how do I get from Agra to Hyderabad by plane"), [{ name: "navigate", args: { from: "Agra", to: "Hyderabad", mode: "flight" } }]);
  assert.deepEqual(steps("from Paris to Lyon by bike"), [{ name: "navigate", args: { from: "Paris", to: "Lyon", mode: "bike" } }]);
  assert.deepEqual(steps("route to Trinidad and Tobago"), [{ name: "navigate", args: { to: "Trinidad and Tobago", mode: "car" } }]);
  assert.deepEqual(steps("fly to Tokyo"), [{ name: "fly_to_place", args: { place: "Tokyo", view: "city" } }], "flying the camera is not a flight route");
  assert.deepEqual(steps("fly from London to Tokyo"), [{ name: "navigate", args: { from: "London", to: "Tokyo", mode: "flight" } }]);
  // Route words never pass as a place name for "show …" or "where is …".
  assert.equal(parseClause("show me the way to the nearest airport", CATALOG, STORIES), null);
  assert.ok(needsModel("show the distance from here to delhi"));
});


test("current weather has a keyless action, while other questions do not become places", () => {
  const plan = parseCommand("What’s the weather in Hyderabad?", CATALOG);
  assert.deepEqual(plan.steps, [{ name: "weather_here", args: { place: "Hyderabad" } }]);
  assert.equal(plan.complete, true);
  assert.deepEqual(parseCommand("When is the next visible ISS pass over Hyderabad?", CATALOG).steps, [
    { name: "satellite_pass", args: { satellite: "iss", visible: true, place: "Hyderabad" } },
  ]);
  for (const prompt of ["Can I see a meteor from here?", "Explain what the radar colours mean", "What’s the weather in Paris tomorrow?"]) {
    const question = parseCommand(prompt, CATALOG);
    assert.equal(question.complete, false);
    assert.equal(question.unparsed.some(needsModel), true);
  }
});


test("watching a named channel preserves the exact channel and broadcast country", () => {
  for (const prompt of ["Watch BBC News from the United Kingdom", "Show me live BBC News in the United Kingdom",
    "BBC News live from the United Kingdom"]) {
    assert.deepEqual(parseCommand(prompt, CATALOG).steps, [
      { name: "show_live_channel", args: { name: "BBC News", country: "United Kingdom" } },
    ]);
  }
  assert.equal(parseCommand("Show me BBC News in the United Kingdom", CATALOG).complete, false);
});
