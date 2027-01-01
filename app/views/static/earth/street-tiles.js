// One download per street map tile, shared by everything that reads it: the painted streets, the buildings
// and the simulated traffic. When they each fetched it, the browser let one write the file to its cache and
// made the others wait; if that one was cancelled halfway, the rest hung until the browser gave up, about
// 20 s later, and a whole band of the map stayed empty. So nothing here is ever cancelled.

import { getJSON } from "./net.js";

const sources = new Map();

export function streetTileSource(url) {
  if (!sources.has(url)) {
    const source = getJSON(url, { signal: AbortSignal.timeout(8000) }).then(data => {
      const template = data?.tiles?.[0];
      if (!template) throw new Error("The street map returned no tile URL.");
      return {
        deepest: data.maxzoom ?? 14,
        template,
        urlOf: ({ x, y, z }) => template.replace("{z}", z).replace("{x}", x).replace("{y}", y),
      };
    });
    sources.set(url, source);
    source.catch(() => { if (sources.get(url) === source) sources.delete(url); });
  }
  return sources.get(url);
}

const KEPT_BYTES = (globalThis.navigator?.deviceMemory || 8) <= 4 ? 6e6 : 20e6;
const LATE_MS = 1200, QUIET_MS = 700; // a stall: this old, with no other tile arriving for so long
const GIVE_UP_MS = 25000;

const tiles = new Map(); // url → Promise<Uint8Array>, the least recently used first
const sizes = new Map();
let held = 0;

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function read(url) {
  const response = await fetch(url, { mode: "cors", credentials: "omit" });
  if (response.status === 204 || response.status === 404) return new Uint8Array(); // nothing is mapped here
  if (!response.ok) throw new Error(`Street tile HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/** The same tile by way of our own server, or null for an address it does not know. */
export function otherWay(url, api = "/api/v1") {
  const found = /^https:\/\/tiles\.openfreemap\.org\/planet\/(\d{8}_\d{6}_[a-z]+\/\d+\/\d+\/\d+\.pbf)$/.exec(url);
  return found ? `${api}/streets/${found[1]}` : null;
}

// The browser puts all these downloads on one connection, where a lost packet holds up every one of them.
// When a tile is late and nothing else has come in either, our server fetches it over a connection of its
// own, and whichever is first is used. On a slow line tiles keep coming, and none is downloaded twice.
let lastArrival = 0;
async function download(url) {
  const began = performance.now();
  let settled = false, failed = false;
  const first = read(url).then((bytes) => { lastArrival = performance.now(); return bytes; });
  first.then(() => { settled = true; }, () => { failed = true; });
  const late = () => failed || performance.now() - began > GIVE_UP_MS / 2 ||
    (performance.now() - began > LATE_MS && performance.now() - lastArrival > QUIET_MS);
  const second = (async () => {
    while (!late()) {
      await pause(150);
      if (settled) return first;
    }
    const other = otherWay(url);
    if (other) return read(other);
    await first.catch(() => pause(400));
    return settled ? first : read(url);
  })();
  return Promise.race([Promise.any([first, second]).catch((error) => { throw error.errors?.at(-1) ?? error; }),
    pause(GIVE_UP_MS).then(() => { throw new Error("The street map did not answer."); })]);
}

/** The bytes of a street tile (none where nothing is mapped). Shared: read them, do not change or transfer them. */
export function streetBytes(url) {
  let tile = tiles.get(url);
  if (tile) {
    tiles.delete(url);
    tiles.set(url, tile);
    return tile;
  }
  tile = download(url);
  tiles.set(url, tile);
  tile.then((bytes) => {
    sizes.set(url, bytes.byteLength);
    held += bytes.byteLength;
    for (const old of tiles.keys()) {
      if (held <= KEPT_BYTES) break;
      if (old === url || !sizes.has(old)) continue; // still on its way
      held -= sizes.get(old);
      sizes.delete(old);
      tiles.delete(old);
    }
  }, () => { if (tiles.get(url) === tile) tiles.delete(url); });
  return tile;
}

/** Lets a worker ask for tiles (see street-tiles-worker.js). */
export function serveStreetTiles(worker) {
  worker.addEventListener("message", ({ data }) => {
    if (!data?.wantTile) return;
    streetBytes(data.wantTile).then((bytes) => worker.postMessage({ streetTile: data.wantTile, bytes }),
      (error) => worker.postMessage({ streetTile: data.wantTile, error: String(error?.message ?? error) }));
  });
}
