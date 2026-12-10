"""The before/after pair offered with recent imagery: the clearest earlier pass of the same kind."""

from app.services.recent_imagery import before_pick


def item(id_, product, day, cloud, coverage=100):
    return {"id": id_, "product": product, "day": day, "cloud": cloud, "coverage": coverage}


def test_before_pick_is_clearest_older_same_family():
    results = [item("s2-new", "s2", "2026-12-08", 5), item("s2-near", "s2", "2026-12-05", 0),  # too recent (< 7 days)
               item("s2-old-cloudy", "s2", "2026-11-25", 40), item("s2-old-clear", "s2", "2026-11-20", 2),
               item("hls-old", "hls-s30", "2026-11-15", 0)]
    assert before_pick(results, "s2-new") == "s2-old-clear"


def test_before_pick_prefers_newer_on_ties_and_handles_none():
    results = [item("a", "hls-s30", "2026-12-08", 1), item("b", "hls-l30", "2026-11-20", 3), item("c", "hls-s30", "2026-11-28", 3)]
    assert before_pick(results, "a") == "c"
    assert before_pick(results, None) is None
    assert before_pick([item("a", "s2", "2026-12-08", 1)], "a") is None
