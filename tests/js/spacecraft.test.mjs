// Which spacecraft model a satellite gets (spacecraft.js): its own where there is one, else one of its kind.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SATELLITES } from "../../app/views/static/earth/boxmodels.js";
import { modelFiles, spacecraftModel } from "../../app/views/static/earth/spacecraft.js";

const models = new URL("../../app/views/static/models/", import.meta.url);

test("a known spacecraft gets its own model", () => {
  const space = { "ISS (ZARYA)": "iss", "ISS (NAUKA)": "iss", "International Space Station": "iss", "POISK": "iss", "CSS (TIANHE-1)": "tiangong", "CREW DRAGON 12": "crew-dragon", "DRAGON CRS-33": "cargo-dragon", "SOYUZ-MS 28": "soyuz",
    "PROGRESS-MS 32": "progress", "CYGNUS NG-23": "cygnus", "HTV-X1": "htv-x", "SHENZHOU-21 (SZ-21)": "shenzhou", "TIANZHOU-9": "tianzhou", HST: "hubble", CXO: "chandra",
    "XMM-NEWTON": "xmm-newton", TESS: "tess", "GOES 16": "goes", "LANDSAT 9": "landsat", AQUA: "aqua", AURA: "aura", "NOAA 21 (JPSS-2)": "suomi-npp", "TDRS 13": "tdrs", "SENTINEL-6A": "sentinel-6", "SENTINEL-1C": "sentinel-1", "JWST": "james-webb", "GRACE-FO 1": "grace" };
  const own = { "STARLINK-1007": "starlink-v2-mini", "ONEWEB-0012": "oneweb", "IRIDIUM 106": "iridium-next", "GPS BIII-1  (PRN 04)": "gps-iii", "GPS BIIF-1  (PRN 25)": "gps-iif", "COSMOS 2456 (730)": "glonass-m", "BEIDOU-3 M1 (C19)": "beidou-3-meo",
    "SENTINEL-2A": "sentinel-2", "FLOCK 4V-1": "planet-dove", "METEOR-M2 3": "meteor-m", "HIMAWARI-9": "himawari-8-9", "USA 354 StarSh": "starlink-v2-mini" };
  for (const [folder, names] of [["space", space], ["satellites", own]]) {
    for (const [name, file] of Object.entries(names)) {
      const model = spacecraftModel(name, "sat-active");
      assert.deepEqual([name, model.file, model.real], [name, `${folder}/${file}`, true]);
    }
  }
});

test("wreckage and rocket stages are never drawn as the craft they came from", () => {
  assert.equal(spacecraftModel("ISS DEB", "sat-stations").file, "space/debris");
  assert.equal(spacecraftModel("SOYUZ-MS DEB").file, "space/debris");
  assert.equal(spacecraftModel("STARLINK-1007 DEB").file, "space/debris");
  assert.equal(spacecraftModel("DELTA 2 R/B").real, false);
  assert.match(spacecraftModel("SL-16 R/B").file, /zenit-sl16$/);
});

test("names that only look alike are kept apart", () => {
  assert.notEqual(spacecraftModel("ISS OBJECT XK").file, "space/iss"); // something let go from the station
  assert.doesNotMatch(spacecraftModel("CENTAURI-1").file, /centaur/); // a small satellite, not the rocket stage
  assert.doesNotMatch(spacecraftModel("COSMOS 2543").file, /glonass/); // only a number in brackets makes it a GLONASS
  assert.equal(spacecraftModel("AQUARIUS").real, false);
});

test("any other satellite gets a model of its kind, marked as not the real one", () => {
  assert.equal(spacecraftModel("NAVSTAR 81").real, false);
  // Several makers build this fleet, and the name does not say which: the model is one of them.
  assert.deepEqual([spacecraftModel("SDA_602").file, spacecraftModel("SDA_602").real], ["satellites/sda-transport-york", false]);
  assert.deepEqual([spacecraftModel().file, spacecraftModel().real], ["space/standin-orbiter", false]);
});

test("every model has its file, a credit, and a simple one to fall back on; no file is left unused", () => {
  const files = modelFiles();
  for (const file of files) assert.ok(existsSync(new URL(`${file}.glb`, models)), file);
  const there = readdirSync(new URL("satellites/", models)).filter((name) => name.endsWith(".glb")).map((name) => `satellites/${name.slice(0, -4)}`);
  assert.ok(there.length >= 175);
  assert.deepEqual(there.filter((file) => !files.includes(file)), []);
  for (const name of ["skin.png", "skin-metal.png"]) assert.ok(existsSync(new URL(`satellites/${name}`, models)));
  for (const [name, layer] of [["ISS (ZARYA)"], ["HST"], ["GSAT0210"], ["SES-14"], ["X", "sat-debris"], ["X", "sat-stations"], ["X", "sat-weather"], ["X", "sat-imaging"]]) {
    const model = spacecraftModel(name, layer);
    assert.ok(existsSync(fileURLToPath(model.url)), model.url);
    assert.ok(SATELLITES[model.kind], model.kind);
  }
});
