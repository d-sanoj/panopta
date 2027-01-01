# Country names

`countries.json` maps each ISO 3166-1 alpha-2 code to the country's names in the interface's languages (long and
short forms), plus a few everyday English names ("USA", "UK", "Ivory Coast"). The place search uses it to read
a country after a name, as in "Hyderabad, Pakistan", "Hyderabad in Pakistan" or "Paris France".

**Source:** Unicode CLDR, as built into Node.js (`Intl.DisplayNames`); nothing is downloaded. Rebuild with
`node scripts/build_countries.mjs`. Retired codes CLDR still names (FX, SU, YU, ...) are left out.

**License:** Unicode License v3 (https://www.unicode.org/license.txt).
