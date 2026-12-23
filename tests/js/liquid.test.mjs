import assert from "node:assert/strict";
import test from "node:test";
import { advance, createBody, outline, outlinePath, settle, SIZE } from "../../app/views/static/earth/liquid.js";

const FRAME = 1 / 60;
const box = (loop) => { const xs = loop.filter((_, i) => i % 2 === 0), ys = loop.filter((_, i) => i % 2); return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) }; };
/** Half the liquid's width at a height, right of the pill's centre. */
const reach = (loop, y) => { let most = 0; for (let i = 0; i < loop.length; i += 2) if (Math.abs(loop[i + 1] - y) < 1.2) most = Math.max(most, loop[i]); return most; };

function play(body, frames, each) {
  for (let frame = 0; frame < frames; frame++) { const moving = advance(body, FRAME); const loops = outline(body); each?.(loops, frame, moving); if (!moving) return frame; }
  return frames;
}

test("the drop is one body with the pill in every frame, opening and closing", () => {
  const body = createBody();
  let before = null;
  const check = (loops, frame) => {
    assert.equal(loops.length, 1, `frame ${frame} is in ${loops.length} pieces`);
    const now = box(loops[0]);
    assert.ok(now.left <= -42.9 && now.right >= 42.9 && now.top <= 0.1, "it always covers the pill");
    if (before) for (const side of Object.keys(now)) assert.ok(Math.abs(now[side] - before[side]) < 22, `${side} jumped at frame ${frame}`);
    before = now;
  };
  body.open = true;
  const opened = play(body, 120, check);
  assert.ok(opened > 20 && opened < 75, `opened in ${opened} frames`);
  assert.ok(Math.abs(before.right - 96) < 0.2 && Math.abs(before.bottom - 100) < 0.2, JSON.stringify(before));
  body.open = false;
  const closed = play(body, 120, check);
  assert.ok(closed > 12 && closed < 60, `closed in ${closed} frames`);
  assert.ok(Math.abs(before.bottom - 42) < 0.3, JSON.stringify(before));
});

test("the neck is curved all the way, never a straight stem", () => {
  const body = createBody();
  body.open = true;
  play(body, 90, ([loop]) => {
    const top = body.y.at - body.half.at, gap = top - 42;
    if (gap < 8 || body.left.at < 15) return; // still a drop hanging by its own width
    const widths = [0.15, 0.5, 0.85].map((part) => reach(loop, 42 + gap * part));
    assert.ok(widths[0] > widths[1] + 0.8 && widths[2] > widths[1] + 0.8, `gap ${gap.toFixed(1)}: ${widths.map((one) => one.toFixed(1))}`);
  });
});

test("it can be turned round halfway", () => {
  const body = createBody();
  body.open = true;
  play(body, 12);
  const at = body.y.at;
  body.open = false;
  advance(body, FRAME);
  assert.ok(Math.abs(body.y.at - at) < 12, "it carries on from where it was");
  play(body, 90);
  settle(body);
  assert.equal(outline(body).length, 1);
});

test("the falling drop is round: no part of its sides runs straight down", () => {
  const body = createBody();
  body.open = true;
  play(body, 90, ([loop], frame) => {
    const foot = box(loop).bottom;
    if (foot < 58 || body.left.at > 30) return;
    // From the neck down, the width has to keep changing: at most 9 px of the way at nearly the same width.
    let run = 0, most = 0;
    for (let y = 48; y < foot - 3; y += 1) { run = Math.abs(reach(loop, y + 1) - reach(loop, y)) < 0.12 ? run + 1 : 0; most = Math.max(most, run); }
    assert.ok(most <= 9, `frame ${frame}: ${most} px of straight side`);
  });
});

test("the frost is cut to the same outline, measured from the canvas's corner", () => {
  const loops = outline(createBody()), path = outlinePath(loops);
  assert.match(path, /^M[\d.]+ [\d.]+(L[\d.]+ [\d.]+)+Z$/);
  const xs = [...path.matchAll(/[ML]([\d.]+) /g)].map((one) => Number(one[1])), ys = [...path.matchAll(/ ([\d.]+)/g)].map((one) => Number(one[1]));
  assert.ok(Math.abs(Math.min(...xs) - (SIZE.width / 2 - 43)) < 0.2 && Math.abs(Math.min(...ys) - SIZE.top) < 0.2, path.slice(0, 40));
});
