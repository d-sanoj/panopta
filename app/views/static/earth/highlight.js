// Lights up the ground a selected thing stands on, in the logo's yellow: the true outline of an airport or a country, the
// area of a warning, the whole of a cable, or, where nothing more is known than a spot, a ring on the land itself. It
// lies on the terrain and on 3D buildings, and clicks go through it to what is under it.

import { Cesium } from "./scene.js";
import { ACCENT } from "./palette.js";
import { circle } from "./sites.js";

const MOST_FILLED = 12000; // points: a larger area gets its outline only

export function createHighlights(earth) {
  const { scene } = earth;
  const canFill = Cesium.GroundPrimitive.isSupported(scene), canLine = Cesium.GroundPolylinePrimitive.isSupported(scene);
  const tint = (alpha) => Cesium.ColorGeometryInstanceAttribute.fromColor(Cesium.Color.fromCssColorString(ACCENT).withAlpha(alpha));

  function positions(ring) {
    const out = [];
    for (const [lon, lat] of ring) {
      const spot = Cesium.Cartesian3.fromDegrees(lon, lat);
      if (!out.length || !Cesium.Cartesian3.equalsEpsilon(spot, out.at(-1), 0, 0.05)) out.push(spot);
    }
    return out;
  }

  /** `areas` are polygons (rings), `lines` { ring, alpha, width }. Gives { show(on), remove() }. */
  function draw(areas, lines) {
    const made = [];
    const add = (primitive) => made.push(scene.groundPrimitives.add(primitive));
    const fills = areas.flatMap(({ rings, alpha }) => {
      const [outer, ...holes] = rings.map(positions);
      if (!(outer?.length > 3)) return [];
      return [new Cesium.GeometryInstance({
        geometry: new Cesium.PolygonGeometry({ polygonHierarchy: new Cesium.PolygonHierarchy(outer, holes.filter((hole) => hole.length > 3).map((hole) => new Cesium.PolygonHierarchy(hole))) }),
        attributes: { color: tint(alpha) },
      })];
    });
    if (canFill && fills.length) {
      add(new Cesium.GroundPrimitive({ geometryInstances: fills, allowPicking: false, asynchronous: true,
        classificationType: Cesium.ClassificationType.BOTH, appearance: new Cesium.PerInstanceColorAppearance({ flat: true, translucent: true }) }));
    }
    const strokes = lines.flatMap(({ ring, alpha, width }) => {
      const along = positions(ring);
      return along.length < 2 ? [] : [new Cesium.GeometryInstance({ geometry: new Cesium.GroundPolylineGeometry({ positions: along, width }), attributes: { color: tint(alpha) } })];
    });
    if (canLine && strokes.length) {
      add(new Cesium.GroundPolylinePrimitive({ geometryInstances: strokes, allowPicking: false, asynchronous: true,
        classificationType: Cesium.ClassificationType.BOTH, appearance: new Cesium.PolylineColorAppearance() }));
    }
    scene.requestRender();
    return {
      show(on) { for (const one of made) one.show = on; scene.requestRender(); },
      remove() { for (const one of made.splice(0)) scene.groundPrimitives.remove(one); scene.requestRender(); },
    };
  }

  // A soft, wide line under a sharp one reads on snow, on water and on a city at night alike.
  const edge = (ring) => [{ ring, alpha: 0.28, width: 9 }, { ring, alpha: 0.95, width: 2.5 }];

  return {
    /** Any GeoJSON area or line. */
    area(geometry) {
      const { type, coordinates } = geometry ?? {};
      if (type === "LineString" || type === "MultiLineString") return draw([], (type === "LineString" ? [coordinates] : coordinates).flatMap(edge));
      const parts = type === "Polygon" ? [coordinates] : type === "MultiPolygon" ? coordinates : [];
      const size = parts.reduce((sum, rings) => sum + rings.reduce((all, ring) => all + ring.length, 0), 0);
      return draw(size > MOST_FILLED ? [] : parts.map((rings) => ({ rings, alpha: 0.16 })), parts.flatMap((rings) => rings.flatMap(edge)));
    },
    /** A spot without a known shape: a disc with a clear rim, a fainter ring around it and its exact middle. */
    spot(lon, lat, radius, wide = radius) {
      const rim = circle(lon, lat, radius, wide);
      return draw([{ rings: [rim], alpha: 0.14 }, { rings: [circle(lon, lat, radius * 0.07, Math.min(radius, wide) * 0.07, 24)], alpha: 0.9 }],
        [...edge(rim), { ring: circle(lon, lat, radius * 1.45, wide * 1.45), alpha: 0.4, width: 1.5 }]);
    },
  };
}

/**
 * Flies to a thing whose outline may still be on its way. It waits a moment for it, so that the first flight already goes
 * to the right view. When it comes later and is much larger than the view, the camera steps back to it, unless the person
 * has moved the map meanwhile. `frame(outline, late)` gives the flight for an outline, or for null the one without; null
 * to stay where the camera is.
 */
export async function flyWithOutline(earth, asked, frame, { still = () => true, wait = 800 } = {}) {
  const { camera } = earth.viewer;
  const late = Symbol("late");
  const first = await Promise.race([asked, new Promise((resolve) => { setTimeout(() => resolve(late), wait); })]);
  if (!still()) return;
  const flight = frame(first === late ? null : first);
  if (flight) earth.flyTo(flight);
  if (first !== late || !flight || !await earth.arrival) return;
  const stood = Cesium.Cartesian3.clone(camera.positionWC);
  const outline = await asked;
  if (!outline || !still() || Cesium.Cartesian3.distance(stood, camera.positionWC) > 1) return;
  const better = frame(outline, true);
  if (better?.range > flight.range * 1.4) earth.flyTo(better);
}
