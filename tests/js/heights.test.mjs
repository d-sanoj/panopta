import { test } from "node:test";
import assert from "node:assert/strict";
import { AIRBORNE_METRES, flatHeights, isAirborne, towerOf, wantsLayer } from "../../app/views/static/earth/heights.js";
import { isGeographic, pointTint, tileUrl } from "../../app/views/static/earth/layermodel.js";

const line = (coordinates) => ({ type: "Feature", geometry: { type: "LineString", coordinates }, properties: {} });
const turbine = (hub, rotor) => ({ type: "Feature", geometry: { type: "Point", coordinates: [-100, 35] },
  properties: { "Hub height (m)": hub, "Rotor diameter (m)": rotor } });

test("a meteor path high in the sky is airborne, a flat or low line is not", () => {
  assert.equal(isAirborne(line([[10, 45, 98000], [10.2, 45.1, 84000]])), true);
  assert.equal(isAirborne(line([[10, 45], [10.2, 45.1]])), false);
  assert.equal(isAirborne(line([[10, 45, AIRBORNE_METRES - 1], [10.2, 45.1, 20]])), false);
  assert.equal(isAirborne({ geometry: { type: "MultiLineString", coordinates: [[[0, 0, 5]], [[1, 1, 90000], [2, 2, 80000]]] } }), true);
  assert.equal(isAirborne({ geometry: null }), false);
  assert.equal(isAirborne(null), false);
});

test("flatHeights skips broken points and carries the last known height", () => {
  assert.deepEqual(flatHeights([[1, 2, 100], [3, 4], ["x", 5, 6], [5, 95, 1], [6, 7, 200]]), [1, 2, 100, 3, 4, 100, 6, 7, 200]);
  assert.deepEqual(flatHeights(undefined), []);
});

test("towerOf reads a turbine and rejects impossible sizes", () => {
  assert.deepEqual(towerOf(turbine(90, 120)), { lon: -100, lat: 35, hub: 90, rotor: 120 });
  assert.deepEqual(towerOf(turbine(90, -1)), { lon: -100, lat: 35, hub: 90, rotor: null });
  assert.equal(towerOf(turbine(0, 100)), null);
  assert.equal(towerOf(turbine(900, 100)), null);
  assert.equal(towerOf(line([[0, 0, 90000], [1, 1, 80000]])), null);
});

test("the renderer takes airborne layers and all-turbine layers only", () => {
  assert.equal(wantsLayer([line([[0, 0], [1, 1]]), line([[0, 0, 90000], [1, 1, 80000]])]), true);
  assert.equal(wantsLayer([turbine(80, 100), turbine(95, 110)]), true);
  assert.equal(wantsLayer([turbine(80, 100), { geometry: { type: "Point", coordinates: [0, 0] }, properties: {} }]), false);
  assert.equal(wantsLayer([]), false);
});

test("point icons use a feature's own plain hex colour and fall back otherwise", () => {
  assert.equal(pointTint({ _tint: "#FFAA00" }, "#123456"), "#ffaa00");
  assert.equal(pointTint({ _color: "#00ff00" }, "#123456"), "#00ff00");
  assert.equal(pointTint({ _tint: "red" }, "#123456"), "#123456");
  assert.equal(pointTint({ _tint: "#fff" }, "#123456"), "#123456");
  assert.equal(pointTint({ _tint: "rgba(1,2,3,0.5)" }, "#123456"), "#123456");
  assert.equal(pointTint(undefined, "#123456"), "#123456");
});

test("an EPSG:4326 WMS template becomes a degrees bounding box on a geographic grid", () => {
  const template = "https://x.example/wms?srs=EPSG:4326&bbox={bbox-epsg-4326}&width=256";
  assert.equal(isGeographic(template), true);
  assert.equal(isGeographic("https://x.example/wms?bbox={bbox-epsg-3857}"), false);
  const url = tileUrl({ mode: "tiles", refresh: 86400, tiles: [template] }, template);
  assert.match(url, /bbox=\{westDegrees\},\{southDegrees\},\{eastDegrees\},\{northDegrees\}&/);
  assert.doesNotMatch(url, /_v=|_refresh=/);
});
