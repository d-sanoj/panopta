// Fetches and decodes Terrarium elevation tiles off the main thread, so terrain streaming never
// stalls a frame. In: {id, url, timeout, seafloor}. Out: {id, heights: Float32Array(256*256)} in metres, or
// {id, error}.
//
// Terrarium packs height in the RGB channels: h = R*256 + G + B/256 - 32768.

const canvas = new OffscreenCanvas(256, 256);
const ctx = canvas.getContext("2d", { willReadFrequently: true });

self.onmessage = async ({ data: { id, url, timeout = 4200, seafloor = false } }) => {
  try {
    const response = await fetch(url, { mode: "cors", credentials: "omit", signal: AbortSignal.timeout(timeout) });
    // 204: the lidar service has nothing under this tile; the caller falls back to the global tiles.
    if (!response.ok || response.status === 204) throw new Error(`HTTP ${response.status}`);
    const bitmap = await createImageBitmap(await response.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
    ctx.clearRect(0, 0, 256, 256);
    ctx.drawImage(bitmap, 0, 0, 256, 256);
    bitmap.close();
    const rgba = ctx.getImageData(0, 0, 256, 256).data;
    // Keep the fractions: whole metres turn gentle slopes into steps once samples are a few metres apart.
    const heights = new Float32Array(256 * 256);
    for (let i = 0, p = 0; i < heights.length; i++, p += 4) {
      const h = rgba[p] * 256 + rgba[p + 1] + rgba[p + 2] / 256 - 32768;
      // Sea floor flattened to sea level (the imagery shows the sea surface), unless the sea-floor view asks
      // for the bathymetry.
      heights[i] = h < 0 && !seafloor ? 0 : h;
    }
    self.postMessage({ id, heights }, [heights.buffer]);
  } catch (error) {
    self.postMessage({ id, error: String(error && error.message || error) });
  }
};
