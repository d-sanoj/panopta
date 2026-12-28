// Which spacecraft model a satellite gets (spacecraft.js): its own where there is one, else one of its kind.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SATELLITES } from "../../app/views/static/earth/boxmodels.js";
import { spacecraftModel } from "../../app/views/static/earth/spacecraft.js";

test("a known spacecraft gets its own model", () => {
  const own = { "ISS (ZARYA)": "iss", "ISS (NAUKA)": "iss", "International Space Station": "iss", "POISK": "iss", "CSS (TIANHE-1)": "tiangong", "CREW DRAGON 12": "crew-dragon", "DRAGON CRS-33": "cargo-dragon", "SOYUZ-MS 28": "soyuz",
    "PROGRESS-MS 32": "progress", "CYGNUS NG-23": "cygnus", "HTV-X1": "htv-x", "SHENZHOU-21 (SZ-21)": "shenzhou", "TIANZHOU-9": "tianzhou", HST: "hubble", CXO: "chandra",
    "XMM-NEWTON": "xmm-newton", TESS: "tess", "GOES 16": "goes", "LANDSAT 9": "landsat", AQUA: "aqua", AURA: "aura", "NOAA 21 (JPSS-2)": "suomi-npp", "TDRS 13": "tdrs", "SENTINEL-6A": "sentinel-6", "GRACE-FO 1": "grace" };
  for (const [name, file] of Object.entries(own)) {
    const model = spacecraftModel(name, "sat-active");
    assert.deepEqual([name, model.file, model.real], [name, file, true]);
  }
});

test("wreckage and rocket stages are never drawn as the craft they came from", () => {
  assert.equal(spacecraftModel("ISS DEB", "sat-stations").file, "debris");
  assert.equal(spacecraftModel("SOYUZ-MS DEB").file, "debris");
  assert.equal(spacecraftModel("CZ-2F R/B").file, "stage");
  assert.equal(spacecraftModel("DELTA 2 R/B").real, false);
});

test("any other satellite gets a model of its kind, marked as not the real one", () => {
  const kind = { "NAVSTAR 81": "gnss", "INTELSAT 39": "telecom", "SENTINEL-2A": "standin-telescope", "METEOR-M2 3": "standin-orbiter", "FLOCK 4V-1": "standin-cubesat" };
  for (const [name, file] of Object.entries(kind)) assert.deepEqual([name, spacecraftModel(name).file, spacecraftModel(name).real], [name, file, false]);
  assert.deepEqual([spacecraftModel("STARLINK-1007").file, spacecraftModel("STARLINK-1007").kind], [null, "starlink"]); // drawn in code
  assert.equal(spacecraftModel().file, "standin-orbiter");
  assert.equal(spacecraftModel("AQUARIUS").real, false);
});

test("every model named has its file and a simple one to fall back on", () => {
  for (const [name, layer] of [["ISS (ZARYA)"], ["HST"], ["GSAT0210"], ["SES-14"], ["X", "sat-debris"], ["X", "sat-stations"], ["X", "sat-weather"], ["X", "sat-imaging"]]) {
    const model = spacecraftModel(name, layer);
    assert.ok(existsSync(fileURLToPath(model.url)), model.url);
    assert.ok(SATELLITES[model.kind], model.kind);
  }
});
