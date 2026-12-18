// The control catalog: one entry for every kind of button, switch, slider, list and field in the
// app. Each element on screen carries the entry's id as data-control (see controls.js), so the
// assistant can find and operate any control by name, and tests/js/controls.test.mjs fails when
// a control is added without an entry. One entry may cover many elements: "layers.toggle" is the
// switch on every layer row.
//
// Fields:
//   id       area.name, the value of data-control.
//   input    what using it takes: press, toggle, choose, range, number, date, text, file or secret.
//   does     what it does, in plain words.
//   voice    the assistant actions (assistant.js and main.js) that already do the same, or null.
//   partly   when those actions cover only part of it: what they cannot do.
//   user     when the person must do it themself, and why (files on their computer, secrets, consent).
//   confirm  true when the assistant must ask before using it (it deletes or costs money).
//   self     true for the assistant's own way in (its box, send and microphone): not a target.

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
  notes: "Drawings and tours",
  stories: "Stories",
  files: "Imported files",
  assistant: "Assistant",
  app: "App",
};

export const INPUTS = ["press", "toggle", "choose", "range", "number", "date", "text", "file", "secret"];

const area = (name, entries) => entries.map((entry) => ({ area: name, voice: null, ...entry }));

export const CONTROLS = [
  ...area("view", [
    { id: "view.zoom-in", input: "press", does: "Zoom in", voice: "camera" },
    { id: "view.zoom-out", input: "press", does: "Zoom out", voice: "camera" },
    { id: "view.whole-earth", input: "press", does: "Show the whole Earth", voice: "camera" },
    { id: "view.all-satellites", input: "press", does: "Zoom out past the satellites to see every orbit", voice: "camera" },
    { id: "view.north-up", input: "press", does: "Turn north up", voice: "camera" },
    { id: "view.top-down", input: "press", does: "Look straight down (2D)", voice: "camera" },
    { id: "view.tilt-3d", input: "press", does: "Tilt to a 3D view", voice: "camera" },
    { id: "view.orbit", input: "press", does: "Rotate and tilt the view by dragging", voice: "camera",
      partly: "it can orbit the centre, not turn to a chosen angle" },
    { id: "view.tilt-panel", input: "press", does: "Show the tilt angle slider" },
    { id: "view.tilt-angle", input: "range", does: "Set the tilt angle" },
    { id: "view.street-map", input: "toggle", does: "Switch between the street map and imagery", voice: "set_basemap" },
    { id: "view.labels", input: "toggle", does: "Show or hide place names on the globe" },
  ]),
  ...area("street", [
    { id: "street.toggle", input: "toggle", does: "Go down to street level at the map centre, or come back up" },
    { id: "street.move", input: "press", does: "Walk left, forward, back or right at street level" },
  ]),
  ...area("route", [
    { id: "route.from", input: "text", does: "Set where the route starts", voice: "navigate" },
    { id: "route.to", input: "text", does: "Set where the route ends", voice: "navigate" },
    { id: "route.mode", input: "choose", does: "Choose driving, cycling, walking or flying", voice: "navigate" },
    { id: "route.swap", input: "press", does: "Swap the start and the end", voice: "navigate" },
    { id: "route.show", input: "press", does: "Show the route", voice: "navigate" },
    { id: "route.drive", input: "press", does: "Drive or fly the camera along the route, or stop", voice: "navigate",
      partly: "it can start the drive, not stop it" },
    { id: "route.clear", input: "press", does: "Clear the route", voice: "clear" },
    { id: "route.step", input: "press", does: "Fly to one turn of the route" },
  ]),
  ...area("layers", [
    { id: "layers.toggle", input: "toggle", does: "Turn a layer on or off", voice: "set_layers" },
    { id: "layers.search", input: "text", does: "Search the layers", voice: "find_map_layers" },
    { id: "layers.all-off", input: "press", does: "Turn every layer off", voice: "clear_layers" },
    { id: "layers.chip-off", input: "press", does: "Turn off a layer from its chip", voice: "set_layers" },
    { id: "layers.remove", input: "press", does: "Take a layer off the map", voice: "set_layers" },
    { id: "layers.chip-settings", input: "press", does: "Open how an active layer is drawn" },
    { id: "layers.settings", input: "press", does: "Open a layer's drawing settings" },
    { id: "layers.style", input: "choose", does: "Change how a layer is drawn (points, heat map and so on)" },
    { id: "layers.opacity", input: "range", does: "Fade a layer" },
    { id: "layers.archive-date", input: "date", does: "Show layers as they were on a past day" },
    { id: "layers.about", input: "press", does: "Read about a layer", voice: "find_map_layers" },
    { id: "layers.info", input: "press", does: "Read about a layer and its source", voice: "find_map_layers" },
    { id: "layers.needs-key", input: "press", does: "Open the keys panel for a layer that needs a key", voice: "open_panel" },
    { id: "smart.toggle", input: "toggle", does: "Turn Smart layers on or off" },
    { id: "smart.keep", input: "press", does: "Keep a layer that Smart layers turned on" },
  ]),
  ...area("panels", [
    { id: "panel.open", input: "press", does: "Open a panel from the rail", voice: "open_panel",
      partly: "View context, Data Library, Analysis workflows and Stories cannot be opened" },
    { id: "panel.close", input: "press", does: "Close the open panel", voice: "open_panel" },
    { id: "panel.tool", input: "press", does: "Open Directions, 3D or Time from the sidebar", voice: "open_panel" },
    { id: "panel.all-on", input: "press", does: "Turn on every layer in a panel", voice: "set_layers" },
    { id: "panel.all-off", input: "press", does: "Turn off every layer in a panel", voice: "set_layers" },
    { id: "panel.more-sources", input: "press", does: "Show sources that need a key or only describe data", voice: "find_map_layers" },
    { id: "sidebar.more", input: "press", does: "Open the More menu", voice: "open_panel",
      partly: "View context, Data Library, Analysis workflows and Stories cannot be opened" },
    { id: "sidebar.menu-item", input: "press", does: "Open a panel from the More menu", voice: "open_panel",
      partly: "View context, Data Library, Analysis workflows and Stories cannot be opened" },
    { id: "sidebar.jump", input: "press", does: "Jump to a category in the sidebar", voice: "open_panel" },
    { id: "sidebar.topic-open", input: "press", does: "Expand a topic in the sidebar", voice: "open_panel" },
    { id: "sidebar.topic-switch", input: "toggle", does: "Turn a whole topic on or off", voice: "set_layers" },
    { id: "sidebar.topic-all-on", input: "press", does: "Turn on every layer in a topic", voice: "set_layers" },
    { id: "sidebar.topic-all-off", input: "press", does: "Turn off every layer in a topic", voice: "set_layers" },
    { id: "sidebar.tool-open", input: "press", does: "Expand a sidebar tool (traffic, wind, planets, watchlists, Street View, receiver)" },
    { id: "sidebar.tool-switch", input: "toggle", does: "Turn a sidebar tool on or off",
      voice: ["traffic_simulation", "weather_motion", "show_sky_body"],
      partly: "watchlists, Google Street View and your own receiver are not reachable" },
    { id: "library.search", input: "text", does: "Search the Data Library", voice: "find_map_layers" },
    { id: "library.category", input: "choose", does: "Filter the Data Library by category", voice: "find_map_layers" },
    { id: "library.fly-coverage", input: "press", does: "Fly to where a source has data" },
    { id: "context.open", input: "press", does: "Open something listed in View context", voice: "select_feature" },
    { id: "space.watchlists", input: "press", does: "Open the Near-Earth watchlists" },
    { id: "space.watchlist-source", input: "choose", does: "Choose a Near-Earth watchlist" },
  ]),
  ...area("find", [
    { id: "search.input", input: "text", does: "Search places, layers and flights",
      voice: ["fly_to_place", "show_on_map", "find_map_layers"] },
    { id: "search.result", input: "press", does: "Open a search result", voice: ["fly_to_place", "show_on_map", "select_feature"] },
    { id: "results.open", input: "press", does: "Open one result from the list", voice: "select_feature" },
    { id: "results.follow", input: "press", does: "Follow a flight from the list", voice: "follow_flight" },
    { id: "results.filter", input: "text", does: "Narrow the results list", voice: "show_on_map" },
    { id: "results.close", input: "press", does: "Close the results and show everything again", voice: "clear_results" },
    { id: "spotlight.clear", input: "press", does: "Clear the spotlight", voice: "clear_spotlight" },
    { id: "pins.remove", input: "press", does: "Remove one pin", voice: "clear_marks", partly: "it can only remove every pin at once" },
  ]),
  ...area("card", [
    { id: "card.close", input: "press", does: "Close the feature card", voice: "clear" },
    { id: "card.action", input: "press", does: "Use one of the card's buttons (watch, follow, directions and so on)" },
    { id: "card.section", input: "press", does: "Expand a section of a card" },
    { id: "card.aircraft-view", input: "choose", does: "Show an aircraft's photo, 3D model or cockpit" },
  ]),
  ...area("follow", [
    { id: "flight.view", input: "choose", does: "Chase, cockpit or free camera while following a flight", voice: "flight_view" },
    { id: "flight.leave", input: "press", does: "Leave the flight view", voice: "flight_view" },
    { id: "flight.details", input: "press", does: "Expand a flight's tracking, extra or registration details" },
    { id: "orbit.view", input: "choose", does: "Orbit a satellite or look down from it" },
    { id: "orbit.leave", input: "press", does: "Leave the orbital view" },
    { id: "bridge.leave", input: "press", does: "Leave a ship's bridge view" },
    { id: "iss.close", input: "press", does: "Close the ISS telemetry card" },
    { id: "sky.planets", input: "toggle", does: "Show the Sun, Moon and planets", voice: "show_sky_body" },
  ]),
  ...area("time", [
    { id: "time.live", input: "press", does: "Jump the clock back to now", voice: "world_clock" },
    { id: "time.hour-back", input: "press", does: "Move the clock one hour back", voice: "world_clock" },
    { id: "time.hour-forward", input: "press", does: "Move the clock one hour forward", voice: "world_clock" },
    { id: "time.scrub", input: "range", does: "Move the clock to any time in the range", voice: "world_clock" },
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
    { id: "globe.basemap", input: "choose", does: "Change the base imagery", voice: "set_basemap" },
    { id: "globe.labels", input: "toggle", does: "Show or hide map labels" },
    { id: "globe.seafloor", input: "toggle", does: "Show the sea floor in 3D" },
    { id: "globe.city-mesh", input: "choose", does: "Load a public 3D city model" },
    { id: "globe.national-buildings", input: "toggle", does: "Load official national building models" },
    { id: "globe.buildings", input: "toggle", does: "Turn 3D buildings everywhere on or off", voice: "set_buildings" },
    { id: "globe.osm-buildings", input: "toggle", does: "Turn Cesium OSM Buildings on or off" },
    { id: "globe.photoreal", input: "toggle", does: "Turn photorealistic 3D cities on or off", voice: "toggle_photoreal" },
    { id: "globe.sunlight", input: "toggle", does: "Turn sunlight and the night side on or off", voice: "set_lighting" },
    { id: "globe.night-close", input: "toggle", does: "Shade night close to the ground", voice: "set_lighting" },
    { id: "globe.sun-time", input: "range", does: "Move the sun by up to 12 hours", voice: "set_lighting" },
    { id: "globe.bloom", input: "toggle", does: "Make bright lights glow" },
    { id: "globe.optics", input: "choose", does: "Night vision, thermal and other optical modes", voice: "set_optics" },
    { id: "globe.telemetry", input: "toggle", does: "Show camera telemetry" },
    { id: "globe.brackets", input: "toggle", does: "Show brackets around features" },
    { id: "globe.bracket-density", input: "choose", does: "Set how many brackets are drawn" },
    { id: "globe.frame-rate", input: "toggle", does: "Show the frame rate" },
    { id: "globe.altitude-exaggeration", input: "range", does: "Exaggerate aircraft altitude" },
    { id: "globe.quality", input: "choose", does: "Choose fast, balanced or sharp rendering" },
  ]),
  ...area("weather", [
    { id: "weather.radar-play", input: "press", does: "Play the last three hours of radar", voice: "weather_motion" },
    { id: "weather.radar-time", input: "range", does: "Move the radar to a time in the last three hours", voice: "weather_motion",
      partly: "it can play, pause or go live, not pick a time" },
    { id: "weather.loop", input: "press", does: "Loop or pause the weather animation", voice: "weather_motion" },
    { id: "weather.wind", input: "toggle", does: "Turn the moving wind on or off", voice: "weather_motion" },
    { id: "weather.wind-model", input: "choose", does: "Choose the wind forecast model" },
    { id: "weather.wind-colour", input: "choose", does: "Colour the wind by speed, temperature or pressure" },
  ]),
  ...area("imagery", [
    { id: "imagery.on", input: "toggle", does: "Show dated imagery", voice: "compare_imagery", partly: "only as a two-year comparison" },
    { id: "imagery.compare", input: "toggle", does: "Compare two dates with a swipe", voice: "compare_imagery" },
    { id: "imagery.source", input: "choose", does: "Choose the imagery source for each side" },
    { id: "imagery.date", input: "date", does: "Choose the date for each side", voice: "compare_imagery", partly: "years only" },
    { id: "imagery.day-step", input: "press", does: "Move a side one day earlier or later" },
    { id: "imagery.day", input: "press", does: "Pick a day from the 30-day strip" },
    { id: "imagery.search", input: "press", does: "Search the view for recent satellite images", voice: "recent_imagery" },
    { id: "imagery.show-best", input: "press", does: "Show the best recent image", voice: "recent_imagery" },
    { id: "imagery.compare-best", input: "press", does: "Compare the best recent image with the one before" },
    { id: "imagery.scene", input: "choose", does: "Choose a recent image for a side" },
    { id: "imagery.show-scene", input: "press", does: "Show one recent image on the globe" },
    { id: "imagery.compare-scene", input: "press", does: "Put one recent image on the left of the swipe" },
    { id: "imagery.sort", input: "choose", does: "Sort recent images by newest or clearest" },
    { id: "imagery.cloud", input: "choose", does: "Only recent images with little cloud", voice: "recent_imagery" },
    { id: "imagery.detail", input: "choose", does: "Only recent images at one resolution", voice: "recent_imagery" },
    { id: "imagery.clear", input: "press", does: "Clear the dated imagery" },
  ]),
  ...area("tools", [
    { id: "traffic.on", input: "toggle", does: "Turn the traffic simulation on or off", voice: "traffic_simulation" },
    { id: "traffic.speed", input: "choose", does: "Set how fast the traffic runs", voice: "traffic_simulation" },
    { id: "traffic.density", input: "range", does: "Set how many vehicles drive" },
    { id: "camera-aim.adjust", input: "range", does: "Set a camera's heading, pitch, field of view or range" },
    { id: "camera-aim.handles", input: "toggle", does: "Adjust a camera's aim with handles in 3D" },
    { id: "camera-aim.project", input: "toggle", does: "Project a camera's picture into 3D" },
    { id: "camera-aim.outline", input: "toggle", does: "Show what a camera can see" },
    { id: "camera-aim.reset", input: "press", does: "Reset a camera's aim" },
    { id: "camera-aim.look-through", input: "press", does: "Look through a camera", voice: "show_nearest_camera",
      partly: "only the camera nearest the view" },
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
    { id: "streetview.add-key", input: "press", does: "Open the keys panel for Street View", voice: "open_panel" },
  ]),
  ...area("notes", [
    { id: "draw.tool", input: "choose", does: "Draw a pin, a path, an area or a measurement" },
    { id: "draw.colour", input: "choose", does: "Choose the drawing colour" },
    { id: "draw.label", input: "text", does: "Name a drawing" },
    { id: "draw.fly", input: "press", does: "Fly to a drawing" },
    { id: "draw.delete", input: "press", does: "Delete a drawing", confirm: true },
    { id: "draw.clear", input: "press", does: "Delete every drawing", voice: "director", confirm: true },
    { id: "tour.add-shot", input: "press", does: "Add the current view to the tour", voice: "director" },
    { id: "tour.play", input: "press", does: "Play the tour", voice: "director" },
    { id: "tour.stop", input: "press", does: "Stop the tour" },
    { id: "tour.orbit", input: "press", does: "Orbit the current view", voice: "camera" },
    { id: "tour.go-to-shot", input: "press", does: "Go to one shot of the tour" },
    { id: "tour.shot-fly", input: "number", does: "Set how long the camera flies to a shot" },
    { id: "tour.shot-hold", input: "number", does: "Set how long a shot holds" },
    { id: "tour.shot-delete", input: "press", does: "Delete a shot", confirm: true },
    { id: "packs.open", input: "press", does: "Open a data pack" },
    { id: "packs.toggle", input: "toggle", does: "Show or hide a data pack" },
    { id: "packs.clear", input: "press", does: "Remove every data pack", confirm: true },
    { id: "director.save", input: "press", does: "Save the scene as a file" },
    { id: "director.open", input: "press", does: "Open a scene file", user: "picking a file on your computer is done by you" },
    { id: "director.file", input: "file", does: "Choose a scene file", user: "picking a file on your computer is done by you" },
    { id: "director.copy-link", input: "press", does: "Copy a link to the scene", voice: "director" },
  ]),
  ...area("stories", [
    { id: "story.start", input: "press", does: "Play a story", voice: "play_story" },
    { id: "story.play", input: "press", does: "Pause or resume the story", voice: "play_story", partly: "it can start a story, not pause or resume it" },
    { id: "story.previous", input: "press", does: "Go to the previous chapter" },
    { id: "story.next", input: "press", does: "Go to the next chapter" },
    { id: "story.time", input: "range", does: "Move through the story" },
    { id: "story.share", input: "press", does: "Copy a link to this moment of the story" },
    { id: "story.close", input: "press", does: "Leave the story" },
    { id: "stories.capture", input: "press", does: "Capture the view as a chapter" },
    { id: "stories.title", input: "text", does: "Name the story" },
    { id: "stories.chapter-title", input: "text", does: "Name a chapter" },
    { id: "stories.caption", input: "text", does: "Write a chapter's caption" },
    { id: "stories.previous", input: "press", does: "Edit the previous chapter" },
    { id: "stories.next", input: "press", does: "Edit the next chapter" },
    { id: "stories.hide-caption", input: "press", does: "Hide the chapter caption" },
    { id: "stories.save", input: "press", does: "Save the story as a file" },
    { id: "stories.copy-link", input: "press", does: "Copy a link to the chapter" },
    { id: "stories.open-file", input: "press", does: "Open a story file", user: "picking a file on your computer is done by you" },
    { id: "stories.file", input: "file", does: "Choose a story file", user: "picking a file on your computer is done by you" },
    { id: "stories.use-import", input: "press", does: "Use the imported story" },
    { id: "stories.cancel-import", input: "press", does: "Cancel the story import" },
  ]),
  ...area("files", [
    { id: "import.open", input: "press", does: "Import a map file (GeoJSON, KML, GPX, CSV and more)", user: "picking a file on your computer is done by you" },
    { id: "import.file", input: "file", does: "Choose map files to import", user: "picking a file on your computer is done by you" },
    { id: "import.show", input: "toggle", does: "Show or hide an imported file" },
    { id: "import.fly", input: "press", does: "Fly to an imported file" },
    { id: "import.remove", input: "press", does: "Remove an imported file", confirm: true },
  ]),
  ...area("assistant", [
    { id: "assistant.open", input: "press", does: "Open the assistant", self: true },
    { id: "assistant.input", input: "text", does: "Type a request", self: true },
    { id: "assistant.send", input: "press", does: "Send the request", self: true },
    { id: "assistant.mic", input: "press", does: "Speak a request", self: true },
    { id: "assistant.suggestion", input: "press", does: "Send a suggested request", self: true },
    { id: "assistant.new", input: "press", does: "Start a new conversation" },
    { id: "assistant.close", input: "press", does: "Close the assistant" },
    { id: "assistant.retry", input: "press", does: "Try the last request again" },
    { id: "assistant.sources", input: "press", does: "Show the sources of an answer" },
    { id: "assistant.clear-pins", input: "press", does: "Remove every pin", voice: "clear_marks" },
    { id: "assistant.model", input: "choose", does: "Choose the AI model", confirm: true },
    { id: "assistant.realtime", input: "press", does: "Start a realtime voice conversation", confirm: true },
  ]),
  ...area("app", [
    { id: "app.share", input: "press", does: "Copy a link to this view" },
    { id: "app.layout", input: "press", does: "Switch between the new and the classic sidebar" },
    { id: "app.language", input: "choose", does: "Change the interface language" },
    { id: "app.credits", input: "press", does: "Show the data credits" },
    { id: "shortcuts.open", input: "press", does: "Show the keyboard shortcuts" },
    { id: "shortcuts.close", input: "press", does: "Close the keyboard shortcuts" },
    { id: "welcome.mission", input: "press", does: "Start one of the welcome tours" },
    { id: "welcome.explore", input: "press", does: "Close the welcome box and explore" },
    { id: "welcome.hide", input: "toggle", does: "Don't show the welcome box again" },
    { id: "welcome.close", input: "press", does: "Close the welcome box" },
    { id: "keys.value", input: "secret", does: "Paste an API key", user: "keys are secrets that only you type" },
    { id: "keys.save", input: "press", does: "Save an API key", user: "keys are secrets that only you handle" },
    { id: "keys.remove", input: "press", does: "Remove an API key", user: "keys are secrets that only you handle" },
    { id: "keys.test", input: "press", does: "Test an API key" },
  ]),
];

// Everyday words for controls whose catalog wording is not what people say. The Control Finder
// (agent-finder.js) matches a request against an entry's `does`, these words and its area.
const SAY = {
  "view.zoom-in": ["closer", "zoom closer", "get closer", "magnify"],
  "view.zoom-out": ["further away", "farther", "back out", "wider view"],
  "view.whole-earth": ["whole world", "entire planet", "globe view", "show the planet"],
  "view.north-up": ["face north", "reset heading", "point north", "compass"],
  "view.top-down": ["flat view", "2d", "overhead", "bird's eye", "from above"],
  "view.tilt-3d": ["3d view", "perspective", "tilt the camera", "look across"],
  "view.orbit": ["spin around", "rotate around", "circle around", "orbit here"],
  "view.tilt-angle": ["tilt angle", "camera angle", "pitch", "degrees of tilt"],
  "view.street-map": ["road map", "standard map", "map view", "satellite view", "imagery view"],
  "view.labels": ["place names", "names on the map", "map labels", "city names"],
  "street.toggle": ["street level", "ground level", "walk around", "pedestrian view"],
  "street.move": ["walk forward", "step forward", "walk back", "move left", "move right"],
  "route.drive": ["drive the route", "fly along the route", "follow the route", "stop driving"],
  "route.swap": ["reverse the route", "swap start and end", "other direction"],
  "layers.all-off": ["clear the map", "hide everything", "turn everything off", "no layers"],
  "time.live": ["now", "real time", "present", "back to live"],
  "time.hour-back": ["an hour ago", "one hour back", "rewind an hour", "go back an hour"],
  "time.hour-forward": ["an hour ahead", "one hour later", "forward an hour", "skip ahead an hour"],
  "time.play": ["pause", "play", "resume", "stop the clock", "start the clock", "freeze time"],
  "time.speed": ["faster", "slower", "speed up time", "slow down time", "playback speed", "time lapse"],
  "time.trail": ["trail length", "longer trails", "shorter trails", "aircraft trails"],
  "time.through-here": ["only aircraft through here", "planes that passed here", "flights through this airport"],
  "time.record": ["record traffic", "start recording", "record flights here"],
  "time.record-stop": ["stop recording"],
  "time.hide": ["hide the timeline", "close the clock bar"],
  "ships.replay-play": ["play the ship replay", "pause the ship replay"],
  "ships.replay-speed": ["ship replay speed", "ships faster"],
  "globe.basemap": ["base map", "background imagery", "dark map", "satellite imagery", "blue marble"],
  "globe.labels": ["map labels", "place names", "labels"],
  "globe.seafloor": ["ocean floor", "sea bed", "underwater terrain", "bathymetry", "sea floor"],
  "globe.city-mesh": ["3d city model", "city mesh", "photogrammetry city"],
  "globe.national-buildings": ["official buildings", "government building models", "national building models"],
  "globe.buildings": ["3d buildings", "buildings", "show buildings", "skyline"],
  "globe.osm-buildings": ["osm buildings", "openstreetmap buildings"],
  "globe.photoreal": ["photorealistic", "google 3d", "realistic city", "photoreal"],
  "globe.sunlight": ["day and night", "night side", "make it night", "daylight", "real sunlight", "shadows", "terminator"],
  "globe.night-close": ["dark at night up close", "night shading", "night close up"],
  "globe.sun-time": ["move the sun", "sun position", "time of day", "make it sunset", "make it noon"],
  "globe.bloom": ["glow", "bright lights glow", "bloom effect"],
  "globe.optics": ["night vision", "thermal", "infrared", "crt", "black and white", "visual mode", "filter"],
  "globe.telemetry": ["camera telemetry", "hud", "camera readout", "heads up display"],
  "globe.brackets": ["target brackets", "boxes around features"],
  "globe.bracket-density": ["how many brackets", "bracket count"],
  "globe.frame-rate": ["fps", "frames per second", "frame counter", "performance counter"],
  "globe.altitude-exaggeration": ["exaggerate altitude", "aircraft height", "stretch altitude", "altitude scale"],
  "globe.quality": ["render quality", "graphics quality", "resolution", "sharper", "faster rendering"],
  "weather.radar-play": ["radar loop", "play the radar", "rain radar animation"],
  "weather.radar-time": ["radar time", "radar an hour ago"],
  "weather.loop": ["loop the weather", "animate the weather", "pause the weather"],
  "weather.wind": ["wind", "moving wind", "wind streaks", "wind animation", "wind flow"],
  "weather.wind-model": ["wind forecast model", "gfs", "icon model"],
  "weather.wind-colour": ["colour the wind", "wind by temperature", "wind by pressure", "wind colour"],
  "traffic.on": ["traffic simulation", "simulate traffic", "show traffic"],
  "traffic.density": ["more cars", "fewer cars", "traffic density", "how many vehicles"],
  "traffic.speed": ["traffic faster", "speed up traffic", "traffic speed"],
  "app.share": ["share", "copy link", "copy a link", "send this view", "share link", "link to this view"],
  "app.layout": ["classic sidebar", "new sidebar", "sidebar layout", "old layout"],
  "app.language": ["language", "translate the app", "switch language", "hindi", "spanish", "french", "german", "japanese", "chinese", "arabic"],
  "app.credits": ["credits", "attribution", "data sources used"],
  "shortcuts.open": ["keyboard shortcuts", "hotkeys", "help keys"],
  "panel.close": ["close the panel", "close the drawer", "hide the panel"],
};

for (const entry of CONTROLS) entry.say = SAY[entry.id] ?? [];

// The assistant's actions (assistant.js, and those main.js adds), in the same catalog as the controls, so
// the Control Finder can pick either. An action takes arguments the model agent fills in; its entry says
// what it does and the words people use for it. tests/js/controls.test.mjs and tests/test_director_agent.py
// fail when an action or a model tool has no entry here.
const task = (name, entries) => entries.map(([action, does, say = []]) => ({ id: `do.${action}`, action, area: name, input: "action", does, say }));
export const ACTION_ENTRIES = [
  ...task("view", [
    ["camera", "Move the camera: zoom, whole Earth, north up, straight down, tilt to 3D, orbit or stop", ["zoom in", "north up", "tilt", "orbit"]],
    ["fly_to_place", "Fly to a named place and mark it", ["go to", "take me to", "fly to", "zoom to", "show me the city"]],
    ["fly_to_coordinates", "Fly to a latitude and longitude", ["coordinates", "lat lon", "latitude longitude"]],
    ["mark_place", "Mark a named place with a pin and go there", ["pin", "where is", "mark", "drop a pin"]],
    ["clear_marks", "Remove the pins", ["remove pins", "clear pins", "delete markers"]],
    ["resolve_map_place", "Look up where a place is without moving", ["where is it", "coordinates of"]],
  ]),
  ...task("route", [
    ["navigate", "Show a route between two places, and optionally drive it", ["directions", "route", "how do i get", "drive from", "walk from", "cycle to"]],
    ["clear", "Clear the route, the selection and any flight or route camera", ["clear the route", "reset", "clear everything"]],
  ]),
  ...task("layers", [
    ["set_layers", "Turn map layers on or off", ["show", "hide", "turn on", "turn off", "layer"]],
    ["clear_layers", "Turn every layer off", ["clear the map", "hide everything", "no layers"]],
    ["find_map_layers", "Search the layers by name or topic", ["which layers", "is there a layer", "data about"]],
    ["read_layer_snapshot", "Read a sample of what a layer reports", ["what does the layer say", "sample", "fields"]],
  ]),
  ...task("find", [
    ["show_on_map", "Show only what was asked for: a TV channel, flights by route or airline, things in a place", ["live tv", "channel", "flights from", "flights to", "only show", "find"]],
    ["find_features", "Show the features of a layer that match, in a place", ["earthquakes in", "fires in", "filter"]],
    ["analyst_query", "Count, compare or rank what the layers show", ["how many", "which is the biggest", "strongest", "deepest", "average", "count"]],
    ["spotlight", "Light up matching features and dim the rest", ["highlight", "spotlight", "make stand out"]],
    ["clear_spotlight", "Remove the spotlight", ["clear spotlight", "stop highlighting"]],
    ["clear_results", "Close the results list and show everything again", ["close results", "show everything again"]],
    ["read_map_state", "Read what the map shows now", ["what am i looking at", "what is on the map"]],
  ]),
  ...task("card", [
    ["select_feature", "Open something already on the globe by name", ["open", "select", "show details of"]],
    ["show_nearest_camera", "Open the live camera nearest the view or a place", ["nearest camera", "webcam", "live camera"]],
  ]),
  ...task("follow", [
    ["follow_flight", "Follow one aircraft in its flight view", ["follow flight", "track plane", "follow"]],
    ["flight_view", "Change or leave the flight view", ["cockpit", "chase view", "leave flight view"]],
    ["follow_satellite", "Follow a satellite and show its orbit", ["follow the iss", "ride along", "track satellite"]],
    ["satellite_pass", "Predict when a satellite passes over a place", ["when does the iss pass", "next pass", "visible pass"]],
    ["show_sky_body", "Show the Sun, the Moon or a planet where it is now", ["where is the moon", "show mars", "sun position"]],
  ]),
  ...task("time", [
    ["world_clock", "Go back to live time or move the clock by minutes or hours", ["rewind", "hours ago", "go back in time", "fast forward", "live time", "shift the clock"]],
  ]),
  ...task("look", [
    ["set_basemap", "Change the base imagery", ["base map", "satellite imagery", "dark map"]],
    ["set_optics", "Change the optical mode: night vision, thermal and others", ["night vision", "thermal", "infrared"]],
    ["set_lighting", "Sunlight and time of day: day and night shading, night close up, move the sun", ["make it night", "daylight", "sunset"]],
    ["set_buildings", "Turn 3D buildings on or off", ["3d buildings", "buildings"]],
    ["toggle_photoreal", "Turn photorealistic 3D cities on or off", ["photorealistic", "google 3d"]],
  ]),
  ...task("weather", [
    ["weather_here", "Current weather at a place", ["weather", "temperature", "is it raining", "forecast"]],
    ["weather_motion", "Animate the wind, or loop the last three hours of radar", ["animate wind", "radar loop", "wind"]],
  ]),
  ...task("imagery", [
    ["compare_imagery", "Swipe between satellite images of two years", ["compare years", "before and after", "how it changed"]],
    ["recent_imagery", "The most recent satellite image of a place", ["latest satellite image", "recent image", "new imagery"]],
    ["newest_imagery", "The most recent satellite image of the view", ["newest image here"]],
  ]),
  ...task("tools", [
    ["traffic_simulation", "Simulate traffic on the roads around the view", ["simulate traffic", "cars", "traffic"]],
    ["population_near", "How many people live near a place, and its land cover", ["population", "how many people live"]],
    ["military_context", "Show the military and security picture around the view", ["military context", "bases nearby", "security situation"]],
    ["drone_check", "Check whether a drone may fly here", ["can i fly a drone", "drone rules", "no fly zone"]],
    ["radio_tuner", "Open the radio tuner", ["radio", "listen to radio", "tune in"]],
    ["sonar", "Turn the sonar sweep on or off", ["sonar", "sweep"]],
  ]),
  ...task("notes", [
    ["director", "Save the scene, add a tour shot, play the tour or clear drawings", ["save the scene", "add a shot", "play the tour", "clear drawings"]],
  ]),
  ...task("stories", [
    ["play_story", "Play a story", ["play the story", "tell me the story", "story about"]],
  ]),
  ...task("panels", [
    ["open_panel", "Open or close a side panel", ["open the panel", "show the sidebar", "close the panel"]],
  ]),
];
export const BY_ACTION = new Map(ACTION_ENTRIES.map((entry) => [entry.action, entry]));

export const BY_ID = new Map(CONTROLS.map((entry) => [entry.id, entry]));

/** The actions an entry lists, always as an array. */
export function actionsOf(entry) {
  return entry.voice == null ? [] : [entry.voice].flat();
}

/**
 * How far the assistant reaches, per area: `full` controls it can use, `partly` ones it can use in
 * part, `missing` ones it cannot use at all, and `user` ones that stay with the person by design.
 * The assistant's own box, send and microphone are left out: they are how it is reached.
 */
export function coverage(controls = CONTROLS) {
  const areas = new Map(Object.keys(AREAS).map((id) => [id, { area: id, name: AREAS[id], full: [], partly: [], missing: [], user: [] }]));
  for (const entry of controls) {
    if (entry.self) continue;
    const row = areas.get(entry.area);
    if (entry.user) row.user.push(entry);
    else if (!actionsOf(entry).length) row.missing.push(entry);
    else if (entry.partly) row.partly.push(entry);
    else row.full.push(entry);
  }
  const rows = [...areas.values()];
  const total = (key) => rows.reduce((sum, row) => sum + row[key].length, 0);
  return { rows, full: total("full"), partly: total("partly"), missing: total("missing"), user: total("user") };
}
