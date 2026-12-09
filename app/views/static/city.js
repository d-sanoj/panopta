// 3D city: OpenStreetMap buildings with game-style facades, drawn by our own WebGL layer.
//
// city-worker.js turns each z14 vector tile into a mesh (walls, roofs and, where OpenStreetMap tags them,
// real roof shapes and colours). This layer draws those meshes and paints every wall in the fragment
// shader: floors and window columns sized in meters, so they stay put as you zoom; glass, office,
// brick, render, stone and industrial styles; sky reflections by day and lit windows by night.
// Window detail fades into an average colour with distance, so far buildings never shimmer.

const CIRCUMFERENCE = 40075016.686;
const ZOOM = 14;
const STRIDE = 24;
const MAX_TILES = 56;
const MAX_WANTED = 36; // tiles drawn at once, nearest first
const REACH = 4; // how many z14 tiles out from the centre a tilted view may reach

const VERTEX = `#version 300 es
precision highp float;
in vec4 aPos;     // x, y tile units; z, u decimeters
in vec4 aNormal;  // xyz normal, w = kind / 127
in vec4 aColor;   // rgb, a = style / 255
in vec2 aExtra;   // seed, top (m)
in float aGround; // terrain under the building, m
uniform mat4 uMatrix;
uniform float uUnit;      // meters per tile unit
uniform float uTerrain;   // 1 when the map shows terrain relief
uniform vec3 uEye;        // camera in tile units (x, y) and meters (z)
uniform float uRise;      // 0..1 grows buildings in when they first appear
out vec3 vNormal;
out vec3 vColor;
out vec2 vWall;
out vec2 vPlan;
out vec3 vView;
flat out float vStyle;
flat out float vKind;
flat out float vSeed;
flat out float vTop;
void main() {
  float z = aPos.z * 0.1 * uRise;
  float ground = aGround * uTerrain;
  gl_Position = uMatrix * vec4(aPos.xy, z + ground, 1.0);
  vNormal = aNormal.xyz;
  vKind = floor(aNormal.w * 127.0 + 0.5);
  vColor = aColor.rgb;
  vStyle = floor(aColor.a * 255.0 + 0.5);
  vSeed = aExtra.x;
  vTop = aExtra.y * uRise;
  vWall = vec2(aPos.w * 0.1, aPos.z * 0.1 * uRise);
  vPlan = aPos.xy * uUnit;
  vView = vec3((uEye.xy - aPos.xy) * uUnit * vec2(1.0, -1.0), uEye.z - z - ground);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vColor;
in vec2 vWall;
in vec2 vPlan;
in vec3 vView;
flat in float vStyle;
flat in float vKind;
flat in float vSeed;
flat in float vTop;
uniform vec3 uSun;      // toward the sun, x east, y north, z up
uniform float uDay;     // 1 day, 0 night
uniform float uFlicker; // slow time for a few windows changing
out vec4 color;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

// Soft rectangle mask with anti-aliasing from the screen-space derivative.
float band(float f, float lo, float hi, float w) {
  return smoothstep(lo - w, lo + w, f) * (1.0 - smoothstep(hi - w, hi + w, f));
}

void main() {
  vec3 n = normalize(vNormal);
  vec3 v = normalize(vView);
  float day = uDay;
  vec3 sunColor = mix(vec3(1.0, 0.72, 0.45), vec3(1.0, 0.96, 0.88), clamp(uSun.z * 3.0, 0.0, 1.0));
  float sun = max(dot(n, uSun), 0.0) * smoothstep(-0.02, 0.08, uSun.z);
  // Night stays readable against the daytime imagery: a blue moonlit ambient, not black.
  vec3 ambient = mix(vec3(0.20, 0.23, 0.32), vec3(0.40, 0.44, 0.50), day) * (0.62 + 0.38 * n.z);
  vec3 light = ambient + sunColor * sun * 0.92 * day;
  vec3 skyTop = mix(vec3(0.05, 0.07, 0.13), vec3(0.30, 0.44, 0.62), day);
  vec3 skyLow = mix(vec3(0.10, 0.12, 0.17), vec3(0.58, 0.64, 0.70), day);
  vec3 col;

  if (vKind < 0.5) {
    // Facade parameters per style: bay width, floor height, window x margin, sill, head, glass share.
    float bay = 3.0, floorH = 3.4, mx = 0.18, sill = 0.30, head = 0.82, ground = 0.0;
    vec3 glassTint = vec3(0.16, 0.20, 0.25);
    float r0 = hash(vec2(vSeed, 7.0));
    if (vStyle < 2.5) {        // 2 glass tower
      bay = 1.5 + r0; floorH = 3.9; mx = 0.05; sill = 0.08; head = 0.94;
      glassTint = mix(vec3(0.13, 0.22, 0.28), vec3(0.20, 0.22, 0.24), step(0.5, r0));
      glassTint = mix(glassTint, vec3(0.26, 0.21, 0.15), step(0.82, r0));
    } else if (vStyle < 3.5) { // 3 office
      bay = 2.6 + r0 * 1.2; floorH = 3.7; mx = 0.14; sill = 0.26; head = 0.86; ground = 1.0;
    } else if (vStyle < 4.5) { // 4 brick
      bay = 2.6 + r0 * 0.6; floorH = 3.0; mx = 0.27; sill = 0.32; head = 0.80;
      glassTint = vec3(0.12, 0.14, 0.17);
    } else if (vStyle < 5.5) { // 5 render / stucco
      bay = 3.0 + r0 * 0.8; floorH = 3.0; mx = 0.25; sill = 0.30; head = 0.80; ground = step(0.5, r0);
      glassTint = vec3(0.13, 0.15, 0.18);
    } else if (vStyle < 6.5) { // 6 stone landmark
      bay = 4.2; floorH = 5.2; mx = 0.32; sill = 0.22; head = 0.86;
      glassTint = vec3(0.10, 0.11, 0.13);
    } else {                   // 7 industrial
      bay = 7.0; floorH = 6.0; mx = 0.2; sill = 0.62; head = 0.84;
      glassTint = vec3(0.30, 0.34, 0.36);
    }
    vec2 cell = vec2(vWall.x / bay, vWall.y / floorH);
    vec2 id = floor(cell);
    vec2 f = fract(cell);
    vec2 w = fwidth(cell);
    // Detail fades out once a floor is only a few pixels tall.
    float detail = 1.0 - smoothstep(0.18, 0.5, max(w.x, w.y));
    float isGround = ground * (1.0 - step(1.0, cell.y));
    float lo = mix(sill, 0.06, isGround);
    float hi = mix(head, 0.80, isGround);
    float win = band(f.x, mx, 1.0 - mx, w.x) * band(f.y, lo, hi, w.y);
    // No windows in the parapet or below the street.
    win *= step(0.0, vWall.y - 0.4) * (1.0 - smoothstep(vTop - 1.4, vTop - 1.0, vWall.y));
    float share = (1.0 - 2.0 * mx) * (hi - lo);

    float rnd = hash(id + vSeed);
    vec3 wall = vColor * (0.9 + 0.12 * hash(vec2(id.y, vSeed)));
    // Slab lines between floors on towers and offices.
    if (vStyle < 3.5) wall *= 1.0 - 0.18 * band(f.y, 0.0, 0.06, w.y);
    float facing = max(dot(n, v), 0.0);
    float fresnel = pow(1.0 - facing, 4.0);
    vec3 r = reflect(-v, n);
    vec3 sky = mix(skyLow, skyTop, clamp(r.z * 1.6, 0.0, 1.0));
    vec3 glass = glassTint * (0.75 + 0.5 * rnd) * (0.35 + 0.65 * day);
    glass = mix(glass, sky, 0.18 + 0.62 * fresnel);
    glass += sunColor * pow(max(dot(r, uSun), 0.0), 60.0) * 1.4 * day;

    // Lit windows: a share of rooms has the lights on; more as night falls.
    float on = step(0.58 + 0.25 * day, hash(id * 1.37 + vSeed + floor(uFlicker + rnd * 9.0) * 0.0001));
    vec3 lamp = mix(vec3(1.0, 0.78, 0.48), vec3(0.85, 0.92, 1.0), step(0.75, hash(id + 3.1)));
    vec3 emit = lamp * on * (1.0 - day) * (0.55 + 0.45 * rnd);
    if (vStyle > 6.5) emit *= 0.3;

    vec3 near = mix(wall * light, glass + emit, win);
    vec3 far = mix(wall * light, glass, share * 0.55) + emit * share * 0.42;
    col = mix(far, near, detail);
    // Darker at street level, as in contact shadows.
    col *= mix(0.6, 1.0, smoothstep(-1.0, 6.0, vWall.y));
  } else {
    vec3 base = vColor;
    if (vKind < 1.5) {
      // Flat roof: gravel and a few rooftop units.
      vec2 g = floor(vPlan * 1.5);
      base *= 0.88 + 0.12 * hash(g);
      vec2 unit = fract(vPlan / 9.0 + vSeed * 0.13);
      vec2 uw = fwidth(vPlan / 9.0);
      float box = band(unit.x, 0.35, 0.55, uw.x) * band(unit.y, 0.4, 0.62, uw.y) * step(0.7, hash(floor(vPlan / 9.0) + vSeed));
      base = mix(base, vec3(0.62, 0.64, 0.64), box * (1.0 - smoothstep(0.3, 0.8, max(uw.x, uw.y))));
    } else {
      // Sloped roof: courses of tiles or sheet seams.
      float rows = vWall.y * 3.2;
      float rw = fwidth(rows);
      base *= 0.86 + 0.14 * smoothstep(0.0, 0.25 + rw, fract(rows)) * (1.0 - smoothstep(0.4, 0.9, rw));
    }
    col = base * light;
    float facing = max(dot(n, v), 0.0);
    col += sunColor * pow(max(dot(reflect(-v, n), uSun), 0.0), 24.0) * 0.12 * day;
    col = mix(col, skyLow * 0.4, pow(1.0 - facing, 5.0) * 0.25);
  }
  color = vec4(col, 1.0);
}`;

// Sun direction (x east, y north, z up) at a place and time. Good to a fraction of a degree.
export function sunDirection(lon, lat, date = new Date()) {
  const rad = Math.PI / 180;
  const day = date.getTime() / 86400000 - 10957.5; // days since J2000
  const g = (357.529 + 0.98560028 * day) * rad;
  const q = 280.459 + 0.98564736 * day;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const e = (23.439 - 0.00000036 * day) * rad;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmst = (18.697374558 + 24.06570982441908 * day) % 24;
  const hour = (gmst * 15 + lon) * rad - ra;
  const phi = lat * rad;
  const alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(hour));
  const az = Math.atan2(-Math.sin(hour), Math.tan(dec) * Math.cos(phi) - Math.sin(phi) * Math.cos(hour));
  return [Math.cos(alt) * Math.sin(az), Math.cos(alt) * Math.cos(az), Math.sin(alt)];
}

function multiply(a, b) {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function invert(m) {
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m;
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return null;
  const d = 1 / det;
  return [
    (a11 * b11 - a12 * b10 + a13 * b09) * d, (a02 * b10 - a01 * b11 - a03 * b09) * d,
    (a31 * b05 - a32 * b04 + a33 * b03) * d, (a22 * b04 - a21 * b05 - a23 * b03) * d,
    (a12 * b08 - a10 * b11 - a13 * b07) * d, (a00 * b11 - a02 * b08 + a03 * b07) * d,
    (a32 * b02 - a30 * b05 - a33 * b01) * d, (a20 * b05 - a22 * b02 + a23 * b01) * d,
    (a10 * b10 - a11 * b08 + a13 * b06) * d, (a01 * b08 - a00 * b10 - a03 * b06) * d,
    (a30 * b04 - a31 * b02 + a33 * b00) * d, (a21 * b02 - a20 * b04 - a23 * b00) * d,
    (a11 * b07 - a10 * b09 - a12 * b06) * d, (a00 * b09 - a01 * b07 + a02 * b06) * d,
    (a31 * b01 - a30 * b03 - a32 * b00) * d, (a20 * b03 - a21 * b01 + a22 * b00) * d,
  ];
}

/**
 * Adds the 3D city layer. Returns { layer, setVisible(on), get ready, prefetch(lon, lat) }.
 * `onStatus(state)` hears "ready" once the GPU program compiles, or "failed" (the map then keeps
 * its own fill-extrusion buildings).
 */
export function createCity(map, { tileJsonUrl, landmarksUrl, elevationUrl, minZoom, onStatus }) {
  let gl = null;
  let program = null;
  const locations = {};
  const uniforms = {};
  const tiles = new Map(); // key → { x, y, extent, latitude, vao, buffers, count, born, used }
  const requested = new Map(); // key → time asked
  const retries = new Map(); // key → { at, count } after a failed download
  let visible = true;
  let failed = false;
  let worker = null;
  let workerReady = false;
  let lastPlan = 0;
  let lastFocus = "";
  let sun = [0.3, 0.3, 0.9];
  let sunAt = 0;
  let waiters = [];

  function startWorker() {
    worker = new Worker(new URL("./city-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => {
      if (data.type === "ready") { workerReady = true; map.triggerRepaint(); }
      else if (data.type === "failed") { fail(data.message); }
      else if (data.type === "mesh") { retries.delete(data.key); upload(data); }
      else if (data.type === "error") {
        // Network hiccup or rate limit: forget the request and try again after a growing pause.
        requested.delete(data.key);
        const count = (retries.get(data.key)?.count ?? 0) + 1;
        const wait = Math.min(30000, 1500 * 2 ** count);
        retries.set(data.key, { at: performance.now() + wait, count });
        setTimeout(() => map.triggerRepaint(), wait + 50);
      }
    };
    worker.onerror = (event) => fail(event.message || "worker error");
    worker.postMessage({ type: "init", tileJsonUrl, landmarksUrl, elevationUrl });
  }

  function fail(message) {
    if (failed) return;
    failed = true;
    console.warn("3D city unavailable, using plain extrusions:", message);
    onStatus?.("failed");
  }

  function compile() {
    const shader = (type, source) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    program = gl.createProgram();
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    for (const name of ["aPos", "aNormal", "aColor", "aExtra", "aGround"]) locations[name] = gl.getAttribLocation(program, name);
    for (const name of ["uMatrix", "uUnit", "uTerrain", "uEye", "uRise", "uSun", "uDay", "uFlicker"]) uniforms[name] = gl.getUniformLocation(program, name);
  }

  function upload(data) {
    if (!gl) return;
    const old = tiles.get(data.key);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vertices = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
    gl.bufferData(gl.ARRAY_BUFFER, data.vertices, gl.STATIC_DRAW);
    const attribute = (name, size, type, normalized, offset) => {
      const location = locations[name];
      if (location < 0) return;
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, type, normalized, STRIDE, offset);
    };
    attribute("aPos", 4, gl.SHORT, false, 0);
    attribute("aNormal", 4, gl.BYTE, true, 8);
    attribute("aColor", 4, gl.UNSIGNED_BYTE, true, 12);
    attribute("aExtra", 2, gl.UNSIGNED_SHORT, false, 16);
    attribute("aGround", 1, gl.FLOAT, false, 20);
    const indices = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    if (old) release(old);
    tiles.set(data.key, {
      x: data.x, y: data.y, extent: data.extent, latitude: data.latitude, vao, buffers: [vertices, indices],
      count: data.indexCount, born: old?.born ?? performance.now(), used: performance.now(),
    });
    map.triggerRepaint();
  }

  function release(tile) {
    gl.deleteVertexArray(tile.vao);
    for (const buffer of tile.buffers) gl.deleteBuffer(buffer);
  }

  // The z14 tiles around the view centre, closest first.
  function wanted() {
    const center = map.getCenter();
    const n = 2 ** ZOOM;
    const fx = ((center.lng + 180) / 360) * n;
    const s = Math.sin((center.lat * Math.PI) / 180);
    const fy = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n;
    const zoom = map.getZoom();
    const pitch = map.getPitch();
    // Looking straight down needs a few tiles; a tilted view sees out toward the horizon.
    const radius = pitch >= 45 ? REACH : zoom >= 16.5 ? 1 : zoom >= 15.5 && pitch < 25 ? 2 : 3;
    const bounds = map.getBounds();
    const list = [];
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const x = Math.floor(fx) + dx;
        const y = Math.floor(fy) + dy;
        if (y < 0 || y >= n) continue;
        const wx = ((x % n) + n) % n;
        // Skip tiles wholly outside what the camera sees.
        const west = (wx / n) * 360 - 180, east = ((wx + 1) / n) * 360 - 180;
        const north = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
        const south = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * 180) / Math.PI;
        // MapLibre's bounds stop short of the horizon in a tilted view, so give them one tile of slack.
        const slack = pitch >= 45 ? 360 / n : 0;
        if (east < bounds.getWest() - slack || west > bounds.getEast() + slack
          || north < bounds.getSouth() - slack || south > bounds.getNorth() + slack) continue;
        const distance = Math.hypot(x + 0.5 - fx, y + 0.5 - fy);
        list.push({ key: `${wx}/${y}`, x: wx, y, distance });
      }
    }
    return list.sort((a, b) => a.distance - b.distance).slice(0, MAX_WANTED);
  }

  function plan(list) {
    const now = performance.now();
    if (!workerReady) return;
    const keys = new Set(list.map((tile) => tile.key));
    const signature = [...keys].sort().join(",");
    if (signature !== lastFocus) { lastFocus = signature; worker.postMessage({ type: "focus", keys: [...keys] }); }
    for (const tile of list) {
      if (tiles.has(tile.key) || requested.has(tile.key)) continue;
      const retry = retries.get(tile.key);
      if (retry && now < retry.at) continue;
      requested.set(tile.key, now);
      // Roof shapes come from a slower query; ask for them only near the middle.
      worker.postMessage({ type: "load", key: tile.key, x: tile.x, y: tile.y, priority: tile.distance, landmarks: tile.distance < 2.2 });
    }
    for (const [key] of requested) {
      if (!keys.has(key) && !tiles.has(key)) { worker.postMessage({ type: "cancel", key }); requested.delete(key); }
    }
    // Keep a bounded cache of the most recently drawn tiles.
    if (tiles.size > MAX_TILES) {
      const old = [...tiles.entries()].filter(([key]) => !keys.has(key)).sort((a, b) => a[1].used - b[1].used);
      for (const [key, tile] of old.slice(0, tiles.size - MAX_TILES)) { release(tile); tiles.delete(key); requested.delete(key); }
    }
  }

  const layer = {
    id: "city-3d",
    type: "custom",
    renderingMode: "3d",
    onAdd(_map, context) {
      gl = context;
      try {
        if (!(gl instanceof WebGL2RenderingContext)) throw new Error("WebGL 2 is not available.");
        compile();
        startWorker();
        onStatus?.("ready");
      } catch (error) {
        fail(error.message);
      }
    },
    onRemove() {
      worker?.terminate();
      for (const tile of tiles.values()) release(tile);
      tiles.clear();
    },
    render(_gl, args) {
      const zoom = map.getZoom();
      if (failed || !visible || !program || zoom < minZoom) { settle(); return; }
      const d = args.defaultProjectionData;
      if (!d?.fallbackMatrix) return;
      const now = performance.now();
      const list = wanted();
      if (now - lastPlan > 200) { lastPlan = now; plan(list); }
      if (now - sunAt > 30000) {
        sunAt = now;
        const c = map.getCenter();
        sun = sunDirection(c.lng, c.lat);
      }
      // "Day and night" off means always daylight.
      const nightOn = document.querySelector("#daynight")?.checked !== false;
      const day = nightOn ? Math.max(0, Math.min(1, (sun[2] + 0.06) / 0.16)) : 1;
      const sunNow = nightOn || sun[2] > 0.2 ? sun : [0.35, -0.45, 0.82];
      const n = 2 ** ZOOM;
      const fallback = d.fallbackMatrix;
      const inverse = invert(fallback);
      let eye = null;
      if (inverse) {
        const w = -inverse[11] + inverse[15];
        eye = [(-inverse[8] + inverse[12]) / w, (-inverse[9] + inverse[13]) / w, (-inverse[10] + inverse[14]) / w];
      }
      // Buildings grow up from the ground as you zoom in past the threshold.
      const rise = Math.max(0, Math.min(1, (zoom - minZoom) / 0.8));
      gl.useProgram(program);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.disable(gl.CULL_FACE);
      gl.uniform1f(uniforms.uTerrain, map.getTerrain() ? map.getTerrain().exaggeration ?? 1 : 0);
      gl.uniform3fv(uniforms.uSun, sunNow);
      gl.uniform1f(uniforms.uDay, day);
      gl.uniform1f(uniforms.uFlicker, Math.floor(Date.now() / 60000));
      for (const { key } of list) {
        const tile = tiles.get(key);
        if (!tile) continue;
        tile.used = now;
        const extent = tile.extent;
        const metersPerUnit = (CIRCUMFERENCE * Math.cos((tile.latitude * Math.PI) / 180)) / n / extent;
        const zScale = 1 / (CIRCUMFERENCE * Math.cos((tile.latitude * Math.PI) / 180));
        const s = 1 / (n * extent);
        // Tile units → Mercator 0..1, meters → Mercator units.
        const local = [s, 0, 0, 0, 0, s, 0, 0, 0, 0, zScale, 0, tile.x / n, tile.y / n, 0, 1];
        gl.uniformMatrix4fv(uniforms.uMatrix, false, new Float32Array(multiply(fallback, local)));
        gl.uniform1f(uniforms.uUnit, metersPerUnit);
        if (eye) gl.uniform3f(uniforms.uEye, (eye[0] * n - tile.x) * extent, (eye[1] * n - tile.y) * extent, eye[2] / zScale);
        gl.uniform1f(uniforms.uRise, rise * Math.min(1, (now - tile.born) / 700));
        gl.bindVertexArray(tile.vao);
        gl.drawElements(gl.TRIANGLES, tile.count, gl.UNSIGNED_INT, 0);
      }
      gl.bindVertexArray(null);
      if (waiters.length && list.every(({ key }) => tiles.has(key))) settle();
      if (list.some(({ key }) => { const t = tiles.get(key); return t && now - t.born < 700; })) map.triggerRepaint();
    },
  };

  function settle() {
    for (const resolve of waiters) resolve();
    waiters = [];
  }

  return {
    layer,
    /** Resolves when every tile in view has its buildings (for the opening screen). */
    settled() {
      return new Promise((resolve) => { waiters.push(resolve); map.triggerRepaint(); });
    },
    get ready() { return !failed && Boolean(program); },
    get failed() { return failed; },
    setVisible(on) { visible = on; map.triggerRepaint(); },
  };
}
