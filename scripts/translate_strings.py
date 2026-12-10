"""Fill the interface translations (app/views/static/earth/i18n/<locale>.json) with Gemini.

Run scripts/extract_strings.py first. Only strings a locale does not have yet are sent, in batches, so
rerunning after interface changes translates just the new ones; hand corrections in the JSON files are
kept. Needs GEMINI_API_KEY in .env (the app itself works without it and falls back to English).

    uv run --env-file .env python scripts/translate_strings.py [es fr ...]
"""

import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "app" / "views" / "static" / "earth" / "i18n"
LOCALES = {"es": "Spanish", "fr": "French", "de": "German", "hi": "Hindi", "ja": "Japanese",
           "zh-CN": "Simplified Chinese", "ar": "Arabic", "he": "Hebrew", "it": "Italian",
           "pt": "Portuguese (Brazil)", "ru": "Russian", "sv": "Swedish", "uk": "Ukrainian",
           "zh-Hant": "Traditional Chinese (Taiwan)"}
MODEL = os.getenv("GEMINI_MODEL") or "gemini-flash-lite-latest"
BATCH = 80

PROMPT = """Translate these user-interface strings of a 3D globe app (live aircraft, ships, satellites,
weather, cameras, maps) from English to {language}. Keep them short like UI labels. Keep the product name
"Panopta", units (km, kt, ft, m, °, UTC), keyboard keys (Ctrl, Space, /), symbols and emoji unchanged.
Keep leading and trailing punctuation such as "…", "↗" and "×", and keep names in braces such as {{place}}
exactly as they are (they are filled in later). Answer only with a JSON object that maps
each English string exactly as given to its translation.

{strings}"""


def ask(key, language, strings):
    body = json.dumps({
        "contents": [{"role": "user", "parts": [{"text": PROMPT.format(language=language, strings=json.dumps(strings, ensure_ascii=False))}]}],
        "generationConfig": {"temperature": 0.1, "responseMimeType": "application/json"},
    }).encode()
    request = urllib.request.Request(
        f"https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent",
        data=body, headers={"Content-Type": "application/json", "x-goog-api-key": key})
    for attempt in range(5):
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                data = json.load(response)
            text = data["candidates"][0]["content"]["parts"][0]["text"]
            table = json.loads(text)
            return {source: str(value).strip() for source, value in table.items()
                    if source in strings and isinstance(value, str) and value.strip()}
        except urllib.error.HTTPError as error:
            if error.code not in (429, 500, 502, 503, 504) or attempt == 4:
                raise SystemExit(f"Gemini answered {error.code}; stopping (translations so far are saved).") from None
        except (urllib.error.URLError, TimeoutError, KeyError, IndexError, json.JSONDecodeError):
            if attempt == 4:
                return {}
        time.sleep(5 * (attempt + 1))
    return {}


def translate(key, language, batch):
    """Translate a batch; when the answer is unusable or incomplete (long scripts can be cut off),
    retry the missing strings in halves down to single strings."""
    done = ask(key, language, batch)
    left = [text for text in batch if text not in done]
    if left and len(batch) > 1:
        middle = len(left) // 2 or 1
        for part in (left[:middle], left[middle:]):
            if part:
                done.update(translate(key, language, part))
    return done


def main():
    key = os.getenv("GEMINI_API_KEY", "").strip()
    if not key:
        raise SystemExit("Set GEMINI_API_KEY in .env (run with: uv run --env-file .env python scripts/translate_strings.py).")
    strings = json.loads((OUT / "en.json").read_text())["strings"]
    wanted = sys.argv[1:] or list(LOCALES)
    for locale in wanted:
        language = LOCALES[locale]
        path = OUT / f"{locale}.json"
        table = json.loads(path.read_text())["strings"] if path.exists() else {}
        missing = [text for text in strings if text not in table]
        for start in range(0, len(missing), BATCH):
            table.update(translate(key, language, missing[start:start + BATCH]))
            path.write_text(json.dumps({"_meta": {"locale": locale, "language": language, "machine": True,
                                                  "note": "Machine translated by scripts/translate_strings.py; corrections welcome."},
                                        "strings": dict(sorted(table.items()))}, ensure_ascii=False, indent=1) + "\n")
        print(f"{locale}: {sum(text in table for text in strings)}/{len(strings)}")


if __name__ == "__main__":
    main()
