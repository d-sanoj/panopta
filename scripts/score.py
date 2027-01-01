"""How well Panopta understands everyday questions: tests/questions/questions.json against app/services/meanings.py.

    uv run python scripts/score.py

Prints how often the right layer comes first and among the first five, for each kind of question and each category.
A third of the questions is held out: they are counted but their misses are not listed, so that nobody tunes on them
and the number stays honest.

Panopta runs no AI, so what kind of request it is (show, find, compare ...) is read by the connected app. That reading is
scored too: tests/questions/readings.json holds one of the held-out wordings, and a file of the same form from any other
app can be given in its place:

    uv run python scripts/score.py my-readings.json
"""

import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from app.services import lookup, meanings, specialists  # noqa: E402

QUESTIONS = ROOT / "tests" / "questions" / "questions.json"


def questions():
    return json.loads(QUESTIONS.read_text(encoding="utf-8"))


def category(question):
    """The specialist who holds the first right layer that is in the catalog now. Some are there only with a key."""
    held = {layer.id: kind for kind, layers in specialists.by_kind().items() for layer in layers}
    ids = (lookup.WHOLE.get(name, name) for name in question["layers"])
    return next((held[part] for name in ids for part in lookup.DATASETS.get(name, (name,)) if part in held), "Not in the catalog now")


def tried(asked=None):
    """Every wording that has a right layer: [{question, says, place, got}], place counted from 1 and None when it is not in the first five."""
    rows = []
    for one in asked or questions():
        for says in one["says"] if one["layers"] else ():
            got = [row["layer"] for row in meanings.rank(says, 5, tuple(one.get("modes", ("data",))))]
            rows.append({"question": one, "says": says, "got": got, "place": next((n for n, layer in enumerate(got, 1) if layer in one["layers"]), None)})
    return rows


def share(rows, within):
    """The part of the wordings whose right layer is among the first so many."""
    return sum(row["place"] is not None and row["place"] <= within for row in rows) / max(1, len(rows))


def _table(title, rows, by):
    print(f"\n{title:<26}{'wordings':>9}{'first':>8}{'first 5':>9}")
    groups = {}
    for row in rows:
        groups.setdefault(by(row), []).append(row)
    for name, some in sorted(groups.items(), key=lambda item: share(item[1], 5)):
        print(f"{name:<26}{len(some):>9}{share(some, 1):>8.0%}{share(some, 5):>9.0%}")


# Kinds that are done the same way. Whether "wildfires in Canada" is to be shown or told is a matter of taste; whether it
# is looked up, changes the map, is followed or cannot be done is not.
SIDES = {"find": "look up", "show": "look up", "explain": "look up", "compare": "look up", "relate": "look up", "refine": "change", "control": "change"}


def read_by(path=ROOT / "tests" / "questions" / "readings.json"):
    """How an app read the wordings, given only Panopta's suggestions: who read them, and the shares it got right."""
    given = json.loads(Path(path).read_text(encoding="utf-8"))
    asked = {says: one for one in questions() for says in one["says"]}
    rows = [(asked[row["says"]], row) for row in given["readings"] if row["says"] in asked]
    side = lambda kind: SIDES.get(kind, kind)  # noqa: E731
    named = [(one, row) for one, row in rows if one["layers"]]
    part = lambda good, some: sum(good) / max(1, len(some))  # noqa: E731
    return {"read_by": given["read_by"], "wordings": len(rows), "layer": part((row["layer"] in one["layers"] for one, row in named), named),
            "kind": part((row["kind"] == one["kind"] for one, row in rows), rows), "side": part((side(row["kind"]) == side(one["kind"]) for one, row in rows), rows)}


def main(path=None):
    rows = tried()
    _table("All questions", rows, lambda row: "held out" if row["question"]["held_out"] else "open")
    _table("Kind", rows, lambda row: row["question"]["kind"])
    kinds = {one["id"]: category(one) for one in questions() if one["layers"]}
    _table("Category", rows, lambda row: kinds[row["question"]["id"]])
    app = read_by(path) if path else read_by()
    print(f"\nRead by an app, {app['wordings']} wordings: right layer {app['layer']:.0%}, right kind {app['kind']:.0%}, right way of working (look up, change, follow, cannot) {app['side']:.0%}\n  {app['read_by']}")
    wrong = sorted((row for row in rows if row["place"] != 1 and not row["question"]["held_out"]), key=lambda row: -(row["place"] or 9))
    print("\nWorst misses (open questions only)")
    for row in wrong[:12]:
        print(f"  {'not found' if row['place'] is None else 'place ' + str(row['place']):<10}{row['says']}\n            wanted {row['question']['layers'][0]}, got {', '.join(row['got'][:3]) or 'nothing'}")
    return 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:2]))
