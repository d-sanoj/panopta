// Elevation tiles as pictures: a shaded map coloured by height (shadeRelief), and the plain shading that lies
// under the street maps (slopeShade).
//
// The tiles are in the public Terrarium format, which writes a height into the three colours of a pixel.

/** Metres above the sea of one pixel of a Terrarium tile. */
export const heightFromPixel = (r, g, b) => r * 256 + g + b / 256 - 32768;

const EQUATOR = 2 * Math.PI * 6378137; // metres round the sphere of web mercator

/** The ground size in metres of a pixel at the middle of web-mercator tile row `y` (which may be a fraction). */
export function metresPerPixel(level, y, tileSize) {
  const rows = 2 ** level;
  // Web mercator stretches by 1 / cos(latitude), and cos(latitude) is 1 / cosh of the mercator northing.
  return EQUATOR / (tileSize * rows * Math.cosh(Math.PI * (1 - (2 * y + 1) / rows)));
}

// Colours by metres above the sea, pale to deep. Most land lies below a kilometre, so the stops are close together
// low down and each step up is wider than the one before.
const STOPS = [
  [0, 253, 230, 208], [250, 251, 212, 174], [700, 246, 187, 130], [1500, 233, 153, 88],
  [2700, 206, 116, 54], [4300, 166, 80, 33], [6200, 122, 51, 20],
];
const BAND = 4; // metres to one entry of the table: finer than an eye can tell the colours apart

// The colours between the stops, worked out once: three bytes for every BAND metres.
const PAINT = (() => {
  const top = STOPS.at(-1)[0] / BAND, table = new Uint8Array((top + 1) * 3);
  for (let i = 0, stop = 0; i <= top; i++) {
    while (stop < STOPS.length - 2 && i * BAND > STOPS[stop + 1][0]) stop++;
    const low = STOPS[stop], high = STOPS[stop + 1], share = (i * BAND - low[0]) / (high[0] - low[0]);
    for (let c = 1; c <= 3; c++) table[i * 3 + c - 1] = Math.round(low[c] + (high[c] - low[c]) * share);
  }
  return table;
})();
const HIGHEST = PAINT.length / 3 - 1;

// The sun stands in the north-west, 45 degrees up. Its light on a slope is given relative to that on flat ground,
// which keeps the plain colour of its height.
const LIGHT = 0.68; // the share of the brightness that depends on the slope; the rest is light from the whole sky
const TILT = Math.SQRT1_2;
// Far out, a pixel averages kilometres of ground and every slope looks flat. Slopes are drawn steeper there, gently so.
const TRUE_SCALE = 30, STEEPER = 0.3;
const NO_DATA = -12000; // deeper than any sea

let heights = new Float32Array(0); // kept between tiles

/** The picture of one Terrarium tile: RGBA in, RGBA out, rows from north to south. The sea (0 m) is see-through. */
export function shadeRelief(input, width, height, pixelMetres) {
  const count = width * height;
  if (heights.length < count) heights = new Float32Array(count);
  const up = heights;
  for (let i = 0, p = 0; i < count; i++, p += 4) {
    const h = heightFromPixel(input[p], input[p + 1], input[p + 2]);
    up[i] = input[p + 3] === 0 || h < NO_DATA ? 0 : h;
  }
  const out = new Uint8ClampedArray(count * 4);
  const steeper = Math.max(1, pixelMetres / TRUE_SCALE) ** STEEPER / pixelMetres;
  for (let y = 0, i = 0; y < height; y++) {
    // Past an edge there is no neighbour: the slope there is taken from one side only.
    const north = y > 0 ? -width : 0, south = y < height - 1 ? width : 0;
    const perRow = steeper / (north && south ? 2 : 1);
    for (let x = 0; x < width; x++, i++) {
      const h = up[i], o = i * 4;
      const c = h <= 0 ? 0 : Math.min(HIGHEST, (h / BAND) | 0) * 3;
      if (h === 0) {
        // See-through, but in the colour of the lowest land: the globe blends pixels, and black would rim every coast.
        out[o] = PAINT[0]; out[o + 1] = PAINT[1]; out[o + 2] = PAINT[2];
        continue;
      }
      const west = x > 0 ? 1 : 0, east = x < width - 1 ? 1 : 0;
      const dx = (up[i + east] - up[i - west]) * (east && west ? steeper / 2 : steeper);
      const dy = (up[i + south] - up[i + north]) * perRow;
      // The slope's normal is (-dx, dy, 1) to the east, north and up; the light comes from (-1/2, 1/2, TILT).
      // Its product with the light, over that of flat ground (TILT):
      const lit = ((dx + dy) * TILT + 1) / Math.sqrt(1 + dx * dx + dy * dy);
      const shade = 1 - LIGHT + LIGHT * (lit > 0 ? lit : 0);
      out[o] = PAINT[c] * shade; out[o + 1] = PAINT[c + 1] * shade; out[o + 2] = PAINT[c + 2] * shade;
      out[o + 3] = 255;
    }
  }
  return out;
}

let reader = null; // one canvas for all tiles, to read their pixels

function readPixels(image, width, height) {
  if (!reader || reader.canvas.width !== width || reader.canvas.height !== height) {
    reader = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
  }
  // Exact colours are heights: nothing may be mixed with its neighbours, or with the tile before it.
  reader.globalCompositeOperation = "copy";
  reader.imageSmoothingEnabled = false;
  // Cesium has an ImageBitmap decoded upside down, the way the graphics card wants it.
  if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) reader.setTransform(1, 0, 0, -1, 0, height);
  else reader.setTransform(1, 0, 0, 1, 0, 0);
  reader.drawImage(image, 0, 0, width, height);
  return reader.getImageData(0, 0, width, height).data;
}

/** Make a Cesium imagery provider of Terrarium tiles hand out their relief instead. */
export function reliefProvider(provider, tileSize = 256) {
  const request = provider.requestImage.bind(provider);
  provider.requestImage = (x, y, level, ...rest) => {
    const pending = request(x, y, level, ...rest);
    if (!pending) return pending; // Cesium's own queue is full: it asks again
    return Promise.resolve(pending).then((image) => {
      const width = image?.width || tileSize, height = image?.height || tileSize;
      const pixels = readPixels(image, width, height);
      image.close?.();
      // Raw bytes are the shortest way to the graphics card, and keep the colour of see-through pixels.
      return { width, height, arrayBufferView: shadeRelief(pixels, width, height, metresPerPixel(level, y, width)) };
    });
  };
  return provider;
}

const BORDER = 4; // source samples kept around a shading tile: the smoothing and the curve both reach past it
const SHADOW = [12, 11, 10], SUNLIT = [219, 212, 194];

// Cubic B-spline weights over four samples, for the height and for its slope. The curve has no corners,
// so neither does the shading, at any zoom past the source.
function splineWeights(size, factor) {
  const first = new Int32Array(size), value = new Float32Array(size * 4), slope = new Float32Array(size * 4);
  for (let i = 0; i < size; i++) {
    const t = (i + 0.5) / factor - 0.5 + BORDER, k = Math.floor(t), u = t - k, v = 1 - u;
    first[i] = k - 1;
    value.set([v * v * v / 6, (3 * u * u * u - 6 * u * u + 4) / 6, (3 * v * v * v - 6 * v * v + 4) / 6, u * u * u / 6], i * 4);
    slope.set([-v * v / 2, (3 * u * u - 4 * u) / 2, (-3 * v * v + 4 * v) / 2, u * u / 2], i * 4);
  }
  return { first, value, slope };
}

// One [1 2 1] pass each way. Elevation data is often whole metres about 30 m apart; on the finest tiles
// that would shade flat ground as steps.
function soften(heights, width) {
  const line = new Float32Array(width);
  for (const [along, across] of [[1, width], [width, 1]]) {
    for (let j = 0; j < width; j++) {
      const start = j * across;
      for (let i = 0; i < width; i++) line[i] = heights[start + i * along];
      for (let i = 0; i < width; i++) {
        heights[start + i * along] = (line[Math.max(0, i - 1)] + 2 * line[i] + line[Math.min(width - 1, i + 1)]) / 4;
      }
    }
  }
}

/**
 * Shade one 256-pixel web-mercator tile from the north-west, as dark or light pixels whose opacity follows
 * the slope. `around` holds the heights of the source tile and its neighbours, keyed dy * 3 + dx. Rows run
 * north to south.
 */
export function slopeShade(around, { z, factor, column, row, level, y }, size = 256) {
  const span = size / factor, width = span + 2 * BORDER;
  const middle = around.get(0);
  const clamp = (v) => Math.max(0, Math.min(size - 1, v));
  // Past an edge with no neighbour the slope carries on, so the tile's rim is not shaded flat.
  const extended = (px, py) => {
    const x = clamp(px), y = clamp(py);
    return 2 * middle[y * size + x] - middle[clamp(2 * y - py) * size + clamp(2 * x - px)];
  };
  const side = (v) => (v < 0 ? -1 : v >= size ? 1 : 0);
  const heights = new Float32Array(width * width);
  for (let j = 0; j < width; j++) {
    const py = row + j - BORDER, dy = side(py);
    for (let i = 0; i < width; i++) {
      const px = column + i - BORDER, dx = side(px);
      const tile = dx || dy ? around.get(dy * 3 + dx) : middle;
      heights[j * width + i] = tile ? tile[(py - dy * size) * size + px - dx * size] : extended(px, py);
    }
  }
  for (let pass = 12; pass < z; pass++) soften(heights, width);

  const { first, value, slope } = splineWeights(size, factor);
  const across = new Float32Array(width * size), eastward = new Float32Array(width * size);
  for (let j = 0; j < width; j++) for (let i = 0; i < size; i++) {
    let h = 0, d = 0;
    for (let k = 0, p = j * width + first[i]; k < 4; k++, p++) {
      h += heights[p] * value[i * 4 + k];
      d += heights[p] * slope[i * 4 + k];
    }
    across[j * size + i] = h;
    eastward[j * size + i] = d;
  }
  const out = new Uint8ClampedArray(size * size * 4);
  for (let j = 0; j < size; j++) {
    const metres = metresPerPixel(level, y + (j + 0.5) / size - 0.5, size) * factor;
    for (let i = 0; i < size; i++) {
      let east = 0, south = 0;
      for (let k = 0, p = first[j] * size + i; k < 4; k++, p += size) {
        east += eastward[p] * value[j * 4 + k];
        south += across[p] * slope[j * 4 + k];
      }
      east /= metres; south /= metres;
      const exposure = (east + south) * Math.SQRT1_2 / Math.sqrt(1 + east * east + south * south);
      const t = Math.max(0, Math.min(1, (Math.abs(exposure) - 0.025) / 0.795));
      const color = exposure < 0 ? SHADOW : SUNLIT;
      const o = (j * size + i) * 4;
      out[o] = color[0]; out[o + 1] = color[1]; out[o + 2] = color[2];
      out[o + 3] = t * t * (3 - 2 * t) * (exposure < 0 ? 0.71 : 0.3) * 255;
    }
  }
  return out;
}
