// Turns the road lines of map tiles into a network that cars can drive without getting stuck.
//
// A vector tile holds drawing lines, not a network: one line runs straight through several junctions, a side
// street may end a metre short of the road it joins, and every line is cut at the tile's edge, a little
// beyond it, where the next tile has cut its own copy. Here lines are clipped to the tile, split wherever
// another road meets them, and their ends at the tile's edge are paired with those of the next tile.
// Nothing here needs a browser, so the worker and the tests use it alike.

const JOIN = 4; // tile units (about 2 m): an end this close to another road joins it
const SEAM = 10; // and the two copies of a road at a tile edge may differ by this much
const CELL = 128;

/** The stretches of a line inside the tile: [{pts: [x, y, ...], startCut, endCut}] (cut = on the tile's edge). */
export function clipLine(line, extent) {
  const runs = [];
  let run = null;
  const close = (cut) => { if (run && run.pts.length > 2) { run.endCut = cut; runs.push(run); } run = null; };
  const onEdge = (x, y) => x <= 0 || y <= 0 || x >= extent || y >= extent;
  for (let i = 2; i < line.length; i += 2) {
    const ax = line[i - 2], ay = line[i - 1], bx = line[i], by = line[i + 1];
    const dx = bx - ax, dy = by - ay;
    if (!dx && !dy) continue;
    let from = 0, to = 1;
    for (const [p, q] of [[-dx, ax], [dx, extent - ax], [-dy, ay], [dy, extent - ay]]) {
      if (p === 0) { if (q < 0) to = -1; } else if (p < 0) from = Math.max(from, q / p); else to = Math.min(to, q / p);
    }
    // A road along the far edge belongs to the next tile, which has it along its near edge.
    const along = (ax === extent && bx === extent) || (ay === extent && by === extent);
    if (from >= to || along) { close(true); continue; }
    const sx = from ? ax + dx * from : ax, sy = from ? ay + dy * from : ay;
    const ex = to < 1 ? ax + dx * to : bx, ey = to < 1 ? ay + dy * to : by;
    if (from > 0) close(true);
    run ??= { pts: [sx, sy], startCut: from > 0 || onEdge(sx, sy), endCut: false };
    run.pts.push(ex, ey);
    if (to < 1) close(true);
  }
  if (run) close(onEdge(run.pts.at(-2), run.pts.at(-1)));
  return runs;
}

/** Roads that meet only at their ends. `lines`: [{cls, oneway, hidden, level, pts}] in tile units. Returns
 *  {roads: [{cls, oneway, hidden, pts, start, end, startSeam, endSeam}], nodes}: start and end number the
 *  junctions, and a seam ({side: "w" | "e" | "n" | "s", at}) says where a road leaves the tile. */
export function splitRoads(lines, extent) {
  const runs = lines.flatMap((line) => clipLine(line.pts, extent).map((run) => ({ ...run, line, cuts: [] })));
  const parent = [];
  const node = () => parent.push(parent.length) - 1;
  const find = (n) => { while (parent[n] !== n) n = parent[n] = parent[parent[n]]; return n; };
  const union = (a, b) => { parent[find(a)] = find(b); };

  // Corners that several lines share are junctions, unless one road only passes over the other.
  const corners = new Map();
  runs.forEach((run, r) => {
    const last = run.pts.length / 2 - 1;
    for (let i = 0; i <= last; i++) {
      if ((i === 0 && run.startCut) || (i === last && run.endCut)) continue;
      const key = run.pts[2 * i] * 1048576 + run.pts[2 * i + 1];
      const list = corners.get(key);
      if (list) list.push([r, i]); else corners.set(key, [[r, i]]);
    }
  });
  const loose = [];
  for (const list of corners.values()) {
    const isEnd = ([r, i]) => i === 0 || i === runs[r].pts.length / 2 - 1;
    if (list.length === 1) {
      if (isEnd(list[0])) { const n = node(); runs[list[0][0]].cuts.push([list[0][1], n]); loose.push([...list[0], n]); }
      continue;
    }
    const ends = list.some(isEnd), groups = new Map();
    for (const [r, i] of list) {
      const level = ends ? 0 : runs[r].line.level ?? 0;
      if (!groups.has(level)) groups.set(level, []);
      groups.get(level).push([r, i]);
    }
    for (const group of groups.values()) if (group.length > 1) { const n = node(); for (const [r, i] of group) runs[r].cuts.push([i, n]); }
  }

  // Ends that touch nothing: join the nearest road when it is within a couple of metres.
  if (loose.length) {
    const grid = new Map();
    runs.forEach(({ pts }, r) => {
      for (let i = 0; i < pts.length / 2 - 1; i++) {
        const x0 = Math.floor((Math.min(pts[2 * i], pts[2 * i + 2]) - JOIN) / CELL), x1 = Math.floor((Math.max(pts[2 * i], pts[2 * i + 2]) + JOIN) / CELL);
        const y0 = Math.floor((Math.min(pts[2 * i + 1], pts[2 * i + 3]) - JOIN) / CELL), y1 = Math.floor((Math.max(pts[2 * i + 1], pts[2 * i + 3]) + JOIN) / CELL);
        for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
          const key = x * 4096 + y, list = grid.get(key);
          if (list) list.push([r, i]); else grid.set(key, [[r, i]]);
        }
      }
    });
    for (const [r, i, n] of loose) {
      const px = runs[r].pts[2 * i], py = runs[r].pts[2 * i + 1];
      let best = null, bestAway = JOIN;
      for (const [s, j] of grid.get(Math.floor(px / CELL) * 4096 + Math.floor(py / CELL)) ?? []) {
        if (s === r) continue;
        const { pts } = runs[s];
        const ax = pts[2 * j], ay = pts[2 * j + 1], dx = pts[2 * j + 2] - ax, dy = pts[2 * j + 3] - ay;
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
        const away = Math.hypot(ax + dx * t - px, ay + dy * t - py);
        if (away < bestAway) { bestAway = away; best = [s, j + t]; }
      }
      if (best) runs[best[0]].cuts.push([best[1], n]);
    }
  }

  const roads = [];
  const seam = (x, y) => (x <= 0 ? { side: "w", at: y } : x >= extent ? { side: "e", at: y } : y <= 0 ? { side: "n", at: x } : { side: "s", at: x });
  for (const { pts, line, cuts, startCut, endCut } of runs) {
    const last = pts.length / 2 - 1;
    const pointAt = (p) => {
      const i = Math.min(last - 1, Math.floor(p)), t = p - i;
      return [pts[2 * i] + (pts[2 * i + 2] - pts[2 * i]) * t, pts[2 * i + 1] + (pts[2 * i + 3] - pts[2 * i + 1]) * t];
    };
    if (startCut) cuts.push([0, node()]);
    if (endCut) cuts.push([last, node()]);
    cuts.sort((a, b) => a[0] - b[0]);
    for (let c = 1; c < cuts.length; c++) {
      const [from, start] = cuts[c - 1], [to, end] = cuts[c];
      const piece = [...pointAt(from)];
      for (let i = Math.floor(from) + 1; i < to; i++) piece.push(pts[2 * i], pts[2 * i + 1]);
      piece.push(...pointAt(to));
      let length = 0;
      for (let i = 2; i < piece.length; i += 2) length += Math.hypot(piece[i] - piece[i - 2], piece[i + 1] - piece[i - 1]);
      if (length < 1) { union(start, end); continue; } // two junctions on one spot are one junction
      roads.push({ cls: line.cls, oneway: line.oneway, lanes: line.lanes, roundabout: line.roundabout, hidden: line.hidden, pts: piece, start, end,
        startSeam: from === 0 && startCut ? seam(piece[0], piece[1]) : null,
        endSeam: to === last && endCut ? seam(piece.at(-2), piece.at(-1)) : null });
    }
  }
  const numbers = new Map();
  const number = (n) => { const root = find(n); if (!numbers.has(root)) numbers.set(root, numbers.size); return numbers.get(root); };
  for (const road of roads) { road.start = number(road.start); road.end = number(road.end); }
  return { roads, nodes: numbers.size };
}

const OPPOSITE = { w: "e", e: "w", n: "s", s: "n" };

/** A tile's network for driving: every road gets `start` and `end` as junctions {ends: [{line, atStart}], twin}. */
export function linkTile(roads, count) {
  const nodes = Array.from({ length: count }, () => ({ ends: [], twin: null, seam: false }));
  const seams = { w: [], e: [], n: [], s: [] };
  for (const line of roads) {
    for (const [side, atStart] of [["start", true], ["end", false]]) {
      const junction = nodes[line[side]];
      junction.ends.push({ line, atStart });
      line[side] = junction;
      const seam = line[`${side}Seam`];
      if (seam) { junction.seam = true; seams[seam.side].push({ at: seam.at, cls: line.cls, node: junction }); }
    }
  }
  return { roads, seams };
}

/** Pair the roads that cross from tile `a` into tile `b`, its neighbour on `side`. */
export function joinTiles(a, b, side) {
  const pairs = [];
  for (const one of a.seams[side]) for (const two of b.seams[OPPOSITE[side]]) {
    const away = Math.abs(one.at - two.at);
    if (away <= SEAM && !one.node.twin && !two.node.twin) pairs.push([away + (one.cls === two.cls ? 0 : 6), one.node, two.node]);
  }
  pairs.sort((x, y) => x[0] - y[0]);
  let joined = 0;
  for (const [, one, two] of pairs) if (!one.twin && !two.twin) { one.twin = two; two.twin = one; joined++; }
  return joined;
}

/** Take a tile out of the network: roads that led into it now end at its edge. */
export function leaveTile(tile) {
  for (const list of Object.values(tile.seams)) for (const { node } of list) if (node.twin) { node.twin.twin = null; node.twin = null; }
}
