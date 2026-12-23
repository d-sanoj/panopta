// Lets an MCP client on this computer control this map for a while (services/live.py). Nothing runs until the person
// asks to share; then the page waits for commands, uses the map's tools (map-tools.js) as it asks, each where the person
// can see it, and reports what happened. Stopping, closing the tab or half an hour ends it.
import { getJSON } from "./net.js";

const body = (value) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(value) });

/** What to paste into the MCP client. Short, because connect_globe answers with the instructions and tools. For a model, so always in English. */
export const connectPrompt = (code) => `Use the Panopta MCP server: call connect_globe with code ${code} to connect to my open map, then control_globe for what I ask.`;

/** A report the server would refuse as too large, cut to what each call did, so the app still hears the outcome. */
export const shrink = (result) => ({
  ok: Boolean(result?.ok), ...(result?.code ? { code: result.code } : {}),
  note: "The map did this, but its full answer was too large to send back. Ask for less at a time to see the details.",
  ...(Array.isArray(result?.calls) ? { calls: result.calls.map(({ tool, ok, error }) => ({ tool, ok, ...(error ? { error: String(error).slice(0, 300) } : {}) })) } : {}),
});

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createLiveLink({ api, carryOut, onEnd, onConnected = () => {}, pause = wait }) {
  let session = null;
  /** `onConnected(on)` hears when an app has used the code, and when its half hour is over or it left. */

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

  async function listen(mine) {
    let misses = 0;
    while (session === mine) {
      try {
        const { command, connected } = await getJSON(`${api}/live/next`, { ...body({ session: mine.key }), signal: AbortSignal.any([mine.stop.signal, AbortSignal.timeout(40000)]) });
        misses = 0;
        if (session !== mine) continue;
        if (Boolean(connected) !== mine.connected) onConnected(mine.connected = Boolean(connected));
        if (!command || session !== mine) continue;
        const result = await carryOut(command, mine.key).catch((error) => ({ ok: false, code: "failed", note: error.message }));
        await report(mine, command.request_id, result);
      } catch (error) {
        if (session !== mine) return;
        // A server that restarted no longer knows this map, and one that stays away is not worth waiting on.
        if (error.status === 410 || ++misses > 5) { session = null; onEnd("The MCP connection to this map was lost."); return; }
        await pause(1000 * misses);
      }
    }
  }

  return {
    get on() { return Boolean(session); },
    async open() {
      this.close();
      const made = await getJSON(`${api}/live/open`, body({}));
      const mine = session = { key: made.session, stop: new AbortController(), connected: false };
      void listen(mine);
      return made;
    },
    close() {
      if (!session) return false;
      const { key, stop } = session;
      session = null;
      stop.abort();
      getJSON(`${api}/live/close`, body({ session: key })).catch(() => {});
      return true;
    },
  };
}
