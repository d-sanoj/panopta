# Third-party notices

## MIT License

Parts of Panopta's code, the vehicle models in `app/views/static/models/fleet/` and the Data Library catalog
are adapted from software released under the MIT License:

    Copyright (c) 2026 Bilawal Sidhu

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE.

## Bundled libraries

- polygon-clipping and its dependencies: `app/views/static/vendor/polygon-clipping/LICENSE.txt`.
- CesiumJS, Apache License 2.0: `app/views/static/vendor/cesium/LICENSE.md`.
- hls.js, Apache License 2.0: `app/views/static/vendor/hls-LICENSE.txt`.
- @jtarrio/webrtlsdr 3.0.7, Copyright 2024 Jacobo Tarrio Barreiro, Apache License 2.0:
  `app/views/static/vendor/webrtlsdr/LICENSE`.

## 3D models

Each model file carries its own credit, and [`app/views/static/models/CREDITS.md`](app/views/static/models/CREDITS.md) lists them
all with their makers, sources and changes. The app shows the credit in the card of the thing itself and under Data credits
while a model is on the map.

- Spacecraft by Space Curiosity ([spacecuriosity.com](https://spacecuriosity.com)), from
  [spacecraft-models](https://github.com/JaswanthKS/spacecraft-models), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/),
  some of them based on NASA models. Panopta scaled, simplified and compressed them.
- Tiangong, Shenzhou and Tianzhou: ["tianGong" by w29572227](https://sketchfab.com/3d-models/tiangong-aca22b1dd6d242c1ae7b88de2f483b77),
  CC BY 4.0, modified by Tiangong Explorer, Space Curiosity and Panopta.
- Satellites and the 70-metre antenna from [NASA 3D Resources](https://science.nasa.gov/3d-resources/), generally not subject to
  copyright in the United States. NASA does not endorse Panopta.
- Power stations, dam, data centre, buoy, glider, float, iceberg, wreck, balloon, rocket and the generic satellites: made for
  Panopta with [Tripo AI](https://www.tripo3d.ai/). They are illustrations, not real places or products, and keep the mark in
  their files that says they are AI-made. [Tripo's terms](https://www.tripo3d.ai/terms) do not allow training a competing AI
  model on them.

## Logos

- Model Context Protocol logo, on the MCP button: public domain, by the Model Context Protocol project
  ([Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Model_Context_Protocol_logo.svg)). It is a trademark of its owner
  and only marks what the button connects to.

## Data

Maps, imagery, models and feeds keep their providers' terms. Each is credited in the app (Data credits) and
listed with its licence in `DATA_SOURCES.md`.

The street basemap uses [OpenFreeMap's Positron style](https://github.com/hyperknot/openfreemap-styles),
with Night styling adapted from [Landmarks](https://github.com/alexwohlbruck/landmarks).
Positron derives from CartoDB Basemaps by Stamen and Paul Norman and is licensed BSD 3-Clause for code
and CC BY 4.0 for design. OpenFreeMap's modifications are MIT. See
[`positron-LICENSE.md`](app/views/static/earth/positron-LICENSE.md).

The Las Vegas Sphere model is by Alex Wohlbruck and was built with Claude Opus 5.5.
The [model](https://github.com/alexwohlbruck/landmarks/blob/main/catalog/models/lv-sphere.json)
is CC0 1.0. The [placement](https://github.com/alexwohlbruck/landmarks/blob/main/catalog/landmarks/lv-sphere.json)
is derived from OpenStreetMap and licensed ODbL 1.0.

The Sphere's Earth display uses [Blue Marble imagery](https://svs.gsfc.nasa.gov/2915/) from Reto Stöckli,
NASA Earth Observatory, and NASA Goddard Space Flight Center's Scientific Visualization Studio.
Its drifting cloud layer uses a [NOAA Climate Prediction Center composite published by NASA SVS](https://svs.gsfc.nasa.gov/4439/).

The designed-building catalog uses [Landmarks](https://github.com/alexwohlbruck/landmarks).
The imported release's GLBs are CC0 1.0, and the placement metadata is ODbL 1.0,
© OpenStreetMap contributors. Each building card lists the model's recorded authors.

Landmark replacement polygons come from the Landmarks project’s [OpenStreetMap footprint data](https://github.com/alexwohlbruck/landmarks/blob/2f75356bf8737e323c072df567627d20ab4530ca/web/replacement-footprints.json) under ODbL 1.0.

The meteorite table in `app/data/meteorites.csv.gz` is The Meteoritical Society's data as NASA published it, copied
from the TidyTuesday project's unchanged copy (CC0 1.0); see `app/data/meteorites.md`.

The vent field table in `app/data/hydrothermal-vents.csv.gz` is the InterRidge Global Database of Active Submarine
Hydrothermal Vent Fields, Version 3.4 (Beaulieu and Szafrański 2020, PANGAEA, doi:10.1594/PANGAEA.917894), listed by
InterRidge as CC BY-NC-SA 4.0 and shown for personal, non-commercial use; see `app/data/hydrothermal-vents.md`.

Country names in `app/data/places/countries.json` come from the Unicode Common Locale Data Repository (CLDR),
as built into Node.js (`scripts/build_countries.mjs`), under the
[Unicode License v3](https://www.unicode.org/license.txt). Copyright © 1991-2026 Unicode, Inc.

The data refresh (`app/services/refresh/`) rebuilds the bundled snapshots on the user's machine. Its airport
rules and city filters (settlement classes, groupings of settlements, former and dissolved places) are adapted from
the MIT-licensed project above. It reads Wikidata (CC0) and OpenStreetMap (ODbL 1.0, © OpenStreetMap contributors)
through the [QLever](https://qlever.dev) endpoints of the University of Freiburg, OurAirports (public domain), and
the [Mobility Database](https://mobilitydatabase.org) catalog by MobilityData to follow moved transit feeds and find
open ones; each feed keeps its provider's licence, linked from its row.

The outlines of countries, states, seas, ranges and other areas in `app/data/boundaries.json.gz` are packed from
[Natural Earth](https://www.naturalearthdata.com/) 1:10m vectors (`scripts/build_boundaries.py`), which are in the public domain.

The shipping traffic density map is built on the user's machine from the World Bank's
[Global Shipping Traffic Density](https://datacatalog.worldbank.org/search/dataset/0037580) (World Bank and IMF,
from IMF analysis of AIS data, 2015–2021), licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). It is
reduced to a quarter of its resolution and given a colour scale; those are Panopta's changes.

`app/data/places/airfields.json.gz` (airfields and runways) is packed from [OurAirports](https://ourairports.com/data/),
which is in the public domain.

Railway, trail, cycling and topographic overlays are tiles served by [OpenRailwayMap](https://www.openrailwaymap.org/),
[Waymarked Trails](https://waymarkedtrails.org/), [CyclOSM](https://www.cyclosm.org/) and
[OpenTopoMap](https://opentopomap.org/) under their CC BY-SA licences, from OpenStreetMap data (ODbL 1.0,
© OpenStreetMap contributors). Railway tracks, bus and ferry routes, runways, taxiways, pipelines and cables near the
view are read from OpenStreetMap through Overpass (ODbL 1.0, © OpenStreetMap contributors).

Official state and district borders come from [geoBoundaries](https://www.geoboundaries.org/) (William & Mary
geoLab), whose gbOpen release carries each source's own open licence (mostly CC BY 4.0 or ODbL); the layer names it
with each country's borders. US and Canada rail lines are from the US DOT Bureau of Transportation Statistics
North American Rail Network, and US airspace from the FAA; both are US government works in the public domain.
Bus routes are read from operators' published GTFS timetables, found through the
[Mobility Database](https://mobilitydatabase.org) catalog; each feed keeps its operator's licence.
