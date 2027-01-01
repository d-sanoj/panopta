// Runs liquid.js away from the page's own thread. The first message brings the canvas, the others what to do;
// back goes the outline of every frame.
import { runLiquid } from "./liquid.js";

let tell = null;
addEventListener("message", ({ data }) => {
  if (data.canvas) tell = runLiquid(data.canvas, (path) => postMessage(path)); else tell?.(data);
});
