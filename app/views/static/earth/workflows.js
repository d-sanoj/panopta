import { distanceKm, getJSON } from "./net.js";
import { control } from "./controls.js";

function node(tag, text) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  return element;
}

const clock = (value) => new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium", timeStyle: "short", timeZone: "UTC",
}).format(new Date(value)) + " UTC";

export function satellitePasses(api, { lat, lon }, norad, signal) {
  const params = new URLSearchParams({ lat: Math.max(-85, Math.min(85, lat)).toFixed(4), lon: lon.toFixed(4) });
  return getJSON(`${api}/satellites/${norad}/passes?${params}`, { signal });
}

export function createWorkflows({ api, earth, layers, inspect }) {
  const panel = node("section");
  panel.className = "viewport-context";
  const form = node("form");
  const method = control("workflow.method", node("select"));
  method.setAttribute("aria-label", "Workflow");
  method.className = "filter";
  method.add(new Option("Next satellite passes", "passes"));
  method.add(new Option("Public cameras near the view", "cameras"));
  const source = control("workflow.source", node("select"));
  source.className = "filter";
  source.setAttribute("aria-label", "Camera source");
  const parameter = control("workflow.value", node("input"));
  parameter.className = "filter";
  parameter.type = "number";
  parameter.required = true;
  const label = node("label", "NORAD ID");
  const field = node("span");
  label.replaceChildren(field, parameter);
  const status = node("p");
  status.className = "drawer-note";
  status.setAttribute("role", "status");
  const runButton = control("workflow.run", node("button", "Run at map center"));
  runButton.className = "button is-primary";
  const cancel = control("workflow.cancel", node("button", "Cancel"));
  cancel.type = "button";
  cancel.className = "button";
  cancel.hidden = true;
  const buttons = node("div");
  buttons.className = "actions";
  buttons.append(runButton, cancel);
  form.append(method, source, label, buttons);
  const records = node("ul");
  const history = node("ul");
  panel.append(form, status, records, node("h3", "Recent runs"), history);
  let inFlight = null;
  let runs = [];

  function setMethod() {
    const passes = method.value === "passes";
    source.hidden = passes;
    field.textContent = passes ? "NORAD ID" : "Radius in km";
    parameter.value = String(passes ? 25544 : 25);
    parameter.min = "1";
    parameter.max = passes ? "999999" : "300";
  }

  function render(run) {
    status.textContent = run.note;
    records.replaceChildren(...run.rows.map((row) => {
      const item = node("li");
      if (row.open) {
        const open = control("workflow.result", node("button", row.label));
        open.type = "button";
        open.className = "link";
        open.onclick = row.open;
        item.append(open);
      } else {
        item.append(node("strong", row.label));
      }
      item.append(node("small", row.sub));
      return item;
    }));
  }

  function addRun(run) {
    runs = [run, ...runs].slice(0, 12);
    history.replaceChildren(...runs.map((entry) => {
      const row = node("li");
      const button = control("workflow.history", node("button", entry.title));
      button.type = "button";
      button.className = "link";
      button.addEventListener("click", () => render(entry));
      row.append(button, node("small", `${entry.scope} · ${entry.state}`));
      return row;
    }));
    render(run);
  }

  async function runPasses(center, norad, signal) {
    const data = await satellitePasses(api, center, norad, signal);
    const rows = data.passes.map((pass) => ({
      label: `${clock(pass.peak)} · ${pass.peak_elevation}° ${pass.peak_direction}`,
      sub: `${pass.visible ? "Potentially visible" : "Outside visibility criteria"} · Rise ${clock(pass.rise)} · Set ${clock(pass.set)}`,
    }));
    return { title: data.name, rows, note: rows.length ? data.note : "No qualifying passes in the next 48 hours." };
  }

  async function runCameras(center, layer, radius, signal) {
    const state = layers.state(layer.id);
    if (!state) throw new Error("Choose a public camera source.");
    const { lat, lon } = center;
    const params = layer.local ? `?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}` : "";
    const data = await getJSON(`${api}/layers/${layer.id}/features${params}`, { signal });
    const nearby = (data.features ?? []).filter((feature) => feature.geometry?.type === "Point" &&
      (feature.properties.photo || feature.properties["Live HLS"])).map((feature) => {
      const [lon, lat] = feature.geometry.coordinates;
      return { feature, lon, lat, distance: distanceKm(center, { lon, lat }) };
    }).filter(({ distance }) => distance <= radius).sort((a, b) => a.distance - b.distance);
    const rows = nearby.slice(0, 40).map(({ feature, lon, lat, distance }) => ({
      label: feature.properties.title,
      sub: `${distance.toFixed(1)} km · ${feature.properties["Live HLS"] ? "Live video" : "Snapshot"}`,
      open() {
        layers.setLayer(layer.id, true);
        earth.flyTo({ lon, lat, range: 650, pitch: -45 });
        inspect(layer, feature);
      },
    }));
    return { title: layer.name, rows, note: `${nearby.length} cameras within ${radius} km${nearby.length > rows.length ? " · closest 40 shown" : ""}${data.stale ? " · cached" : ""}` };
  }

  method.addEventListener("change", setMethod);
  cancel.addEventListener("click", () => inFlight?.abort());
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (inFlight) return;
    const controller = new AbortController();
    inFlight = controller;
    const center = earth.center();
    const scope = `${center.lat.toFixed(3)}°, ${center.lon.toFixed(3)}°`;
    const passes = method.value === "passes";
    const camera = layers.state(source.value)?.layer;
    if (!passes && !camera) {
      status.textContent = "Choose a public camera source.";
      inFlight = null;
      return;
    }
    status.textContent = "Running…";
    records.replaceChildren();
    runButton.disabled = true;
    cancel.hidden = false;
    try {
      const options = AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]);
      const value = parameter.valueAsNumber;
      const result = passes ? await runPasses(center, value, options) : await runCameras(center, camera, value, options);
      if (controller.signal.aborted) throw controller.signal.reason;
      addRun({ ...result, state: "Complete", scope });
    } catch (error) {
      const cancelled = controller.signal.aborted;
      addRun({ title: passes ? "Satellite passes" : camera.name, scope, rows: [],
        state: cancelled ? "Cancelled" : "Failed", note: cancelled ? "Run cancelled." : error.message });
    } finally {
      inFlight = null;
      runButton.disabled = false;
      cancel.hidden = true;
    }
  });
  setMethod();
  return { open() {
    if (!source.options.length) {
      for (const layer of layers.catalog.filter((item) => item.category === "Cameras" && item.mode === "data")) {
        source.add(new Option(layer.name, layer.id));
      }
    }
    return panel;
  } };
}
