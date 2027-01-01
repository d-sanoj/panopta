// The Positron street style, prepared for painting with a 2D canvas (street-map-worker.js). The style files
// stay in the MapLibre format they are published in; this module reads the small part of it they use.

/** Panopta's dark theme: the same layers with other colours. */
export function nightPositron(style, paint) {
  return {
    ...style,
    layers: style.layers.map(layer => paint[layer.id]
      ? { ...layer, paint: { ...layer.paint, ...paint[layer.id] } }
      : layer),
  };
}

const GEOMETRY = { 2: "LineString", 3: "Polygon" };

/** Whether a feature passes a style filter. `feature` is { type, properties }. */
export function matches(filter, feature) {
  return filter === undefined || Boolean(evaluate(filter, feature));
}

function evaluate(expression, feature) {
  if (!Array.isArray(expression)) return expression;
  const [operator, ...args] = expression;
  const value = i => evaluate(args[i], feature);
  switch (operator) {
    case "all": return args.every(part => evaluate(part, feature));
    case "!": return !value(0);
    case "==": return value(0) === value(1);
    case "!=": return value(0) !== value(1);
    case ">=": return value(0) >= value(1);
    case "<=": return value(0) <= value(1);
    case "get": return feature.properties[args[0]] ?? null;
    case "has": return feature.properties[args[0]] !== undefined;
    case "typeof": { const found = value(0); return found === null ? "null" : typeof found; }
    case "geometry-type": return GEOMETRY[feature.type];
    case "match": {
      const input = value(0);
      for (let i = 1; i < args.length - 1; i += 2) {
        if (Array.isArray(args[i]) ? args[i].includes(input) : args[i] === input) return value(i + 1);
      }
      return value(args.length - 1);
    }
    default: throw new Error(`Unsupported style expression: ${operator}`);
  }
}

/** A paint value at a zoom: a constant, or an interpolation. Colours step instead of blending. */
export function atZoom(value, zoom) {
  if (!Array.isArray(value) || value[0] !== "interpolate") return value;
  const [, [kind, base = 1], , ...stops] = value;
  if (zoom <= stops[0]) return stops[1];
  for (let i = 0; i + 3 < stops.length; i += 2) {
    const [low, from, high, to] = stops.slice(i, i + 4);
    if (zoom >= high) continue;
    if (typeof from !== "number") return from;
    const t = kind === "linear" || base === 1 ? (zoom - low) / (high - low)
      : (base ** (zoom - low) - 1) / (base ** (high - low) - 1);
    return from + (to - from) * t;
  }
  return stops.at(-1);
}

// Positron's widths suit a flat web map, where a tile is never drawn larger than it was painted. On the
// globe a tile is enlarged until the next level takes over, so roads are painted slimmer to look the same.
const SLIM = 0.6;
const slim = id => /^(highway|tunnel|railway|aeroway|road)/.test(id);

// Positron draws tunnelled main lines like any other track, as dashes straight across a city's buildings.
const aboveGround = (id, filter) => id.startsWith("railway") ? ["all", filter, ["!=", ["get", "brunnel"], "tunnel"]] : filter;

/** The fill and line layers of a style, in drawing order. Text is drawn separately. */
export function paintLayers(style) {
  return style.layers.filter(({ type }) => type === "fill" || type === "line").map((layer) => {
    const { id, type, paint, layout = {}, filter, minzoom = 0, maxzoom = 99 } = layer;
    const at = (name, fallback) => zoom => atZoom(paint[`${type}-${name}`] ?? fallback, zoom);
    const width = at("width", 1), dash = paint["line-dasharray"];
    return {
      id, type, source: layer["source-layer"], filter: aboveGround(id, filter), minzoom, maxzoom,
      color: at("color", "#000"), opacity: at("opacity", 1), outline: paint["fill-outline-color"],
      width: zoom => width(zoom) * (slim(id) ? SLIM : 1),
      dash: dash?.[1] ? dash : null, // a zero gap is a solid line
      cap: layout["line-cap"] ?? "butt", join: layout["line-join"] ?? "miter",
    };
  });
}

/** How opaque the map is at a Web Mercator height (0 north, 1 south): it ends near 85° and fades out before. */
const POLAR_FADE = (1 - Math.asinh(Math.tan(82 * Math.PI / 180)) / Math.PI) / 2;
export const polarAlpha = y => Math.max(0, Math.min(1, Math.min(y, 1 - y) / POLAR_FADE));
export const touchesPole = (top, bottom) => top < POLAR_FADE || bottom > 1 - POLAR_FADE;
export const polarStops = (top, bottom) => [POLAR_FADE, 1 - POLAR_FADE].filter(y => y > top && y < bottom);
