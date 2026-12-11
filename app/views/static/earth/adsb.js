// ADS-B (1090 MHz Mode S extended squitter) decoding from raw radio samples: the pure part of the
// browser SDR. Unsigned 8-bit I/Q pairs at 2 million samples a second in; aircraft tracks out.
// Runs in a worker (sdr.worker.js) and in Node tests. Structure follows MIT-licensed prior work (THIRD_PARTY_NOTICES.md); the method is the classic dump1090 one: magnitude, preamble,
// pulse-position bits, CRC-24, then DF17/18 fields with CPR position decoding.

export const SAMPLE_RATE = 2_000_000;
export const CENTER_FREQUENCY = 1_090_000_000;
export const STALE_MS = 60_000;
const POLY = 0xfff409;
const PREAMBLE = 16; // samples (8 µs)
const LONG_BITS = 112;
const FRAME_SAMPLES = PREAMBLE + LONG_BITS * 2;
const CPR_SCALE = 131072;
const NZ = 15;
const CHARSET = "#ABCDEFGHIJKLMNOPQRSTUVWXYZ##### ###############0123456789######";
const PAIR_MS = 10_000;

// Magnitude of each I/Q pair, from a 256 × 256 lookup so the hot loop is a table read.
const MAG = (() => {
  const table = new Uint16Array(256 * 256);
  for (let i = 0; i < 256; i++) for (let q = 0; q < 256; q++) table[i * 256 + q] = Math.round(Math.hypot(i - 127.5, q - 127.5) * 360);
  return table;
})();

export function magnitude(iq, out = new Uint16Array(iq.length >> 1)) {
  for (let i = 0, j = 0; j < out.length; i += 2, j++) out[j] = MAG[iq[i] * 256 + iq[i + 1]];
  return out;
}

const bit = (bytes, index) => (bytes[index >> 3] >> (7 - (index & 7))) & 1;
const bits = (bytes, start, length) => { let v = 0; for (let i = 0; i < length; i++) v = v * 2 + bit(bytes, start + i); return v; };

// CRC-24 remainder over a whole frame; 0 means the parity field matches (DF17/18).
export function crc(bytes) {
  const n = bytes.length * 8;
  let r = 0;
  for (let i = 0; i < n; i++) {
    r = ((r << 1) | bit(bytes, i)) >>> 0;
    if (r & 0x1000000) r = (r ^ (POLY | 0x1000000)) >>> 0;
  }
  return r & 0xffffff;
}

// Does a 2 MHz preamble start at m[j]? Pulses at 0, 2, 7, 9; quiet at 1, 3–6, 8 and 10–15.
function preamble(m, j) {
  const high = Math.min(m[j], m[j + 2], m[j + 7], m[j + 9]);
  if (!(m[j] > m[j + 1] && m[j + 1] < m[j + 2] && m[j + 2] > m[j + 3] && m[j + 3] < m[j] && m[j + 4] < m[j]
    && m[j + 5] < m[j] && m[j + 6] < m[j] && m[j + 7] > m[j + 8] && m[j + 8] < m[j + 9] && m[j + 9] > m[j + 6])) return 0;
  const quiet = Math.max(m[j + 1], m[j + 3], m[j + 4], m[j + 5], m[j + 6], m[j + 8], m[j + 10], m[j + 11], m[j + 12], m[j + 13], m[j + 14]);
  return high > quiet * 1.6 ? high : 0;
}

// Every CRC-clean DF17/DF18 frame in a magnitude buffer, as byte arrays.
export function extractFrames(m) {
  const frames = [];
  const limit = m.length - FRAME_SAMPLES;
  for (let j = 0; j < limit; j++) {
    if (!preamble(m, j)) continue;
    const start = j + PREAMBLE;
    const bytes = new Uint8Array(14);
    for (let b = 0; b < LONG_BITS; b++) {
      const a = m[start + b * 2], c = m[start + b * 2 + 1];
      if (a > c) bytes[b >> 3] |= 0x80 >> (b & 7);
    }
    const df = bytes[0] >> 3;
    if ((df === 17 || df === 18) && crc(bytes) === 0) {
      frames.push(bytes);
      j += FRAME_SAMPLES - 1; // skip past this frame
    }
  }
  return frames;
}

export function hexToBytes(hex) {
  return Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16));
}

function altitude(bytes) {
  const raw = bits(bytes, 40, 12);
  if (!raw) return null;
  if (!(raw & 0x10)) return null; // Gillham-coded (Q=0): rare in ADS-B, not decoded
  const n = ((raw & 0xfe0) >> 1) | (raw & 0x0f);
  return n * 25 - 1000;
}

// The fields of one DF17/18 message; null for anything this decoder does not use.
export function decode(bytes) {
  const df = bytes[0] >> 3;
  if ((df !== 17 && df !== 18) || bytes.length !== 14 || crc(bytes) !== 0) return null;
  const icao = bits(bytes, 8, 24).toString(16).padStart(6, "0").toUpperCase();
  const tc = bits(bytes, 32, 5);
  if (tc >= 1 && tc <= 4) {
    let callsign = "";
    for (let i = 0; i < 8; i++) callsign += CHARSET[bits(bytes, 40 + i * 6, 6)];
    return { icao, kind: "ident", callsign: callsign.replace(/#/g, "").trim() };
  }
  if ((tc >= 9 && tc <= 18) || (tc >= 20 && tc <= 22)) {
    return { icao, kind: "position", altitude: tc <= 18 ? altitude(bytes) : null,
      odd: bit(bytes, 53) === 1, lat: bits(bytes, 54, 17), lon: bits(bytes, 71, 17) };
  }
  if (tc === 19) {
    const sub = bits(bytes, 37, 3);
    const vrSign = bit(bytes, 68), vr = bits(bytes, 69, 9);
    const vertical = vr ? (vrSign ? -1 : 1) * (vr - 1) * 64 : null;
    if (sub === 1 || sub === 2) {
      const scale = sub === 2 ? 4 : 1;
      const ewSign = bit(bytes, 45), ew = bits(bytes, 46, 10), nsSign = bit(bytes, 56), ns = bits(bytes, 57, 10);
      if (!ew || !ns) return { icao, kind: "velocity", vertical };
      const vx = (ewSign ? -1 : 1) * (ew - 1) * scale, vy = (nsSign ? -1 : 1) * (ns - 1) * scale;
      return { icao, kind: "velocity", speed: Math.round(Math.hypot(vx, vy)), track: Math.round(((Math.atan2(vx, vy) * 180) / Math.PI + 360) % 360 * 10) / 10, vertical };
    }
    return { icao, kind: "velocity", vertical };
  }
  return null;
}

const mod = (a, b) => ((a % b) + b) % b;
export function nl(lat) {
  const a = Math.abs(lat);
  if (a >= 87) return a === 87 ? 2 : 1;
  return Math.floor((2 * Math.PI) / Math.acos(1 - (1 - Math.cos(Math.PI / (2 * NZ))) / Math.cos((Math.PI / 180) * a) ** 2));
}
const wrap = (lon) => ((lon + 540) % 360) - 180;

// Global (unambiguous) position from an even and an odd airborne frame received close together.
export function globalPosition(even, odd) {
  const j = Math.floor((59 * even.lat - 60 * odd.lat) / CPR_SCALE + 0.5);
  let latE = (360 / 60) * (mod(j, 60) + even.lat / CPR_SCALE);
  let latO = (360 / 59) * (mod(j, 59) + odd.lat / CPR_SCALE);
  if (latE >= 270) latE -= 360;
  if (latO >= 270) latO -= 360;
  if (nl(latE) !== nl(latO)) return null;
  const useOdd = odd.at > even.at;
  const lat = useOdd ? latO : latE;
  const n = Math.max(nl(lat) - (useOdd ? 1 : 0), 1);
  const m = Math.floor((even.lon * (nl(lat) - 1) - odd.lon * nl(lat)) / CPR_SCALE + 0.5);
  const lon = wrap((360 / n) * (mod(m, n) + (useOdd ? odd : even).lon / CPR_SCALE));
  return { lat, lon };
}

// Local position from one frame and a reference within about 180 NM (the receiver or the last fix).
export function localPosition(frame, ref) {
  const dLat = 360 / (4 * NZ - (frame.odd ? 1 : 0));
  const j = Math.floor(ref.lat / dLat) + Math.floor(0.5 + mod(ref.lat, dLat) / dLat - frame.lat / CPR_SCALE);
  const lat = dLat * (j + frame.lat / CPR_SCALE);
  if (lat < -90 || lat > 90) return null;
  const dLon = 360 / Math.max(nl(lat) - (frame.odd ? 1 : 0), 1);
  const m = Math.floor(ref.lon / dLon) + Math.floor(0.5 + mod(ref.lon, dLon) / dLon - frame.lon / CPR_SCALE);
  return { lat, lon: wrap(dLon * (m + frame.lon / CPR_SCALE)) };
}

const distanceKm = (a, b) => {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};

// Keeps one track per aircraft from decoded messages. A position is accepted from an even/odd pair,
// or locally against the aircraft's last fix (or the receiver, when it is set), and refused when it
// would mean flying faster than a jet could since the last fix.
export class Tracker {
  constructor({ receiver = null } = {}) { this.tracks = new Map(); this.receiver = receiver; this.messages = 0; }

  add(message, at = Date.now()) {
    if (!message) return null;
    this.messages += 1;
    const t = this.tracks.get(message.icao) ?? { icao: message.icao, messages: 0, firstSeen: at };
    t.messages += 1;
    t.lastSeen = at;
    if (message.kind === "ident" && message.callsign) t.callsign = message.callsign;
    if (message.kind === "velocity") {
      if (message.speed !== undefined) { t.speed = message.speed; t.track = message.track; }
      if (message.vertical !== null) t.vertical = message.vertical;
    }
    if (message.kind === "position") {
      if (message.altitude !== null) t.altitude = message.altitude;
      const frame = { odd: message.odd, lat: message.lat, lon: message.lon, at };
      t[message.odd ? "odd" : "even"] = frame;
      let fix = null;
      if (t.even && t.odd && Math.abs(t.even.at - t.odd.at) <= PAIR_MS) fix = globalPosition(t.even, t.odd);
      const ref = t.position ?? this.receiver;
      if (!fix && ref) fix = localPosition(frame, ref);
      if (fix && t.position) {
        const hours = Math.max((at - t.positionAt) / 3_600_000, 1 / 3600);
        if (distanceKm(t.position, fix) / hours > 1500) fix = null; // over ~800 kt: a bad decode
      }
      if (fix && this.receiver && distanceKm(this.receiver, fix) > 650) fix = null; // beyond radio range
      if (fix) { t.position = fix; t.positionAt = at; }
    }
    this.tracks.set(message.icao, t);
    return t;
  }

  prune(now = Date.now()) {
    for (const [icao, t] of this.tracks) if (now - t.lastSeen > STALE_MS) this.tracks.delete(icao);
  }

  list() {
    return [...this.tracks.values()].map(({ even, odd, ...rest }) => rest);
  }
}

// Turns a frame into samples the way a receiver would see it: used by tests and the self-test button.
export function synthesize(frames, { noise = 3, gap = 400 } = {}) {
  const total = frames.length * (FRAME_SAMPLES + gap) + gap;
  const iq = new Uint8Array(total * 2);
  let seed = 1;
  const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296 - 0.5) * 2 * noise;
  for (let s = 0; s < total; s++) { iq[s * 2] = 128 + rand(); iq[s * 2 + 1] = 128 + rand(); }
  const pulse = (s) => { iq[s * 2] = 128 + 90; iq[s * 2 + 1] = 128 + 20; };
  frames.forEach((bytes, f) => {
    const start = gap + f * (FRAME_SAMPLES + gap);
    for (const p of [0, 2, 7, 9]) pulse(start + p);
    for (let b = 0; b < bytes.length * 8; b++) pulse(start + PREAMBLE + b * 2 + (bit(bytes, b) ? 0 : 1));
  });
  return iq;
}
