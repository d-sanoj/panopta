// Store only the bounded query parameters of successful reads. Never persist scripts, responses or credentials.
const STORAGE_KEY = "panopta.workspace.queries.v1";
const validName = (value) => typeof value === "string" && value.trim() && value.length <= 64;

export function createPlans(storage) {
  function read() {
    const stored = storage().getItem(STORAGE_KEY);
    if (!stored) return new Map();
    const entries = JSON.parse(stored);
    if (!Array.isArray(entries) || entries.length > 12) throw new Error("Invalid saved query list.");
    return new Map(entries);
  }

  function write(plans) {
    const json = JSON.stringify([...plans]);
    if (json.length > 32000 || plans.size > 12) throw new Error("Saved queries are full. Remove one before saving another.");
    storage().setItem(STORAGE_KEY, json);
  }

  function save(name, group, groups) {
    if (!validName(name)) throw new Error("Give the workflow a short name.");
    const plans = read();
    if (plans.has(name)) throw new Error("That workflow name is in use.");
    const steps = [];
    const seen = new Set();
    while (group) {
      const options = groups.get(group)?.options;
      if (!options || seen.has(group) || steps.length >= 5) throw new Error("Save a chain of up to five distinct existing queries.");
      seen.add(group);
      steps.unshift([group, options]);
      group = options.around;
    }
    if (!steps.length) throw new Error("Choose a group to save.");
    plans.set(name, steps);
    write(plans);
  }

  function remove(name) {
    const plans = read();
    if (!plans.delete(name)) throw new Error("Unknown workflow.");
    write(plans);
  }

  async function replay(name, groups, watches, maxGroups, query, signal) {
    const steps = read().get(name);
    if (!Array.isArray(steps) || !steps.length || steps.length > 5) throw new Error("Choose an existing workflow.");
    const staged = new Map();
    for (const [group, options] of steps) {
      if (!validName(group) || !options?.layer || watches.has(group)) throw new Error("Invalid or watched group. Stop any watch before replay.");
      if (new Set([...groups.keys(), ...staged.keys(), group]).size > maxGroups) throw new Error("Clear space in the workspace before replay.");
      const next = await query(options, signal, staged);
      signal.throwIfAborted();
      if (!next.items.length || next.stale) throw new Error("No fresh matches in " + group + ". Existing groups kept.");
      staged.set(group, { ...next, options });
    }
    // Commit together so an interrupted provider cannot leave half a spatial join behind.
    for (const [key, value] of staged) groups.set(key, value);
    return steps.at(-1)[0];
  }

  return { save, remove, replay, list: () => [...read().keys()] };
}
