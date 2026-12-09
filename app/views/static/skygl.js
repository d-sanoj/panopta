// GPU renderer for the 3D sky: aircraft, their route bows and comet tails, airport glows and
// satellite glints, drawn in MapLibre's own WebGL context through a custom layer.
//
// The CPU builds vertex buffers only when data, the look or the filter changes. Every frame the
// shaders move each object (aircraft along their track or route, satellites between two orbit
// predictions), project it with the map's globe or Mercator matrix, hide what is behind the Earth
// and animate the flowing light, so thousands of aircraft cost almost nothing per frame.

const R = 6371008.8;
const FEET = 0.3048;

const COMMON = `
precision highp float;
const float PI = 3.141592653589793;
const float RAD = PI / 180.0;
const float R = 6371008.8;
const float CIRCUMFERENCE = 40075016.686;
uniform mat4 uMain;
uniform mat4 uFallback;
uniform float uT;        // 0 = flat (Mercator) map, 1 = globe
uniform vec3 uEye;       // camera position in globe space, for hiding what is behind the Earth
uniform float uNow;      // seconds since the aircraft data arrived (capped at 180 by each use)
uniform float uWall;     // seconds since the satellite base time
uniform float uZoom;
uniform float uLook;     // 0 = motion graphics, 1 = true scale
uniform float uAirScale; // height exaggeration in true scale
uniform float uNear;     // 0 zoomed out .. 1 zoomed in to a region: real heights and real positions

vec3 unitv(vec2 ll) {
  float cl = cos(ll.y * RAD);
  return vec3(sin(ll.x * RAD) * cl, sin(ll.y * RAD), cos(ll.x * RAD) * cl);
}
vec2 lonlat(vec3 v) {
  return vec2(atan(v.x, v.z) / RAD, atan(v.y, length(v.xz)) / RAD);
}
vec3 slerpv(vec3 a, vec3 b, float f) {
  float d = clamp(dot(a, b), -1.0, 1.0);
  float w = acos(d);
  if (w < 1e-6) return a;
  float s = sin(w);
  return a * (sin((1.0 - f) * w) / s) + b * (sin(f * w) / s);
}
// Point reached from ll going 'meters' along 'bearing' degrees.
vec2 travel(vec2 ll, float bearing, float meters) {
  float d = meters / R;
  float p1 = ll.y * RAD;
  float b = bearing * RAD;
  float p2 = asin(sin(p1) * cos(d) + cos(p1) * sin(d) * cos(b));
  float l2 = ll.x * RAD + atan(sin(b) * sin(d) * cos(p1), cos(d) - sin(p1) * sin(p2));
  return vec2(mod(l2 / RAD + 540.0, 360.0) - 180.0, p2 / RAD);
}
float arcKm(vec2 a, vec2 b) {
  return acos(clamp(dot(unitv(a), unitv(b)), -1.0, 1.0)) * R / 1000.0;
}
// Clip position of a lon/lat at an altitude; 'shown' is 0 when the Earth hides it.
vec4 place(vec2 ll, float alt, out float shown) {
  shown = 1.0;
  vec3 g = unitv(ll) * (1.0 + alt / R);
  vec4 globe = uMain * vec4(g, 1.0);
  if (uT > 0.0) {
    vec3 d = g - uEye;
    float a = dot(d, d);
    float b = 2.0 * dot(uEye, d);
    float c = dot(uEye, uEye) - 0.9995 * 0.9995;
    float disc = b * b - 4.0 * a * c;
    if (disc > 0.0) {
      float hit = (-b - sqrt(disc)) / (2.0 * a);
      if (hit > 0.0 && hit < 1.0) shown = 0.0;
    }
    if (uT >= 1.0) return globe;
  }
  float lat = clamp(ll.y, -85.05, 85.05);
  vec3 m = vec3((ll.x + 180.0) / 360.0,
    (180.0 - log(tan(PI / 4.0 + lat * RAD / 2.0)) / RAD) / 360.0,
    alt / (CIRCUMFERENCE * max(0.01, cos(lat * RAD))));
  vec4 plane = uFallback * vec4(m, 1.0);
  return mix(plane, globe, uT);
}
float easeOut(float x) { return 1.0 - (1.0 - x) * (1.0 - x); }
float bowPeak(float totalKm) { return 1000.0 * min(1600.0, 40.0 + 0.16 * totalKm); }
`;

// Per-aircraft data shared by every aircraft program. aRoute = origin lon/lat, destination lon/lat;
// aMove = track, speed m/s, altitude m, routed (1/0); aProgress = fraction at load, fraction per second, total km.
const AIR = `
in vec2 aPos;
in vec4 aMove;
in vec4 aRoute;
in vec3 aProgress;
in vec4 aColor;
in float aT0;       // when this aircraft's data arrived, in uNow seconds
float elapsed() { return min(180.0, max(0.0, uNow - aT0)); }
float routeFraction() { return clamp(aProgress.x + aProgress.y * elapsed(), 0.0, 1.0); }
// Where the aircraft is now and the height it is drawn at.
vec3 aircraftNow() {
  float seconds = elapsed();
  vec2 ll = aPos;
  if (aMove.y > 0.0 && aMove.x >= 0.0) ll = travel(aPos, aMove.x, aMove.y * seconds);
  // Zoomed in, every aircraft is where it really is, at its real height, so it stays in view.
  float alt = aMove.z * mix(uLook < 0.5 ? 25.0 : uAirScale, 1.0, uNear);
  if (aMove.w > 0.5 && uLook < 0.5 && uNear < 1.0) {
    float f = routeFraction();
    vec3 bow = vec3(lonlat(slerpv(unitv(aRoute.xy), unitv(aRoute.zw), f)), bowPeak(aProgress.z) * sin(PI * f));
    return uNear <= 0.0 ? bow : mix(bow, vec3(ll, alt), uNear);
  }
  return vec3(ll, alt);
}
`;

const GLINT_VS = `#version 300 es
${COMMON}
${AIR}
uniform float uSize;
uniform float uRatio;
out vec4 vColor;
out float vShown;
out float vAngle;
void main() {
  vec3 now = aircraftNow();
  gl_Position = place(now.xy, now.z, vShown);
  vColor = aColor;
  vAngle = 0.0;
  if (uLook > 0.5) {
    // Screen heading, from a point a little way ahead on the track.
    float ignored;
    vec2 ahead = travel(now.xy, aMove.x, 20000.0 / pow(2.0, max(0.0, uZoom - 3.0)));
    vec4 next = place(ahead, now.z, ignored);
    vec2 a = gl_Position.xy / gl_Position.w;
    vec2 b = next.xy / next.w;
    vAngle = atan(b.y - a.y, b.x - a.x);
  }
  gl_PointSize = uSize * uRatio;
}`;

const GLINT_FS = `#version 300 es
precision highp float;
in vec4 vColor;
in float vShown;
in float vAngle;
uniform float uLook;
uniform float uAlpha;
out vec4 color;
void main() {
  if (vShown < 0.5) discard;
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  p.y = -p.y;
  if (uLook > 0.5) {
    // A small arrowhead turned to the aircraft's heading.
    float c = cos(-vAngle), s = sin(-vAngle);
    vec2 q = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
    bool inside = q.x < 0.95 && q.x > -0.75 && abs(q.y) < (0.95 - q.x) * 0.45 && !(q.x < -0.3 && abs(q.y) < (q.x + 0.75) * 0.9);
    if (!inside) discard;
    color = vec4(vColor.rgb, 1.0);
    return;
  }
  // Hot white core in a colored halo, like the canvas sprite it replaces.
  float r = length(p);
  if (r > 1.0) discard;
  vec4 core = vec4(1.0, 1.0, 1.0, 1.0);
  vec4 c;
  if (r < 0.08) c = mix(core, vec4(1.0, 1.0, 1.0, 0.9), r / 0.08);
  else if (r < 0.22) c = mix(vec4(1.0, 1.0, 1.0, 0.9), vec4(vColor.rgb, 0.9), (r - 0.08) / 0.14);
  else if (r < 0.5) c = mix(vec4(vColor.rgb, 0.9), vec4(vColor.rgb, 0.0), (r - 0.22) / 0.28);
  else discard;
  color = vec4(c.rgb, c.a * uAlpha);
}`;

// Comet tails: three segments behind each aircraft (k = 0..3 along the tail), fading away.
const TAIL_VS = `#version 300 es
${COMMON}
${AIR}
in float aK;
uniform float uTailKm;
out float vShown;
out float vFade;
out vec3 vColor;
void main() {
  vec3 now = aircraftNow();
  vec2 ll = now.xy;
  float alt = now.z;
  float back = uTailKm * aK / 3.0;
  if (aMove.w > 0.5 && uLook < 0.5 && uNear < 0.5) {
    float f = max(0.0, routeFraction() - back / max(1.0, aProgress.z));
    ll = lonlat(slerpv(unitv(aRoute.xy), unitv(aRoute.zw), f));
    alt = bowPeak(aProgress.z) * sin(PI * f);
  } else if (aMove.x >= 0.0) {
    ll = travel(now.xy, aMove.x + 180.0, back * 1000.0);
  }
  gl_Position = place(ll, alt, vShown);
  vFade = aK / 3.0;
  vColor = aColor.rgb;
}`;

const TAIL_FS = `#version 300 es
precision highp float;
in float vShown;
in float vFade;
in vec3 vColor;
uniform float uAlpha;
out vec4 color;
void main() {
  if (vShown < 0.5) discard;
  color = vec4(vColor, (0.55 - 0.48 * vFade) * uAlpha);
}`;

// Route bows (motion graphics) or climb-cruise-descent profiles (true scale), one instance per
// routed aircraft. aF is where this vertex sits along the route, 0 at the origin and 1 at the destination.
const ARC_VS = `#version 300 es
${COMMON}
${AIR}
in float aF;
uniform float uClimbKm;
out float vShown;
out float vAhead;   // 1 on the part still to fly
out float vNear;    // 0 at the origin .. 1 at the aircraft, on the flown part
out float vKm;      // distance along the route
void main() {
  float f = aF;
  float total = max(1.0, aProgress.z);
  vec2 ll = lonlat(slerpv(unitv(aRoute.xy), unitv(aRoute.zw), f));
  float d = f * total;
  float profile = easeOut(min(1.0, d / min(uClimbKm, total))) * easeOut(min(1.0, (total - d) / min(uClimbKm, total)));
  float alt = mix(uLook < 0.5 ? bowPeak(total) * sin(PI * f) : aMove.z * uAirScale * profile, aMove.z * profile, uNear);
  gl_Position = place(ll, alt, vShown);
  float here = routeFraction();
  vAhead = f > here ? 1.0 : 0.0;
  vNear = here > 0.0 ? clamp(f / here, 0.0, 1.0) : 1.0;
  vKm = d;
}`;

const ARC_FS = `#version 300 es
precision highp float;
in float vShown;
in float vAhead;
in float vNear;
in float vKm;
uniform float uLook;
uniform float uNowReal;
uniform float uKmPerPixel;
uniform float uAlpha;
out vec4 color;
void main() {
  if (vShown < 0.5) discard;
  if (uLook < 0.5) {
    if (vAhead > 0.5) {
      // Faint line with light flowing toward the destination.
      // 1.2 px of light every 12.2 px, moving 12 px a second.
      float period = 12.2 * uKmPerPixel;
      float phase = fract((vKm - uNowReal * 12.0 * uKmPerPixel) / period);
      float dash = phase < 0.1 ? 0.6 : 0.06;
      color = vec4(1.0, 0.92, 0.75, dash * uAlpha);
    } else {
      // Flown leg brightens toward the aircraft.
      float a = vNear < 0.33 ? 0.06 : vNear < 0.66 ? 0.16 : 0.4;
      color = vec4(1.0, 0.84, 0.55, a * uAlpha);
    }
  } else {
    if (vAhead > 0.5) {
      float phase = fract(vKm / (7.0 * uKmPerPixel));
      if (phase > 3.0 / 7.0) discard;
      color = vec4(1.0, 0.89, 0.67, 0.2 * uAlpha);
    } else {
      color = vec4(1.0, 0.81, 0.47, 0.5 * uAlpha);
    }
  }
}`;

// Thin lines from an aircraft down to the ground (true scale, zoomed in).
const TETHER_VS = `#version 300 es
${COMMON}
${AIR}
in float aK;
out float vShown;
void main() {
  vec3 now = aircraftNow();
  gl_Position = place(now.xy, aK > 0.5 ? 0.0 : now.z, vShown);
}`;

const TETHER_FS = `#version 300 es
precision highp float;
in float vShown;
out vec4 color;
void main() {
  if (vShown < 0.5) discard;
  color = vec4(0.86, 0.94, 1.0, 0.28);
}`;

// Airports glow like city lights, brighter for busier hubs.
const HUB_VS = `#version 300 es
${COMMON}
in vec3 aHub; // lon, lat, size in CSS pixels
uniform float uRatio;
out float vShown;
void main() {
  gl_Position = place(aHub.xy, 0.0, vShown);
  gl_PointSize = aHub.z * uRatio;
}`;

const HUB_FS = `#version 300 es
precision highp float;
in float vShown;
uniform float uAlpha;
out vec4 color;
void main() {
  if (vShown < 0.5) discard;
  float r = length(gl_PointCoord * 2.0 - 1.0);
  if (r > 1.0) discard;
  vec4 c = r < 0.18 ? mix(vec4(1.0, 0.965, 0.86, 0.9), vec4(1.0, 0.78, 0.41, 0.9), r / 0.18)
                    : mix(vec4(1.0, 0.78, 0.41, 0.9), vec4(1.0, 0.78, 0.41, 0.0), (r - 0.18) / 0.82);
  color = vec4(c.rgb, c.a * 0.7 * uAlpha);
}`;

// Satellites: between two orbit predictions. aOrbit = start lon/lat, end lon/lat;
// aTiming = start time (s), span (s), altitude m, end altitude m; aLook = size, phase, tail (0..3 or -1 for a glint).
const SAT_VS = `#version 300 es
${COMMON}
in vec4 aOrbit;
in vec4 aTiming;
in vec3 aLook;
in vec4 aColor;
in float aK;
uniform float uRatio;
uniform float uTailSeconds;
out vec4 vColor;
out float vShown;
out float vFade;
out float vSparkle;
vec3 satAt(float seconds) {
  float f = clamp((seconds - aTiming.x) / max(1.0, aTiming.y), -1.0, 4.0);
  vec2 ll = lonlat(slerpv(unitv(aOrbit.xy), unitv(aOrbit.zw), f));
  return vec3(ll, aTiming.z + (aTiming.w - aTiming.z) * f);
}
void main() {
  float back = uTailSeconds * aK / 3.0;
  vec3 at = satAt(uWall - back);
  gl_Position = place(at.xy, at.z, vShown);
  vColor = aColor;
  vFade = aK / 3.0;
  vSparkle = 0.65 + 0.35 * sin(uWall * 4.0 + aLook.y);
  float size = max(1.2, (uZoom < 3.0 ? 3.0 : 4.5) + min(4.0, log2(1.0 + max(1.0, aLook.x))));
  gl_PointSize = (uLook < 0.5 ? size : (uZoom < 3.0 ? 1.6 : 2.4)) * uRatio;
}`;

const SAT_GLINT_FS = `#version 300 es
precision highp float;
in vec4 vColor;
in float vShown;
in float vSparkle;
uniform float uLook;
uniform float uAlpha;
out vec4 color;
void main() {
  if (vShown < 0.5) discard;
  if (uLook > 0.5) { color = vec4(vColor.rgb, 1.0); return; }
  float r = length(gl_PointCoord * 2.0 - 1.0);
  if (r > 1.0) discard;
  vec4 c;
  if (r < 0.08) c = vec4(1.0, 1.0, 1.0, 1.0);
  else if (r < 0.22) c = mix(vec4(1.0, 1.0, 1.0, 0.9), vec4(vColor.rgb, 0.9), (r - 0.08) / 0.14);
  else if (r < 0.5) c = mix(vec4(vColor.rgb, 0.9), vec4(vColor.rgb, 0.0), (r - 0.22) / 0.28);
  else discard;
  color = vec4(c.rgb, c.a * uAlpha * vSparkle);
}`;

const SAT_TAIL_FS = `#version 300 es
precision highp float;
in vec4 vColor;
in float vShown;
in float vFade;
uniform float uAlpha;
out vec4 color;
void main() {
  if (vShown < 0.5) discard;
  color = vec4(vColor.rgb, (0.55 - 0.48 * vFade) * uAlpha);
}`;

// 0 at zoom 7.5 or less, 1 at zoom 10 or more: how far the sky has eased from the overview look to real heights.
export function nearness(zoom) {
  const x = Math.max(0, Math.min(1, (zoom - 7.5) / 2.5));
  return x * x * (3 - 2 * x);
}

function hexColor(hex) {
  const value = Number.parseInt(String(hex).replace("#", "").slice(0, 6), 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

function unitJs([lon, lat]) {
  const rad = Math.PI / 180;
  const cl = Math.cos(lat * rad);
  return [Math.sin(lon * rad) * cl, Math.sin(lat * rad), Math.cos(lon * rad) * cl];
}

function slerpLonLat(a, b, f) {
  const ua = unitJs(a), ub = unitJs(b);
  const omega = Math.acos(Math.max(-1, Math.min(1, ua[0] * ub[0] + ua[1] * ub[1] + ua[2] * ub[2])));
  if (omega < 1e-9) return a;
  const s = Math.sin(omega), wa = Math.sin((1 - f) * omega) / s, wb = Math.sin(f * omega) / s;
  const v = [ua[0] * wa + ub[0] * wb, ua[1] * wa + ub[1] * wb, ua[2] * wa + ub[2] * wb];
  return [Math.atan2(v[0], v[2]) * 180 / Math.PI, Math.atan2(v[1], Math.hypot(v[0], v[2])) * 180 / Math.PI];
}

function travelJs(lon, lat, bearing, meters) {
  const rad = Math.PI / 180;
  const d = meters / R, p1 = lat * rad, b = bearing * rad;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = lon * rad + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [((l2 / rad + 540) % 360) - 180, p2 / rad];
}

function arcKmJs(a, b) {
  const rad = Math.PI / 180;
  const s = Math.sin(((b[1] - a[1]) * rad) / 2) ** 2
    + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(((b[0] - a[0]) * rad) / 2) ** 2;
  return (2 * R * Math.asin(Math.min(1, Math.sqrt(s)))) / 1000;
}

const ARC_SEGMENTS = 48;

function invert(m) {
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m;
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return null;
  const k = 1 / det;
  return [
    (a11 * b11 - a12 * b10 + a13 * b09) * k, (a02 * b10 - a01 * b11 - a03 * b09) * k,
    (a31 * b05 - a32 * b04 + a33 * b03) * k, (a22 * b04 - a21 * b05 - a23 * b03) * k,
    (a12 * b08 - a10 * b11 - a13 * b07) * k, (a00 * b11 - a02 * b08 + a03 * b07) * k,
    (a32 * b02 - a30 * b05 - a33 * b01) * k, (a20 * b05 - a22 * b02 + a23 * b01) * k,
    (a10 * b10 - a11 * b08 + a13 * b06) * k, (a01 * b08 - a00 * b10 - a03 * b06) * k,
    (a30 * b04 - a31 * b02 + a33 * b00) * k, (a21 * b02 - a20 * b04 - a23 * b00) * k,
    (a11 * b07 - a10 * b09 - a12 * b06) * k, (a00 * b09 - a01 * b07 + a02 * b06) * k,
    (a31 * b01 - a30 * b03 - a32 * b00) * k, (a20 * b03 - a21 * b01 + a22 * b00) * k,
  ];
}

export function createSkyRenderer(map) {
  let gl = null;
  let programs = null;
  let air = { count: 0, routed: 0 };
  let sats = { count: 0 };
  let hubs = { count: 0 };
  let state = { look: "motion", airScale: 1, enabled: true, satellites: true };
  let airBase = performance.now();
  let wallBase = Date.now();
  const buffers = {};

  function compile(vsSource, fsSource) {
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vsSource], [gl.FRAGMENT_SHADER, fsSource]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    const uniforms = {};
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < count; i++) {
      const name = gl.getActiveUniform(program, i).name;
      uniforms[name] = gl.getUniformLocation(program, name);
    }
    const attributes = {};
    const attributeCount = gl.getProgramParameter(program, gl.ACTIVE_ATTRIBUTES);
    for (let i = 0; i < attributeCount; i++) {
      const name = gl.getActiveAttrib(program, i).name;
      attributes[name] = gl.getAttribLocation(program, name);
    }
    return { program, uniforms, attributes, vao: null };
  }

  function buffer(name, data) {
    buffers[name] ??= gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers[name]);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  }

  // Binds instance attributes (stride in floats; each [name, size, offset]) and an optional per-vertex attribute.
  function bindVao(program, instanceBuffer, stride, layout, vertexBuffer, vertexAttribute) {
    program.vao ??= gl.createVertexArray();
    gl.bindVertexArray(program.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers[instanceBuffer]);
    for (const [name, size, offset] of layout) {
      const location = program.attributes[name];
      if (location === undefined || location < 0) continue;
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride * 4, offset * 4);
      gl.vertexAttribDivisor(location, vertexBuffer ? 1 : 0);
    }
    if (vertexBuffer) {
      const location = program.attributes[vertexAttribute];
      gl.bindBuffer(gl.ARRAY_BUFFER, buffers[vertexBuffer]);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 1, gl.FLOAT, false, 4, 0);
      gl.vertexAttribDivisor(location, 0);
    }
    gl.bindVertexArray(null);
  }

  const AIR_STRIDE = 19; // pos 2, move 4, route 4, progress 3, color 4, pad 2
  const AIR_LAYOUT = [["aPos", 2, 0], ["aMove", 4, 2], ["aRoute", 4, 6], ["aProgress", 3, 10], ["aColor", 4, 13], ["aT0", 1, 17]];
  const SAT_STRIDE = 16;
  const SAT_LAYOUT = [["aOrbit", 4, 0], ["aTiming", 4, 4], ["aLook", 3, 8], ["aColor", 4, 11]];
  let pending = null;

  function setup() {
    programs = {
      glint: compile(GLINT_VS, GLINT_FS),
      tail: compile(TAIL_VS, TAIL_FS),
      arc: compile(ARC_VS, ARC_FS),
      tether: compile(TETHER_VS, TETHER_FS),
      hub: compile(HUB_VS, HUB_FS),
      satGlint: compile(SAT_VS, SAT_GLINT_FS),
      satTail: compile(SAT_VS, SAT_TAIL_FS),
    };
    buffer("tailK", new Float32Array([0, 1, 1, 2, 2, 3]));
    buffer("tetherK", new Float32Array([0, 1]));
    const arcF = new Float32Array(ARC_SEGMENTS * 2);
    for (let i = 0; i < ARC_SEGMENTS; i++) { arcF[i * 2] = i / ARC_SEGMENTS; arcF[i * 2 + 1] = (i + 1) / ARC_SEGMENTS; }
    buffer("arcF", arcF);
  }

  /**
   * Replace what is drawn. `aircraft`: [{ lon, lat, altMeters, speed (m/s), track, origin, destination, color, selected }];
   * `satellites`: [{ start:[lon,lat], end:[lon,lat], t0 (ms), span (ms), alt, endAlt, size, color }].
   */
  function setData(aircraft, satellites, options) {
    pending = { aircraft, satellites, options };
    map.triggerRepaint();
  }

  function upload({ aircraft, satellites, options }) {
    state = { ...state, ...options };
    airBase = performance.now();
    wallBase = Date.now();
    // Routed aircraft first, so the arc program can draw just those instances.
    const sorted = [...aircraft].sort((a, b) => Number(Boolean(b.origin)) - Number(Boolean(a.origin)));
    const data = new Float32Array(sorted.length * AIR_STRIDE);
    const hubCounts = new Map();
    let routed = 0;
    sorted.forEach((plane, i) => {
      const o = i * AIR_STRIDE;
      const color = hexColor(plane.origin ? "#ffc56b" : plane.color);
      data[o] = plane.lon; data[o + 1] = plane.lat;
      data[o + 2] = Number.isFinite(plane.track) ? plane.track : -1;
      data[o + 3] = plane.speed || 0;
      data[o + 4] = plane.alt || 0;
      data[o + 13] = color[0]; data[o + 14] = color[1]; data[o + 15] = color[2]; data[o + 16] = plane.selected ? 1 : 0;
      data[o + 17] = ((plane.t0 ?? airBase) - airBase) / 1000;
      if (plane.origin && plane.destination) {
        routed++;
        const flown = arcKmJs(plane.origin, [plane.lon, plane.lat]);
        const ahead = arcKmJs([plane.lon, plane.lat], plane.destination);
        const total = Math.max(1, arcKmJs(plane.origin, plane.destination));
        data[o + 5] = 1;
        data[o + 6] = plane.origin[0]; data[o + 7] = plane.origin[1];
        data[o + 8] = plane.destination[0]; data[o + 9] = plane.destination[1];
        data[o + 10] = Math.min(1, flown / Math.max(1, flown + ahead));
        data[o + 11] = (plane.speed || 0) / (total * 1000);
        data[o + 12] = total;
        for (const end of [plane.origin, plane.destination]) {
          const key = `${end[0].toFixed(3)},${end[1].toFixed(3)}`;
          const hub = hubCounts.get(key);
          if (hub) hub[2]++; else hubCounts.set(key, [end[0], end[1], 1]);
        }
      }
    });
    buffer("air", data);
    air = { count: sorted.length, routed };
    const hubData = new Float32Array(hubCounts.size * 3);
    let h = 0;
    for (const [lon, lat, count] of hubCounts.values()) {
      hubData[h++] = lon; hubData[h++] = lat; hubData[h++] = 3 + 2.2 * Math.log2(count + 1);
    }
    buffer("hubs", hubData);
    hubs = { count: hubCounts.size };

    const satData = new Float32Array(satellites.length * SAT_STRIDE);
    satellites.forEach((sat, i) => {
      const o = i * SAT_STRIDE;
      const color = hexColor(sat.color);
      const start = sat.start ?? [sat.lon, sat.lat];
      const end = sat.end ?? start;
      satData[o] = start[0]; satData[o + 1] = start[1]; satData[o + 2] = end[0]; satData[o + 3] = end[1];
      satData[o + 4] = ((sat.t0 ?? wallBase) - wallBase) / 1000;
      satData[o + 5] = (sat.span ?? 1000) / 1000;
      satData[o + 6] = sat.alt; satData[o + 7] = sat.endAlt ?? sat.alt;
      satData[o + 8] = sat.size || 1; satData[o + 9] = Math.random() * Math.PI * 2;
      satData[o + 11] = color[0]; satData[o + 12] = color[1]; satData[o + 13] = color[2]; satData[o + 14] = 1;
    });
    buffer("sats", satData);
    sats = { count: satellites.length };

    bindVao(programs.glint, "air", AIR_STRIDE, AIR_LAYOUT);
    bindVao(programs.tail, "air", AIR_STRIDE, AIR_LAYOUT, "tailK", "aK");
    bindVao(programs.arc, "air", AIR_STRIDE, AIR_LAYOUT, "arcF", "aF");
    bindVao(programs.tether, "air", AIR_STRIDE, AIR_LAYOUT, "tetherK", "aK");
    bindVao(programs.hub, "hubs", 3, [["aHub", 3, 0]]);
    bindVao(programs.satGlint, "sats", SAT_STRIDE, SAT_LAYOUT);
    bindVao(programs.satTail, "sats", SAT_STRIDE, SAT_LAYOUT, "tailK", "aK");
  }

  function uniforms(program, camera, extra) {
    const u = program.uniforms;
    gl.useProgram(program.program);
    const set = (name, setter) => { if (u[name]) setter(u[name]); };
    set("uMain", (l) => gl.uniformMatrix4fv(l, false, camera.main));
    set("uFallback", (l) => gl.uniformMatrix4fv(l, false, camera.fallback));
    set("uT", (l) => gl.uniform1f(l, camera.t));
    set("uEye", (l) => gl.uniform3fv(l, camera.eye ?? [0, 0, 10]));
    set("uNow", (l) => gl.uniform1f(l, (performance.now() - airBase) / 1000));
    set("uWall", (l) => gl.uniform1f(l, (Date.now() - wallBase) / 1000));
    set("uZoom", (l) => gl.uniform1f(l, camera.zoom));
    set("uLook", (l) => gl.uniform1f(l, state.look === "true" ? 1 : 0));
    set("uAirScale", (l) => gl.uniform1f(l, state.airScale));
    set("uNear", (l) => gl.uniform1f(l, nearness(camera.zoom)));
    for (const [name, value] of Object.entries(extra)) {
      if (u[name]) gl.uniform1f(u[name], value);
    }
  }

  function draw(program, mode, first, count, instances) {
    gl.bindVertexArray(program.vao);
    if (instances === undefined) gl.drawArrays(mode, first, count);
    else gl.drawArraysInstanced(mode, first, count, instances);
  }

  const layer = {
    id: "sky-gl",
    type: "custom",
    renderingMode: "3d",
    onAdd(_map, context) {
      gl = context;
      if (!(gl instanceof WebGL2RenderingContext)) throw new Error("The 3D sky needs WebGL 2.");
      setup();
    },
    render(_gl, args) {
      if (pending) { upload(pending); pending = null; }
      if (!state.enabled || (!air.count && !sats.count)) return;
      const d = args.defaultProjectionData;
      const camera = layer.camera(d);
      if (!camera) return;
      const ratio = devicePixelRatio || 1;
      const zoom = map.getZoom();
      const lat = map.getCenter().lat;
      const kmPerPixel = (40075.016686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);
      const motion = state.look !== "true";
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      // Light adds up, as on a broadcast flight map.
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      // Thousands of overlapping bows add up to white; fade each one by how many share the view.
      const density = Math.min(1, Math.max(0.14, (500 / Math.max(1, air.routed)) * 2 ** Math.max(0, zoom - 3)));
      if (air.routed) {
        uniforms(programs.arc, camera, { uNowReal: (performance.now() / 1000) % 3600, uKmPerPixel: kmPerPixel, uAlpha: density, uClimbKm: 250 });
        draw(programs.arc, gl.LINES, 0, ARC_SEGMENTS * 2, air.routed);
      }
      if (motion && hubs.count) {
        uniforms(programs.hub, camera, { uRatio: ratio, uAlpha: 1 });
        draw(programs.hub, gl.POINTS, 0, hubs.count);
      }
      if (air.count) {
        if (motion) {
          uniforms(programs.tail, camera, { uTailKm: Math.max(3, Math.min(900, 900 / 2 ** (zoom - 2))), uAlpha: 1 });
          draw(programs.tail, gl.LINES, 0, 6, air.count);
        } else if (zoom >= 4) {
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
          uniforms(programs.tether, camera, {});
          draw(programs.tether, gl.LINES, 0, 2, air.count);
        }
        if (!motion) gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        const size = motion ? (zoom < 3 ? 4.5 : zoom < 5 ? 6.5 : 10) : (zoom < 3 ? 6.4 : zoom < 6 ? 8.4 : 11);
        uniforms(programs.glint, camera, { uSize: size, uRatio: ratio, uAlpha: Math.max(0.55, Math.min(1, 3000 / air.count)) });
        draw(programs.glint, gl.POINTS, 0, air.count);
      }
      if (sats.count && state.satellites) {
        gl.blendFunc(gl.SRC_ALPHA, motion ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
        const alpha = Math.max(0.3, Math.min(1, 2500 / sats.count));
        if (motion) {
          uniforms(programs.satTail, camera, { uTailSeconds: 240, uRatio: ratio, uAlpha: 1 });
          draw(programs.satTail, gl.LINES, 0, 6, sats.count);
        }
        uniforms(programs.satGlint, camera, { uTailSeconds: 0, uRatio: ratio, uAlpha: alpha });
        gl.bindVertexArray(programs.satGlint.vao);
        // A glint is the tail's k = 0 point; this program has no per-vertex k, so set it to 0.
        const k = programs.satGlint.attributes.aK;
        if (k !== undefined && k >= 0) { gl.disableVertexAttribArray(k); gl.vertexAttrib1f(k, 0); }
        gl.drawArrays(gl.POINTS, 0, sats.count);
      }
      gl.bindVertexArray(null);
    },
    // The map's camera for this frame, and the eye position in globe space for hiding objects behind the Earth.
    camera(d) {
      if (!d?.mainMatrix || !d.fallbackMatrix) return null;
      const t = d.projectionTransition ?? 0;
      let eye = null;
      if (t > 0) {
        const inverse = invert(d.mainMatrix);
        if (inverse) {
          const w = -inverse[11] + inverse[15];
          eye = [0, 1, 2].map((i) => (-inverse[i + 8] + inverse[i + 12]) / w);
        }
      }
      return { main: new Float32Array(d.mainMatrix), fallback: new Float32Array(d.fallbackMatrix), t, eye, zoom: map.getZoom() };
    },
  };

  return {
    layer,
    setData,
    setState(options) { state = { ...state, ...options }; map.triggerRepaint(); },
    get counts() { return { aircraft: air.count, routed: air.routed, satellites: sats.count }; },
    /** Where the shaders draw an aircraft now: [lon, lat, drawn altitude in meters]. */
    aircraftNow(plane) {
      const seconds = Math.min(180, Math.max(0, (performance.now() - (plane.t0 ?? airBase)) / 1000));
      const motion = state.look !== "true";
      const near = nearness(map.getZoom());
      let [lon, lat] = [plane.lon, plane.lat];
      if (plane.speed > 0 && Number.isFinite(plane.track)) [lon, lat] = travelJs(lon, lat, plane.track, plane.speed * seconds);
      const real = plane.alt * ((motion ? 25 : state.airScale) * (1 - near) + near);
      if (plane.origin && plane.destination && motion && near < 1) {
        const flown = arcKmJs(plane.origin, [plane.lon, plane.lat]);
        const ahead = arcKmJs([plane.lon, plane.lat], plane.destination);
        const total = Math.max(1, arcKmJs(plane.origin, plane.destination));
        const f = Math.max(0, Math.min(1, flown / Math.max(1, flown + ahead) + ((plane.speed || 0) / (total * 1000)) * seconds));
        const [lon, lat] = slerpLonLat(plane.origin, plane.destination, f);
        const [blon, blat] = slerpLonLat(plane.origin, plane.destination, f);
        const bow = [blon, blat, 1000 * Math.min(1600, 40 + 0.16 * total) * Math.sin(Math.PI * f)];
        if (near <= 0) return bow;
        return [bow[0] + (lon - bow[0]) * near, bow[1] + (lat - bow[1]) * near, bow[2] + (real - bow[2]) * near];
      }
      return [lon, lat, real];
    },
    feetToMeters: (feet) => feet * FEET,
  };
}
