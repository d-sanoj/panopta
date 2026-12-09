import { createCity } from "./city.js";

export const STREET_ZOOM = 5.5;
export const BUILDING_ZOOM = 14.5;
const BUILDINGS_LAYER = "street-buildings-3d";

const SOURCE = "street";
const GROUND = "street-background";
const ELEVATION = "terrain-elevation";
const SATELLITE = "terrain-satellite";
export const TERRAIN_ZOOM = 7;
const LINE = ["==", ["geometry-type"], "LineString"];
const AREA = ["==", ["geometry-type"], "Polygon"];
const LABEL = ["coalesce", ["get", "name:en"], ["get", "name:latin"], ["get", "name"]];
const FONT = ["Noto Sans Regular"];
const HEIGHT = ["max", 0, ["to-number", ["get", "render_height"], 0]];
const BASE_HEIGHT = ["min", HEIGHT, ["max", 0, ["to-number", ["get", "render_min_height"], 0]]];

function layer(id, type, sourceLayer, minzoom, paint, options = {}) {
  return { id, type, source: SOURCE, "source-layer": sourceLayer, minzoom, paint, ...options };
}

const streetLayers = [
  layer("street-land", "fill", "landuse", STREET_ZOOM, {
    "fill-color": ["match", ["get", "class"],
      ["residential", "suburb"], "#17242f", ["industrial", "commercial"], "#1d2936",
      ["cemetery", "grass", "recreation_ground"], "#18313a", "#14212b"],
  }),
  layer("street-parks", "fill", "park", 8, { "fill-color": "#1b393b" }),
  layer("street-water", "fill", "water", STREET_ZOOM, { "fill-color": "#091724" }, { filter: AREA }),
  layer("street-waterways", "line", "waterway", 9, {
    "line-color": "#2a5771",
    "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.65, 16, 2.8],
  }),
  layer("street-local-roads", "line", "transportation", 10, {
    "line-color": ["match", ["get", "class"], "path", "#304658", "rail", "#557984", "#3e5568"],
    "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.4, 16, 1.4, 20, 5],
  }, {
    filter: ["all", LINE, ["match", ["get", "class"], ["minor", "service", "track", "path", "rail"], true, false]],
  }),
  layer("street-main-roads", "line", "transportation", 6, {
    "line-color": ["match", ["get", "class"], ["motorway", "trunk"], "#64828a", "#4f687c"],
    "line-width": ["interpolate", ["linear"], ["zoom"], 6, 0.45, 13, 1.7, 17, 4.3, 20, 11],
    "line-opacity": ["case", ["==", ["get", "brunnel"], "tunnel"], 0.38, 0.92],
  }, {
    filter: ["all", LINE, ["match", ["get", "class"],
      ["motorway", "trunk", "primary", "secondary", "tertiary"], true, false]],
    layout: { "line-cap": "round", "line-join": "round" },
  }),
  layer("street-building-footprints", "fill", "building", 13, {
    "fill-color": "#2c485b",
    "fill-outline-color": "#3d5b6d",
  }, { maxzoom: BUILDING_ZOOM }),
  layer(BUILDINGS_LAYER, "fill-extrusion", "building", BUILDING_ZOOM, {
    "fill-extrusion-color": ["interpolate", ["linear"], HEIGHT,
      0, "#5c6668", 35, "#798082", 100, "#979b98", 220, "#abb5b4", 400, "#c7d6d9"],
    "fill-extrusion-height": ["interpolate", ["linear"], ["zoom"], BUILDING_ZOOM, 0, 15.5, HEIGHT],
    "fill-extrusion-base": ["interpolate", ["linear"], ["zoom"], BUILDING_ZOOM, 0, 15.5, BASE_HEIGHT],
  }, { filter: ["!=", ["get", "hide_3d"], true] }),
  layer("street-road-names", "symbol", "transportation_name", 12.5, {
    "text-color": "#b4c9d7", "text-halo-color": "#0a1520", "text-halo-width": 1.2,
  }, {
    filter: ["all", LINE, ["match", ["get", "class"],
      ["motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service", "path"], true, false]],
    layout: {
      "symbol-placement": "line", "text-field": LABEL, "text-font": FONT,
      "text-size": 11, "symbol-spacing": 360,
    },
  }),
  layer("street-places", "symbol", "place", STREET_ZOOM, {
    "text-color": "#e2eef4", "text-halo-color": "#091520", "text-halo-width": 1.8,
  }, {
    filter: ["step", ["zoom"],
      ["match", ["get", "class"], ["city", "town"], true, false],
      11, ["match", ["get", "class"], ["city", "town", "suburb", "village", "neighbourhood"], true, false]],
    layout: {
      "text-field": LABEL, "text-font": FONT,
      "text-size": ["match", ["get", "class"], "city", 15, "town", 13, 11],
      "symbol-sort-key": ["coalesce", ["get", "rank"], 20],
    },
  }),
  layer("street-peaks", "symbol", "mountain_peak", 10, {
    "text-color": "#e9ebd4", "text-halo-color": "#13231c", "text-halo-width": 1.5,
  }, {
    filter: ["has", "name"],
    layout: {
      "text-field": ["case", ["has", "ele"], ["concat", LABEL, "\n", ["to-string", ["get", "ele"]], " m"], LABEL],
      "text-font": FONT, "text-size": 12, "text-line-height": 1.08, "text-padding": 7,
      "symbol-sort-key": ["coalesce", ["get", "rank"], 20],
    },
  }),
  layer("street-landmarks", "symbol", "poi", 16.2, {
    "text-color": "#91d6ce", "text-halo-color": "#091520", "text-halo-width": 1.6,
  }, {
    filter: ["match", ["get", "class"],
      ["attraction", "museum", "monument", "stadium", "university", "castle", "park"], true, false],
    layout: { "text-field": LABEL, "text-font": FONT, "text-size": 11 },
  }),
];

export function attachStreetDetail(map, config, onStateChange) {
  const ground = {
    id: GROUND,
    type: "background",
    minzoom: STREET_ZOOM,
    layout: { visibility: "none" },
    paint: { "background-color": "#121d29" },
  };

  let state = "loading";

  function updateState(nextState) {
    if (state === nextState) return;
    state = nextState;
    map.setLayoutProperty(GROUND, "visibility", state === "ready" ? "visible" : "none");
    onStateChange(state);
  }

  map.on("sourcedata", (event) => {
    if (event.sourceId === SOURCE && event.tile?.state === "loaded") updateState("ready");
  });
  map.on("error", (event) => {
    if (event.sourceId === SOURCE && (!event.tile || state !== "ready")) {
      updateState("unavailable");
    }
  });
  map.setGlyphs(config.street_glyphs_url);
  map.setLight({ anchor: "viewport", color: "#e0f4ff", intensity: 0.48, position: [1.15, 210, 35] });
  map.addSource(SOURCE, { type: "vector", url: config.street_tiles_url });
  map.addLayer(ground);

  map.addSource(ELEVATION, {
    type: "raster-dem",
    tiles: [config.elevation_tile_url],
    tileSize: 256,
    maxzoom: 15,
    encoding: "terrarium",
  });
  map.addSource(SATELLITE, {
    type: "raster",
    tiles: [config.satellite_tile_url],
    tileSize: 256,
    maxzoom: 14,
  });
  map.addLayer({
    id: SATELLITE,
    type: "raster",
    source: SATELLITE,
    minzoom: STREET_ZOOM,
    layout: { visibility: "none" },
    paint: {
      "raster-brightness-min": 0.05,
      "raster-brightness-max": 0.85,
      "raster-saturation": -0.12,
      "raster-fade-duration": 0,
    },
  });
  for (const spec of streetLayers) map.addLayer(spec);
  // Textured 3D city (own WebGL layer). If it cannot run, the plain extrusions above stay.
  const city = createCity(map, {
    tileJsonUrl: config.street_tiles_url,
    landmarksUrl: "/api/v1/buildings/landmarks/14/{x}/{y}",
    elevationUrl: config.elevation_tile_url,
    minZoom: BUILDING_ZOOM,
    onStatus: (status) => document.dispatchEvent(new CustomEvent("city:status", { detail: status })),
  });
  map.addLayer(city.layer, "street-road-names");

  let satelliteVisible = false;
  let elevationVisible = false;
  setSurface.city = city;
  return setSurface;
  function setSurface(enabled, relief = true) {
    const useElevation = enabled && relief && map.getZoom() >= TERRAIN_ZOOM;
    if (satelliteVisible !== enabled) {
      satelliteVisible = enabled;
      map.setLayoutProperty(SATELLITE, "visibility", enabled ? "visible" : "none");
      map.setPaintProperty("street-land", "fill-opacity", enabled ? 0.30 : 1);
      map.setPaintProperty("street-parks", "fill-opacity", enabled ? 0.23 : 1);
      map.setPaintProperty("street-water", "fill-opacity", enabled ? 0.72 : 1);
    }
    if (elevationVisible !== useElevation) {
      elevationVisible = useElevation;
      map.setTerrain(useElevation ? { source: ELEVATION, exaggeration: 1 } : null);
    }
  }
}
