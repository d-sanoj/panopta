"""Where the Sun, the Moon and the planets are, seen from the centre of the Earth, at a given moment.

Positions come from Astronomy Engine (MIT, by Don Cross: VSOP87 planetary theory and a full lunar
model, checked against NASA JPL Horizons to about an arcminute), computed here with no network call.
Each body's apparent position is returned as a vector in the true equator and equinox of date, in
metres, which the globe turns into Earth-fixed coordinates with Cesium's sidereal-time rotation.
A second vector one hour later lets the browser move every body smoothly between requests.
"""

from datetime import UTC, datetime, timedelta

import astronomy

AU = 149_597_870_700.0
BODIES = [
    ("sun", "Sun", astronomy.Body.Sun, 696_340),
    ("moon", "Moon", astronomy.Body.Moon, 1_737.4),
    ("mercury", "Mercury", astronomy.Body.Mercury, 2_439.7),
    ("venus", "Venus", astronomy.Body.Venus, 6_051.8),
    ("mars", "Mars", astronomy.Body.Mars, 3_389.5),
    ("jupiter", "Jupiter", astronomy.Body.Jupiter, 69_911),
    ("saturn", "Saturn", astronomy.Body.Saturn, 58_232),
    ("uranus", "Uranus", astronomy.Body.Uranus, 25_362),
    ("neptune", "Neptune", astronomy.Body.Neptune, 24_622),
]


def _vector(body, when):
    """Apparent geocentric position (light time and aberration), true equator of date, metres."""
    vector = astronomy.GeoVector(body, when, True)
    of_date = astronomy.RotateVector(astronomy.Rotation_EQJ_EQD(when), vector)
    return [of_date.x * AU, of_date.y * AU, of_date.z * AU]


def positions(moment: datetime):
    now = astronomy.Time.Make(moment.year, moment.month, moment.day, moment.hour, moment.minute,
                              moment.second + moment.microsecond / 1e6)
    later = now.AddDays(1 / 24)
    bodies = []
    for key, name, body, radius_km in BODIES:
        vector = astronomy.GeoVector(body, now, True)
        equator = astronomy.EquatorFromVector(vector)
        entry = {
            "id": key, "name": name, "radius_km": radius_km,
            "position": _vector(body, now), "position_1h": _vector(body, later),
            "distance_km": round(vector.Length() * AU / 1000),
            "distance_au": round(vector.Length(), 6),
            "ra_hours": round(equator.ra, 4), "dec_degrees": round(equator.dec, 3),
            "constellation": astronomy.Constellation(equator.ra, equator.dec).name,
        }
        if body != astronomy.Body.Sun:
            light = astronomy.Illumination(body, now)
            entry.update({"magnitude": round(light.mag, 2), "lit_fraction": round(light.phase_fraction, 3),
                          "elongation_degrees": round(astronomy.AngleFromSun(body, now), 1)})
        if body == astronomy.Body.Moon:
            entry["phase_degrees"] = round(astronomy.MoonPhase(now), 1)
        bodies.append(entry)
    return {"time": moment.astimezone(UTC).isoformat().replace("+00:00", "Z"), "frame": "true equator of date (TEME-like), metres, geocentric",
            "source": "Astronomy Engine (VSOP87 and lunar theory; JPL-checked to about 1 arcminute)", "bodies": bodies}


def at(text: str | None):
    if not text:
        moment = datetime.now(UTC)
    else:
        moment = datetime.fromisoformat(text.replace("Z", "+00:00"))
        moment = moment.replace(tzinfo=moment.tzinfo or UTC).astimezone(UTC)
    if abs(moment - datetime.now(UTC)) > timedelta(days=366 * 200):
        raise ValueError("Pick a time within 200 years of today.")
    return moment
