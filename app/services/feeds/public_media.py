"""Editorial pins for official public players, plus GeoNet's open camera inventory."""

import asyncio
import re
from functools import partial

import httpx

from app.services.feeds.geo import collect, json_data, point
from app.services.feeds.http import FeedError

GEONET_IMAGES = "https://images.geonet.org.nz/volcano/cameras/"
ONC = "https://www.oceannetworks.ca/multimedia/live-audio/"
NPS_YELLOWSTONE = "https://www.nps.gov/media/webcam/view.htm?id=CE843A37-74A2-4408-9176-26A8DCC97294"

# For moving expeditions the marker is explicitly the provider's shore base, not a vessel position.
# Publisher pages remain the fallback when a broadcast ends or a player disables embedding.
MEDIA = {
    "ocean-live": (
        (-71.31, 41.49, "NOAA Ocean Exploration · live dives", "Shore program • dives when underway",
         "https://oceanexplorer.noaa.gov/livestreams/", {}),
        (-71.45, 41.49, "Nautilus Live · expedition cameras", "Shore program • ROV video and commentary",
         "https://nautiluslive.org/", {}),
        (-122.08, 37.39, "Schmidt Ocean Institute · Falkor (too)", "Shore program • live dive broadcasts",
         "https://schmidtocean.org/technology/live-from-rv-falkor/",
         {"Live embed": "https://www.youtube-nocookie.com/embed/live_stream?channel=UC1m5LdKP0m64n8nY3NhK6Zg"}),
    ),
    "ocean-audio": (
        (-123.5, 48.65, "Saanich Inlet hydrophone", "Ocean Networks Canada • listening area",
         ONC, {"Live embed": "https://data.oceannetworks.ca/Dashboards/embed/id/413", "Media type": "Hydrophone"}),
        (-122.0, 36.71, "Monterey Bay underwater sound", "MBARI • Monterey Bay listening area",
         "https://www.mbari.org/project/soundscape-listening-room/", {}),
    ),
    "sky-cameras": (
        (-155.48, 19.83, "Subaru · Maunakea night sky", "Subaru Telescope",
         "https://subarutelescope.org/en/about/instrument/live_stream/index.html", {}),
        (139.54, 35.68, "NAOJ observatory camera directory", "Mitaka • camera network",
         "https://www.nao.ac.jp/en/livecam/", {}),
    ),
    "polar-cameras": (
        (110.53, -66.28, "Casey research station", "Antarctica • public camera",
         "https://www.antarctica.gov.au/antarctic-operations/webcams/casey/", {}),
        (77.97, -68.58, "Davis research station", "Antarctica • public camera",
         "https://www.antarctica.gov.au/antarctic-operations/webcams/davis/", {}),
        (62.87, -67.60, "Mawson research station", "Antarctica • public camera",
         "https://www.antarctica.gov.au/antarctic-operations/webcams/mawson/", {}),
        (158.94, -54.50, "Macquarie Island station", "Subantarctic • public camera",
         "https://www.antarctica.gov.au/antarctic-operations/webcams/macquarie-island/", {}),
    ),
    "parks-live": (
        (-110.83, 44.46, "Old Faithful and Upper Geyser Basin", "Yellowstone National Park", NPS_YELLOWSTONE, {}),
        (-119.59, 37.75, "Yosemite webcam collection", "Yosemite Valley",
         "https://www.nps.gov/yose/learn/photosmultimedia/webcams.htm", {}),
    ),
    "wildlife-live": (
        (-76.47, 42.48, "Cornell Lab Bird Cams", "Ithaca • publisher's camera network",
         "https://www.allaboutbirds.org/cams/", {}),
        (31.48, -24.76, "Africam wildlife cameras", "Greater Kruger area • camera network",
         "https://explore.org/livecams/africam", {}),
        (-121.90, 36.62, "Monterey Bay Aquarium Kelp Forest", "Monterey • aquarium livestream",
         "https://www.montereybayaquarium.org/cams-videos/live-cams/kelp-forest-cam", {}),
    ),
    "denmark-ais-archive": (
        (12.60, 55.70, "Danish AIS replay archive", "Download a small dated extract and open it with Panopta ship replay",
         "https://www.soefartsstyrelsen.dk/sikkerhed-til-soes/sejladsinformation/ais-data", {}),
    ),
    "ports-live": (
        (4.03, 51.95, "Port of Rotterdam webcams", "Rotterdam harbor • port webcam directory",
         "https://www.portofrotterdam.com/en/experience-online/webcams", {}),
        (10.15, 54.34, "Port of Kiel webcams", "Kiel harbor • port webcam directory",
         "https://www.portofkiel.com/webcam.html", {}),
    ),
    "space-broadcasts": (
        (-80.65, 28.57, "NASA+ · space mission coverage", "Kennedy Space Center • launch broadcasts",
         "https://www.nasa.gov/ways-to-watch/", {}),
        (2.30, 48.85, "ESA Web TV", "ESA headquarters • mission broadcasts",
         "https://www.esa.int/ESA_Multimedia/ESA_Web_TV", {}),
    ),
    "india-live-darshan": (
        (79.35, 13.68, "Tirumala Tirupati live darshan", "Andhra Pradesh",
         "https://utsav.gov.in/view-darshan/tirumala-tirupati-4", {}),
        (79.70, 13.75, "Srikalahasti live darshan", "Andhra Pradesh",
         "https://utsav.gov.in/public/view-darshan/srikalahasti-temple", {}),
        (81.26, 16.91, "Dwaraka Tirumala live darshan", "Andhra Pradesh",
         "https://utsav.gov.in/view-darshan/dwaraka-tirumala-temple-1", {}),
    ),
    "deep-space-network": (
        (-116.89, 35.43, "Goldstone Deep Space Communications Complex", "California • NASA Deep Space Network",
         "https://eyes.nasa.gov/apps/dsn/", {}),
        (-4.25, 40.43, "Madrid Deep Space Communications Complex", "Spain • NASA Deep Space Network",
         "https://eyes.nasa.gov/apps/dsn/", {}),
        (148.98, -35.40, "Canberra Deep Space Communication Complex", "Australia • NASA Deep Space Network",
         "https://eyes.nasa.gov/apps/dsn/", {}),
    ),
    "bird-migration-live": (
        (-98.58, 39.83, "BirdCast live migration maps", "United States • coverage marker",
         "https://birdcast.org/migration-tools/live-migration-maps/", {}),
    ),
    "india-earthquake-reports": (
        (77.21, 28.61, "National Center for Seismology", "India • official regional earthquake reports",
         "https://seismo.gov.in/MIS/riseq/earthquake/recent_earthquake", {}),
    ),
}


async def stations(client, *_, group):
    features = collect(point(lon, lat, name, note, url=url, _source_player=True, **fields)
                       for lon, lat, name, note, url, fields in MEDIA[group])
    return features, "Official source players and reports. Schedule and coverage come from the provider."


def layer(group):
    return polar_snapshots if group == "polar-cameras" else partial(stations, group=group)


async def polar_snapshots(client, *_):
    async def snapshot(entry):
        lon, lat, name, note, url, _ = entry
        try:
            page = (await client.read(url, max_bytes=180_000)).decode("utf-8", errors="replace")
        except (httpx.HTTPError, FeedError):
            page = ""
        image = re.search(r'https://images\.antarctica\.gov\.au/webcams/[a-z]+/\d{4}/\d{2}/\d{2}/([A-Z]\d{10})s\.jpg', page)
        if not image:
            return point(lon, lat, name, note, url=url, _source_player=True)
        stamp = image[1]
        return point(lon, lat, name, note, url=url, photo=image[0],
            **{"Capture time (station local)": f"20{stamp[1:3]}-{stamp[3:5]}-{stamp[5:7]} {stamp[7:9]}:{stamp[9:11]}",
               "_snapshot_refresh_seconds": 0})
    features = await asyncio.gather(*(snapshot(entry) for entry in MEDIA["polar-cameras"]))
    return collect(features), "Latest available Australian Antarctic Division stills. Check the capture time for each station."


async def volcano_cameras(client, *_):
    data = await json_data(client, GEONET_IMAGES + "all.json")
    if not isinstance(data, list):
        raise FeedError("GeoNet did not return its volcano camera inventory.")
    result = {}
    for group in data:
        for row in group.get("features") or []:
            attrs = row.get("properties") or {}
            image = attrs.get("latest-image-medium") or attrs.get("latest-image-large") or ""
            coords = (row.get("geometry") or {}).get("coordinates", [])
            if not re.fullmatch(r"latest/[A-Za-z0-9_.-]+\.jpg", image) or len(coords) != 2:
                continue
            # GeoNet's camera inventory declares EPSG:4326 and emits latitude first.
            lat, lon = coords
            camera = str(row.get("id") or image)
            result[camera] = point(lon, lat, attrs.get("title"), "GeoNet • rotating snapshot",
                photo=GEONET_IMAGES + image, url="https://www.geonet.org.nz/volcano/cameras",
                **{"Source timestamp": attrs.get("latest-timestamp"), "Camera azimuth (°)": attrs.get("azimuth"),
                   "Camera height (m)": attrs.get("height"), "_snapshot_refresh_seconds": 120})
    return collect(result.values()), "GeoNet volcano camera snapshots (CC BY 3.0 NZ). Images load only when opened."
