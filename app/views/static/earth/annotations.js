import { TO_HORIZON } from "./farside.js";
import { Cesium } from "./scene.js";
import { getJSON } from "./net.js";

const LAYER = { id: "shared-annotations", name: "Shared annotation", color: "#ff6bd6", sources: [] };

export function createAnnotations(earth, { api, onRemove }) {
  const data = new Cesium.CustomDataSource(LAYER.id);
  earth.viewer.dataSources.add(data);
  let seen = null;
  let pending = false;
  let timer;

  function draw(pin) {
    const color = Cesium.Color.fromCssColorString(pin.color);
    const feature = {
      type: "Feature",
      geometry: { type: "Point", coordinates: [pin.lon, pin.lat] },
      properties: { title: pin.label, subtitle: pin.note, Author: pin.author, Created: pin.created },
    };
    const points = Array.isArray(pin.points) ? pin.points.filter((p) => Number.isFinite(p?.[0]) && Number.isFinite(p?.[1])) : [];
    const flat = points.flatMap(([lon, lat]) => [lon, lat]);
    const shape = pin.kind === "line" && points.length >= 2 ? {
      polyline: { positions: Cesium.Cartesian3.fromDegreesArray(flat), width: 3, material: color, clampToGround: true },
    } : pin.kind === "area" && points.length >= 3 ? {
      polygon: { hierarchy: Cesium.Cartesian3.fromDegreesArray(flat), material: color.withAlpha(0.28),
        classificationType: Cesium.ClassificationType.BOTH },
      polyline: { positions: Cesium.Cartesian3.fromDegreesArray([...flat, flat[0], flat[1]]), width: 2, material: color, clampToGround: true },
    } : {
      point: {
        color, pixelSize: 11, outlineColor: Cesium.Color.WHITE, outlineWidth: 2,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: TO_HORIZON,
      },
    };
    if (pin.kind === "line" || pin.kind === "area") feature.properties.Shape = `${pin.kind === "line" ? "Line" : "Area"}, ${points.length} points`;
    const entity = data.entities.add({
      id: String(pin.id),
      position: Cesium.Cartesian3.fromDegrees(pin.lon, pin.lat),
      ...shape,
      label: {
        text: pin.label, font: "600 13px system-ui", showBackground: true,
        backgroundColor: Cesium.Color.fromCssColorString("#07141de8"),
        pixelOffset: new Cesium.Cartesian2(0, -15), verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: TO_HORIZON,
        distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 850000),
      },
    });
    entity.pick = { kind: "annotation", feature, layer: LAYER, key: entity.id };
  }

  async function refresh() {
    if (document.hidden || pending) return;
    pending = true;
    try {
      const board = await getJSON(`${api}/annotations`, { signal: AbortSignal.timeout(8000) });
      if (!Array.isArray(board?.annotations)) return;
      const byId = new Map(board.annotations.map((pin) => [String(pin.id), pin]));
      let changed = false;
      for (const entity of [...data.entities.values]) {
        if (byId.get(entity.id)?.created === entity.pick.feature.properties.Created) continue;
        data.entities.remove(entity);
        onRemove(entity.pick.feature);
        changed = true;
      }

      const previous = seen;
      seen = Number(board.cleared) || 0;
      let flyTo = null;
      for (const pin of board.annotations) {
        seen = Math.max(seen, pin.id);
        if (!data.entities.getById(String(pin.id))) {
          draw(pin);
          changed = true;
        }
        if (previous !== null && pin.id > previous && pin.fly && (!flyTo || pin.id > flyTo.id)) flyTo = pin;
      }
      if (changed) earth.governor.kick();
      if (flyTo && !document.hidden) {
        const { lon, lat, zoom } = flyTo;
        earth.flyTo({ lon, lat, range: Math.max(120, 4e7 / 2 ** zoom), pitch: -40 });
      }
    } catch {
      // Retain the last successful board while the server reconnects.
    } finally {
      pending = false;
    }
  }

  // Changes are pushed over a server-sent event stream; polling stays on as a slow safety net, and
  // speeds back up whenever the stream is down.
  let stream = null;
  let live = false;
  function connect() {
    if (stream || !window.EventSource) return;
    stream = new EventSource(`${api}/annotations/stream`);
    stream.addEventListener("change", () => { live = true; refresh(); });
    stream.onerror = () => {
      live = false;
      if (stream?.readyState === EventSource.CLOSED) { stream = null; setTimeout(() => { if (!document.hidden) connect(); }, 10000); }
    };
  }
  function disconnect() {
    stream?.close();
    stream = null;
    live = false;
  }

  function schedule() {
    clearInterval(timer);
    if (document.hidden) { disconnect(); return; }
    connect();
    refresh();
    // Poll every 5 s while the stream is down; with it up, re-read every 30 s in case an event was missed.
    let ticks = 0;
    timer = setInterval(() => { ticks += 1; if (!live || ticks % 6 === 0) refresh(); }, 5000);
  }

  // Start after the initial globe flight has been queued.
  document.addEventListener("visibilitychange", schedule);
  schedule();
  return { refresh, data };
}
