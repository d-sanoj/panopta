// Flight view: a chase camera behind a live aircraft at its real height, a 3D airliner, the path it
// has flown as a glowing ribbon in the air, and a panel with altitude, speeds and an altitude chart.
//
// Positions come from the live feed and are moved forward along the track between updates, the
// same way the sky layer moves its glints. The path so far comes from OpenSky (/aircraft/{hex}/track).

const C = 40075016.686;
const R = 6371008.8;
const KNOTS = 0.514444;
const FEET = 0.3048;
const RAD = Math.PI / 180;

const mercX = (lon) => (lon + 180) / 360;
const mercY = (lat) => {
  const s = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * RAD);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};

function travel(lon, lat, bearing, meters) {
  const d = meters / R, p1 = lat * RAD, b = bearing * RAD;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = lon * RAD + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [((l2 / RAD + 540) % 360) - 180, p2 / RAD];
}

function multiply(a, b) {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  }
  return out;
}

// --- The airliner, in meters: nose toward +y, right wing +x, up +z ----------------------------
function airliner() {
  const tris = []; // [x,y,z, r,g,b] per vertex
  const WHITE = [0.93, 0.95, 0.97], GREY = [0.62, 0.66, 0.7], DARK = [0.25, 0.28, 0.32], ACCENT = [0.36, 0.86, 1];
  const tri = (a, b, c, color) => { for (const p of [a, b, c]) tris.push(...p, ...color); };
  const quad = (a, b, c, d, color) => { tri(a, b, c, color); tri(a, c, d, color); };
  // A body of revolution along y from rings [[y, radius, zOffset]].
  const body = (rings, color, x0 = 0, z0 = 0, sides = 14) => {
    for (let i = 0; i < rings.length - 1; i++) {
      const [y1, r1, h1] = rings[i], [y2, r2, h2] = rings[i + 1];
      for (let k = 0; k < sides; k++) {
        const a1 = (k / sides) * Math.PI * 2, a2 = ((k + 1) / sides) * Math.PI * 2;
        const p = (y, r, h, a) => [x0 + Math.cos(a) * r, y, z0 + h + Math.sin(a) * r];
        quad(p(y1, r1, h1, a1), p(y2, r2, h2, a1), p(y2, r2, h2, a2), p(y1, r1, h1, a2), color);
      }
    }
  };
  // A thin plate from an outline in the xy plane at height z, with thickness t.
  const plate = (outline, z, t, color) => {
    const top = outline.map(([x, y]) => [x, y, z + t / 2]), bottom = outline.map(([x, y]) => [x, y, z - t / 2]);
    for (let i = 1; i < outline.length - 1; i++) { tri(top[0], top[i], top[i + 1], color); tri(bottom[0], bottom[i + 1], bottom[i], color); }
    for (let i = 0; i < outline.length; i++) {
      const j = (i + 1) % outline.length;
      quad(top[i], top[j], bottom[j], bottom[i], color);
    }
  };
  body([[24, 0.05, 0.3], [23, 1.0, 0.15], [21, 1.85, 0], [18, 2.05, 0], [-15, 2.05, 0], [-20, 1.5, 0.5], [-24, 0.6, 1.2], [-25.5, 0.1, 1.5]], WHITE);
  for (const side of [1, -1]) {
    // Swept wing with a little dihedral.
    const wing = [[1.6 * side, 4], [17.5 * side, -7.5], [17.5 * side, -9.3], [1.6 * side, -4.5]];
    plate(side > 0 ? wing : [...wing].reverse(), -0.9, 0.45, GREY);
    plate([[17.3 * side, -7.4], [17.9 * side, -7.6], [18.3 * side, -9.8], [17.6 * side, -9.6]], 0.4, 0.2, ACCENT);
    // Tailplane.
    const tail = [[0.8 * side, -19.5], [7 * side, -23.8], [7 * side, -25], [0.8 * side, -24]];
    plate(side > 0 ? tail : [...tail].reverse(), 1.1, 0.3, GREY);
    // Engine under the wing.
    body([[3.8, 0.9, 0], [3, 1.25, 0], [-0.8, 1.15, 0], [-1.8, 0.6, 0]], DARK, 6.2 * side, -2.1, 10);
  }
  // Fin, drawn as a plate in the yz plane: build in xy then swap.
  const fin = [[-17.5, 2], [-24.5, 10.5], [-26.8, 10.5], [-25.6, 1.4]];
  const start = tris.length;
  plate(fin, 0, 0.35, ACCENT);
  for (let i = start; i < tris.length; i += 6) { const x = tris[i], y = tris[i + 1], z = tris[i + 2]; tris[i] = z; tris[i + 1] = x; tris[i + 2] = y; }
  return new Float32Array(tris);
}

const MODEL_VS = `#version 300 es
in vec3 aPos;
in vec3 aColor;
uniform mat4 uMatrix;   // map camera × model placement
uniform mat4 uModel;    // model → local east/north/up meters (for lighting)
out vec3 vColor;
out vec3 vEnu;
void main() {
  vColor = aColor;
  vEnu = (uModel * vec4(aPos, 1.0)).xyz;
  gl_Position = uMatrix * vec4(aPos, 1.0);
}`;
const MODEL_FS = `#version 300 es
precision highp float;
in vec3 vColor;
in vec3 vEnu;
uniform vec3 uSun;
out vec4 color;
void main() {
  vec3 n = normalize(cross(dFdx(vEnu), dFdy(vEnu)));
  float light = 0.42 + 0.58 * abs(dot(n, uSun));
  float rim = pow(1.0 - abs(n.z), 3.0) * 0.12;
  color = vec4(vColor * light + rim, 1.0);
}`;

// Ribbon in screen space: each path point is two vertices pushed apart across the line.
const TRAIL_VS = `#version 300 es
in vec3 aPos;
in vec3 aPrev;
in vec3 aNext;
in float aSide;
in float aAge;
uniform mat4 uMatrix;
uniform vec2 uViewport;
uniform float uWidth;
out float vSide;
out float vAge;
void main() {
  vec4 c = uMatrix * vec4(aPos, 1.0);
  vec4 p = uMatrix * vec4(aPrev, 1.0);
  vec4 n = uMatrix * vec4(aNext, 1.0);
  if (p.w <= 0.0) p = c;
  if (n.w <= 0.0) n = c;
  vec2 sc = c.xy / max(c.w, 1e-6) * uViewport;
  vec2 sp = p.xy / max(p.w, 1e-6) * uViewport;
  vec2 sn = n.xy / max(n.w, 1e-6) * uViewport;
  vec2 dir = sn - sp;
  if (length(dir) < 1e-6) dir = vec2(1.0, 0.0);
  dir = normalize(dir);
  vec2 normal = vec2(-dir.y, dir.x);
  c.xy += normal * aSide * uWidth / uViewport * c.w;
  gl_Position = c;
  vSide = aSide;
  vAge = aAge;
}`;
const TRAIL_FS = `#version 300 es
precision highp float;
in float vSide;
in float vAge;
uniform vec3 uColor;
out vec4 color;
void main() {
  float edge = 1.0 - abs(vSide);
  float core = smoothstep(0.55, 0.85, edge);
  float glow = edge * edge;
  float fade = mix(0.25, 1.0, vAge);
  color = vec4(mix(uColor, vec3(1.0), core * 0.55), (glow * 0.55 + core * 0.45) * fade);
}`;

const DROP_VS = `#version 300 es
in vec3 aPos;
in float aAge;
uniform mat4 uMatrix;
out float vAge;
out float vTop;
void main() { gl_Position = uMatrix * vec4(aPos, 1.0); vAge = aAge; vTop = aPos.z > 0.5 ? 1.0 : 0.0; }`;
const DROP_FS = `#version 300 es
precision highp float;
in float vAge;
in float vTop;
uniform vec3 uColor;
out vec4 color;
void main() { color = vec4(uColor, 0.16 * vTop * mix(0.3, 1.0, vAge)); }`;

export function mountFlightView(map, { api, say = () => {} }) {
  const viewer = map.getContainer().closest(".viewer") ?? map.getContainer().parentElement;
  let gl = null;
  let programs = null;
  let model = null;
  let active = null; // { hex, title, feature, plane, path, live, correction, ... }
  let frame = 0;
  // Camera relative to the aircraft: behind it, a little above, at this distance in meters.
  const cam = { distance: 650, elevation: 12, orbit: 0, heading: null };
  let saved = null; // map settings to restore

  // --- HUD -----------------------------------------------------------------------------------
  const hud = document.createElement("section");
  hud.className = "flight-hud";
  hud.hidden = true;
  hud.setAttribute("aria-label", "Flight view");
  hud.innerHTML = `
    <header><span class="flight-hud-kicker">Flight view</span>
      <button type="button" class="flight-hud-close" aria-label="Leave flight view">×</button></header>
    <h2 class="flight-hud-title"></h2>
    <p class="flight-hud-route"></p>
    <dl class="flight-hud-stats">
      <div><dt>Altitude</dt><dd data-k="alt"></dd></div>
      <div><dt>Ground speed</dt><dd data-k="gs"></dd></div>
      <div><dt>Vertical speed</dt><dd data-k="vs"></dd></div>
      <div><dt>Heading</dt><dd data-k="hdg"></dd></div>
    </dl>
    <figure class="flight-hud-chart"><figcaption>Altitude · flown so far</figcaption><svg viewBox="0 0 320 110" preserveAspectRatio="none"></svg>
      <div class="flight-hud-axis"></div></figure>
    <p class="flight-hud-hint">Drag to circle the aircraft · scroll to move closer or farther · Esc to leave</p>`;
  viewer.append(hud);
  hud.querySelector(".flight-hud-close").addEventListener("click", () => stop());

  // --- Positions -----------------------------------------------------------------------------
  function planeFrom(feature) {
    const p = feature.properties;
    const [lon, lat] = feature.geometry.coordinates;
    const feet = Number(p["Barometric altitude (ft)"]);
    return {
      lon, lat, alt: Number.isFinite(feet) ? Math.max(0, feet * FEET) : 0,
      onGround: p["Barometric altitude (ft)"] === "ground",
      speed: (Number(p["Ground speed (kt)"]) || 0) * KNOTS,
      track: Number(p["Track (°)"]),
      vs: Number(p["Vertical rate (ft/min)"]),
      t0: performance.now(),
    };
  }

  function rawNow(plane, now) {
    const seconds = Math.min(180, Math.max(0, (now - plane.t0) / 1000));
    let [lon, lat] = [plane.lon, plane.lat];
    if (plane.speed > 0 && Number.isFinite(plane.track)) [lon, lat] = travel(lon, lat, plane.track, plane.speed * seconds);
    const climb = Number.isFinite(plane.vs) ? (plane.vs * FEET / 60) * Math.min(seconds, 30) : 0;
    return [lon, lat, Math.max(0, plane.alt + climb)];
  }

  // Where the aircraft is drawn now: moved forward along its track, with any jump from a fresh report
  // eased away over two seconds so the camera never snaps.
  function now() {
    const t = performance.now();
    const [lon, lat, alt] = rawNow(active.plane, t);
    const c = active.correction;
    if (!c) return [lon, lat, alt];
    const k = Math.max(0, 1 - (t - c.at) / 2000);
    return [lon + c.dlon * k, lat + c.dlat * k, alt + c.dalt * k];
  }

  function groundAt(lon, lat) {
    try { return map.getTerrain() ? map.queryTerrainElevation([lon, lat]) ?? 0 : 0; } catch { return 0; }
  }

  // --- Camera ----------------------------------------------------------------------------------
  function shortestTurn(from, to) { return ((to - from + 540) % 360) - 180; }

  function place() {
    if (!active) return;
    const [lon, lat, alt] = now();
    const track = Number.isFinite(active.plane.track) ? active.plane.track : cam.heading ?? 0;
    cam.heading = cam.heading === null ? track : cam.heading + shortestTurn(cam.heading, track) * 0.04;
    const bearing = cam.heading + 180 + cam.orbit;
    const horizontal = cam.distance * Math.cos(cam.elevation * RAD);
    const [clon, clat] = travel(lon, lat, bearing, horizontal);
    const floor = groundAt(clon, clat) + 40;
    const camAlt = Math.max(floor, alt + cam.distance * Math.sin(cam.elevation * RAD));
    try {
      const options = map.calculateCameraOptionsFromTo([clon, clat], camAlt, [lon, lat], alt);
      map.jumpTo(options);
    } catch { /* same point: skip a frame */ }
  }

  function loop() {
    if (!active) return;
    place();
    if (frame % 15 === 0) renderHud();
    frame++;
    map.triggerRepaint();
    requestAnimationFrame(loop);
  }

  // Dragging circles the aircraft, the wheel changes the distance. The map's own handlers sit out.
  const container = map.getCanvasContainer();
  let drag = null;
  function onDown(event) {
    if (!active || !container.contains(event.target)) return;
    event.stopPropagation();
    event.preventDefault();
    const point = event.touches?.[0] ?? event;
    drag = { x: point.clientX, y: point.clientY };
  }
  function onMove(event) {
    if (!drag) return;
    const point = event.touches?.[0] ?? event;
    cam.orbit = (cam.orbit + (point.clientX - drag.x) * 0.35) % 360;
    cam.elevation = Math.max(3, Math.min(80, cam.elevation + (point.clientY - drag.y) * 0.25));
    drag = { x: point.clientX, y: point.clientY };
  }
  function onUp() { drag = null; }
  function onWheel(event) {
    if (!active || !container.contains(event.target)) return;
    event.stopPropagation();
    event.preventDefault();
    cam.distance = Math.max(90, Math.min(60000, cam.distance * Math.exp(event.deltaY * 0.0015)));
  }
  function onBlockedClick(event) {
    if (active && container.contains(event.target)) { event.stopPropagation(); event.preventDefault(); }
  }
  const host = container.parentElement;
  host.addEventListener("mousedown", onDown, true);
  host.addEventListener("touchstart", onDown, { capture: true, passive: false });
  host.addEventListener("wheel", onWheel, { capture: true, passive: false });
  host.addEventListener("dblclick", onBlockedClick, true);
  window.addEventListener("mousemove", onMove);
  window.addEventListener("touchmove", onMove, { passive: true });
  window.addEventListener("mouseup", onUp);
  window.addEventListener("touchend", onUp);
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && active) stop(); });

  // --- Path ------------------------------------------------------------------------------------
  async function loadPath(hex) {
    try {
      const response = await fetch(`${api}/aircraft/${hex}/track`);
      if (!response.ok) return;
      const data = await response.json();
      if (!active || active.hex !== hex) return;
      // [time, lon, lat, alt m, heading]
      active.path = (data.path ?? []).filter((row) => Number.isFinite(row[1]) && Number.isFinite(row[2]));
      renderHud();
    } catch { /* no history: the live samples still draw */ }
  }

  function points() {
    // Unix-time samples: OpenSky's path, then live reports, then the aircraft now.
    const list = [...(active.path ?? [])];
    const last = list.at(-1)?.[0] ?? 0;
    for (const sample of active.live) if (sample[0] > last + 2) list.push(sample);
    const [lon, lat, alt] = now();
    list.push([Date.now() / 1000, lon, lat, alt, active.plane.track]);
    // Keep longitudes continuous across the antimeridian.
    for (let i = 1; i < list.length; i++) {
      let l = list[i][1];
      while (l - list[i - 1][1] > 180) l -= 360;
      while (l - list[i - 1][1] < -180) l += 360;
      if (l !== list[i][1]) list[i] = [list[i][0], l, ...list[i].slice(2)];
    }
    return list;
  }

  // --- HUD content -----------------------------------------------------------------------------
  function verticalSpeed() {
    if (Number.isFinite(active.plane.vs)) return active.plane.vs;
    const path = active.path ?? [];
    if (path.length < 2) return null;
    const [a, b] = path.slice(-2);
    return b[0] > a[0] ? ((b[3] - a[3]) / FEET) / ((b[0] - a[0]) / 60) : null;
  }

  function renderHud() {
    if (!active) return;
    const [, , alt] = now();
    const set = (k, html) => { hud.querySelector(`[data-k="${k}"]`).innerHTML = html; };
    set("alt", active.plane.onGround ? "On ground" : `${Math.round(alt / FEET).toLocaleString()}<small>ft</small>`);
    set("gs", `${Math.round(active.plane.speed / KNOTS)}<small>kt</small>`);
    const vs = verticalSpeed();
    const vsNode = hud.querySelector('[data-k="vs"]');
    vsNode.className = vs > 150 ? "is-up" : vs < -150 ? "is-down" : "";
    set("vs", vs === null ? "—" : `${vs > 0 ? "+" : ""}${Math.round(vs).toLocaleString()}<small>ft/min</small>`);
    set("hdg", Number.isFinite(active.plane.track) ? `${Math.round(active.plane.track)}<small>°</small>` : "—");
    drawChart();
  }

  function drawChart() {
    const svg = hud.querySelector("svg");
    const axis = hud.querySelector(".flight-hud-axis");
    const list = points();
    if (list.length < 2) { svg.innerHTML = ""; axis.textContent = "Waiting for the flight's history…"; return; }
    const t0 = list[0][0], t1 = list.at(-1)[0];
    const top = Math.max(10000, ...list.map((row) => row[3] / FEET)) * 1.08;
    const x = (t) => ((t - t0) / Math.max(1, t1 - t0)) * 320;
    const y = (m) => 104 - ((m / FEET) / top) * 98;
    const line = list.map((row, i) => `${i ? "L" : "M"}${x(row[0]).toFixed(1)},${y(row[3]).toFixed(1)}`).join("");
    const grid = [0.25, 0.5, 0.75].map((f) => `<line x1="0" x2="320" y1="${(104 - f * 98).toFixed(1)}" y2="${(104 - f * 98).toFixed(1)}" />`).join("");
    svg.innerHTML = `<g class="grid">${grid}</g><path class="area" d="${line}L320,104L0,104Z"/><path class="line" d="${line}"/>`
      + `<circle cx="${x(t1).toFixed(1)}" cy="${y(list.at(-1)[3]).toFixed(1)}" r="3.5"/>`;
    const clock = (t) => new Date(t * 1000).toISOString().slice(11, 16);
    axis.innerHTML = `<span>${clock(t0)}</span><span>${clock(t0 + (t1 - t0) / 2)}</span><span>${clock(t1)} UTC</span>`
      + `<span class="flight-hud-peak">peak ${Math.round(Math.max(...list.map((row) => row[3])) / FEET).toLocaleString()} ft</span>`;
  }

  // --- Drawing ---------------------------------------------------------------------------------
  function compile(vs, fs, attributes) {
    const shader = (type, source) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const program = gl.createProgram();
    gl.attachShader(program, shader(gl.VERTEX_SHADER, vs));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    const loc = {};
    for (const name of attributes) loc[name] = gl.getAttribLocation(program, name);
    const uniforms = {};
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < count; i++) { const { name } = gl.getActiveUniform(program, i); uniforms[name] = gl.getUniformLocation(program, name); }
    return { program, loc, uniforms };
  }

  function setup() {
    programs = {
      model: compile(MODEL_VS, MODEL_FS, ["aPos", "aColor"]),
      trail: compile(TRAIL_VS, TRAIL_FS, ["aPos", "aPrev", "aNext", "aSide", "aAge"]),
      drop: compile(DROP_VS, DROP_FS, ["aPos", "aAge"]),
    };
    const data = airliner();
    model = { vao: gl.createVertexArray(), buffer: gl.createBuffer(), count: data.length / 6 };
    gl.bindVertexArray(model.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, model.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const { loc } = programs.model;
    gl.enableVertexAttribArray(loc.aPos); gl.vertexAttribPointer(loc.aPos, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(loc.aColor); gl.vertexAttribPointer(loc.aColor, 3, gl.FLOAT, false, 24, 12);
    gl.bindVertexArray(null);
    programs.trail.vao = gl.createVertexArray();
    programs.trail.buffer = gl.createBuffer();
    programs.drop.vao = gl.createVertexArray();
    programs.drop.buffer = gl.createBuffer();
    const bind = (program, layout, stride) => {
      gl.bindVertexArray(program.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, program.buffer);
      for (const [name, size, offset] of layout) {
        const l = program.loc[name];
        if (l < 0) continue;
        gl.enableVertexAttribArray(l);
        gl.vertexAttribPointer(l, size, gl.FLOAT, false, stride, offset);
      }
      gl.bindVertexArray(null);
    };
    bind(programs.trail, [["aPos", 3, 0], ["aPrev", 3, 12], ["aNext", 3, 24], ["aSide", 1, 36], ["aAge", 1, 40]], 44);
    bind(programs.drop, [["aPos", 3, 0], ["aAge", 1, 12]], 16);
  }

  const layer = {
    id: "flight-view-3d",
    type: "custom",
    renderingMode: "3d",
    onAdd(_map, context) {
      gl = context;
      try { setup(); } catch (error) { console.warn("Flight view drawing unavailable:", error); programs = null; }
    },
    render(_gl, args) {
      const d = args.defaultProjectionData;
      if (!active || !programs || !d?.fallbackMatrix || (d.projectionTransition ?? 0) > 0.01) return;
      const [lon, lat, alt] = now();
      // Local frame at the aircraft: x east, y north, z up, in meters (exact for Mercator).
      const s = 1 / (C * Math.cos(lat * RAD));
      const ox = mercX(lon), oy = mercY(lat);
      const local = multiply(d.fallbackMatrix, [s, 0, 0, 0, 0, -s, 0, 0, 0, 0, s, 0, ox, oy, 0, 1]);

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

      // Path ribbon and drop lines.
      const list = points();
      if (list.length >= 2) {
        const pos = list.map((row) => {
          const scale = Math.cos(lat * RAD) / Math.max(0.01, Math.cos(row[2] * RAD));
          return [(mercX(row[1]) - ox) / s, -(mercY(row[2]) - oy) / s, row[3] * scale];
        });
        const n = pos.length;
        const t0 = list[0][0], span = Math.max(1, list[n - 1][0] - t0);
        const ribbon = new Float32Array(n * 2 * 11);
        const drops = [];
        let o = 0;
        for (let i = 0; i < n; i++) {
          const prev = pos[Math.max(0, i - 1)], next = pos[Math.min(n - 1, i + 1)];
          const age = (list[i][0] - t0) / span;
          for (const side of [-1, 1]) {
            ribbon.set([...pos[i], ...prev, ...next, side, age], o);
            o += 11;
          }
          if (i % 3 === 0) drops.push(pos[i][0], pos[i][1], pos[i][2], age, pos[i][0], pos[i][1], 0, age);
        }
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(false);
        const drop = programs.drop;
        gl.useProgram(drop.program);
        gl.uniformMatrix4fv(drop.uniforms.uMatrix, false, new Float32Array(local));
        gl.uniform3f(drop.uniforms.uColor, 0.45, 0.9, 1);
        gl.bindVertexArray(drop.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, drop.buffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(drops), gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.LINES, 0, drops.length / 4);

        const trail = programs.trail;
        gl.useProgram(trail.program);
        gl.uniformMatrix4fv(trail.uniforms.uMatrix, false, new Float32Array(local));
        const canvas = map.getCanvas();
        gl.uniform2f(trail.uniforms.uViewport, canvas.width / 2, canvas.height / 2);
        gl.uniform1f(trail.uniforms.uWidth, 7 * (devicePixelRatio || 1));
        gl.uniform3f(trail.uniforms.uColor, 0.36, 0.88, 1);
        gl.bindVertexArray(trail.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, trail.buffer);
        gl.bufferData(gl.ARRAY_BUFFER, ribbon, gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, n * 2);
      }

      // The aircraft: turned to its track, pitched by its climb, never smaller than ~40 px across.
      const track = (Number.isFinite(active.plane.track) ? active.plane.track : 0) * RAD;
      const vs = verticalSpeed() ?? 0;
      const pitch = Math.atan2((vs * FEET) / 60, Math.max(40, active.plane.speed));
      const zoom = map.getZoom();
      const metersPerPixel = (C * Math.cos(lat * RAD)) / (512 * 2 ** zoom);
      const size = Math.max(1, (metersPerPixel * 48) / 52);
      const ct = Math.cos(-track), st = Math.sin(-track), cp = Math.cos(pitch), sp = Math.sin(pitch);
      // Rz(-track) · Rx(pitch) · scale, then lift to the flight altitude.
      const modelEnu = new Float64Array([
        ct * size, st * size, 0, 0,
        -st * cp * size, ct * cp * size, sp * size, 0,
        st * sp * size, -ct * sp * size, cp * size, 0,
        0, 0, alt, 1,
      ]);
      const placement = multiply(local, modelEnu);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(true);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      const m = programs.model;
      gl.useProgram(m.program);
      gl.uniformMatrix4fv(m.uniforms.uMatrix, false, new Float32Array(placement));
      gl.uniformMatrix4fv(m.uniforms.uModel, false, new Float32Array(modelEnu));
      gl.uniform3f(m.uniforms.uSun, 0.34, -0.42, 0.84);
      gl.bindVertexArray(model.vao);
      gl.drawArrays(gl.TRIANGLES, 0, model.count);
      gl.bindVertexArray(null);
      gl.disable(gl.DEPTH_TEST);
    },
  };

  function ensureLayer() {
    if (!map.getLayer(layer.id)) map.addLayer(layer);
    else map.moveLayer(layer.id);
  }

  // --- Public ----------------------------------------------------------------------------------
  function start(feature) {
    const hex = String(feature.properties["ICAO address"] ?? "").toLowerCase();
    if (!/^[0-9a-f]{6}$/.test(hex)) { say("This aircraft has no ICAO address, so its flight cannot be followed."); return false; }
    if (!active) {
      saved = { maxPitch: map.getMaxPitch(), clamped: map.getCenterClampedToGround?.() ?? true };
      map.setMaxPitch(85);
      map.setCenterClampedToGround?.(false);
    }
    const p = feature.properties;
    active = { hex, feature, plane: planeFrom(feature), path: null, live: [], correction: null };
    active.live.push([Date.now() / 1000, active.plane.lon, active.plane.lat, active.plane.alt, active.plane.track]);
    cam.heading = null;
    cam.orbit = 0;
    hud.querySelector(".flight-hud-title").textContent = String(p.title ?? hex.toUpperCase()).trim();
    const from = p._from_code || String(p.From ?? "").split(" · ")[0];
    const to = p._to_code || String(p.To ?? "").split(" · ")[0];
    hud.querySelector(".flight-hud-route").innerHTML = from && to
      ? `<b>${from}</b><span aria-hidden="true">→</span><b>${to}</b><small>${[p.Type, p.Registration].filter(Boolean).join(" · ")}</small>`
      : `<small>${[p.Type, p.Registration, p.subtitle].filter(Boolean).join(" · ") || "Route unknown"}</small>`;
    hud.hidden = false;
    document.body.classList.add("is-flight-view");
    ensureLayer();
    loadPath(hex);
    renderHud();
    frame = 0;
    requestAnimationFrame(loop);
    return true;
  }

  function update(feature) {
    if (!active) return;
    const t = performance.now();
    const before = now();
    active.feature = feature;
    active.plane = planeFrom(feature);
    const after = rawNow(active.plane, t);
    const jump = Math.hypot((before[0] - after[0]) * Math.cos(after[1] * RAD), before[1] - after[1]) * 111000;
    // Ease small jumps away; a long gap (or a bad report) just moves there.
    active.correction = jump < 3000 ? { at: t, dlon: before[0] - after[0], dlat: before[1] - after[1], dalt: before[2] - after[2] } : null;
    active.live.push([Date.now() / 1000, active.plane.lon, active.plane.lat, active.plane.alt, active.plane.track]);
    if (active.live.length > 2000) active.live.shift();
  }

  function stop() {
    if (!active) return;
    active = null;
    hud.hidden = true;
    document.body.classList.remove("is-flight-view");
    if (saved) {
      map.setCenterClampedToGround?.(saved.clamped);
      map.setMaxPitch(saved.maxPitch);
      saved = null;
    }
    map.easeTo({ pitch: Math.min(60, map.getPitch()), zoom: Math.min(map.getZoom(), 11), duration: 900 });
    document.dispatchEvent(new CustomEvent("flightview:stop"));
  }

  return { start, update, stop, get active() { return Boolean(active); }, get hex() { return active?.hex ?? null; } };
}
