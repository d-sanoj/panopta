"""Cloud frames: time lists from capabilities, the cloud key, cross-satellite matching, bad answers."""

from datetime import UTC, datetime

import numpy as np
import pytest

from app.services.feeds import clouds
from app.services.feeds.http import FeedError

SINCE = datetime(2026, 12, 10, 18, 0, tzinfo=UTC)


def test_expand_interval_and_single_times():
    times = clouds.expand_interval("2024-09-23T00:00:00.000Z/2026-12-10T20:40:00.000Z/PT10M", SINCE)
    assert times[0] == SINCE and times[-1] == datetime(2026, 12, 10, 20, 40, tzinfo=UTC) and len(times) == 17
    assert clouds.expand_interval("2026-12-10T17:00:00.000Z", SINCE) == []
    assert clouds.expand_interval("2026-12-10T19:00:00Z/2026-12-10T21:00:00Z/PT3H", SINCE) == [datetime(2026, 12, 10, 19, tzinfo=UTC)]


def test_times_from_wms_lists_and_missing_layer():
    xml = ('<Layer><Name>a</Name><Dimension name="time" units="ISO8601">2026-12-10T17:00:00.000Z,'
           '2026-12-10T18:00:00.000Z,2026-12-10T19:00:00.000Z</Dimension></Layer>')
    assert [t.hour for t in clouds.times_from_wms(xml, "a", SINCE)] == [18, 19]
    with pytest.raises(FeedError):
        clouds.times_from_wms(xml, "b", SINCE)


def test_pick_newest_not_too_old():
    times = [datetime(2026, 12, 10, 18, m, tzinfo=UTC) for m in (0, 10, 20)]
    moment = datetime(2026, 12, 10, 18, 25, tzinfo=UTC)
    assert clouds.Clouds.pick(times, moment, 60).minute == 20
    assert clouds.Clouds.pick(times, datetime(2026, 12, 10, 20, 0, tzinfo=UTC), 60) is None


def test_colormap_nearest_colour():
    rows = "".join(f'<ColorMapEntry rgb="{g},{g},{g}" transparent="false" sourceValue="x" value="({t},{t + 1}]"/>'
                   for g, t in zip(range(0, 250, 4), range(40, -100, -2), strict=False))
    lut = clouds.colormap(rows)
    data = np.array([[[100]], [[100]], [[100]], [[255]]], np.uint8)  # grey 100: entry at 100 exactly
    assert clouds.temperature_of("gibs", data, None, lut)[0, 0] == pytest.approx(40 - 2 * 25 + 0.5)
    blend = np.array([[[102]], [[101]], [[103]], [[255]]], np.uint8)  # a resampled blend: nearest entry
    assert not np.isnan(clouds.temperature_of("gibs", blend, None, lut)[0, 0])


def test_cloud_key_clear_and_cold_and_poles():
    lats = np.array([0.0, 80.0])
    cover = clouds.cover_of(np.array([[25.0, -60.0, np.nan], [-30.0, -60.0, 0.0]]), lats)
    assert cover[0, 0] == 0 and cover[0, 1] == 1 and np.isnan(cover[0, 2])
    assert cover[1, 0] == 0  # frozen ground near the pole is not cloud
    assert cover[1, 1] > 0.3


def test_match_to_removes_calibration_offset():
    rng = np.random.default_rng(1)
    reference = rng.random((300, 300))
    brighter = np.clip(reference * 0.7 + 0.25, 0, 1)
    matched = clouds.match_to(brighter, reference, np.ones((300, 300)))
    assert abs(np.mean(matched) - np.mean(reference)) < 0.02


def test_decode_refuses_error_pages():
    with pytest.raises(FeedError, match="no image"):
        clouds.decode(b"<html><body>Service unavailable</body></html>")
