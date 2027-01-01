// Which 3D model a satellite gets: that of its own type where there is one (Panopta's own set in
// models/satellites/; NASA's models and the Creative Commons collection in models/space/, all credited in
// static/models/CREDITS.md), else a model of its kind. Where the file cannot load, the box model of
// boxmodels.js stands in. Files are in metres, nose along +X, top along +Y.

import { satelliteKind } from "./boxmodels.js";

const BASE = new URL("../models/", import.meta.url).href;

// Name patterns in the satellite catalogue (upper case), in the order they are tried. Debris and rocket stages
// are sorted out before these.
const SPACE = [
  [/\bISS\b(?! OBJECT)|ZARYA|^INTERNATIONAL SPACE STATION|^POISK\b/, "iss"], // the last is a module that is listed by its own name
  [/\bCSS\b|TIANGONG|TIANHE|WENTIAN|MENGTIAN/, "tiangong"],
  [/CREW DRAGON|DRAGON (FREEDOM|ENDEAVOUR|ENDURANCE|RESILIENCE|GRACE)/, "crew-dragon"],
  [/CARGO DRAGON|DRAGON CRS|^DRAGON\b/, "cargo-dragon"],
  [/STARLINER/, "starliner"],
  [/^SOYUZ[- ]MS/, "soyuz"],
  [/^PROGRESS[- ]MS/, "progress"],
  [/^CYGNUS/, "cygnus"],
  [/^HTV-X/, "htv-x"],
  [/DREAM ?CHASER/, "dream-chaser"],
  [/^STARSHIP\b/, "starship-upper-stage"], // a test flight is listed only while it circles the Earth
  [/^SHENZHOU|^SZ-\d+\b(?! MODULE)/, "shenzhou"],
  [/^TIANZHOU/, "tianzhou"],
  [/^HST\b|^HUBBLE SPACE/, "hubble"],
  [/^CXO\b/, "chandra"],
  [/CHANDRA/, "chandra"],
  [/^XMM\b/, "xmm-newton"],
  [/^TESS\b/, "tess"],
  [/^THEMIS\b/, "themis"],
  [/\bGOES[- ]?1[3-9]\b/, "goes"],
  [/^LANDSAT[- ]?[89]\b/, "landsat"],
  [/^AQUA\b/, "aqua"],
  [/^AURA\b/, "aura"],
  [/^SUOMI NPP\b|^NOAA[- ]?2[01]\b|^JPSS/, "suomi-npp"],
  [/^TDRS\b/, "tdrs"],
  [/^SENTINEL-6/, "sentinel-6"],
  [/^SENTINEL-1[A-D]?\b/, "sentinel-1"],
  [/^JWST\b/, "james-webb"],
  [/JAMES WEBB/, "james-webb"],
  [/^GRACE\b/, "grace"],
];

const SATELLITES = [
  // Communications, close to the Earth
  [/^STARLINK/, "starlink-v2-mini"],
  [/STARSH\b|STARSHIELD/, "starlink-v2-mini"],
  [/^ONEWEB/, "oneweb"],
  [/^KUIPER/, "amazon-kuiper"],
  [/^QIANFAN/, "qianfan"],
  [/^HULIANWANG (?!GAOGUI)/, "guowang-hulianwang"],
  [/^GEESAT/, "geesat"],
  [/\bSDA[_ -]/, "sda-transport-york"],
  [/^IRIDIUM 1\d\d\b/, "iridium-next"], // 100 and up are the second generation
  [/^GLOBALSTAR M/, "globalstar-2"],
  [/^ORBCOMM[- ]FM[- ]?1\d\d\b/, "orbcomm-og2"],
  [/^O3B MPOWER/, "o3b-mpower"],
  [/^O3B\b/, "o3b"],
  [/^SPACEMOBILE|^BLUEBIRD|^BLUEWALKER/, "ast-bluebird"],
  [/^RASSVET/, "rassvet"],
  [/^GONETS-M/, "gonets-m"],
  [/^TIANQI\b/, "tianqi"],
  [/^KINEIS/, "kineis"],
  [/^CENTISPACE/, "centispace"],
  [/^LYNK/, "lynk-tower"],
  [/^SKYKRAFT/, "skykraft"],
  // Navigation
  [/^GPS BIIRM?\b/, "gps-iir-m"],
  [/^GPS BIIF/, "gps-iif"],
  [/^GPS BIII/, "gps-iii"],
  [/^COSMOS \d+ \(\d{3}K/, "glonass-k"],
  [/^COSMOS \d+ \(\d{3}\)/, "glonass-m"],
  [/^GSAT0\d\d\d/, "galileo-foc"],
  [/GALILEO/, "galileo-foc"],
  [/^BEIDOU-3 M/, "beidou-3-meo"],
  [/^BEIDOU.* (G\d|IGSO)/, "beidou-geo"],
  [/^QZS/, "qzss-michibiki"],
  [/^IRNSS|^NVS/, "navic-irnss"],
  // Looking at the Earth
  [/^SENTINEL-2/, "sentinel-2"],
  [/^SENTINEL-3/, "sentinel-3"],
  [/^TERRA\b/, "terra"],
  [/^FLOCK|^DOVE\b/, "planet-dove"],
  [/^SKYSAT/, "skysat"],
  [/^PELICAN|^TANAGER/, "pelican-tanager"],
  [/^WORLDVIEW-[12]\b/, "worldview-1-2"],
  [/^WORLDVIEW-[34]\b/, "worldview-3"],
  [/^(WORLDVIEW )?LEGION/, "worldview-legion"],
  [/^GEOEYE/, "geoeye-1"],
  [/^PLEIADES NEO/, "pleiades-neo"],
  [/^PLEIADES/, "pleiades"],
  [/^SPOT[- ][67]\b/, "spot-6-7"],
  [/^GLOBAL-\d/, "blacksky-global"],
  [/^NUSAT/, "satellogic-nusat"],
  [/^GAOFEN[- ]3\b/, "gaofen-3"],
  [/^GAOFEN[- ][16]\b/, "gaofen-1"],
  [/^JILIN/, "jilin-1-gaofen03"],
  [/^SUPERVIEW NEO/, "superview-neo"],
  [/^(ZIYUAN|ZY)[- ]3/, "ziyuan-3"],
  [/^TIANHUI/, "tianhui-1"],
  [/^YAOGAN/, "yaogan-1"],
  [/^(HUANJING|HJ)[- ]2/, "huanjing-2"],
  [/^(HAIYANG|HY)[- ]1/, "haiyang-1c"],
  [/^CBERS/, "cbers-4"],
  [/^CARTOSAT/, "cartosat-1"],
  [/^RESOURCESAT/, "resourcesat-2"],
  [/^OCEANSAT/, "oceansat-1"],
  [/^(KOMPSAT|ARIRANG)-3/, "kompsat-3"],
  [/^CAS500/, "cas500"],
  [/^KANOPUS/, "kanopus-v"],
  [/^RESURS-P/, "resurs-p"],
  [/^GRUS/, "grus"],
  [/^GHGSAT/, "ghgsat"],
  [/^ENMAP|^PRISMA\b/, "enmap-prisma"],
  // Radar
  [/^ICEYE/, "iceye"],
  [/^CAPELLA/, "capella"],
  [/^UMBRA/, "umbra"],
  [/^STRIX/, "strix"],
  [/^QPS-SAR/, "qps-sar"],
  [/^COSMO-SKYMED/, "cosmo-skymed"],
  [/^CSG-/, "cosmo-skymed-sg"],
  [/^TERRASAR|^TANDEM-X|^PAZ\b/, "terrasar-x-tandem-x-paz"],
  [/^RADARSAT/, "radarsat-2"],
  [/^RCM/, "radarsat-constellation"],
  [/^SAOCOM/, "saocom"],
  [/^ALOS-2/, "alos-2"],
  [/^ALOS-4/, "alos-4"],
  [/^NISAR/, "nisar"],
  [/^PIESAT/, "piesat-1"],
  [/^RISAT/, "risat-1"],
  [/^KONDOR/, "kondor-fka"],
  [/^BIOMASS/, "biomass"],
  // Weather
  [/\bMTG-I|^METEOSAT-1[2-9]/, "mtg-i"],
  [/\bMTG-S/, "mtg-s"],
  [/\bMSG\b|^METEOSAT-([89]|1[01])\b/, "meteosat-second-generation"],
  [/^HIMAWARI-[89]/, "himawari-8-9"],
  [/^FENGYUN 3/, "fengyun-3"],
  [/^FENGYUN 4/, "fengyun-4"],
  [/^METOP-SG/, "metop-sg-a"],
  [/^METOP/, "metop"],
  [/^METEOR-M/, "meteor-m"],
  [/^ELEKTRO-L|^ARKTIKA-M/, "elektro-l-arktika-m"],
  [/^INSAT-3D/, "insat-3d"],
  [/^GEO-KOMPSAT-2/, "geo-kompsat-2a"],
  [/^DMSP/, "dmsp"],
  [/^WSF-M/, "wsf-m"],
  [/^FORMOSAT-7|^COSMIC-2/, "cosmic-2-formosat-7"],
  [/^CYGFM|^CYGNSS/, "cygnss"],
  [/^LEMUR/, "spire-lemur"],
  [/^TIANMU/, "tianmu"],
  [/^YUNHAI/, "yunhai"],
  [/^TOMORROW/, "tomorrow-io"],
  // Science
  [/^SWOT/, "swot"],
  [/^JASON/, "jason-3"],
  [/^CRYOSAT/, "cryosat-2"],
  [/^ICESAT/, "icesat-2"],
  [/^SMAP/, "smap"],
  [/^SMOS/, "smos"],
  [/^GPM/, "gpm-core"],
  [/^OCO/, "oco-2"],
  [/^PACE\b/, "pace"],
  [/^EARTHCARE/, "earthcare"],
  [/^SWARM\b/, "swarm"],
  [/^GCOM-W/, "gcom-w"],
  [/^GOSAT/, "gosat"],
  [/^ENVISAT/, "envisat"],
  [/^SDO\b/, "sdo"],
  [/^HINODE|^SOLAR-B/, "hinode"],
  [/^FGRST|^FERMI|^GLAST/, "fermi"],
  [/^NUSTAR/, "nustar"],
  [/^IXPE/, "ixpe"],
  [/^SPHEREX/, "spherex"],
  [/^XRISM/, "xrism"],
  [/^EINSTEIN PROBE/, "einstein-probe"],
  [/^SVOM/, "svom"],
  [/^CHEOPS/, "cheops"],
  [/^MMS[- ]?\d/, "mms"],
  [/^PROBA-3/, "proba-3"],
  [/^LAGEOS|^LARES/, "lageos-lares"],
  [/^AJISAI|^EGS\b/, "ajisai"],
  // Television, telephone and data from the geostationary ring: ones of a kind first, then by the maker's model line
  [/^VIASAT-3/, "viasat-3"],
  [/^JUPITER 3/, "jupiter-3"],
  [/ECHOSTAR 24/, "jupiter-3"],
  [/^INMARSAT 4/, "inmarsat-4"],
  [/^INMARSAT 6/, "inmarsat-6"],
  [/^THURAYA/, "thuraya"],
  [/^SKYTERRA|^TERRESTAR/, "skyterra-terrestar"],
  [/^TIANLIAN/, "tianlian"],
  [/^MEV-/, "mev"],
  [/^AEHF/, "aehf"],
  [/^MUOS/, "muos"],
  [/^SBIRS/, "sbirs"],
  [/^UFO \d/, "ufo"],
  [/^SKYNET 5/, "skynet-5"],
  [/^ARCTURUS|^NUVIEW|^AGILA\b|^ASTRANIS/, "astranis-microgeo"],
  [/^WGS\b|^INMARSAT 5|^GALAXY 3C|^ANIK F2|^DIRECTV 1[0-2]\b|^VIASAT-2|^INTELSAT (21|22|29E|33E|35E|37E)\b|^HORIZONS-3E|^ABS-(2A|3A)|^EUTELSAT 11[57] WEST B|^SES-(9|15|20|21)\b|^JCSAT-18|^AMOS-17|^M(EXSAT|ORELOS) 3|^NUSANTARA LIMA/, "boeing-702"],
  [/^INTELSAT (14|17|19|20|30|31|34|36|39|40E|90\d)\b|^ECHOSTAR (11|14|16|17|18|19|21|23|25)\b|^ASIASAT [5-9]\b|^STAR ONE (C4|D)|^AMAZONAS [35]\b|^HISPASAT 30W|^QUETZSAT|^JCSAT-(2B|16|110A)|^BSAT-4|^BULGARIASAT|^AZERSPACE 2|^ES'HAIL 1|^EUTELSAT (65 WEST A|117 WEST A|7C)|^TELSTAR 1[189][NV]|^THAICOM 4|^NUSANTARA SATU|^TELKOM 4|^SES-(4|5|7|11)\b|^SKY MUSTER|^SXM-|^FM-[56]\b|^XM-5|^GALAXY (16|18|19|28|31|32|35|36|37)\b|^NIMIQ [56]\b|^OPTUS (10|C1)|^DIRECTV (5|8|14)\b|^ICO G1|^VIASAT-1|^ABS-[24]\b|^SPAINSAT$|^THOR 7|^ANIK G1|^NSS-12/, "maxar-ssl-1300"],
  [/^EUTELSAT HOTBIRD 13[FG]|^SPAINSAT NG|^BADR-8|BADR-8\)|^THURAYA-4/, "airbus-eurostar-neo"],
  [/^ASTRA (1M|1N|2E|2F|2G|3B|5B)|^ANIK F(1R|3)|^ARABSAT-5|^BADR-|^EUTELSAT (3B|70B|9B|172B|HOTBIRD 13C|KA-SAT)|^YAHSAT 1|^SES-(6|10|12|14)\b|^NIMIQ 4|^AMAZONAS 2|^MEASAT-?\s?3[BD]|^INTELSAT 32E|^TELSTAR 12V|^DIRECTV 15|^ECHOSTAR 15|^TURKSAT 5|^EXPRESS-AM(7|U1)|^SYRACUSE 4B|^AT&T T-16/, "airbus-eurostar-e3000"],
  [/^EUTELSAT (KONNECT|10B|36D)|^AMAZONAS NEXUS|^SES-17|^SYRACUSE 4A|^ASTRA 1P/, "thales-spacebus-neo"],
  [/^EUTELSAT (16A|21B|36B|8 WEST B|174A)|^NILESAT|^KOREASAT [5-7]A?\b|^TURKMENALEM|^TURKSAT 3A|^THOR 6|^HELLAS-SAT 3|^BANGABANDHU|^SGDC|^TELKOM 3S|^APSTAR-7|^YAMAL (402|601)|^EXPRESS-AM8|^NSS-10|^GALAXY 17|^RASCOM|^ATHENA-FIDUS|^MERAH PUTIH 2|^SES-22/, "thales-spacebus-4000"],
  [/^ASTRA (1KR|1L|4A)|^ECHOSTAR 10|^AMC-1[4-6]|^JCSAT-(3A|5A|12|13)|^VINASAT|^BSAT-3|^ABS-6|^ARABSAT-6A|^HELLAS-SAT 4|^NIMIQ 2/, "lockheed-a2100"],
  [/^SES-([1-38]|18|19)\b|^INTELSAT (11|15|16|18|23|28)\b|^GALAXY (30|33|34)\b|^HORIZONS-2|^OPTUS D|^THAICOM [68]|^AMAZONAS 4A|^STAR ONE C3|^EUTELSAT 5 WEST B|^MEASAT-3A|^NSS-9|^SKY MEXICO|^AZERSPACE 1|^HYLAS [24]|^THOR 5|^AL YAH 3/, "northrop-geostar"],
  [/^EXPRESS\b|^YAMAL (300K|401)|^LUCH-5/, "reshetnev-express"],
  [/^ZHONGXING|^CHINASAT|^TIANTONG|^BELINTERSAT|^LAOSAT|^ALCOMSAT|^NIGCOMSAT|^TKSAT|^PAKSAT|^APSTAR-(6|9)/, "dfh-4"],
  [/^GSAT-|^CMS-|^INSAT-4/, "isro-i-3k"],
  [/^SUPERBIRD|^ST-2|^TURKSAT 4|^ES'HAIL 2|^DSN-|^LUCAS/, "mitsubishi-ds2000"],
  // Others
  [/^HAWK-/, "hawkeye-360"],
  [/^TJS-/, "tjs"],
  [/^(SHIJIAN|SJ)-/, "shijian-17"],
  [/^(SHIYAN|SY)-/, "shiyan-1"],
  [/^MERIDIAN/, "meridian"],
  [/^ION SCV/, "d-orbit-ion"],
  // Families known to be CubeSats, whose size the catalogue mostly leaves out
  [/^TEVEL|^FOX-1|^FUNCUBE/, "cubesat-1u"],
  [/^SITRO-AIS|^ASTROCAST|^GEOSCAN|^NETSAT|^AAC-(AIS|HSI)-SAT|^HERMES-|^PREFIRE|^NORBI/, "cubesat-3u"],
  [/^BRO-\d|^CONNECTA|^STARLING|^SATELIOT|^GNOMES|^CENTAURI-/, "cubesat-6u"],
];

// Upper stages, by the names of the rockets they belong to.
const STAGES = [
  [/^SL-16\b/, "zenit-sl16"], [/^SL-8\b/, "kosmos-3m-sl8"], [/^SL-3\b/, "vostok-sl3-block-e"], [/^SL-14\b/, "tsyklon-sl14"],
  [/^CZ-[234]/, "long-march-2d"], [/CENTAUR\b/, "centaur-iii"], [/^ARIANE 5\b/, "ariane-5-esc-a"], [/^H-2/, "h-iia"],
];

// Drawn after what little is published of them, or one shape for a name that covers several designs: shown as an
// illustration, not as the craft itself.
const ILLUSTRATED = new Set(["qianfan", "guowang-hulianwang", "sda-transport-york", "rassvet", "centispace", "skykraft", "superview-neo", "yaogan-1",
  "piesat-1", "tianmu", "yunhai", "tjs", "shijian-17", "shiyan-1", "long-march-2d", "centaur-iii",
  "cubesat-1u", "cubesat-3u", "cubesat-6u"]);

// Models of a kind of satellite, not of the one shown.
const BY_KIND = {
  gnss: "space/gnss", telecom: "space/telecom", rocket: "space/stage", debris: "space/debris",
  imaging: "space/standin-telescope", weather: "space/standin-orbiter", generic: "space/standin-orbiter", station: "space/standin-orbiter",
};
// A small one is drawn as the CubeSat nearest its size (m).
const CUBESATS = [[0.2, "1u"], [0.4, "3u"], [0.7, "6u"], [1.1, "12u"]];
const cubesat = (size) => `satellites/cubesat-${CUBESATS.find(([most]) => size <= most)?.[1] ?? "12u"}`;

const match = (table, name) => table.find(([pattern]) => pattern.test(name))?.[1] ?? null;

/**
 * The model of a satellite by its catalogue name, layer and size (m): `kind` (a key of SATELLITES in boxmodels.js, whose box
 * model is the fallback), `file` (its key in credits.json) and `url`, and `real`: whether it is that very type of
 * spacecraft rather than an illustration of its kind.
 */
export function spacecraftModel(name = "", layerId = "", size = null) {
  const kind = satelliteKind(name, layerId, size), upper = String(name).toUpperCase().trim(), metres = Number(size);
  let file = null, real = false;
  if (kind === "rocket") file = match(STAGES, upper);
  else if (kind !== "debris") {
    const own = match(SPACE, upper);
    if (own) return { kind, file: `space/${own}`, url: `${BASE}space/${own}.glb`, real: true };
    file = match(SATELLITES, upper);
  }
  if (file) {
    real = !ILLUSTRATED.has(file);
    file = `satellites/${file}`;
  } else if (kind === "cubesat" || (kind === "generic" && metres > 0 && metres <= 1.1)) file = cubesat(metres > 0 ? metres : 0.34);
  else file = BY_KIND[kind] ?? BY_KIND.generic;
  return { kind, file, url: `${BASE}${file}.glb`, real };
}

/** Every file the names can lead to, for the tests: a model that no name reaches would never be seen. */
export const modelFiles = () => [...SPACE.map(([, file]) => `space/${file}`), ...[...SATELLITES, ...STAGES].map(([, file]) => `satellites/${file}`),
  ...CUBESATS.map(([, size]) => `satellites/cubesat-${size}`), ...Object.values(BY_KIND)];
