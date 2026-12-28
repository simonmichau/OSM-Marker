# OSM Picker

A small static web app for picking OpenStreetMap entities and highlighting them on a map.

- **Pick** roads (whole streets or single segments), buildings, POIs, areas and administrative boundaries by clicking the map.
- **Route** between points (car, bike, foot) and highlight the result.
- Choose **colour and opacity** per highlight (palette, custom colours, defaults for new items).
- **Export / import** the selection as GeoJSON (drag a file onto the map to import).

No build step, no backend, no API keys: it is plain HTML + ES modules.

## Run locally

Serve the folder with any static file server, bound to localhost only:

```bash
python3 -m http.server 5173 --bind 127.0.0.1
```

Then open <http://localhost:5173>. (Opening `index.html` directly from disk will not work because of ES module imports.)

## External services and fair use

All requests are made directly from each visitor's browser. These are free, community-run services with fair-use limits and no guarantees:

| Service | Used for | Notes |
|---|---|---|
| [Overpass API](https://overpass-api.de) (+ one fallback mirror) | Finding and loading OSM features | Rate limited (HTTP 429), may time out on large queries |
| [routing.openstreetmap.de](https://routing.openstreetmap.de) (OSRM, FOSSGIS) | Route mode | Demo servers, not for heavy traffic |
| [OpenFreeMap](https://openfreemap.org) | Basemap tiles and style | Free, no key |
| [jsDelivr](https://www.jsdelivr.com), [cdnjs](https://cdnjs.com), [esm.sh](https://esm.sh), [unpkg](https://unpkg.com) | MapLibre, Font Awesome, icon SVGs and preset data | Versions are pinned |

The app shows a fair-use notice on first visit (and from the "Fair use & credits" link) and turns rate-limit responses into readable messages. For heavy or commercial use, host your own Overpass and OSRM instances and change `ENDPOINTS` in `src/osm.js` and `SERVICES` in `src/routing.js`.

## Project layout

```
index.html        page, panel layout, fair-use dialog
src/main.js       map, picking, selection, styling, route mode, import/export
src/osm.js        Overpass queries, grouping into streets, polygon assembly
src/routing.js    OSRM routing client
src/icons.js      OSM tag -> icon lookup (iD tagging schema + Maki/Temaki/Font Awesome)
src/style.css     styles
```

## Credits and licences

- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the ODbL. Keep this attribution if you fork or host the app.
- Basemap by OpenFreeMap, © OpenMapTiles; rendering with [MapLibre GL JS](https://maplibre.org) (BSD-3-Clause).
- Tag-to-icon mapping from the [iD tagging schema](https://github.com/openstreetmap/id-tagging-schema) (ISC).
- Icons: [Maki](https://github.com/mapbox/maki) (CC0), [Temaki](https://github.com/ideditor/temaki) (CC0), [Font Awesome Free](https://fontawesome.com/license/free) icons (CC BY 4.0).
