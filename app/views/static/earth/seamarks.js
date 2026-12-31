// Which model a buoy or beacon from the map gets (the layer "navigation-marks"). Nothing here touches the page.
//
// The choice goes by what is seen, shape and colour, never by the side it marks: red is kept to port in most of the world
// and to starboard in the Americas and Japan. A mark whose look no model has (a black pile, an orange ball) keeps its icon.

// The shapes of the seamark tags that look alike from a boat.
const LOOKS = { can: "can", cylindrical: "can", conical: "cone", spherical: "sphere", spar: "spar", spindle: "spar", barrel: "barrel", pillar: "pillar",
  "super-buoy": "pillar", super_buoy: "pillar", ice_buoy: "spar", stake: "stake", pole: "stake", post: "stake", perch: "stake", withy: "stake", pile: "pile", tower: "pile" };

const MODELS = {
  red: { can: ["red-can", "red-can-cylinder"], cone: "red-cone", spar: "port-spar", pile: "red-pile", stake: "red-stake" },
  green: { can: "green-can", cone: ["green-cone", "green-cone-topmark"], sphere: "green-sphere", spar: "starboard-spar", pile: "green-pile", stake: "green-stake" },
  yellow: { barrel: "yellow-barrel", sphere: ["yellow-sphere", "yellow-sphere-x"], pillar: "special", stake: "yellow-stake-x" },
};
// A pillar carries a can or a cone on top: the can stands on the port side, in both regions.
const PILLARS = { red: { port: "lateral-port", starboard: "red-pillar-cone" }, green: { port: "green-pillar-can", starboard: "lateral-starboard" } };
// Marks that are told by their topmark, whatever carries it.
const WHOLE = { isolated_danger: "isolated-danger", safe_water: "safe-water" };

/** The name of the model for `mark` ({ family, side, shape, colour, beacon, top }, see feeds/seamarks.py), or null. */
export function markModel(mark) {
  if (!mark) return null;
  const { family, side = "", colour, top } = mark;
  if (WHOLE[family]) return WHOLE[family];
  if (family === "cardinal") return /^(north|east|south|west)$/.test(side) ? `cardinal-${side}` : null;
  // Without a shape, a beacon is most often a stake and a buoy a pillar.
  const look = mark.shape ? LOOKS[mark.shape] : mark.beacon ? "stake" : "pillar";
  if (family === "lateral" && look === "pillar") return PILLARS[colour]?.[side.endsWith("starboard") ? "starboard" : side.endsWith("port") ? "port" : colour === "red" ? "port" : "starboard"] ?? null;
  const found = MODELS[colour]?.[look];
  return (Array.isArray(found) ? found[top ? 1 : 0] : found) ?? null;
}
