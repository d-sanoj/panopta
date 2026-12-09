// Fetches and decodes Terrarium elevation tiles off the main thread, so terrain streaming never
// stalls a frame. In: {id, url}. Out: {id, heights: Int16Array(256*256)} in metres, or {id, error}.
//
// Terrarium packs height in the RGB channels: h = R*256 + G + B/256 - 32768.

const canvas = new OffscreenCanvas(256, 256);
const ctx = canvas.getContext("2d", { willReadFrequently: true });

self.onmessage = async ({ data: { id, url } }) => {
  try {
    let response;
    for (let attempt = 0; attempt < 3; attempt++) {
      response = await fetch(url, { mode: "cors", credentials: "omit" }).catch(() => null);
      if (response && (response.ok || response.status === 404)) break;
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    }
    if (!response || !response.ok) throw new Error(`HTTP ${response ? response.status : "failed"}`);
    const bitmap = await createImageBitmap(await response.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
    ctx.clearRect(0, 0, 256, 256);
    ctx.drawImage(bitmap, 0, 0, 256, 256);
    bitmap.close();
    const rgba = ctx.getImageData(0, 0, 256, 256).data;
    const heights = new Int16Array(256 * 256);
    for (let i = 0, p = 0; i < heights.length; i++, p += 4) {
      const h = rgba[p] * 256 + rgba[p + 1] + rgba[p + 2] / 256 - 32768;
      // Sea floor flattened to sea level: the imagery shows the sea surface, not the bathymetry.
      heights[i] = h < 0 ? 0 : Math.round(h);
    }
    self.postMessage({ id, heights }, [heights.buffer]);
  } catch (error) {
    self.postMessage({ id, error: String(error && error.message || error) });
  }
};
