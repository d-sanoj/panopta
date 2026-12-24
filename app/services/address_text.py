"""Read an address the way people write it, and compare it with a mapped one. Text only: nothing here asks a service.

Half the world writes the number after the street ("Marienplatz 8, München"), Colombia after a "#", and China, Japan
and Taiwan write from the largest area down to the door without spaces. read() turns each into the same Address."""
import re
import unicodedata
from dataclasses import dataclass, field, replace

from app.services import places

SUFFIXES = {
    "ave": "avenue", "blvd": "boulevard", "ct": "court", "dr": "drive", "ln": "lane",
    "pkwy": "parkway", "rd": "road", "st": "street", "ter": "terrace", "cir": "circle",
    "hwy": "highway", "pl": "place", "trl": "trail", "way": "way", "sq": "square",
}
DIRECTIONS = {"n": "north", "s": "south", "e": "east", "w": "west", "ne": "northeast",
              "nw": "northwest", "se": "southeast", "sw": "southwest"}
# Words for the kind of street, as one word per kind, so "Calle Quevedo" and "Carrer de Quevedo" compare as the same.
_KINDS = {**SUFFIXES, **{word: word for word in SUFFIXES.values()}}
for _kind, _said in {
    "street": "str strasse gasse rue calle cl via strada rua ulica ul ulitsa улица ул вулиця вул вулица utca gade gata gatan gate "
              "straat caddesi cad cd sokak sokagi sok sk carrer jalan jl jln gatve g iela tanav tn katu odos οδος duong thanon ถนน شارع רחוב sharia",
    "avenue": "av avenida avda aleja aleje al allee viale prospekt prospect проспект пр просп bulevardi",
    "boulevard": "bd bulvar bulvari bul bulevar бульвар бул",
    "plaza": "platz piazza praca placa plac namesti nam площадь майдан пл trg meydani",
    "carrera": "kr cra kra cr", "diagonal": "dg diag", "transversal": "tv transv",
}.items():
    _KINDS.update({_word: _kind for _word in [_kind, *_said.split()]})
_PARTICLES = set("de del la las los el di dei degli della delle da do dos das du des le les den der het the of".split())
# "Pier 39", "Route 66" and "Terminal 5" are names, not the 39th house on Pier.
_NOT_STREETS = set("route highway interstate motorway autobahn pier terminal gate exit sector block phase km zone area line platform "
                   "flight district ward room floor level shop flat unit apt apartment suite no number apollo".split())
_LETTERS = str.maketrans({"ø": "o", "đ": "d", "ł": "l", "ı": "i", "æ": "ae", "œ": "oe", "ð": "d", "þ": "th", "臺": "台"})

_NUM = r"\d+(?:\s?[a-zа-я](?!\w))?(?:[-/]\d+(?:[a-zа-я](?!\w))?)*(?:\s?(?:bis|ter|quater)(?!\w))?"
_MARK = r"(?:(?:№|#|nº|n°|n\.º|no\.|nr\.?|num\.|número|д\.|дом|буд\.)\s*)"
_FIRST = re.compile(r"^(\d+(?:[a-z](?!\w))?(?:[-/]\d+(?:[a-z](?!\w))?)*(?:\s?(?:bis|ter|quater)(?!\w))?)\s+(?=\w)", re.I)
_ONLY = re.compile(rf"^{_MARK}?({_NUM})$", re.I)
_LAST = re.compile(rf"(?<=\s){_MARK}?({_NUM})(?=\s|$)", re.I)
_UNIT = re.compile(r"(?:,\s*|\s+)(?:(?:apt|apartment|suite|unit|ste)\.?\s*#?|#)\s*[\w-]+(?=,|\s|$)", re.I)
_LEAD_UNIT = re.compile(r"^(?:flat|apt|apartment|unit|shop|suite|room|level|floor)\.?\s*[\w-]+\s*,\s*(?=\d)", re.I)
_SUFFIX = re.compile(r"\b(" + "|".join(SUFFIXES) + r")\.?(?=,|\s|$)", re.I)
_HAN = re.compile(r"[぀-ヿ㐀-鿿]")
_AREAS = r"((?:.{1,7}?(?:特别行政区|特別行政區|自治区|省|市|區|区|縣|县|郡|鄉|乡|鎮|镇))*)"
_CHINESE = re.compile(_AREAS + r"(.+?(?:路|街|道|巷|弄|里|段|胡同|村))(\d+(?:[-之]\d+)?)[号號]?(?:\D.*)?$")
_JAPANESE = re.compile(r"(東京都|北海道|京都府|大阪府|.{2,3}県)?((?:.{1,6}?[市区町村郡])*)(\D+?)"
                       r"(\d+(?:(?:丁目|番地?|号|-)\d+)*)(?:丁目|番地?|号)?(?:\D.*)?$")
_DIRECTION = re.compile(r"(?:" + "|".join([*DIRECTIONS, *DIRECTIONS.values()]) + r")\.?", re.I)
_DIGITS = "〇一二三四五六七八九"


@dataclass(frozen=True)
class Address:
    number: str               # as compared: "43", "12bis", "15-88"
    street: str               # the street as written, with a city that no comma sets apart
    place: tuple[str, ...]    # the other parts: postal code, city, country
    query: str                # what the geocoders are asked
    first: bool = False       # the number was written before the street
    blocks: tuple[tuple[str, str], ...] = field(default=())  # Japan: (town and chome, block), any of which is right

    @property
    def street_query(self):
        """The same address without its number, to find the street alone."""
        return ", ".join([self.street, *self.place])

    @property
    def bare_query(self):
        """The street by its name only: Estonia maps "Lossi tänav" as "Lossi"."""
        name = " ".join(word for word in self.street.split() if not _KINDS.get(" ".join(words(word))))
        return ", ".join([name, *self.place]) if name and name != self.street else None


def clean_number(text):
    text = unicodedata.normalize("NFKC", str(text or "")).casefold().strip()
    text = re.sub(r"[‐-―−之]", "-", re.sub(r"[号號番]地?$|번지$", "", text))
    return re.sub(r"\s+", "", re.sub(r"(?<=\d)\s+(?=\d)", "-", text))


def words(text):
    """Folded words, with directions and English street types spelled out. A leading "St" is a saint."""
    out = [DIRECTIONS.get(word, SUFFIXES.get(word, word)) for word in places.fold(str(text).translate(_LETTERS)).translate(_LETTERS).split()]
    out = [word[:-3] + "strasse" if word.endswith("str") and len(word) > 5 else word for word in out]
    if len(out) > 1 and out[0] == "street":
        out[0] = "saint"
    return out


def _marked(text):
    """(word, kind of street or None) for every word that says something."""
    said = [(word, _KINDS.get(word)) for word in words(text) if word not in _PARTICLES]
    return said or [(word, None) for word in words(text)]


def _core(text):
    return [word for word, kind in _marked(text) if not kind]


def _is_street(text):
    core = [word for word in _core(text) if word not in _NOT_STREETS]
    # "Carrera 6" is a street although its name is a number; "Calle" or "Route 66" alone is not.
    return any(any(ch.isalpha() for ch in word) for word in core) or bool(core) and len(core) < len(_marked(text)) and not (_NOT_STREETS & set(words(text)))


def script(text):
    """The writing a text is in, as far as comparing words needs: latin, cyrillic, greek, han, hangul, ..."""
    for ch in str(text):
        if ch.isalpha():
            name = unicodedata.name(ch, "").split()[0].casefold()
            return {"cjk": "han", "hiragana": "han", "katakana": "han"}.get(name, name)
    return ""


def latin(text):
    return all(script(ch) in {"", "latin"} for ch in str(text) if ch.isalpha())


def _chome(number):
    tens, ones = divmod(int(number), 10)
    return ("" if not tens else ("" if tens == 1 else _DIGITS[tens]) + "十") + ("" if tens and not ones else _DIGITS[ones]) + "丁目"


def town_blocks(town, numbers):
    """Where Japan's "4-2-8" can be: block 2 of the 4th chome of the town. Of two numbers the first may be either."""
    if len(numbers) >= 3:
        return ((town + _chome(numbers[0]), numbers[1]),)
    if len(numbers) == 2:
        return ((town + _chome(numbers[0]), numbers[1]), (town, numbers[0]))
    return ((town, numbers[0]),)


def _parts(areas, ending):
    return [part for part in re.findall(rf".{{1,7}}?(?:{ending})", areas) if part]


def _read_han(text):
    text = re.sub(r"[\s,]+", "", text)
    text = re.sub(r"^(?:日本国?|中国|中國|台灣|臺灣|〒?\d{3}-?\d{4}|\d{5,6})+", "", text)
    japanese = re.match(r"東京都|北海道|京都府|大阪府|.{2,3}県", text) or re.search(r"丁目|番地?\d|\d番|[぀-ヿ]|\d+-\d+-\d+", text)
    found = None if japanese else _CHINESE.fullmatch(text)
    if not found:
        text = re.sub(r"[一二三四五六七八九]?十?[一二三四五六七八九十](?=丁目)",
                      lambda m: str(next(n for n in range(1, 100) if _chome(n) == m[0] + "丁目")), text)
        found = _JAPANESE.fullmatch(text)
        if not found:
            return None
        prefecture, areas, town, said = found.groups()
        numbers = re.findall(r"\d+", said)
        blocks = town_blocks(town, numbers)
        if "丁目" in text and len(numbers) == 2:
            blocks = blocks[:1]
        place = tuple([*reversed(_parts(areas, "[市区町村郡]")), *([prefecture] if prefecture else [])])
        return Address("-".join(numbers), town, place, ", ".join([blocks[0][0] if len(numbers) > 1 else town, *place]), blocks=blocks)
    areas, street, number = found.groups()
    place = tuple(reversed(_parts(areas, "特别行政区|特別行政區|自治区|省|市|區|区|縣|县|郡|鄉|乡|鎮|镇")))
    number = clean_number(number)
    return Address(number, street, place, ", ".join([f"{street} {number}", *place]))


def _number_last(part, at, following):
    """(street, number, what is left of this part, whether the next part was the number) for "Main street 12"."""
    alone = _ONLY.match(following) if following else None
    if alone and not re.search(r"\d$", part) and _is_street(part) and len(re.sub(r"\D", "", alone[1])) <= 4:
        return part, alone[1], "", True
    for number in _LAST.finditer(part):
        street, rest = part[:number.start()].strip(" ,"), part[number.end():].strip()
        # In "London 10117" or "Sydney NSW 2000" the number is a postal code.
        if not street or not _is_street(street) or (at and re.fullmatch(r"\d{4,}", number[1])):
            continue
        following_number = _LAST.match(" " + rest, 1) if rest else None
        if following_number and not re.fullmatch(r"\d{4,}", following_number[1]):
            continue  # "Carrera 6 15-88": 6 is the street's name
        return street, number[1], rest, False
    return None


def read(text):
    """The Address in a text, or None when it has no house number."""
    text = unicodedata.normalize("NFKC", str(text)).replace("،", ",").replace("、", ",")
    text = " ".join("".join(str(unicodedata.digit(ch)) if ch.isdigit() and not ch.isascii() else ch for ch in text).split()).strip(" ,.")
    if re.match(r"9/11\b", text) or not any(ch.isalpha() for ch in text):
        return None
    if _HAN.search(text):
        return _read_han(re.sub(r"[‐-―−ー](?=\d)", "-", text))
    text = _LEAD_UNIT.sub("", text)
    number = _FIRST.match(text)
    if number and any(ch.isalpha() for ch in text[number.end():]):
        # Strip apartment identifiers before sending the building query to the place services.
        street, *rest = [part.strip() for part in _UNIT.sub("", text).split(",")]
        head = len(number[0])
        # The first abbreviation after the street's first word: the "St" of "10 St James Rd" is a saint.
        begins = head + len(street[head:].split(" ")[0]) + 1
        street = street[:begins] + _SUFFIX.sub(lambda m: SUFFIXES[m[1].lower()], street[begins:], count=1)
        return Address(clean_number(number[1]), street[head:], tuple(rest), ", ".join([street, *rest]), first=True)
    parts = [part.strip() for part in text.split(",") if part.strip()]
    for at, part in enumerate(parts):
        found = _number_last(part, at, parts[at + 1] if at + 1 < len(parts) else "")
        if found:
            street, said, rest, used = found
            place = tuple([*([rest] if rest else []), *parts[at + 1 + used:], *parts[:at]])
            return Address(clean_number(said), street, place, ", ".join([f"{street} {said}", *place]))
    return None


def same_number(mapped, number, *, exact=False, either=False):
    """2 when a mapped house number is the one asked for, 1 when it covers it ("43-45" or "468/26"), else 0. `either`:
    both sides of a slash are the house's own number, as in Prague; elsewhere the second is a flat."""
    mapped = clean_number(mapped)
    if not mapped or not number:
        return 0
    if mapped == number:
        return 2
    if exact:
        return 0
    for one in re.split(r"[,;]", mapped):
        if one == number or number in one.split("/")[:2 if either else 1]:
            return 1
        span = re.fullmatch(r"(\d+)[a-z]?-(\d+)[a-z]?", one)
        if span and number.isdigit() and int(span[1]) <= int(number) <= int(span[2]) <= int(span[1]) + 60:
            return 1
    return 0


@dataclass(frozen=True)
class Fit:
    grade: int                       # 2 the same street, 1 maybe, 0 another street
    left: tuple[str, ...] = ()       # written words that are not the street's: they should name the place
    said_kind: frozenset = frozenset()
    road_kind: frozenset = frozenset()


def _fit(road, address):
    said, mapped = _marked(address.street), _marked(road)
    core = [word for word, kind in mapped if not kind] or [word for word, _ in mapped]
    road_kind = frozenset(kind for _, kind in mapped if kind)
    where = [at for at, (_, kind) in enumerate(said) if not kind] or list(range(len(said)))
    names = [said[at][0] for at in where]
    if not core or not names:
        return Fit(0)
    starts = [0] if address.first else range(len(names) - len(core), -1, -1)
    for start in starts:
        if names[start:start + len(core)] != core:
            continue
        begin, end = where[start], where[start + len(core) - 1] + 1
        # The kind stands beside the name: "Rue X" or "X Street". One that stands further off belongs to the place.
        while begin and said[begin - 1][1]:
            begin -= 1
        while end < len(said) and said[end][1]:
            end += 1
        said_kind = frozenset(kind for _, kind in said[begin:end] if kind)
        left = tuple(word for word, _ in [*said[:begin], *said[end:]])
        if said_kind and road_kind and not said_kind & road_kind:
            return Fit(0)
        return Fit(2, left, said_kind, road_kind)
    if address.first:
        return Fit(0)
    if "".join(word for word, _ in said) == "".join(word for word, _ in mapped):
        return Fit(2, (), road_kind, road_kind)
    shared = set(core) & set(names)
    if (shared == set(core) or shared == set(names)) and any(len(word) > 3 for word in shared):
        return Fit(1, (), frozenset(), road_kind)
    return Fit(0)


def fit_loosely(road, address):
    """fit(), when a direction may be missing: "N Race Street" is a stretch of what the map calls Race Street."""
    def plain(text):
        kept = [word for word in text.split() if not _DIRECTION.fullmatch(word)]
        return " ".join(kept) or text
    return fit(plain(road), replace(address, street=plain(address.street)))


def fit(road, address):
    """How well a mapped street's name answers the street that was written."""
    if script(road) != script(address.street):
        return Fit(1)  # "Arbat Street" for "улица Арбат": the words cannot be compared
    # Two languages share one sign: "Rue de la Loi - Wetstraat".
    return max((_fit(name, address) for name in [road, *re.split(r"\s+-\s+|\s*/\s*", road)] if name), key=lambda one: one.grade)
