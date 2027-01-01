// The worker's side of street-tiles.js: asks the page for a street tile instead of downloading it again.
// Import it before setting self.onmessage, so that answers are taken here first.

const waiting = new Map(); // url → {promise, resolve, reject}

self.addEventListener("message", (event) => {
  const { streetTile, bytes, error } = event.data ?? {};
  if (!streetTile) return;
  event.stopImmediatePropagation();
  const asked = waiting.get(streetTile);
  waiting.delete(streetTile);
  if (error) asked?.reject(new Error(error));
  else asked?.resolve(bytes);
});

export function streetBytes(url) {
  let asked = waiting.get(url);
  if (!asked) {
    asked = {};
    asked.promise = new Promise((resolve, reject) => Object.assign(asked, { resolve, reject }));
    waiting.set(url, asked);
    self.postMessage({ wantTile: url });
  }
  return asked.promise;
}
