"""Weather as a field that can be drawn: wind with temperature or pressure on a regular grid, for one area or the whole world."""

from app.services.feeds import wind

ABOUT = {"temperature": ("Air temperature", "°C"), "pressure": ("Air pressure at sea level", "hPa"), "wind": ("Wind speed", "km/h")}


def _cut(values, grid, columns, rows):
    return [values[row * grid["nx"] + column] for row in rows for column in columns]


async def field(client, bbox=None):
    """One row a quantity, each with a grid from south to north. `bbox` is west, south, east, north and may cross the date line."""
    west, south, east, north = bbox or (-180, -90, 180, 90)
    pad = 2 if bbox else 0
    warm, press = await wind.global_wind(client, "temperature"), await wind.global_wind(client, "pressure")
    step_x, step_y = warm["dx"], warm["dy"]
    wide = min(360, (east - west if east > west else east + 360 - west) + 2 * pad)
    first = round((west - pad) / step_x)
    count = min(warm["nx"] if wide >= 360 else round(wide / step_x) + 1, warm["nx"])
    if wide >= 360:
        first, count = round(-180 / step_x), warm["nx"] + 1  # the first column again, so that the world closes
    columns = [(column - round(warm["lo1"] / step_x)) % warm["nx"] for column in range(first, first + count)]
    low, high = max(-90, south - pad), min(90, north + pad)
    rows = [row for row in range(warm["ny"] - 1, -1, -1) if low - step_y / 2 <= warm["la1"] - row * step_y <= high + step_y / 2]
    base = {"west": first * step_x, "east": (first + count - 1) * step_x, "south": warm["la1"] - rows[0] * step_y, "north": warm["la1"] - rows[-1] * step_y, "width": count, "height": len(rows)}
    u, v = _cut(warm["u"], warm, columns, rows), _cut(warm["v"], warm, columns, rows)
    made = {"temperature": {**base, "values": _cut(warm["scalar"], warm, columns, rows)}, "pressure": {**base, "values": _cut(press["scalar"], press, columns, rows)},
            "wind": {**base, "values": [round((a * a + b * b) ** 0.5 * 3.6, 1) for a, b in zip(u, v, strict=True)], "u": u, "v": v}}
    return {"parts": {"field": [{"type": "Feature", "geometry": None, "properties": {"title": ABOUT[name][0], "Quantity": name, "Unit": ABOUT[name][1], "Lowest": min(grid["values"]), "Highest": max(grid["values"]), "_grid": grid}} for name, grid in made.items()]},
            "valid": warm["valid"], "source": "NOAA GFS forecast model, 1 degree grid (about 110 km). It is a model, not a measurement, and too coarse for a single town."}
