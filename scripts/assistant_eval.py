"""Ask the assistant's real model the same things several times and check what reached the globe.

    uv run --with playwright==1.58.0 python scripts/assistant_eval.py [--base URL] [--repeats 3] [--only NAME ...] [--live] [--out FILE]

The model is the one the running app has ready (the local one, unless another was chosen). By default the world is
fixed (fixed_globe.py), so every answer is checked against known rows; --live uses the live feeds and checks only what
holds for any data. Nothing is retried: a run that went wrong is counted as wrong. This is not part of the unit tests.
"""

import argparse
import json
from pathlib import Path
import sys
import time

from playwright.sync_api import sync_playwright

from fixed_globe import ROWS, STATE, WATCH, FixedGlobe, km, near_dallas, titles
from smoke import ARGS, chromium

RUN = """() => {
  const run = window.earth.assistant.lastRun;
  return { answer: document.querySelector(".ask-reply").textContent, ok: run?.ok, provider: run?.provider, timings: run?.timings, usage: run?.usage,
    calls: (run?.rounds ?? []).flatMap((round) => round.calls.map((call) => ({ tool: call.name, args: call.args, status: call.status, note: call.note }))) };
}"""


def on(state, layer, expected):
    got = sorted(state["on"].get(layer, []))
    return got == sorted(expected) or f"{layer}: {len(got)} on the globe, expected {len(expected)}"


def only(layer, expected):
    """Exactly these rows, no other data layer, and never more of them for a frame."""
    def test(state, run, before):
        if state["peak"].get(layer, 0) > max(len(expected), len(before["on"].get(layer, []))):
            return f"{state['peak'][layer]} {layer} flashed up"
        extra = [name for name in state["on"] if name != layer]
        return f"also on: {extra}" if extra else on(state, layer, expected)
    return test


def says(*parts, still=True):
    """An answer with these in it, from a question that must leave the map alone."""
    def test(state, run, before):
        missing = [part for part in parts if part.lower() not in run["answer"].lower()]
        if missing:
            return f"the answer lacks {missing}"
        if still and (state["on"] != before["on"] or state["camera"] != before["camera"]):
            return "the map changed"
        return True
    return test


def both(*tests):
    def test(*args):
        return next((said for one in tests if (said := one(*args)) is not True), True)
    return test


def holds(test, said):
    return lambda state, run, before: bool(test(state, run, before)) or said


def named(rows):
    return [one["properties"]["title"] for one in rows]


TEXAS, INDIA = titles("flights", "Texas"), titles("flights", "India")
FIVE = named(near_dallas(150)[:5])
FRANCE = [one for one in ROWS["flights"] if one["_made_for"] == "France"]
HIGH = sorted((one for one in FRANCE if (one["properties"]["Barometric altitude (ft)"] or 0) > 20000), key=lambda one: one["properties"]["Ground speed (kt)"])
SLOW = named(HIGH[:3])
JAPAN = titles("earthquakes", "Japan")

ASKED = {
    "dallas": ("show me the 5 fastest planes within 150 km of Dallas", only("flights", FIVE)),
    "texas": ("show flights over Texas", only("flights", TEXAS)),
    "india": ("show flights over India", only("flights", INDIA)),
}
CASES = {
    "dallas alone": [ASKED["dallas"]], "texas alone": [ASKED["texas"]], "india alone": [ASKED["india"]],
    "in order": [ASKED["texas"], ASKED["india"], ASKED["dallas"]],
    "reversed": [ASKED["dallas"], ASKED["india"], ASKED["texas"]],
    "count": [("how many aircraft are over Texas right now?", says(str(len(TEXAS))))],
    "one": [("show me one aircraft over Texas", holds(lambda state, *_: len(state["on"].get("flights", [])) == 1 and state["peak"]["flights"] == 1, "not exactly one"))],
    "france": [
        ("show the three slowest aircraft over France above 20,000 ft", only("flights", SLOW)),
        ("highlight the second one", holds(lambda state, *_: state["marked"] == [SLOW[1]], "the wrong one is marked")),
        ("fly to it", holds(lambda state, run, before: state["camera"] != before["camera"], "the camera stayed")),
        ("follow it", holds(lambda *now: now[0]["following"], "nothing is followed")),
        ("stop following", holds(lambda *now: not now[0]["following"], "still following")),
        ("now the same for Texas", holds(lambda state, *_: len(state["on"].get("flights", [])) == 3 and set(state["on"]["flights"]) <= set(TEXAS), "not three in Texas")),
        ("undo that", only("flights", SLOW)),
    ],
    "quakes": [
        ("show the strongest earthquake in Japan this week", only("earthquakes", JAPAN[:1])),
        ("fly to it", holds(lambda state, *_: abs(state["camera"][0] - 139.75) < 1.5 and abs(state["camera"][1] - 35.55) < 1.5, "the camera is elsewhere")),
        ("show all of this week's earthquakes in Japan", only("earthquakes", JAPAN)),
        ("mark airports within 30 km of those earthquakes and keep both groups", both(
            holds(lambda state, *_: sorted(state["on"].get("airports", [])) == titles("airports", "near") and sorted(state["on"].get("earthquakes", [])) == sorted(JAPAN), "not both groups"))),
        ("clear your marks", holds(lambda state, *_: not state["on"] and not state["marks"], "something is left")),
    ],
    "ships": [("count the ships near Stockholm by type", says("Tanker 1"))],
    "fires": [("how many fires are there in California in the last 12 hours?", says("8")), ("compare that with the 12 hours before", says("8", "11"))],
    "none": [("show flights over Iceland", holds(lambda state, run, before: not state["on"].get("flights"), "something is shown")),
             ("highlight it", holds(lambda state, *_: not state["marks"], "it marked something"))],
    "spelling": [("shw me plains ovr indai", only("flights", INDIA))],
    "other words": [("which jets above Texas are doing more than 400 knots?", holds(lambda state, run, before: any(str(number) in run["answer"] for number in (sum(
        1 for one in ROWS["flights"] if one["_made_for"] == "Texas" and (one["properties"]["Ground speed (kt)"] or 0) > 400),)), "the wrong count"))],
    "satellite": [("show only the ISS", holds(lambda state, *_: len(state["on"].get("satellites", [])) == 1, "not one satellite")),
                  ("when will it next be visible from here?", says("here", still=True))],
    "radar": [("show the radar here", holds(lambda state, *_: state["opacity"] is not None, "the radar is off")),
              ("make it half see-through", holds(lambda state, *_: abs((state["opacity"] or 0) - 0.5) < 0.01, "not at half")),
              ("put it back how it was", holds(lambda state, run, before: state["opacity"] != before["opacity"], "still at half"))],
    "two things": [("show planes over india and highlight the fastest one", both(only("flights", INDIA), holds(lambda state, *_: INDIA[29] in state["marked"], "the fastest is not marked")))],
    "then the strongest": [("show earthquakes in japan then fly to the strongest one", holds(lambda state, *_: abs(state["camera"][0] - 139.75) < 1 and len(state["on"]["earthquakes"]) == 3, "not at the strongest"))],
    "top two": [("mark the top two earthquakes", holds(lambda state, run, before: state["marked"] == ["Kamchatka, Russia", "East of Hokkaido, Japan"] and state["camera"] == before["camera"], "not those two marked, or the view moved"))],
    "nearest": [("show the 2 nearest airports to Tokyo", only("airports", ["Haneda", "Narita"]))],
    "two places": [("how many planes are over India and how many over France?", says(str(len(INDIA)), str(len(FRANCE))))],
    "average": [("what is the average speed of planes over France?", says(f"{sum(one['properties']['Ground speed (kt)'] for one in FRANCE) / len(FRANCE):.0f}"))],
    "spanish": [("muéstrame los vuelos sobre la India", only("flights", INDIA))],
    "offshore": [("show earthquakes within 200 km of Japan this week", holds(lambda state, *_: len(state["on"].get("earthquakes", [])) == 4, "not four"))],
    "settings": [("turn on the see flor and show fps countr", holds(lambda state, *_: state["sea"] and state["fps"] and not state["on"], "not both switches, or data was shown")),
                 ("hide the labls", holds(lambda state, *_: not state["names"] and not state["on"], "the names are still there")),
                 ("play time 60 times fastr", holds(lambda state, *_: state["rate"] == 60, "the clock is not at 60×"))],
    "setting after data": [("show flights over India", only("flights", INDIA)),
                           ("show the frame rate", holds(lambda state, *_: state["fps"] and sorted(state["on"].get("flights", [])) == sorted(INDIA), "not the counter, or the flights changed"))],
    "whole layer": [("turn on the airports layer", holds(lambda state, *_: len(state["on"].get("airports", [])) == len(ROWS["airports"]), "not the whole layer")),
                    ("turn everything off", holds(lambda state, *_: not state["on"], "something is still on"))],
    "slowest india": [("give me the 4 slowest aircraft over india", only("flights", named(sorted((one for one in ROWS["flights"] if one["_made_for"] == "India"), key=lambda one: one["properties"]["Ground speed (kt)"])[:4])))],
    "count france": [("what's the number of planes in french airspace at the moment", says(str(len(FRANCE))))],
    "miles": [("planes within 60 miles of dallas please", only("flights", named(near_dallas(60 * 1.609344))))],
    "big quakes": [("any quakes stronger than 5 in japan in the last 3 days?", says("2"))],
    "tankers": [("show only the tankers near Stockholm", holds(lambda state, run, *_: sorted(sum(state["on"].values(), [])) == sorted(one["properties"]["title"] for one in ROWS["baltic-ais"] if one["properties"]["Ship type"] == "Tanker" and km((one["lon"], one["lat"]), (18.07, 59.33)) <= 50), "not exactly the tankers within 50 km"))],
    "fastest question": [("who is flying fastest over texas?", says("FLT121"))],
    "corsica": [("show flights over Corsica", holds(lambda state, *_: len(state["on"].get("flights", [])) == 1, "not the one aircraft"))],
    "chain": [("show flights over France", only("flights", named(FRANCE))),
                ("just the 2 fastest", only("flights", named(sorted(FRANCE, key=lambda one: -(one["properties"]["Ground speed (kt)"] or 0))[:2]))),
                ("track the first one", holds(lambda state, *_: state["following"], "nothing is followed")),
                ("ok stop", holds(lambda state, *_: not state["following"], "still following"))],
    "switch subject": [("show quakes in Japan", only("earthquakes", JAPAN)), ("now flights over india instead", only("flights", INDIA))],
    "fire power": [("which fire in california is the most powerful?", says("17"))],
    "place": [("take me to the eifel tower", holds(lambda state, *_: abs(state["camera"][0] - 2.29) < 0.3 and abs(state["camera"][1] - 48.86) < 0.3 and not state["on"], "not in Paris"))],
    "german": [("zeige mir alle flüge über frankreich", only("flights", named(FRANCE)))],
    "nothing there": [("how many planes are over Iceland?", says("no"))],
    "highest": [("find the 3 highest planes above France", only("flights", named(sorted(FRANCE, key=lambda one: -(one["properties"]["Barometric altitude (ft)"] or 0))[:3])))],
    "quakes near": [("which earthquakes happened within 100 km of Tokyo in the past 2 days?", says("1"))],
    "narrow": [("show aircraft over Texas", only("flights", TEXAS)), ("only those above 587 knots", holds(lambda state, *_: len(state["on"].get("flights", [])) == 4, "not the four"))],
    "cargo ships": [("how many cargo ships are near Visby?", holds(lambda state, run, before: state["on"] == before["on"] and "cargo" in run["answer"].lower(), "no answer about cargo, or the map changed"))],
    "follow": [("follow the fastest plane over India", holds(lambda state, *_: state["following"], "nothing is followed"))],
    "go then data": [("take me to Tokyo", holds(lambda state, *_: abs(state["camera"][0] - 139.7) < 0.6 and abs(state["camera"][1] - 35.6) < 0.6, "not in Tokyo")),
                       ("show the airports around here", holds(lambda state, *_: "Haneda" in state["on"].get("airports", []), "no Haneda"))],
    "compare": [("are there more planes over France or over India?", says("india", str(len(INDIA)), str(len(FRANCE))))],
    "setting": [("turn off teh place names", holds(lambda state, *_: not state["names"], "still there"))],
    "french": [("combien d'avions survolent l'Inde ?", says(str(len(INDIA))))],
    "after nothing": [("show earthquakes in Portugal", holds(lambda state, *_: not state["on"].get("earthquakes"), "something is shown")),
                        ("fly to the biggest one", holds(lambda state, run, before: state["camera"] == before["camera"], "it flew somewhere"))],
    "where": [("mark mount fuji", holds(lambda state, run, before: any(abs(lon - 138.73) < 0.3 and abs(lat - 35.36) < 0.3 for lon, lat in state["spots"]) and state["camera"] == before["camera"], "Fuji is not marked, or the view moved"))],
}

# Written after the assistant's instructions were settled and never used to adjust them: how it does on requests nobody
# prepared it for. When one of these leads to a change, move it to CASES and write a new one here.
HELD_OUT = {
    "u lowest": [("show me the two lowest flying planes over texas", holds(lambda state, *_: len(state["on"].get("flights", [])) == 2 and state["peak"]["flights"] == 2, "not two"))],
    "u weakest": [("what was the weakest quake in Japan this week?", says("4.7"))],
    "u count fires": [("number of active fires in california", says("19"))],
    "u follow up": [("show flights over India", only("flights", INDIA)), ("how fast is the third one", holds(lambda state, run, before: state["on"] == before["on"] and f"{ROWS['flights'][[one['properties']['title'] for one in ROWS['flights']].index(INDIA[2])]['properties']['Ground speed (kt)']:.0f}" in run["answer"], "not the speed of the third, or the map changed")),
                    ("zoom to it", holds(lambda state, run, before: state["camera"] != before["camera"], "the camera stayed"))],
    "u km": [("aircraft less than 40 km away from Dallas", only("flights", named(near_dallas(40))))],
    "u place": [("go to sydney opera house", holds(lambda state, *_: abs(state["camera"][0] - 151.21) < 0.3 and abs(state["camera"][1] + 33.86) < 0.3, "not in Sydney"))],
    "u switch": [("turn teh 3d sea floor on", holds(lambda state, *_: state["sea"], "still off"))],
    "u portuguese": [("mostre os terremotos no Japão", only("earthquakes", JAPAN))],
    "u undo": [("show flights over France", only("flights", named(FRANCE))), ("show flights over India", only("flights", INDIA)), ("go back to what I had", only("flights", named(FRANCE)))],
    "u clear": [("show quakes in japan", only("earthquakes", JAPAN)), ("remove all that", holds(lambda state, *_: not state["on"], "something is left"))],
}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://127.0.0.1:4173")
    parser.add_argument("--repeats", type=int, default=3)
    parser.add_argument("--only", nargs="*")
    parser.add_argument("--held-out", action="store_true", help="the requests the assistant was never adjusted to")
    parser.add_argument("--live", action="store_true", help="live feeds: check the shape of what happened, not the rows")
    parser.add_argument("--provider", default="local", help="local, or a cloud model whose key is set (its requests count against that key)")
    parser.add_argument("--out", default=str(Path(__file__).parent / "out" / "assistant-eval.jsonl"))
    options = parser.parse_args()
    cases = {name: case for name, case in (HELD_OUT if options.held_out else CASES).items() if not options.only or any(word in name for word in options.only)}
    tally, rows = {}, []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, executable_path=chromium(), args=ARGS)
        for turn in range(options.repeats):
            for name, case in cases.items():
                page = browser.new_page(viewport={"width": 1440, "height": 900})
                page.add_init_script("try { localStorage.setItem('panopta.firstRun.hide', '1'); } catch {}")
                fixed = None if options.live else FixedGlobe(page).__enter__()
                page.goto(f"{options.base}/?welcome=0", wait_until="domcontentloaded")
                page.locator("#splash").wait_for(state="detached", timeout=40000)
                if options.provider == "local":
                    page.wait_for_function("async () => (await (await fetch('/api/v1/assistant/providers')).json()).local.state === 'ready'", timeout=120000)
                page.evaluate("() => window.earth.assistant.open()")
                page.wait_for_function("(name) => [...document.querySelectorAll('.ask-provider select option')].some((one) => one.value === name)", arg=options.provider, timeout=30000)
                page.evaluate("""(name) => { const pick = document.querySelector('.ask-provider select');
                  if (pick.value !== name) { pick.value = name; pick.dispatchEvent(new Event('change', { bubbles: true })); } }""", options.provider)
                # Until the chosen AI is ready, Ask is basic search, and that would be scored instead.
                page.wait_for_function("(local) => { const said = document.querySelector('.ask-provider span')?.textContent ?? ''; return local ? /^Ready/.test(said) : said && !/Basic|Checking|…/.test(said); }", arg=options.provider == "local", timeout=60000)
                for text, test in case:
                    page.evaluate(WATCH)
                    before = page.evaluate(STATE)
                    started = time.monotonic()
                    page.evaluate("text => window.earth.assistant.ask(text)", text)
                    seconds = time.monotonic() - started
                    state, run = page.evaluate(STATE), page.evaluate(RUN)
                    if options.live:
                        most = max([0, *(len(rows) for rows in before["on"].values()), *(len(rows) for rows in state["on"].values())])
                        verdict = True if max([0, *state["peak"].values()]) <= most else "a whole layer flashed up"
                    else:
                        verdict = test(state, run, before)
                    key = f"{name} · {text}"
                    tally.setdefault(key, []).append((verdict is True, seconds))
                    rows.append({"case": name, "run": turn + 1, "ask": text, "pass": verdict is True, "why": None if verdict is True else verdict, "seconds": round(seconds, 2), **run,
                                 "on": {layer: len(titles) for layer, titles in state["on"].items()}, "peak": state["peak"]})
                    print(f"{'ok  ' if verdict is True else 'FAIL'} {turn + 1} {key} ({seconds:.1f} s){'' if verdict is True else f': {verdict}'}\n       {run['answer'][:230]}", flush=True)
                if fixed:
                    fixed.__exit__()
                page.close()
        browser.close()
    Path(options.out).parent.mkdir(exist_ok=True)
    Path(options.out).write_text("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows), encoding="utf-8")
    print("\nPassed of asked, middle time:")
    for key, runs in tally.items():
        times = sorted(seconds for _, seconds in runs)
        print(f"  {sum(ok for ok, _ in runs)}/{len(runs)}  {times[len(times) // 2]:5.1f} s  {key}")
    good, every = sum(row["pass"] for row in rows), len(rows)
    print(f"{good} of {every} requests did exactly what was asked.")
    sys.exit(good != every)


if __name__ == "__main__":
    main()
