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
