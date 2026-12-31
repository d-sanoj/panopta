# Cities and towns

`cities.json` holds every living settlement with 15,000 people or more that Wikidata knows: cities, towns, and
municipalities that are a place. `app/services/places.py` reads it to name a spot, to list the places around it and to
find a place by its name; the app never calls Wikidata for these.

Each row is `[name, lat, lon, population, country, wikidata]`, largest first: the English label (else Wikidata's label
for any language), three decimals, the ISO 3166-1 alpha-2 code and the Wikidata id. Where Wikidata states two countries
or none, the country the point is drawn in is taken; land held against the count of the United Nations (Crimea, Western
Sahara) goes by that count. `meta` names the source, the licence, the build time and the count.

**Population:** the latest count, not the largest. A count that jumps fourfold or loses nine in ten within ten years is
checked against the others and passed over when they disagree. Forecasts, withdrawn counts and places last counted
before 1950 do not count.

**Left out:** metropolitan areas and other groupings, unless the entry is also a city under a city's own name (Lagos);
parts of a city (wards, neighbourhoods), but for the few known worldwide by their own name (Hollywood); counties and
rural units, whose towns have rows of their own; former places; places without an English or general label; and
millions of people in a place hardly anyone has written about, which is a mistyped figure. The classes are listed with
their reasons in `app/services/refresh/places.py`.

**One row a place:** a municipality gives way to its town, and of two entries with one name close together the better
known stays. A dissolved city stays while no living place of its size lies within 10 km: many of Vietnam's cities ended
as units in 2025 and still stand.

- Source: Wikidata, https://www.wikidata.org, read through QLever. Licence: CC0 1.0.
- Refresh: every 60 days into `.cache/data/places/`, three queries, about half a minute; into this file with
  `uv run python -m app.services.refresh cities --bundle`. It fails and keeps the current list when a well-known city is
  missing, a known grouping gets in, or the list shrinks by more than 10%. A listed place stays when only its type, its
  label or its coordinates went missing in Wikidata.

**Limits:** Wikidata's counts differ in date and in what they cover: a Chinese city's covers its whole prefecture.
