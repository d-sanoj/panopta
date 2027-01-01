// Paints heat maps for styles.js away from the main thread. Points arrive flat ([lon, lat, weight, ...])
// so they can be handed over without a copy. Where the browser has OffscreenCanvas the picture is also
// encoded here, because encoding it on the main thread froze the globe for seconds on big layers.
import { heatImage } from "./stylemodel.js";

self.onmessage = async ({ data }) => {
  const { id, flat, rect, width, height, stops, scale } = data;
  const points = new Array(flat.length / 3);
  for (let i = 0; i < points.length; i++) points[i] = [flat[i * 3], flat[i * 3 + 1], flat[i * 3 + 2]];
  const rgba = heatImage(points, rect, width, height, stops, undefined, scale);
  if (typeof OffscreenCanvas === "function") {
    try {
      const canvas = new OffscreenCanvas(width, height);
      canvas.getContext("2d").putImageData(new ImageData(rgba, width, height), 0, 0);
      const blob = await canvas.convertToBlob({ type: "image/png" });
      self.postMessage({ id, blob });
      return;
    } catch {
      // Fall through and send the raw pixels; the main thread encodes them instead.
    }
  }
  self.postMessage({ id, rgba }, [rgba.buffer]);
};
