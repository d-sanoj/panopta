"""Selected parsing and bounds checks for the new keyless globe sources."""

import io
from datetime import UTC, date, datetime

import h5py
import pytest

from feedkit import answer, run, valid
from app.services.feeds import lightning, open_earth, open_space
from test_new_sources_space import GMN_TEXT


async def test_archive_day_requests_only_that_days_tracks(feed):
    listing = '<a href="traj_summary_20261212_solrange_260.0-261.0.txt">daily</a>'
    (features, note), requests = await run(open_space.meteor_archive, feed, day=date(2026, 12, 12), routes=[
        ("GET", r"/daily/$", answer(listing)),
        ("GET", r"/traj_summary_20261212_solrange_260\.0-261\.0\.txt$", answer(GMN_TEXT)),
    ])
    assert len(valid(features)) == 2 and len(requests.calls) == 2
    assert "2026-12-12" in note


def test_radiant_and_horizons_use_correct_frame():
    moment = datetime(2026, 12, 13, tzinfo=UTC)
    ra = open_space.gmst_degrees(moment)
    assert open_space.radiant_angles(ra, 0, moment, 0, 0)[1] == pytest.approx(90)
    path = open_space.vector_path("$$SOE\n1, A.D. 2026-Dec-13, 400000, 0, 0, 1, 2, 3,\n$$EOE", moment)
    assert path == [[round(open_space.wrap_longitude(-ra), 5), 0.0, 393621863]]


def test_eclipse_parser_extracts_limits_and_center():
    row = "08:26  30 43.3N 038 53.6W  30 02.1N 034 13.5W  30 29.3N 036 14.0W  1.063"
    lines = open_space.eclipse_lines("<pre>\n" + "\n".join([row] * 4) + "\n</pre>")
    assert len(lines) == 3 and len(lines[0]) == 4
    assert lines[2][0] == [-36.23333, 30.48833]


def test_glm_flash_scaling_uses_quality_flags():
    buf = io.BytesIO()
    with h5py.File(buf, "w") as data:
        data.attrs["time_coverage_start"] = b"2026-12-13T12:00:00Z"
        data["flash_lon"] = [-82.0, -90.0]
        data["flash_lat"] = [27.0, 29.0]
        data["flash_energy"] = [10, 20]
        data["flash_energy"].attrs["scale_factor"] = 1e-15
        data["flash_time_offset_of_first_event"] = [2.0, 4.0]
        data["flash_quality_flag"] = [0, 1]
    features = valid(lightning.flash_features(buf.getvalue(), 19))
    assert len(features) == 1
    assert features[0].properties["Observation time"] == "2026-12-13T12:00:02Z"
    assert features[0].properties["Optical energy (fJ)"] == 10


async def test_gbif_drops_noncommercial_occurrences(feed):
    base = {"key": 1, "decimalLatitude": 30, "decimalLongitude": -90, "species": "Example species"}
    results = {"results": [{**base, "license": "http://creativecommons.org/licenses/by/4.0/legalcode"},
                           {**base, "key": 2, "license": "http://creativecommons.org/licenses/by-nc/4.0/legalcode"}]}
    (features, _), _ = await run(open_earth.gbif_occurrences, feed, 30, -90,
        routes=[("GET", r"api\.gbif\.org", answer(results))])
    assert len(valid(features)) == 1
    assert features[0].properties["License"] == "https://creativecommons.org/licenses/by/4.0/legalcode"
