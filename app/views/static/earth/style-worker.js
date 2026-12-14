// Paints heat maps for styles.js away from the main thread. Points arrive flat ([lon, lat, weight, ...])
// so they can be handed over without a copy; the picture goes back the same way.
import { heatImage } from "./stylemodel.js";

self.onmessage = ({ data }) => {
  const { id, flat, rect, width, height, stops } = data;
  const points = new Array(flat.length / 3);
  for (let i = 0; i < points.length; i++) points[i] = [flat[i * 3], flat[i * 3 + 1], flat[i * 3 + 2]];
  const rgba = heatImage(points, rect, width, height, stops);
  self.postMessage({ id, rgba }, [rgba.buffer]);
};
