// Stands in for scene.js and the Cesium bundle in Node tests: any property path is callable and constructible.
const handler = {
  get: (_target, key) => (key === Symbol.toPrimitive ? () => 0 : key === "then" ? undefined : anything),
  apply: () => anything,
  construct: () => anything,
};
const anything = new Proxy(function stub() {}, handler);

export const Cesium = anything;
export default anything;
export const sampleGround = async () => [];
export const groundHeight = async () => 0;
export const BASEMAPS = {};
export const imageryProvider = () => anything;
export const createScene = async () => anything;
