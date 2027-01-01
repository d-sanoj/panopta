from datetime import UTC, datetime
from urllib.parse import quote

from app.services.feeds.geo import collect, json_data, point, shape
from app.services.feeds.http import FeedError


async def earthquakes(client, *_):
    data = await json_data(client, "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_week.geojson")
    features = []
    for item in data["features"]:
        attrs = item["properties"]
        when = datetime.fromtimestamp(attrs["time"] / 1000, UTC).isoformat()
        features.append(shape(item["geometry"], attrs.get("place"), f"M {attrs.get('mag')} · {when}",
            url=attrs.get("url"), Magnitude=attrs.get("mag"), _observation="shake", _observation_id=item.get("id"), **{"Depth (km)": item["geometry"]["coordinates"][2], "Event time": when}))
    return collect(features), "Magnitude 2.5 and above over the last seven days."


async def natural_events(client, *_):
    data = await json_data(client, "https://eonet.gsfc.nasa.gov/api/v3/events/geojson", {"status": "open", "limit": 250})
    return collect(shape(row.get("geometry"), row["properties"].get("title"), str(row["properties"].get("date") or ""),
        url=row["properties"].get("link")) for row in data["features"]), "NASA’s currently open natural events."


async def arcgis(client, endpoint, where, fields):
    output = []
    note = ""
    for offset in range(0, 5000, 1000):
        data = await json_data(client, endpoint, {
            "where": where, "outFields": fields, "outSR": 4326, "f": "geojson",
            "maxAllowableOffset": 0.002, "resultRecordCount": 1000, "resultOffset": offset,
        })
        if not isinstance(data.get("features"), list):
            raise FeedError("ArcGIS did not return GeoJSON.")
        output.extend(data["features"])
        if not data.get("exceededTransferLimit") and len(data["features"]) < 1000:
            break
    else:
        note = " Results limited to the first 5,000 features."
    return output, note


async def fires(client, *_):
    data, note = await arcgis(client,
        "https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Interagency_Perimeters_Current/FeatureServer/0/query",
        "1=1", "poly_IncidentName,attr_POOState,attr_IncidentSize,attr_PercentContained")
    features = []
    for row in data:
        attrs = row["properties"]
        name = attrs.get("poly_IncidentName") or "Wildfire perimeter"
        features.append(shape(row.get("geometry"), name, attrs.get("attr_POOState"), url=f"https://inciweb.wildfire.gov/search?search_api_fulltext={quote(name)}",
            **{"Incident acreage": attrs.get("attr_IncidentSize"), "Contained (%)": attrs.get("attr_PercentContained")}))
    return collect(features), "Current US interagency perimeters. InciWeb links are incident searches." + note


async def airspace(client, *_):
    data, note = await arcgis(client,
        "https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services/Special_Use_Airspace/FeatureServer/0/query",
        "TYPE_CODE IN ('P','R')", "NAME,TYPE_CODE,UPPER_VAL,UPPER_UOM,LOWER_VAL,LOWER_UOM,TIMESOFUSE")
    features = []
    for row in data:
        attrs = row["properties"]
        features.append(shape(row.get("geometry"), attrs.get("NAME"), "Prohibited" if attrs.get("TYPE_CODE") == "P" else "Restricted",
            url="https://www.faa.gov/air_traffic/flight_info/aeronav/digital_products/dtpp/",
            Floor=f"{attrs.get('LOWER_VAL')} {attrs.get('LOWER_UOM') or ''}",
            Ceiling=f"{attrs.get('UPPER_VAL')} {attrs.get('UPPER_UOM') or ''}",
            **{"Published times": attrs.get("TIMESOFUSE")}))
    return collect(features), "FAA charted US restricted and prohibited areas. For informational use." + note


async def cyclones(client, *_):
    data = await json_data(client, "https://www.nhc.noaa.gov/CurrentStorms.json")
    result = []
    for storm in data["activeStorms"]:
        position = point(storm.get("longitudeNumeric"), storm.get("latitudeNumeric"), storm.get("name"), storm.get("classification"),
            url=(storm.get("publicAdvisory") or {}).get("url") or "https://www.nhc.noaa.gov/",
            **{"Max wind (kt)": storm.get("intensity"), "Pressure (mb)": storm.get("pressure"), "Position time": storm.get("lastUpdate")})
        if position:
            result.append(position)
    return result, "Active NOAA advisories for the Atlantic and eastern/central Pacific."
