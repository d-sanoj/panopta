import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { atZoom, matches, nightPositron, paintLayers, polarAlpha, polarStops, touchesPole } from "../../app/views/static/earth/positron.js";

const asset = name => JSON.parse(readFileSync(new URL(`../../app/views/static/earth/${name}`, import.meta.url)));
const day = asset("positron.json");
const night = nightPositron(day, asset("positron-night.json"));
const byId = style => Object.fromEntries(paintLayers(style).map(layer => [layer.id, layer]));

test("Positron Night keeps the same layers and geometry with other colours", () => {
  assert.equal(day.layers.find(layer => layer.id === "water").paint["fill-color"], "rgb(194, 200, 202)");
  assert.equal(night.layers.find(layer => layer.id === "water").paint["fill-color"], "#656767");
  assert.deepEqual(day.layers.map(layer => layer.id), night.layers.map(layer => layer.id));
});

test("no road, runway or railway keeps its white daytime colour at night", () => {
  const dark = byId(night), light = byId(day);
  for (const id of Object.keys(dark).filter(name => /^(highway|tunnel|railway|aeroway|road)/.test(name))) {
    for (const zoom of [3, 5, 8, 11, 14, 17]) assert.notEqual(dark[id].color(zoom), light[id].color(zoom), `${id} at ${zoom}`);
  }
});

test("every filter in the style is understood", () => {
  for (const { filter, source } of paintLayers(day)) {
    for (const type of [2, 3]) matches(filter, { type, properties: { class: "primary", admin_level: 4, layer: source } });
  }
  assert.throws(() => matches(["within", {}], { type: 2, properties: {} }), /Unsupported style expression/);
});

test("roads go to the layer for their class, and tunnelled rail lines are left out", () => {
  const layers = byId(day);
  const road = (id, properties) => matches(layers[id].filter, { type: 2, properties });
  assert.equal(road("highway_major_inner", { class: "primary" }), true);
  assert.equal(road("highway_major_inner", { class: "motorway" }), false);
  assert.equal(road("highway_motorway_inner", { class: "motorway", brunnel: "tunnel" }), false);
  assert.equal(road("tunnel_motorway_inner", { class: "motorway", brunnel: "tunnel" }), true);
  assert.equal(road("railway", { class: "rail" }), true);
  assert.equal(road("railway", { class: "rail", brunnel: "tunnel" }), false);
  assert.equal(road("boundary_3", { admin_level: 4 }), true);
  assert.equal(road("boundary_3", {}), false);
});

test("widths follow the style's curve, and main roads stay slim", () => {
  const curve = ["interpolate", ["exponential", 1.3], ["zoom"], 10, 2, 20, 20];
  assert.equal(atZoom(curve, 8), 2);
  assert.equal(atZoom(curve, 25), 20);
  assert.ok(atZoom(curve, 15) > 2 && atZoom(curve, 15) < 11);
  assert.equal(atZoom(["interpolate", ["linear"], ["zoom"], 0, 0, 10, 5], 4), 2);
  assert.equal(atZoom(["interpolate", ["linear"], ["zoom"], 5.8, "grey", 6, "white"], 5.9), "grey");
  assert.equal(atZoom("red", 3), "red");
  const { highway_major_inner: road, boundary_2: border } = byId(day);
  assert.ok(road.width(14) < atZoom(curve, 14));
  assert.equal(border.width(3), 1);
});

test("the map fades out only near the poles", () => {
  assert.equal(polarAlpha(0), 0);
  assert.equal(polarAlpha(0.5), 1);
  assert.equal(touchesPole(0.4, 0.5), false);
  assert.equal(touchesPole(0, 0.5), true);
  assert.equal(polarStops(0, 1).length, 2);
});
