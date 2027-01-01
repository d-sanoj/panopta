"""The rules a job must pass, one function for each gate after the first (intents.py has that one). Each gives rows of
(rule, where, change): what is wrong, where, and what to do about it. An empty list means the gate is open.

They hold what can be measured. Taste stays with the app: it picks the blocks, colors and composition, and these only
refuse a picture that says something wrong, hides the answer or cannot be read.
"""

from datetime import UTC, datetime, timedelta
import re

FEW, LABELS, LEAST_FPS, LEAST_CONTRAST = 200, 8, 30, 3.0
MOST_BLACK = 0.5  # of what 3D shapes paint: beyond this their colors were lost, or they cover the map with nothing
LEAST_VIVID, LEAST_APART = 2.0, 0.26  # contrast and distance in OKLab: orange on the gray map has 2.2 and 0.28, light gray 2.0 and 0.17
LEAST_PAINT = 1.8  # see-through domes and thin links that are plain to see reach 2.3; gray on gray stays at 1.5 or less

# The 36 building blocks: how high each lies, whether it moves, and what it shows.
BLOCKS = {
    "heat": ("field", False, "where many points on the ground are dense"), "contours": ("field", False, "lines of equal value over a grid"),
    "columns": ("area", False, "counts by area as towers"), "raise": ("area", False, "a number for each country as height"),
    "spotlight": ("area", False, "the place asked about, the rest steps back"), "nearest": ("area", False, "which place is closest to each spot"),
    "flow": ("flow", True, "wind and currents as drifting particles"), "routes": ("path", True, "flights and ships on raised ways, with those moving now"),
    "trails": ("path", True, "where many things have just been"), "ribbons": ("path", False, "how much moves between places"),
    "wave": ("field", True, "a quake's waves at their real speed"), "storm": ("flow", True, "a cyclone turning along its track"),
    "shells": ("area", False, "clear layers at the heights of orbits"), "orbit": ("path", True, "one satellite's loop around the Earth"),
    "beams": ("things", False, "the strongest places, seen from far away"), "below": ("things", False, "how deep things are"),
    "cloud": ("field", False, "smoke, ash or dust at its height"), "dome": ("area", False, "what a radar, tower or satellite can reach"),
    "reach": ("things", True, "what lies near something, counted"), "links": ("path", False, "what is connected"),
    "timeline": ("things", True, "events in the order they happened"), "swipe": ("area", False, "one place on two dates"),
    "front": ("area", True, "a fire or flood growing by day"), "cone": ("area", False, "what happened, and how sure the forecast is"),
    "labels": ("words", False, "names that keep apart"), "chart": ("words", False, "a small chart at each place"),
    "rings": ("words", False, "parts of a whole at each place"), "clusters": ("things", False, "one number far away, every item close up"),
    "model": ("things", False, "the real aircraft, ship or satellite up close"), "tour": ("words", False, "the answer in steps the person presses through"),
    "daylight": ("field", True, "the line between day and night"), "landscape": ("field", False, "a grid as mountains"),
    "water": ("field", False, "which land goes under"), "slice": ("area", False, "a cut through the Earth"),
    "strikes": ("things", True, "lightning as it is reported"), "weather": ("flow", True, "rain or snow falling where it falls"),
}
GROUND_ONLY = {"heat", "columns", "nearest", "clusters", "contours", "landscape"}  # these flatten what flies
COUNTING = {"heat", "columns", "contours", "landscape"}  # how many there are over each area, which is true of what flies too
IN_THE_AIR = {"shells", "orbit", "routes", "trails", "model", "beams", "own", "timeline"}
GRID = {"contours", "landscape"}
DOTS = {"beams", "reach", "clusters", "columns", "heat", "below", "nearest"}  # these stand for things that are at one spot each
IN_ORDER = {"timeline", "trails", "front", "storm", "chart", "cone", "swipe", "wave", "strikes", "tour", "own"}  # these say when something was
WHEN = {"when", "period", "week"}  # what a complete answer calls it when the time of each matters
TIMED = {"timeline": "events with a time", "front": "areas with a time"}


def fits(profile):
    """The blocks that suit a result, the best first, from the shape of its data."""
    count, shape, timed = profile.get("count") or 0, profile.get("shape"), bool(profile.get("timed"))
    if profile.get("above_ground"):
        found = ["orbit", "shells", "model", "labels"] if count <= 5 else ["shells", "routes", "trails", "labels"]
    elif shape == "grid":
        found = ["contours", "landscape", "flow", "weather"]
    elif shape == "lines":
        found = ["routes", "links", "ribbons", "spotlight", "labels"]
    elif shape == "areas":
        found = ["raise", "spotlight", "front", "labels", "chart"]
    elif shape == "table":
        found = ["raise", "chart", "rings"]
    elif count >= FEW:
        found = ["heat", "columns", "clusters", "beams", "labels"]
    else:
        found = ["beams", "labels", "reach", "links", "chart"]
    return [*(["timeline"] if timed and shape != "grid" and not profile.get("moving") else []), *found]


def question(record, layers, missed, complete, narrowed=False, now=None):
    """Gate 1. `layers`: which ids are real, id -> close ones. `missed`: layers that fit the person's words better."""
    wrong, now = [], now or datetime.now(UTC)
    for name, close in layers.items():
        if close is not None:
            wrong.append(("question.real", f"subject {name}", f"There is no layer called {name}.{' Close ones: ' + ', '.join(close) + '.' if close else ' Use find_capability.'}"))
    for one in missed:
        wrong.append(("intent.layers", one["layer"], f"{one['name']} fits the person's words too: {one['about']} Add it to subject, or send the question again as it is if you left it out on purpose."))
    if record.unclear:
        wrong.append(("question.unclear", "unclear", f"Ask the person one short question first: {record.unclear[0]}"))
    if not isinstance(record.time, str):
        for name in ("since", "until"):
            at = getattr(record.time, name)
            if at and at.year < 1900:
                wrong.append(("question.real", name, "No data reaches back before 1900."))
        if record.time.since and record.time.since > now + timedelta(days=16):
            wrong.append(("question.real", "since", "No forecast reaches more than 16 days ahead."))
    if not narrowed:
        left = {one.item for one in record.left_out}
        for item in complete.get("always", ()):
            if item["id"] not in record.must_show and item["id"] not in left:
                wrong.append(("question.complete", item["id"], f"A complete answer also shows {item['what']}. Add \"{item['id']}\" to must_show, or to left_out with the person's reason."))
    return wrong


def plan(record, must_show, tools, agents):
    """Gate 2. `tools`: role of an agent -> the tools it may use. `agents`: id -> role."""
    wrong, ids = [], [task.id for task in record.tasks]
    if len(set(ids)) < len(ids):
        wrong.append(("plan.order", "tasks", "Two tasks have the same id."))
    for task in record.tasks:
        if task.agent not in agents:
            wrong.append(("plan.tool", task.id, f"There is no agent {task.agent}. There are: {', '.join(agents)}."))
        elif task.tool not in tools[agents[task.agent]]:
            can = [name for name, own in tools.items() if task.tool in own]
            wrong.append(("plan.tool", task.id, f"{task.agent} may not use {task.tool}. {'That is for: ' + ', '.join(can) + '.' if can else 'There is no such tool.'}"))
        for need in task.needs:
            if need not in ids:
                wrong.append(("plan.order", task.id, f"It needs {need}, which is no task here."))
        for item in task.covers:
            if item not in must_show:
                wrong.append(("plan.covers", task.id, f'"{item}" is not in must_show.'))
    done, left = set(), {task.id: set(task.needs) & set(ids) for task in record.tasks}
    while ready := [name for name, needs in left.items() if needs <= done]:
        done.update(ready)
        for name in ready:
            del left[name]
    if left:
        wrong.append(("plan.order", ", ".join(left), "These tasks wait for each other in a circle."))
    covered = {item for task in record.tasks for item in task.covers}
    wrong += [("plan.covers", item, "No task covers this. Name it in the covers of the task that brings it.") for item in must_show if item not in covered]
    return wrong


def data(tasks, runs):
    """Gate 3. Every task that reads data has an answer, or has failed often enough to go on without it."""
    wrong = []
    for task in tasks:
        mine = [run for run in runs if run["task"] == task.id]
        if not any(run["status"] == "ok" for run in mine) and len(mine) < 3:
            last = f" The last try failed: {mine[-1]['error']}" if mine else ""
            wrong.append(("data.finished", task.id, f"{task.goal}: not done yet.{last}"))
    return wrong


def _dates(profile):
    """The fields of a result that hold a time."""
    return {name for name, about in (profile.get("fields") or {}).items() if isinstance(about, dict) and isinstance(about.get("min"), str) and MOMENT.match(about["min"])}


def design(record, profiles, kinds=(), quoted=lambda words: False, must_show=()):
    """Gate 4. The picture suits the data it shows."""
    wrong = []
    for name in record.shows:
        if name not in profiles:
            wrong.append(("design.fits", name, f"This job has no result {name}. It has: {', '.join(profiles) or 'none'}."))
    shown = {name: profiles[name] for name in record.shows if name in profiles}
    blocks = [layer.block for layer in record.layers]
    if record.form not in blocks:
        wrong.append(("design.fits", "form", f"form names the block that carries the picture, and no layer here uses {record.form}. Set form to one of these: {', '.join(dict.fromkeys(blocks))}; or use the block {record.form} in a layer."))
    for at, layer in enumerate(record.layers, 1):
        where = f"layer {at} ({layer.block})"
        if layer.block != "own" and layer.block not in BLOCKS:
            wrong.append(("design.fits", where, f"There is no such block. Use \"own\" for code of your own, or one of: {', '.join(BLOCKS)}."))
            continue
        if layer.result and layer.result not in record.shows:
            wrong.append(("design.fits", where, f"It shows {layer.result}, which is not in shows."))
        about = [shown[layer.result]] if layer.result in shown else list(shown.values()) if len(shown) == 1 else []
        named = layer.block == "labels" or (layer.role == "words" and layer.block == "own")
        if named and (layer.most or (max((profile.get("count") or 0 for profile in about), default=0) if layer.block == "own" else 0)) > LABELS:
            wrong.append(("design.fits", where, f"At most {LABELS} names can be read at once. Name the ones that matter most, and set most."))
        for profile in about:
            better = f"What fits: {', '.join(fits(profile))}."
            if profile.get("above_ground") and layer.block in GROUND_ONLY and not (layer.counts_by_area and layer.block in COUNTING):
                counting = f" If the picture is how many are over each area, such as a heat map of air traffic, say so with counts_by_area: true in this layer, and {layer.block} is right." if layer.block in COUNTING else ""
                wrong.append(("design.fits", where, f"These things are in the air or in orbit, and {layer.block} would put them flat on the ground. {better}{counting}"))
            elif layer.block == "heat" and profile.get("shape") in ("points", "mixed") and (profile.get("count") or 0) < FEW:
                wrong.append(("design.fits", where, f"{profile['count']} points are too few for a density field: it would invent areas between them. {better}"))
            elif layer.block == "heat" and profile.get("shape") == "lines":
                wrong.append(("design.fits", where, f"Lines are not points to count. {better}"))
            elif layer.block in GRID and profile.get("shape") != "grid" and (profile.get("shape") != "points" or (profile.get("count") or 0) < FEW):
                wrong.append(("design.fits", where, f"{layer.block} needs a grid of values, such as weather_field or shaking_field give. {better}"))
            elif layer.block in DOTS and profile.get("shape") == "grid":
                wrong.append(("design.fits", where, f"This is a value for every spot of an area, and {layer.block} would make it look like things at single spots. {better}"))
            elif layer.block in DOTS and profile.get("shape") in ("areas", "table"):
                wrong.append(("design.fits", where, f"These are whole areas, and {layer.block} would put a mark in the middle of each. Fill or raise the areas themselves. {better}"))
            elif layer.block in DOTS and profile.get("shape") == "lines":
                wrong.append(("design.fits", where, f"These are ways from one place to another, and {layer.block} is for things at one spot. {better}"))
            elif layer.block in TIMED and not profile.get("timed"):
                wrong.append(("design.fits", where, f"{layer.block} needs {TIMED[layer.block]}, and this result has no time field. {better}"))
            if layer.value and profile.get("fields") and layer.value not in profile["fields"]:
                wrong.append(("design.value", where, f"There is no field {layer.value}. There are: {', '.join(list(profile['fields'])[:16])}."))
    counted = [layer.result for layer in record.layers if layer.counts_by_area and layer.block in COUNTING]  # None: the only result there is
    flying = [name for name, profile in shown.items() if profile.get("above_ground") and name not in counted and None not in counted]
    if flying and not IN_THE_AIR & set(blocks):
        wrong.append(("design.fits", ", ".join(flying), f"Things in the air or in orbit belong at their real height. Use one of: {', '.join(sorted(IN_THE_AIR))}. For how many are over each area use one of {', '.join(sorted(COUNTING))}, with counts_by_area: true in its layer."))
    asked_when = WHEN & set(must_show)
    for name, profile in shown.items():
        if asked_when and profile.get("timed") and (profile.get("count") or 0) > LABELS and not IN_ORDER & set(blocks) and not any(layer.value in _dates(profile) for layer in record.layers):
            wrong.append(("design.fits", name, f"{profile['count']:,} events would all be there at once, with nothing that says when each was, and the answer must show that. Use timeline, trails, front or chart, or color them by {next(iter(sorted(_dates(profile))), 'their time field')} (value)."))
    moving = [block for block in dict.fromkeys(blocks) if BLOCKS.get(block, ("", False))[1]]
    if moving and record.motion == "none":
        wrong.append(("design.means", "motion", f"{', '.join(moving)} moves by itself. Say what the motion means, such as {{\"means\": \"the order the quakes came in\"}}."))
    if "compare" in kinds and not record.same_scale:
        wrong.append(("design.fits", "same_scale", "A comparison needs one scale for both sides. Set same_scale to true and give both the same low and high."))
    if record.camera == "go" and not (record.camera_because and quoted(record.camera_because)):
        wrong.append(("design.means", "camera", "The view belongs to the person. Use \"go\" only with camera_because, their own words that ask to be taken there; otherwise \"offer\" or \"stay\"."))
    return wrong


def drawing(record, measured, profiles):
    """Gate 5. What is on the map is what was found, and it moves smoothly. `measured` comes from the map, never from the app."""
    wrong = []
    if measured.get("stopped"):
        return [("draw.stopped", measured.get("drawing", "drawing"), f"The map stopped this drawing: {measured['stopped']} Mend the code and send it again.")]
    if measured.get("blank"):
        return [("draw.blank", measured.get("drawing", "drawing"), "Nothing can be seen. Check the code, or say where to look if everything lies elsewhere.")]
    enough = {name: max((layer.most for layer in record.layers if layer.most and layer.block != "labels" and layer.result in (None, name)), default=None) for name in record.shows}
    for name in record.shows:
        found = measured.get("drawn", {}).get(name)
        if not found:
            wrong.append(("draw.count", name, f"The code never read {name}. Use await map.rows(\"{name}\")."))
            continue
        wanted = min(found["rows"], enough[name] or found["rows"])
        if (profiles.get(name) or {}).get("shape") == "grid":  # each row is a field of its own, such as wind and rain: one is a whole picture
            wanted = min(wanted, 1)
        # A few of thousands that have no position or height to draw at do not make a drawing wrong; the answer says so.
        if found["drawn"] < wanted - (wanted // 100 if wanted > LABELS else 0):
            whole = f"{wanted:,}" if wanted == found["rows"] else f"the {wanted:,} your design asks for (of {found['rows']:,} rows)"
            wrong.append(("draw.count", name, f"{found['drawn']:,} of {whole} are shown. Give every one its touch, or call map.shows(rows) for a field or mesh that stands for them; if only the strongest are meant, set most in the design."))
    if measured.get("fps") is not None and measured["fps"] < LEAST_FPS:
        wrong.append(("draw.smooth", measured.get("drawing", "drawing"), f"It draws {measured['fps']:.0f} frames a second; {LEAST_FPS} is the least. Work outside the frame, draw fewer or simpler shapes, or use map.sprites, map.lines or a block."))
    return wrong


def readable(measured, ramp="kinds"):
    """Gate 6, the part that is measured: words with room, and colors that stand out from this map. On a ramp the weak end
    may fade, for there is little there, and so may the middle of a split; every other color has to be seen."""
    wrong = []
    if hidden := measured.get("labels", {}).get("hidden"):
        wrong.append(("review.labels", ", ".join(one or "a label" for one in hidden[:6]), f"{len(hidden)} names found no room. Name fewer, or shorten them."))
    colors = measured.get("contrast") or []
    if ramp in ("heat", "cool"):
        must = sorted(colors, key=lambda one: -one["ratio"])[:(len(colors) + 1) // 2]
    elif ramp == "split" and len(colors) > 2:
        must = [colors[0], colors[-1]]
    else:
        must = colors
    # A strong orange on a gray map is no lighter than 2 to 1, and yet plain to see: its hue tells it apart.
    vivid = lambda one: one["ratio"] >= LEAST_VIVID and one.get("apart", 0) >= LEAST_APART  # noqa: E731
    if pale := [one for one in must if one["ratio"] < LEAST_CONTRAST and not vivid(one)]:
        said = ", ".join(f"{one['color']} is {one['ratio']:.1f} to 1" for one in pale[:5])
        wrong.append(("review.contrast", ", ".join(one["color"] for one in pale[:5]), f"{said}. {'This color does' if len(pale) == 1 else 'These colors do'} not stand out from the map here; {LEAST_CONTRAST:.0f} to 1 is the least. Use {'a lighter or stronger one' if len(pale) == 1 else 'lighter or stronger ones'}, in the drawing and in its legend."))
    elif (measured.get("painted") or LEAST_PAINT) < LEAST_PAINT:  # what is really painted, whether or not the legend names it
        wrong.append(("review.contrast", "the drawing", f"Even its clearest parts reach only {measured['painted']:.1f} to 1 against the map under them. Use a lighter or stronger color, and name every color in the legend."))
    if (measured.get("black") or 0) > MOST_BLACK:
        wrong.append(("review.contrast", "the 3D shapes", f"{measured['black']:.0%} of what they paint is black, so they hide the map and say nothing. Check the colors: map.ramp gives a CSS color and map.rgba its numbers. Leave empty places clear, or use map.landscape."))
    return wrong


def review(record, must_show, measured, now_drawn, picture_of):
    """Gate 6. The critic looked at the newest picture, and what it says agrees with what was measured."""
    wrong = []
    if record.drawing != now_drawn:
        wrong.append(("review.fresh", record.drawing, f"The drawing on the map now is {now_drawn}. Look at that one."))
    elif picture_of.get(record.picture) != now_drawn:
        wrong.append(("review.fresh", record.picture, "That picture is older than the last change. Take a new one with take_picture and look at it."))
    if unseen := [item for item in must_show if item not in record.must_show]:
        wrong.append(("review.must_show", ", ".join(unseen), "Say true or false for each thing the answer must show."))
    if record.verdict == "pass":
        if absent := [item for item in must_show if record.must_show.get(item) is False]:
            wrong.append(("review.must_show", ", ".join(absent), "It cannot pass while this is missing. Use verdict fix and say what to change."))
        wrong += measured
    elif not record.problems:
        wrong.append(("review.must_show", "problems", "Say what to change: rule, where and change."))
    return wrong


NUMBER = re.compile(r"(?<![\w.])[-+]?\d[\d,\u202f\u00a0]*(?:\.\d+)?(?![\w]*\d)")


_MONTH = r"(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?"
MOMENT = re.compile(rf"\b\d{{4}}-\d\d(?:-\d\d)?(?:[T ]\d\d:\d\d(?::\d\d)?)?|\b\d{{1,2}}:\d\d(?::\d\d)?|\b{_MONTH} \d{{1,2}}(?:, \d{{4}})?\b|\b\d{{1,2}}\.? {_MONTH}(?: \d{{4}})?\b|\b(?:19|20)\d\d\b", re.I)


def numbers_in(text):
    """The numbers written in a text, without dates, times and those that are part of a name, such as JL30."""
    found = []
    for match in NUMBER.finditer(MOMENT.sub(" ", str(text))):
        try:
            found.append(abs(float(re.sub(r"[,\u202f\u00a0]", "", match.group()).rstrip("."))))
        except ValueError:
            continue
    return found


def answer(record, known_text, traced):
    """The last gate. Every number in the answer has a result behind it. `traced`: for each entry of numbers, None or what is wrong."""
    wrong = [("answer.traced", f"numbers {at} ({entry.value:g})", problem) for at, (entry, problem) in enumerate(zip(record.numbers, traced), 1) if problem]
    known = {abs(entry.value) for entry in record.numbers} | set(numbers_in(known_text))
    loose = [number for number in dict.fromkeys(numbers_in(record.text)) if not any(abs(number - one) <= max(0.0051, 0.0005 * abs(one)) for one in known)]
    if loose:
        wrong.append(("answer.traced", ", ".join(f"{number:g}" for number in loose[:8]), "These numbers are in the text without a source. Add each to numbers with the result, row and field it comes from, or leave it out."))
    return wrong
