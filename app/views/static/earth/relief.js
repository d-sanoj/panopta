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
