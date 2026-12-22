# Performance baseline

One run of `scripts/perf.py` on the development machine. It's a reference for comparing changes on the same
machine, not a hardware requirement. Feeds change minute to minute, so feature counts and activation times
move with the upstreams as well as with the code.

> **Dated record (10 December 2026).** These numbers have not been measured again since. The Noto scene pack in
> the Scenes table was removed with the Director panel on December 22, so that row cannot be repeated, and
> `scripts/perf.py` no longer measures it. Rerun the script (below) for a current baseline.

| Setting | Value |
| --- | --- |
| Captured | 2026-12-10T16:30:45+00:00 |
| Browser | Chromium 159.0.8154.6, headless, `--use-angle=metal --enable-gpu` |
| Machine | Darwin 27.2.0 (arm64) |
| Viewport | 1440 × 900 at device pixel ratio 1 |
| Sample window | 5 s of camera turning, then 5 s at rest |
| Startup | browser cache disabled, fresh profile each sample |

How to read it:
- **App ready** is when the loading screen goes.
- **Tiles settled** is when the first globe tiles have finished loading.
- **Moving FPS** counts frames drawn while the camera turns (60 is the cap).
- **Rest FPS** counts frames still drawn when nothing changes. The globe renders on demand, so this
  should be near 0 unless something on screen animates (moving aircraft, the sonar sweep).
- **JS heap** is Chromium's used JavaScript heap at the end of the sample.

## Startup

| Sample | App ready | Tiles settled | Load event | Moving / rest FPS | JS heap |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 3,160 ms | 3,174 ms | 292 ms | 60.2 / 0 | 40.1 MiB |
| 2 | 2,705 ms | 2,719 ms | 338 ms | 60.2 / 0 | 48 MiB |
| 3 | 2,616 ms | 2,632 ms | 259 ms | 60.2 / 0 | 39.5 MiB |
| Median | 2,705 ms | 2,719 ms | 292 ms | 60.2 / 0 | 40.1 MiB |

## Cold layer activation

| Layer | Activation | Features | Status | Moving / rest FPS | JS heap |
| --- | ---: | ---: | --- | ---: | ---: |
| Aircraft | 926 ms | 11,007 | ok | 60 / 7.4 | 109.1 MiB |
| Baltic AIS vessels | 495 ms | 599 | ok | 60 / 0.4 | 53.3 MiB |
| Earthquakes | 397 ms | 484 | ok | 60 / 0.4 | 51.4 MiB |
| Satellites | 1,109 ms | 164 | ok | 60 / 2.4 | 51.2 MiB |
| Live radio | 463 ms | 22,486 | ok | 60 / 0.2 | 111.9 MiB |
| London road cameras | 529 ms | 803 | ok | 60.2 / 0 | 49.9 MiB |
| Power plants | 597 ms | 21,337 | updating | 55.4 / 30.6 | 73.4 MiB |
| GhostMaps: Iran kinetic events | 507 ms | 1,485 | ok | 59.6 / 0 | 51.7 MiB |
| Library: EPA Superfund | 1,013 ms | 1,374 | ok | 60.2 / 0 | 49.5 MiB |

## Scenes

| Scene | Moving / rest FPS | JS heap |
| --- | ---: | ---: |
| Sonar sweep over aircraft | 60 / 7.4 | 131.4 MiB |
| Shaded relief (Mapterhorn) | 49.6 / 12.8 | 179.3 MiB |
| Noto scene pack | 59.8 / 29.2 | 152.4 MiB |
| Thermal optics | 60 / 0.2 | 40.7 MiB |

## What this run shows (10 December 2026)

- **Startup.** The loading screen goes in about 2.7 s. At rest the globe draws no frames, as designed.
- **Aircraft** is the heaviest common layer: 11,000 aircraft, about 109 MiB of heap, and about 7 frames
  a second at rest. Those frames are expected, because aircraft move between position reports.
- **Live radio** holds 22,000 stations at 112 MiB but is quiet at rest.
- **Power plants** was still drawing its 21,000 features in batches during the sample ("updating"). That is
  why its rest rate is 31 FPS; it falls to 0 once the batches finish.
- **Shaded relief** costs the most while moving (about 50 FPS), because each new tile is decoded and shaded on
  the main thread. Moving that work to a worker is the obvious next optimisation.
- **The Noto scene pack**'s rest figure includes its tour still flying.
- **The sonar sweep** is drawn on its own 2D canvas, which these frame counts do not include. Cesium's own
  rate is unchanged under it.
- **Thermal optics** (a post-process shader) costs nothing measurable.
- **Layers by location.** Cameras and some ships load only around the view, so the script measures a fixed
  set (London cameras, Baltic AIS). AISStream is not used (it left the catalog on December 22).

## Rerun

With the server running:

```sh
uv run --with playwright==1.58.0 python scripts/perf.py --write
```

The raw numbers are saved to `scripts/out/perf.json`. To measure a new layer or scene, add it to `LAYERS` or
`SCENES` at the top of the script. Method adapted from MIT-licensed prior work (THIRD_PARTY_NOTICES.md).
