// Lets another app on this computer control this map for a while (services/live.py). Nothing runs until the person
// asks to share; then the page waits for commands, uses the map's tools (map-tools.js) as it asks, each where the person
// can see it, and reports what happened. Stopping, closing the tab or half an hour ends it.
import { getJSON } from "./net.js";

const body = (value) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(value) });

/** What to paste into the other app. Short, because connect_globe answers with the instructions and tools. For a model, so always in English. */
export const connectPrompt = (code) => `Connect to my open Panopta map: call the Panopta connect_globe tool with code ${code}, then use control_globe for what I ask.`;

export function createLiveLink({ api, carryOut, onEnd, onConnected = () => {} }) {
  let session = null;
  /** `onConnected(on)` hears when an app has used the code, and when its half hour is over or it left. */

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
        await getJSON(`${api}/live/report`, { ...body({ session: mine.key, request_id: command.request_id, result }), signal: AbortSignal.timeout(15000) });
      } catch (error) {
        if (session !== mine) return;
        // A server that restarted no longer knows this map, and one that stays away is not worth waiting on.
        if (error.status === 410 || ++misses > 5) { session = null; onEnd("Sharing this map ended, because the connection was lost."); return; }
        await new Promise((resolve) => setTimeout(resolve, 1000 * misses));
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
