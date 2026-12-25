"""One small drawing for each building block a connected app can use (sandbox/blocks-*.js), on data made here, so that a
browser check can see each of them work: smoke.py draws them all, measures them and keeps their pictures."""

# Rows a query makes and saves, for the blocks that show things of a result. One query saves six at most, so they come in two.
SAVED = [["quakes", "cities", "routes", "orbits"], ["track", "front", "flights"]]
DATA = """
const near = (lon, lat, count, wide, seed, more) => { let s = seed; const next = () => ((s = (s * 16807) % 2147483647) / 2147483647), bell = () => (next() + next() + next() - 1.5) / 1.5;
  return Array.from({length: count}, (_, at) => ({title: `Spot ${at + 1}`, lon: lon + bell() * wide * 1.3, lat: lat + bell() * wide, ...more(at, next)})); };
const day = 86400000, now = Date.parse("2026-12-20T00:00:00Z");
const quakes = [...near(142, 38, 500, 6, 7, (at, next) => ({magnitude: Math.round((2.5 + next() ** 5 * 5.5) * 10) / 10, depth_km: Math.round(next() ** 2 * 500), time: new Date(now - next() * 6 * day).toISOString()})),
  ...near(121, 14, 200, 5, 11, (at, next) => ({magnitude: Math.round((2.5 + next() ** 5 * 4) * 10) / 10, depth_km: Math.round(next() ** 2 * 200), time: new Date(now - next() * 6 * day).toISOString()}))];
const cities = [["Tokyo", 139.7, 35.7, 37, 60, 30, 10], ["Osaka", 135.5, 34.7, 19, 50, 40, 10], ["Seoul", 127, 37.6, 25, 40, 50, 10], ["Shanghai", 121.5, 31.2, 28, 70, 20, 10], ["Taipei", 121.5, 25, 7, 45, 45, 10], ["Manila", 121, 14.6, 14, 80, 10, 10], ["Beijing", 116.4, 39.9, 21, 75, 15, 10], ["Sapporo", 141.3, 43.1, 2.7, 30, 60, 10], ["Fukuoka", 130.4, 33.6, 2.6, 50, 40, 10]]
  .map(([title, lon, lat, people, coal, gas, sun]) => ({title, lon, lat, people, coal, gas, sun}));
const line = (a, b) => ({type: "LineString", coordinates: Array.from({length: 25}, (_, at) => [a.lon + ((b.lon - a.lon) * at) / 24, a.lat + ((b.lat - a.lat) * at) / 24])});
const routes = cities.slice(1).map((city, at) => ({title: `Tokyo to ${city.title}`, from_lon: cities[0].lon, from_lat: cities[0].lat, to_lon: city.lon, to_lat: city.lat, amount: 90 - at * 9, geometry: line(cities[0], city)}));
const orbits = near(0, 0, 900, 60, 23, (at, next) => ({altitude_km: at % 3 ? 500 + next() * 100 : at % 2 ? 20200 : 35786, height: (at % 3 ? 500 + next() * 100 : at % 2 ? 20200 : 35786) * 1000})).map((row, at) => ({...row, lon: (at * 137.5) % 360 - 180, lat: (at % 3 ? 1 : 0.1) * row.lat}));
const track = Array.from({length: 16}, (_, at) => ({title: `Position ${at + 1}`, lon: 150 - at * 1.6, lat: 14 + at * 1.3 + (at / 6) ** 2, wind_kt: Math.round(120 - Math.abs(8 - at) * 10), time: new Date(now + (at - 10) * 6 * 3600000).toISOString(), forecast: at > 10}));
const box = (lon, lat, half) => ({type: "Polygon", coordinates: [[[lon - half, lat - half * 0.7], [lon + half, lat - half * 0.7], [lon + half * 1.2, lat + half * 0.5], [lon, lat + half], [lon - half, lat - half * 0.7]]]});
const front = [1, 2, 3, 4].map((at) => ({title: `Day ${at}`, day: at, time: new Date(now + at * day).toISOString(), lon: 138, lat: 36.5, geometry: box(138, 36.5, at * 0.6)}));
const flights = [["JL30", 139, 36, 10500, 80], ["NH9", 133, 34.5, 9800, 260]].map(([title, lon, lat, height, heading], at) => ({title, lon, lat, height, heading, true_track_deg: heading, type: "B789", icao_address: `86${at}abc`}));
const out = {};
const all = {quakes, cities, routes, orbits, track, front, flights};
for (const name of WANTED) out[name] = await q.save(all[name], {name});
return out;
"""

GRID = """const width = 48, height = 32, west = 118, south = 18, east = 150, north = 46, values = [], u = [], v = [];
for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) { const x = (column - 24) / 10, y = (16 - row) / 10, far = Math.hypot(x, y); values.push(Math.max(0, 90 * Math.exp(-far * far / 2))); u.push(-y * 14 * Math.exp(-far / 2)); v.push(x * 14 * Math.exp(-far / 2)); }
const grid = {west, south, east, north, width, height, values}, wind = {...grid, values: u.map((one, at) => Math.hypot(one, v[at])), u, v};
"""
ROWS = "const rows = await map.rows(DATA.%s);\n"

EAST, HIGH, WORLD = (136, 34, 4200), (136, 34, 9000), (150, 20, 60000)
# block: (where the camera is: lon, lat, height in km; the code)
EXAMPLES = {
    "heat": (EAST, ROWS % "quakes" + "return (await map.heat(rows, {})).legend"),
    "contours": (EAST, GRID + "await map.contours(grid, {every: 10, unit: 'kt'})"),
    "columns": (EAST, ROWS % "quakes" + "await map.columns(rows, {})"),
    "raise": (EAST, "await map.raise([{name: 'Japan', value: 12}, {name: 'South Korea', value: 5}, {name: 'Philippines', value: 8}], {value: 'value'})"),
    "spotlight": (EAST, "await map.spotlight(['Japan'], {})"),
    "nearest": (EAST, ROWS % "cities" + "await map.nearest(rows, {inside: 'Japan'})"),
    "flow": (EAST, GRID + "await map.flow(wind, {speed: 'true'})"),
    "routes": (EAST, ROWS % "routes" + "const live = await map.rows(DATA.flights, {live: true}); await map.routes(rows, {live})"),
    "trails": (EAST, ROWS % "flights" + "await map.trails(rows, {minutes: 60})"),
    "ribbons": (EAST, ROWS % "routes" + "await map.ribbons(rows, {value: 'amount'})"),
    "wave": (EAST, ROWS % "quakes" + "const towns = await map.rows(DATA.cities); await map.wave(rows[0], {towns})"),
    "storm": (EAST, ROWS % "track" + "await map.storm(rows, {wind: 'wind_kt', forecast: 'forecast'})"),
    "shells": (WORLD, ROWS % "orbits" + "await map.shells(rows, {})"),
    "orbit": (WORLD, "await map.orbit([{title: 'ISS', norad_id: 25544, lon: 140, lat: 30, height: 420000}], {loops: 1})"),
    "beams": (HIGH, ROWS % "cities" + "await map.beams(rows, {value: 'people'})"),
    "below": (EAST, ROWS % "quakes" + "await map.below(rows, {depth: 'depth_km'})"),
    "cloud": (EAST, "await map.cloud([{title: 'Ash', geometry: {type: 'Polygon', coordinates: [[[134, 32], [140, 31], [146, 34], [141, 37], [135, 35], [134, 32]]]}}], {from_ft: 20000, to_ft: 45000})"),
    "dome": (EAST, ROWS % "cities" + "await map.dome(rows.slice(0, 3), {radius_km: 400})"),
    "reach": (EAST, ROWS % "quakes" + "const cities = await map.rows(DATA.cities); await map.reach(cities.slice(0, 3), {km: 400, find: rows})"),
    "links": (EAST, ROWS % "routes" + "await map.links(rows, {value: 'amount'})"),
    "timeline": (EAST, ROWS % "quakes" + "await map.timeline(rows, {field: 'time', value: 'magnitude'})"),
    "swipe": (EAST, GRID + "await map.swipe(grid, {...grid, values: grid.values.map((one) => one / 2)}, {names: ['2015', '2025']})"),
    "front": (EAST, ROWS % "front" + "await map.front(rows, {by: 'day'})"),
    "cone": (EAST, ROWS % "track" + "await map.cone(rows, {forecast: 'forecast'})"),
    "labels": (EAST, ROWS % "cities" + "await map.labels(rows, {most: 8, by: 'people'})"),
    "chart": (EAST, ROWS % "cities" + "await map.chart(rows, {bars: ['coal', 'gas', 'sun']})"),
    "rings": (EAST, ROWS % "cities" + "await map.rings(rows, {parts: ['coal', 'gas', 'sun']})"),
    "clusters": (EAST, ROWS % "quakes" + "await map.clusters(rows, {})"),
    "model": ((139, 35.9, 60), ROWS % "flights" + "await map.model(rows, {})"),
    "tour": (EAST, "await map.tour([{title: 'Tokyo', text: 'The largest city.', lon: 139.7, lat: 35.7, height_km: 900}, {title: 'Osaka', text: 'The second.', lon: 135.5, lat: 34.7, height_km: 900}])"),
    "daylight": (WORLD, "await map.daylight({time: '2026-12-20T12:00:00Z'})"),
    "landscape": (EAST, GRID + "await map.landscape(grid, {height_km: 400})"),
    "water": ((5, 52.2, 500), "return (await map.water({level_m: 2, bbox: [3.5, 51.3, 6.5, 53.4]})).note"),
    "slice": (HIGH, ROWS % "quakes" + "await map.slice({from: 120, to: 150, rows})"),
    "strikes": (EAST, ROWS % "quakes" + "await map.strikes(rows.slice(0, 300), {minutes: 9000})"),
    "weather": (EAST, GRID + "await map.weather(grid, {kind: 'rain'})"),
}
