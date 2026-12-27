// Lets an MCP client on this computer control this map for a while (services/live.py). Nothing runs until the person
// asks to share; then the page waits for commands, uses the map's tools (map-tools.js) as it asks, each where the person
// can see it, and reports what happened. Stopping, closing the tab or half an hour ends it.
import { getJSON } from "./net.js";

const body = (value) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(value) });

/** What to paste into the AI app. It works in one that has Panopta's MCP tools and in one that has only a terminal, so
 * nobody has to set anything up first. Short, because the answer brings the instructions and tools. For a model, so
 * always in English. `base` is this page's own address. */
export const connectPrompt = (code, base) => `Connect to my Panopta map, which is open on this computer, then do what I ask on it.
If you have Panopta's MCP tools: call connect_globe with code ${code}, then control_globe.
If you do not, nothing needs installing. Run this in the terminal, and its answer explains the rest:
curl -s -X POST "${base}/api/v1/live/connect?terminal=true" -H "content-type: application/json" -d '{"code":"${code}"}'`;

/** A report the server would refuse as too large, cut to what each call did, so the app still hears the outcome. */
export const shrink = (result) => ({
  ok: Boolean(result?.ok), ...(result?.code ? { code: result.code } : {}),
  note: "The map did this, but its full answer was too large to send back. Ask for less at a time to see the details.",
  ...(Array.isArray(result?.calls) ? { calls: result.calls.map(({ tool, ok, error }) => ({ tool, ok, ...(error ? { error: String(error).slice(0, 300) } : {}) })) } : {}),
});

// Tools that only look. Specialists use these at the same time; anything that changes the map waits its turn. The browser
// opens six connections to one server, and the wait for commands, their reports and the map's own data need some too.
const LOOKS = new Set(["look_at_map", "find_capability", "describe_layer", "query_data", "flight_paths", "earthquake", "disaster", "weather_field", "run_query", "trace", "read_rows", "take_picture"]);
export const onlyLooks = (command) => (command.calls ?? []).every((call) => LOOKS.has(call.tool));
const AT_ONCE = 3;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createLiveLink({ api, carryOut, onEnd, onConnected = () => {}, onJob = () => {}, pause = wait }) {
  let session = null, last = null; // `last`: the key of this page's last sharing, so its unfinished job goes on under a new prompt
  /** `onConnected(on)` hears when an app has used the code, and when its half hour is over or it left. `onJob(job)` hears
   * how far the app's present job is, whenever that changes. */

  /** The app waits for this answer, and asking again never runs a command twice: a lost report would leave it waiting
   * on something that already happened. So a report that does not arrive is sent again, and one too large is cut down. */
  async function report(mine, requestId, result) {
    let cut = false;
    for (let attempt = 1; ; attempt++) {
      try {
        return await getJSON(`${api}/live/report`, { ...body({ session: mine.key, request_id: requestId, result }), signal: AbortSignal.timeout(15000) });
      } catch (error) {
        if (error.status === 422 && !cut) { cut = true; result = shrink(result); continue; }
        if (session !== mine || error.status === 410 || error.status === 404 || attempt >= 3) throw error;
        await pause(500 * attempt);
      }
    }
  }

  async function work(mine, command) {
    const result = await carryOut(command, mine.key).catch((error) => ({ ok: false, code: "failed", note: error.message }));
    // A report that never arrives ends in the server saying the map did not answer; the map itself goes on.
    await report(mine, command.request_id, result).catch(() => {});
  }

  /** Commands that look run a few at a time, beside those that change the map, which run one after another. */
  function hand(mine, command) {
    if (!onlyLooks(command)) { mine.turn = mine.turn.then(() => session === mine && work(mine, command)); return; }
    mine.waiting.push(command);
    const next = () => {
      if (session !== mine || mine.looking >= AT_ONCE || !mine.waiting.length) return;
      mine.looking++;
      void work(mine, mine.waiting.shift()).finally(() => { mine.looking--; next(); });
    };
    next();
  }

  async function listen(mine) {
    let misses = 0;
    while (session === mine) {
      try {
        const { command, connected, job } = await getJSON(`${api}/live/next`, { ...body({ session: mine.key }), signal: AbortSignal.any([mine.stop.signal, AbortSignal.timeout(40000)]) });
        misses = 0;
        if (session !== mine) continue;
        if (Boolean(connected) !== mine.connected) onConnected(mine.connected = Boolean(connected));
        if (job && JSON.stringify(job) !== mine.job) { mine.job = JSON.stringify(job); onJob(job); }
        if (!command || session !== mine) continue;
        hand(mine, command);
      } catch (error) {
        if (session !== mine) return;
        // A server that restarted no longer knows this map, and one that stays away is not worth waiting on.
        if (error.status === 410 || ++misses > 5) { session = null; onEnd("The MCP connection to this map was lost."); return; }
        await pause(1000 * misses);
      }
    }
  }

  return {
    /** Leave a picture of the map with the server, for the connected app to fetch. Returns its id. */
    upload(blob) {
      if (!session) throw new Error("the connection has ended");
      return getJSON(`${api}/live/picture`, { method: "POST", headers: { "content-type": "image/jpeg", "x-live-session": session.key }, body: blob, signal: AbortSignal.timeout(20000) });
    },
    /** Every file of the present job, for the person to keep. The server forgets it after half an hour. */
    job() {
      if (!session) throw new Error("the connection has ended");
      return getJSON(`${api}/live/job`, { ...body({ session: session.key }), signal: AbortSignal.timeout(15000) });
    },
    get on() { return Boolean(session); },
    async open() {
      this.close();
      const made = await getJSON(`${api}/live/open`, body(last ? { before: last } : {}));
      last = made.session;
      const mine = session = { key: made.session, stop: new AbortController(), connected: false, turn: Promise.resolve(), waiting: [], looking: 0, job: "" };
      void listen(mine);
      return made;
    },
    close() {
      if (!session) return false;
      const { key, stop } = session;
      session = null;
      stop.abort();
      // keepalive: a tab that is closing or reloading still says so, and the app hears it at once instead of waiting.
      getJSON(`${api}/live/close`, { ...body({ session: key }), keepalive: true }).catch(() => {});
      return true;
    },
  };
}
