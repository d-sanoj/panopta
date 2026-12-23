"""The moving logo is drawn from outlines alone, so that it is as sharp as the still one at every size."""

import re
from pathlib import Path

EARTH = Path(__file__).resolve().parent.parent / "app" / "views" / "static" / "earth"
MOVING, STILL = ((EARTH / name).read_text() for name in ("panopta-loading.svg", "panopta.svg"))


def numbers(path):
    return [float(number) for number in re.findall(r"-?\d+(?:\.\d+)?", path)]


def test_nothing_in_the_logos_is_drawn_in_pixels():
    for svg in (MOVING, STILL):
        assert not re.search(r"<(filter|image|foreignObject|mask)\b|filter=|data:", svg)


def test_the_first_frame_is_the_still_logo():
    body = re.search(r'<path d="([^"]+)"><animate', MOVING)[1].split("Z")[0]
    assert numbers(body) == numbers(re.search(r'<g>\s*<path d="([^"]+)"', STILL)[1])


def test_each_frame_has_its_moment():
    times, frames = (re.search(rf'{name}="([^"]+)"', MOVING)[1].split(";") for name in ("keyTimes", "values"))
    assert len(times) == len(frames) == 108
    moments = [float(time) for time in times]
    assert moments[0] == 0 and moments == sorted(set(moments)) and moments[-1] < 1


def test_the_interface_uses_the_logos_yellow():
    yellow = re.search(r'<circle[^>]*fill="(#\w{6})"', STILL)[1]
    sheets = "".join(sheet.read_text() for sheet in EARTH.glob("*.css"))
    assert re.findall(r"--accent:\s*(#\w+)", sheets) == [yellow]
    assert re.search(r'ACCENT = "(#\w+)"', (EARTH / "palette.js").read_text())[1] == yellow
