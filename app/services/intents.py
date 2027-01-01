"""What kind of request it is, settled before anything else happens. The connected app reads the person's words and
chooses; this holds the kinds, what each needs, and checks that the choice really rests on those words (gate 0).
Nothing here guesses a kind from keywords: understanding is the app's part."""

import re
import unicodedata

# kind: what it means, how far the work goes, the slots it needs, how one sounds.
KINDS = {
    "control": ("Work a button, a layer or the camera", "fast", ("subject",), "turn on the clouds; tilt the map; take me to Rome"),
    "follow": ("Stay with one moving thing", "fast", ("subject",), "follow that plane; keep an eye on the ISS"),
    "find": ("Look something up: it is drawn on the map, and a sentence says the answer", "short", ("subject",), "how many ships are near Dubai; what was the strongest quake today"),
    "show": ("See something on the map", "full", ("subject",), "show me flights from India to Japan; where are the fires"),
    "compare": ("Put two places, times or subjects side by side", "full", ("two",), "is Delhi's air worse than Beijing's; fires now and last week"),
    "relate": ("Two subjects and what links them", "full", ("subjects",), "which quakes were near power plants"),
    "explain": ("One event or place, understood", "full", ("subject",), "what happened in Turkey; why is the airport closed"),
    "refine": ("Change what an earlier job made", "earlier", ("refers_to",), "only the big ones; make it blue; and in Chile?"),
    "outside": ("Panopta has nothing for it", "fast", (), "book me a flight; who won the match"),
}
LANES = {"fast": "Do it at once.", "short": "Query, design, draw, answer. It is always drawn: words alone are no answer.", "full": "Question, plan, query, design, draw, review, answer."}
ORDER = ("fast", "short", "full")


def plain(text):
    """Words without case, accents, quotes or punctuation, so that a quotation matches however it was typed."""
    text = "".join(char for char in unicodedata.normalize("NFKD", str(text).casefold()) if not unicodedata.combining(char))
    return " ".join(re.findall(r"\w+", text))


def quoted(because, asked):
    """Whether these words are in the request, as whole words where the script has them."""
    said, all_said = plain(because), plain(asked)
    return bool(said) and (f" {said} " in f" {all_said} " or (not said.isascii() and said.replace(" ", "") in all_said.replace(" ", "")))


def lane(intent, earlier=None):
    """How far the work goes. Panopta decides it from the kinds, so a big request cannot be waved through as a small one."""
    found = [earlier or "full" if KINDS[part.kind][1] == "earlier" else KINDS[part.kind][1] for part in intent.parts]
    return max(found, key=ORDER.index)


def _count(part, name):
    return len(part.slots[name].values) if name in part.slots else 0


def check(intent):
    """What is wrong with a classification, as (rule, where, change) rows. Empty when it holds."""
    wrong = []
    for at, part in enumerate(intent.parts, 1):
        where = f"part {at} ({part.kind})"
        if not quoted(part.because, intent.asked):
            wrong.append(("intent.because", where, f'"{part.because}" is not in what the person said. Quote the words that show it is a {part.kind} request, or choose another kind.'))
        for name, slot in part.slots.items():
            if slot.source in ("said", "inferred") and not slot.because:
                wrong.append(("intent.because", f"{where}, {name}", "Say because with the person's words, or mark it assumed."))
            elif slot.source in ("said", "inferred") and not quoted(slot.because, intent.asked):
                wrong.append(("intent.because", f"{where}, {name}", f'"{slot.because}" is not in what the person said. Quote their words, or mark it assumed.'))
        for need in KINDS[part.kind][2]:
            if need == "two":
                if max(_count(part, name) for name in ("subject", "place", "time")) < 2:
                    wrong.append(("intent.slots", where, "A comparison needs two subjects, two places or two times: give a list of both in that slot."))
            elif need == "subjects":
                if _count(part, "subject") < 2:
                    wrong.append(("intent.slots", where, "Relating needs two subjects: give both in subject."))
            elif not _count(part, need):
                wrong.append(("intent.slots", where, f"This kind needs {need}."))
    if intent.second_choice and intent.second_choice in {part.kind for part in intent.parts}:
        wrong.append(("intent.slots", "second_choice", "The second choice is the same as the first. Give another kind, or null."))
    return wrong


ACTS, LOOKS = {"control", "follow", "refine"}, {"find", "show", "compare", "relate", "explain"}


def _side(kind):
    return "changes the map" if kind in ACTS else "looks something up" if kind in LOOKS else "says that Panopta has nothing"


def doubts(intent, two_ways):
    """Two readings that would give different answers, with nothing that settles it: rows for the app, and a question that is
    ready to be asked. `two_ways`: what a word could mean (meanings.two_ways), or None. The app settles it with the
    person's own words or what is on their map, or it asks; Panopta never picks."""
    if intent.ask or intent.settled:
        return [], None
    how = "If their words or their map decide it, say so in settled; otherwise ask the person with ask."
    seen = any(part.slots["subject"].source == "seen" for part in intent.parts if "subject" in part.slots)
    if two_ways and not seen and {part.kind for part in intent.parts} - {"refine", "outside"}:
        means = [one["means"] for one in two_ways["means"]]
        listed = f"{', '.join(means[:-1])} or {means[-1]}"
        return [("intent.two_ways", "subject", f'"{two_ways["word"]}" could mean {listed}, and nothing else in the request says which. {how}')], f"Do you mean {listed}?"
    first = intent.parts[0].kind
    if intent.second_choice and _side(intent.second_choice) != _side(first):
        return [("intent.two_ways", "second_choice", f"You read it as {first}, which {_side(first)}, and also as {intent.second_choice}, which {_side(intent.second_choice)}. {how}")], None
    return [], None


def told(intent):
    """What was not said but worked out, for the answer to mention."""
    return [*([f"read this way because: {intent.settled}"] if intent.settled else []), *(f"{name.replace('_', ' ')}: {', '.join(slot.values)}" for part in intent.parts for name, slot in part.slots.items() if slot.source in ("inferred", "assumed"))]


def guide():
    """The kinds as the app reads them."""
    return "\n".join(f"- {kind}: {means}. {'Needs ' + {'two': 'two places, times or subjects', 'subjects': 'two subjects'}.get(needs[0], needs[0].replace('_', ' ')) + '. ' if needs else ''}Like: {like}"
                     for kind, (means, _, needs, like) in KINDS.items())
