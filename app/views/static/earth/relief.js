// Shaded relief from Terrarium elevation tiles (Mapterhorn and the like). A Terrarium tile stores a
// height in each pixel's colour, so drawn as it is it looks like noise; this decodes the height,
// colours it by elevation band and lights it from the north-west. Adapted from MIT-licensed prior work (THIRD_PARTY_NOTICES.md). Pure functions plus one Cesium wrapper.

export const RELIEF_BANDS = [
  { below: 250, color: "#fee1d6", label: "Below 250 m" },
  { below: 500, color: "#ffbca3", label: "250–500 m" },
  { below: 1000, color: "#f6936f", label: "500–1,000 m" },
  { below: 2000, color: "#e46d40", label: "1,000–2,000 m" },
  { below: 3000, color: "#c24e1d", label: "2,000–3,000 m" },
  { below: Infinity, color: "#983709", label: "3,000 m and above" },
];

const EARTH_CIRCUMFERENCE_M = 40075016.686;
const SUN_ANGLE = ((360 - 315 + 90) * Math.PI) / 180; // azimuth 315° as hillshade's maths angle
const SUN_ALTITUDE = (45 * Math.PI) / 180;
const BAND_RGB = RELIEF_BANDS.map(({ color }) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)));

export const terrariumHeight = (r, g, b) => r * 256 + g + b / 256 - 32768;

// Ground metres per pixel at the middle of a web-mercator tile row.
export function metresPerPixel(level, y, tileSize) {
  const n = 2 ** level;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n)));
  return (EARTH_CIRCUMFERENCE_M * Math.cos(lat)) / (tileSize * n);
}

function band(height) {
  for (let i = 0; i < RELIEF_BANDS.length; i++) if (height < RELIEF_BANDS[i].below) return i;
  return RELIEF_BANDS.length - 1;
}

// Terrarium RGBA in, shaded relief RGBA out. Sea (exactly 0 m) stays transparent; slopes use Horn's
// method, clamped at the tile edge.
export function terrariumToRelief(input, width, height, pixelMetres) {
  const heights = new Float32Array(width * height);
  for (let i = 0, p = 0; p < heights.length; i += 4, p++) heights[p] = terrariumHeight(input[i], input[i + 1], input[i + 2]);
  const at = (x, y) => heights[Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))];
  const out = new Uint8ClampedArray(width * height * 4);
  const spacing = Math.max(pixelMetres, 1e-3) * 8;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const h = heights[p];
      if (h === 0) continue;
      const dzdx = (at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1))) / spacing;
      const dzdy = (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1))) / spacing;
      const slope = Math.atan(Math.hypot(dzdx, dzdy));
      const aspect = Math.atan2(dzdy, -dzdx);
      const shade = Math.max(0, Math.cos(SUN_ALTITUDE) * Math.cos(slope) + Math.sin(SUN_ALTITUDE) * Math.sin(slope) * Math.cos(SUN_ANGLE - aspect));
      const light = 0.55 + 0.6 * shade;
      const [r, g, b] = BAND_RGB[band(h)];
      const o = p * 4;
      out[o] = r * light; out[o + 1] = g * light; out[o + 2] = b * light; out[o + 3] = 255;
    }
  }
  return out;
}

// Wrap a Cesium tile provider so each Terrarium tile is turned into relief before it is drawn.
export function reliefProvider(provider, tileSize) {
  const request = provider.requestImage.bind(provider);
  provider.requestImage = (x, y, level, req) => {
    const pending = request(x, y, level, req);
    if (!pending) return pending; // Cesium's request throttle: it will ask again
    return Promise.resolve(pending).then((image) => {
      const size = image.width || tileSize;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(image, 0, 0, size, size);
      const pixels = context.getImageData(0, 0, size, size);
      pixels.data.set(terrariumToRelief(pixels.data, size, size, metresPerPixel(level, y, size)));
      context.putImageData(pixels, 0, 0);
      return canvas;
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
