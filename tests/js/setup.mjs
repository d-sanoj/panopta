// Loaded with `node --import ./tests/js/setup.mjs --test 'tests/js/*.test.mjs'`. The browser modules import
// scene.js (and through it the vendored Cesium), which needs a page and a GPU; the pure functions under test
// do not, so those two modules resolve to a stub whose every property is a harmless callable object.
import { registerHooks } from "node:module";

const STUB = new URL("./cesium-stub.mjs", import.meta.url).href;

registerHooks({
  resolve(specifier, context, next) {
    if (/(^|\/)scene\.js$/.test(specifier) || /vendor\/cesium\/index\.js$/.test(specifier)) return { url: STUB, shortCircuit: true };
    return next(specifier, context);
  },
});

// The speed tests hold on a desktop computer. TEST_SLOWER=4 lets a slower one take four times as long, by letting its clock
// run four times slower for the tests and the modules alike.
const slower = Number(process.env.TEST_SLOWER || 1);
if (slower > 1) {
  const now = performance.now.bind(performance);
  performance.now = () => now() / slower;
  performance.real = () => { performance.now = now; }; // for a file that tests waiting itself: timers keep their own time
}
