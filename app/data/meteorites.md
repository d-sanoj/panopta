# Meteorite landings

`meteorites.csv.gz` is the table behind the "Meteorite landings" layer: every meteorite seen falling, and every
find of a kilogram or more, with a known location (4,182 of the table's 45,716 rows). Columns keep NASA's names:
`name, id, nametype, recclass, mass (g), fall, year, reclat, reclong`.

**Source:** The Meteoritical Society's Meteoritical Bulletin data as NASA published it ("Meteorite Landings",
data.nasa.gov, dataset gh4g-9sfh). NASA's download addresses stopped answering after its portal moved in 2025, so
this copy was made from the unchanged table kept in the TidyTuesday project
(`rfordatascience/tidytuesday`, `data/2019/2019-06-11/meteorites.csv`, CC0 1.0), which renamed the columns only.
NASA's table runs to 2013 and is not updated, so the copy does not go out of date.

**Rebuild:** keep rows whose `fall` is `Fell`, or whose mass is 1000 g or more, and whose latitude and longitude
are known and not both 0; write NASA's column names; gzip.
