import maplibregl from 'https://esm.sh/maplibre-gl@5.6.0';
import { findCandidates, fetchGeometry, fetchStreet, CATEGORIES, categoryOfTags, iconOf } from './osm.js';
import { route } from './routing.js';
import { searchPlaces } from './search.js';
import { iconForTags, loadIcons } from './icons.js';
import { COORD_DEPTH, validCoords } from './geo.js';
import { openStore, featureKey } from './store.js';
import { composeImage } from './present.js';

const $ = id => document.getElementById(id);
const statusEl = $('status');
const setStatus = (msg, err = false) => { statusEl.textContent = msg; statusEl.className = err ? 'error' : ''; };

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

const store = await openStore();
if (!store) setStatus('Browser storage is unavailable, so your projects will not be saved. Export your work to keep it.', true);

/** Turn stored/legacy page records into live pages, dropping anything malformed. */
function buildPages(rawPages, featuresOf, active) {
  for (const raw of rawPages.slice(0, MAX_PAGES)) {
    const features = new Map();
    featuresOf(raw).forEach((f, i) => {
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
  activeId = pages.some(p => p.id === active) ? active : pages[0]?.id;
  return pages.length > 0;
}

/** What was last written, so a save only rewrites highlights that actually changed. */
const savedProps = new WeakMap();
let savedKeys = new Set();
let legacyPending = false; // pages came from the old localStorage format and must be written once

async function loadPages() {
  try {
    const st = await store?.load();
    if (st && Array.isArray(st.meta?.pages)) {
      const inOrder = raw => {
        const list = st.features.get(raw.id) ?? [], rank = new Map((raw.order ?? []).map((id, i) => [String(id), i]));
        return list.sort((a, b) => (rank.get(String(a.id)) ?? 1e9) - (rank.get(String(b.id)) ?? 1e9));
      };
      if (buildPages(st.meta.pages, inOrder, st.meta.active)) {
        for (const p of pages) for (const f of p.features.values()) savedProps.set(f, JSON.stringify(f.properties));
        savedKeys = new Set(pages.flatMap(p => [...p.features.keys()].map(id => featureKey(p.id, id))));
        return true;
      }
      pages = [];
    }
  } catch { pages = []; }
  // One-time migration from the old localStorage format.
  try {
    const data = JSON.parse(localStorage.getItem(PAGES_KEY) ?? 'null');
    if (data?.v === 1 && Array.isArray(data.pages) && data.pages.length && buildPages(data.pages, raw => (Array.isArray(raw.features) ? raw.features : []), data.active)) {
      legacyPending = true;
      return true;
    }
  } catch { pages = []; }
  return false;
}

if (!(await loadPages())) {
  pages = [{ id: newId(), name: 'Project 1', features: new Map(), view: null }];
  activeId = pages[0].id;
}
selected = activePage().features;

// ---------------------------------------------------------------- undo / redo
// Each page keeps its own history (not saved). A checkpoint snapshots the page's highlights *before* an edit; geometry
// is shared between snapshots (it never changes after creation), only the properties are copied.

const HISTORY_MAX = 50;
const snapshot = page => [...page.features.values()].map(f => ({ ...f, properties: { ...f.properties } }));

/** Call just before changing a page's highlights. Edits with the same `key` in quick succession (a slider drag, typing) share one step. */
function checkpoint(label, { key = null, page = activePage() } = {}) {
  const h = (page.history ??= { undo: [], redo: [], key: null, at: 0 });
  const now = performance.now();
  if (key && h.key === key && now - h.at < 1200) { h.at = now; return; }
  h.key = key;
  h.at = now;
  h.undo.push({ label, state: snapshot(page) });
  if (h.undo.length > HISTORY_MAX) h.undo.shift();
  h.redo.length = 0;
  if (page === activePage()) updateHistoryButtons();
}

function updateHistoryButtons() {
  const h = activePage().history;
  const undo = document.getElementById('undo'), redo = document.getElementById('redo');
  if (!undo) return;
  undo.disabled = !h?.undo.length;
  redo.disabled = !h?.redo.length;
  undo.title = h?.undo.length ? `Undo: ${h.undo.at(-1).label} (Ctrl/⌘+Z)` : 'Nothing to undo';
  redo.title = h?.redo.length ? `Redo: ${h.redo.at(-1).label} (Ctrl/⌘+Shift+Z)` : 'Nothing to redo';
}

function stepHistory(from, to, verb) {
  const page = activePage(), h = page.history;
  const entry = h?.[from].pop();
  if (!entry) return;
  h[to].push({ label: entry.label, state: snapshot(page) });
  h.key = null;
  page.features.clear();
  for (const f of entry.state) page.features.set(f.id, f);
  refreshSelection();
  setStatus(`${verb}: ${entry.label}`);
}
const undo = () => stepHistory('undo', 'redo', 'Undid');
const redo = () => stepHistory('redo', 'undo', 'Redid');

let saveTimer, saveWarned = false, saving = false, saveAgain = false;
function persist() { clearTimeout(saveTimer); saveTimer = setTimeout(persistNow, 400); }
async function persistNow() {
  clearTimeout(saveTimer);
  if (!store) return;
  if (saving) { saveAgain = true; return; }
  saving = true;
  try {
    const meta = { v: 2, active: activeId, pages: pages.map(p => ({ id: p.id, name: p.name, view: p.view, order: [...p.features.keys()] })) };
    const put = [], sigs = [], keys = new Set();
    for (const p of pages) {
      for (const f of p.features.values()) {
        const key = featureKey(p.id, f.id);
        keys.add(key);
        const sig = JSON.stringify(f.properties);
        if (savedProps.get(f) !== sig) { put.push([key, { pageId: p.id, feature: f }]); sigs.push([f, sig]); }
      }
    }
    const del = [...savedKeys].filter(k => !keys.has(k));
    await store.save(meta, put, del);
    for (const [f, sig] of sigs) savedProps.set(f, sig);
    savedKeys = keys;
    saveWarned = false;
    if (legacyPending) { legacyPending = false; try { localStorage.removeItem(PAGES_KEY); } catch { /* ignore */ } }
  } catch {
    if (!saveWarned) { saveWarned = true; setStatus('Could not save your projects in this browser (storage full?). Export your work to keep it.', true); }
  } finally {
    saving = false;
    if (saveAgain) { saveAgain = false; persist(); }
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
  resetRoute(); // an unfinished route or shape belongs to the page it was drawn on
  cancelDraw();
  hideHover();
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
    cancelDraw();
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
  // In-progress shape (drawn above the highlights).
  map.addSource('draw', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'draw-fill', type: 'fill', source: 'draw', filter: ['==', '$type', 'Polygon'],
    paint: { 'fill-color': '#0a84ff', 'fill-opacity': 0.15 } });
  map.addLayer({ id: 'draw-line', type: 'line', source: 'draw', filter: ['!=', '$type', 'Point'],
    paint: { 'line-color': '#0a84ff', 'line-width': 3, 'line-dasharray': [2, 1.5] },
    layout: { 'line-cap': 'round', 'line-join': 'round' } });
  map.addLayer({ id: 'draw-pt', type: 'circle', source: 'draw', filter: ['==', '$type', 'Point'],
    paint: { 'circle-radius': 5, 'circle-color': '#fff', 'circle-stroke-color': '#0a84ff', 'circle-stroke-width': 2 } });
  // Note labels (top-most so they stay readable over fills).
  map.addSource('notes', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'notes', type: 'symbol', source: 'notes',
    layout: {
      'text-field': ['get', 'text'], 'text-font': ['Noto Sans Bold'], 'text-size': 13, 'text-max-width': 12,
      'text-anchor': ['get', 'anchor'], 'text-offset': [0, -0.6],
      'text-allow-overlap': true, 'text-ignore-placement': true,
    },
    paint: { 'text-color': '#1c1c1e', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
  pushSource(); // show the restored page's highlights
});

map.getCanvas().style.cursor = 'crosshair';

let lastClick;
map.on('click', async e => {
  if (mode === 'route') return addWaypoint(e.lngLat);
  if (mode === 'draw') return drawClick(e);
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
  if (refresh) checkpoint(`Add ${feature.properties.name ?? 'highlight'}`, { page });
  page.features.set(feature.id, feature);
  if (page !== activePage()) { updatePageCounts(); persist(); return; }
  if (refresh) refreshSelection();
}

// Re-sending big geometry to the map costs time proportional to its size, so updates are spaced by how long the
// last one took (dragging a slider over a huge project skips intermediate frames instead of queueing them).
let pushTimer = null, lastPushCost = 0, lastPushEnd = 0;
const isShown = f => !f.properties.hl_hidden; // hidden highlights stay in the list and exports but are not drawn
function pushSelToMap() {
  if (pushTimer) return;
  const wait = Math.max(0, lastPushEnd + lastPushCost * 2 - performance.now());
  pushTimer = setTimeout(() => {
    pushTimer = null;
    const t = performance.now();
    map.getSource('sel')?.setData({ type: 'FeatureCollection', features: [...selected.values()].filter(isShown) });
    lastPushEnd = performance.now();
    lastPushCost = lastPushEnd - t;
  }, wait);
}

function pushSource() {
  pushSelToMap();
  map.getSource('notes')?.setData(notesCollection());
  hasHoverNotes = [...selected.values()].some(f => isShown(f) && f.properties.hl_note?.trim() && noteMode(f.properties) === 'hover');
  if (!hasHoverNotes) hideHover();
  persist();
}

// ---------------------------------------------------------------- annotations (notes)
// A note is free text stored in the feature's `hl_note` property (not `note`, which is a real OSM tag).
// It is listed in the row and — unless `hl_note_show` is false — drawn as a label on the map.

const NOTE_MAX = 500;
const NOTE_MODES = ['always', 'hover', 'hidden'];
/** How a note is shown: always as a map label, only in a popup on hover, or not on the map. (`hl_note_show:false` is the legacy "hidden".) */
const noteMode = p => (NOTE_MODES.includes(p.hl_note_mode) ? p.hl_note_mode : p.hl_note_show === false ? 'hidden' : 'always');
const noteOpen = new Set(); // ids of features whose note editor is open (survives list rebuilds)
const labelCache = new WeakMap();

function alongLine(coords) {
  const total = pathLength(coords);
  let walked = 0;
  for (let i = 1; i < coords.length; i++) {
    const seg = haversine(coords[i - 1], coords[i]);
    if (walked + seg >= total / 2 && seg > 0) {
      const t = (total / 2 - walked) / seg;
      return [coords[i - 1][0] + (coords[i][0] - coords[i - 1][0]) * t, coords[i - 1][1] + (coords[i][1] - coords[i - 1][1]) * t];
    }
    walked += seg;
  }
  return coords[0];
}

function ringCentroid(ring) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x1, y1] = ring[i], [x2, y2] = ring[i + 1], k = x1 * y2 - x2 * y1;
    a += k; cx += (x1 + x2) * k; cy += (y1 + y2) * k;
  }
  if (Math.abs(a) < 1e-12) return ring[0];
  return [cx / (3 * a), cy / (3 * a)];
}

/** Where a feature's note label goes: the point itself, the middle of a line, or a polygon's centroid. */
function labelPoint(f) {
  if (labelCache.has(f)) return labelCache.get(f);
  const g = f.geometry, c = g.coordinates;
  const longest = lines => lines.reduce((best, l) => (pathLength(l) > pathLength(best) ? l : best));
  const biggest = polys => polys.reduce((best, p) => (ringArea(p[0]) > ringArea(best[0]) ? p : best));
  const pt = g.type === 'Point' ? c
    : g.type === 'MultiPoint' ? c[0]
    : g.type === 'LineString' ? alongLine(c)
    : g.type === 'MultiLineString' ? alongLine(longest(c))
    : g.type === 'Polygon' ? ringCentroid(c[0])
    : g.type === 'MultiPolygon' ? ringCentroid(biggest(c)[0]) : null;
  labelCache.set(f, pt);
  return pt;
}

function notesCollection() {
  const features = [];
  for (const f of selected.values()) {
    const note = (f.properties.hl_note ?? '').trim();
    if (!note || !isShown(f) || noteMode(f.properties) !== 'always') continue;
    const pt = labelPoint(f);
    if (!pt) continue;
    const lines = note.split('\n'), first = lines[0];
    // Labels only wrap at spaces, so cap unbroken words (e.g. URLs) to keep them from spanning the map.
    const words = first.split(/\s+/).map(w => (w.length > 24 ? w.slice(0, 23) + '…' : w)).join(' ');
    const text = words.slice(0, 60) + (words.length > 60 || lines.length > 1 ? '…' : '');
    features.push({ type: 'Feature', properties: { text, anchor: f.geometry.type.endsWith('Point') ? 'bottom' : 'center' },
      geometry: { type: 'Point', coordinates: pt } });
  }
  return { type: 'FeatureCollection', features };
}

/** The note section of a selected row: an Add/Edit button, a preview, and an editor with a "Show on map" switch. */
function noteSection(f) {
  const wrap = document.createElement('div');
  wrap.className = 'note';
  wrap.onclick = ev => ev.stopPropagation();
  wrap.innerHTML = `<button class="note-btn"></button><div class="note-preview"></div>
    <div class="note-edit" hidden><textarea rows="3" maxlength="${NOTE_MAX}" placeholder="Add a note…" aria-label="Note"></textarea>
    <label class="note-show">Show
      <select aria-label="Note display">
        <option value="always">always on the map</option>
        <option value="hover">only on hover</option>
        <option value="hidden">not on the map</option>
      </select></label></div>`;
  const btn = wrap.querySelector('.note-btn'), preview = wrap.querySelector('.note-preview');
  const editor = wrap.querySelector('.note-edit'), ta = wrap.querySelector('textarea'), modeSel = wrap.querySelector('select');

  const sync = () => {
    const has = !!f.properties.hl_note;
    btn.innerHTML = `<i class="fa-regular fa-note-sticky"></i> ${has ? 'Edit note' : 'Add note'}`;
    preview.textContent = f.properties.hl_note ?? '';
    preview.hidden = !has || !editor.hidden;
  };
  editor.hidden = !noteOpen.has(f.id);
  ta.value = f.properties.hl_note ?? '';
  modeSel.value = noteMode(f.properties);
  sync();

  btn.onclick = () => {
    editor.hidden = !editor.hidden;
    if (editor.hidden) noteOpen.delete(f.id); else { noteOpen.add(f.id); ta.focus(); }
    sync();
  };
  // Update the map only (no list rebuild), so typing keeps focus.
  ta.oninput = () => {
    checkpoint('Edit note', { key: `note:${f.id}` });
    if (ta.value.trim()) f.properties.hl_note = ta.value; else delete f.properties.hl_note;
    sync();
    pushSource();
  };
  modeSel.onchange = () => { checkpoint('Change note display'); f.properties.hl_note_mode = modeSel.value; delete f.properties.hl_note_show; pushSource(); };
  return wrap;
}


// ---------------------------------------------------------------- hover notes
// Notes set to "only on hover" show in a popup (full text) while the pointer is over the highlight.

let hasHoverNotes = false;
let hoverPopup = null;
let hoverKey = null;

function hideHover() {
  hoverPopup?.remove();
  hoverPopup = null;
  hoverKey = null;
}

function updateHover(e) {
  if (!hasHoverNotes || !map.getLayer('sel-fill')) return hideHover();
  const r = 6; // forgiving hit area so thin lines are easy to hover
  const hits = map.queryRenderedFeatures([[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]],
    { layers: ['sel-point', 'sel-line', 'sel-fill'] })
    .filter(f => f.properties.hl_note?.trim() && noteMode(f.properties) === 'hover');
  if (!hits.length) return hideHover();

  const { hl_note: note, name } = hits[0].properties;
  const key = `${name}\n${note}`;
  if (!hoverPopup) hoverPopup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 14, maxWidth: '300px', className: 'hover-note' });
  if (key !== hoverKey) {
    hoverKey = key;
    const el = document.createElement('div');
    if (name) { const h = document.createElement('strong'); h.textContent = name; el.append(h); }
    const body = document.createElement('div');
    body.textContent = note; // textContent: notes are untrusted text, never markup
    el.append(body);
    hoverPopup.setDOMContent(el);
  }
  hoverPopup.setLngLat(e.lngLat);
  if (!hoverPopup.isOpen()) hoverPopup.addTo(map);
}

map.on('mousemove', updateHover);
map.getCanvas().addEventListener('mouseleave', hideHover);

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

const expanded = new Set(); // ids of rows whose properties are shown

// ---------------------------------------------------------------- ordering
// List order is also draw order: rows lower in the list are drawn on top of the ones above.

/** Move one highlight to a new place in the page's order. `ref`/`after` give the neighbour to drop next to. */
function reorder(id, ref, after) {
  if (id === ref) return;
  const before = [...selected.values()];
  const order = before.slice();
  const from = order.findIndex(f => f.id === id);
  if (from < 0) return;
  const [moving] = order.splice(from, 1);
  const at = order.findIndex(f => f.id === ref);
  if (at < 0) return;
  order.splice(at + (after ? 1 : 0), 0, moving);
  if (order.every((f, i) => f === before[i])) return; // dropped where it already was
  checkpoint(`Reorder ${moving.properties.name ?? 'highlight'}`);
  selected.clear();
  for (const f of order) selected.set(f.id, f);
  refreshSelection();
}

function moveBy(id, delta) {
  const order = [...selected.values()], i = order.findIndex(f => f.id === id), j = i + delta;
  if (i < 0 || j < 0 || j >= order.length) return;
  reorder(id, order[j].id, delta > 0);
}

let dragId = null;
/** Drag-and-drop reordering, started from the row's grip so sliders and text fields keep working. */
function wireReorder(li, f) {
  const grip = li.querySelector('.grip');
  grip.onmousedown = () => { li.draggable = true; };
  grip.onclick = ev => ev.stopPropagation();
  li.addEventListener('dragstart', ev => {
    if (!li.draggable) return;
    dragId = f.id;
    ev.dataTransfer.effectAllowed = 'move';
    ev.dataTransfer.setData('text/plain', String(f.id));
    li.classList.add('dragging');
  });
  li.addEventListener('dragend', () => {
    li.draggable = false; dragId = null;
    document.querySelectorAll('#selected .dragging, #selected .drop-before, #selected .drop-after').forEach(e => e.classList.remove('dragging', 'drop-before', 'drop-after'));
  });
  li.addEventListener('dragover', ev => {
    if (dragId == null) return;
    ev.preventDefault();
    const r = li.getBoundingClientRect(), after = ev.clientY > r.top + r.height / 2;
    li.classList.toggle('drop-after', after);
    li.classList.toggle('drop-before', !after);
  });
  li.addEventListener('dragleave', () => li.classList.remove('drop-before', 'drop-after'));
  li.addEventListener('drop', ev => {
    if (dragId == null) return;
    ev.preventDefault();
    reorder(dragId, f.id, li.classList.contains('drop-after'));
  });
}

/** One button hides everything, or shows everything again when nothing is visible. */
function updateVisibilityButton() {
  const all = [...selected.values()], btn = $('toggle-all');
  btn.disabled = !all.length;
  const anyShown = all.some(isShown);
  btn.firstElementChild.className = `fa-solid ${anyShown ? 'fa-eye-slash' : 'fa-eye'}`;
  btn.title = anyShown ? 'Hide all highlights on the map' : 'Show all highlights on the map';
}
$('toggle-all').onclick = () => {
  const all = [...selected.values()], hide = all.some(isShown);
  checkpoint(hide ? 'Hide all' : 'Show all');
  for (const f of all) { if (hide) f.properties.hl_hidden = true; else delete f.properties.hl_hidden; }
  refreshSelection();
};

function refreshSelection() {
  const features = [...selected.values()];
  pushSource();
  updatePageCounts();
  $('count').textContent = features.length ? `(${features.length})` : '';
  updateHistoryButtons();
  updateVisibilityButton();
  $('present-open').disabled = $('export').disabled = $('clear').disabled = $('apply-all').disabled = !features.length;

  const ul = $('selected');
  ul.replaceChildren();
  if (!features.length) { ul.innerHTML = '<li class="empty">Nothing selected</li>'; return; }
  for (const f of features) {
    const li = document.createElement('li');
    li.classList.add('sel-row');
    li.innerHTML = `<span class="grip" title="Drag to reorder (lower rows are drawn on top)" aria-hidden="true"><i class="fa-solid fa-grip-vertical"></i></span><span class="ico"></span><span class="label"><span class="name"></span><span class="sub"></span></span><button class="eye" aria-label="Toggle visibility"><i class="fa-solid"></i></button><button class="x" title="Remove">×</button>
      <div class="details"><span class="style"><span class="dot-slot"></span>
        <label class="ctl" title="Opacity">Opacity<input type="range" class="hl-op" min="0.1" max="1" step="0.05"><span class="op-val"></span></label>
        <label class="ctl" title="Line width">Width<input type="range" class="hl-w" min="1" max="16" step="1"><span class="w-val"></span></label></span></div>`;
    li.style.setProperty('--hl', f.properties.hl_color ?? DEFAULTS.color); // tints the row's icon
    setIcon(li.querySelector('.ico'), iconFor(f), ['route', 'shape'].includes(f.properties.osm_type) ? null : f.properties);
    li.querySelector('.name').textContent = f.properties.name ?? f.properties.ref ?? f.id;
    li.querySelector('.sub').textContent = subLabel(f);
    const shown = isShown(f);
    li.classList.toggle('hidden', !shown);
    const eye = li.querySelector('.eye');
    eye.title = shown ? 'Hide on the map' : 'Show on the map';
    eye.setAttribute('aria-pressed', !shown);
    eye.firstElementChild.classList.add(shown ? 'fa-eye' : 'fa-eye-slash');
    eye.onclick = ev => { ev.stopPropagation(); checkpoint(`${shown ? 'Hide' : 'Show'} ${f.properties.name ?? 'highlight'}`); if (shown) f.properties.hl_hidden = true; else delete f.properties.hl_hidden; refreshSelection(); };
    wireReorder(li, f);
    li.querySelector('.x').onclick = ev => { ev.stopPropagation(); checkpoint(`Remove ${f.properties.name ?? 'highlight'}`); selected.delete(f.id); refreshSelection(); };

    const op = li.querySelector('.hl-op'), opVal = li.querySelector('.op-val');
    op.value = f.properties.hl_opacity;
    opVal.textContent = Math.round(op.value * 100) + '%';
    // Update the map only (no list rebuild) so dragging a slider keeps focus.
    const { dot, palette } = colorControl(() => f.properties.hl_color, hex => { checkpoint('Change colour', { key: `col:${f.id}` }); f.properties.hl_color = hex; li.style.setProperty('--hl', hex); pushSource(); });
    li.querySelector('.dot-slot').replaceWith(dot);
    op.oninput = () => { checkpoint('Change opacity', { key: `op:${f.id}` }); f.properties.hl_opacity = Number(op.value); opVal.textContent = Math.round(op.value * 100) + '%'; pushSource(); };
    const wIn = li.querySelector('.hl-w'), wVal = li.querySelector('.w-val');
    wIn.value = f.properties.hl_width;
    wVal.textContent = wIn.value + 'px';
    wIn.oninput = () => { checkpoint('Change width', { key: `w:${f.id}` }); f.properties.hl_width = Number(wIn.value); wVal.textContent = wIn.value + 'px'; pushSource(); };
    li.querySelector('.style').onclick = ev => ev.stopPropagation();

    const details = li.querySelector('.details');
    const mv = document.createElement('div');
    mv.className = 'move';
    mv.innerHTML = '<button class="up" title="Move up (drawn further back)"><i class="fa-solid fa-arrow-up"></i> Up</button><button class="down" title="Move down (drawn on top)"><i class="fa-solid fa-arrow-down"></i> Down</button>';
    mv.querySelector('.up').onclick = () => moveBy(f.id, -1);
    mv.querySelector('.down').onclick = () => moveBy(f.id, 1);
    details.append(palette, noteSection(f), mv);
    details.onclick = ev => ev.stopPropagation(); // clicks inside the properties must not collapse the row
    // Properties stay collapsed until the row is clicked.
    const open = expanded.has(f.id);
    li.classList.toggle('open', open);
    li.setAttribute('aria-expanded', open);
    li.onclick = () => {
      const now = li.classList.toggle('open');
      li.setAttribute('aria-expanded', now);
      if (now) expanded.add(f.id); else expanded.delete(f.id);
      if (now) zoomTo(f);
    };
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
  if (p.osm_type === 'shape') {
    const bits = [p.shape];
    if (Number.isFinite(p.radius_m)) bits.push('r ' + fmtLen(p.radius_m));
    else if (Number.isFinite(p.length_m)) bits.push(fmtLen(p.length_m));
    if (Number.isFinite(p.area_m2)) bits.push(fmtArea(p.area_m2));
    return bits.join(' · ');
  }
  return String(f.id);
}

function iconFor(f) {
  const p = f.properties;
  if (p.osm_type === 'route') return 'fa-solid fa-route';
  if (p.osm_type === 'shape') return SHAPE_ICONS[p.shape] ?? 'fa-solid fa-shapes';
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
  checkpoint('Apply style to all');
  for (const f of selected.values()) { f.properties.hl_color = DEFAULTS.color; f.properties.hl_opacity = DEFAULTS.opacity; f.properties.hl_width = DEFAULTS.width; }
  refreshSelection();
};

// ---------------------------------------------------------------- place search
const searchForm = $('search'), searchQ = $('search-q'), searchList = $('search-results');
let searchMarker = null;

function clearSearch() {
  searchList.replaceChildren();
  searchList.hidden = true;
  searchMarker?.remove();
  searchMarker = null;
}

function goTo(r) {
  searchMarker?.remove();
  searchMarker = new maplibregl.Marker({ color: '#0a84ff' }).setLngLat([r.lon, r.lat]).addTo(map);
  if (r.bbox && (r.bbox[0] !== r.bbox[2] || r.bbox[1] !== r.bbox[3])) map.fitBounds([[r.bbox[0], r.bbox[1]], [r.bbox[2], r.bbox[3]]], { padding: 60, maxZoom: 17 });
  else map.flyTo({ center: [r.lon, r.lat], zoom: Math.max(map.getZoom(), 16) });
}

function renderSearch(results, q) {
  searchList.replaceChildren();
  searchList.hidden = false;
  if (!results.length) { searchList.innerHTML = '<li class="empty"></li>'; searchList.firstChild.textContent = `No places found for “${q}”`; return; }
  for (const r of results) {
    const li = document.createElement('li');
    li.innerHTML = '<span class="label"><span class="name"></span><span class="sub"></span></span>';
    li.querySelector('.name').textContent = r.name;
    li.querySelector('.sub').textContent = [r.kind, r.detail].filter(Boolean).join(' · ');
    li.title = 'Show on the map';
    li.onclick = () => goTo(r);
    if (r.type) {
      const add = document.createElement('button');
      add.className = 'add'; add.title = 'Add as highlight'; add.setAttribute('aria-label', `Highlight ${r.name}`);
      add.innerHTML = '<i class="fa-solid fa-plus"></i>';
      add.onclick = ev => { ev.stopPropagation(); goTo(r); select({ type: r.type, id: r.id, name: r.name }); };
      li.append(add);
    }
    searchList.append(li);
  }
}

searchForm.onsubmit = async ev => {
  ev.preventDefault();
  const q = searchQ.value.trim();
  if (!q) return clearSearch();
  const go = $('search-go');
  go.disabled = true;
  setStatus(`Searching for “${q}”…`);
  try {
    const b = map.getBounds();
    const results = await searchPlaces(q, [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
    renderSearch(results, q);
    setStatus(results.length ? '' : `No places found for “${q}”`);
    if (results.length === 1) goTo(results[0]);
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    go.disabled = false;
  }
};
searchQ.addEventListener('keydown', ev => { if (ev.key === 'Escape') { searchQ.value = ''; clearSearch(); } });
searchQ.addEventListener('search', () => { if (!searchQ.value) clearSearch(); }); // the field's own ✕ button

function zoomTo(f) {
  const b = new maplibregl.LngLatBounds();
  const walk = c => typeof c[0] === 'number' ? b.extend(c) : c.forEach(walk);
  walk(f.geometry.coordinates);
  if (b.isEmpty()) return; // e.g. a relation without usable geometry
  map.fitBounds(b, { padding: 80, maxZoom: 17 });
}

$('clear').onclick = () => { checkpoint('Clear all'); selected.clear(); refreshSelection(); };
const safeName = (name, fallback) => name.replace(/[^\w\-]+/g, '-').replace(/^-+|-+$/g, '') || fallback;
function download(blob, filename) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

// ---------------------------------------------------------------- image / print
const presentDlg = $('present');
let presentMap = null, presentCanvas = null, presentUrl = null;

function legendItems(withNotes) {
  return [...selected.values()].filter(isShown).map(f => { // hidden highlights are not on the map, so not in the legend
    const p = f.properties, t = f.geometry.type;
    const note = (p.hl_note ?? '').trim();
    return {
      name: p.name ?? p.ref ?? 'Unnamed',
      note: withNotes && note && noteMode(p) !== 'hidden' ? note : '',
      color: p.hl_color ?? DEFAULTS.color, opacity: p.hl_opacity ?? DEFAULTS.opacity,
      kind: t.includes('Polygon') ? 'area' : t.includes('Line') ? 'line' : 'point',
    };
  });
}

/** Copy the map's current frame. WebGL clears its buffer after each frame, so copy inside the render event. */
async function captureMap() {
  if (!map.loaded()) await new Promise(r => map.once('idle', r));
  return new Promise(resolve => {
    map.once('render', () => {
      const c = document.createElement('canvas');
      c.width = map.getCanvas().width; c.height = map.getCanvas().height;
      c.getContext('2d').drawImage(map.getCanvas(), 0, 0);
      resolve({ canvas: c, scale: c.width / map.getContainer().clientWidth });
    });
    map.triggerRepaint();
  });
}

let presentSeq = 0;
function renderPresent() {
  if (!presentMap) return;
  const seq = ++presentSeq; // PNG encoding is async: ignore results of superseded renders
  const canvas = presentCanvas = composeImage({
    map: presentMap.canvas, scale: presentMap.scale, title: $('present-heading').value.trim(),
    items: legendItems($('present-notes').checked), legend: $('present-legend').checked,
    date: new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }),
  });
  canvas.toBlob(b => {
    if (!b || seq !== presentSeq) return;
    if (presentUrl) URL.revokeObjectURL(presentUrl);
    presentUrl = URL.createObjectURL(b);
    $('present-img').src = presentUrl;
    $('present-status').textContent = `${canvas.width} × ${canvas.height} px · shows the map as currently framed`;
    $('present-png').disabled = $('present-print').disabled = false;
  }, 'image/png');
}

$('present-open').onclick = async () => {
  $('present-heading').value = activePage().name;
  $('present-status').textContent = 'Preparing…';
  $('present-png').disabled = $('present-print').disabled = true;
  presentDlg.showModal();
  presentMap = await captureMap();
  renderPresent();
};
for (const id of ['present-legend', 'present-notes']) $(id).onchange = renderPresent;
$('present-notes').disabled = false;
$('present-legend').addEventListener('change', () => { $('present-notes').disabled = !$('present-legend').checked; });
let presentTimer;
$('present-heading').oninput = () => { clearTimeout(presentTimer); presentTimer = setTimeout(renderPresent, 250); };
$('present-close').onclick = () => presentDlg.close();
presentDlg.addEventListener('close', () => { presentMap = presentCanvas = null; $('present-img').removeAttribute('src'); if (presentUrl) { URL.revokeObjectURL(presentUrl); presentUrl = null; } });
$('present-png').onclick = () => presentCanvas?.toBlob(b => b && download(b, `${safeName($('present-heading').value || activePage().name, 'map')}.png`), 'image/png');
$('present-print').onclick = () => {
  if (!presentUrl) return;
  const landscape = presentCanvas.width > presentCanvas.height;
  const f = document.createElement('iframe');
  f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  f.srcdoc = `<!doctype html><style>@page{size:${landscape ? 'landscape' : 'portrait'};margin:8mm}html,body{margin:0}img{display:block;max-width:100%;max-height:100vh;margin:0 auto}</style><img src="${presentUrl}">`;
  f.onload = () => {
    f.contentDocument.title = $('present-heading').value || activePage().name;
    const img = f.contentDocument.images[0];
    const go = () => { f.contentWindow.focus(); f.contentWindow.print(); };
    img.complete ? go() : (img.onload = go);
    setTimeout(() => f.remove(), 120_000);
  };
  document.body.append(f);
};

// Written feature by feature, so a huge page never has to exist as one giant string.
$('export').onclick = () => {
  const parts = ['{"type":"FeatureCollection","features":[\n'];
  let first = true;
  for (const f of selected.values()) { parts.push((first ? '' : ',\n') + JSON.stringify(f)); first = false; }
  parts.push('\n]}');
  download(new Blob(parts, { type: 'application/geo+json' }), `${safeName(activePage().name, 'selection')}.geojson`);
};

/** Save every page (names, views, highlights, notes) as one gzip-compressed JSON project file. */
let saving_project = false;
$('save-project').onclick = async () => {
  if (saving_project) return;
  if (typeof CompressionStream === 'undefined') { setStatus('This browser cannot compress files; use Export GeoJSON per page instead.', true); return; }
  saving_project = true;
  $('save-project').disabled = true;
  try {
    activePage().view = currentView();
    const enc = new TextEncoder();
    let lastYield = performance.now();
    async function* chunks() {
      yield `{"format":"osm-picker-project","version":1,"active":${pages.findIndex(p => p.id === activeId)},"pages":[`;
      let pi = 0;
      for (const p of pages) {
        setStatus(`Compressing page ${++pi} of ${pages.length}…`);
        yield `${pi > 1 ? ',' : ''}\n{"name":${JSON.stringify(p.name)},"view":${JSON.stringify(p.view)},"features":[`;
        let first = true;
        for (const f of p.features.values()) {
          yield (first ? '\n' : ',\n') + JSON.stringify(f);
          first = false;
          if (performance.now() - lastYield > 30) { await new Promise(r => setTimeout(r, 0)); lastYield = performance.now(); } // stay responsive
        }
        yield '\n]}';
      }
      yield '\n]}';
    }
    const it = chunks();
    const source = new ReadableStream({
      async pull(controller) {
        const { value, done } = await it.next();
        if (done) controller.close(); else controller.enqueue(enc.encode(value));
      },
    });
    const blob = await new Response(source.pipeThrough(new CompressionStream('gzip'))).blob();
    download(blob, `osm-picker-${new Date().toISOString().slice(0, 10)}.json.gz`);
    setStatus(`Saved project: ${pages.length} page(s), ${(blob.size / 1048576).toFixed(1)} MB compressed.`);
  } catch (err) {
    setStatus(`Could not save the project: ${err.message}`, true);
  } finally {
    saving_project = false;
    $('save-project').disabled = false;
  }
};

// ---------------------------------------------------------------- route mode
let mode = 'pick';
let waypoints = []; // { marker }
let currentRoute = null; // { geometry, distance, duration, profile }
let routeSeq = 0; // drop stale responses

function setMode(m) {
  if (mode === 'draw' && m !== 'draw') { cancelDraw(); map.doubleClickZoom.enable(); }
  if (m === 'draw' && mode !== 'draw') { map.doubleClickZoom.disable(); updateDraw(); }
  mode = m;
  for (const k of ['pick', 'route', 'draw']) $('mode-' + k).classList.toggle('on', m === k);
  $('hint-pick').hidden = m !== 'pick';
  $('route-controls').hidden = m !== 'route';
  $('draw-controls').hidden = m !== 'draw';
  map.getCanvas().style.cursor = m === 'route' ? 'copy' : 'crosshair';
}
$('mode-pick').onclick = () => setMode('pick');
$('mode-route').onclick = () => setMode('route');
$('mode-draw').onclick = () => setMode('draw');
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

// ---------------------------------------------------------------- draw mode (rectangle, circle, line, polygon)

const EARTH_R = 6371008.8;
const rad = d => d * Math.PI / 180;
const deg = r => r * 180 / Math.PI;
const SHAPE_ICONS = {
  rectangle: 'fa-regular fa-square', circle: 'fa-regular fa-circle',
  line: 'fa-solid fa-bezier-curve', polygon: 'fa-solid fa-draw-polygon',
};
const SHAPE_LABEL = { rectangle: 'Rectangle', circle: 'Circle', line: 'Line', polygon: 'Polygon' };
const TOOL_HINT = {
  rectangle: 'Click one corner, then click the opposite corner.',
  circle: 'Click the centre, then click again to set the radius.',
  line: 'Click to add points. Double-click or Enter to finish · Backspace undoes the last point.',
  polygon: 'Click to add corners. Double-click or Enter to close the shape · Backspace undoes the last point.',
};

const fmtLen = m => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`);
const fmtArea = m2 => (m2 < 1e6 ? `${Math.round(m2).toLocaleString('en')} m²` : `${(m2 / 1e6).toFixed(2)} km²`);

function haversine(a, b) {
  const dLat = rad(b[1] - a[1]), dLon = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.sqrt(h));
}

/** Point `dist` metres from `c` along `bearing` (radians clockwise from north). */
function destination(c, dist, bearing) {
  const d = dist / EARTH_R, lat1 = rad(c[1]), lon1 = rad(c[0]);
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(bearing));
  const lon2 = lon1 + Math.atan2(Math.sin(bearing) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return [((deg(lon2) + 540) % 360) - 180, deg(lat2)];
}

function circleRing(center, radiusM, steps = 72) {
  const ring = [];
  for (let i = 0; i < steps; i++) ring.push(destination(center, radiusM, (2 * Math.PI * i) / steps));
  ring.push(ring[0]);
  return ring;
}

function rectRing(a, b) {
  const [x1, x2] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
  const [y1, y2] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  return [[x1, y1], [x2, y1], [x2, y2], [x1, y2], [x1, y1]];
}

const pathLength = pts => pts.slice(1).reduce((sum, p, i) => sum + haversine(pts[i], p), 0);

/** Polygon area in m² (local equirectangular projection — accurate for city-scale shapes). */
function ringArea(ring) {
  const lat0 = ring.reduce((s, p) => s + p[1], 0) / ring.length;
  const k = Math.cos(rad(lat0));
  const xy = ring.map(p => [rad(p[0]) * EARTH_R * k, rad(p[1]) * EARTH_R]);
  let a = 0;
  for (let i = 0; i < xy.length; i++) { const [x1, y1] = xy[i], [x2, y2] = xy[(i + 1) % xy.length]; a += x1 * y2 - x2 * y1; }
  return Math.abs(a) / 2;
}

let tool = 'rectangle';
/** In-progress shape: { pts: [lng, lat][], cursor: [lng, lat] | null } or null. */
let draw = null;

const isPath = () => tool === 'line' || tool === 'polygon';

function setTool(t) {
  cancelDraw();
  tool = t;
  document.querySelectorAll('.tool').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
  $('draw-hint').textContent = TOOL_HINT[t];
  updateDraw();
}
document.querySelectorAll('.tool').forEach(b => { b.onclick = () => setTool(b.dataset.tool); });
$('draw-hint').textContent = TOOL_HINT[tool];

function cancelDraw() {
  draw = null;
  updateDraw();
}

function drawClick(e) {
  const p = [e.lngLat.lng, e.lngLat.lat];
  if (!draw) draw = { pts: [], cursor: null };
  if (tool === 'rectangle' || tool === 'circle') {
    if (!draw.pts.length) draw.pts = [p];
    else return tool === 'rectangle' ? finishRectangle(draw.pts[0], p) : finishCircle(draw.pts[0], p);
  } else {
    draw.pts.push(p);
  }
  draw.cursor = p;
  updateDraw();
}

map.on('mousemove', e => {
  if (mode !== 'draw' || !draw?.pts.length) return;
  draw.cursor = [e.lngLat.lng, e.lngLat.lat];
  updateDraw();
});

map.on('dblclick', e => {
  if (mode !== 'draw' || !isPath()) return;
  e.preventDefault();
  finishPath();
});

document.addEventListener('keydown', ev => {
  if (mode !== 'draw' || ev.target.closest?.('input, textarea, select, dialog[open]')) return;
  if (ev.key === 'Escape') cancelDraw();
  else if (ev.key === 'Enter') finishPath();
  else if (ev.key === 'Backspace' && draw) {
    ev.preventDefault();
    draw.pts.pop();
    if (!draw.pts.length) draw = null;
    updateDraw();
  }
});

$('draw-finish').onclick = finishPath;
$('draw-cancel').onclick = cancelDraw;

/** Remove consecutive duplicates (a double-click fires two clicks at the same spot). */
const dedupe = pts => pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);

function finishPath() {
  if (!draw || !isPath()) return;
  const pts = dedupe(draw.pts);
  const need = tool === 'line' ? 2 : 3;
  if (pts.length < need) { setStatus(`A ${tool} needs at least ${need} points.`, true); return; }
  if (tool === 'line') {
    commitShape('line', { type: 'LineString', coordinates: pts }, { length_m: Math.round(pathLength(pts)) });
  } else {
    const ring = [...pts, pts[0]];
    commitShape('polygon', { type: 'Polygon', coordinates: [ring] }, { area_m2: Math.round(ringArea(ring)) });
  }
}

function finishRectangle(a, b) {
  if (a[0] === b[0] || a[1] === b[1]) { setStatus('Rectangle has no size — click a different corner.', true); return; }
  const ring = rectRing(a, b);
  commitShape('rectangle', { type: 'Polygon', coordinates: [ring] }, { area_m2: Math.round(ringArea(ring)) });
}

function finishCircle(center, edge) {
  const r = haversine(center, edge);
  if (r < 1) { setStatus('Circle radius is too small — click further from the centre.', true); return; }
  commitShape('circle', { type: 'Polygon', coordinates: [circleRing(center, r)] },
    { center, radius_m: Math.round(r * 10) / 10, area_m2: Math.round(Math.PI * r * r) });
}

function commitShape(kind, geometry, props) {
  const n = [...selected.values()].filter(f => f.properties.shape === kind).length + 1;
  const name = `${SHAPE_LABEL[kind]} ${n}`;
  const id = `shape:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  draw = null;
  updateDraw();
  addFeature({ type: 'Feature', id, properties: { name, osm_type: 'shape', shape: kind, ...props }, geometry });
  setStatus(`Added ${name}`);
}

/** Refresh the in-progress preview, the measurement readout and the button states. */
function updateDraw() {
  const feats = [];
  let info = '';
  if (draw?.pts.length) {
    const { pts, cursor } = draw;
    const end = cursor ?? pts.at(-1);
    if (tool === 'rectangle') {
      if (end[0] !== pts[0][0] && end[1] !== pts[0][1]) {
        const ring = rectRing(pts[0], end);
        feats.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } });
        const w = haversine(ring[0], ring[1]), h = haversine(ring[0], ring[3]);
        info = `${fmtLen(w)} × ${fmtLen(h)} · ${fmtArea(ringArea(ring))}`;
      }
    } else if (tool === 'circle') {
      const r = haversine(pts[0], end);
      if (r >= 1) {
        feats.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [circleRing(pts[0], r)] } });
        info = `Radius ${fmtLen(r)} · ${fmtArea(Math.PI * r * r)}`;
      }
      feats.push({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: pts[0] } });
    } else {
      const path = [...dedupe(pts), ...(cursor ? [cursor] : [])];
      if (path.length >= 2) {
        const asPolygon = tool === 'polygon' && path.length >= 3;
        feats.push({ type: 'Feature', properties: {}, geometry: asPolygon
          ? { type: 'Polygon', coordinates: [[...path, path[0]]] }
          : { type: 'LineString', coordinates: path } });
        info = tool === 'line' ? `${dedupe(pts).length} point(s) · ${fmtLen(pathLength(path))}`
          : asPolygon ? `${dedupe(pts).length} corner(s) · ${fmtArea(ringArea(path))}` : `${dedupe(pts).length} corner(s)`;
      }
      for (const p of dedupe(pts)) feats.push({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: p } });
    }
  }
  map.getSource('draw')?.setData({ type: 'FeatureCollection', features: feats });
  $('draw-info').textContent = info;
  $('draw-cancel').disabled = !draw;
  $('draw-finish').disabled = !(draw && isPath() && dedupe(draw.pts).length >= (tool === 'line' ? 2 : 3));
  $('draw-finish').hidden = !isPath();
}

// ---------------------------------------------------------------- import

// Parsing runs in a Web Worker (src/import-worker.js) so large files don't freeze the page.
const MAX_IMPORT_BYTES = 500 * 1024 * 1024; // browsers cannot parse much more than this as one JSON string
let importing = false;

/** Copy of imported properties with our own hl_* keys validated (untrusted input). */
function cleanProps(raw, fallbackName) {
  const props = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
  if (!(typeof props.hl_color === 'string' && /^#[0-9a-f]{6}$/i.test(props.hl_color))) delete props.hl_color;
  if (!(Number.isFinite(props.hl_opacity) && props.hl_opacity >= 0.1 && props.hl_opacity <= 1)) delete props.hl_opacity;
  if (!(Number.isFinite(props.hl_width) && props.hl_width >= 1 && props.hl_width <= 16)) delete props.hl_width;
  if (typeof props.hl_note !== 'string' || !props.hl_note.trim()) delete props.hl_note;
  else props.hl_note = props.hl_note.slice(0, NOTE_MAX);
  if (typeof props.hl_note_show !== 'boolean') delete props.hl_note_show;
  if (!NOTE_MODES.includes(props.hl_note_mode)) delete props.hl_note_mode;
  if (props.hl_hidden !== true) delete props.hl_hidden;
  if (!props.name && !props.ref) props.name = fallbackName;
  return props;
}

/** Add features the worker has already validated to the active page. Returns a human-readable summary. */
function applyImport({ features, invalid, bbox }) {
  checkpoint('Import');
  const stamp = Date.now();
  let added = 0, duplicates = 0;
  features.forEach((raw, i) => {
    const id = raw.id != null && raw.id !== '' ? String(raw.id) : `import:${stamp}:${i}`;
    if (selected.has(id)) { duplicates++; return; }

    const props = cleanProps(raw.properties, `Imported ${added + 1}`);

    addFeature({ type: 'Feature', id, properties: props, geometry: raw.geometry }, false);
    added++;
  });

  refreshSelection();
  if (added && bbox.every(Number.isFinite)) map.fitBounds([[bbox[0], bbox[1]], [bbox[2], bbox[3]]], { padding: 80, maxZoom: 17 });
  const parts = [`Imported ${added} feature(s)`];
  if (duplicates) parts.push(`${duplicates} already selected`);
  if (invalid) parts.push(`${invalid} invalid skipped`);
  return { message: parts.join(' · '), added };
}

/** Add every page of a saved project as NEW pages (existing pages are never touched). */
function applyProject({ pages: incoming, active }) {
  const room = MAX_PAGES - pages.length;
  if (room <= 0) throw new Error(`already at the maximum of ${MAX_PAGES} pages`);
  const take = incoming.slice(0, room);
  const created = [];
  for (const raw of take) {
    let name = String(raw.name ?? 'Imported').slice(0, 40) || 'Imported';
    for (let n = 2; pages.some(p => p.name === name); n++) name = `${String(raw.name ?? 'Imported').slice(0, 34)} (${n})`;
    const v = raw.view;
    const view = Array.isArray(v?.center) && v.center.every(Number.isFinite) && Number.isFinite(v.zoom) ? { center: v.center, zoom: v.zoom } : null;
    const features = new Map();
    raw.features.forEach((f, i) => {
      let id = f.id != null && f.id !== '' ? String(f.id) : `import:${i}`;
      while (features.has(id)) id += '*';
      const props = cleanProps(f.properties, `Imported ${i + 1}`);
      props.hl_color ??= DEFAULTS.color; props.hl_opacity ??= DEFAULTS.opacity; props.hl_width ??= DEFAULTS.width;
      features.set(id, { type: 'Feature', id, properties: props, geometry: f.geometry });
    });
    const page = { id: newId(), name, features, view };
    pages.push(page);
    created.push(page);
  }
  const target = created[Math.min(Math.max(active, 0), created.length - 1)];
  switchTo(target.id);
  renderPages();
  persist();
  const skipped = incoming.length - take.length;
  const total = created.reduce((n, p) => n + p.features.size, 0);
  return { message: `Imported ${created.length} page(s) · ${total} feature(s)${skipped ? ` · ${skipped} page(s) skipped (page limit)` : ''}`, added: total };
}

function parseInWorker(file) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./import-worker.js', import.meta.url), { type: 'module' });
    const done = fn => v => { worker.terminate(); fn(v); };
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') setStatus(data.text);
      else if (data.type === 'done') done(resolve)(data);
      else done(reject)(new Error(data.message));
    };
    worker.onerror = ev => done(reject)(new Error(ev.message || 'could not read the file'));
    worker.postMessage(file);
  });
}

async function importFile(file) {
  if (!file) return;
  if (importing) { setStatus('An import is already running.', true); return; }
  if (file.size > MAX_IMPORT_BYTES) { setStatus(`Import failed: file too large (max ${MAX_IMPORT_BYTES / 1048576} MB)`, true); return; }
  importing = true;
  $('import').disabled = true;
  const page = activePage();
  try {
    const result = await parseInWorker(file);
    if (!result.project && page !== activePage()) throw new Error('you switched pages while the file was loading; please import again');
    setStatus('Adding to the map…');
    await new Promise(r => setTimeout(r, 0)); // let the status paint before the heavy synchronous part
    const { message, added } = result.project ? applyProject(result.project) : applyImport(result);
    setStatus(message, !added);
  } catch (err) {
    setStatus(`Import failed: ${err.message}`, true);
  } finally {
    importing = false;
    $('import').disabled = false;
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

$('undo').onclick = undo;
$('redo').onclick = redo;
document.addEventListener('keydown', ev => {
  if (!(ev.metaKey || ev.ctrlKey) || ev.altKey || ev.target.closest?.('input, textarea, select, dialog[open]')) return; // text fields keep their own undo
  const k = ev.key.toLowerCase();
  if (k === 'z' && !ev.shiftKey) { ev.preventDefault(); undo(); }
  else if ((k === 'z' && ev.shiftKey) || k === 'y') { ev.preventDefault(); redo(); }
});
