// Minimal icons (glyphmap.js): every named icon exists in the shapes file, families of layers share
// one, and mixed feeds pick an icon per feature.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LAYER_GLYPHS, SUBTYPE_SETS, featureGlyph, glyphFor } from "../../app/views/static/earth/glyphmap.js";
import { CATEGORIES, PICK_FROM, TOPICS, placeLayers } from "../../app/views/static/earth/sidebar-topics.js";

const shapes = JSON.parse(readFileSync(new URL("../../app/views/static/earth/minimal-glyphs.json", import.meta.url), "utf8"));

test("every icon a layer or topic names is in the shapes file", () => {
  for (const [id, name] of Object.entries(LAYER_GLYPHS)) assert.ok(shapes[name], `${id} → ${name}`);
  for (const [, , glyph] of TOPICS) assert.ok(shapes[glyph], glyph);
  for (const [, glyph] of CATEGORIES) assert.ok(shapes[glyph], glyph);
  for (const [name, [box, ...paths]] of Object.entries(shapes)) {
    assert.ok(box > 0 && paths.length, name);
    for (const d of paths) assert.match(d, /^[Mm]/, name);
  }
});

test("families of layers share an icon", () => {
  assert.equal(glyphFor({ id: "sat-starlink", category: "Flights & space" }), "satellite");
  assert.equal(glyphFor({ id: "brand-new-stream", category: "Live radio & streams" }), "broadcast");
  assert.equal(glyphFor({ id: "on511-cameras", category: "Cameras" }), "camera");
  assert.equal(glyphFor({ id: "brand-new", category: "Hazards" }), "alert");
  assert.equal(glyphFor({ id: "library-x", category: "Data Library", library_family: "imagery" }), "photo");
  assert.equal(glyphFor(null), "globe");
});

test("disaster feeds get an icon per kind", () => {
  assert.equal(featureGlyph("gdacs", { title: "M 6.1", subtitle: "Orange alert · Earthquake" }), "quake");
  assert.equal(featureGlyph("natural-events", { title: "Wildfire in Oregon" }), "fire");
  assert.equal(featureGlyph("copernicus-ems", { Event: "Flood" }), "flood");
  assert.equal(featureGlyph("gdacs", { subtitle: "Red alert · Tropical cyclone" }, -15), "cyclone-south");
  assert.equal(featureGlyph("cyclones", { title: "Storm" }, -20), "cyclone-south");
  assert.equal(featureGlyph("cyclones", { title: "Storm" }, 20), null);
});

test("power plants, crime, roads, stops and vehicles", () => {
  assert.equal(featureGlyph("power-plants", { Fuel: "Nuclear" }), "nuclear");
  assert.equal(featureGlyph("power-plants", { Fuel: "Gas" }), "fire");
  assert.equal(featureGlyph("power-plants", { Fuel: "Hydro" }), "drop");
  assert.equal(featureGlyph("uk-crime", { title: "Bicycle theft" }), "bicycle");
  assert.equal(featureGlyph("uk-crime", { title: "Other theft" }), "handbag");
  assert.equal(featureGlyph("autobahn", { Type: "Stau" }), "jam");
  assert.equal(featureGlyph("california-traffic", { title: "I-5 · Lane closure" }), "cone");
  assert.equal(featureGlyph("british-stations", { "Stop type": "Ferry terminal" }), "ship");
  assert.equal(featureGlyph("scooters", { Type: "bicycle" }), "bicycle");
  assert.equal(featureGlyph("solar-storms", { Kind: "Coronal mass ejection" }), "cme");
  assert.equal(featureGlyph("earthquakes", { title: "anything" }), null);
});

test("current weather picks sun, cloud, rain or snow", () => {
  assert.equal(featureGlyph("weather", { "Precipitation (mm)": 0, "Cloud Cover (%)": 5 }), "sun");
  assert.equal(featureGlyph("weather", { "Precipitation (mm)": 0, "Cloud Cover (%)": 90 }), "cloud");
  assert.equal(featureGlyph("weather", { "Precipitation (mm)": 1.2, "Cloud Cover (%)": 90, "Temperature 2M (°C)": 8 }), "rain");
  assert.equal(featureGlyph("weather", { "Precipitation (mm)": 1.2, "Temperature 2M (°C)": -3 }), "snow");
});

test("every sub-type rule names a real icon", () => {
  for (const rules of Object.values(SUBTYPE_SETS)) for (const [, name] of rules) assert.ok(shapes[name], name);
});

test("topics are unique and every category has one", () => {
  const ids = TOPICS.map(([id]) => id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of PICK_FROM) assert.ok(ids.includes(id), id);
  assert.deepEqual([...new Set(TOPICS.map((row) => row[3]))], CATEGORIES.map((_, index) => index), "topics run in category order");
  assert.ok(TOPICS.every((row) => row[4].length));
});

test("the sidebar places every layer once, even one no topic names", () => {
  const catalog = ["sat-brand-new", "brand-new", "brand-new-cams", "flights", "london-cameras"]
    .map((id) => ({ id, category: id.endsWith("cams") || id.endsWith("cameras") ? "Cameras" : "Hazards" }));
  const placed = Object.fromEntries(placeLayers(catalog).map((topic) => [topic.id, topic.groups.flatMap((group) => group.ids)]));
  assert.deepEqual(placed, { aircraft: ["flights"], satellites: ["sat-brand-new"], cameras: ["london-cameras", "brand-new-cams"], other: ["brand-new"] });
});
