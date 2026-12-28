# OSM Picker

A static web app for picking OpenStreetMap entities, drawing your own shapes, and highlighting them on a map. Work is organised in pages (projects), saved in your browser, and can be exported as GeoJSON, a project file, or a picture with a legend.

No build step, no backend, no API keys: it is plain HTML + ES modules.

## Features

### Finding things
- **Search** a place or address (Nominatim) and jump there. Results that are OSM nodes, ways or relations can be added as highlights directly.
- **Pick mode:** click the map to list nearby candidates, grouped in tabs by type (POIs, buildings, roads, railways, areas). Named items come first. Click a candidate to highlight it.
  - **Roads:** pick a single segment, or the **whole street**: same-named connected ways within 3 km of the click are merged into one highlight.
  - **Buildings, POIs, areas and administrative boundaries** are highlighted with their real geometry; areas are drawn filled.
  - Candidates get icons from their OSM tags (iD tagging schema with Maki, Temaki and Font Awesome icons), falling back to a category icon.
- **Route mode:** click a start, optional via points and an end (drag markers to adjust), choose car, bike or foot, and add the routed road to your highlights. Routing uses OSRM; rail routing is not supported.
- **Draw mode:** add rectangles, circles, lines and polygons. Rectangles and circles take two clicks; lines and polygons take any number of points (double-click or Enter to finish, Backspace to undo a point, Esc to cancel). A live readout shows size, length or area. Circles are exact on the ground (stored as 72-sided polygons with `center` and `radius_m`).

### Styling and annotating
- Per highlight: **colour** (palette, custom colours with recent ones remembered), **opacity** and **line width**. Defaults for new highlights, with "Apply to all".
- The row icon takes the highlight's colour.
- **Notes:** free text (up to 500 characters) per highlight, shown **always on the map** as a label, **only on hover** as a popup, or **not on the map**.
- Rows are collapsed by default; click a row to expand its properties (and zoom to it).
- **Hide/show** individual highlights or all at once, and **drag rows to reorder** them (lower rows draw on top).
- **Undo / redo** (Ctrl/⌘+Z, Ctrl/⌘+Shift+Z): 50 steps per page, not saved between sessions.

### Pages (projects)
- Several independent pages, each with its own highlights, map view and undo history (up to 20). Rename by double-clicking a tab; closing a page asks for a second click to confirm.
- Everything autosaves in your browser (IndexedDB). If storage is unavailable the app warns you; export to keep your work.

### Import, export and sharing
- **Export GeoJSON:** the active page as a standard FeatureCollection. Styling and notes are kept in `hl_color`, `hl_opacity`, `hl_width`, `hl_note`, `hl_note_mode` (`always`, `hover` or `hidden`) and `hl_hidden`.
- **Import:** GeoJSON (any standard file, including `GeometryCollection`s and a bare Feature or geometry) or a saved project, via the Import button or by dropping a file on the map. Files must be WGS84; large files are parsed off the main thread, up to 500 MB. Invalid geometry is skipped and counted; styles and notes are sanitised.
- **Save project:** all pages in one compressed `.json.gz` file. Import it again to restore every page.
- **Image / print:** a picture of the map as currently framed, with an editable title, an optional legend (swatch, name and note for each shown highlight, up to 40) and the required OpenStreetMap attribution. Download it as PNG or print / save it as PDF. Hidden highlights and notes set to "not on the map" are left out of the legend. The picture is captured at screen resolution, so frame the map first.

## Run locally

Serve the folder with any static file server, bound to localhost only:

```bash
python3 -m http.server 5173 --bind 127.0.0.1
```

Then open <http://localhost:5173>. (Opening `index.html` directly from disk will not work because of ES module imports.)

## Deploy to GitHub Pages

1. Put the contents of this folder at the root of a GitHub repository (public repositories can use Pages for free).
2. Push to `main`.
3. In the repository: **Settings → Pages → Build and deployment → Source: Deploy from a branch**, choose `main` and `/ (root)`, then save.
4. After a minute the site is live at `https://<user>.github.io/<repo>/`.

All asset paths are relative, so it works under a repository sub-path. No `.nojekyll` file is needed.

After the first deploy, open the site and check that search, picking, routing, icons and the image export work: the app relies on third-party services (below) accepting requests from your `github.io` origin.

## External services and fair use

All requests are made directly from each visitor's browser. These are free, community-run services with fair-use limits and no guarantees:

| Service | Used for | Notes |
|---|---|---|
| [Overpass API](https://overpass-api.de) (+ one fallback mirror) | Finding and loading OSM features | Rate limited (HTTP 429), may time out on large queries |
| [Nominatim](https://nominatim.openstreetmap.org) | Place search | One request per submit, at most one per second, never per keystroke |
| [routing.openstreetmap.de](https://routing.openstreetmap.de) (OSRM, FOSSGIS) | Route mode | Demo servers, not for heavy traffic |
| [OpenFreeMap](https://openfreemap.org) | Basemap tiles, style and label fonts | Free, no key |
| [jsDelivr](https://www.jsdelivr.com), [cdnjs](https://cdnjs.cloudflare.com), [esm.sh](https://esm.sh), [unpkg](https://unpkg.com) | MapLibre, Font Awesome, icon SVGs and preset data | Versions are pinned (some icon sources track "latest") |

The app shows a fair-use notice on first visit (and from the "Fair use & credits" link) and turns rate-limit responses into readable messages. For heavy or commercial use, host your own Overpass, Nominatim and OSRM instances and change `ENDPOINTS` in `src/osm.js`, `URL_` in `src/search.js` and `SERVICES` in `src/routing.js`.

## Known limits

- Whole-street picking only looks within 3 km of the click, so very long streets may come out in pieces.
- Highlights cannot be edited after creation (move, resize, reshape); delete and redraw instead.
- Shapes and circles near the antimeridian or the poles are not handled specially.
- Notes are plain text; labels cannot be dragged away from their anchor point.
- Hover popups can be clipped near the map edge.
- Undo history is per page and lost on reload.

## Project layout

```
index.html           page, side panel, dialogs (image/print, fair use)
src/main.js          map, pages, picking, selection list and styling, notes, route and draw modes,
                     undo/redo, import/export, image/print dialog
src/osm.js           Overpass queries, grouping into streets, polygon assembly, categories
src/routing.js       OSRM routing client
src/search.js        Nominatim place search
src/icons.js         OSM tag -> icon lookup (iD tagging schema + Maki/Temaki/Font Awesome)
src/store.js         IndexedDB storage (one record per highlight)
src/geo.js           shared GeoJSON validation helpers
src/import-worker.js reads, decompresses and validates imports off the main thread
src/present.js       composes the exported picture (title, map, legend, attribution)
src/style.css        styles
```

## Credits and licences

- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the ODbL. Keep this attribution if you fork or host the app; exported pictures include it.
- Basemap by OpenFreeMap, © OpenMapTiles; rendering with [MapLibre GL JS](https://maplibre.org) (BSD-3-Clause).
- Tag-to-icon mapping from the [iD tagging schema](https://github.com/openstreetmap/id-tagging-schema) (ISC).
- Icons: [Maki](https://github.com/mapbox/maki) (CC0), [Temaki](https://github.com/ideditor/temaki) (CC0), [Font Awesome Free](https://fontawesome.com/license/free) icons (CC BY 4.0).
