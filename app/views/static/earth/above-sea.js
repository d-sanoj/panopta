// Heights above the sea over an area, for the code of a drawing. The globe's own terrain counts from an ideal Earth, on
// which the sea lies up to 100 m high or low, so a flood of 2 m could not be read from it. The free elevation tiles count
// from the sea itself, and hold its floor below 0.

import { terrariumHeight } from "./relief.js";
import { terrariumUrl } from "./terrain.js";

const SIZE = 256, FINEST = 13, TOP = 85.05;

/** Where a spot lies on the map of a zoom level, in pixels of its tiles. */
export function pixelOf(lon, lat, zoom) {
  const n = SIZE * 2 ** zoom, sin = Math.sin((Math.max(-TOP, Math.min(TOP, lat)) * Math.PI) / 180);
  return [((((lon + 180) % 360) + 360) % 360) / 360 * n, (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n];
}

/** The coarsest zoom level that has a height for every cell. */
export const zoomFor = (degrees) => Math.max(0, Math.min(FINEST, Math.ceil(Math.log2(360 / (SIZE * degrees)))));

async function tileAt(zoom, x, y, signal) {
  const response = await fetch(terrariumUrl(zoom, x, y), { signal, mode: "cors", credentials: "omit" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  // Heights are in the colors, so no color profile may touch them.
  const image = await createImageBitmap(await response.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const ink = new OffscreenCanvas(SIZE, SIZE).getContext("2d", { willReadFrequently: true });
  ink.drawImage(image, 0, 0);
  image.close();
  return ink.getImageData(0, 0, SIZE, SIZE).data;
}

/** A height in meters above the sea for each [lon, lat], in the same order; null where there is none. */
export async function heightsAboveSea(points, cell, { signal, load = tileAt } = {}) {
  const zoom = zoomFor(cell), wide = SIZE * 2 ** zoom, tiles = new Map(), spots = points.map(([lon, lat]) => pixelOf(lon, lat, zoom));
  const at = (x, y) => {
    const column = ((x % wide) + wide) % wide, row = Math.max(0, Math.min(wide - 1, y)), tile = tiles.get(`${Math.floor(column / SIZE)}/${Math.floor(row / SIZE)}`), i = ((row % SIZE) * SIZE + (column % SIZE)) * 4;
    return tile ? terrariumHeight(tile[i], tile[i + 1], tile[i + 2]) : NaN;
  };
  const corners = ([x, y]) => { const left = Math.floor(x - 0.5), top = Math.floor(y - 0.5); return [left, top, x - 0.5 - left, y - 0.5 - top]; };
  for (const spot of spots) {
    const [left, top] = corners(spot);
    for (const x of [left, left + 1]) for (const y of [top, top + 1]) tiles.set(`${Math.floor((((x % wide) + wide) % wide) / SIZE)}/${Math.floor(Math.max(0, Math.min(wide - 1, y)) / SIZE)}`, null);
  }
  await Promise.all([...tiles.keys()].map(async (key) => { const [x, y] = key.split("/"); tiles.set(key, await load(zoom, +x, +y, signal)); }));
  return spots.map((spot) => {
    const [x, y, a, b] = corners(spot), up = (at(x, y) * (1 - a) + at(x + 1, y) * a) * (1 - b) + (at(x, y + 1) * (1 - a) + at(x + 1, y + 1) * a) * b;
    return Number.isFinite(up) && up > -12000 && up < 9000 ? Math.round(up * 10) / 10 : null;
  });
}
