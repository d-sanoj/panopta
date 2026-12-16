// Fetches Terrarium elevation tiles and shades them off the main thread (see street-relief.js).
// In: {id, y, level, z, factor, column, row, tiles, seafloor, lowMemory}. Out: {id, pixels} (RGBA) or {id, error}.

import { slopeShade, terrariumHeight } from "./relief.js";

const SIZE = 256;
const canvas = new OffscreenCanvas(SIZE, SIZE);
const context = canvas.getContext("2d", { willReadFrequently: true });
const heightTiles = new Map(); // URL → Promise<Float32Array>, oldest first

async function read(url, seafloor) {
  const response = await fetch(url, { mode: "cors", credentials: "omit", signal: AbortSignal.timeout(6000) });
  if (!response.ok) throw new Error(`Elevation tile HTTP ${response.status}`);
  const bitmap = await createImageBitmap(await response.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  context.clearRect(0, 0, SIZE, SIZE);
  context.drawImage(bitmap, 0, 0, SIZE, SIZE);
  bitmap.close();
  const rgba = context.getImageData(0, 0, SIZE, SIZE).data;
  const heights = new Float32Array(SIZE * SIZE);
  for (let i = 0, p = 0; i < heights.length; i++, p += 4) {
    const h = terrariumHeight(rgba[p], rgba[p + 1], rgba[p + 2]);
    heights[i] = h < 0 && !seafloor ? 0 : h;
  }
  return heights;
}

function heightsOf(url, seafloor, limit) {
  const key = `${seafloor}/${url}`;
  const found = heightTiles.get(key);
  heightTiles.delete(key);
  const tile = found ?? read(url, seafloor).catch(() => read(url, seafloor));
  heightTiles.set(key, tile);
  if (!found) tile.catch(() => { if (heightTiles.get(key) === tile) heightTiles.delete(key); });
  while (heightTiles.size > limit) heightTiles.delete(heightTiles.keys().next().value);
  return tile;
}

self.onmessage = async ({ data: { id, y, level, z, factor, column, row, tiles, seafloor, lowMemory } }) => {
  try {
    const limit = lowMemory ? 32 : 80;
    const around = new Map();
    await Promise.all(tiles.map(async ({ dx, dy, url }) => {
      const heights = heightsOf(url, seafloor, limit);
      // A missing neighbour only costs a clamped edge. Without the middle tile there is nothing to draw.
      around.set(dy * 3 + dx, dx || dy ? await heights.catch(() => null) : await heights);
    }));
    // Raw bytes, because Safari scrambles the colours of a see-through ImageBitmap (rainbow bands on slopes).
    const pixels = slopeShade(around, { z, factor, column, row, level, y });
    self.postMessage({ id, pixels }, [pixels.buffer]);
  } catch (error) {
    self.postMessage({ id, error: String(error?.message || error) });
  }
};
