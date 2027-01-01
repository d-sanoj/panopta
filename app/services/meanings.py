"""Which layers fit what a person said, by meaning and not by name, and what a complete answer on that subject holds.

People ask "is it safe to breathe outside", not "air-quality". No model runs here, so the understanding is written down:
meanings_data.json holds a card for every layer with the everyday ways people ask for it, words that mean about the same,
the places a layer covers and what an answer needs. This ranks the cards for a sentence with plain arithmetic.
A layer without a card gets one from its name and description, so a new layer can be found at once.
"""

from functools import lru_cache
import json
import math
from pathlib import Path
import re
import unicodedata

import numpy as np

from app.services import lookup

DATA = Path(__file__).with_name("meanings_data.json")
KINDS = ("control", "follow", "find", "show", "compare", "relate", "explain", "refine", "outside")
# A tool that brings a whole answer by itself stands for its own list in "answers".
TOOLS = ("flight_paths", "earthquake", "disaster", "weather_field")
# Words that carry no subject. "Us" is here because "watching us" is far more common than the country, which is read before.
_IDLE = set("""a about actually after again ago all also am an and any anybody anyone anything are around as at away be because been before being but by can cannot close closest come coming could
 current currently did do does doing done down each either else even ever every everyone everything exactly far few find for from get gets getting give go goes going gonna got had happen happening has
 have having he her here him his how i if in into is it its just keep know last lately least less let like likely list look looking lot many may me mean might mine moment more most much must my
 near nearby nearest need next no not nothing now of off ok on one only open or other our out over own part per perhaps place places please put rather really right round same say see seen shall she should show
 showing so some somebody someone something soon still stuff such take tell than that the their them then there these they thing this those though through till to today tomorrow too try under until up
 upon us use very want was way we well were what whatever when where whether which while who whom whose why will with within without would yes yesterday yet you your
 s t re ve ll m d don doesn isn aren didn won im ive id whats wheres hows map layer layers data panopta
 hay un una en el los las del der die das auf wo es gibt ist und im le les des du est que il della dove ou est onde esta donde""".split())
# These say a little about the subject, never enough to decide it alone.
_WEAK = set("watch view live world worldwide earth global country new big high small long good bad safe danger area side hour minute week month year day time number people run start stop work hold hit question latest recent biggest largest kind type level town city village house home car".split())
# Forms that no rule finds.
_FORMS = {"flew": "fly", "flown": "fly", "sunk": "sink", "sank": "sink", "burnt": "burn", "froze": "freeze", "frozen": "freeze", "freezing": "freeze", "blew": "blow", "blown": "blow", "fell": "fall", "fallen": "fall", "swam": "swim", "ate": "eat",
          "stole": "steal", "stolen": "steal", "drove": "drive", "driven": "drive", "fought": "fight", "shot": "shoot", "broke": "break", "broken": "break", "heard": "hear", "spoken": "speak", "shaken": "shake", "caught": "catch", "died": "death", "dying": "death"}
_VOWEL = re.compile(r"[aeiouy]")


def _plain(text):
    """Lower case without accents, so that "Málaga" and "malaga" are one word."""
    return "".join(one for one in unicodedata.normalize("NFKD", str(text)).casefold() if not unicodedata.combining(one))


@lru_cache(maxsize=16384)
def _stem(word):
    """The part of a word that its forms share: burn, burns and burning; rain and rainy. Rough on purpose, both sides go through it."""
    word = _FORMS.get(word, word)
    if len(word) < 4 or not word.isascii() or word.isdigit():
        return word
    if word.endswith("ies") and len(word) > 4:
        word = f"{word[:-3]}y"
    elif word.endswith(("sses", "shes", "ches", "xes")):
        word = word[:-2]
    elif word.endswith("s") and not word.endswith(("ss", "us", "is")):
        word = word[:-1]
    for end in ("ingly", "ing", "edly", "ed", "ly", "ness"):
        base = word[:-len(end)]
        if word.endswith(end) and len(base) >= 3 and _VOWEL.search(base):
            word = base[:-1] if len(base) > 3 and base[-1] == base[-2] and base[-1] not in "lsz" else base
            break
    if word.endswith("y") and len(word) > 4:
        return word[:-2] if word[-2] == word[-3] and word[-2] not in "lsz" else word[:-1]
    return word[:-1] if word.endswith("e") and len(word) > 3 else word


@lru_cache(maxsize=1)
def _written():
    """What is written down by hand, with the lists turned into what the search needs."""
    held = json.loads(DATA.read_text(encoding="utf-8"))
    compounds = {word.replace("-", " "): word.replace("-", "") for group in held["alike"] for word in group if "-" in word}
    alike = {}
    for group in held["alike"]:
        stems = {_stem(word.replace("-", "")) for word in group}
        for one in stems:
            alike.setdefault(one, set()).update(stems - {one})
    called = {name: place for place, about in held["places"].items() for name in (place, *about["also"])}
    either = lambda words: re.compile(r"(?<!\w)(" + "|".join(re.escape(one) for one in sorted(words, key=len, reverse=True)) + r")(?!\w)")  # noqa: E731
    lists = {subject: key for key, about in reversed(held["answers"].items()) for subject in about["subjects"]}
    return {**held, "compounds": compounds, "compound": re.compile(r"(?<!\w)(" + "|".join(re.escape(one) for one in compounds) + r")(?:s|es)?(?!\w)"), "alike_stems": alike,
            "called": called, "place": either(called), "lists": lists, "abroad": {_plain(word): _stem(home) for word, home in held["abroad"].items()}}


def _within(place):
    """A place and everything it lies in: Miami is in Florida, which is in the United States."""
    found = []
    while place:
        found.append(place)
        place = _written()["places"][place]["in"]
    return found


def _read(text):
    """(the stems that carry a subject, in order; the places named; the very names used for them)."""
    held = _written()
    raw = re.sub(r"\bU\.?S\.?(?:A\b\.?)?(?!\w)", " america ", "" if text is None else str(text))
    plain, places = _plain(raw).replace("’", "'"), {}

    def named(match):
        places[match[1]] = held["called"][match[1]]
        return " "
    plain = held["place"].sub(named, plain)
    plain = re.sub(r"(?<=\d)[,.](?=\d{3}\b)", "", plain)
    plain = held["compound"].sub(lambda match: held["compounds"][match[1]], plain)
    return [_stem(word) for word in re.findall(r"[^\W_]+", plain) if word not in _IDLE and (len(word) > 1 or not word.isascii())], list(dict.fromkeys(places.values())), list(places)


def called(catalog_id):
    """The name the map's tools use for one layer of the catalog. A layer that shares a whole subject's name goes by another."""
    return next((key for key, one in lookup.WHOLE.items() if one == catalog_id and catalog_id not in lookup.DATASETS), catalog_id)


def _entries():
    """Every id the map's tools take: the whole subjects first, then each layer."""
    layers = lookup.every_layer()
    return {**{name: layers[parts[0]] for name, parts in lookup.DATASETS.items() if len(parts) > 1 and parts[0] in layers}, **{called(key): layer for key, layer in layers.items()}}


def _id(name):
    """The id a card goes by, for any name the tools take. A set of one source is that source."""
    name = str(name).strip()
    name = lookup.WHOLE.get(name) or lookup.FORMER.get(name, name)
    parts = lookup.DATASETS.get(name, ())
    return name if len(parts) > 1 else called(parts[0] if parts else name)


def _automatic(layer):
    about = re.split(r"(?<=[.!?])\s", layer.description.strip() or layer.name)[0]
    return {"about": about, "asks": [layer.name], "not_for": {}, "subject": re.sub(r"[^a-z0-9]+", "_", layer.category.casefold()).strip("_"), "by_hand": False}


def card(layer_id):
    """What a layer is for, how people ask for it and what it is easily confused with."""
    name = _id(layer_id)
    written = _written()["cards"].get(name)
    if written:
        return {"layer": name, "about": written["about"], "asks": list(written["asks"]), "not_for": dict(written.get("not_for", {})), "subject": written["subject"],
                **({"places": list(written["places"])} if written.get("places") else {}), "by_hand": True}
    found = _entries().get(name)
    if not found:
        raise KeyError(f"There is no layer called {str(layer_id)[:60]}. rank() finds the ones that fit a sentence.")
    return {"layer": name, **_automatic(found)}


class _Index:
    """The cards turned into numbers once: for every word, how much each layer and each way of asking has to do with it."""

    def __init__(self, entries):
        held = _written()
        self.names, self.layers = list(entries), list(entries.values())
        self.modes = np.array([layer.mode for layer in self.layers])
        self.cards = [held["cards"].get(name) or _automatic(layer) for name, layer in zip(self.names, self.layers)]
        self.at = {name: n for n, name in enumerate(self.names)}
        self.places = [set(one.get("places", ())) for one in self.cards]
        self.asks, self.owner, self.spoken, layer_words, ask_words = [], [], {}, {}, {}
        for n, (layer, one) in enumerate(zip(self.layers, self.cards)):
            heavy, many = {}, {}
            for ask in one["asks"]:
                (stems, _, names), a = _read(ask), len(self.asks)
                self.asks.append(ask)
                self.owner.append(n)
                for name in names:
                    self.spoken.setdefault(name, set()).add(n)
                for stem in set(stems):
                    many[stem] = many.get(stem, 0) + 1
                    ask_words.setdefault(stem, []).append(a)
            for stem, count in many.items():
                heavy[stem] = 1 - 0.4 * 0.7 ** (count - 1)
            fields = [(0.95, lookup.DATASET_NAMES.get(self.names[n], layer.name)), (0.75, one["about"]), (0.7, one["subject"].replace("_", " ")), (0.35, f"{layer.description} {layer.category}")]
            for weight, text in fields:
                for stem in _read(text)[0]:
                    heavy[stem] = max(heavy.get(stem, 0), weight)
            for stem, weight in heavy.items():
                layer_words.setdefault(stem, []).append((n, weight))
        self.owner = np.array(self.owner, dtype=int)
        self.many = np.bincount(self.owner, minlength=len(self.names))
        self.words = {stem: (np.array([n for n, _ in rows]), np.array([weight for _, weight in rows], dtype=np.float32)) for stem, rows in layer_words.items()}
        self.said = {stem: np.array(rows) for stem, rows in ask_words.items()}
        size, weak = len(self.names), {_stem(word) for word in _WEAK}
        # How telling a word is: "tide" belongs to few layers, "see" to many.
        self.telling = {stem: (0.35 if stem in weak else 1.0) * math.log(1 + size / len(rows[0])) for stem, rows in self.words.items()}
        self.usual = float(np.median(list(self.telling.values())))
        weight = np.zeros(len(self.asks), dtype=np.float32)
        for stem, rows in self.said.items():
            weight[rows] += self.telling[stem] ** 2
        # A layer whose whole name is in the question is more likely meant than one that only mentions it.
        name_of = [set(_read(lookup.DATASET_NAMES.get(name, layer.name))[0]) for name, layer in zip(self.names, self.layers)]
        self.title = {}
        for n, stems in enumerate(name_of):
            total = sum(self.telling[stem] for stem in stems)
            for stem in stems:
                self.title.setdefault(stem, []).append((n, self.telling[stem] / total))
        self.length = np.sqrt(np.maximum(weight, 1e-6))
        self.pieces = {}
        for stem in self.words:
            if len(stem) >= 4:
                for piece in _pieces(stem):
                    self.pieces.setdefault(piece, []).append(stem)
        self.after = [(self.at[name], self.at[one["after"]]) for name, one in zip(self.names, self.cards) if one.get("after") in self.at]
        self.first = dict(self.after)
        self.often = np.where(self.many >= 10, 1.1, 1.0).astype(np.float32)
        groups = {}
        for n, one in enumerate(self.cards):
            groups.setdefault(held["lists"].get(one["subject"], one["subject"]), []).append(n)
        self.alike = [np.array(rows) for rows in groups.values() if len(rows) > 1]

    def spelled(self, word):
        """The known word somebody most likely meant with a typing mistake, or None."""
        if len(word) < 5 or word.isdigit():
            return None
        found, mine = {}, _pieces(word)
        for piece in mine:
            for stem in self.pieces.get(piece, ()):
                found[stem] = found.get(stem, 0) + 1
        best = max(found, key=lambda stem: (2 * found[stem] / (len(mine) + len(stem) + 1), stem), default=None)
        return best if best and 2 * found[best] / (len(mine) + len(best) + 1) >= 0.6 else None

    def senses(self, word):
        """[(known word, how close in meaning)] for a word of the question."""
        held = _written()
        found = {word: 1.0} if word in self.words else {}
        if not found and word not in held["alike_stems"]:
            home = held["abroad"].get(word) or held["abroad"].get(f"{word}e")
            if home:
                found[home] = 0.95
                word = home
            elif guess := self.spelled(word):
                found[guess] = 0.8
                word = guess
        for other in held["alike_stems"].get(word, ()):
            if other in self.words:
                found.setdefault(other, 0.6)
        return list(found.items())

    def named_in(self, text):
        """For each telling word of a sentence: how much every layer has to do with it, and how many of its ways of asking say it."""
        for word in dict.fromkeys(_read(text)[0]):
            row, says = np.zeros(len(self.names), dtype=np.float32), np.zeros(len(self.asks), dtype=np.float32)
            for other, close in self.senses(word):
                rows, weight = self.words[other]
                np.maximum.at(row, rows, weight * close)
                if other in self.said:
                    np.maximum.at(says, self.said[other], close)
            if not word.isdigit() and self.telling.get(word, 0) >= 2.4:
                yield row, np.bincount(self.owner, says, len(self.names)) / np.maximum(1, self.many)

    def scores(self, text, ranked=False):
        """(a score for every layer, about 1 for a perfect fit, the way of asking that came closest for each, whether its place was named)."""
        size = len(self.names)
        stems, places, names = _read(text)
        stems = list(dict.fromkeys(stems))
        title = np.zeros(size, dtype=np.float32)
        covered, near, total, square = np.zeros(size, dtype=np.float32), np.zeros(len(self.asks), dtype=np.float32), 0.0, 0.0
        for word in stems:
            senses = self.senses(word)
            if not senses and word.isdigit():
                continue  # an amount or a year says nothing about the subject
            if not senses:
                total += 0.45 * self.usual  # a word nothing here knows makes every match a little less sure
                square += (0.45 * self.usual) ** 2
                continue
            telling = self.telling.get(word) or max(self.telling[other] * close for other, close in senses)
            total += telling
            square += telling ** 2
            by_layer, by_ask = np.zeros(size, dtype=np.float32), np.zeros(len(self.asks), dtype=np.float32)
            for other, close in senses:
                rows, weight = self.words[other]
                np.maximum.at(by_layer, rows, weight * close)
                for n, part in self.title.get(other, ()):
                    title[n] += part * close
                if (said := self.said.get(other)) is not None:
                    np.maximum.at(by_ask, said, close * min(telling, self.telling[other]))
            covered += telling * by_layer
            near += telling * by_ask
        best = np.zeros(size, dtype=np.float32)
        closest = np.full(size, -1)
        if not total:
            return best, closest, np.zeros(size, dtype=bool)
        near /= self.length * math.sqrt(square)
        if len(self.asks):
            np.maximum.at(best, self.owner, near)
            order = np.argsort(near, kind="stable")
            closest[self.owner[order]] = order
            closest[best <= 0] = -1
        score = (0.55 + 0.12 * np.minimum(1, title)) * covered / total + 0.45 * np.minimum(1, best)
        for name in names:  # "the Rhine" is a place, but also what people say when they mean its water
            score[list(self.spoken.get(name, ()))] *= 1.15
        here = np.zeros(size, dtype=bool)
        around = {one for place in places for one in _within(place)}
        for n, own in enumerate(self.places):
            if not own:
                continue
            if not places:
                score[n] *= 0.75 if ranked else 0.88  # a layer of one country is a guess when no country was named
            elif own & around:
                score[n] *= 1.3
                here[n] = True
            elif any(place in _within(one) for one in own for place in places):
                here[n] = True  # it covers a part of what was named
            else:
                score[n] *= 0.4
        # The layers people ask for most have the most ways of asking; between two that fit alike, one of those is meant. And
        # when other layers of the same subject fit as well, the subject is more likely right than one stray word.
        # Only for the order: how sure a match is, which `missed` goes by, stays as it was.
        if ranked and score.max() > 0:
            score = score * np.where(here, 1.1, self.often)  # one that covers the very place named is meant just as surely
            for rows in self.alike:
                own = score[rows]
                if len(own) > 1 and own.max() > 0.3 * score.max():
                    others = np.sort(own)[::-1][1:3]
                    score[rows] = own * (1 + 0.15 * others.sum() / 2)
        for n, first in self.after:
            if score[n] > 0:
                score[first] = max(score[first], score[n])
                score[n] = min(score[n], 0.94 * score[first])
        for name, parts in lookup.DATASETS.items():
            if name in self.at:
                n = self.at[name]
                ids = [self.at[key] for key in map(called, parts) if key in self.at]
                most = max((float(score[one]) for one in ids), default=0.0)
                if score[n] < most <= score[n] * 1.06:
                    score[n] = most * 1.001  # as good as one of its parts: the whole is the safer answer
        return score, closest, here


def _pieces(word):
    word = f"^{word}$"
    return {word[n:n + 2] for n in range(len(word) - 1)}


@lru_cache(maxsize=2)
def _index_of(signature):
    return _Index(_entries())


def _index():
    # A library entry or a key added later changes the catalog, so the numbers belong to the catalog they were made from.
    return _index_of(tuple((key, layer.mode) for key, layer in lookup.every_layer().items()))


def rank(words, most=8, modes=("data",)):
    """The layers that fit a sentence, best first, each with why. Empty when nothing here is about it."""
    index = _index()
    score, closest, here = index.scores(words, ranked=True)
    allowed = np.isin(index.modes, list(modes))
    order = sorted(np.flatnonzero(allowed & (score >= 0.16)), key=lambda n: (-round(float(score[n]), 4), index.names[n]))[:max(0, int(most))]
    floor = 0.4 * float(score[order[0]]) if order else 0
    return [_row(index, n, score, closest, here) for n in order if score[n] >= floor]


def _row(index, n, score, closest, here):
    name, layer, one = index.names[n], index.layers[n], index.cards[n]
    because = [f"people also ask: {index.asks[closest[n]]}"] if closest[n] >= 0 else []
    if here[n]:
        because.append("covers the place that was named")
    elif one.get("places"):
        because.append(f"only covers {', '.join(place.title() if len(place) > 3 else place.upper() for place in one['places'][:4])}")
    if name in lookup.DATASETS:
        because.append("the whole subject, from every source")
    return {"layer": name, "name": lookup.DATASET_NAMES.get(name, layer.name).capitalize() if name in lookup.DATASETS else layer.name, "score": round(min(1.0, float(score[n])), 3), "because": because, "about": one["about"],
            "needs_place": bool(layer.local) and name not in lookup.DATASETS, "kind": layer.mode}


def two_ways(words):
    """What a sentence could mean when all it says about its subject is one word with several meanings: "show me the
    stations" fits trains, weather, radio and space. Empty as soon as another word is there to decide, for most sentences."""
    known, weak = {_stem(word): (word, means) for word, means in _written()["either"].items()}, {_stem(word) for word in _WEAK}
    weak |= {"turn", "switch", "display", "add"}
    stems = [one for one in dict.fromkeys(_read(words)[0]) if one in known or not (one in weak or one.isdigit())]
    if len(stems) != 1 or stems[0] not in known:
        return None
    word, means = known[stems[0]]
    there = [one for one in means if one["layer"] in _index().at]
    return {"word": word, "means": there} if len(there) > 1 else None


def _group(name):
    """The list of answers a layer belongs to: two layers of one group answer the same question."""
    one = card(name)
    return _written()["lists"].get(one["subject"], one["subject"])


def missed(words, chosen, most=3):
    """Layers the sentence speaks of that nothing in `chosen` covers. Quiet when the choice is good: a false alarm costs more than silence."""
    index = _index()
    score, closest, here = index.scores(words)
    ids, groups = set(), set()
    for name in chosen:
        try:
            key = _id(name)
            groups |= {_group(key), card(key)["subject"]}
        except KeyError:
            continue  # a tool or a name of the app's own: it covers nothing that could be compared
        ids |= {key, *map(called, lookup.DATASETS.get(key, ()))}
    groups |= {_written()["lists"].get(name, name) for name in chosen if name in TOOLS}
    groups |= {_twin(group) for group in groups}
    held = [index.at[key] for key in ids if key in index.at]
    best = max((float(score[n]) for n in held), default=0.0)
    covers = lambda n: index.names[n] in ids or _group(index.names[n]) in groups or index.cards[n]["subject"] in groups  # noqa: E731
    # Either the whole sentence fits another layer far better, or it names a second thing that nothing chosen has to do with.
    data = [n for n in np.flatnonzero(index.modes == "data") if not covers(n)]
    found = [n for n in data if score[n] >= max(0.6, 1.5 * best)]
    second = {}
    for row, share in index.named_in(words):
        if not held or max(row[n] for n in held) < 0.25:
            named = [n for n in data if share[n] >= 0.3 and row[n] >= 0.8 and score[n] >= 0.2]
            if named:
                n = max(named, key=lambda n: (round(float(share[n]) + float(score[n]), 3), -n))
                second[index.first.get(n, n)] = float(share[n])
    rows = []
    for n in sorted({*found, *second}, key=lambda n: (-max(float(score[n]), second.get(n, 0)), index.names[n])):
        if not covers(n) and len(rows) < most and (n in second or not rows or score[n] >= 0.85 * score[index.at[rows[0]["layer"]]]):
            groups |= {_group(index.names[n]), _twin(_group(index.names[n]))}
            rows.append(_row(index, n, score, closest, here))
    return rows


def _twin(group):
    """The list for one event and the list for many are the same subject."""
    return {"one_quake": "quakes", "quakes": "one_quake", "flights_between": "flights", "weather_area": "weather", "weather": "weather_area"}.get(group, group)


def complete(layer_ids, kind="show"):
    """What a complete answer to a short question on these layers holds. Ids of layers, whole subjects or the finding tools
    (flight_paths, earthquake, disaster, weather_field), the main one first."""
    if kind not in KINDS:
        raise ValueError(f"There is no kind of question called {str(kind)[:40]}. Give one of {', '.join(KINDS)}.")
    held = _written()
    answer, keys = {"always": [], "also": [], "on_click": [], "say": []}, []
    if kind in ("control", "outside"):
        return answer
    for name in [layer_ids] if isinstance(layer_ids, str) else layer_ids:
        if name not in TOOLS:
            try:
                name = card(name)["subject"]
            except KeyError:
                continue
        keys.append(held["lists"].get(name))
    keys = list(dict.fromkeys(keys))
    if kind == "relate" and len(keys) > 1:
        # What belongs together is the answer; how many of each there are, or which is the largest, was not asked.
        sides = [held["answers"][key] if key else {"always": {"things": "every thing that fits, at its place"}, "on_click": {}, "say": []} for key in keys[:3]]
        firsts = [next(iter(side["always"].items())) for side in sides]
        return {"always": [{"id": id_, "what": what} for id_, what in dict(firsts).items()][:3] + [{"id": "pairs", "what": "which of them belong together, and how far apart or how they are linked"}, {"id": "closest", "what": "the closest or strongest pair, by name"}],
                "also": [{"id": "pair_count", "what": "how many pairs there are"}],
                "on_click": [{"id": id_, "what": what} for id_, what in {id_: what for side in sides for id_, what in list(side["on_click"].items())[:3]}.items()],
                "say": list(dict.fromkeys(line for side in sides for line in side["say"][:1]))}
    for n, key in enumerate(keys):
        one = held["answers"][key] if key else {"always": {"things": "every thing that fits, at its place", "count": "how many there are", "strongest": "the one that matters most, by name"}, "also": {},
                                               "on_click": {"details": "every detail the source gives"}, "say": []}
        # The first subject is the question; a second one adds only what it is about, so that the answer stays short.
        for part, most in (("always", (5 if len(keys) == 1 else 3) if n == 0 else 2), ("also", 0 if kind == "find" else 5 if n == 0 else 2), ("on_click", 6 if n == 0 else 2), ("say", 3)):
            rows = one[part] if part == "say" else [{"id": key_, "what": what} for key_, what in one[part].items()]
            taken = answer[part] if part == "say" else {row["id"] for row in answer[part]} | ({row["id"] for row in answer["always"]} if part == "also" else set())
            answer[part] += [row for row in rows if (row if part == "say" else row["id"]) not in taken][:most]
    answer["always"] = answer["always"][:5]
    return answer


def subjects():
    """Subject -> what its answer always holds and what may be added, one short line each, for the guide."""
    said = lambda part: ", ".join(one.replace("_", " ") for one in part)  # noqa: E731
    return {key: {"always": said(one["always"]), "also": said(one["also"])} for key, one in _written()["answers"].items()}
