from feedkit import answer, run, valid

from app.services.feeds import observations, public_media


async def test_geonet_preserves_camera_coordinates_and_checks_image_path(feed):
    sample = {
        "id": "camera", "geometry": {"coordinates": [-39.3, 175.6]},
        "properties": {"title": "Ruapehu", "latest-image-medium": "latest/ruapehu.jpg"},
    }
    malformed = {**sample, "properties": {"title": "Invalid", "latest-image-medium": "../unrelated.jpg"}}
    (features, _), _ = await run(public_media.volcano_cameras, feed, routes=[
        ("GET", r"/volcano/cameras/all\.json$", answer([{"features": [sample, malformed]}])),
    ])
    camera, = valid(features)
    assert camera.geometry["coordinates"] == [175.6, -39.3]
    assert camera.properties["photo"] == public_media.GEONET_IMAGES + "latest/ruapehu.jpg"
    assert camera.properties["_snapshot_refresh_seconds"] == 120


async def test_rail_inventory_does_not_fetch_departures(feed):
    (features, _), requests = await run(observations.belgian_trains, feed, routes=[
        ("GET", r"api\.irail\.be/v1/stations", answer({"station": [
            {"id": "BE.NMBS.008813003", "name": "Brussels-Central", "locationX": "4.357", "locationY": "50.846"},
        ]})),
    ])
    (station,) = valid(features)
    assert len(requests.calls) == 1
    assert station.properties["_observation_id"] == "008813003"
    detail, _ = await run(observations.detail, feed, "rail", "008813003", routes=[
        ("GET", r"api\.irail\.be/v1/liveboard", answer({"departures": {"departure": [
            {"station": "Gent", "time": "1797187200", "platform": "2", "delay": "180", "canceled": "0"},
            {"station": "Brugge", "time": "1797187200", "platform": "4", "delay": "180", "canceled": "1"},
        ]}})),
    ])
    assert [(row[0], row[2], row[3]) for row in detail["rows"]] == [
        ("Gent", "2", "+3 min"), ("Brugge", "4", "Cancelled"),
    ]


async def test_polar_camera_keeps_source_link_when_snapshot_unavailable(feed):
    image = "https://images.antarctica.gov.au/webcams/casey/2026/12/14/C2612140039s.jpg"
    (features, _), calls = await run(public_media.polar_snapshots, feed, routes=[
        ("GET", r"/webcams/casey/$", answer(f'<!doctype html><img src="{image}">')),
        ("GET", r"/webcams/(davis|mawson|macquarie-island)/$", answer("Unavailable", status=503)),
    ])
    casey, davis, *_ = valid(features)
    assert len(calls.calls) == 4
    assert casey.properties["photo"] == image
    assert casey.properties["Capture time (station local)"] == "2026-12-14 00:39"
    assert davis.properties["_source_player"] is True and not davis.properties.get("photo")


async def test_drifters_report_empty_region_without_provider_failure(feed):
    (features, note), calls = await run(observations.ocean_drifters, feed, 40, -100, routes=[
        ("GET", r"erddap\.ldl\.ucsd\.edu/.*GDP_GtsDrifterData\.json", answer("There is no data", status=404)),
    ])
    assert features == [] and "No drifter fixes" in note
    query = str(calls.calls[0].request.url)
    assert "time%3E=now-3days" in query and "latitude%3E=35.000" in query
