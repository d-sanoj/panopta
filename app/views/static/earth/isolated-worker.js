// A connected app's query code runs in a worker, and a worker shares the browser process of the page that made it: code
// that keeps adding to a list without end runs that process out of memory, and the person's whole map closes with it.
// So the worker is made by a small hidden page of the same Panopta under the other name of this computer (localhost
// and 127.0.0.1 are two sites to the browser, which keeps a separate process for each). Running out of memory then ends
// only that process; the map stays, and the query is told why it stopped. A browser that cannot do this gets the worker
// in the page as before. query-host.js is the other end.

const TWIN = { "127.0.0.1": "localhost", localhost: "127.0.0.1" };
const HELLO = "panopta-query-host";
const SILENT_MS = 3000; // the hidden page says it is there twice a second; this long without a word, its process has ended

export const STOPPED_OUTSIDE = "The sandbox of queries stopped all at once, which happens when code uses more memory than the browser allows: this query's, or one that ran beside it. Run it again; if it stops again, keep fewer rows at once and check that every loop ends.";

/**
 * A makeWorker for createQueries: `(address) => a Worker-like object` with postMessage, onmessage, onerror and terminate.
 * `page` is this page's address; `host` the path of the hidden page.
 */
export function isolatedWorkers({ page = globalThis.location?.href, host = "/api/v1/live/query-host.html", name = "AI query", wait = 4000 } = {}) {
  const plain = (address) => new Worker(address, { name });
  const here = page ? new URL(page) : null, twin = TWIN[here?.hostname];
  if (!twin) return plain;
  const origin = `${here.protocol}//${twin}${here.port ? `:${here.port}` : ""}`;
  let frame = null, inPageOnly = false; // once the hidden page has not answered, every query runs in the page

  /** The hidden page, made once and made again after its process ended. `ready` says whether it answered in time. */
  function hostPage() {
    if (frame && !frame.ended) return frame;
    frame?.element.remove();
    const element = Object.assign(document.createElement("iframe"), { hidden: true, title: "Sandbox for queries", src: `${origin}${host}` });
    element.setAttribute("aria-hidden", "true");
    element.tabIndex = -1;
    const made = { element, ended: false };
    made.ready = new Promise((resolve) => {
      const done = (ok) => { removeEventListener("message", heard); clearTimeout(late); resolve(ok); };
      const heard = (event) => { if (event.source === element.contentWindow && event.origin === origin && event.data === HELLO) done(true); };
      const late = setTimeout(() => done(false), wait);
      addEventListener("message", heard);
    });
    document.body.append(element);
    return (frame = made);
  }

  return (address) => {
    if (inPageOnly) return plain(address);
    const made = hostPage(), queued = [];
    let port = null, inPage = null, over = false, beat = 0;
    const proxy = {
      onmessage: null,
      onerror: null,
      postMessage(message, transfer = []) {
        if (over) return;
        if (port) port.postMessage(message, transfer);
        else if (inPage) inPage.postMessage(message, transfer);
        else queued.push([message, transfer]);
      },
      terminate() {
        if (over) return;
        over = true;
        clearInterval(beat);
        inPage?.terminate();
        if (port) { port.postMessage({ panopta: "stop" }); port.close(); }
      },
    };
    const fail = (message) => { if (over) return; proxy.terminate(); proxy.onerror?.({ message, preventDefault() {} }); };
    made.ready.then((ok) => {
      if (over) return;
      if (!ok) {
        // No separate page here: the worker runs beside the map, as it always did.
        made.ended = inPageOnly = true;
        made.element.remove();
        inPage = plain(address);
        inPage.onmessage = (event) => proxy.onmessage?.(event);
        inPage.onerror = (event) => proxy.onerror?.(event);
        for (const [message, transfer] of queued) inPage.postMessage(message, transfer);
        return;
      }
      const channel = new MessageChannel();
      port = channel.port1;
      let heard = performance.now(), ticked = heard;
      port.onmessage = ({ data }) => {
        heard = performance.now();
        if (data?.panopta === "alive") return;
        if (data?.panopta === "error") { fail(data.message); return; }
        proxy.onmessage?.({ data });
      };
      made.element.contentWindow.postMessage({ panopta: "start" }, origin, [channel.port2]);
      for (const [message, transfer] of queued) port.postMessage(message, transfer);
      beat = setInterval(() => {
        const now = performance.now(), late = now - ticked > 1500;
        ticked = now;
        // A hidden tab's timers sleep, and so may the other page's; and when this page itself was too busy to look, the
        // silence may be its own. Only a silence this page was there to hear counts.
        if (document.hidden || late) { heard = now; return; }
        if (now - heard > SILENT_MS) { made.ended = true; fail(STOPPED_OUTSIDE); }
      }, 1000);
    });
    return proxy;
  };
}
