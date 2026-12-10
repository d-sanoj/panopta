"""ECMWF Open Data IFS surface forecasts through its GRIB2 byte-range index."""

import asyncio
import json
from datetime import UTC, datetime, timedelta

import httpx
from rasterio.errors import RasterioError
from rasterio.io import MemoryFile

from app.services.feeds.http import FeedError

ROOT = "https://data.ecmwf.int/forecasts"
MAX_FIELD = 8_000_000
SCALARS = {"temperature": "2t", "pressure": "msl"}
SOURCE = "Based on ECMWF Open Data (CC BY 4.0), resampled from 0.25° to 1° and animated by Panopta."


def runs(now):
    ready = now - timedelta(hours=6)
    cycle = ready.replace(hour=ready.hour // 6 * 6, minute=0, second=0, microsecond=0)
    for back in range(3):
        run = cycle - timedelta(hours=back * 6)
        hours = 3 * round((now - run).total_seconds() / 10800)
        yield run, hours, f"{ROOT}/{run:%Y%m%d}/{run:%H}z/ifs/0p25/oper/{run:%Y%m%d%H}0000-{hours}h-oper-fc"


async def read_range(client, url, offset, length):
    if not isinstance(offset, int) or not isinstance(length, int) or offset < 0 or not 0 < length <= MAX_FIELD:
        raise FeedError("The ECMWF index returned an invalid field size.")
    end = offset + length - 1
    async with client.http.stream("GET", url, headers={"Range": f"bytes={offset}-{end}"}) as response:
        if response.status_code != 206 or not response.headers.get("content-range", "").startswith(f"bytes {offset}-{end}/"):
            raise FeedError("ECMWF did not return the requested wind field.")
        data = bytearray()
        async for chunk in response.aiter_bytes():
            data.extend(chunk)
            if len(data) > length:
                raise FeedError("The ECMWF field exceeded the requested size.")
    if len(data) != length or not data.startswith(b"GRIB"):
        raise FeedError("The ECMWF wind field was incomplete.")
    return bytes(data)


def decode(data, parameter):
    with MemoryFile(data) as memory, memory.open() as dataset:
        if dataset.shape != (721, 1440) or dataset.transform.a != 0.25 or dataset.transform.e != -0.25:
            raise FeedError("The ECMWF forecast has an unexpected grid.")
        lon = dataset.transform.c + 0.125
        if lon not in (-180, 0) or abs(dataset.transform.f - 90.125) > 1e-6:
            raise FeedError("The ECMWF forecast has an unexpected grid origin.")
        grid = dataset.read(1, masked=True)[::4, ::4]
        if grid.mask.any() or not ((-1e6 < grid) & (grid < 1e6)).all():
            raise FeedError("The ECMWF forecast has missing values.")
        units = dataset.tags(1).get("GRIB_UNIT")
        if parameter == "2t" and units == "[K]":
            grid = grid - 273.15
        elif parameter == "msl" and units == "[Pa]":
            grid = grid / 100
        return lon, grid.round(1).ravel().tolist()


async def global_wind(client, overlay):
    parameters = ["10u", "10v"]
    if overlay in SCALARS:
        parameters.append(SCALARS[overlay])

    async def load():
        for run, hour, url in runs(datetime.now(UTC)):
            try:
                lines = (await client.read(f"{url}.index", max_bytes=600_000)).splitlines()
                indices = {row["param"]: (row["_offset"], row["_length"])
                           for line in lines if line.strip() for row in [json.loads(line)]}
                payloads = await asyncio.gather(*(read_range(client, f"{url}.grib2", *indices[key]) for key in parameters),
                                                return_exceptions=True)
                for payload in payloads:
                    if isinstance(payload, Exception):
                        raise payload
                decoded = await asyncio.gather(*(asyncio.to_thread(decode, data, key)
                                                  for data, key in zip(payloads, parameters, strict=True)))
                if len({lon for lon, _ in decoded}) != 1:
                    raise FeedError("The ECMWF wind components use different grids.")
                return {
                    "nx": 360, "ny": 181, "lo1": decoded[0][0], "la1": 90, "dx": 1, "dy": 1,
                    "u": decoded[0][1], "v": decoded[1][1],
                    "scalar": decoded[2][1] if len(decoded) == 3 else None,
                    "overlay": overlay, "run": run.isoformat(), "valid": (run + timedelta(hours=hour)).isoformat(),
                    "source": SOURCE,
                }
            except (FeedError, RasterioError, httpx.HTTPError, ValueError, KeyError, TypeError):
                continue
        raise FeedError("A recent ECMWF IFS forecast is unavailable.")

    return await client.cached(("ifs-wind", overlay), 3600, load)
