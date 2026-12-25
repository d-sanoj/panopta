// First in every sandbox (draw and query): takes away what could reach the network, the page, files or another worker. The
// server's policy for these workers blocks the same things, so this is the second lock, for a browser that ignores the first.

for (const name of ["fetch", "XMLHttpRequest", "WebSocket", "WebSocketStream", "EventSource", "importScripts", "indexedDB", "caches", "cookieStore", "BroadcastChannel",
  "Worker", "SharedWorker", "WebTransport", "RTCPeerConnection", "Notification", "navigator", "location", "close", "FontFace", "webkitRequestFileSystem", "webkitRequestFileSystemSync"]) {
  for (let scope = self; scope; scope = Object.getPrototypeOf(scope)) {
    try { delete scope[name]; } catch { /* not removable here */ }
    try { if (name in scope) Object.defineProperty(scope, name, { value: undefined, configurable: false }); } catch { /* fixed */ }
  }
}

const send = self.postMessage.bind(self);
// The code speaks to the page only through map, so it can neither forge a message nor listen in on one.
for (let scope = self; scope; scope = Object.getPrototypeOf(scope)) { try { delete scope.postMessage; } catch { /* fixed */ } }
