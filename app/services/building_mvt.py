"""Reduce an Overture tile to the MVT layers and attributes used to draw it."""

import gzip
import math
import struct
from io import BytesIO

from app.services.pmtiles import _varint

KEYS = frozenset(b"id building_id has_parts @name @height_source class subtype height min_height num_floors "
                 b"min_floor roof_shape roof_height roof_direction roof_orientation roof_color roof_material "
                 b"facade_color facade_material is_underground".split())
MAX_DECODED = 48 * 1024 * 1024


def fields(src):
    pos = 0
    while pos < len(src):
        start = pos
        tag, pos = _varint(src, pos)
        wire = tag & 7
        if wire == 0:
            value, pos = _varint(src, pos)
        elif wire == 2:
            size, pos = _varint(src, pos)
            end = pos + size
            if end > len(src):
                raise ValueError("truncated MVT field")
            value = src[pos:end]
            pos = end
        elif wire in (1, 5):
            pos += 8 if wire == 1 else 4
            value = src[start:pos]
        else:
            raise ValueError("unsupported MVT wire type")
        if pos > len(src) or tag < 8:
            raise ValueError("invalid MVT field")
        yield tag, value, src[start:pos]


def varint(value):
    out = bytearray()
    while value > 127:
        out.append((value & 127) | 128)
        value >>= 7
    out.append(value)
    return bytes(out)


def packed(tag, value):
    return varint(tag) + varint(len(value)) + value


def lean_layer(layer):
    records = list(fields(layer))
    if next((value for tag, value, _ in records if tag == 10), None) not in (b"building", b"building_part"):
        return None
    keys = [value for tag, value, _ in records if tag == 26]
    values = [value for tag, value, _ in records if tag == 34]
    keep = {i: key for i, key in enumerate(keys) if key in KEYS}
    new_keys = {key: i for i, key in enumerate(keep)}
    new_values = {}
    result = bytearray()
    for tag, feature, raw in records:
        if tag in (26, 34):
            continue
        if tag != 18:
            result.extend(raw)
            continue
        result_feature = bytearray()
        for feature_tag, tags, raw_field in fields(feature):
            if feature_tag != 18:
                result_feature.extend(raw_field)
                continue
            kept = bytearray()
            pos = 0
            while pos < len(tags):
                key, pos = _varint(tags, pos)
                value, pos = _varint(tags, pos)
                if key in new_keys and value < len(values):
                    kept.extend(varint(new_keys[key]))
                    kept.extend(varint(new_values.setdefault(value, len(new_values))))
            if kept:
                result_feature.extend(packed(18, kept))
        result.extend(packed(18, result_feature))
    for key in keep.values():
        result.extend(packed(26, key))
    for index in new_values:
        result.extend(packed(34, values[index]))
    return result


def compact(body):
    if not body:
        return body
    with gzip.GzipFile(fileobj=BytesIO(body)) as stream:
        decoded = stream.read(MAX_DECODED + 1)
    if len(decoded) > MAX_DECODED:
        raise ValueError("expanded MVT exceeds its size limit")
    out = bytearray()
    for tag, value, _ in fields(memoryview(decoded)):
        if tag == 26:
            layer = lean_layer(value)
            if layer:
                out.extend(packed(26, layer))
    return gzip.compress(out, compresslevel=5, mtime=0) if out else b""


def _zigzag(n):
    return (n >> 1) ^ -(n & 1)


def _packed_varints(data):
    out, pos = [], 0
    while pos < len(data):
        value, shift = 0, 0
        while True:
            byte = data[pos]
            pos += 1
            value |= (byte & 127) << shift
            shift += 7
            if byte < 128:
                break
        out.append(value)
    return out


def _value(raw):
    """One MVT Value message as a Python value."""
    for tag, value, whole in fields(raw):
        if tag == 10:  # string
            return value.decode("utf-8", "replace")
        if tag == 17:  # float
            return struct.unpack("<f", whole[-4:])[0]
        if tag == 25:  # double
            return struct.unpack("<d", whole[-8:])[0]
        if tag in (32, 40):  # int64, uint64
            return value
        if tag == 48:  # sint64
            return _zigzag(value)
        if tag == 56:  # bool
            return bool(value)
    return None


def point_features(body, layer_name, z, x, y):
    """Yield longitude, latitude, and properties for each point in a vector tile layer."""
    for tag, layer, _ in fields(body):
        if tag != 26:  # Tile.layers
            continue
        records = list(fields(layer))
        if next((value for t, value, _ in records if t == 10), None) != layer_name:
            continue
        keys = [value.decode() for t, value, _ in records if t == 26]
        values = [_value(value) for t, value, _ in records if t == 34]
        extent = next((value for t, value, _ in records if t == 40), 4096)
        scale = 2 ** z
        for t, feature, _ in records:
            if t != 18:  # Layer.features
                continue
            tags, geometry, kind = [], [], None
            for ft, fv, _ in fields(feature):
                if ft == 18:
                    tags = _packed_varints(fv)
                elif ft == 34:  # Feature.geometry
                    geometry = _packed_varints(fv)
                elif ft == 24:
                    kind = fv
            if kind != 1 or len(geometry) < 3 or geometry[0] & 7 != 1:  # a point: MoveTo(1)
                continue
            props = {keys[tags[i]]: values[tags[i + 1]] for i in range(0, len(tags) - 1, 2)
                     if tags[i] < len(keys) and tags[i + 1] < len(values)}
            px, py = _zigzag(geometry[1]), _zigzag(geometry[2])
            lon = (x + px / extent) / scale * 360 - 180
            n = math.pi - 2 * math.pi * (y + py / extent) / scale
            lat = math.degrees(math.atan(math.sinh(n)))
            yield lon, lat, props
