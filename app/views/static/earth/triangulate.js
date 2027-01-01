// Cuts a footprint (an outer ring and any courtyards) into triangles by clipping ears. Cesium's own routine
// comes with the whole 5 MB library, which is too much to load in every building worker.

const cross = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

function signedArea(ring, xs, ys) {
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) area += xs[ring[j]] * ys[ring[i]] - xs[ring[i]] * ys[ring[j]];
  return area / 2;
}

const inTriangle = (ax, ay, bx, by, cx, cy, px, py) =>
  cross(ax, ay, bx, by, px, py) >= 0 && cross(bx, by, cx, cy, px, py) >= 0 && cross(cx, cy, ax, ay, px, py) >= 0;

// Where in `outer` a cut to a courtyard's easternmost corner can start without crossing a wall.
function bridgeAt(outer, hole, xs, ys) {
  const mx = xs[hole], my = ys[hole];
  let best = -1, reach = Infinity;
  for (let i = 0; i < outer.length; i++) {
    const a = outer[i], b = outer[(i + 1) % outer.length];
    if ((ys[a] > my) === (ys[b] > my)) continue;
    const x = xs[a] + (my - ys[a]) * (xs[b] - xs[a]) / (ys[b] - ys[a]);
    if (x >= mx && x < reach) { reach = x; best = xs[a] > xs[b] ? i : (i + 1) % outer.length; }
  }
  if (best < 0) return -1;
  // A corner that pokes in between is the one that can be seen; of several, the one closest to due east.
  const px = xs[outer[best]], py = ys[outer[best]], above = py > my;
  let flattest = Math.abs(py - my) / ((px - mx) || 1e-12);
  for (let i = 0; i < outer.length; i++) {
    const x = xs[outer[i]], y = ys[outer[i]];
    if (x < mx || (x === px && y === py)) continue;
    const hit = above ? inTriangle(mx, my, reach, my, px, py, x, y) : inTriangle(mx, my, px, py, reach, my, x, y);
    const slope = Math.abs(y - my) / ((x - mx) || 1e-12);
    if (hit && slope < flattest) { flattest = slope; best = i; }
  }
  // An earlier cut leaves two corners on one spot: take the one whose inside faces this courtyard.
  const x = xs[outer[best]], y = ys[outer[best]], n = outer.length;
  for (let i = 0; i < n; i++) {
    if (xs[outer[i]] !== x || ys[outer[i]] !== y) continue;
    const a = outer[(i + n - 1) % n], c = outer[(i + 1) % n];
    const afterA = cross(xs[a], ys[a], x, y, mx, my) > 0, beforeC = cross(x, y, xs[c], ys[c], mx, my) > 0;
    if (cross(xs[a], ys[a], x, y, xs[c], ys[c]) > 0 ? afterA && beforeC : afterA || beforeC) return i;
  }
  return best;
}

/** `rings` are flat [lon, lat, ...] lists, the outline first. Returns indices into all their points in order. */
export function triangulate(rings, cosLat = 1) {
  const xs = [], ys = [], loops = [];
  const [west, south] = rings[0];
  for (const ring of rings) {
    const loop = [];
    for (let i = 0; i < ring.length; i += 2) {
      loop.push(xs.length);
      xs.push((ring[i] - west) * 111320 * cosLat);
      ys.push((ring[i + 1] - south) * 110540);
    }
    loops.push(loop);
  }
  let outline = loops[0];
  if (outline.length < 3) return [];
  if (signedArea(outline, xs, ys) < 0) outline = outline.slice().reverse();
  const east = (loop) => loop.reduce((best, at, i) => (xs[at] > xs[loop[best]] ? i : best), 0);
  const holes = loops.slice(1).filter((loop) => loop.length >= 3)
    .map((loop) => (signedArea(loop, xs, ys) > 0 ? loop.slice().reverse() : loop))
    .map((loop) => ({ loop, from: east(loop) })).sort((a, b) => xs[b.loop[b.from]] - xs[a.loop[a.from]]);
  for (const { loop, from } of holes) {
    const at = bridgeAt(outline, loop[from], xs, ys);
    if (at < 0) continue; // a courtyard outside its own building
    outline = [...outline.slice(0, at + 1), ...loop.slice(from), ...loop.slice(0, from + 1), ...outline.slice(at)];
  }

  const n = outline.length;
  const next = outline.map((_, i) => (i + 1) % n), prev = outline.map((_, i) => (i + n - 1) % n);
  const X = outline.map((at) => xs[at]), Y = outline.map((at) => ys[at]);
  const turn = (i) => cross(X[prev[i]], Y[prev[i]], X[i], Y[i], X[next[i]], Y[next[i]]);
  const isEar = (i) => {
    const a = prev[i], c = next[i];
    for (let p = next[c]; p !== a; p = next[p]) {
      if ((X[p] === X[a] && Y[p] === Y[a]) || (X[p] === X[c] && Y[p] === Y[c]) || (X[p] === X[i] && Y[p] === Y[i])) continue;
      if (turn(p) <= 0 && inTriangle(X[a], Y[a], X[i], Y[i], X[c], Y[c], X[p], Y[p])) return false;
    }
    return true;
  };
  const out = [];
  let left = n, i = 0, tried = 0, strict = true;
  while (left > 2) {
    const bend = turn(i);
    // A straight corner covers nothing. After a full round without an ear the outline crosses itself:
    // cut any outward corner and go on, so a badly drawn building still gets a roof.
    if (Math.abs(bend) < 1e-9 || (bend > 0 && (!strict || isEar(i))) || tried > left * 2) {
      if (bend > 1e-9) out.push(outline[prev[i]], outline[i], outline[next[i]]);
      next[prev[i]] = next[i];
      prev[next[i]] = prev[i];
      left--;
      i = next[next[i]];
      tried = 0;
      strict = true;
    } else {
      i = next[i];
      if (++tried > left) strict = false;
    }
  }
  return out;
}
