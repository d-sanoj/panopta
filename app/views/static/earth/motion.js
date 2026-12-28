// When and how often things that move are placed. Plain functions, no Cesium.

/**
 * The time of the frame being drawn, in ms like performance.now(). Reading the clock again for each thing would put
 * them at different moments: at orbital speed one millisecond is 8 metres, which shakes what flies side by side.
 */
export const frameTime = () => globalThis.document?.timeline?.currentTime ?? performance.now();

let offset = null;
/** The world time of the frame being drawn, in ms like Date.now(), without its uneven steps. */
export function frameDate() {
  const now = Date.now() - performance.now();
  if (offset === null || Math.abs(now - offset) > 50) offset = now; // first use, or the computer slept or was set right
  return offset + frameTime();
}

const RATES = [12, 20, 30, 60];
/**
 * Frames a second at which something crossing the screen at `pixels` a second looks smooth, between `least` and `most`.
 * A step of up to a pixel and a half is not seen, so what is far away does not keep the graphics card busy.
 */
export function smoothRate(pixels, least, most = 60) {
  const wanted = Math.max(least, pixels / 1.5);
  return Math.min(most, wanted <= least ? least : RATES.find((rate) => rate >= wanted) ?? 60);
}
