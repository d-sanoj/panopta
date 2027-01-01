"""Bake the curling logo into plain vector outlines: scripts/panopta-curl.svg → earth/panopta-loading.svg.

The drawing melts the dot into the body with a blur filter and a hard threshold. A browser runs a filter on pixels, and
that threshold leaves its edges without any smoothing, so the mark looked jagged, worst at the size of the corner logo.
Here the melted outline of each frame is worked out once and written as curves, which are sharp at every size. Away
from a join the frames are the drawing's own curves, so the still logo and the first frame are the same shape.

    uv run --with numpy --with scipy --with scikit-image --with shapely python scripts/build_loading_logo.py
"""

import re
from pathlib import Path

import numpy as np
from scipy.ndimage import gaussian_filter
from shapely import Polygon, contains_xy, unary_union
from shapely.geometry import MultiPolygon
from skimage.measure import find_contours

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "scripts" / "panopta-curl.svg"
OUT = ROOT / "app" / "views" / "static" / "earth" / "panopta-loading.svg"
SECONDS, FRAMES = 1.8, 108          # 60 frames a second
BLUR = 18                           # the filter's own blur, in the drawing's units
FAR, NEAR = 75, 25                  # the melting starts when the dot is this near the body, and is full from here
SPECK = 700                         # the smallest hole worth drawing, in square units: 5 px across on the loading screen
CELL = 2                            # units per cell of the grid the melted shape is measured on
TOLERANCE = 0.35                    # units a curve may stray from the measured outline: 0.05 px on the loading screen


def values(block, name):
    return re.search(rf'attributeName="{name}"[^>]*?values="([^"]+)"', block, re.S)[1].split(";")


def numbers(d):
    return np.array([float(n) for n in re.findall(r"-?\d+(?:\.\d+)?", d)]).reshape(-1, 2)


def at(keys, time):
    """The keyframes' value at a time from 0 to 1, in between in a straight line, as the browser does it."""
    place = time * (len(keys) - 1)
    low = min(int(place), len(keys) - 2)
    return keys[low] + (keys[low + 1] - keys[low]) * (place - low)


def flatten(points, steps=60):
    t = np.linspace(0, 1, steps, endpoint=False)[:, None]
    parts = []
    for i in range(0, len(points) - 1, 3):
        a, b, c, d = points[i:i + 4]
        parts.append((1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t ** 2 * c + t ** 3 * d)
    return np.concatenate(parts)


def write(points):
    text = [f"{round(x, 1):g} {round(y, 1):g}" for x, y in points]
    return "M" + text[0] + "".join("C" + " ".join(text[i:i + 3]) for i in range(1, len(text), 3)) + "Z"


def ellipse(cx, cy, rx, ry):
    k = 0.5522847
    unit = [(1, 0), (1, k), (k, 1), (0, 1), (-k, 1), (-1, k), (-1, 0), (-1, -k), (-k, -1), (0, -1), (k, -1), (1, -k), (1, 0)]
    return np.array([(cx + rx * x, cy + ry * y) for x, y in unit])


def fit(points, start, end):
    """Cubic curves through a run of points, given the directions at its ends (Schneider's method)."""
    if len(points) < 3:
        reach = np.linalg.norm(points[-1] - points[0]) / 3
        return [points[0], points[0] + start * reach, points[-1] + end * reach, points[-1]]
    steps = np.linalg.norm(np.diff(points, axis=0), axis=1)
    t = np.concatenate([[0], np.cumsum(steps)]) / steps.sum()
    for _ in range(4):
        b = np.array([(1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t ** 2, t ** 3])
        rest = points - np.outer(b[0] + b[1], points[0]) - np.outer(b[2] + b[3], points[-1])
        a1, a2 = np.outer(b[1], start), np.outer(b[2], end)
        matrix = np.array([[np.sum(a1 * a1), np.sum(a1 * a2)], [np.sum(a1 * a2), np.sum(a2 * a2)]])
        reach = np.linalg.lstsq(matrix, np.array([np.sum(a1 * rest), np.sum(a2 * rest)]), rcond=None)[0]
        chord = np.linalg.norm(points[-1] - points[0])
        if min(reach) < chord * 0.02 or max(reach) > chord * 4:
            reach = [chord / 3, chord / 3]
        curve = np.array([points[0], points[0] + start * reach[0], points[-1] + end * reach[1], points[-1]])
        off = b.T @ curve - points
        worst = np.linalg.norm(off, axis=1)
        if worst.max() < TOLERANCE:
            return list(curve)
        first = 3 * ((1 - t) ** 2)[:, None] * (curve[1] - curve[0]) + 6 * ((1 - t) * t)[:, None] * (curve[2] - curve[1]) + 3 * (t ** 2)[:, None] * (curve[3] - curve[2])
        t = np.clip(t - np.sum(off * first, axis=1) / np.maximum(np.sum(first * first, axis=1), 1e-9), 0, 1)
        t = np.maximum.accumulate(t)
    split = int(np.clip(worst.argmax(), 1, len(points) - 2))
    way = points[min(split + 2, len(points) - 1)] - points[max(split - 2, 0)]
    way = way / max(np.linalg.norm(way), 1e-9)
    return fit(points[:split + 1], start, -way) + fit(points[split:], way, end)[1:]


def smooth(ring):
    """A closed outline as curves: evenly spaced points, then curves through four stretches of it."""
    ring = np.asarray(ring)[:-1]
    closed = np.vstack([ring, ring[:1]])
    along = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(closed, axis=0), axis=1))])
    count = max(40, int(along[-1] / 3))
    even = np.stack([np.interp(np.linspace(0, along[-1], count, endpoint=False), along, closed[:, i]) for i in (0, 1)], axis=1)
    even = sum(weight * np.roll(even, shift, axis=0) for shift, weight in ((-2, 1), (-1, 4), (0, 6), (1, 4), (2, 1))) / 16
    ways = np.roll(even, -2, axis=0) - np.roll(even, 2, axis=0)
    ways /= np.linalg.norm(ways, axis=1)[:, None]
    marks = [count * i // 4 for i in range(4)] + [count]
    result = []
    for a, b in zip(marks, marks[1:]):
        run = np.vstack([even, even[:1]])[a:b + 1]
        result += fit(run, ways[a], -ways[b % count])[0 if not result else 1:]
    return result


def melted(body, dot, blur):
    """The body and the dot joined as the filter joins them, and never less than the two shapes themselves."""
    both = unary_union([body, dot])
    side = np.arange(0, 1024, CELL) + CELL / 2
    inside = np.zeros((len(side), len(side)))
    for dx in (-0.25, 0.25):
        for dy in (-0.25, 0.25):
            inside += contains_xy(both, *np.meshgrid(side + dx * CELL, side + dy * CELL)) / 4
    field = gaussian_filter(inside, blur / CELL)
    rings = [Polygon(np.array(ring)[:, ::-1] * CELL + CELL / 2) for ring in find_contours(field, 0.5) if len(ring) > 8]
    # Closed and opened a little, so that the seam between the two leaves no corner.
    return unary_union([both, *rings]).buffer(5).buffer(-10).buffer(5)


def open_eye(d):
    """The hole of the P, or a single point while it is too small to be seen as one: it left a speck on the body."""
    points = numbers(d)
    if Polygon(flatten(points)).area >= SPECK:
        return d.strip()
    return write(np.repeat(points.mean(axis=0)[None], len(points), axis=0))


def main():
    text = SOURCE.read_text()
    body_text, rest = re.search(r"<g filter.*?>(.*?)<ellipse(.*)", text, re.S).groups()
    bodies = [numbers(d) for d in values(body_text, "d")]
    dots = np.stack([[float(v) for v in values(rest, name)] for name in ("cx", "cy", "rx", "ry")], axis=1)
    eye = re.search(r'<path fill="#f4c14b".*?</path>', rest, re.S)[0]
    eye = re.sub(r"\s+", " ", re.sub(r'(?<=values=")[^"]+', lambda found: ";".join(open_eye(d) for d in found[0].split(";")), eye))
    frames, times = [], []
    for i in range(FRAMES):
        time = i / FRAMES
        points, dot = at(bodies, time), ellipse(*at(list(dots), time))
        body, spot = Polygon(flatten(points)).buffer(0), Polygon(flatten(dot))
        near = float(np.clip((FAR - body.distance(spot)) / (FAR - NEAR), 0, 1))
        blur = BLUR * near * near * (3 - 2 * near)
        if blur < 1:
            d = write(points) + write(dot)
        else:
            shape = melted(body, spot, blur)
            parts = shape.geoms if isinstance(shape, MultiPolygon) else [shape]
            d = "".join(write(smooth(ring.coords)) for part in parts if part.area > 60 for ring in [part.exterior, *(r for r in part.interiors if Polygon(r).area > 60)])
        if not frames or d != frames[-1]:
            frames.append(d)
            times.append(f"{time:.4f}".rstrip("0").rstrip(".") or "0")
    OUT.write_text(f'''<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 1024 1024" role="img" aria-label="Loading Panopta">
<!-- Written by scripts/build_loading_logo.py from scripts/panopta-curl.svg. Outlines only: a filter would draw it in pixels. -->
<circle cx="512" cy="512" r="486.5" fill="#f4c14b"/>
<path d="{frames[0]}"><animate attributeName="d" dur="{SECONDS}s" repeatCount="indefinite" calcMode="discrete" keyTimes="{";".join(times)}" values="{";".join(frames)}"/></path>
{eye}
</svg>
''')
    print(f"{len(frames)} different frames, {OUT.stat().st_size // 1024} kB")


if __name__ == "__main__":
    main()
