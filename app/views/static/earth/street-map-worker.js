// Draw only land, water, boundaries, buildings and roads. Point symbols are deliberately unstyled.
import { readLayers } from "../city-mvt.js";

const palettes = {
  dark: {
    land: "#4e504c", text: "#e5e5e3", casing: "#5d5d5c", buildingEdge: "#5d5d5c",
    fills: { landcover: "#595c59", landuse: "#565653", park: "#545754", water: "#656767", building: "#575753" },
    lines: { waterway: "#636769", boundary: "#6d6d6d" },
    roads: ["#505050", "#494949", "#454545", "#424242", "#424242", "#424242", "#424242", "#424242"],
  },
  light: {
    land: "#f2f3f0", text: "#454545", casing: "#d5d5d5", buildingEdge: "#dbdbda",
    fills: { landcover: "#dce0dc", landuse: "#eaeaea", park: "#e6e9e5", water: "#c2c8ca", building: "#eaeae5" },
    lines: { waterway: "#becbd0", boundary: "#b3b3b3" },
    roads: ["#ddd", "#eee", "#fafafa", "#fff", "#fff", "#fff", "#fff", "#fff"],
  },
};
const roadClasses = new Map([
  ["path", 0], ["track", 0], ["service", 1], ["minor", 2], ["tertiary", 3],
  ["secondary", 4], ["primary", 5], ["trunk", 6], ["motorway", 7],
]);

function addGeometry(context, feature, scale, closed) {
  for (const part of feature.rings) {
    context.moveTo(part[0] * scale, part[1] * scale);
    for (let i = 2; i < part.length; i += 2) context.lineTo(part[i] * scale, part[i + 1] * scale);
    if (closed) context.closePath();
  }
}

function drawRoadNames(context, layer, features, size, palette, geometrySize, left, top) {
  if (!layer) return;
  const scale = geometrySize / layer.extent;
  const used = [];
  const names = new Set();
  context.font = "15px sans-serif";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillStyle = palette.text;
  context.strokeStyle = palette.land;
  context.lineWidth = 3;

  for (const { properties, rings } of features) {
    const name = properties.name || properties.ref;
    if (!name || names.has(name) || name.length > 38) continue;
    const width = context.measureText(name).width;
    let best = null;
    for (const part of rings) {
      for (let i = 2; i < part.length; i += 2) {
        const dx = (part[i] - part[i - 2]) * scale;
        const dy = (part[i + 1] - part[i - 1]) * scale;
        const length = Math.hypot(dx, dy);
        if (length < width + 12 || (best && length <= best.length)) continue;
        const startX = part[i - 2] * scale - left;
        const startY = part[i - 1] * scale - top;
        const radius = width / 2 + 8;
        const inset = Math.min(0.5, radius / length);
        const center = ((size / 2 - startX) * dx + (size / 2 - startY) * dy) / (length * length);
        const t = Math.max(inset, Math.min(1 - inset, center));
        const x = startX + dx * t;
        const y = startY + dy * t;
        if (x < radius || x > size - radius || y < radius || y > size - radius) continue;
        if (used.some((other) => Math.hypot(x - other.x, y - other.y) < radius + other.radius)) continue;
        best = { x, y, length, radius, angle: Math.atan2(dy, dx) };
      }
    }
    if (!best) continue;
    context.save();
    context.translate(best.x, best.y);
    const angle = best.angle;
    context.rotate(Math.abs(angle) > Math.PI / 2 ? angle - Math.sign(angle) * Math.PI : angle);
    context.strokeText(name, 0, 0);
    context.fillText(name, 0, 0);
    context.restore();
    used.push(best);
    names.add(name);
    if (used.length === 16) break;
  }
}

const parsedTiles = new Map();
const lineProperties = new Set(["class", "brunnel", "admin_level", "name", "ref"]);

function geometryBounds(layers) {
  for (const layer of Object.values(layers)) for (const feature of layer.features) {
    let west = Infinity, north = Infinity, east = -Infinity, south = -Infinity;
    for (const ring of feature.rings) for (let i = 0; i < ring.length; i += 2) {
      west = Math.min(west, ring[i]); east = Math.max(east, ring[i]);
      north = Math.min(north, ring[i + 1]); south = Math.max(south, ring[i + 1]);
    }
    feature.bounds = [west, north, east, south];
  }
  return layers;
}

function visibleFeatures(layer, span, column, row, size) {
  if (!layer || span === 1) return layer?.features ?? [];
  const step = layer.extent / span;
  const pad = (60 / size) * step;
  const west = column * step - pad, east = west + step + 2 * pad;
  const north = row * step - pad, south = north + step + 2 * pad;
  return layer.features.filter(({ bounds: [x1, y1, x2, y2] }) => x2 >= west && x1 <= east && y2 >= north && y1 <= south);
}

function decodeTile(bytes, key, z) {
  let decoded = parsedTiles.get(key);
  if (!decoded) {
    const tile = new Uint8Array(bytes);
    const lineLayers = ["waterway", "boundary", "transportation"];
    if (z >= 13 || key) lineLayers.push("transportation_name");
    decoded = {
      polygons: geometryBounds(readLayers(tile, Object.keys(palettes.dark.fills))),
      lines: geometryBounds(readLayers(tile, lineLayers, 2, lineProperties)),
    };
  }
  if (key) {
    parsedTiles.delete(key);
    parsedTiles.set(key, decoded);
    if (parsedTiles.size > 8) parsedTiles.delete(parsedTiles.keys().next().value);
  }
  return decoded;
}

const canvas = new OffscreenCanvas(512, 512);
const context = canvas.getContext("2d");

self.onmessage = ({ data: { id, bytes, z, size, theme, names, span, column, row, key } }) => {
  try {
    const { polygons, lines } = decodeTile(bytes, key, z);
    const palette = palettes[theme];
    // Cesium expects ImageBitmap imagery to arrive in texture orientation.
    context.setTransform(1, 0, 0, -1, 0, size);
    context.fillStyle = palette.land;
    context.fillRect(0, 0, size, size);
    // The canvas clips to this child. Scale the geometry while keeping strokes in screen pixels.
    context.translate(-column * size, -row * size);
    const geometrySize = size * span;
    const onTile = layer => visibleFeatures(layer, span, column, row, size);
    for (const [name, color] of Object.entries(palette.fills)) {
      const layer = polygons[name];
      if (!layer) continue;
      context.fillStyle = color;
      context.beginPath();
      for (const feature of onTile(layer)) addGeometry(context, feature, geometrySize / layer.extent, true);
      context.fill();
      if (name === "building" && z >= 16) {
        context.lineJoin = "round";
        context.strokeStyle = palette.buildingEdge;
        context.lineWidth = 1;
        context.stroke();
      }
    }
    context.lineJoin = context.lineCap = "round";
    for (const [name, color] of Object.entries(palette.lines)) {
      const layer = lines[name];
      if (!layer) continue;
      context.beginPath();
      for (const feature of onTile(layer)) {
        if (name === "boundary" && Number(feature.properties.admin_level) > (z < 7 ? 2 : 4)) continue;
        addGeometry(context, feature, geometrySize / layer.extent, false);
      }
      context.strokeStyle = color;
      context.lineWidth = 1.2;
      context.stroke();
    }
    const roads = lines.transportation;
    if (roads) {
      const groups = Array.from({ length: palette.roads.length }, () => []);
      for (const feature of onTile(roads)) {
        const road = roadClasses.get(feature.properties.class);
        if (road !== undefined && feature.properties.brunnel !== "tunnel") groups[road].push(feature);
      }
      for (let index = 0; index < groups.length; index++) {
        if (!groups[index].length) continue;
        context.beginPath();
        for (const feature of groups[index]) addGeometry(context, feature, geometrySize / roads.extent, false);
        const width = z >= 16 ? (0.76 + index * 0.25) * (3 + (z - 15) * 1.65)
          : 0.75 + index * (z < 10 ? 0.28 : 0.46);
        if (z >= 16 && index >= 2) {
          context.strokeStyle = palette.casing;
          context.lineWidth = width + 1.5;
          context.stroke();
        }
        context.strokeStyle = palette.roads[index];
        context.lineWidth = width;
        context.stroke();
      }
    }
    context.setTransform(1, 0, 0, -1, 0, size);
    if (names && z >= 13) {
      const layer = lines.transportation_name;
      drawRoadNames(context, layer, onTile(layer), size, palette, geometrySize, column * size, row * size);
    }
    const image = canvas.transferToImageBitmap();
    self.postMessage({ id, image }, [image]);
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};
