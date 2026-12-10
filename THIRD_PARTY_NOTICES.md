# Third-party notices

## God's Eye View fleet models (MIT)

`app/views/static/models/fleet/` holds the procedural fleet models and their type tables
(`catalog.json`, `types.json`) from God's Eye View, https://github.com/bilawalsidhu/gods-eye-view,
under the MIT license (copy in `app/views/static/models/fleet/LICENSE-gods-eye-view.txt`). The model
resolvers in `app/views/static/earth/fleetset.js` are adapted from its `src/data/fleetModels.js`.

## God's Eye View smart layers policy (MIT)

`app/views/static/earth/smart.js` adapts the band ladder, per-band roles, priorities, budget and retry
rules from God's Eye View's `src/smartLayers/policy.js` and `src/data/viewBands.js`, mapped onto
Panopta's own layer ids and coverage boxes.
