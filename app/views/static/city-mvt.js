// Minimal Mapbox Vector Tile reader for the geometry and properties used by the globe.
// Spec: https://github.com/mapbox/vector-tile-spec/tree/master/2.1
const decoder = new TextDecoder();

class Reader {
  constructor(bytes) {
    this.buf = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = 0;
  }
  varint() {
    let result = 0;
    let shift = 0;
    let byte;
    do {
      if (this.pos >= this.buf.length || shift >= 70) throw new Error("Invalid vector tile integer");
      byte = this.buf[this.pos++];
      result += (byte & 0x7f) * 2 ** shift;
      shift += 7;
    } while (byte >= 0x80);
    return result;
  }
  skip(wire) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) { const size = this.varint(); this.pos += size; }
    else if (wire === 5) this.pos += 4;
    else throw new Error(`Unknown protobuf wire type ${wire}`);
  }
  // Calls fn(field, wire) for each field until `end`.
  fields(end, fn) {
    if (end > this.buf.length) throw new Error("Truncated vector tile");
    while (this.pos < end) {
      const key = this.varint();
      const before = this.pos;
      fn(key >> 3, key & 7);
      if (this.pos === before) this.skip(key & 7);
    }
  }
  string() {
    const end = this.varint() + this.pos;
    const text = decoder.decode(this.buf.subarray(this.pos, end));
    this.pos = end;
    return text;
  }
  packed() {
    const end = this.varint() + this.pos;
    const out = [];
    while (this.pos < end) out.push(this.varint());
    return out;
  }
}

function readValue(r) {
  const end = r.varint() + r.pos;
  let value = null;
  r.fields(end, (field) => {
    if (field === 1) value = r.string();
    else if (field === 2) { value = r.view.getFloat32(r.pos, true); r.pos += 4; }
    else if (field === 3) { value = r.view.getFloat64(r.pos, true); r.pos += 8; }
    else if (field === 4 || field === 5) value = r.varint();
    else if (field === 6) { const n = r.varint(); value = n % 2 ? -(n + 1) / 2 : n / 2; }
    else if (field === 7) value = Boolean(r.varint());
  });
  return value;
}

// Rings of a polygon feature in tile units: [[x0, y0, x1, y1, ...], ...], ring closing point dropped.
function rings(commands) {
  const out = [];
  let ring = null;
  let x = 0;
  let y = 0;
  for (let i = 0; i < commands.length;) {
    const command = commands[i] & 7;
    const count = commands[i++] >> 3;
    if (command === 7) { if (ring) out.push(ring); ring = null; continue; }
    for (let k = 0; k < count; k++) {
      const dx = commands[i++];
      const dy = commands[i++];
      x += dx % 2 ? -(dx + 1) / 2 : dx / 2;
      y += dy % 2 ? -(dy + 1) / 2 : dy / 2;
      if (command === 1) { if (ring) out.push(ring); ring = [x, y]; }
      else ring.push(x, y);
    }
  }
  if (ring) out.push(ring);
  return out;
}

/** Features of one layer: [{ id, properties, rings }], plus the layer's extent. `type` picks the
 *  geometry: 3 polygons (default; rings), 2 lines (each part of a line comes back as one "ring"). */
export function readLayer(bytes, wanted, type = 3) {
  return readLayers(bytes, [wanted], type)[wanted] ?? { extent: 4096, features: [] };
}

export function readLayers(bytes, wanted, type = 3, properties = null) {
  const r = new Reader(bytes);
  const result = Object.create(null);
  r.fields(bytes.length, (field) => {
    if (field !== 3) return;
    const end = r.varint() + r.pos;
    let name = "";
    let extent = 4096;
    const keys = [];
    const values = [];
    const raw = [];
    r.fields(end, (f) => {
      if (f === 1) name = r.string();
      else if (f === 3) keys.push(r.string());
      else if (f === 4) { values.push(r.pos); r.skip(2); }
      else if (f === 5) extent = r.varint();
      else if (f === 2) {
        const fEnd = r.varint() + r.pos;
        if (name && !wanted.includes(name)) { r.pos = fEnd; return; }
        const feature = { id: null, tags: [], type: 0, geometry: [] };
        r.fields(fEnd, (g) => {
          if (g === 1) feature.id = r.varint();
          else if (g === 2) feature.tags = r.packed();
          else if (g === 3) feature.type = r.varint();
          else if (g === 4) feature.geometry = r.packed();
        });
        raw.push(feature);
      }
    });
    if (!wanted.includes(name)) return;
    const valueReader = new Reader(bytes);
    const decoded = new Map();
    result[name] = {
      extent,
      features: raw.filter((f) => f.type === type).map((f) => {
        const tags = Object.create(null);
        for (let i = 0; i < f.tags.length; i += 2) {
          const key = keys[f.tags[i]], index = f.tags[i + 1];
          if (key === undefined || values[index] === undefined || (properties && !properties.has(key))) continue;
          if (!decoded.has(index)) {
            valueReader.pos = values[index];
            decoded.set(index, readValue(valueReader));
          }
          tags[key] = decoded.get(index);
        }
        return { id: f.id, properties: tags, rings: rings(f.geometry) };
      }),
    };
  });
  return result;
}
