// The control catalog: one entry for every kind of button, switch, slider, list and field in the
// app. Each element on screen carries the entry's id as data-control (see controls.js), so a connected
// MCP client can find and work any control by name, and tests/js/controls.test.mjs fails when a control is
// added without an entry. One entry may cover many elements: "layers.toggle" is the switch on every
// layer row.
//
// Fields:
//   id       area.name, the value of data-control.
//   input    what using it takes: press, toggle, choose, range, number, date, text, file or secret.
//   does     what it does, in plain words.
//   user     when the person must do it themself, and why (files on their computer, secrets, consent).
//   confirm  true when only the person may use it because it deletes or costs money.
//   self     true for the connection's own buttons: not a target for the app that is connected.

export const AREAS = {
  view: "Camera and view",
  street: "Street level",
  route: "Directions",
  layers: "Layers",
  panels: "Panels and sidebar",
  find: "Search and results",
  card: "Feature cards",
  follow: "Following and sky",
  time: "Clock and replay",
  look: "Globe look",
  weather: "Weather",
  imagery: "Imagery time machine",
  tools: "Tools",
  files: "Imported files",
  connect: "MCP connection",
  app: "App",
};

export const INPUTS = ["press", "toggle", "choose", "range", "number", "date", "text", "file", "secret"];

const area = (name, entries) => entries.map((entry) => ({ area: name, ...entry }));

export const CONTROLS = [
  ...area("view", [
    { id: "view.zoom-in", input: "press", does: "Zoom in" },
    { id: "view.zoom-out", input: "press", does: "Zoom out" },
    { id: "view.whole-earth", input: "press", does: "Show the whole Earth" },
    { id: "view.all-satellites", input: "press", does: "Zoom out past the satellites to see every orbit" },
    { id: "view.north-up", input: "press", does: "Turn north up" },
    { id: "view.top-down", input: "press", does: "Look straight down (2D)" },
    { id: "view.tilt-3d", input: "press", does: "Tilt to a 3D view" },
    { id: "view.orbit", input: "press", does: "Rotate and tilt the view by dragging" },
    { id: "view.tilt-panel", input: "press", does: "Show the tilt angle slider" },
    { id: "view.tilt-angle", input: "range", does: "Set the tilt angle" },
    { id: "view.street-map", input: "toggle", does: "Switch between the street map and imagery" },
    { id: "view.labels", input: "toggle", does: "Show or hide place names on the globe" },
  ]),
  ...area("street", [
    { id: "street.toggle", input: "toggle", does: "Go down to street level at the map centre, or come back up" },
    { id: "street.move", input: "press", does: "Walk left, forward, back or right at street level" },
  ]),
  ...area("route", [
    { id: "route.from", input: "text", does: "Set where the route starts" },
    { id: "route.to", input: "text", does: "Set where the route ends" },
    { id: "route.mode", input: "choose", does: "Choose driving, cycling, walking or flying" },
    { id: "route.swap", input: "press", does: "Swap the start and the end" },
    { id: "route.show", input: "press", does: "Show the route" },
    { id: "route.drive", input: "press", does: "Drive or fly the camera along the route, or stop" },
    { id: "route.clear", input: "press", does: "Clear the route" },
    { id: "route.step", input: "press", does: "Fly to one turn of the route" },
  ]),
  ...area("layers", [
    { id: "layers.toggle", input: "toggle", does: "Turn a layer on or off" },
    { id: "layers.search", input: "text", does: "Search the layers" },
    { id: "layers.all-off", input: "press", does: "Turn every layer off" },
    { id: "layers.chip-off", input: "press", does: "Turn off a layer from its chip" },
    { id: "layers.remove", input: "press", does: "Take a layer off the map" },
    { id: "layers.chip-settings", input: "press", does: "Open how an active layer is drawn" },
    { id: "layers.settings", input: "press", does: "Open a layer's drawing settings" },
    { id: "layers.style", input: "choose", does: "Change how a layer is drawn (points, heat map and so on)" },
    { id: "layers.opacity", input: "range", does: "Fade a layer" },
    { id: "layers.archive-date", input: "date", does: "Show layers as they were on a past day" },
    { id: "layers.about", input: "press", does: "Read about a layer" },
    { id: "layers.info", input: "press", does: "Read about a layer and its source" },
    { id: "layers.show-me", input: "press", does: "Fly to where a layer is" },
    { id: "layers.needs-key", input: "press", does: "Open the keys panel for a layer that needs a key" },
    { id: "smart.toggle", input: "toggle", does: "Turn Smart layers on or off" },
    { id: "smart.keep", input: "press", does: "Keep a layer that Smart layers turned on" },
  ]),
  ...area("panels", [
    { id: "panel.close", input: "press", does: "Close the open panel" },
    { id: "panel.tool", input: "press", does: "Open a workspace panel from the dock" },
    { id: "sidebar.more", input: "press", does: "Open the Tools menu" },
    { id: "sidebar.menu-item", input: "press", does: "Open a panel from the Tools menu" },
    { id: "sidebar.jump", input: "press", does: "Jump to a category in the sidebar" },
    { id: "sidebar.category-switch", input: "toggle", does: "Turn a whole category on or off" },
    { id: "sidebar.topic-open", input: "press", does: "Expand a topic in the sidebar" },
    { id: "sidebar.topic-switch", input: "toggle", does: "Turn a whole topic on or off" },
    { id: "sidebar.topic-all-on", input: "press", does: "Turn on every layer in a topic" },
    { id: "sidebar.topic-all-off", input: "press", does: "Turn off every layer in a topic" },
    { id: "sidebar.tool-open", input: "press", does: "Expand a sidebar tool (traffic, wind, planets, watchlists, Street View, receiver)" },
    { id: "sidebar.tool-switch", input: "toggle", does: "Turn a sidebar tool on or off" },
    { id: "workflow.method", input: "choose", does: "Choose an analysis workflow" },
    { id: "workflow.source", input: "choose", does: "Choose the camera source a workflow searches" },
    { id: "workflow.value", input: "number", does: "Set a workflow's satellite number or radius" },
    { id: "workflow.run", input: "press", does: "Run the workflow at the map centre" },
    { id: "workflow.cancel", input: "press", does: "Stop the running workflow" },
    { id: "workflow.result", input: "press", does: "Open one result of a workflow" },
    { id: "workflow.history", input: "press", does: "Show an earlier workflow run again" },
    { id: "library.search", input: "text", does: "Search the Data Library" },
    { id: "library.category", input: "choose", does: "Filter the Data Library by category" },
    { id: "library.fly-coverage", input: "press", does: "Fly to where a source has data" },
    { id: "context.open", input: "press", does: "Open something listed in View context" },
    { id: "space.watchlists", input: "press", does: "Open the Near-Earth watchlists" },
    { id: "space.watchlist-source", input: "choose", does: "Choose a Near-Earth watchlist" },
  ]),
  ...area("find", [
    { id: "search.input", input: "text", does: "Search places, layers and flights" },
    { id: "search.result", input: "press", does: "Open a search result" },
    { id: "results.open", input: "press", does: "Open one result from the list" },
    { id: "results.follow", input: "press", does: "Follow a flight from the list" },
    { id: "results.filter", input: "text", does: "Narrow the results list" },
    { id: "results.close", input: "press", does: "Close the results and show everything again" },
    { id: "pins.remove", input: "press", does: "Remove one pin" },
  ]),
  ...area("card", [
    { id: "card.close", input: "press", does: "Close the feature card" },
    { id: "card.action", input: "press", does: "Use one of the card's buttons (watch, follow, directions and so on)" },
    { id: "card.section", input: "press", does: "Expand a section of a card" },
    { id: "card.aircraft-view", input: "choose", does: "Show an aircraft's photo, 3D model or cockpit" },
  ]),
  ...area("follow", [
    { id: "flight.view", input: "choose", does: "Chase, cockpit or free camera while following a flight" },
    { id: "flight.leave", input: "press", does: "Leave the flight view" },
    { id: "flight.details", input: "press", does: "Expand a flight's tracking, extra or registration details" },
    { id: "orbit.view", input: "choose", does: "Orbit a satellite or look down from it" },
    { id: "orbit.leave", input: "press", does: "Leave the orbital view" },
    { id: "bridge.leave", input: "press", does: "Leave a ship's bridge view" },
    { id: "iss.close", input: "press", does: "Close the ISS telemetry card" },
    { id: "sky.planets", input: "toggle", does: "Show the Sun, Moon and planets" },
  ]),
  ...area("time", [
    { id: "time.live", input: "press", does: "Jump the clock back to now" },
    { id: "time.hour-back", input: "press", does: "Move the clock one hour back" },
    { id: "time.hour-forward", input: "press", does: "Move the clock one hour forward" },
    { id: "time.scrub", input: "range", does: "Move the clock to any time in the range" },
    { id: "time.play", input: "press", does: "Play or pause the clock" },
    { id: "time.speed", input: "choose", does: "Set how fast the clock plays" },
    { id: "time.trail", input: "choose", does: "Set how long aircraft trails are during a replay" },
    { id: "time.through-here", input: "press", does: "Replay only aircraft that passed the map centre" },
    { id: "time.record", input: "press", does: "Record the traffic around the map centre for 6 hours" },
    { id: "time.record-stop", input: "press", does: "Stop a recording" },
    { id: "time.hide", input: "press", does: "Hide the timeline" },
    { id: "ships.replay-play", input: "press", does: "Play or pause the ship replay" },
    { id: "ships.replay-speed", input: "choose", does: "Set the ship replay speed" },
    { id: "ships.replay-time", input: "range", does: "Move the ship replay in time" },
    { id: "ships.replay-close", input: "press", does: "Close the ship replay" },
  ]),
  ...area("look", [
    { id: "globe.basemap", input: "choose", does: "Change the base imagery" },
    { id: "globe.labels", input: "toggle", does: "Show or hide map labels" },
    { id: "globe.reearth", input: "toggle", does: "Use Re:Earth terrain instead of the automatic terrain" },
    { id: "globe.seafloor", input: "toggle", does: "Show the sea floor in 3D" },
    { id: "globe.city-mesh", input: "choose", does: "Load a public 3D city model" },
    { id: "globe.national-buildings", input: "toggle", does: "Load official national building models" },
    { id: "globe.buildings", input: "toggle", does: "Turn 3D buildings everywhere on or off" },
    { id: "globe.osm-buildings", input: "toggle", does: "Turn Cesium OSM Buildings on or off" },
    { id: "globe.photoreal", input: "toggle", does: "Turn photorealistic 3D cities on or off" },
    { id: "globe.sunlight", input: "toggle", does: "Turn sunlight and the night side on or off" },
    { id: "globe.night-close", input: "toggle", does: "Shade night close to the ground" },
    { id: "globe.sun-time", input: "range", does: "Move the sun by up to 12 hours" },
    { id: "globe.bloom", input: "toggle", does: "Make bright lights glow" },
    { id: "globe.optics", input: "choose", does: "Night vision, thermal and other optical modes" },
    { id: "globe.telemetry", input: "toggle", does: "Show camera telemetry" },
    { id: "globe.brackets", input: "toggle", does: "Show brackets around features" },
    { id: "globe.bracket-density", input: "choose", does: "Set how many brackets are drawn" },
    { id: "globe.frame-rate", input: "toggle", does: "Show the FPS counter (frame rate)" },
    { id: "globe.altitude-exaggeration", input: "range", does: "Exaggerate aircraft altitude" },
    { id: "globe.quality", input: "choose", does: "Choose fast, balanced or sharp rendering" },
  ]),
  ...area("weather", [
    { id: "weather.radar-play", input: "press", does: "Play the last three hours of radar" },
    { id: "weather.radar-time", input: "range", does: "Move the radar to a time in the last three hours" },
    { id: "weather.loop", input: "press", does: "Loop or pause the weather animation" },
    { id: "weather.wind", input: "toggle", does: "Turn the moving wind on or off" },
    { id: "weather.wind-model", input: "choose", does: "Choose the wind forecast model" },
    { id: "weather.wind-colour", input: "choose", does: "Colour the wind by speed, temperature or pressure" },
  ]),
  ...area("imagery", [
    { id: "imagery.on", input: "toggle", does: "Show dated imagery" },
    { id: "imagery.compare", input: "toggle", does: "Compare two dates with a swipe" },
    { id: "imagery.source", input: "choose", does: "Choose the imagery source for each side" },
    { id: "imagery.date", input: "date", does: "Choose the date for each side" },
    { id: "imagery.day-step", input: "press", does: "Move a side one day earlier or later" },
    { id: "imagery.day", input: "press", does: "Pick a day from the 30-day strip" },
    { id: "imagery.search", input: "press", does: "Search the view for recent satellite images" },
    { id: "imagery.show-best", input: "press", does: "Show the best recent image" },
    { id: "imagery.compare-best", input: "press", does: "Compare the best recent image with the one before" },
    { id: "imagery.scene", input: "choose", does: "Choose a recent image for a side" },
    { id: "imagery.show-scene", input: "press", does: "Show one recent image on the globe" },
    { id: "imagery.compare-scene", input: "press", does: "Put one recent image on the left of the swipe" },
    { id: "imagery.sort", input: "choose", does: "Sort recent images by newest or clearest" },
    { id: "imagery.cloud", input: "choose", does: "Only recent images with little cloud" },
    { id: "imagery.detail", input: "choose", does: "Only recent images at one resolution" },
    { id: "imagery.clear", input: "press", does: "Clear the dated imagery" },
  ]),
  ...area("tools", [
    { id: "traffic.on", input: "toggle", does: "Turn the traffic simulation on or off" },
    { id: "traffic.speed", input: "choose", does: "Set how fast the traffic runs" },
    { id: "traffic.density", input: "range", does: "Set how many vehicles drive" },
    { id: "camera-aim.adjust", input: "range", does: "Set a camera's heading, pitch, field of view or range" },
    { id: "camera-aim.handles", input: "toggle", does: "Adjust a camera's aim with handles in 3D" },
    { id: "camera-aim.project", input: "toggle", does: "Project a camera's picture into 3D" },
    { id: "camera-aim.outline", input: "toggle", does: "Show what a camera can see" },
    { id: "camera-aim.reset", input: "press", does: "Reset a camera's aim" },
    { id: "camera-aim.look-through", input: "press", does: "Look through a camera" },
    { id: "camera-aim.view", input: "press", does: "View a camera from outside" },
    { id: "military.item", input: "press", does: "Fly to a site listed in military context" },
    { id: "military.close", input: "press", does: "Close military context" },
    { id: "drone.close", input: "press", does: "Close the drone check" },
    { id: "radio.listen", input: "press", does: "Listen to the radio station" },
    { id: "radio.previous", input: "press", does: "Tune to the previous radio station" },
    { id: "radio.next", input: "press", does: "Tune to the next radio station" },
    { id: "radio.close", input: "press", does: "Close the radio tuner" },
    { id: "receiver.connect", input: "press", does: "Connect your own aircraft receiver",
      user: "the browser asks you to choose the USB device" },
    { id: "receiver.gain", input: "choose", does: "Set the receiver gain" },
    { id: "receiver.test", input: "press", does: "Test the receiver's decoder" },
    { id: "receiver.here", input: "press", does: "Place your receiver at the map centre" },
    { id: "streetview.consent", input: "press", does: "Allow Google Street View to load",
      user: "agreeing to load a Google service is your decision" },
    { id: "streetview.not-now", input: "press", does: "Decline Google Street View for now" },
    { id: "streetview.open", input: "press", does: "Open Google Street View here" },
    { id: "streetview.add-key", input: "press", does: "Open the keys panel for Street View" },
  ]),
  ...area("files", [
    { id: "import.open", input: "press", does: "Import a map file (GeoJSON, KML, GPX, CSV and more)", user: "picking a file on your computer is done by you" },
    { id: "import.file", input: "file", does: "Choose map files to import", user: "picking a file on your computer is done by you" },
    { id: "import.show", input: "toggle", does: "Show or hide an imported file" },
    { id: "import.fly", input: "press", does: "Fly to an imported file" },
    { id: "import.remove", input: "press", does: "Remove an imported file", confirm: true },
  ]),
  ...area("connect", [
    { id: "connect.open", input: "press", does: "Show the prompt that connects an MCP client to this map", self: true },
    { id: "connect.copy", input: "press", does: "Copy the prompt that connects an MCP client", self: true },
    { id: "connect.read", input: "press", does: "Show the prompt", self: true },
    { id: "connect.addon", input: "press", does: "Add Panopta to the Claude app", self: true },
    { id: "connect.renew", input: "press", does: "Get a new prompt", self: true },
    { id: "connect.stop", input: "press", does: "Disconnect the MCP client", self: true },
    { id: "connect.drawing", input: "press", does: "Show or hide the list of what the MCP client drew", self: true },
    { id: "connect.drawing-go", input: "press", does: "Fly to a thing the MCP client marked", self: true },
    { id: "connect.drawing-remove", input: "press", does: "Remove one of the MCP client's drawings", self: true },
    { id: "connect.clear-pins", input: "press", does: "Remove every pin" },
  ]),
  ...area("app", [
    { id: "app.share", input: "press", does: "Copy a link to this view" },
    { id: "app.language", input: "choose", does: "Change the interface language" },
    { id: "map.clear", input: "press", does: "Take everything off the map: drawings, results, pins, the route and every layer" },
    { id: "app.undo-clear", input: "press", does: "Put back what Clean map took off" },
    { id: "app.clean", input: "press", does: "Toggle clean view" },
    { id: "app.credits", input: "press", does: "Show the data credits" },
    { id: "shortcuts.close", input: "press", does: "Close the keyboard shortcuts" },
    { id: "keys.value", input: "secret", does: "Paste an API key", user: "keys are secrets that only you type" },
    { id: "keys.save", input: "press", does: "Save an API key", user: "keys are secrets that only you handle" },
    { id: "keys.remove", input: "press", does: "Remove an API key", user: "keys are secrets that only you handle" },
    { id: "keys.test", input: "press", does: "Test an API key" },
  ]),
];

export const BY_ID = new Map(CONTROLS.map((entry) => [entry.id, entry]));

/**
 * What a connected app may use, per area: `full` controls it can work and `user` ones that stay with the person by
 * design (files, secrets, and what deletes or costs money). The connection's own buttons are left out.
 */
export function coverage(controls = CONTROLS) {
  const areas = new Map(Object.keys(AREAS).map((id) => [id, { area: id, name: AREAS[id], full: [], user: [] }]));
  for (const entry of controls) {
    if (!entry.self) areas.get(entry.area)[entry.user || entry.confirm ? "user" : "full"].push(entry);
  }
  const rows = [...areas.values()];
  const total = (key) => rows.reduce((sum, row) => sum + row[key].length, 0);
  return { rows, full: total("full"), user: total("user") };
}
