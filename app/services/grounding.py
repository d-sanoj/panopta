"""Checks a plan against the words it came from, after the model has read them.

A small model sometimes fills a field nobody asked for: a radius, a limit of one, "greater than 0". Each such value
is sent back with the reason. Nothing here chooses what to do, and nothing is loosened to make a plan pass: a plan
either says what the request says, or it is refused.
"""

from difflib import SequenceMatcher
import math
import re
import unicodedata

from app.services import fields, geography, lookup

NUMBER_WORDS = {word: value for value, words in {
    0: "zero", 1: "one single uno una un une ein eine eins एक 一", 2: "two second couple pair dos deux zwei zweite दो 二 两 اثنان",
    3: "three third tres trois drei dritte तीन 三 ثلاثة", 4: "four fourth cuatro quatre vier चार 四 أربعة", 5: "five fifth cinco cinq fünf पांच पाँच 五 خمسة",
    6: "six sixth seis sechs छह 六 ستة", 7: "seven seventh siete sept sieben सात 七 سبعة", 8: "eight eighth ocho huit acht आठ 八 ثمانية",
    9: "nine ninth nueve neuf neun नौ 九 تسعة", 10: "ten tenth diez dix zehn दस 十 عشرة", 11: "eleven", 12: "twelve dozen doce douze zwölf",
    13: "thirteen", 14: "fourteen", 15: "fifteen quince quinze fünfzehn", 16: "sixteen", 17: "seventeen", 18: "eighteen", 19: "nineteen",
    20: "twenty veinte vingt zwanzig बीस", 30: "thirty treinta trente dreißig", 40: "forty cuarenta quarante vierzig", 50: "fifty cincuenta cinquante fünfzig",
    60: "sixty", 70: "seventy", 80: "eighty", 90: "ninety"}.items() for word in words.split()}
SCALES = {"hundred": 100, "thousand": 1000, "million": 1e6, "cien": 100, "mil": 1000, "cent": 100, "mille": 1000, "hundert": 100, "tausend": 1000}
ONE = re.compile(r"\b(a|an|one|1|single|any|some|just|un|una|une|uno|ein|eine|einen)\b|一|एक")
HALVES = {"half": 50, "halfway": 50, "quarter": 25, "full": 100, "fully": 100}
HOURS = {"minute": 1 / 60, "hour": 1, "day": 24, "week": 168, "month": 720, "year": 8760}


def words(text):
    """The words of a text. Vowel signs count as letters, so a Hindi word stays whole."""
    text = unicodedata.normalize("NFKC", str(text)).casefold()
    return "".join(char if unicodedata.category(char)[0] in "LMN" or char == "_" else " " for char in text).split()


# What may follow a number directly: a unit or an ordinal ending. "3d" and "B737" are names, not numbers.
_TAILS = {"", "k", "st", "nd", "rd", "th", "km", "m", "mi", "nm", "nmi", "ft", "kt", "kts", "kn", "mph", "kmh", "kph", "mw", "gw", "kw", "c", "f",
          "h", "hr", "hrs", "min", "mins", "s", "sec", "cm", "mm"}
_PIECE = re.compile(r"(?<![\w.])(?P<digits>-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?)(?P<tail>[^\W\d_]*)(?![\w])|(?P<word>[^\W\d_][\w\u0300-\u036f\u0900-\u097f]*)")


def numbers(text):
    """Every number a text states: digits, "20k", "2 hundred", number words and ordinals. UAL123 and 3D are names."""
    found, total = [], None

    def close():
        nonlocal total
        if total is not None:
            found.append(float(total))
            total = None

    for match in _PIECE.finditer(unicodedata.normalize("NFKC", str(text)).casefold()):
        if match["digits"]:
            close()
            if match["tail"] in _TAILS:
                total = float(match["digits"].replace(",", "")) * (1000 if match["tail"] == "k" else 1)
                if match["tail"]:
                    close()
            continue
        word = match["word"]
        value, scale = NUMBER_WORDS.get(word), SCALES.get(word)
        if scale:
            total = (total or 1) * scale
        elif value is None:
            if word != "and":
                close()
        elif total is None:
            total = value
        elif (total % 100 == 0 and value < 100) or (total % 10 == 0 and total >= 20 and value < 10):
            total += value  # "a hundred and fifty", "twenty five"
        else:
            close()
            total = value
    close()
    return found


def _close(a, b):
    return math.isclose(a, b, rel_tol=1e-6, abs_tol=1e-9)


def like(a, b):
    return _same_word(a, b)


def _same_word(a, b):
    return a == b or (min(len(a), len(b)) >= 3 and SequenceMatcher(None, a, b).ratio() >= 0.74)


def quoted(said, request):
    """Whether a quote really is the person's words. The model may have fixed their spelling."""
    said, request = words(said), words(request)
    if not said:
        return False
    hits = sum(any(_same_word(word, other) for other in request) for word in said)
    return hits >= max(1, math.ceil(0.7 * len(said)))


def _other_area(scope, request_words):
    """An area the quote names outright when the plan's area is a different one ("India" read as Texas)."""
    said, name = words(scope.said), words(scope.name)
    if any(_same_word(word, other) for word in said for other in name if len(word) > 2):
        return None
    chosen, _ = geography.find(scope.name)
    for size in (3, 2, 1):
        for at in range(len(said) - size + 1):
            phrase = " ".join(said[at:at + size])
            if len(phrase) < 4:
                continue
            area, _ = geography.find(phrase)
            if area and area.kind in ("country", "state", "province") and (not chosen or area.label != chosen.label):
                return phrase
    return None




def most_hint(at, layer="the same layer"):
    """How to write "the fastest one": a search among the results, and then "it"."""
    return (f'If they mean the fastest, biggest, lowest and so on, keep the steps before step {at} as they are and put this step right before it: '
            f'{{"do":"read","group_by":null,"layer":"{layer}","limit":1,"measure":null,"rank":{{"by":FIELD,"order":"desc" or "asc","said":their word}},"scope":{{"kind":"results"}}}}. '
            'Then target {"kind":"it"}')


NEAREST = {"nearest", "closest"}
NEAR = {"near", "nearby", "around", "close", "cerca", "près", "nahe", "bei"}


KEEP = {"also", "too", "add", "keep", "both", "plus", "mark", "still", "together", "leave"}
NOW = {"now", "current", "currently", "live", "moment", "ahora", "maintenant", "jetzt", "अभी"}


def means_now(when):
    """"Right now" is what live data already is, not a window of time."""
    said = words(when.said)
    return when.last <= 0 or bool(NOW & set(said) and not numbers(when.said) and not any(word.rstrip("s") in HOURS for word in said))


class Check:
    """One pass over a plan. `problems` are sentences the model can act on."""

    def __init__(self, request, locale="en"):
        self.request, self.locale = request, locale
        self.words = words(request)
        self.stated = numbers(request)
        self.used = []
        self.problems = []
        self.layer = "the same layer"  # what the steps so far searched

    def refuse(self, at, why):
        self.problems.append(f"Step {at}: {why}")

    def number(self, at, value, what):
        """A number must be one the person gave."""
        self.used.append(float(value))
        if not any(_close(float(value), stated) for stated in self.stated):
            given = ", ".join(f"{n:g}" for n in self.stated) or "none"
            self.refuse(at, f"the request does not say {value:g} for {what}. Numbers in the request: {given}. Copy the person's number and unit, or leave {what} out.")

    def scope(self, at, scope):
        if scope is None:
            return
        if scope.kind in ("region", "near"):
            # A quote in another language than the request still stands when the place itself is in the request.
            named = any(_same_word(word, other) for word in words(scope.name) if len(word) > 3 for other in self.words)
            # A model may add a small word of its own ("in l'Inde"); the words that carry the place must be theirs.
            carried = [word for word in words(scope.said) if len(word) > 3]
            named = named or bool(carried) and all(any(_same_word(word, other) for other in self.words) for word in carried)
            if not quoted(scope.said, self.request) and not named:
                self.refuse(at, f'"{scope.said}" is not in this request. Copy their words as written, in their language. If no place is named use scope world, or same when they mean the last area.')
            elif scope.kind == "region" and NEAR & set(words(scope.said)):
                self.refuse(at, f'"{scope.said}" means near it, not inside it. Use scope near, with distance null if none was given.')
            elif other := _other_area(scope, self.words):
                self.refuse(at, f'the request says "{other}", not {scope.name}.')
        if getattr(scope, "distance", None) is not None:
            self.number(at, scope.distance, "distance")
            if scope.unit and not fields.unit_name(scope.unit):
                self.refuse(at, f"{scope.unit} is not a unit of distance.")

    def rank(self, at, rank, scope):
        if not rank or (rank.by == "distance_km" and rank.order == "asc" and NEAREST & set(self.words)):
            return
        place = words(getattr(scope, "said", "") or "")
        said = words(rank.said)
        if not quoted(rank.said, self.request) or all(any(_same_word(word, other) for other in place) for word in said):
            self.refuse(at, "the person did not ask for an order. Set rank to null.")

    def nearest(self, at, step):
        """A limit of five without an order is any five, not the nearest five."""
        if step.limit and NEAREST & set(self.words) and not step.rank and step.scope.kind != "near_results":
            word = min(NEAREST & set(self.words))
            self.refuse(at, f'{word} is an order. Set rank to {{"by":"distance_km","order":"asc","said":"{word}"}}.')

    def filters(self, at, where, rank=None, scope=None):
        for rule in where or []:
            if not quoted(rule.said, self.request):
                self.refuse(at, f'"{rule.said}" is not in the request. Remove the filter on {rule.field}.')
            elif isinstance(rule.value, bool):
                continue
            elif str(rule.unit or "").casefold().rstrip("s") in HOURS and rule.field.casefold() in ("when", "time", "date", "event_time", "detected", "observed_at", "updated"):
                self.refuse(at, f'"{rule.said}" is a time, not a filter. Remove that filter and give the step "when":{{"last":NUMBER,"said":"{rule.said}","unit":"{rule.unit}"}}.')
            elif isinstance(rule.value, (int, float)):
                if rank and words(rule.said) == words(rank.said):
                    self.refuse(at, f'"{rule.said}" is an order, which rank already says. Remove the filter on {rule.field}.')
                elif not numbers(rule.said):
                    self.refuse(at, f'"{rule.said}" gives no number. If it asks for the most or least, remove the filter and set rank by '
                                    f'{rule.field} with limit 1; otherwise remove the filter.')
                else:
                    self.number(at, rule.value, rule.field)
            else:
                if set(fields.field_name(rule.value).split("_")) <= set(fields.field_name(rule.field).split("_")):
                    self.refuse(at, f"{rule.field} is a field, not a value. To count by it use group_by.")
                place = words(getattr(scope, "said", "") or "")
                if rule.op in (">", ">=", "<", "<=") and not numbers(rule.value):
                    self.refuse(at, f"{rule.field} {rule.op} needs a number.")
                elif place and all(any(_same_word(word, other) for other in place) for word in words(rule.said)):
                    self.refuse(at, f"scope already covers {rule.said}. Remove the filter on {rule.field}.")
                self.used += numbers(rule.value)

    def when(self, at, when):
        if not when or means_now(when):
            return
        if not quoted(when.said, self.request):
            self.refuse(at, f'"{when.said}" is not in the request. Leave when out.')
            return
        span = when.last * HOURS[when.unit.rstrip("s")]
        stated = numbers(when.said)
        units = [HOURS[unit] for word in words(when.said) if (unit := word.rstrip("s")) in HOURS]
        self.used.append(when.last)
        if stated and units:
            self.used += stated
            if not any(_close(span, number * unit) for number in stated for unit in units):
                self.refuse(at, f'"{when.said}" is not {when.last:g} {when.unit}.')

    def keep(self, at, keep):
        asked = KEEP & set(self.words)
        if keep and not asked and (self.locale == "en" or not quoted(keep, self.request)):
            self.refuse(at, "the person did not ask to keep what is already shown. Set keep to null.")
        elif not keep and {"keep", "also"} & asked:
            self.refuse(at, f'they ask to keep what is already shown. Set keep to "{min({"keep", "also"} & asked)}".')

    def compared(self, at, held):
        """"The 12 hours before" is the length of the last search. Another length needs a search of its own first."""
        for number in self.stated:
            lengths = [number * HOURS[unit] for word in self.words if (unit := word.rstrip("s")) in HOURS]
            if held and any(_close(length, held) for length in lengths):
                self.used.append(number)
            elif lengths:
                self.refuse(at, f"compare looks at the same length of time as the last search, {f'{held:g} hours' if held else 'which had no time window'}. "
                                f"For {number:g}, first write a read with that window, then compare.")

    def limit(self, at, limit, rank):
        if limit is None:
            return
        self.used.append(float(limit))
        if any(_close(limit, stated) for stated in self.stated) or (limit == 1 and (rank or ONE.search(self.request.casefold()))):
            return
        self.refuse(at, f"the person did not ask for {limit}. Set limit to null to include every match.")

    def target(self, at, target):
        if target.kind == "item":
            self.used.append(float(target.number))
            # "The fastest one" says one, but not number one.
            first = {"first", "top", "primero", "premier", "erste", "last", "1", "number"} & set(self.words)
            if not first if target.number == 1 else not any(_close(target.number, stated) for stated in self.stated):
                self.refuse(at, f"the person did not give a result number. {most_hint(at, self.layer)}.")
        elif target.kind == "named" and len(words(target.name)) == 1 and words(target.name)[0] in self.words and re.search(r"(est|most|least)$", words(target.name)[0]):
            self.refuse(at, f'"{target.name}" is not the name of anything. {most_hint(at, self.layer)}.')
        elif target.kind == "named":
            self.used += [float(digits) for digits in re.findall(r"\d+", target.name)]

    def singular(self, at, step):
        """"Show one aircraft" is one, not every one. Only "one" right before the thing itself counts."""
        found = lookup.layer(step.layer)[0]
        kind = set(lookup.tokens(step.layer)) | set(lookup.tokens(lookup.layer_name(found) if found else ""))
        for word, after in zip(self.words, self.words[1:]):
            if word in ("one", "1", "single", "just") and kind & set(lookup.tokens(after)) and step.limit != 1:
                self.refuse(at, f"the request says {word} {after}. Set limit to 1.")
                return

    def leftovers(self, steps, text):
        """Every number in the request must have gone somewhere; a dropped "five" changes the question."""
        told = [float(n.replace(",", "")) for n in re.findall(r"\d[\d,]*(?:\.\d+)?", text)] + numbers(text)
        for value in self.stated:
            if value == 1 or any(_close(value, used) for used in [*self.used, *told]):
                continue
            # "half" of something, or a number the plan carries as a percentage.
            self.problems.append(f"The request says {value:g} but the plan does not use it. Put it where it belongs: "
                                 "limit for how many, distance, a filter value, a result number, or the value of a control."
                                 + (f' A question about result number {value:g} is {{"do":"details","target":{{"kind":"item","number":{value:g}}}}}.'
                                    if value == int(value) and any(step.do == "read" and step.scope.kind == "results" for step in steps) else ""))


def check(plan, request, locale="en", partial=False, last=None):
    """The reasons a plan does not say what the request says. An empty list means it does. A `partial` plan covers
    only what is left of a request, so the numbers it leaves out were used before. `last` is the search that ran before this request."""
    seen = Check(request, locale)
    text = []
    asked_script = False
    kinds = [step.do for step in plan.steps]
    held = ((last or {}).get("query") or {}).get("last_hours")
    for at, step in enumerate(plan.steps, 1):
        kind = step.do
        if kind in ("show", "read", "again"):
            seen.scope(at, step.scope)
            seen.rank(at, step.rank, step.scope)
            seen.filters(at, step.where, step.rank, step.scope)
            seen.when(at, step.when)
            seen.limit(at, step.limit, step.rank)
            if kind == "show" and kinds.count("show") == 1:
                seen.keep(at, step.keep)
            if kind != "again":
                seen.nearest(at, step)
            if kind != "again" and len(plan.steps) == 1:
                seen.singular(at, step)
        if kind == "compare":
            seen.compared(at, held)
        elif kind in ("show", "read", "again") and step.when:
            held = step.when.last * HOURS[step.when.unit.rstrip("s")]
        if kind in ("show", "read", "again") and step.layer:
            seen.layer = step.layer
        if hasattr(step, "target"):
            seen.target(at, step.target)
            if step.distance is not None:
                seen.number(at, step.distance, "distance")
        if kind in ("go", "control") and not quoted(step.said, request):
            seen.refuse(at, f'"{step.said}" is not in the request.')
        if kind == "ask" and (ranked := next((one.rank for one in plan.steps[:at - 1] if getattr(one, "rank", None)), None)):
            seen.refuse(at, f'"{ranked.said}" already says which one. Give that search limit 1 and write the step they asked for with target {{"kind":"it"}} in place of ask.')
        if kind == "layer" and step.percent is not None:
            seen.used.append(step.percent)
            if not any(_close(step.percent, n) or _close(step.percent, n * 100) for n in seen.stated) and not any(
                    _close(step.percent, value) for word, value in HALVES.items() if word in seen.words):
                seen.refuse(at, f"the request does not say {step.percent:g} percent.")
        if kind == "layer" and step.set == "opacity" and step.percent is None:
            seen.refuse(at, "opacity needs percent.")
        if kind in ("say", "ask", "look_up", "action", "control", "script"):
            asked_script = asked_script or kind in ("script", "look_up", "ask")
            text.append(str(step.model_dump()))
        elif kind in ("go",):
            text.append(step.place)
    if len(plan.steps) == 1 and kinds[0] == "read" and plan.steps[0].scope.kind == "results" and (plan.steps[0].limit or plan.steps[0].where) and seen.words[:1] and seen.words[0] in ("just", "only"):
        seen.refuse(1, 'they want only those left on the globe, not an answer about them. Use again with the same limit, rank and where, and nothing else: {"do":"again",...}.')
    if "undo" in seen.words and "undo" not in kinds:
        seen.refuse(1, "the request says undo. Use the undo step.")
    if "same" in seen.words and last and kinds[0] in ("show", "read"):
        seen.refuse(1, "they want the last search again. Use again with only what changes.")
    if not asked_script and not partial:
        seen.leftovers(plan.steps, " ".join(text))
    return list(dict.fromkeys(seen.problems))
