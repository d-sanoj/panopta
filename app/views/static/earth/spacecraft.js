// Which 3D model a satellite gets: its own spacecraft where one is published (NASA's models and the
// Creative Commons collection credited in static/models/CREDITS.md), else a model of its kind. Where the
// file cannot load, the box model of boxmodels.js stands in. Files are in metres, nose along +X, top along +Y.

import { satelliteKind } from "./boxmodels.js";

const BASE = new URL("../models/space/", import.meta.url).href;

// Name patterns in the satellite catalogue, in the order they are tried. Debris and rocket stages are sorted out first.
const NAMED = [
  [/\bISS\b|ZARYA|^INTERNATIONAL SPACE STATION|^POISK\b/, "iss"], // the last is a module that is listed by its own name
  [/\bCSS\b|TIANGONG|TIANHE|WENTIAN|MENGTIAN/, "tiangong"],
  [/CREW DRAGON|DRAGON (FREEDOM|ENDEAVOUR|ENDURANCE|RESILIENCE|GRACE)/, "crew-dragon"],
  [/CARGO DRAGON|DRAGON CRS|^DRAGON\b/, "cargo-dragon"],
  [/STARLINER/, "starliner"],
  [/^SOYUZ[- ]MS/, "soyuz"],
  [/^PROGRESS[- ]MS/, "progress"],
  [/^CYGNUS/, "cygnus"],
  [/^HTV-X/, "htv-x"],
  [/DREAM ?CHASER/, "dream-chaser"],
  [/^SHENZHOU|^SZ-\d+\b(?! MODULE)/, "shenzhou"],
  [/^TIANZHOU/, "tianzhou"],
  [/^HST\b/, "hubble"],
  [/HUBBLE/, "hubble"],
  [/^CXO\b/, "chandra"],
  [/CHANDRA/, "chandra"],
  [/^XMM\b/, "xmm-newton"],
  [/^TESS\b/, "tess"],
  [/^THEMIS\b/, "themis"],
  [/^GOES[- ]?1[3-9]\b/, "goes"],
  [/^LANDSAT[- ]?[89]\b/, "landsat"],
  [/^AQUA\b/, "aqua"],
  [/^AURA\b/, "aura"],
  [/^SUOMI NPP\b|^NOAA[- ]?2[01]\b|^JPSS/, "suomi-npp"],
  [/^TDRS\b/, "tdrs"],
  [/^SENTINEL-6/, "sentinel-6"],
  [/^GRACE\b/, "grace"],
];

// Models of a kind of satellite, not of the one shown.
const BY_KIND = {
  gnss: "gnss", telecom: "telecom", rocket: "stage", debris: "debris", cubesat: "standin-cubesat",
  imaging: "standin-telescope", weather: "standin-orbiter", generic: "standin-orbiter", station: "standin-orbiter",
};

/**
 * The model of a satellite by its catalogue name, layer and size (m): `kind` (a key of SATELLITES, whose box
 * model is the fallback), `file` and `url` (null where only the box model exists), and `real`: whether
 * it is that very type of spacecraft rather than an illustration of its kind.
 */
export function spacecraftModel(name = "", layerId = "", size = null) {
  const kind = satelliteKind(name, layerId, size);
  const upper = String(name).toUpperCase().trim();
  const named = kind === "rocket" || kind === "debris" ? null : NAMED.find(([pattern]) => pattern.test(upper))?.[1] ?? null;
  const file = named ?? BY_KIND[kind] ?? null;
  return { kind, file, url: file && `${BASE}${file}.glb`, real: Boolean(named) };
}
