"""Fields no source publishes but the rows give away, such as the airline in a call sign. Each says where it came from."""

from functools import lru_cache
import re

from app.services import finder, geography

_SIGN = re.compile(r"([A-Z]{3})\d")


def airline_name(value):
    """The one name used for an airline here, from its name or code. An unknown airline raises."""
    try:
        prefix = finder.airline_prefix(value)
    except finder.NotFound as error:
        raise ValueError(str(error)) from error
    names = finder.AIRLINES.get(prefix)
    if not names:
        return prefix
    label = names.partition(" ")[2]
    return label.upper() if len(label) <= 3 else label.title()


def _airline(properties):
    found = _SIGN.match(str(properties.get("title") or ""))
    return airline_name(found[1]) if found else None


@lru_cache(maxsize=1024)
def country_name(value):
    """One name for a country, however a source writes it ("Republic of Korea", "South Korea")."""
    return (geography.well_known(value) or value).split(",")[0]


def _registered(properties):
    """A plane only one feed sees has no country there, so it stays unknown and is counted as not reporting it."""
    return country_name(str(properties["_country"])) if properties.get("_country") else None


def _wanted_country(value):
    if not geography.well_known(value):
        raise ValueError(f"I do not know the country “{value}”. Write its name, such as India.")
    return country_name(value)


# name -> (other words for it, how to work it out, where it comes from, how a person's value is written the same way)
FIELDS = {
    "airline": ({"airline", "airlines", "operator", "operated_by", "carrier"}, _airline, "from the airline code in each call sign", airline_name),
    "registration_country": ({"registration_country", "country_of_registration", "registered_in", "nationality", "airline_country", "operator_country", "aircraft_country"},
                             _registered, "from the country block of each ICAO address, as OpenSky reports it", _wanted_country),
}


def field(code, names):
    """The computed field a name means for these rows, or None. Only aircraft carry them; a published field always wins."""
    if "icao_address" not in names:
        return None
    return next((name for name, (words, *_) in FIELDS.items() if code in words), None)


def value(name, properties):
    return FIELDS[name][1](properties)


def wanted(name, value):
    """A value someone gave, as this field writes it ("EK" and "emirates" are both Emirates)."""
    write = FIELDS[name][3]
    return write(value) if write and isinstance(value, str) else value
