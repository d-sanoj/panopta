// The user's own map files (geoimport.js): GPX and KML in full, and files made to do harm.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DOMParser } from "./xml-dom.mjs";
import { boundsOf, createGeoImport, detectFormat, ImportError, readGeoJson, readGpx, readKml, readZip } from "../../app/views/static/earth/geoimport.js";

globalThis.DOMParser = DOMParser;

const kml = (body) => readKml(`<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>${body}</Document></kml>`).features;

test("GPX: waypoints, routes and tracks", () => {
  const { features } = readGpx(`<gpx version="1.1"><metadata><name>All</name></metadata>
    <wpt lat="48.8584" lon="2.2945"><name>Tower</name></wpt><wpt lat="" lon="2"/><wpt lon="2"/><wpt lat="95" lon="2"/>
    <rte><rtept lat="1" lon="2"/><rtept lat="3" lon="4"/></rte><rte><rtept lat="1" lon="2"/></rte>
    <trk><name> Walk </name><trkseg><trkpt lat="1" lon="1"/><trkpt lat="2" lon="2"/></trkseg><trkseg><trkpt lat="5" lon="5"/></trkseg>
      <trkseg><trkpt lat="3" lon="3"/><trkpt lat="4" lon="4"/></trkseg></trk></gpx>`);
  assert.deepEqual(features.map((f) => [f.properties.title, f.properties.Kind, f.geometry]), [
    ["Tower", "Waypoint", { type: "Point", coordinates: [2.2945, 48.8584] }],
    ["Route", "Route", { type: "LineString", coordinates: [[2, 1], [4, 3]] }],
    ["Walk", "Track", { type: "MultiLineString", coordinates: [[[1, 1], [2, 2]], [[3, 3], [4, 4]]] }],
  ]);
  assert.throws(() => readGpx("<kml/>"), (e) => e instanceof ImportError && e.message === "That GPX file has no <gpx> document.");
  assert.throws(() => readGpx("<gpx><wpt></gpx>"), (e) => e.message === "That GPX file is not valid XML.");
});

test("KML: every kind of geometry, at any depth", () => {
  const found = kml(`<Folder><Folder><Placemark><name>P</name><Point><coordinates> 1,2,3 </coordinates></Point></Placemark></Folder></Folder>
    <Placemark><LineString><coordinates>1,2 3, 4, 5
      6,7,8 999,1</coordinates></LineString></Placemark>
    <Placemark><Polygon><outerBoundaryIs><LinearRing><coordinates>0,0 9,0 9,9</coordinates></LinearRing></outerBoundaryIs>
      <innerBoundaryIs><LinearRing><coordinates>1,1 2,1 2,2 1,1</coordinates></LinearRing></innerBoundaryIs></Polygon></Placemark>
    <Placemark><MultiGeometry><Point><coordinates>1,1</coordinates></Point><MultiGeometry><Point><coordinates>2,2</coordinates></Point></MultiGeometry>
      <Model><Link><href>https://example.invalid/a.dae</href></Link></Model></MultiGeometry></Placemark>
    <Placemark><gx:MultiTrack><gx:Track><when>2026-01-01</when><gx:coord>1 2 3</gx:coord><gx:coord>4 5 6</gx:coord></gx:Track></gx:MultiTrack></Placemark>
    <Placemark><name>Nowhere</name></Placemark><NetworkLink><Link><href>https://example.invalid/b.kml</href></Link></NetworkLink>`);
  assert.deepEqual(found.map((f) => f.geometry), [
    { type: "Point", coordinates: [1, 2] },
    { type: "LineString", coordinates: [[1, 2], [3, 4], [6, 7]] },
    { type: "Polygon", coordinates: [[[0, 0], [9, 0], [9, 9], [0, 0]], [[1, 1], [2, 1], [2, 2], [1, 1]]] },
    { type: "GeometryCollection", geometries: [{ type: "Point", coordinates: [1, 1] }, { type: "Point", coordinates: [2, 2] }] },
    { type: "LineString", coordinates: [[1, 2], [4, 5]] },
  ]);
  assert.deepEqual(found.map((f) => f.properties.title), ["P", "Placemark", "Placemark", "Placemark", "Placemark"]);
  assert.throws(() => readKml("<gpx/>"), (e) => e.message === "That KML file has no <kml> document.");
  assert.throws(() => readKml("<kml>"), (e) => e.message === "That KML file is not valid XML.");
});

test("KML: colours of a placemark's own style and of shared ones, and its plain data", () => {
  const point = "<Point><coordinates>1,2</coordinates></Point>";
  const [own, mapped, looped, plain] = kml(`<Style id="a"><LineStyle><color>ff0000ff</color></LineStyle><PolyStyle><color>7f00FF00</color></PolyStyle></Style>
    <StyleMap id="m"><Pair><key>highlight</key><styleUrl>#x</styleUrl></Pair><Pair><key>normal</key><styleUrl>#a</styleUrl></Pair></StyleMap>
    <StyleMap id="l"><Pair><key>normal</key><styleUrl>#l</styleUrl></Pair></StyleMap>
    <Placemark><styleUrl>#a</styleUrl><Style><LineStyle><color>ffff0000</color></LineStyle></Style>${point}</Placemark>
    <Placemark><styleUrl>#m</styleUrl>${point}</Placemark><Placemark><styleUrl>#l</styleUrl>${point}</Placemark>
    <Placemark><name>Field</name><description><![CDATA[<img src="https://example.invalid/x.png">]]></description>
      <ExtendedData><Data name="Area"><value>24 ha</value></Data><Data name="_fill"><value>red</value></Data>
        <Data name="getValue"><value>1</value></Data></ExtendedData>${point}</Placemark>`);
  assert.deepEqual([own, mapped, looped].map(({ properties: p }) => [p._stroke, p._fill]), [["#0000ff", "#00ff00"], ["#ff0000", "#00ff00"], [null, null]]);
  assert.deepEqual(plain.properties, { Area: "24 ha", title: "Field", _stroke: null, _fill: null });
});

test("files made to do harm are read in time, or refused", () => {
  const started = performance.now();
  // Collections and placemarks packed into one another by the thousand.
  const deep = `${'{"type":"GeometryCollection","geometries":['.repeat(3000)}{"type":"Point","coordinates":[1,2]}${"]}".repeat(3000)}`;
  assert.deepEqual(readGeoJson(deep).features[0].geometry, { type: "Point", coordinates: [1, 2] });
  const nested = `${"<MultiGeometry>".repeat(50000)}<Point><coordinates>1,2</coordinates></Point>${"</MultiGeometry>".repeat(50000)}`;
  assert.equal(kml(`<Placemark>${nested}</Placemark>`).length, 1);
  assert.equal(kml(`${"<Placemark><name>x".repeat(5000)}${"</name></Placemark>".repeat(5000)}`).length, 0);
  assert.equal(kml(`<Placemark><LineString><coordinates>${"1".repeat(2e6)} ${",".repeat(1e5)}</coordinates></LineString></Placemark>`).length, 0);
  assert.throws(() => kml(`<Placemark><LineString><coordinates>${"1,2 ".repeat(250_001)}</coordinates></LineString></Placemark>`),
    (e) => e.message === "That file has more than 250,000 positions, the import limit.");
  assert.throws(() => readGpx('<!DOCTYPE gpx [<!ENTITY a "aaaa">]><gpx/>'), /not valid XML/);
  assert.ok(performance.now() - started < 4000, "no part of it takes long");
});

test("names and colours in a file cannot upset the map", () => {
  const read = (properties) => readGeoJson(JSON.stringify({ type: "Feature", properties, geometry: { type: "Point", coordinates: [1, 2, 9] } })).features[0];
  const odd = { stroke: "url(x)", fill: 3, "stroke-width": "wide", "marker-symbol": "../x", _stroke: "x", propertyNames: "x", NAME: "N", ok: false };
  assert.deepEqual(read(odd).properties, { NAME: "N", ok: false, title: "N" });
  assert.deepEqual(read({ stroke: "#fa0", "stroke-width": 2 }).properties, { stroke: "#fa0", "stroke-width": 2, title: "Feature" });
  const many = read(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`${i}`.padStart(80, "k"), i])));
  assert.ok(Object.keys(many.properties).length <= 25 && Object.keys(many.properties).every((key) => key.length <= 60));
  assert.equal(detectFormat("a.constructor"), null);
  assert.equal(detectFormat("x", new TextEncoder().encode("<?xml version='1.0'?><!-- <gpx> --><!DOCTYPE k>\n<k:kml>")), "kml");
});

test("a box round a quarter of a million positions", () => {
  const coordinates = Array.from({ length: 250_000 }, (_, i) => [i / 2000, i / 5000]);
  assert.deepEqual(boundsOf({ features: [{ geometry: { type: "GeometryCollection", geometries: [{ type: "LineString", coordinates }] } }] }),
    { west: 0, south: 0, east: 249_999 / 2000, north: 249_999 / 5000 });
});

test("ZIP64 and cut-off archives are refused in words", async () => {
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(10, 0xffff, true);
  await assert.rejects(readZip(new Uint8Array(end.buffer)), /newer kind of zip/);
  end.setUint16(10, 1, true);
  end.setUint32(16, 500, true);
  await assert.rejects(readZip(new Uint8Array(end.buffer)), /not a real KMZ/);
});

test("the import manager says what is wrong with a file", async (t) => {
  const before = { window: globalThis.window, document: globalThis.document };
  t.after(() => Object.assign(globalThis, before));
  globalThis.window = new EventTarget();
  const node = () => Object.assign(new EventTarget(), { dataset: {} });
  globalThis.document = { createElement: node, body: { append() {} } };
  const said = [], imports = createGeoImport({ viewer: {} }, { say: (text) => said.push(text) });
  const huge = { name: "big.kml", size: 60e6 };
  const lost = { name: "gone.gpx", size: 5, arrayBuffer: async () => { throw new Error("gone"); } };
  t.mock.method(console, "warn", () => {});
  await imports.add([new File(["hello"], "notes.txt"), new File([], "empty.kml"), huge, lost, new File(['{"type":"FeatureCollection","features":[]}'], "a.json"),
    new File(["PK not a zip"], "b.kmz")]);
  assert.deepEqual(said, ["notes.txt: That kind of file cannot be opened. Use GeoJSON, KML, KMZ or GPX.", "empty.kml: That file is empty.", "big.kml: That file is larger than 50 MB.",
    "gone.gpx: That GPX file could not be read.", "a.json: That file holds no places, lines or areas.", "b.kmz: That file is not a real KMZ."]);
});
