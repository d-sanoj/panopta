# OurAirports

`airports.json` holds the airports a person would name: large and medium ones, and small ones that have an IATA code
and scheduled service. `app/services/places.py` reads it for the search, the nearest airport and "near …" links; the
app never calls OurAirports for these.

Each row is `[ident, iata, name, lat, lon, size, city, country, elevationFt, runways, icao?]`, large ones first. The
last column is there only when the ICAO code differs from the ident. `runways` counts the open ones: no helipads, and
"9/27" and "27/09" are one. `meta` names the source, the licence, the build time and the count.

**Left out:** closed airports and those whose listed runways are all closed; entries whose name says that they are a
duplicate, misplaced or closed, or still under construction without a flight; large airports without any code;
Santa's at the North Pole.
Remarks such as "[IN-ACTIVE]" are taken off the name.

- Source: OurAirports, https://ourairports.com/data/ (`airports.csv` and `runways.csv` from its mirror
  https://davidmegginson.github.io/ourairports-data/). Licence: public domain.
- Refresh: every 14 days into `.cache/data/places/` (`app/services/refresh/places.py`), or into this file with
  `uv run python -m app.services.refresh airports --bundle`. It fails and keeps the current list when well-known
  airports are missing or the list shrinks by more than 15%.
