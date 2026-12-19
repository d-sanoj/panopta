"""Exact areas, checked against an oracle that shares no code with them: a plain winding-number test, and places
whose country or state is a matter of fact."""

import math
import random

import numpy as np
import pytest

from app.services import geography


def winding(ring, x, y):
    """How often a ring goes round a point. Written one point at a time, unlike the code under test."""
    turns = 0
    for (x1, y1), (x2, y2) in zip(ring, ring[1:] + ring[:1]):
        left = (x2 - x1) * (y - y1) - (x - x1) * (y2 - y1)
        if y1 <= y < y2 and left > 0:
            turns += 1
        elif y2 <= y < y1 and left < 0:
            turns -= 1
    return turns


def in_region(polygons, x, y):
    return any(winding(rings[0], x, y) and not any(winding(hole, x, y) for hole in rings[1:]) for rings in polygons)


def test_random_shapes_with_holes_and_islands_match_the_oracle():
    rng = random.Random(7)
    for _ in range(12):
        def blob(cx, cy, size):
            return [(cx + size * rng.uniform(0.5, 1) * math.cos(a), cy + size * rng.uniform(0.5, 1) * math.sin(a))
                    for a in np.linspace(0, 2 * math.pi, rng.randint(5, 40), endpoint=False)]
        cx, cy = rng.uniform(-120, 120), rng.uniform(-50, 50)
        polygons = [[blob(cx, cy, 8), blob(cx, cy, 2.5)], [blob(cx + 20, cy, 3)]]
        area = geography.from_geometry({"type": "MultiPolygon", "coordinates": polygons}, "test")
        points = [(rng.uniform(cx - 10, cx + 25), rng.uniform(cy - 10, cy + 10)) for _ in range(600)]
        found = geography.inside(area, *zip(*points))
        assert found.tolist() == [in_region(polygons, x, y) for x, y in points]
        assert 0 < found.sum() < 600


@pytest.mark.parametrize("name, inside, outside", [
    ("Texas", [(-96.8, 32.78), (-106.4, 31.8), (-97.4, 25.95), (-101.8, 35.2)], [(-97.5, 35.47), (-93.75, 32.5), (-99.5, 25.7), (-106.65, 35.1)]),
    ("India", [(72.88, 19.08), (92.75, 11.65), (94.9, 27.5), (77.2, 28.6)], [(79.86, 6.93), (90.4, 23.8), (74.35, 31.55), (85.3, 27.7)]),
    ("South Africa", [(28.04, -26.2), (18.6, -33.9)], [(27.8, -29.5), (25.9, -24.65)]),  # Lesotho is a hole in it
    ("Russia", [(37.6, 55.75), (-173.2, 64.4), (158.6, 54.5)], [(-165.4, 64.5), (24.94, 60.17)]),  # across the date line
    ("Antarctica", [(0, -90), (166.7, -77.85)], [(-68.3, -54.8)]),
    ("France", [(2.35, 48.85), (9.0, 42.1)], [(7.45, 46.95), (-0.13, 51.5)]),
])
def test_known_places_lie_where_they_are(name, inside, outside):
    area, _ = geography.find(name)
    assert geography.inside(area, *zip(*inside)).all()
    assert not geography.inside(area, *zip(*outside)).any()


def test_a_point_on_the_outline_is_inside_and_the_date_line_is_no_edge():
    square = geography.from_geometry({"type": "Polygon", "coordinates": [[(0, 0), (2, 0), (2, 2), (0, 2), (0, 0)]]}, "square")
    assert geography.inside(square, [0, 1, 2, 2.0001], [1, 0, 2, 1]).tolist() == [True, True, True, False]
    fiji = geography.box(176, -20, -178, -15)
    assert geography.inside(fiji, [179.9, -179.9, 0, 175], [-17, -17, -17, -17]).tolist() == [True, True, False, False]
    assert fiji.bbox == (176, -20, -178, -15)


def test_distance_is_measured_from_the_edge_of_an_area_and_not_from_its_middle():
    texas, _ = geography.find("Texas")
    # Oklahoma City is about 160 km north of the Red River; the middle of Texas is 480 km away.
    gap = geography.edge_distances_km(texas, [-97.5, -96.8, -0.1], [35.47, 32.78, 51.5], 300)
    assert 130 < gap[0] < 190 and gap[1] == 0 and gap[2] == np.inf
    for lon, lat in ((-97.5, 35.47), (-93.0, 31.0), (-104.0, 33.0)):
        one = geography.shape_distance_km(texas.geometry, lon, lat)
        assert geography.edge_distances_km(texas, [lon], [lat], 1000)[0] == pytest.approx(one, rel=0.02)


def test_distances_match_the_haversine_formula_within_the_ellipsoid_error():
    def haversine(lon1, lat1, lon2, lat2):
        a, b, c, d = map(math.radians, (lon1, lat1, lon2, lat2))
        h = math.sin((d - b) / 2) ** 2 + math.cos(b) * math.cos(d) * math.sin((c - a) / 2) ** 2
        return 2 * 6371.0088 * math.asin(math.sqrt(h))
    rng = random.Random(3)
    for _ in range(200):
        a, b = [(rng.uniform(-180, 180), rng.uniform(-89, 89)) for _ in range(2)]
        assert geography.distances_km([a[0]], [a[1]], [b])[0] == pytest.approx(haversine(*a, *b), rel=0.006)


def test_lines_and_shapes_count_when_they_meet_the_area():
    square = geography.box(0, 0, 10, 10)
    assert geography.touches(square, {"type": "LineString", "coordinates": [(-5, 5), (15, 5)]})  # no vertex inside
    assert geography.touches(square, {"type": "Polygon", "coordinates": [[(-20, -20), (30, -20), (30, 30), (-20, 30), (-20, -20)]]})  # around it
    assert not geography.touches(square, {"type": "LineString", "coordinates": [(-5, 12), (15, 12)]})


def test_names_prefer_the_country_unless_the_person_says_which():
    assert geography.find("Georgia")[0].kind == "country"
    assert geography.find("Georgia", "the state of Georgia")[0].label == "Georgia, United States of America"
    assert geography.find("usa")[0].label == "United States of America"
    assert geography.find("Atlantis")[0] is None
    assert geography.well_known("Texas") == "Texas, United States of America"
    assert geography.well_known("Tokyo") is None


def test_countries_of_points_and_the_sea():
    assert geography.countries_of([2.35, -30, 27.8], [48.85, 40, -29.5]) == ["France", None, "Lesotho"]
