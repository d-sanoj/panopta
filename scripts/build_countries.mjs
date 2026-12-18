// Writes app/data/places/countries.json: each ISO 3166-1 country code with its names in the interface's
// languages, so the place search can read "Hyderabad, Pakistan" as Hyderabad in PK.
// The names come from the Unicode CLDR data built into Node (Intl.DisplayNames): nothing is downloaded.
// Run: node scripts/build_countries.mjs

import { readdirSync, writeFileSync } from "node:fs";

const LANGUAGES = ["en", ...readdirSync("app/views/static/earth/i18n").map((file) => file.replace(/\.json$/, "")).filter((code) => code !== "en")];
// Everyday English names the CLDR long and short forms leave out.
const EXTRA = {
  US: ["USA", "U.S.", "U.S.A.", "America", "United States of America"], GB: ["UK", "U.K.", "Britain", "Great Britain", "England", "Scotland", "Wales"],
  AE: ["UAE", "Emirates"], KR: ["Korea"], KP: ["DPRK"], RU: ["Russian Federation"], CZ: ["Czech Republic"], NL: ["Holland"],
  CD: ["DRC", "DR Congo"], CI: ["Ivory Coast"], TR: ["Turkey"], MM: ["Burma"], SZ: ["Swaziland"], CV: ["Cape Verde"], TL: ["East Timor"],
  VA: ["Vatican"], PS: ["Palestine"], TW: ["Taiwan"], MK: ["Macedonia"], BA: ["Bosnia"],
};

// Retired and reserved codes CLDR still names (FX "France", SU "Soviet Union", YU, ...): each would take a
// current country's name, and the place data only uses current codes.
const RETIRED = new Set(["AN", "BU", "CS", "DD", "DY", "FX", "HV", "NH", "RH", "SU", "TP", "UK", "VD", "YD", "YU", "ZR",
  "QO", "EU", "EZ", "UN", "ZZ"]);
const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const english = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
const rows = {};
for (const a of letters) for (const b of letters) {
  const code = a + b;
  const name = english.of(code);
  // Unassigned codes come back as undefined; private-use and grouping codes are not countries.
  if (!name || RETIRED.has(code) || /^X/.test(code)) continue;
  const names = new Set([name, ...(EXTRA[code] ?? [])]);
  for (const language of LANGUAGES) {
    for (const style of ["long", "short"]) {
      const other = new Intl.DisplayNames([language], { type: "region", style, fallback: "none" }).of(code);
      if (other) names.add(other);
    }
  }
  rows[code] = [...names];
}

writeFileSync("app/data/places/countries.json", `${JSON.stringify({
  meta: { source: "Unicode CLDR, as built into Node.js (Intl.DisplayNames), plus everyday English names",
    license: "Unicode License v3", languages: LANGUAGES, count: Object.keys(rows).length },
  rows,
})}\n`);
console.log(`${Object.keys(rows).length} countries in ${LANGUAGES.length} languages`);
