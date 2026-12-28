import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { cardModel } from "../../app/views/static/earth/model-card.js";

const models = new URL("../../app/views/static/models/", import.meta.url);
const credits = JSON.parse(readFileSync(new URL("credits.json", models), "utf8"));
const at = (properties, lat = 10) => ({ properties, geometry: { type: "Point", coordinates: [0, lat] } });

test("every card's model file is there and credited", () => {
  const seen = [
    cardModel(at({ title: "ISS (ZARYA)", "NORAD ID": 25544 }), "sat-stations"),
    cardModel(at({ title: "GPS BIIF-1", "NORAD ID": 36585 }), "sat-gps"),
    cardModel(at({ title: "FENGYUN 1C DEB", "NORAD ID": 1 }), "sat-debris"),
    cardModel(at({ title: "Plant", Fuel: "Nuclear" }), "power-plants"),
    cardModel(at({ title: "Dam", "Height (m)": 80 }), "dams"),
    cardModel(at({ title: "Buoy 1" }), "buoys"),
    cardModel(at({ title: "Goldstone" }), "deep-space-network"),
  ];
  for (const spec of seen) {
    assert.ok(credits[spec.file], spec.file);
    assert.ok(existsSync(new URL(`${spec.file}.glb`, models)), spec.file);
  }
  assert.deepEqual(seen.map((spec) => spec.real), [true, false, false, false, false, false, true]);
});

test("what is built in code says so, and things without a model have no section", () => {
  assert.equal(cardModel(at({ title: "STARLINK-1007", "NORAD ID": 44713 }), "sat-starlink").file, null);
  assert.equal(cardModel(at({ title: "STARLINK-1007", "NORAD ID": 44713 }), "sat-starlink").title, "Starlink");
  assert.equal(cardModel(at({ title: "T", "Hub height (m)": 80, "Rotor diameter (m)": 90 }), "wind-turbines").title, "Wind turbine");
  assert.equal(cardModel(at({ title: "Battery", Fuel: "Storage" }), "power-plants"), null);
  assert.equal(cardModel(at({ title: "Quake" }), "earthquakes"), null);
});

test("an iceberg's card keeps its outline but not its true thinness", () => {
  const { stretch } = cardModel(at({ title: "A23", "Length (nmi)": 40, "Width (nmi)": 20 }), "icebergs");
  assert.equal(stretch[0], 1);
  assert.ok(Math.abs(stretch[1] * 977.5 / 1000 - 0.5) < 0.01);
  assert.ok(stretch[2] > 0.1);
});
