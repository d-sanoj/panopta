# Data centers

`datacenters.json`: about 4,900 data centers. The names of the columns stand once at the top; each row leaves out its empty tail.

- **Which:** everything OpenStreetMap tags `telecom=data_center` or `building=data_center`. A site and its building under one name, within
  300 m, count once.
- **Source:** [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, ODbL 1.0. Keep this credit when passing the list on.
- **Refresh:** `datacenters` in `app/services/refresh/catalogs.py`, every 30 days into `.cache/data`, through QLever.
  `uv run python -m app.services.refresh datacenters --bundle` writes this file instead. No contact details are asked for.
