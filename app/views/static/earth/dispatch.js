// The dispatcher: the one way a connected app reaches the page's own functions. It carries out two kinds of thing, both
// named in advance: an action from the server's list, with the arguments that list allows, and a control from
// control-catalog.js. It runs no code, opens no address and reads no property a caller names. The search box is never
// given it.

const KINDS = { string: (v) => typeof v === "string", number: (v) => typeof v === "number" && Number.isFinite(v), integer: (v) => Number.isInteger(v),
  boolean: (v) => typeof v === "boolean", array: Array.isArray, object: (v) => v !== null && typeof v === "object" && !Array.isArray(v) };

/** The arguments that may be used, or an error that says what is allowed. */
export function checkArguments(name, spec, given = {}) {
  if (!KINDS.object(given)) throw new Error(`${name} takes named arguments.`);
  const args = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== null && value !== undefined));
  const known = spec.properties ?? {};
  const extra = Object.keys(args).find((key) => !Object.hasOwn(known, key));
  if (extra) throw new Error(`${name} has no ${extra}. Its arguments: ${Object.keys(known).join(", ") || "none"}.`);
  const missing = (spec.required ?? []).filter((key) => args[key] === undefined || args[key] === "");
  if (missing.length) throw new Error(`${name} needs ${missing.join(", ")}.`);
  for (const [key, value] of Object.entries(args)) {
    const want = known[key];
    if (want.type && !KINDS[want.type]?.(value)) throw new Error(`${name}: ${key} must be ${want.type === "array" ? "a list" : `a ${want.type}`}.`);
    const choices = want.enum ?? want.items?.enum;
    const wrong = choices && [value].flat().find((one) => !choices.includes(one));
    if (wrong !== undefined) throw new Error(`${name}: ${key} ${JSON.stringify(wrong)} is not allowed; use one of ${choices.join(", ")}.`);
    if (value < want.minimum || value > want.maximum) throw new Error(`${name}: ${key} must be between ${want.minimum} and ${want.maximum}.`);
  }
  return args;
}

/**
 * `actions` are the page's functions, `specs()` the server's list of those that may be asked for and what each takes,
 * `operator` works a named control. One that deletes or costs money is left to the person: an app's word is not their yes.
 */
export function createDispatcher({ actions, specs, operator }) {
  return {
    async act(name, given) {
      const allowed = await specs();
      if (!Object.hasOwn(allowed, name) || !Object.hasOwn(actions, name)) throw new Error(`There is no action called ${name}.`);
      return await actions[name](checkArguments(name, allowed[name], given)) ?? { ok: true };
    },
    async use(id, value) {
      const result = await operator.operate({ control: String(id ?? ""), value: value ?? undefined });
      if (result.needsConfirm) return { ok: false, needs: "yes", note: result.note };
      return { ok: result.ok !== false, ...(result.already ? { changed: false } : {}), note: result.note, now: result.after ?? null };
    },
  };
}
