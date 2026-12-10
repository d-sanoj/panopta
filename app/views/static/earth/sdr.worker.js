// Decodes ADS-B off the main thread: raw I/Q blocks from the dongle (or the self-test) in, a track
// summary out once a second. Frames that straddle two blocks are kept by carrying the tail of each
// block into the next.
import { Tracker, decode, extractFrames, magnitude } from "./adsb.js";

const CARRY = (16 + 112 * 2) * 2; // one long frame of I/Q bytes
let tracker = new Tracker();
let tail = new Uint8Array(0);
let frames = 0;
let samples = 0;

function block(bytes) {
  const joined = new Uint8Array(tail.length + bytes.length);
  joined.set(tail);
  joined.set(bytes, tail.length);
  samples += bytes.length >> 1;
  const now = Date.now();
  for (const frame of extractFrames(magnitude(joined))) {
    frames += 1;
    tracker.add(decode(frame), now);
  }
  tail = joined.slice(Math.max(0, joined.length - CARRY));
}

function report() {
  tracker.prune();
  self.postMessage({ kind: "tracks", tracks: tracker.list(), frames, samples, messages: tracker.messages });
}

self.onmessage = ({ data }) => {
  if (data.kind === "samples") block(new Uint8Array(data.buffer));
  else if (data.kind === "receiver") tracker.receiver = data.receiver;
  else if (data.kind === "reset") { tracker = new Tracker({ receiver: data.receiver ?? null }); tail = new Uint8Array(0); frames = 0; samples = 0; }
  if (data.kind === "report" || data.kind === "reset") report();
};

setInterval(report, 1000);
