# Hydrothermal vent fields

`hydrothermal-vents.csv.gz` is the table behind the "Hydrothermal vents" layer: all 721 vent fields of the
InterRidge Global Database of Active Submarine Hydrothermal Vent Fields, Version 3.4 (304 active and confirmed,
362 active and inferred, 55 inactive). Columns: `Name, Activity, Latitude, Longitude, Ocean, Region, Jurisdiction,
Max depth (m), Max temperature (C), Tectonic setting, Discovered` (the last cut to 80 characters).

**Source:** Beaulieu, S.E. and Szafrański, K.M. (2020). InterRidge Global Database of Active Submarine Hydrothermal
Vent Fields, Version 3.4. PANGAEA, https://doi.org/10.1594/PANGAEA.917894. The InterRidge site
(vents-data.interridge.org) lists the database as CC BY-NC-SA 4.0 and has no stable download address, so the table
ships with Panopta. Panopta shows it for personal, non-commercial use. This copy was made from the version 3.4
export (`vent_fields_all_20200325cleansorted.csv`) kept in the public `Klankers/Klankers.github.io` repository,
which matches the 721 fields of the PANGAEA release.

**Rebuild:** take the version 3.4 table, keep the columns above (renamed from the export's `Name.ID`,
`National.Jurisdiction`, `Maximum.or.Single.Reported.Depth`, `Maximum.Temperature` and the "year and how discovered"
column), write `NA` as empty, gzip.
