import maplibregl from 'https://esm.sh/maplibre-gl@5.6.0';
import { findCandidates, fetchGeometry, fetchStreet, CATEGORIES, categoryOfTags, iconOf } from './osm.js';
import { route } from './routing.js';
import { iconForTags, loadIcons } from './icons.js';

const $ = id => document.getElementById(id);
const statusEl = $('status');
const setStatus = (msg, err = false) => { statusEl.textContent = msg; statusEl.className = err ? 'error' : ''; };

const COORD_DEPTH = { Point: 0, MultiPoint: 1, LineString: 1, MultiLineString: 2, Polygon: 2, MultiPolygon: 3 };

function validCoords(c, depth) {
  if (!Array.isArray(c) || !c.length) return false;
  if (depth === 0) {
    return c.length >= 2 && c.slice(0, 2).every(Number.isFinite) && Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90;
  }
  return c.every(x => validCoords(x, depth - 1));
}

/**
 * Put an icon in `el`: instantly a Font Awesome fallback, then — if the OSM tags match an iD preset —
 * the tag-specific icon (Maki / Temaki / Font Awesome SVG), tinted with CSS masking.
 */
function setIcon(el, fallbackClass, tags) {
  el.innerHTML = `<i class="${fallbackClass}"></i>`;
  if (!tags) return;
  iconForTags(tags).then(url => {
    if (!url) return;
    const g = document.createElement('span');
    g.className = 'gl';
    g.style.setProperty('--g', `url("${url}")`);
    el.replaceChildren(g);
  });
}
loadIcons(); // warm the preset index so the first click is fast

// ---------------------------------------------------------------- pages (projects)
// Each page is an independent highlighting project with its own selection and map view.
// `selected` always points at the active page's feature Map, so the rest of the app works per page.

const PAGES_KEY = 'osm-picker-pages-v1';
const MAX_PAGES = 20;

let pages = [];
let activeId = null;
/** Selected features of the ACTIVE page, keyed by feature id. */
let selected = new Map();

const activePage = () => pages.find(p => p.id === activeId);
const newId = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

function loadPages() {
  try {
    const data = JSON.parse(localStorage.getItem(PAGES_KEY) ?? 'null');
    if (data?.v !== 1 || !Array.isArray(data.pages) || !data.pages.length) return false;
    for (const raw of data.pages.slice(0, MAX_PAGES)) {
      const features = new Map();
      (Array.isArray(raw.features) ? raw.features : []).forEach((f, i) => {
        const d = COORD_DEPTH[f?.geometry?.type];
        if (f?.type !== 'Feature' || d === undefined || !validCoords(f.geometry.coordinates, d)) return;
        f.properties = f.properties && typeof f.properties === 'object' ? f.properties : {};
        features.set(String(f.id ?? `restored:${i}`), { ...f, id: String(f.id ?? `restored:${i}`) });
      });
      const v = raw.view;
      const view = Array.isArray(v?.center) && v.center.every(Number.isFinite) && Number.isFinite(v.zoom)
        ? { center: v.center, zoom: v.zoom } : null;
      pages.push({ id: String(raw.id ?? newId()), name: String(raw.name ?? 'Project').slice(0, 40) || 'Project', features, view });
    }
    activeId = pages.some(p => p.id === data.active) ? data.active : pages[0].id;
    return pages.length > 0;
  } catch { pages = []; return false; }
}

if (!loadPages()) {
  pages = [{ id: newId(), name: 'Project 1', features: new Map(), view: null }];
  activeId = pages[0].id;
}
selected = activePage().features;

let saveTimer, saveWarned = false;
function persist() { clearTimeout(saveTimer); saveTimer = setTimeout(persistNow, 300); }
function persistNow() {
  clearTimeout(saveTimer);
  const data = {
    v: 1, active: activeId,
    pages: pages.map(p => ({ id: p.id, name: p.name, view: p.view, features: [...p.features.values()] })),
  };
  try { localStorage.setItem(PAGES_KEY, JSON.stringify(data)); saveWarned = false; }
  catch {
    if (!saveWarned) { saveWarned = true; setStatus('Could not save your projects in this browser (storage full?). Export your work to keep it.', true); }
  }
}
window.addEventListener('pagehide', persistNow);

const map = new maplibregl.Map({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/liberty',
  center: activePage().view?.center ?? [8.5417, 47.3769], // default: Zürich
  zoom: activePage().view?.zoom ?? 14,
});
map.addControl(new maplibregl.NavigationControl());
map.addControl(new maplibregl.ScaleControl());

// ---------------------------------------------------------------- page tabs UI

const pageTabs = $('page-tabs');

function renderPages() {
  pageTabs.replaceChildren();
  for (const p of pages) {
    const tab = document.createElement('div');
    tab.className = 'page-tab' + (p.id === activeId ? ' on' : '');
    tab.dataset.id = p.id;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(p.id === activeId));

    const name = document.createElement('button');
    name.className = 'pname';
    name.textContent = p.name;
    name.title = 'Click to open · double-click to rename';
    name.onclick = () => switchTo(p.id);
    name.ondblclick = () => startRename(p, name);

    const count = document.createElement('span');
    count.className = 'pcount';
    count.textContent = p.features.size || '';

    const close = document.createElement('button');
    close.className = 'pclose';
    close.textContent = '×';
    close.title = 'Close page';
    close.disabled = pages.length === 1;
    close.onclick = ev => { ev.stopPropagation(); requestClose(p, close); };

    tab.append(name, count, close);
    pageTabs.append(tab);
  }
  $('page-add').disabled = pages.length >= MAX_PAGES;
  pageTabs.querySelector('.page-tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function updatePageCounts() {
  for (const p of pages) {
    const el = pageTabs.querySelector(`.page-tab[data-id="${p.id}"] .pcount`);
    if (el) el.textContent = p.features.size || '';
  }
}

function startRename(p, nameBtn) {
  const input = document.createElement('input');
  input.className = 'prename';
  input.value = p.name;
  input.maxLength = 40;
  nameBtn.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = commit => {
    if (done) return;
    done = true;
    if (commit && input.value.trim()) { p.name = input.value.trim(); persist(); }
    renderPages();
  };
  input.onblur = () => finish(true);
  input.onkeydown = ev => {
    if (ev.key === 'Enter') finish(true);
    else if (ev.key === 'Escape') finish(false);
  };
}

/** Closing a non-empty page takes two clicks (the button turns into "Delete?") — no native dialogs. */
function requestClose(p, btn) {
  if (pages.length === 1) return;
  if (p.features.size === 0 || btn.dataset.armed) return closePage(p.id);
  btn.dataset.armed = '1';
  btn.textContent = 'Delete?';
  btn.classList.add('armed');
  setTimeout(() => { if (btn.isConnected) { delete btn.dataset.armed; btn.textContent = '×'; btn.classList.remove('armed'); } }, 3000);
}

function currentView() { return { center: map.getCenter().toArray(), zoom: +map.getZoom().toFixed(2) }; }

function addPage() {
  if (pages.length >= MAX_PAGES) return;
  let n = pages.length + 1;
  while (pages.some(p => p.name === `Project ${n}`)) n++;
  const page = { id: newId(), name: `Project ${n}`, features: new Map(), view: currentView() };
  pages.push(page);
  switchTo(page.id);
}

function switchTo(id) {
  const next = pages.find(p => p.id === id);
  if (!next || id === activeId) return;
  activePage().view = currentView();
  resetRoute(); // an unfinished route belongs to the page it was drawn on
  activeId = id;
  selected = next.features;
  refreshSelection();
  renderPages();
  if (next.view) map.jumpTo({ center: next.view.center, zoom: next.view.zoom });
  else if (next.features.size) fitToAll(next);
  setStatus('');
  persist();
}

function closePage(id) {
  if (pages.length === 1) return;
  const i = pages.findIndex(p => p.id === id);
  const wasActive = id === activeId;
  pages.splice(i, 1);
  if (wasActive) {
    activeId = null; // force switchTo to run
    const neighbour = pages[Math.min(i, pages.length - 1)];
    activeId = neighbour.id;
    selected = neighbour.features;
    resetRoute();
    refreshSelection();
    if (neighbour.view) map.jumpTo({ center: neighbour.view.center, zoom: neighbour.view.zoom });
  }
  renderPages();
  persist();
}

function fitToAll(page) {
  const b = new maplibregl.LngLatBounds();
  const walk = c => typeof c[0] === 'number' ? b.extend(c) : c.forEach(walk);
  for (const f of page.features.values()) walk(f.geometry.coordinates);
  if (!b.isEmpty()) map.fitBounds(b, { padding: 80, maxZoom: 17, animate: false });
}

$('page-add').onclick = addPage;
map.on('moveend', () => { const p = activePage(); if (p) { p.view = currentView(); persist(); } });
renderPages();

/** Colour/opacity given to newly added highlights (editable in the panel). */
const DEFAULTS = { color: '#ff3b30', opacity: 0.9, width: 5 };

map.on('load', () => {
  map.addSource('sel', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  const color = ['coalesce', ['get', 'hl_color'], DEFAULTS.color];
  const op = ['coalesce', ['get', 'hl_opacity'], DEFAULTS.opacity];
  const w = ['coalesce', ['get', 'hl_width'], DEFAULTS.width];
  map.addSource('preview', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'preview-line', type: 'line', source: 'preview',
    paint: { 'line-color': '#0a84ff', 'line-width': 5, 'line-dasharray': [2, 1.5] },
    layout: { 'line-cap': 'round', 'line-join': 'round' } });
  map.addLayer({ id: 'sel-fill', type: 'fill', source: 'sel', filter: ['==', '$type', 'Polygon'],
    paint: { 'fill-color': color, 'fill-opacity': ['*', op, 0.45] } });
  map.addLayer({ id: 'sel-casing', type: 'line', source: 'sel', filter: ['!=', '$type', 'Point'],
    paint: { 'line-color': '#fff', 'line-width': ['+', w, 3], 'line-opacity': ['*', op, 0.8] },
    layout: { 'line-cap': 'round', 'line-join': 'round' } });
  map.addLayer({ id: 'sel-line', type: 'line', source: 'sel', filter: ['!=', '$type', 'Point'],
    paint: { 'line-color': color, 'line-width': w, 'line-opacity': op },
    layout: { 'line-cap': 'round', 'line-join': 'round' } });
  map.addLayer({ id: 'sel-point', type: 'circle', source: 'sel', filter: ['==', '$type', 'Point'],
    paint: { 'circle-radius': ['max', 4, ['*', w, 1.8]], 'circle-color': color, 'circle-opacity': op, 'circle-stroke-color': '#fff', 'circle-stroke-width': 3, 'circle-stroke-opacity': op } });
  pushSource(); // show the restored page's highlights
});

map.getCanvas().style.cursor = 'crosshair';

let lastClick;
map.on('click', async e => {
  if (mode === 'route') return addWaypoint(e.lngLat);
  const { lat, lng } = e.lngLat;
  lastClick = { lat, lon: lng };
  // ~8 screen pixels expressed in metres at this latitude/zoom.
  const mpp = 156543.03 * Math.cos(lat * Math.PI / 180) / 2 ** map.getZoom();
  const radius = Math.max(4, 8 * mpp);
  setStatus('Searching…');
  try {
    const list = await findCandidates(lat, lng, radius);
    renderCandidates(list);
    setStatus(`${list.length} candidate(s)`);
  } catch (err) {
    setStatus(err.message, true);
  }
});

let candList = [];
let activeCat = null;

function renderCandidates(list) {
  candList = list;
  const root = $('candidates');
  root.replaceChildren();
  if (!list.length) { root.innerHTML = '<p class="empty-note">No features here</p>'; return; }

  const cats = CATEGORIES.filter(([key]) => list.some(c => c.category === key));
  if (!cats.some(([key]) => key === activeCat)) activeCat = cats[0][0];

  const bar = document.createElement('div');
  bar.className = 'tabs';
  bar.setAttribute('role', 'tablist');
  for (const [key, label, icon] of cats) {
    const tab = document.createElement('button');
    tab.className = 'tab' + (key === activeCat ? ' on' : '');
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(key === activeCat));
    tab.title = label;
    tab.innerHTML = `<span class="ico"></span><span class="count"></span>`;
    tab.querySelector('.ico').innerHTML = `<i class="${icon}"></i>`;
    tab.querySelector('.count').textContent = list.filter(c => c.category === key).length;
    tab.onclick = () => { activeCat = key; renderCandidates(candList); };
    bar.append(tab);
  }
  const title = document.createElement('div');
  title.className = 'tab-title';
  title.textContent = CATEGORIES.find(c => c[0] === activeCat)[1];

  const ul = document.createElement('ul');
  ul.className = 'list';
  ul.setAttribute('role', 'tabpanel');
  for (const c of list.filter(c => c.category === activeCat)) {
    const isStreet = c.type === 'street';
    ul.append(candidateRow(c, isStreet ? `${c.members.length} segment(s) · ${c.kind}` : `${c.type}/${c.id} · ${c.kind}`,
      isStreet ? 'Click to select the whole street' : 'Click to add to selection', ul));
  }
  root.append(bar, title, ul);
}

function candidateRow(c, sub, title, ul) {
  const li = document.createElement('li');
  li.innerHTML = `<span class="ico"></span><span class="label"><span class="name"></span><span class="sub"></span></span>`;
  setIcon(li.querySelector('.ico'), iconOf(c.category), c.tags);
  li.querySelector('.name').textContent = c.name;
  li.querySelector('.sub').textContent = sub;
  li.title = title;
  li.onclick = () => select(c);
  if (c.type === 'street') {
    li.classList.add('street');
    const btn = document.createElement('button');
    btn.className = 'x'; btn.textContent = '▸'; btn.title = 'Show individual segments';
    btn.onclick = ev => {
      ev.stopPropagation();
      const open = btn.textContent === '▾';
      btn.textContent = open ? '▸' : '▾';
      if (open) { while (li.nextElementSibling?.classList.contains('child')) li.nextElementSibling.remove(); return; }
      let anchor = li;
      for (const m of c.members) {
        const row = candidateRow(m, `${m.type}/${m.id} · ${m.kind}`, 'Add just this segment', ul);
        row.classList.add('child');
        anchor.after(row); anchor = row;
      }
    };
    li.append(btn);
  }
  return li;
}

async function select(c) {
  const page = activePage(); // the page the user clicked on, even if they switch while this loads
  const key = c.type === 'street' ? `street:${c.name}:${c.id}` : `${c.type}/${c.id}`;
  if (page.features.has(key)) return;
  setStatus(`Loading ${c.name}…`);
  try {
    const feature = c.type === 'street'
      ? await fetchStreet(c, lastClick.lat, lastClick.lon)
      : await fetchGeometry(c.type, c.id);
    addFeature(feature, true, page);
    setStatus(page === activePage() ? `Added ${c.name}` : `Added ${c.name} to “${page.name}”`);
  } catch (err) {
    setStatus(`Could not load ${c.name}: ${err.message}`, true);
  }
}

function addFeature(feature, refresh = true, page = activePage()) {
  feature.properties.hl_color ??= DEFAULTS.color;
  feature.properties.hl_opacity ??= DEFAULTS.opacity;
  feature.properties.hl_width ??= DEFAULTS.width;
  page.features.set(feature.id, feature);
  if (page !== activePage()) { updatePageCounts(); persist(); return; }
  if (refresh) refreshSelection();
}

function pushSource() {
  map.getSource('sel')?.setData({ type: 'FeatureCollection', features: [...selected.values()] });
  persist();
}

// ---------------------------------------------------------------- colour palette

const PALETTE = ['#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#00c7be', '#0a84ff',
                 '#5e5ce6', '#af52de', '#ff2d92', '#a2845e', '#8e8e93', '#1c1c1e'];
const RECENT_KEY = 'osm-picker-recent-colors';
let recent = [];
try { recent = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]'); } catch { /* ignore */ }

function rememberCustom(hex) {
  if (PALETTE.includes(hex)) return;
  recent = [hex, ...recent.filter(c => c !== hex)].slice(0, 6);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); } catch { /* ignore */ }
}

/**
 * A colour control: a round button showing the current colour, and a palette panel
 * (preset swatches, recently used custom colours, and a custom colour input).
 * Returns { dot, palette }; the caller decides where they go.
 */
function colorControl(getColor, setColor) {
  const dot = document.createElement('button');
  dot.className = 'dot';
  dot.title = 'Choose colour';
  const palette = document.createElement('div');
  palette.className = 'palette';
  palette.hidden = true;
  palette.onclick = ev => ev.stopPropagation();

  const swatch = hex => {
    const b = document.createElement('button');
    b.className = 'swatch' + (hex.toLowerCase() === getColor().toLowerCase() ? ' on' : '');
    b.style.background = hex;
    b.title = hex;
    b.onclick = () => { setColor(hex); render(); };
    return b;
  };
  const render = () => {
    dot.style.background = getColor();
    palette.replaceChildren(...PALETTE.map(swatch), ...recent.map(swatch));
    const custom = document.createElement('label');
    custom.className = 'swatch custom';
    custom.title = 'Custom colour…';
    custom.innerHTML = '<span>+</span><input type="color">';
    const input = custom.querySelector('input');
    input.value = getColor();
    input.oninput = () => { setColor(input.value); dot.style.background = input.value; };
    input.onchange = () => { rememberCustom(input.value); render(); };
    palette.append(custom);
  };
  dot.onclick = () => { palette.hidden = !palette.hidden; if (!palette.hidden) render(); };
  render();
  return { dot, palette };
}

function refreshSelection() {
  const features = [...selected.values()];
  pushSource();
  updatePageCounts();
  $('count').textContent = features.length ? `(${features.length})` : '';
  $('export').disabled = $('clear').disabled = $('apply-all').disabled = !features.length;

  const ul = $('selected');
  ul.replaceChildren();
  if (!features.length) { ul.innerHTML = '<li class="empty">Nothing selected</li>'; return; }
  for (const f of features) {
    const li = document.createElement('li');
    li.classList.add('sel-row');
    li.innerHTML = `<span class="ico"></span><span class="label"><span class="name"></span><span class="sub"></span></span><button class="x" title="Remove">×</button>
      <span class="style"><span class="dot-slot"></span>
        <label class="ctl" title="Opacity">Opacity<input type="range" class="hl-op" min="0.1" max="1" step="0.05"><span class="op-val"></span></label>
        <label class="ctl" title="Line width">Width<input type="range" class="hl-w" min="1" max="16" step="1"><span class="w-val"></span></label></span>`;
    setIcon(li.querySelector('.ico'), iconFor(f), f.properties.osm_type === 'route' ? null : f.properties);
    li.querySelector('.name').textContent = f.properties.name ?? f.properties.ref ?? f.id;
    li.querySelector('.sub').textContent = subLabel(f);
    li.querySelector('.x').onclick = ev => { ev.stopPropagation(); selected.delete(f.id); refreshSelection(); };

    const op = li.querySelector('.hl-op'), opVal = li.querySelector('.op-val');
    op.value = f.properties.hl_opacity;
    opVal.textContent = Math.round(op.value * 100) + '%';
    // Update the map only (no list rebuild) so dragging a slider keeps focus.
    const { dot, palette } = colorControl(() => f.properties.hl_color, hex => { f.properties.hl_color = hex; pushSource(); });
    li.querySelector('.dot-slot').replaceWith(dot);
    op.oninput = () => { f.properties.hl_opacity = Number(op.value); opVal.textContent = Math.round(op.value * 100) + '%'; pushSource(); };
    const wIn = li.querySelector('.hl-w'), wVal = li.querySelector('.w-val');
    wIn.value = f.properties.hl_width;
    wVal.textContent = wIn.value + 'px';
    wIn.oninput = () => { f.properties.hl_width = Number(wIn.value); wVal.textContent = wIn.value + 'px'; pushSource(); };
    li.querySelector('.style').onclick = ev => ev.stopPropagation();

    li.append(palette);
    li.onclick = () => zoomTo(f);
    ul.append(li);
  }
}

/** Secondary line for a selected item. Tolerant of imported features that lack our extra properties. */
function subLabel(f) {
  const p = f.properties;
  if (p.osm_type === 'street' && Array.isArray(p.way_ids)) return `street · ${p.way_ids.length} ways`;
  if (p.osm_type === 'route' && Number.isFinite(p.distance_m)) {
    return `route · ${(p.distance_m / 1000).toFixed(2)} km${p.profile ? ' · ' + p.profile : ''}`;
  }
  return String(f.id);
}

function iconFor(f) {
  const p = f.properties;
  if (p.osm_type === 'route') return 'fa-solid fa-route';
  if (p.osm_type === 'street') return iconOf(p.railway ? 'railways' : 'roads');
  return iconOf(categoryOfTags(p));
}

// Defaults for newly added highlights.
const defOp = $('def-opacity'), defOpVal = $('def-op-val');
defOp.value = DEFAULTS.opacity;
defOpVal.textContent = Math.round(DEFAULTS.opacity * 100) + '%';
const defW = $('def-width'), defWVal = $('def-w-val');
defW.value = DEFAULTS.width;
defWVal.textContent = DEFAULTS.width + 'px';
defW.oninput = () => { DEFAULTS.width = Number(defW.value); defWVal.textContent = defW.value + 'px'; };
defOp.oninput = () => { DEFAULTS.opacity = Number(defOp.value); defOpVal.textContent = Math.round(defOp.value * 100) + '%'; };
{
  const { dot, palette } = colorControl(() => DEFAULTS.color, hex => { DEFAULTS.color = hex; });
  $('def-color-slot').replaceWith(dot);
  $('def-palette-slot').append(palette);
}
$('apply-all').onclick = () => {
  for (const f of selected.values()) { f.properties.hl_color = DEFAULTS.color; f.properties.hl_opacity = DEFAULTS.opacity; f.properties.hl_width = DEFAULTS.width; }
  refreshSelection();
};

function zoomTo(f) {
  const b = new maplibregl.LngLatBounds();
  const walk = c => typeof c[0] === 'number' ? b.extend(c) : c.forEach(walk);
  walk(f.geometry.coordinates);
  if (b.isEmpty()) return; // e.g. a relation without usable geometry
  map.fitBounds(b, { padding: 80, maxZoom: 17 });
}

$('clear').onclick = () => { selected.clear(); refreshSelection(); };
$('export').onclick = () => {
  const blob = new Blob([JSON.stringify({ type: 'FeatureCollection', features: [...selected.values()] }, null, 2)],
    { type: 'application/geo+json' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${(activePage().name.replace(/[^\w\-]+/g, '-').replace(/^-+|-+$/g, '') || 'selection')}.geojson` });
  a.click();
  URL.revokeObjectURL(a.href);
};

// ---------------------------------------------------------------- route mode
let mode = 'pick';
let waypoints = []; // { marker }
let currentRoute = null; // { geometry, distance, duration, profile }
let routeSeq = 0; // drop stale responses

function setMode(m) {
  mode = m;
  $('mode-pick').classList.toggle('on', m === 'pick');
  $('mode-route').classList.toggle('on', m === 'route');
  $('hint-pick').hidden = m !== 'pick';
  $('route-controls').hidden = m !== 'route';
  map.getCanvas().style.cursor = m === 'route' ? 'copy' : 'crosshair';
}
$('mode-pick').onclick = () => setMode('pick');
$('mode-route').onclick = () => setMode('route');
$('profile').onchange = () => updateRoute();

function addWaypoint(lngLat) {
  const marker = new maplibregl.Marker({ draggable: true, color: '#0a84ff' }).setLngLat(lngLat).addTo(map);
  marker.on('dragend', updateRoute);
  marker.getElement().addEventListener('contextmenu', ev => { // right-click removes a waypoint
    ev.preventDefault();
    marker.remove();
    waypoints = waypoints.filter(w => w !== marker);
    updateRoute();
  });
  waypoints.push(marker);
  updateRoute();
}

function updateMarkerStyles() {
  waypoints.forEach((m, i) => {
    const color = i === 0 ? '#34c759' : i === waypoints.length - 1 && i > 0 ? '#ff3b30' : '#0a84ff';
    // MapLibre puts the marker colour on a <g fill=...> group of the SVG.
    m.getElement().querySelectorAll('svg g[fill]').forEach(g => {
      if (g.dataset.body === '1' || g.getAttribute('fill').toLowerCase() === '#0a84ff') {
        g.dataset.body = '1';
        g.setAttribute('fill', color);
      }
    });
  });
}

async function updateRoute() {
  updateMarkerStyles();
  const seq = ++routeSeq;
  currentRoute = null;
  $('route-add').disabled = true;
  map.getSource('preview')?.setData({ type: 'FeatureCollection', features: [] });
  if (waypoints.length < 2) { $('route-info').textContent = waypoints.length ? 'Click the end point…' : ''; return; }
  const profile = $('profile').value;
  $('route-info').textContent = 'Routing…';
  try {
    const r = await route(profile, waypoints.map(m => m.getLngLat().toArray()));
    if (seq !== routeSeq) return;
    currentRoute = { ...r, profile };
    map.getSource('preview').setData({ type: 'Feature', properties: {}, geometry: r.geometry });
    $('route-info').textContent = `${(r.distance / 1000).toFixed(2)} km · ${Math.round(r.duration / 60)} min (${profile})`;
    $('route-add').disabled = false;
  } catch (err) {
    if (seq !== routeSeq) return;
    $('route-info').textContent = `Routing: ${err.message}`;
  }
}

function resetRoute() {
  routeSeq++;
  waypoints.forEach(m => m.remove());
  waypoints = [];
  currentRoute = null;
  $('route-info').textContent = '';
  $('route-add').disabled = true;
  map.getSource('preview')?.setData({ type: 'FeatureCollection', features: [] });
}
$('route-reset').onclick = resetRoute;

$('route-add').onclick = () => {
  if (!currentRoute) return;
  const n = [...selected.keys()].filter(k => k.startsWith('route:')).length + 1;
  const id = `route:${Date.now()}`;
  addFeature({
    type: 'Feature', id,
    properties: {
      name: `Route ${n}`, osm_type: 'route', profile: currentRoute.profile,
      distance_m: Math.round(currentRoute.distance), duration_s: Math.round(currentRoute.duration),
      waypoints: waypoints.map(m => m.getLngLat().toArray()),
    },
    geometry: currentRoute.geometry,
  });
  setStatus(`Added Route ${n}`);
  resetRoute();
};

// ---------------------------------------------------------------- import

const MAX_IMPORT_BYTES = 20 * 1024 * 1024;
const MAX_IMPORT_FEATURES = 5000;
/** Turn any parsed GeoJSON value into a flat list of plain features (GeometryCollections are split up). */
function toFeatureList(json) {
  const out = [];
  const addGeometry = (g, props, id) => {
    if (g?.type === 'GeometryCollection' && Array.isArray(g.geometries)) {
      g.geometries.forEach((sub, i) => addGeometry(sub, props, id == null ? null : `${id}#${i}`));
    } else {
      out.push({ type: 'Feature', id, properties: props, geometry: g });
    }
  };
  const walk = v => {
    if (v?.type === 'FeatureCollection' && Array.isArray(v.features)) v.features.forEach(walk);
    else if (v?.type === 'Feature') addGeometry(v.geometry, v.properties, v.id);
    else if (v?.type in COORD_DEPTH || v?.type === 'GeometryCollection') addGeometry(v, null, null);
  };
  walk(json);
  return out;
}

/**
 * Import GeoJSON text into the selection (merging; features whose id is already selected are skipped).
 * Returns a human-readable summary.
 */
function importGeoJSON(text) {
  let json;
  try { json = JSON.parse(text); } catch { throw new Error('not valid JSON'); }
  const crs = json?.crs?.properties?.name;
  if (crs && !/CRS84|4326/i.test(crs)) throw new Error(`unsupported coordinate system (${crs}); GeoJSON must be WGS84`);

  const list = toFeatureList(json);
  if (!list.length) throw new Error('no GeoJSON features found');
  if (list.length > MAX_IMPORT_FEATURES) throw new Error(`too many features (${list.length}, max ${MAX_IMPORT_FEATURES})`);

  const stamp = Date.now();
  let added = 0, duplicates = 0, invalid = 0;
  const bounds = new maplibregl.LngLatBounds();
  const walkBounds = c => typeof c[0] === 'number' ? bounds.extend(c) : c.forEach(walkBounds);

  list.forEach((raw, i) => {
    const depth = COORD_DEPTH[raw.geometry?.type];
    if (depth === undefined || !validCoords(raw.geometry.coordinates, depth)) { invalid++; return; }

    const id = raw.id != null && raw.id !== '' ? String(raw.id) : `import:${stamp}:${i}`;
    if (selected.has(id)) { duplicates++; return; }

    const props = raw.properties && typeof raw.properties === 'object' && !Array.isArray(raw.properties) ? { ...raw.properties } : {};
    if (!(typeof props.hl_color === 'string' && /^#[0-9a-f]{6}$/i.test(props.hl_color))) delete props.hl_color;
    if (!(Number.isFinite(props.hl_opacity) && props.hl_opacity >= 0.1 && props.hl_opacity <= 1)) delete props.hl_opacity;
    if (!(Number.isFinite(props.hl_width) && props.hl_width >= 1 && props.hl_width <= 16)) delete props.hl_width;
    if (!props.name && !props.ref) props.name = `Imported ${added + 1}`;

    addFeature({ type: 'Feature', id, properties: props, geometry: raw.geometry }, false);
    walkBounds(raw.geometry.coordinates);
    added++;
  });

  refreshSelection();
  if (added && !bounds.isEmpty()) map.fitBounds(bounds, { padding: 80, maxZoom: 17 });
  const parts = [`Imported ${added} feature(s)`];
  if (duplicates) parts.push(`${duplicates} already selected`);
  if (invalid) parts.push(`${invalid} invalid skipped`);
  return { message: parts.join(' · '), added };
}

async function importFile(file) {
  if (!file) return;
  if (file.size > MAX_IMPORT_BYTES) { setStatus(`Import failed: file too large (max ${MAX_IMPORT_BYTES / 1048576} MB)`, true); return; }
  try {
    const { message, added } = importGeoJSON(await file.text());
    setStatus(message, !added);
  } catch (err) {
    setStatus(`Import failed: ${err.message}`, true);
  }
}

$('import').onclick = () => $('import-file').click();
$('import-file').onchange = ev => { importFile(ev.target.files[0]); ev.target.value = ''; };

// Drag & drop a file onto the map.
const mapEl = $('map');
['dragenter', 'dragover'].forEach(t => mapEl.addEventListener(t, ev => {
  if (![...(ev.dataTransfer?.types ?? [])].includes('Files')) return;
  ev.preventDefault();
  mapEl.classList.add('drop');
}));
['dragleave', 'drop'].forEach(t => mapEl.addEventListener(t, () => mapEl.classList.remove('drop')));
mapEl.addEventListener('drop', ev => {
  if (!ev.dataTransfer?.files?.length) return;
  ev.preventDefault();
  importFile(ev.dataTransfer.files[0]);
});

// ---------------------------------------------------------------- fair-use notice

const NOTICE_KEY = 'osm-picker-notice-v1';
const notice = $('notice');
notice.addEventListener('close', () => { try { localStorage.setItem(NOTICE_KEY, '1'); } catch { /* ignore */ } });
$('notice-ok').onclick = () => notice.close();
$('notice-open').onclick = () => notice.showModal();
let seen = false;
try { seen = !!localStorage.getItem(NOTICE_KEY); } catch { /* ignore */ }
if (!seen) notice.showModal();

// Render the restored page's selection list (the map layer is filled once the map has loaded).
refreshSelection();
