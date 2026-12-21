# Datacenters

OpenStreetMap-derived datacenter features bundled for the local infrastructure
layer.

- Source: OpenStreetMap contributors
- License: Open Database License (ODbL) 1.0
- Feature count: 4,352
- Runtime file: `datacenters.geojsonl`

The public-release snapshot removes contact-oriented tags such as email, phone,
fax, mobile, and WhatsApp values. The application does not display or depend on
those fields; it uses feature identity, geometry, name, operator, and capacity
metadata. The remaining derived database continues to be distributed under
ODbL 1.0 with the required OpenStreetMap attribution.

The original extraction date and query were not recorded alongside this
snapshot. Future refreshes should record both before replacing the file.

## Norway refresh

Features inside Geofabrik's Norway boundary (`norway.poly`, with Svalbard) come
from a newer extract than the rest of the file. Contact tags are dropped as above.

- Extract: Geofabrik `norway-261005.osm.pbf`, OSM data
  2026-10-05T20:21:35Z, MD5 `1d2cfdeb98980fce11b8891d0f9146c0`
- Filter: `osmium tags-filter nwr/telecom=data_center nwr/building=data_center`

## Refresh

The app rebuilds its own copy every 30 days into `.cache/data/infrastructure/` (`app/services/refresh/catalogs.py`):
`telecom=data_center` or `building=data_center` worldwide through QLever's OSM endpoint, contact tags dropped as
above, each row naming its OSM type (`osm_type`). It keeps the current copy if fewer than 85% as many come back.
`uv run python -m app.services.refresh datacenters --bundle` writes this file instead.
