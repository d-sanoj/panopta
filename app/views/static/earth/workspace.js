// What the assistant has added to the map: graphics of its own, and one list of changes for undo. Searches and their
// results belong to globe-results.js; opening a shared selection shows the rows the server kept and reads no feed.
import { Cesium } from "./scene.js";

const isPoint = (row) => Number.isFinite(row.lon) && Number.isFinite(row.lat);
const identities = { norad_id: "NORAD ID", icao_address: "ICAO address", mmsi: "MMSI", observation_id: "_observation_id" };

export function identity(row) {
  for (const [field, key] of Object.entries(identities)) {
    if (row[field] != null && String(row[field]).trim()) return { key, value: String(row[field]).toLowerCase() };
  }
  return null;
}

export function createWorkspace({ earth }, showMatches) {
  const viewer = earth.viewer;
  const edits = [];
  const state = () => ({ changes: edits.map((edit) => edit.name) });

  async function draw(name, rows, options, signal, geometry = null) {
    const color = Cesium.Color.fromCssColorString(options.color ?? "#ffbc62");
    if (!color || !color.alpha) throw new Error("Use a visible CSS color.");
    const features = geometry?.features ?? rows.map((row) => ({
      type: "Feature", properties: { title: row.title },
      geometry: isPoint(row) ? { type: "Point", coordinates: [row.lon, row.lat] } : row.geometry,
    }));
    if (!features.length || features.some((f) => !f.geometry)) throw new Error("No drawable geometry was returned.");
    const source = options.buffer_km ? new Cesium.CustomDataSource() : await Cesium.GeoJsonDataSource.load({ type: "FeatureCollection", features }, {
      clampToGround: true, stroke: color, fill: color.withAlpha(0.22), markerColor: color,
      markerSize: Math.max(14, Math.min(64, Number(options.size) || 32)), strokeWidth: 3,
    });
    if (options.buffer_km) {
      const meters = options.buffer_km * 1000;
      for (const row of rows) source.entities.add({
        position: Cesium.Cartesian3.fromDegrees(row.lon, row.lat),
        ellipse: { semiMajorAxis: meters, semiMinorAxis: meters, material: color.withAlpha(0.22) },
      });
    }
    const entities = source.entities.values;
    if (!entities.length) throw new Error("No map entities were created.");
    for (const entity of entities) {
      if (entity.billboard) entity.billboard.disableDepthTestDistance = 50000;
      if (options.labels && entity.position) entity.label = { text: String(entity.properties?.title?.getValue() ?? name).slice(0, 80),
        font: "14px sans-serif", pixelOffset: new Cesium.Cartesian2(0, -44), showBackground: true,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND };
    }
    signal.throwIfAborted();
    source.name = "Assistant · " + name;
    await viewer.dataSources.add(source);
    const remove = () => viewer.dataSources.remove(source, true);
    if (signal.aborted || !viewer.dataSources.contains(source)) {
      remove();
      throw new Error("Drawing cancelled.");
    }
    viewer.scene.requestRender();
    return { remove, count: entities.length };
  }

  /** A selection another app saved: shown as it was, and taken back like any other change. */
  function openSnapshot(snapshot) {
    const shown = showMatches(snapshot);
    journal({ name: snapshot.layer, what: "results", remove: shown.close });
  }

  // --- One list of changes, shared with the plan runner, so "undo" always means the latest one -------------
  // what: "results" | "graphic" | "follow" | "camera" | "layer". Camera moves in a row count as one.
  function journal(edit) {
    if (edit.what === "camera" && edits.at(-1)?.what === "camera") edit.remove = edits.pop().remove;
    edits.push(edit);
    if (edits.length > 40) edits.splice(edits.findIndex((old) => old.what === "camera" || old.what === "layer"), 1);
  }

  function undoLast() {
    // A change the person has since undone by hand says so, and the one before it is taken back instead.
    while (edits.length) {
      const edit = edits.pop();
      if (edit.remove() === false) continue;
      viewer.scene.requestRender();
      return edit.name;
    }
    return null;
  }

  /** What undoLast would take back, in words, and what would be there again. */
  const latest = () => (edits.length ? { name: edits.at(-1).name, back: edits.at(-1).back ?? null } : null);

  // Forget the latest change of a kind without reversing it: "stop following" has already ended it.
  function forget(what) {
    const at = edits.findLastIndex((edit) => edit.what === what);
    if (at >= 0) edits.splice(at, 1);
  }

  // Remove everything drawn here. The camera and the layers switched on as asked stay as they are.
  function clearAll() {
    const mine = edits.filter((edit) => !["camera", "layer"].includes(edit.what));
    edits.length = 0;
    for (const edit of mine.reverse()) edit.remove({ still: true });
    return mine.length;
  }

  return { state, openSnapshot, draw, journal, undoLast, latest, forget, clearAll };
}
