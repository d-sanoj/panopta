"""Electricity: the live generation mix of European countries (Fraunhofer ISE's Energy-Charts) and every
utility-scale wind turbine in the United States (the US Wind Turbine Database).

Energy-Charts allows only two requests a minute on each endpoint and has no all-countries call, so the mix
is gathered one country at a time inside that budget and kept for an hour; the map fills in over the first
minutes after the server starts and then refreshes country by country. Nothing here waits on the budget.
"""

import asyncio
from dataclasses import dataclass, field
from datetime import UTC, datetime

import httpx

from app.core.clock import monotonic
from app.services.feeds.datasets import Budget, box
from app.services.feeds.geo import collect, finite, json_data, point
from app.services.feeds.http import FeedError

ENERGY_CHARTS = "https://api.energy-charts.info/public_power"
# Country code → (name, longitude, latitude) of a point near the middle of the country.
COUNTRIES = {
    "de": ("Germany", 10.4, 51.1), "fr": ("France", 2.4, 46.6), "it": ("Italy", 12.6, 42.8), "es": ("Spain", -3.7, 40.2),
    "pt": ("Portugal", -8.2, 39.6), "uk": ("United Kingdom", -2.0, 53.4), "ie": ("Ireland", -8.0, 53.2), "nl": ("Netherlands", 5.6, 52.2),
    "be": ("Belgium", 4.6, 50.6), "lu": ("Luxembourg", 6.1, 49.8), "ch": ("Switzerland", 8.2, 46.8), "at": ("Austria", 14.5, 47.6),
    "dk": ("Denmark", 9.3, 56.0), "no": ("Norway", 9.0, 61.5), "se": ("Sweden", 15.6, 62.0), "fi": ("Finland", 25.9, 62.8),
    "ee": ("Estonia", 25.4, 58.7), "lv": ("Latvia", 24.9, 56.9), "lt": ("Lithuania", 23.9, 55.3), "pl": ("Poland", 19.4, 52.1),
    "cz": ("Czechia", 15.3, 49.8), "sk": ("Slovakia", 19.5, 48.7), "hu": ("Hungary", 19.4, 47.2), "si": ("Slovenia", 14.8, 46.1),
    "hr": ("Croatia", 16.0, 45.4), "ba": ("Bosnia and Herzegovina", 17.8, 44.2), "rs": ("Serbia", 20.8, 44.0),
    "me": ("Montenegro", 19.3, 42.8), "xk": ("Kosovo", 20.9, 42.6), "mk": ("North Macedonia", 21.7, 41.6), "al": ("Albania", 20.0, 41.1),
    "gr": ("Greece", 22.0, 39.3), "bg": ("Bulgaria", 25.2, 42.7), "ro": ("Romania", 24.9, 45.9), "md": ("Moldova", 28.4, 47.2),
    "ua": ("Ukraine", 31.2, 49.0), "cy": ("Cyprus", 33.2, 35.0), "ge": ("Georgia", 43.4, 42.2),
}
RENEWABLE = ("solar", "wind", "hydro", "biomass", "geothermal", "renewable")
FOSSIL_COLORS = "#ff922b"
NOT_GENERATION = ("load", "share", "trading", "residual", "consumption", "import", "export", "pumped storage consumption")
FRESH_SECONDS = 3600
DROP_AFTER_SECONDS = 6 * 3600


def summarize_mix(data):
    """The latest complete quarter hour of a public_power answer: {source: MW}, the time, and totals."""
    times = data.get("unix_seconds") if isinstance(data, dict) else None
    kinds = data.get("production_types") if isinstance(data, dict) else None
    if not isinstance(times, list) or not isinstance(kinds, list) or not times:
        raise FeedError("Energy-Charts did not return a generation series.")
    generation = [kind for kind in kinds if isinstance(kind, dict) and isinstance(kind.get("data"), list)
                  and not any(word in str(kind.get("name", "")).lower() for word in NOT_GENERATION)]
    # The newest slot is often still empty for some sources; take the newest one most sources have filled.
    for index in range(len(times) - 1, -1, -1):
        values = {kind["name"]: finite(kind["data"][index]) if index < len(kind["data"]) else None for kind in generation}
        filled = [value for value in values.values() if value is not None]
        if filled and 2 * len(filled) >= len(values):  # at least half the sources have reported
            mix = {name: max(0.0, value) for name, value in values.items() if value is not None and value > 0.5}
            total = sum(mix.values())
            renewable = sum(value for name, value in mix.items() if any(word in name.lower() for word in RENEWABLE))
            return {"time": int(times[index]), "mix": mix, "total": total, "renewable": renewable}
    raise FeedError("Energy-Charts has no filled values yet.")


@dataclass
class EuropeanMix:
    """Per-country mixes gathered within Energy-Charts' rate limit."""

    budget: Budget = field(default_factory=lambda: Budget(2, 62))
    countries: dict = field(default_factory=dict)  # code → (fetched at, summary)
    missing: set = field(default_factory=set)  # codes Energy-Charts does not know

    def due(self, now):
        """Countries to fetch now, the ones never fetched first and then the oldest."""
        def age(code):
            entry = self.countries.get(code)
            return float("inf") if entry is None else now - entry[0]
        return sorted((code for code in COUNTRIES if code not in self.missing and age(code) > FRESH_SECONDS), key=age, reverse=True)

    async def refresh(self, client):
        now = monotonic()
        picked = []
        for code in self.due(now):
            if not self.budget.take():
                break
            picked.append(code)
        results = await asyncio.gather(*(json_data(client, ENERGY_CHARTS, {"country": code}) for code in picked), return_exceptions=True)
        for code, result in zip(picked, results, strict=True):
            if isinstance(result, Exception):
                # A country Energy-Charts does not cover is never asked again; any other failure is retried later.
                if isinstance(result, httpx.HTTPStatusError) and result.response.status_code in (400, 404):
                    self.missing.add(code)
                continue
            try:
                self.countries[code] = (monotonic(), summarize_mix(result))
            except FeedError:
                continue
        for code in [code for code, (when, _) in self.countries.items() if monotonic() - when > DROP_AFTER_SECONDS]:
            del self.countries[code]

    def features(self):
        features = []
        for code, (_, summary) in sorted(self.countries.items()):
            name, lon, lat = COUNTRIES[code]
            total = summary["total"]
            share = 100 * summary["renewable"] / total if total else 0
            biggest = sorted(summary["mix"].items(), key=lambda pair: pair[1], reverse=True)
            details = {f"{source} (MW)": round(value) for source, value in biggest[:8]}
            features.append(point(lon, lat, f"{name}: {total / 1000:,.1f} GW", f"{share:.0f}% renewable · largest: {biggest[0][0] if biggest else '-'}",
                url=f"https://www.energy-charts.info/charts/power/chart.htm?l=en&c={code.upper()}",
                _tint="#51cf66" if share >= 60 else "#ffd43b" if share >= 30 else FOSSIL_COLORS,
                **{"Generation (MW)": round(total), "Renewable share (%)": round(share, 1),
                   "Quarter hour (UTC)": _utc(summary["time"]), **details}))
        return collect(features)


def _utc(seconds):
    return datetime.fromtimestamp(seconds, UTC).isoformat(timespec="minutes").replace("+00:00", "Z")


EUROPE = EuropeanMix()


async def europe_power(client, *_):
    await EUROPE.refresh(client)
    features = EUROPE.features()
    waiting = len(COUNTRIES) - len(EUROPE.missing) - len(features)
    if not features:
        raise FeedError("Energy-Charts has not answered yet; countries arrive two a minute.")
    note = "Live electricity generation by source from Energy-Charts (Fraunhofer ISE, CC BY 4.0)."
    if waiting > 0:
        note += f" {waiting} more countries arrive over the next minutes (the service allows two requests a minute)."
    return features, note


# --- US Wind Turbine Database ----------------------------------------------------------------------------------
USWTDB = "https://energy.usgs.gov/api/uswtdb/v1/turbines"
USWTDB_FIELDS = "case_id,xlong,ylat,t_hh,t_rd,t_cap,p_name,t_manu,t_model,p_year"


async def wind_turbines(client, lat, lon):
    west, south, east, north = box(lat, lon, 60)
    params = [("select", USWTDB_FIELDS), ("xlong", f"gte.{west:.4f}"), ("xlong", f"lte.{east:.4f}"),
              ("ylat", f"gte.{south:.4f}"), ("ylat", f"lte.{north:.4f}"), ("limit", "5000")]
    rows = await json_data(client, USWTDB, params)
    if not isinstance(rows, list):
        raise FeedError("The US Wind Turbine Database did not return a list.")
    features = []
    for row in rows:
        hub, rotor = finite(row.get("t_hh")), finite(row.get("t_rd"))
        capacity = finite(row.get("t_cap"))
        maker = " ".join(part for part in (row.get("t_manu"), row.get("t_model")) if part)
        features.append(point(row.get("xlong"), row.get("ylat"), row.get("p_name") or "Wind turbine",
            " · ".join(part for part in (maker, capacity and f"{capacity / 1000:g} MW", row.get("p_year") and f"built {row.get('p_year')}") if part),
            url="https://energy.usgs.gov/uswtdb/viewer/", _tint="#e7f5ff",
            **{"Hub height (m)": hub, "Rotor diameter (m)": rotor, "Capacity (kW)": capacity, "Maker": maker or None,
               "Online since": finite(row.get("p_year")), "Turbine id": finite(row.get("case_id"))}))
    note = "Utility-scale wind turbines within about 60 km, from the US Wind Turbine Database (USGS, LBNL and ACP; public domain)."
    if len(rows) >= 5000:
        note += " Showing the first 5,000."
    return collect(features), note
