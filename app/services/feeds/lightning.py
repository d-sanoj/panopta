"""Small observed-lightning snapshots from the public NOAA GOES GLM archive."""

import asyncio
import io
import re
from datetime import UTC, datetime, timedelta
from xml.etree import ElementTree

from app.services.feeds.datasets import iso, parse_time
from app.services.feeds.geo import collect, point
from app.services.feeds.http import FeedError

SOURCE = "https://registry.opendata.aws/noaa-goes/"


def flash_features(body, satellite, limit=500):
    # Load HDF5 only when a GLM layer is used. Quality and packed field metadata are stored in the file.
    import h5py
    import numpy as np

    with h5py.File(io.BytesIO(body)) as data:
        raw_start = data.attrs.get("time_coverage_start")
        start = parse_time(raw_start.decode("ascii") if isinstance(raw_start, bytes) else raw_start)
        quality = data["flash_quality_flag"][:]
        indexes = np.flatnonzero(quality == 0)
        if len(indexes) > limit:
            indexes = indexes[np.linspace(0, len(indexes) - 1, limit, dtype=int)]
        def values(name):
            dataset = data[name]
            raw = dataset[:][indexes]
            fill = dataset.attrs.get("_FillValue", [np.nan])
            scaled = raw * float(np.asarray(dataset.attrs.get("scale_factor", [1])).flat[0])
            scaled += float(np.asarray(dataset.attrs.get("add_offset", [0])).flat[0])
            return np.where(raw == np.asarray(fill).flat[0], np.nan, scaled)
        flashes = zip(values("flash_lon"), values("flash_lat"), values("flash_energy"),
                      values("flash_time_offset_of_first_event"), strict=True)
        return collect(point(float(lon), float(lat), f"GOES-{satellite} lightning flash",
            start.strftime("%H:%M:%S UTC") if start else "", url=SOURCE,
            **{"Observation time": iso(start + timedelta(seconds=float(offset))) if start and np.isfinite(offset) else iso(start),
               "Optical energy (fJ)": round(float(energy) * 1e15, 4) if np.isfinite(energy) else None,
               "Satellite": f"GOES-{satellite}"}) for lon, lat, energy, offset in flashes)


async def latest_flashes(client, satellite, now):
    root = f"https://noaa-goes{satellite}.s3.amazonaws.com/"
    delay = now - timedelta(minutes=1)
    for hour in (delay, delay - timedelta(hours=1)):
        prefix = f"GLM-L2-LCFA/{hour:%Y/%j/%H}/"
        listing = await client.read(root, {"list-type": "2", "prefix": prefix, "max-keys": 250}, max_bytes=400_000)
        keys = [element.text for element in ElementTree.fromstring(listing).findall(".//{*}Key")
                if element.text and re.fullmatch(re.escape(prefix) + r"OR_GLM-L2-LCFA_[A-Za-z0-9_]+\.nc", element.text)]
        if keys:
            key = max(keys)
            async def load():
                body = await client.read(root + key, max_bytes=8_000_000)
                return await asyncio.to_thread(flash_features, body, satellite)
            return await client.cached(("glm-flash-file", satellite), 120, load)
    raise FeedError(f"GOES-{satellite} has no recent GLM file in the public archive.")


async def goes_lightning(client, *_):
    now = datetime.now(UTC)
    responses = await asyncio.gather(*(latest_flashes(client, sat, now) for sat in (18, 19)), return_exceptions=True)
    usable = [features for features in responses if isinstance(features, list)]
    if not usable:
        raise FeedError("Neither GOES lightning archive returned a recent usable sample.")
    return [feature for features in usable for feature in features], (
        f"Twenty-second orbital lightning samples from {len(usable)} GOES satellites, up to 500 quality-screened "
        "flashes each. Check each flash's actual observation time.")
