"""A small GRIB2 reader for NOAA GFS fields on a regular latitude/longitude grid.

It handles what the NOMADS GFS filter returns for surface wind: grid template 3.0 and either
simple packing (5.0) or complex packing with spatial differencing (5.3), without a bitmap.
"""

import struct


class GribError(ValueError):
    pass


def _signed(raw, width):
    """GRIB2 stores signed integers as sign and magnitude, not two's complement."""
    sign = 1 << (width * 8 - 1)
    return -(raw & (sign - 1)) if raw & sign else raw


class BitReader:
    def __init__(self, data):
        self.value = int.from_bytes(data, "big")
        self.total = len(data) * 8
        self.position = 0

    def read(self, bits):
        if bits == 0:
            return 0
        shift = self.total - self.position - bits
        if shift < 0:
            raise GribError("Packed data ended early.")
        self.position += bits
        return (self.value >> shift) & ((1 << bits) - 1)

    def read_many(self, count, bits):
        return [self.read(bits) for _ in range(count)]

    def align(self):
        self.position = (self.position + 7) // 8 * 8


def _sections(message):
    position = 16
    sections = {}
    while position < len(message) - 4:
        if message[position:position + 4] == b"7777":
            break
        length, number = struct.unpack(">IB", message[position:position + 5])
        sections[number] = message[position:position + length]
        position += length
    return sections


def _grid(section):
    template = struct.unpack(">H", section[12:14])[0]
    if template != 0:
        raise GribError(f"Grid template {template} is not a regular latitude/longitude grid.")
    ni, nj = struct.unpack(">II", section[30:38])
    la1, lo1 = (_signed(value, 4) / 1e6 for value in struct.unpack(">II", section[46:54]))
    la2, lo2 = (_signed(value, 4) / 1e6 for value in struct.unpack(">II", section[55:63]))
    scan = section[71]
    if scan & 0b1110_0000 not in (0, 0b0100_0000):
        raise GribError("Unsupported grid scanning mode.")
    return {"ni": ni, "nj": nj, "la1": la1, "lo1": lo1, "la2": la2, "lo2": lo2}


def _decode(sec5, sec7, count):
    template = struct.unpack(">H", sec5[9:11])[0]
    reference = struct.unpack(">f", sec5[11:15])[0]
    binary_scale = _signed(struct.unpack(">H", sec5[15:17])[0], 2)
    decimal_scale = _signed(struct.unpack(">H", sec5[17:19])[0], 2)
    bits = sec5[19]
    scale = 2.0 ** binary_scale
    divisor = 10.0 ** decimal_scale
    reader = BitReader(sec7[5:])

    if template == 0:
        raw = reader.read_many(count, bits)
    elif template == 3:
        if sec5[22] != 0:
            raise GribError("Missing-value management is not supported.")
        groups = struct.unpack(">I", sec5[31:35])[0]
        width_reference, width_bits = sec5[35], sec5[36]
        length_reference = struct.unpack(">I", sec5[37:41])[0]
        length_increment = sec5[41]
        last_length = struct.unpack(">I", sec5[42:46])[0]
        length_bits = sec5[46]
        order = sec5[47]
        extra = sec5[48]
        if order not in (1, 2):  # checked before reading, or a wrong order reads as truncated data
            raise GribError(f"Spatial differencing order {order} is not supported.")
        firsts = [_signed(reader.read(extra * 8), extra) for _ in range(order)]
        minimum = _signed(reader.read(extra * 8), extra)
        group_refs = reader.read_many(groups, bits)
        reader.align()
        widths = [width_reference + value for value in reader.read_many(groups, width_bits)]
        reader.align()
        lengths = [length_reference + value * length_increment for value in reader.read_many(groups, length_bits)]
        lengths[-1] = last_length
        reader.align()
        raw = []
        for group_ref, width, length in zip(group_refs, widths, lengths):
            if width:
                raw.extend(group_ref + value for value in reader.read_many(length, width))
            else:
                raw.extend([group_ref] * length)
        if len(raw) != count:
            raise GribError("Group lengths do not match the point count.")
        # Undo spatial differencing.
        for index in range(order, count):
            raw[index] += minimum
        if order == 1:
            raw[0] = firsts[0]
            for index in range(1, count):
                raw[index] += raw[index - 1]
        elif order == 2:
            raw[0], raw[1] = firsts
            for index in range(2, count):
                raw[index] += 2 * raw[index - 1] - raw[index - 2]
    else:
        raise GribError(f"Data template 5.{template} is not supported.")
    return [(reference + value * scale) / divisor for value in raw]


def read_fields(data):
    """Return a list of (grid, values) for each GRIB2 message in `data`."""
    fields = []
    position = 0
    while True:
        start = data.find(b"GRIB", position)
        if start < 0:
            break
        if data[start + 7] != 2:
            raise GribError("Only GRIB edition 2 is supported.")
        total = struct.unpack(">Q", data[start + 8:start + 16])[0]
        message = data[start:start + total]
        sections = _sections(message)
        if 6 in sections and sections[6][5] != 255:
            raise GribError("Bitmaps are not supported.")
        grid = _grid(sections[3])
        count = struct.unpack(">I", sections[5][5:9])[0]
        category, number = sections[4][9], sections[4][10]
        fields.append(({**grid, "parameter": (category, number)}, _decode(sections[5], sections[7], count)))
        position = start + total
    return fields
