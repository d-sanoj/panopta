# Scene data packs

A pack is data that travels with a Director scene: points, lines and areas (GeoJSON), a PNG laid on
the ground, or a video or audio clip pinned to a place. A scene declares its packs, and each shot
names the packs it shows. Moving to a shot loads its packs and releases the others.

## Where packs come from

- **Bundled:** `app/data/packs/<id>/manifest.json` plus the files it names. Panopta ships
  `noto-2024`, the first week of the 2024 Noto Peninsula earthquake sequence, built by
  `scripts/build_demo_pack.py` from the USGS catalogue (U.S. public domain). The heat map is drawn
  by that script from the same events.
- **Your own:** the same layout in `packs/` at the repository root (git-ignored), or the folder named by
  `SCENE_PACKS_DIR`.
- **Inline in a scene file:** a pack's `source` can be `{"adapter": "inline", "data": ...}` holding a
  FeatureCollection, or a base64 `data:` address of a PNG or media file. That way a saved scene
  carries its own data.

`GET /api/v1/packs` lists packs and any that were refused, with the reasons.
`GET /api/v1/packs/<id>/<path>` serves only a file that the pack's manifest names. A scene can't
point at any other address.

## Manifest

```json
{
  "version": 1, "id": "my-pack", "title": "What it shows",
  "anchors": [{ "id": "clip-spot", "label": "Harbour", "lon": 137.2, "lat": 37.4, "height": 0 }],
  "packs": [{
    "id": "dots", "version": 1, "format": "geojson", "title": "Dots",
    "source": { "adapter": "bundled", "pack": "my-pack", "path": "dots.geojson", "byteLength": 1234, "sha256": "…" },
    "attribution": { "text": "Who made it", "license": "Its real licence", "url": "https://…" },
    "placement": { "altitudeReference": "ground" }
  }],
  "shots": [{ "lon": 137, "lat": 37, "height": 90000, "heading": 0, "pitch": -50, "duration": 4, "hold": 2, "packIds": ["dots"] }]
}
```

- `geojson`: a FeatureCollection of Points, LineStrings and Polygons (holes allowed). It holds at most
  2,000 features and 50,000 positions. Properties never choose styles, icons or HTML. With
  `"altitudeReference": "ellipsoid"`, coordinate heights are used; otherwise everything sits on the ground.
- `image`: a PNG of at most 4096×4096 pixels. Use `"placement": {"bounds": [w, s, e, n]}`; the bounds
  must increase and can't cross the date line.
- `media`: MP4, WebM, MP3, Ogg or WAV, pinned with `"placement": {"anchorId": "…"}`. It never plays on its own.

Every pack needs attribution `text` and `license`. Sharing a pack never changes its licence.
`byteLength` and `sha256` are checked before anything is drawn; a mismatch refuses the pack.

## Limits

- At most 8 packs per scene.
- At most 8 MB per file, and 32 MB per shot.
- A shot's packs must load within 15 seconds.
- If any of a shot's packs fails, none of that shot's packs show, and the reason appears in the app.

Adapted from God's Eye View's Director data packs (MIT). Its non-commercial Nepal flood pack is not used.
