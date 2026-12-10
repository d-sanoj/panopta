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
