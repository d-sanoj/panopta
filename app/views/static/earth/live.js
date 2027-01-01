// Lets an MCP client on this computer control this map for a while (services/live.py). Nothing runs until the person
// asks to share; then the page waits for commands, uses the map's tools (map-tools.js) as it asks, each where the person
// can see it, and reports what happened. The other way goes what the person types in Panopta's own chat (ask.js): the
// client waits for it, and its answers come back here. Stopping, closing the tab or half an hour without use ends it.
import { getJSON } from "./net.js";

const body = (value) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(value) });

/** What to paste into the AI app. It works in one that has Panopta's MCP tools and in one that has only a terminal, so
 * nobody has to set anything up first. Short, because the answer brings the instructions and tools. For a model, so
 * always in English. `base` is this page's own address. */
export const connectPrompt = (code, base) => `Connect to my Panopta map, which is open on this computer, and keep listening there: I type what I want in Panopta's own chat, and read your answers there.
If you have Panopta's MCP tools: call connect_globe with code ${code}, then next_request to wait for what I type, and control_globe to work the map.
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

export function createLiveLink({ api, carryOut, onEnd, onConnected = () => {}, onJob = () => {}, onTalk = () => {}, pause = wait }) {
  let session = null, last = null; // `last`: the key of this page's last sharing, so its unfinished job goes on under a new prompt
  /** `onConnected(on)` hears when an app has used the code, and when its half hour is over or it left. `onJob(job)` hears
   * how far the app's present job is, whenever that changes. `onTalk({ state, messages, whole })` hears what is new
   * in the conversation, or all of it (`whole`), and whether the app is arriving, listening, working or away. */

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

  async function work(mine, command, halts) {
    if (halts !== mine.halts) return; // the person pressed Stop before its turn came, and the server has answered it
    const result = await carryOut(command, mine.key).catch((error) => ({ ok: false, code: "failed", note: error.message }));
    // A report that never arrives ends in the server saying the map did not answer; the map itself goes on.
    await report(mine, command.request_id, result).catch(() => {});
  }

  /** Commands that look run a few at a time, beside those that change the map, which run one after another. */
  function hand(mine, command) {
    const { halts } = mine;
    if (!onlyLooks(command)) { mine.turn = mine.turn.then(() => session === mine && work(mine, command, halts)); return; }
    mine.waiting.push(command);
    const next = () => {
      if (session !== mine || mine.looking >= AT_ONCE || !mine.waiting.length) return;
      mine.looking++;
      void work(mine, mine.waiting.shift(), mine.halts).finally(() => { mine.looking--; next(); });
    };
    next();
  }

  async function listen(mine) {
    let misses = 0;
    while (session === mine) {
      try {
        const { command, connected, job, talk } = await getJSON(`${api}/live/next`, { ...body({ session: mine.key, heard: mine.heard }), signal: AbortSignal.any([mine.stop.signal, AbortSignal.timeout(40000)]) });
        misses = 0;
        if (session !== mine) continue;
        if (Boolean(connected) !== mine.connected) onConnected(mine.connected = Boolean(connected));
        if (job && JSON.stringify(job) !== mine.job) { mine.job = JSON.stringify(job); onJob(job); }
        if (talk) { const whole = !mine.heard; mine.heard = talk.version; onTalk({ ...talk, whole }); }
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

  /** Start waiting for commands on a sharing the server knows under this key. */
  function begin(key, connected = false) {
    const mine = session = { key, stop: new AbortController(), connected, turn: Promise.resolve(), waiting: [], looking: 0, job: "", heard: 0, halts: 0 };
    last = key;
    void listen(mine);
  }
  const tell = (path, more, limit = 15000) => {
    if (!session) throw new Error("the connection has ended");
    return getJSON(`${api}/live/${path}`, { ...body({ session: session.key, ...more }), signal: AbortSignal.timeout(limit) });
  };

  return {
    /** Send what the person typed to the connected app. */
    async ask(text) { return tell("ask", { text }); },
    /** Stop what the app is doing for the last question. */
    async halt() {
      if (session) { session.halts++; session.waiting.length = 0; }
      return tell("halt", {});
    },
    /** The page goes away, perhaps only to reload. Returns the key with which back() goes on. */
    leave() {
      if (!session) return null;
      const { key, stop } = session;
      session = null;
      stop.abort();
      getJSON(`${api}/live/close`, { ...body({ session: key, coming_back: true }), keepalive: true }).catch(() => {});
      return key;
    },
    /** Go on with the connection this page had before it was reloaded. Returns whether it is still there. */
    async back(key) {
      try { await getJSON(`${api}/live/back`, { ...body({ session: key }), signal: AbortSignal.timeout(15000) }); } catch { return false; }
      begin(key, true);
      onConnected(true);
      return true;
    },
    /** Leave a picture of the map with the server, for the connected app to fetch. Returns its id. */
    upload(blob) {
      if (!session) throw new Error("the connection has ended");
      return getJSON(`${api}/live/picture`, { method: "POST", headers: { "content-type": "image/jpeg", "x-live-session": session.key }, body: blob, signal: AbortSignal.timeout(20000) });
    },
    /** Every file of the present job, for the person to keep. The server forgets it after half an hour. */
    async job() { return tell("job", {}); },
    get on() { return Boolean(session); },
    async open() {
      this.close();
      const made = await getJSON(`${api}/live/open`, body(last ? { before: last } : {}));
      begin(made.session);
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
