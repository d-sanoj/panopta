"""Rebuild app/data/places/landmarks.json.gz, the named places search finds without a geocoder (to commit it).

    uv run python scripts/build_landmarks.py

The app refreshes its own copy in .cache/data by itself; this writes the committed snapshot instead. The builder
(Wikidata through QLever, notability by sitelinks) lives in app/services/refresh/places.py.
"""
import sys
from pathlib import Path

# Run from scripts/, the app package sits one folder up.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.services.refresh.__main__ import main  # noqa: E402

if __name__ == "__main__":
    sys.exit(main(["named-landmarks", "--bundle"]))
