"""The token of the S2 cell (Google's sphere grid) holding a point, without an S2 library.

Google's Open Buildings 2.5D Temporal files are indexed by level-2 S2 cells, so finding the file for a
place needs only the cell token. This follows the reference implementation: project the point on the
cube face, apply S2's quadratic projection, then walk the Hilbert curve for each level.
"""

import math

_POS_TO_ORIENTATION = (1, 0, 0, 3)
_IJ_TO_POS = ((0, 1, 3, 2), (0, 3, 1, 2), (2, 3, 1, 0), (2, 1, 3, 0))
_MAX = 1 << 30


def _st(w):
    return 0.5 * math.sqrt(1 + 3 * w) if w >= 0 else 1 - 0.5 * math.sqrt(1 - 3 * w)


def cell_token(lat, lon, level):
    """Hex token of the S2 cell at `level` (0-30) containing the point, as S2 writes it (e.g. "3b")."""
    if not 0 <= level <= 30:
        raise ValueError("S2 levels run from 0 to 30.")
    phi, lam = math.radians(lat), math.radians(lon)
    xyz = (math.cos(phi) * math.cos(lam), math.cos(phi) * math.sin(lam), math.sin(phi))
    axis = max(range(3), key=lambda k: abs(xyz[k]))
    face = axis + (3 if xyz[axis] < 0 else 0)
    x, y, z = xyz
    # Only the chosen face's projection: the others divide by a coordinate that may be zero.
    u, v = (lambda: (y / x, z / x), lambda: (-x / y, z / y), lambda: (-x / z, -y / z),
            lambda: (z / x, y / x), lambda: (z / y, -x / y), lambda: (-y / z, -x / z))[face]()
    i = min(_MAX - 1, max(0, int(_st(u) * _MAX)))
    j = min(_MAX - 1, max(0, int(_st(v) * _MAX)))
    orientation, bits = face & 1, 0
    for k in range(level):
        shift = 29 - k
        pos = _IJ_TO_POS[orientation][(((i >> shift) & 1) << 1) | ((j >> shift) & 1)]
        bits = (bits << 2) | pos
        orientation ^= _POS_TO_ORIENTATION[pos]
    cell = (face << 61) | (bits << (61 - 2 * level)) | (1 << (60 - 2 * level))
    return f"{cell:016x}".rstrip("0")
