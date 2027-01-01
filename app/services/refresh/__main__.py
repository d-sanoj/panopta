"""Refresh the bundled data snapshots by hand.

    uv run python -m app.services.refresh --list            what there is, which copy is in use, when each is due
    uv run python -m app.services.refresh                   refresh everything now
    uv run python -m app.services.refresh airports cities   refresh only these
    uv run python -m app.services.refresh --due             only what is due (what the server runs by itself)
    uv run python -m app.services.refresh --button          everything not read lately (what the Refresh data button runs)
    uv run python -m app.services.refresh --bundle NAME     write the result into app/data instead, to commit it
    uv run python -m app.services.refresh --reset           delete the refreshed copies and use the bundled ones again
"""

import argparse
import shutil
import signal
import sys

from app.services import datastore, refresh
from app.services.refresh import manual


def show():
    report = refresh.status()
    print(f"Refreshed copies: {report['folder']}  (automatic refresh {'on' if report['enabled'] else 'off'})")
    for row in report["datasets"]:
        copies = ", ".join(f"{item['name']} [{item['copy']}]" for item in row["files"])
        state = {True: "ok", False: "failed", None: "never run"}[row["ok"]]
        print(f"\n{row['name']}: {row['title']}  (every {row['every_days']:g} days)\n  {copies}\n  "
              f"source: {row['source']}\n  last: {state}{' ' + row['last_ok'] if row['last_ok'] else ''}"
              f"{' - ' + row['message'] if row['message'] else ''}\n  next: {row['next']}")


def main(argv=None):
    parser = argparse.ArgumentParser(prog="python -m app.services.refresh", description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("names", nargs="*", help="datasets to refresh (default: all)")
    parser.add_argument("--list", action="store_true", help="show every dataset and its state")
    parser.add_argument("--due", action="store_true", help="refresh only datasets whose time has come")
    parser.add_argument("--button", action="store_true", help="refresh what was not read lately, and note the progress")
    parser.add_argument("--bundle", action="store_true", help="write into app/data (the committed copies)")
    parser.add_argument("--reset", action="store_true", help="remove the refreshed copies")
    options = parser.parse_args(argv)
    if options.list:
        show()
        return 0
    if options.reset:
        shutil.rmtree(datastore.FRESH, ignore_errors=True)
        print(f"Removed {datastore.FRESH}; the app reads the bundled copies again.")
        return 0
    if options.bundle:
        if not options.names:
            parser.error("--bundle needs the datasets to write, by name.")
        # The same builders, aimed at the committed folder; the state file then lives there for this run only.
        datastore.FRESH = datastore.BUNDLED
    # Stopped by the server: leave through the `finally` blocks, so that no half-made files stay behind.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        results = refresh.run(options.names or None, due_only=options.due, skip_recent=options.button,
                              progress=manual.note_progress if options.button else None, log=lambda text: print(text, flush=True))
    except refresh.RefreshError as error:
        print(error, file=sys.stderr)
        return 2
    if options.bundle:
        (datastore.BUNDLED / refresh.STATE).unlink(missing_ok=True)
        (datastore.BUNDLED / ".refresh.lock").unlink(missing_ok=True)
    failed = [name for name, (ok, _) in results.items() if not ok]
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
