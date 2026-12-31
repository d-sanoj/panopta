// How near and how far the zoom goes from something that moves, and how large a satellite's model is drawn on the way.
// Only numbers and plain vectors, so it can be tested without a globe.

/** An aircraft in flight view or a route drive: from beside it to a country's height above it. */
export const FLIGHT_REACH = { nearest: 15, farthest: 5e6 };
/** From the Earth's centre: the whole Earth is a dot and the geostationary belt a small ring. */
export const MAX_DISTANCE = 6e8;
/** Zooming towards a selected satellite, the camera holds on to it from here in and lets go again from there out. The
 * gap between the two keeps a small wobble of the wheel from switching back and forth. */
export const HOLD_WITHIN = 3e6;
export const LET_GO_BEYOND = 6e6;
/** From here out a satellite is its icon again: a model of the same size on the screen would cover its orbit. */
export const MODEL_WITHIN = 1.2e7;

/** The next distance for a zoom step. It stops at the ends, but never jumps to one that has been passed already. */
export function zoomedDistance(distance, logScale, { nearest, farthest }) {
  const next = distance * Math.exp(logScale);
  return logScale < 0 ? Math.max(Math.min(nearest, distance), next) : Math.min(Math.max(farthest, distance), next);
}

/** The smallest size of a satellite's model on the screen, in pixels: large up close, about an icon far out. */
export function modelPixels(distance, most = 150) {
  const NEAR = 1.2e6, FAR = 8e6, LEAST = Math.min(44, most);
  const out = Math.min(1, Math.max(0, Math.log(Math.max(1, distance) / NEAR) / Math.log(FAR / NEAR)));
  return Math.round(most - (most - LEAST) * out);
}

/**
 * Where a camera has to stand to have the thing in the middle while it keeps looking the same way. `direction` and `up`
 * are the camera's, in the east-north-up frame of the thing. Seen steeply from above the heading is read from `up`: which
 * way the direction leans there says little, and following it would spin the map. The view is kept half a degree off the
 * vertical, where the compass would spin too.
 */
export function holdOffset(direction, up, range) {
  const flat = Math.hypot(direction.x, direction.y);
  const heading = direction.z < -0.85 ? Math.atan2(up.x, up.y) : direction.z > 0.85 ? Math.atan2(-up.x, -up.y) : Math.atan2(direction.x, direction.y);
  const most = 89.5 * Math.PI / 180;
  const pitch = Math.max(-most, Math.min(most, Math.atan2(direction.z, flat)));
  const level = Math.cos(pitch) * range;
  return { x: -Math.sin(heading) * level, y: -Math.cos(heading) * level, z: -Math.sin(pitch) * range };
}
