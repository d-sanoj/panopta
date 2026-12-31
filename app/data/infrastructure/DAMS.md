# Dams

`dams.json`: about 4,900 notable dams. The names of the columns stand once at the top; each row leaves out its empty tail.

- **Which:** OpenStreetMap has over 270,000 dams, mostly farm ponds. One is listed when it makes power, when Wikipedia writes about it, or
  when it has a name and stands 15 m or taller, which is what the International Commission on Large Dams calls a large dam. A dam that
  at least five Wikipedias write about and OpenStreetMap does not mark is added from Wikidata.
- **Sources:** [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, ODbL 1.0 (keep this credit when passing the list on);
  [Wikidata](https://www.wikidata.org/), CC0, for those extra dams and for heights and power output OpenStreetMap lacks.
- **Rows:** `ref` is the page the row comes from (`way/49938932` on OpenStreetMap, `wikidata/474551` on Wikidata). Height is in metres.
- **Refresh:** `dams` in `app/services/refresh/catalogs.py`, every 30 days into `.cache/data`, both through QLever.
  `uv run python -m app.services.refresh dams --bundle` writes this file instead. No contact details are asked for.
