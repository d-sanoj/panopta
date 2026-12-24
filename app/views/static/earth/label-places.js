// Finds each label a place where it covers no other label and no marker. Pure, so it is easy to test.

const AROUND = [[1, 0], [-1, 0], [0, -1], [0, 1]], ALONE = [[0, 0], [0, -1], [0, 1], [1, 0], [-1, 0]];

/**
 * Give each label a place that covers no other label or marker. Boxes are in pixels: [{ x, y, radius, width, height }],
 * most important first. Returns [x sign, y sign] for each, or null where none is free and the label waits until there is room.
 */
export function placeLabels(boxes) {
  const taken = [], cells = new Map();
  const size = 160;
  const near = ([l, t, r, b]) => {
    const found = new Set();
    for (let x = Math.floor(l / size); x <= Math.floor(r / size); x++) for (let y = Math.floor(t / size); y <= Math.floor(b / size); y++) for (const at of cells.get(`${x},${y}`) ?? []) found.add(at);
    return found;
  };
  const add = (box, owner) => {
    const at = taken.push([box, owner]) - 1;
    for (let x = Math.floor(box[0] / size); x <= Math.floor(box[2] / size); x++) for (let y = Math.floor(box[1] / size); y <= Math.floor(box[3] / size); y++) {
      const key = `${x},${y}`;
      (cells.get(key) ?? cells.set(key, []).get(key)).push(at);
    }
  };
  const free = (box, owner) => ![...near(box)].some((at) => {
    const [[l, t, r, b], other] = taken[at];
    return other !== owner && box[0] < r && box[2] > l && box[1] < b && box[3] > t;
  });
  boxes.forEach((one, owner) => add([one.x - one.radius, one.y - one.radius, one.x + one.radius, one.y + one.radius], owner));
  return boxes.map((one, owner) => {
    for (const [h, v] of one.radius ? AROUND : ALONE) {
      const gap = one.radius ? one.radius + 4 : h ? one.width / 2 - 20 : 8;
      const left = h > 0 ? one.x + gap : h < 0 ? one.x - gap - one.width : one.x - one.width / 2;
      const top = v > 0 ? one.y + gap : v < 0 ? one.y - gap - one.height : one.y - one.height / 2;
      const box = [left, top, left + one.width, top + one.height];
      if (!free(box, owner)) continue;
      add(box, owner);
      return [h, v];
    }
    return null;
  });
}
