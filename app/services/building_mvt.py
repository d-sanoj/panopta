"""Reduce an Overture tile to the MVT layers and attributes used to draw it."""

import gzip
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
