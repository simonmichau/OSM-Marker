// Tag -> icon lookup.
// iD's open tagging schema maps OSM tags (amenity=restaurant, shop=clothes, ...) to icon names such as
// "maki-restaurant" or "temaki-beauty_salon". We load that mapping once and fetch the SVGs from jsDelivr.
// Licences: iD tagging schema ISC; Maki CC0; Temaki CC0; Font Awesome Free icons CC BY 4.0.

const PRESETS_URL = 'https://cdn.jsdelivr.net/npm/@openstreetmap/id-tagging-schema@6.19.2/dist/presets.min.json';

const SVG_URL = {
  maki: n => `https://cdn.jsdelivr.net/npm/@mapbox/maki@8.0.1/icons/${n}.svg`,
  temaki: n => `https://cdn.jsdelivr.net/npm/@ideditor/temaki@5.2.0/icons/${n}.svg`,
  fas: n => `https://cdn.jsdelivr.net/npm/@fortawesome/fontawesome-free@6.5.2/svgs/solid/${n}.svg`,
  far: n => `https://cdn.jsdelivr.net/npm/@fortawesome/fontawesome-free@6.5.2/svgs/regular/${n}.svg`,
  fab: n => `https://cdn.jsdelivr.net/npm/@fortawesome/fontawesome-free@6.5.2/svgs/brands/${n}.svg`,
  // "iD-*" (road line styles) and "roentgen-*" have no public SVG source: callers fall back to a category icon.
};

// Keys that matter most when several tags of one element match a preset.
const KEY_PRIORITY = ['amenity', 'shop', 'tourism', 'historic', 'leisure', 'office', 'craft', 'railway', 'highway', 'building', 'boundary'];

let indexPromise = null;

/** Load the preset index once: "k=v" -> [{tags, icon}]  (value "*" = any value). */
export function loadIcons() {
  indexPromise ??= fetch(PRESETS_URL)
    .then(r => { if (!r.ok) throw new Error(`presets ${r.status}`); return r.json(); })
    .then(json => {
      const idx = new Map();
      for (const p of Object.values(json)) {
        const first = p.icon && p.tags && Object.entries(p.tags)[0];
        if (!first) continue; // generic presets (point/line/area) have no tags
        const [k, v] = first;
        const key = `${k}=${v}`;
        if (!idx.has(key)) idx.set(key, []);
        idx.get(key).push({ tags: p.tags, icon: p.icon });
      }
      return idx;
    })
    .catch(err => { console.warn('Icon presets unavailable:', err.message); return new Map(); });
  return indexPromise;
}

/** Best-matching preset icon name for a set of OSM tags, or null. */
function lookupName(idx, tags) {
  let best = null, bestScore = -1;
  for (const [k, v] of Object.entries(tags)) {
    const candidates = [...(idx.get(`${k}=${v}`) ?? []), ...(idx.get(`${k}=*`) ?? [])];
    for (const c of candidates) {
      const entries = Object.entries(c.tags);
      if (!entries.every(([ck, cv]) => tags[ck] !== undefined && (cv === '*' || tags[ck] === cv))) continue;
      const pri = KEY_PRIORITY.indexOf(Object.keys(c.tags)[0]);
      const score = entries.length * 100 + (pri < 0 ? 0 : KEY_PRIORITY.length - pri);
      if (score > bestScore) { best = c.icon; bestScore = score; }
    }
  }
  return best;
}

const svgCache = new Map(); // icon name -> Promise<data URL | null>

function svgDataUrl(name) {
  const prefix = name.slice(0, name.indexOf('-'));
  const make = SVG_URL[prefix];
  if (!make) return Promise.resolve(null);
  if (!svgCache.has(name)) {
    svgCache.set(name, fetch(make(name.slice(prefix.length + 1)))
      .then(r => (r.ok ? r.text() : null))
      .then(svg => (svg ? 'data:image/svg+xml;utf8,' + encodeURIComponent(svg) : null))
      .catch(() => null));
  }
  return svgCache.get(name);
}

/** Resolve OSM tags to a data-URL SVG (usable as a CSS mask), or null if there is no suitable icon. */
export async function iconForTags(tags) {
  if (!tags) return null;
  const idx = await loadIcons();
  const name = lookupName(idx, tags);
  return name ? svgDataUrl(name) : null;
}
