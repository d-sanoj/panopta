// The keyless command bar: plain commands typed into "Ask the globe" turned into the assistant's own
// actions without a model. "thermal and earthquakes near Tokyo, north up", "follow BAW123", "hide
// flights", "rewind 3 hours", "can I fly a drone here". With an AI key set, a line that parses fully is
// still answered here (instantly, at no cost) and anything else goes to the model; without a key, what
// does not parse is tried as a place.
//
// Pure: no page, no Cesium, so it can be tested on its own. A line is split into clauses; each clause is
// a camera move, a visual style, layers on or off, something to follow, a panel or tool, a time shift, a
// story, or a place. The plan runs the camera first, so layers load for the new view, and following last.
// The approach follows MIT-licensed prior work (THIRD_PARTY_NOTICES.md); the vocabulary is Panopta's.

const CAMERA = [
  [/^(zoom in|closer|get closer)$/, "zoom_in"],
  [/^(zoom out|further out|farther out|back out)$/, "zoom_out"],
  [/^((show )?(the )?(whole|entire) (earth|globe|world|planet)|global view|zoom out all the way)$/, "whole_earth"],
  [/^((show )?(all|every) (the )?satellites|zoom out to (see )?(all )?(the )?satellites)$/, "all_satellites"],
  [/^(north up|face north|point north|reset (the )?(heading|north))$/, "north_up"],
  [/^(top[- ]down|look (straight )?down|2d( view)?|flat( view)?)$/, "top_down"],
  [/^(tilt|3d( view)?|tilt( to)? 3d|look across)$/, "tilt_3d"],
  [/^(orbit|orbit here|spin|circle (around|here))$/, "orbit"],
  [/^(stop|stop (orbiting|spinning|following|that|moving)|stand still)$/, "stop"],
];

const STYLES = [
  [/^(normal|default|plain|regular|no)( (style|view|look|filter|colou?rs?))?$|^(style|filter) off$/, "off"],
  [/^(thermal|flir|infra-?red|heat( vision)?)( (view|mode|style|camera))?$/, "flir"],
  [/^(night ?vision|nvg)( (view|mode|style))?$/, "nvg"],
  [/^(crt|retro|old tv)( (view|mode|style|look))?$/, "crt"],
  [/^(noir|mono|monochrome|grey ?scale|gray ?scale)( (view|mode|style|look))?$/, "mono"],
];

// Everyday words for layers, beyond their names and ids.
const SYNONYMS = {
  flights: ["flights", "planes", "aircraft", "airplanes", "air traffic", "jets"],
  "military-flights": ["military aircraft", "military flights", "military planes", "warplanes"],
  earthquakes: ["earthquakes", "quakes", "seismic"],
  "active-fires": ["fires", "wildfires", "active fires", "hotspots"],
  "fire-perimeters": ["fire perimeters", "wildfire perimeters"],
  cyclones: ["cyclones", "hurricanes", "typhoons", "storms", "tropical storms"],
  "volcano-alerts": ["volcanoes", "volcano alerts", "eruptions"],
  "sat-stations": ["space stations", "stations"],
  satellites: ["satellites", "sats"],
  "sat-active": ["ungrouped satellites", "other satellites"],
  "sat-starlink": ["starlink"],
  "sat-classified": ["classified satellites", "spy satellites", "secret satellites"],
  launches: ["launches", "rocket launches", "rockets", "space missions"],
  ais: ["ships", "vessels", "boats", "shipping"],
  "drone-airspace": ["drone airspace", "drone zones", "no fly zones", "no-fly zones", "laanc"],
  "nws-alerts": ["weather alerts", "warnings", "nws alerts"],
  "sea-marks": ["sea marks", "buoys", "nautical marks"],
  "ski-pistes": ["ski runs", "pistes", "ski slopes"],
};

const FILLER = /^(please |can you |could you |would you |i want to |i'd like to |let's |lets )+|( please| for me| right now| now)+$/g;
const SHOW = /^(show( me)?|turn on|switch on|enable|add|display|bring up|put on|load)\s+(the\s+|all\s+)?(.+?)(\s+layers?)?$/;
const HIDE = /^(hide|turn off|switch off|disable|remove|drop|take off|clear)\s+(the\s+|all\s+)?(.+?)(\s+layers?)?$/;
const CLEAR_ALL = /^((clear|hide|remove|turn off|switch off)( all)?( the)? (everything|layers|all layers|map)|clear( all)?|no layers)$/;
const FLY = /^(fly|go|take me|jump|head|move|travel|zoom)( (to|over|into|towards?))?\s+(.+)$/;
const NEAR = /^(.+?)\s+(near|around|over|in|at)\s+(.+)$/;
// Asking where a place is marks it (and goes there).
const WHERE = /^(where is|where's|wheres|where are|locate|mark|pin|show me where)( the)?\s+(.+?)( is| are)?( on the map)?$/;
const CLEAR_MARKS = /^(clear|remove|hide|delete|drop)( all)?( the| my)? (marks|pins|markers|marked places|place ?marks)$/;
const CALLSIGN = /^[a-z]{2,3}\d{1,4}[a-z]{0,2}$/;
// Words that make "show me …" a question for the model, not a place name: "the busiest airports".
const NOT_A_PLACE = /\b(directions?|routes?|navigat\w*|distance|far|from|driving|walking|cycling|busiest|biggest|largest|tallest|highest|deepest|longest|nearest|closest|best|worst|most|least|top|all|every|any|some|which|where|what|how|why|who|flights?|planes?|ships?|with|without|that|than|between|compare|today|yesterday|last|latest|recent|tomorrow|tonight|forecast|weekend|should|would|could)\b/;
// Directions between two places: "directions from the Taj Mahal to Charminar", "walking route to the Louvre",
// "how do I get from Agra to Hyderabad", "from Paris to Lyon by bike". No start means "from the current view".
const ROUTE = [
  /^(?:(?:show|get|give|find|plan|draw|open)(?: me)?(?: the| a)? )?(?:(driving|walking|cycling|bike|flight) )?(?:directions?|route|way|path|navigation|navigate|drive|walk|cycle|ride|fly)(?: me)?(?: from (.+?))? to (.+?)(?: (?:by|on|via) (car|bike|bicycle|foot|walking|plane|air|flight))?$/,
  /^how (?:do i|can i|to|would i) (?:get|go|drive|walk|cycle|travel)(?: from (.+?))? to (.+?)(?: (?:by|on) (car|bike|bicycle|foot|walking|plane|air|flight))?$/,
  /^from (.+?) to (.+?)(?: (?:by|on) (car|bike|bicycle|foot|walking|plane|air|flight))?$/,
];
const MODES = { driving: "car", car: "car", walking: "foot", walk: "foot", foot: "foot", cycling: "bike", bike: "bike", bicycle: "bike",
  flight: "flight", plane: "flight", air: "flight" };

function routeOf(clause) {
  for (const [index, pattern] of ROUTE.entries()) {
    const m = pattern.exec(clause);
    if (!m) continue;
    const [lead, from, to, by] = index === 0 ? [m[1], m[2], m[3], m[4]] : [null, m[1], m[2], m[3]];
    // "walk to …", "cycle to …", "fly to X from Y": the verb picks the mode when nothing else does.
    const verb = /^(?:(?:show|get|give|find|plan|draw|open)(?: me)?(?: the| a)? )?(walk|cycle|ride|fly)\b/.exec(clause)?.[1];
    const mode = MODES[by] ?? MODES[lead] ?? { walk: "foot", cycle: "bike", ride: "bike", fly: "flight" }[verb] ?? "car";
    if (!to || NOT_A_PLACE.test(to) || (from && NOT_A_PLACE.test(from))) return null;
    // "fly to Tokyo" moves the camera; only "fly from X to Y" asks for a flight route.
    if (verb === "fly" && !from) return null;
    return { name: "navigate", args: { ...(from ? { from } : {}), to, mode } };
  }
  return null;
}

const placeOrNull = (place) => (place && !NOT_A_PLACE.test(place) && place.split(" ").length <= 8 ? place : null);

export function normalise(text) {
  return String(text ?? "").toLowerCase().replace(/[‘’]/g, "'").replace(/[“”"!?.]+/g, " ").replace(/\bblack[- ]and[- ]white\b/g, "noir")
    .replace(/\s+/g, " ").trim().replace(FILLER, "").trim();
}

/** Split a line into clauses on commas, semicolons, "then" and "and" (after "black and white" became noir). */
export function clauses(text) {
  return normalise(text).split(/\s*(?:,|;|\band then\b|\bthen\b|\band\b|&)\s*/).map((part) => part.trim()).filter(Boolean);
}

/** The layers a phrase names: "earthquakes and fires" → ["earthquakes", "active-fires"]. Longest match wins. */
export function matchLayers(phrase, catalog = []) {
  const words = phrase.trim().replace(/^(the|all) /, "");
  const ids = new Set(catalog.map((layer) => layer.id));
  const table = [];
  for (const layer of catalog) {
    table.push([layer.name.toLowerCase().replace(/\s*\(.*\)$/, ""), layer.id], [layer.name.toLowerCase(), layer.id], [layer.id.replace(/-/g, " "), layer.id]);
  }
  for (const [id, names] of Object.entries(SYNONYMS)) if (!ids.size || ids.has(id)) for (const name of names) table.push([name, id]);
  const singular = (word) => word.replace(/ies$/, "y").replace(/s$/, "");
  for (const [name, id] of table.sort((a, b) => b[0].length - a[0].length)) {
    if (words === name || singular(words) === singular(name)) return [id];
  }
  return [];
}

// --- Exact requests: "live tvs in Telangana", "show me TV99", "flights from the USA to India" ------
// These become one show_on_map step: a small search plan for the server (services/finder.py), which looks through
// the map's own data and answers only the matches.
const LEAD = /^(?:(?:can i see|i want to (?:see|watch)|show|find|get|give|list|display|see|open|watch|play|mark|pull up|bring up|tune (?:in )?to|locate|where are|where is|where's)(?: me)?(?: |$))?(?:(?:only|just|all|the|every|any|some|of|currently|current)(?: |$))*/;
const ENDING = /(?: (?:right now|at the moment|currently|on the (?:map|globe)|on tv|live right now))+$/;
const TV_NOUN = /^(?:(.+?) )?(?:live )?(tvs|televisions?|tv|(?:tv |television )?(?:channels?|stations?|broadcasts?))(?: live)?(?: (?:in|from|of|at|for|across|near|around) (.+))?$/;
const LIVE_NAME = /^(?:(live) )?(.+?)(?: (live))?(?: (?:from|in|of) (.+))?$/;
// What a channel can be about or speak: words to match, where other words are its name ("Telugu TV", but "Zee TV").
const TV_TOPIC = /^(?:news|sports?|music|movies?|films?|kids|children|cartoons?|religious|devotional|business|weather|comedy|cooking|documentary|education(?:al)?|entertainment|general|family|lifestyle|culture|travel|shopping|legislative|government|animation|classic|science|auto|outdoor|series|english|hindi|telugu|tamil|kannada|malayalam|marathi|bengali|bangla|gujarati|punjabi|urdu|odia|oriya|assamese|bhojpuri|nepali|sinhala|spanish|french|german|italian|portuguese|arabic|persian|farsi|turkish|russian|ukrainian|polish|greek|dutch|chinese|mandarin|cantonese|japanese|korean|vietnamese|thai|indonesian|malay|hebrew|swahili)$/;
const CHANNEL_LIKE = /(?:^|\s)[a-z0-9]*tv[0-9]*(?:\s|$)|\S+ news(?:\s|$)|^(?:cnn|bbc|cnbc|msnbc|ndtv|espn|al jazeera|france 24|bloomberg|euronews|dw|nhk|rt|cgtn|aaj tak|republic bharat)(?:\s|$)/;
const PLAIN_NEWS = /^(?:(?:world|local|breaking|latest|sports|today's|top|more|good|bad|live|tv|national|international) )?news(?:\s|$)/;
const CAMERA_NOUN = /^(?:live |traffic |road |street |highway |public )*(?:cameras?|webcams?|cams?|cctvs?)$/;
const FLIGHT_NOUN = "(?:flights?|planes?|aircrafts?|airplanes?|aeroplanes?|jets?)";
const MOVING = "(?: (?:that are |which are )?(?:coming|going|flying|travell?ing|headed|heading|bound|inbound|outbound|departing|arriving|landing|leaving))?";
const FLIGHTS = new RegExp(`^(?:(.+?) )?${FLIGHT_NOUN}${MOVING}(?: (?:from|out of) (.+?))?${MOVING}(?: (?:to|into|for|towards?) (.+))?$`);
const FLIGHTS_TO = new RegExp(`^(?:(.+?) )?${FLIGHT_NOUN}${MOVING} (?:to|into|for|towards?) (.+?) from (.+)$`);
const FROM_TO_FLIGHTS = new RegExp(`^from (.+?) to (.+?) ${FLIGHT_NOUN}$`);
const FLIGHT_NUMBER = /^(flight )?((?:[a-z]{2,3}|[a-z]\d|\d[a-z])( ?)\d{1,4}[a-z]{0,2})$/;
const IN_PLACE = /^(.+?) (near|around|close to|in|over|at|across|within|inside) (.+)$/;
const STRENGTH = /(?: (?:above|over|of at least|at least|stronger than|bigger than|greater than|of)(?: magnitude)? (\d+(?:\.\d+)?)(?: (?:or|and) (?:more|higher|above|stronger|up)|\+)?)(?= |$)|(?:^| )(?:magnitude|m) ?(\d+(?:\.\d+)?)\+?(?= |$)/;

const named = (place) => placeOrNull(String(place ?? "").replace(/^the /, "").trim());
const step = (args) => ({ name: "show_on_map", args: Object.fromEntries(Object.entries(args).filter(([, value]) => value != null && value !== "")) });

/** The kind of thing a phrase names, as the server's `what`: a layer that can be searched, cameras, or an airline's flights. */
function kindIn(phrase, catalog) {
  if (CAMERA_NOUN.test(phrase)) return { what: "cameras" };
  const [id] = matchLayers(phrase, catalog);
  if (id) {
    const layer = catalog.find((entry) => entry.id === id);
    const mode = layer?.mode ?? "data";
    // A picture layer cannot be searched, satellites are only placed on the globe itself, and some layers only answer around the view: those are turned on instead.
    if (mode === "tiles" || /^sat/.test(id) || (layer?.local && !/flights|squawks/.test(id))) return null;
    return { what: mode === "data" ? id : phrase };
  }
  const air = new RegExp(`^(.+) ${FLIGHT_NOUN}$`).exec(phrase);
  return air && !NOT_A_PLACE.test(air[1]) ? { what: "flights", airline: air[1] } : null;
}

function findStep(clause, catalog) {
  const typed = clause.replace(ENDING, "");
  let m;
  // "Only the Air India ones", "just those to Delhi": narrow what is already shown.
  if ((m = /^(?:narrow (?:it|that|this|them|those)(?: down)? to |(?:now )?show(?: me)? )?(?:only|just)(?: show(?: me)?)?(?: the)? (.+)$/.exec(typed)) && !/\b(?:show me)\b/.test(typed)) {
    const fresh = findStep(m[1], catalog);
    if (fresh?.args.region || fresh?.args.near || fresh?.args.from || fresh?.args.to) return fresh;
    const rest = m[1].replace(/^(?:those|ones|them)(?: that are| which are)? /, "");
    const place = /^(?:(?:going|flying|heading|landing|coming|leaving) )?(to|from|in|near) (.+)$/.exec(rest);
    if (place && named(place[2])) return step({ refine: true, [place[1] === "in" ? "region" : place[1]]: named(place[2]) });
    const words = rest.replace(/ (?:ones?|flights?|planes?|channels?|cameras?|tvs?)$/, "");
    if (!matchLayers(rest, catalog).length && !place && words.split(" ").length <= 4) return step({ refine: true, match: words });
    return null;
  }
  // "The Telugu one", "open the Telugu one": picks from what is already shown.
  if ((m = /^(?:(?:show|open|play|watch|pick)(?: me)? )?the (.+) one$/.exec(typed)) && !NOT_A_PLACE.test(m[1]) && !/\b(?:other|next|previous|first|second|third|last|same)\b/.test(m[1])) return step({ refine: true, match: m[1] });
  const said = typed.slice(LEAD.exec(typed)[0].length).trim();
  const verb = said !== typed;
  if (!said || /^(?:hide|turn|switch|remove|clear|stop|disable|follow|track|highlight|spotlight|fly|go|zoom|take)\b/.test(said)) return null;

  // Flights by where they come from and go to, and by airline.
  const asked = said.replace(/^(?:what|which|are there|is there)(?: any)? /, "").replace(/^(.*?)(flights?|planes?|aircraft) (?:are|is) /, "$1$2 ");
  const trip = (m = FROM_TO_FLIGHTS.exec(asked)) ? { from: m[1], to: m[2] } : (m = FLIGHTS_TO.exec(asked)) ? { who: m[1], to: m[2], from: m[3] }
    : (m = FLIGHTS.exec(asked)) ? { who: m[1], from: m[2], to: m[3] } : null;
  if (trip && (trip.from || trip.to)) {
    const [from, to] = [named(trip.from), named(trip.to)];
    if ((trip.from && !from) || (trip.to && !to) || (trip.who && NOT_A_PLACE.test(trip.who))) return null;
    const own = trip.who ? matchLayers(`${trip.who} flights`, catalog)[0] ?? matchLayers(`${trip.who} aircraft`, catalog)[0] : null;
    return step({ what: own ?? "flights", airline: own ? null : trip.who?.replace(/^live$/, ""), from, to });
  }
  if ((m = FLIGHT_NUMBER.exec(said)) && !CHANNEL_LIKE.test(said) && (m[1] || (verb && !m[3]))) return step({ what: "flights", name: m[2].replace(/ /g, "").toUpperCase() });

  // Live TV: the channels of a place or a subject, or one channel by name.
  if ((m = TV_NOUN.exec(said)) && !NOT_A_PLACE.test(m[1] ?? "")) {
    const about = (m[1] ?? "").replace(/(?:^| )(?:live|the)(?= |$)/g, "").trim();
    const place = m[3] ? named(m[3]) : null;
    if (m[3] && !place) return null;
    const many = /s$/.test(m[2]);
    if (!about) return place ? step({ what: "live_tv", region: place }) : { name: "set_layers", args: { on: ["news-tv"] } };
    if (about.split(" ").every((word) => TV_TOPIC.test(word)) || (many && !/\d/.test(about))) return step({ what: "live_tv", match: about, region: place });
    return step({ what: "live_tv", name: /^(?:tv|television)$/.test(m[2]) ? `${about} ${m[2]}` : about, region: place });
  }
  if (/^live (?:tv )?news$/.test(said)) return { name: "set_layers", args: { on: ["news-tv"] } };
  const player = /^(?:watch|play|tune (?:in )?to)\b/.test(typed);
  if ((m = LIVE_NAME.exec(said)) && (player || m[1] || m[3] || CHANNEL_LIKE.test(m[2]))) {
    const name = m[2].replace(/^(?:tv )?channel /, "");
    const place = m[4] ? named(m[4]) : null;
    const thing = matchLayers(name, catalog).length || CAMERA_NOUN.test(name);
    if (!thing && !PLAIN_NEWS.test(name) && !NOT_A_PLACE.test(name) && !/\b(?:places?|countries|story|about)\b/.test(name) && name.split(" ").length <= 6 && (!m[4] || place)) {
      return step({ what: "live_tv", name, region: place });
    }
  }

  // Anything else on the map, in or near a place, or above a strength.
  const strength = STRENGTH.exec(said);
  const bare = strength ? said.replace(STRENGTH, " ").replace(/\s+/g, " ").trim() : said;
  const minimum = strength ? Number(strength[1] ?? strength[2]) : null;
  if ((m = IN_PLACE.exec(bare))) {
    const kind = kindIn(m[1], catalog);
    const place = named(m[3]);
    if (kind && place && !/^(?:view|sight)$/.test(place)) return step({ ...kind, minimum, [/near|around|close/.test(m[2]) || /^(?:here|me|this area)$/.test(place) ? "near" : "region"]: place });
    return null;
  }
  const kind = kindIn(bare, catalog);
  return kind && (minimum != null || kind.airline) && kind.what !== "cameras" ? step({ ...kind, minimum }) : null;
}

/** A single clause as steps, or null when it is not a command (it may still be a place). */
export function parseClause(clause, catalog, stories = []) {
  for (const [pattern, action] of CAMERA) if (pattern.test(clause)) return [{ name: "camera", args: { action } }];
  for (const [pattern, mode] of STYLES) if (pattern.test(clause)) return [{ name: "set_optics", args: { mode } }];
  if (CLEAR_ALL.test(clause)) return [{ name: "clear_layers", args: {} }];
  if (/^(clear|stop|no|remove) (the )?(spotlight|highlights?)$/.test(clause)) return [{ name: "clear_spotlight", args: {} }];
  if (CLEAR_MARKS.test(clause)) return [{ name: "clear_marks", args: {} }];
  const route = routeOf(clause);
  if (route) return [route];
  let m;
  if ((m = /^(?:(?:when is|show(?: me)?) (?:the )?)?next (visible )?(iss|international space station|hubble|tiangong) pass(?: (?:over|above|near|in) (.+)| (here))?$/.exec(clause))
      && (!m[3] || placeOrNull(m[3]))) {
    return [{ name: "satellite_pass", args: { satellite: m[2], ...(m[1] ? { visible: true } : {}), ...(m[3] ? { place: m[3] } : {}) } }];
  }
  if ((m = /^(?:(?:what is|what's|what s|how is|how's|how s|show me|show|check|get) (?:the )?)?(?:(?:current )?weather|(?:current )?temperature)(?: like)?(?: (?:in|at|for|near) (.+)| (here|there))?$/.exec(clause))
      && (!m[1] || placeOrNull(m[1]) && !/\b(?:today|tomorrow|tonight|yesterday|forecast|week|weekend)\b/.test(m[1]))) {
    const place = m[1] ?? m[2];
    return [{ name: "weather_here", args: place ? { place } : {} }];
  }
  if ((m = /^(military( context| awareness)?|what military (is|are) (near|around) (here|me)|military (near|around) (here|me))$/.exec(clause))) return [{ name: "military_context", args: {} }];
  // Analyst questions answered from loaded data: counts, superlatives and follow-ups.
  if (/^(?:how many|count|number of) /.test(clause)) clause = clause.replace(/ (?:are there |is there |are |is )?(here|in view|on (?:the )?screen|in sight)$/, " in view");
  if ((m = /^(?:how many|count( the)?|number of) (.+?)(?: are there| are| is there)?(?: (in|over|near|around|within 50 km of) (.+?))?( right now| now)?$/.exec(clause))) {
    const ids = matchLayers(m[2].replace(/ (are|is) (there|flying|active|visible|on the map)$/, ""), catalog);
    if (ids.length) return [{ name: "analyst_query", args: { layers: ids, aggregate: "count", ...analystScope(m[3], m[4]) } }];
  }
  if ((m = /^(?:what is |what's |show me |find )?(?:the )?(strongest|biggest|largest|highest|lowest|fastest|slowest|deepest|closest|nearest) (.+?)(?: (in|over|near|around) (.+?))?$/.exec(clause))) {
    const ids = matchLayers(m[2], catalog);
    const pick = superlative(m[1], ids[0]);
    if (ids.length && pick) return [{ name: "analyst_query", args: { layers: ids, ...pick, ...analystScope(m[3], m[4]) } }];
  }
  if ((m = /^which (?:of (?:those|them|these)|one) is (?:the )?(strongest|biggest|largest|highest|lowest|fastest|slowest|deepest|closest|nearest)$/.exec(clause))) {
    const pick = superlative(m[1], null);
    if (pick) return [{ name: "analyst_query", args: { follow_up: true, ...(pick.aggregate ? { sort_by: pick.field, order: pick.aggregate === "min" ? "asc" : "desc" } : pick), limit: 5 } }];
  }
  if ((m = /^(?:turn |switch )?(?:the )?(?:cyber )?sonar(?: sweep)?(?: (on|off))?$|^(?:turn|switch) (on|off) (?:the )?(?:cyber )?sonar$/.exec(clause))) return [{ name: "sonar", args: (m[1] ?? m[2]) ? { on: (m[1] ?? m[2]) === "on" } : {} }];
  if (/^(radio tuner|(open |show )?(the )?radio tuner|tune (the |a )?radio|tune in|listen to (the )?radio|radio dial)$/.test(clause)) return [{ name: "radio_tuner", args: {} }];
  if (/^(can i fly (a )?drone( here)?|drone (check|rules)( here)?|is it legal to fly (a )?drone here)$/.test(clause)) return [{ name: "drone_check", args: {} }];
  if (/^((show|find|open)( me)?( the)? )?(nearest|closest) (live |traffic )?(camera|webcam|cam)$/.test(clause)) return [{ name: "show_nearest_camera", args: {} }];
  if ((m = /^(wind|wind particles|animated wind) (on|off)$/.exec(clause))) return [{ name: "weather_motion", args: { wind: m[2] === "on" } }];
  if (/^(back to )?(live|now|real time|the present)$|^go live$/.test(clause)) return [{ name: "world_clock", args: { live: true } }];
  if ((m = /^(rewind|go back|back|forward|fast forward|ahead|skip ahead)( by)? (\d+(?:\.\d+)?) ?(h|hours?|hrs?|m|min|minutes?|d|days?)$/.exec(clause))) {
    const unit = m[4][0] === "d" ? 24 * 60 : m[4][0] === "h" ? 60 : 1;
    const minutes = Number(m[3]) * unit * (/^(rewind|go back|back)$/.test(m[1]) ? -1 : 1);
    return [{ name: "world_clock", args: { shift_minutes: minutes } }];
  }
  if ((m = /^(play|watch|start|open)( the)?( story)? (.+?)( story)?$/.exec(clause))) {
    const wanted = m[4].replace(/^(the|a) /, "");
    const story = stories.find((entry) => entry.id === wanted.replace(/ /g, "-") || entry.title.toLowerCase().includes(wanted));
    if (story) return [{ name: "play_story", args: { id: story.id } }];
  }
  const find = findStep(clause, catalog);
  if (find) return [find];
  if ((m = /^(ride( along)?( with)?|follow|track) (the )?(iss|international space station|space station|tiangong|hubble|hst)$/.exec(clause))) {
    return [{ name: "follow_satellite", args: { name: m[5] === "hst" ? "hubble" : m[5] } }];
  }
  if ((m = /^(follow|track|chase|cockpit( view)?( of| for)?|fly with)( flight)? ([a-z0-9]{3,8})$/.exec(clause)) && CALLSIGN.test(m[5])) {
    return [{ name: "follow_flight", args: { call_sign: m[5].toUpperCase(), view: m[1].startsWith("cockpit") ? "cockpit" : "chase" } }];
  }
  if ((m = /^(highlight|spotlight) (.+)$/.exec(clause))) return null;  // the assistant's own spotlight parser answers these
  if ((m = HIDE.exec(clause))) {
    const ids = matchLayers(m[3], catalog);
    if (ids.length) return [{ name: "set_layers", args: { off: ids } }];
  }
  if ((m = /^(.+?) (off|on)$/.exec(clause))) {
    const ids = matchLayers(m[1], catalog);
    if (ids.length) return [{ name: "set_layers", args: m[2] === "on" ? { on: ids } : { off: ids } }];
  }
  if ((m = SHOW.exec(clause))) {
    const near = NEAR.exec(m[4]);
    if (near && !placeOrNull(near[3])) return null;
    const ids = matchLayers(near ? near[1] : m[4], catalog);
    if (ids.length) return [...(near ? [{ name: "fly_to_place", args: { place: near[3], view: "city" } }] : []), { name: "set_layers", args: { on: ids } }];
    if (!near && m[1].startsWith("show") && placeOrNull(m[4])) return [{ name: "mark_place", args: { place: m[4] } }];
  }
  const near = NEAR.exec(clause);
  if (near) {
    const ids = placeOrNull(near[3]) ? matchLayers(near[1], catalog) : [];
    if (ids.length) return [{ name: "fly_to_place", args: { place: near[3], view: "city" } }, { name: "set_layers", args: { on: ids } }];
  }
  if ((m = WHERE.exec(clause)) && !matchLayers(m[3], catalog).length && placeOrNull(m[3])) return [{ name: "mark_place", args: { place: m[3] } }];
  if ((m = FLY.exec(clause)) && !/^(in|out)$/.test(m[4]) && (placeOrNull(m[4]) || /^(there|it|that)$/.test(m[4]))) return [{ name: "fly_to_place", args: { place: m[4], view: "city" } }];
  const bare = matchLayers(clause, catalog);
  if (bare.length) return [{ name: "set_layers", args: { on: bare } }];
  return null;
}

// Where an analyst question looks: "in Texas", "near Tokyo", "here" / "in view".
function analystScope(preposition, place) {
  if (!place) return { scope: "anywhere" };
  if (/^(here|view|the view|sight|this area|the area|this region)$/.test(place)) return { scope: "view" };
  if (/near|around|within/.test(preposition)) return { near: place, radius_km: 100 };
  return { region: place };
}

// What "strongest", "highest", "closest" measure on a layer.
function superlative(word, layerId) {
  const low = /lowest|slowest/.test(word);
  if (/closest|nearest/.test(word)) return { sort_by: "distance", order: "asc", limit: 10 };
  if (/highest|lowest/.test(word)) return { aggregate: low ? "min" : "max", field: layerId === "earthquakes" ? "magnitude" : "altitude" };
  if (/fastest|slowest/.test(word)) return { aggregate: low ? "min" : "max", field: "speed" };
  if (word === "deepest") return { aggregate: "max", field: "depth" };
  const size = { earthquakes: "magnitude", "active-fires": "power", cyclones: "wind", "volcano-alerts": null }[layerId];
  if (size === undefined && layerId) return null;
  return size ? { aggregate: "max", field: size } : null;
}

const ORDER = { navigate: 1, weather_here: 0, clear_marks: 0, mark_place: 0, fly_to_place: 0, camera: 1, world_clock: 2, set_optics: 3, clear_layers: 4, set_layers: 5, show_on_map: 5.5, weather_motion: 6,
  clear_spotlight: 7, show_nearest_camera: 8, military_context: 9, analyst_query: 9, drone_check: 10, radio_tuner: 10, sonar: 10, play_story: 11, follow_satellite: 12, follow_flight: 13 };

// Lines are matched lower-cased; give names back the capitals they were typed with ("Tokyo", "TV99").
const TYPED = { fly_to_place: ["place"], mark_place: ["place"], weather_here: ["place"], satellite_pass: ["place"], navigate: ["from", "to"],
  analyst_query: ["region", "near"], show_on_map: ["name", "match", "region", "near", "from", "to", "airline"] };
function restoreCase(steps, text) {
  for (const { name, args } of steps) {
    for (const key of TYPED[name] ?? []) {
      if (!args[key]) continue;
      const at = String(text).toLowerCase().indexOf(args[key]);
      if (at >= 0) args[key] = String(text).slice(at, at + args[key].length);
    }
  }
}

/**
 * A whole line as a plan: `{ steps, complete, unparsed }`. `complete` is true when every clause was a
 * command; `unparsed` lists the clauses that were not (each may be a place).
 */
export function parseCommand(text, catalog = [], stories = []) {
  const parts = clauses(text);
  const steps = [];
  const unparsed = [];
  for (const part of parts) {
    const parsed = parseClause(part, catalog, stories);
    if (parsed) steps.push(...parsed);
    else unparsed.push(part);
  }
  // A line that does not split cleanly may be one command with "and" inside it: "fly to Trinidad and Tobago".
  if (unparsed.length && parts.length > 1) {
    const whole = parseClause(normalise(text), catalog, stories);
    if (whole) {
      restoreCase(whole, text);
      return { steps: whole, complete: true, unparsed: [] };
    }
  }
  restoreCase(steps, text);
  // "Earthquakes and fires near Tokyo" is one request about two layers: only those, only there.
  const exact = steps.find((entry) => entry.name === "show_on_map" && (entry.args.region || entry.args.near) && !entry.args.name && !entry.args.refine
    && !["live_tv", "cameras"].includes(entry.args.what));
  const shown = steps.find((entry) => entry.name === "set_layers" && entry.args.on?.length && !entry.args.off);
  const searchable = shown?.args.on.every((id) => kindIn(id.replace(/-/g, " "), catalog));
  if (exact && shown && searchable && parts.length > 1) {
    exact.args.what = [...new Set([...shown.args.on, exact.args.what])].join(",");
    steps.splice(steps.indexOf(shown), 1);
  }
  // Two set_layers steps become one, so layers load together.
  const merged = [];
  for (const step of steps.sort((a, b) => (ORDER[a.name] ?? 50) - (ORDER[b.name] ?? 50))) {
    const last = merged.at(-1);
    if (step.name === "set_layers" && last?.name === "set_layers") {
      last.args = { on: [...(last.args.on ?? []), ...(step.args.on ?? [])], off: [...(last.args.off ?? []), ...(step.args.off ?? [])] };
    } else merged.push({ ...step, args: { ...step.args } });
  }
  return { steps: merged, complete: parts.length > 0 && !unparsed.length, unparsed };
}

/** A clause that asks something a model must answer: "what is…", "take me to the closest volcano". */
export function needsModel(clause) {
  return /^(what|whats|what's|how|why|when|who|which|where|is|are|was|were|will|would|should|could|does|do|did|can (?:i|you|we|they|he|she|it|this|that)|tell me|explain|compare|list|count|summarize|analyse|analyze|describe|help)\b/.test(clause)
    || NOT_A_PLACE.test(clause.replace(FLY, "$4").replace(SHOW, "$4"));
}
