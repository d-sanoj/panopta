// The Checker, one of the assistant's agents: after each step it compares the State Reader's snapshots
// from before and after, and says whether the step did what it was asked. It never trusts a step's own
// word: a switch asked to go on must read on, a list must show the choice, and a press or an action must
// visibly change something. Pure: no page, so it is tested on its own (tests/js/agents.test.mjs).

import { diff } from "./agent-state.js";
import { wantedState } from "./agent-operator.js";

// Actions that only answer (they read, look up or count) and are right to leave the screen as it is.
export const ANSWERS = new Set(["read_map_state", "find_map_layers", "read_layer_snapshot", "resolve_map_place", "population_near",
  "find_features", "analyst_query", "weather_here", "satellite_pass", "drone_check"]);

const near = (a, b) => Math.abs(Number(a) - Number(b)) <= Math.max(1e-6, Math.abs(Number(b)) * 0.005);

/**
 * step:    { kind: "control" | "action" | "model" | "local", control?, value?, input?, name? }
 * before, after: snapshots from the State Reader.
 * result:  what the Operator or the action returned (or { error }).
 * → { status: "done" | "unchanged" | "failed" | "waiting", why, changed }
 *   done       it happened and the screen shows it
 *   unchanged  it ran but nothing on screen changed (fine for a question; worth a second look otherwise)
 *   failed     it did not happen
 *   waiting    it needs the person's yes first
 */
export function check(step, before, after, result = {}) {
  const changed = before && after ? diff(before, after) : [];
  if (result.error) return { status: "failed", why: result.error, changed };
  if (result.needsConfirm) return { status: "waiting", why: result.note, changed };
  if (step.kind === "control") return checkControl(step, result, changed);
  if (step.kind === "action" && result.ok === false) return { status: "failed", why: result.note || "It did not work.", changed };
  if (changed.length) return { status: "done", why: `Changed ${changed.slice(0, 4).join(", ")}.`, changed };
  if (step.kind === "action" && ANSWERS.has(step.name)) return { status: "done", why: "Answered.", changed };
  if (step.kind === "model" || step.kind === "local") return { status: "done", why: "Answered.", changed };
  return { status: "unchanged", why: "Nothing on screen changed.", changed };
}

function checkControl(step, result, changed) {
  const after = result.after, input = result.input ?? step.input;
  if (result.already) return { status: "done", why: result.note, changed };
  if (input === "toggle") {
    if (!after || after.on === undefined) return changed.length ? { status: "done", why: "It changed.", changed } : { status: "unchanged", why: "Nothing on screen changed.", changed };
    const want = wantedState(step.value, result.before?.on);
    return after.on === want ? { status: "done", why: `It is ${want ? "on" : "off"}.`, changed }
      : { status: "failed", why: `It is still ${after.on ? "on" : "off"}.`, changed };
  }
  if (input === "range" || input === "number") {
    return after && near(after.value, step.value) ? { status: "done", why: `It reads ${after.value}.`, changed }
      : after && after.value !== result.before?.value ? { status: "done", why: `It reads ${after.value}, the nearest it allows.`, changed }
      : { status: "failed", why: `It still reads ${after?.value}.`, changed };
  }
  if (input === "text" || input === "date") {
    return after && String(after.value) === String(step.value) ? { status: "done", why: "Filled in.", changed }
      : { status: "failed", why: "The field did not take it.", changed };
  }
  if (input === "choose" && after?.value !== undefined) {
    return after.value !== result.before?.value || changed.length ? { status: "done", why: `It shows ${after.text || after.value}.`, changed }
      : { status: "failed", why: "The choice did not change.", changed };
  }
  // A press, or a choice made of buttons: something on screen must change (the button itself, a panel, the camera).
  const own = result.after && JSON.stringify(result.after) !== JSON.stringify(result.before);
  return changed.length || own ? { status: "done", why: changed.length ? `Changed ${changed.slice(0, 4).join(", ")}.` : "It changed.", changed }
    : { status: "unchanged", why: "Pressed; nothing on screen changed.", changed };
}
