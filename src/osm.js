// Overpass helpers: find candidates near a point, fetch full geometry by id,
// and convert Overpass JSON (`out geom`) into GeoJSON.

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

function overpassError(status) {
  if (status === 429) return 'Overpass rate limit reached (HTTP 429). Please wait a minute and avoid rapid repeated requests.';
  if (status === 503 || status === 504) return `Overpass is busy or timed out (HTTP ${status}). Try again shortly or pick a smaller feature.`;
  return `Overpass request failed (HTTP ${status})`;
}

async function overpass(query) {
  let lastErr;
  for (const url of ENDPOINTS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        body: 'data=' + encodeURIComponent(query),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      });
      if (!res.ok) throw new Error(overpassError(res.status));
      return await res.json();
    } catch (e) {
      lastErr = e instanceof TypeError ? new Error('Network error while contacting Overpass. Check your connection.') : e;
    }
  }
  throw lastErr;
}

/** Candidate entities near a click (tags only, no geometry). */
export async function findCandidates(lat, lon, radiusM) {
  const r = Math.round(radiusM);
  const q = `[out:json][timeout:25];
is_in(${lat},${lon})->.a;
(
  way(around:${r},${lat},${lon})[highway];
  way(around:${r},${lat},${lon})[railway];
  nwr(around:${r},${lat},${lon})[amenity][amenity!~"^(${NOISE})$"];
  nwr(around:${r},${lat},${lon})[shop];
  nwr(around:${r},${lat},${lon})[tourism];
  nwr(around:${r},${lat},${lon})[historic];
  rel(pivot.a)[boundary=administrative][name];
  way(pivot.a)[building];
  rel(pivot.a)[building];
);
out tags center;`;
  const data = await overpass(q);
  return groupStreets(data.elements.map(describe)).sort((a, b) => a.rank - b.rank);
}

/** Full geometry for one entity as a GeoJSON Feature. */
export async function fetchGeometry(type, id) {
  const data = await overpass(`[out:json][timeout:60];${type}(${id});out body geom;`);
  const el = data.elements[0];
  if (!el) throw new Error(`${type}/${id} not found`);
  return toFeature(el);
}

const NOISE = 'bench|waste_basket|waste_disposal|parking_space|bicycle_parking|motorcycle_parking|vending_machine|drinking_water|post_box|bicycle_repair_station|recycling|shelter|parking_entrance|lounger';

const MAJOR_ROADS = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);

function describe(el) {
  const t = el.tags ?? {};
  const kind = t.highway ? `highway=${t.highway}`
    : t.railway ? `railway=${t.railway}`
    : t.boundary ? `admin_level=${t.admin_level ?? '?'}`
    : t.building ? `building=${t.building}`
    : ['amenity', 'shop', 'tourism', 'historic'].map(k => t[k] && `${k}=${t[k]}`).find(Boolean) ?? '';
  const addr = [t['addr:street'], t['addr:housenumber']].filter(Boolean).join(' ');
  const name = t.name || addr || t.ref || kind || `${el.type}/${el.id}`;
  // Sort: POIs first, then roads/rails, then boundaries (smallest area first).
  let rank = 1;
  if (t.building) rank = 1.5;
  if (t.boundary) rank = 3 + (Number(t.admin_level) || 0) / -100;
  else if (t.highway || t.railway) rank = 2;
  if (t.highway && !MAJOR_ROADS.has(t.highway)) rank += 0.1;
  if (t.name || addr) rank -= 0.5; // named things first within a category
  const category = categoryOfTags(t);
  return { type: el.type, id: el.id, name, kind, tags: t, rank, category };
}

/** Display order, labels and icons of the candidate groups. */
export const CATEGORIES = [
  ['pois', 'Places & POIs', 'fa-solid fa-location-dot'],
  ['buildings', 'Buildings', 'fa-solid fa-building'],
  ['roads', 'Roads & paths', 'fa-solid fa-road'],
  ['railways', 'Railways', 'fa-solid fa-train'],
  ['areas', 'Areas & boundaries', 'fa-solid fa-draw-polygon'],
];

export const categoryOfTags = t =>
  t.building ? 'buildings' : t.boundary ? 'areas' : t.highway ? 'roads' : t.railway ? 'railways' : 'pois';

export const iconOf = cat => CATEGORIES.find(c => c[0] === cat)?.[2] ?? 'fa-solid fa-location-dot';

const AREA_KEYS = ['building', 'landuse', 'amenity', 'leisure', 'natural', 'tourism', 'shop', 'historic'];

function toFeature(el) {
  const props = { ...(el.tags ?? {}), osm_type: el.type, osm_id: el.id };
  let geometry;
  if (el.type === 'node') {
    geometry = { type: 'Point', coordinates: [el.lon, el.lat] };
  } else if (el.type === 'way') {
    const c = el.geometry.map(p => [p.lon, p.lat]);
    const closed = c.length > 3 && c[0][0] === c.at(-1)[0] && c[0][1] === c.at(-1)[1];
    const isArea = closed && (el.tags?.area === 'yes' || AREA_KEYS.some(k => el.tags?.[k]));
    geometry = isArea ? { type: 'Polygon', coordinates: [c] } : { type: 'LineString', coordinates: c };
  } else {
    const t = el.tags ?? {};
    const wantsArea = t.type === 'multipolygon' || t.type === 'boundary' || t.boundary || t.building;
    geometry = (wantsArea && assemblePolygons(el.members ?? [])) || {
      type: 'MultiLineString',
      coordinates: (el.members ?? []).filter(m => m.type === 'way' && m.geometry)
        .map(m => m.geometry.map(p => [p.lon, p.lat])),
    };
  }
  return { type: 'Feature', id: `${el.type}/${el.id}`, properties: props, geometry };
}

/** Merge named highway/railway ways into one "street" entry; keep the ways as `members`. */
function groupStreets(items) {
  const out = [];
  const groups = new Map();
  for (const it of items) {
    const linear = it.type === 'way' && it.name === it.tags.name && (it.tags.highway || it.tags.railway);
    if (!linear) { out.push(it); continue; }
    const key = (it.tags.highway ? 'highway:' : 'railway:') + it.name;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }
  for (const [key, members] of groups) {
    const isRail = key.startsWith('railway:');
    const classes = [...new Set(members.map(m => m.kind))].join(', ');
    out.push({
      type: 'street', id: Math.min(...members.map(m => m.id)), name: members[0].name,
      kind: classes, tags: members[0].tags, members, rail: isRail,
      rank: Math.min(...members.map(m => m.rank)) - 0.05,
      category: isRail ? 'railways' : 'roads',
    });
  }
  return out;
}

const esc = s => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/**
 * Whole street: every same-named way within 3 km of the click that is connected
 * (via shared vertices) to one of the clicked segments, merged into one MultiLineString.
 */
export async function fetchStreet(group, lat, lon) {
  const key = group.rail ? 'railway' : 'highway';
  const data = await overpass(
    `[out:json][timeout:60];way[${key}][name="${esc(group.name)}"](around:3000,${lat},${lon});out tags geom;`);
  const ways = data.elements.filter(e => e.type === 'way' && e.geometry);

  // Union-find over ways that share a vertex.
  const parent = new Map(ways.map(w => [w.id, w.id]));
  const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const owner = new Map();
  for (const w of ways) {
    for (const p of w.geometry) {
      const k = p.lon + ',' + p.lat;
      if (owner.has(k)) parent.set(find(w.id), find(owner.get(k)));
      else owner.set(k, w.id);
    }
  }
  const seedRoots = new Set(group.members.map(m => find(m.id)));
  const picked = ways.filter(w => seedRoots.has(find(w.id)));
  if (!picked.length) throw new Error('street not found');

  return {
    type: 'Feature',
    id: `street:${group.name}:${group.id}`,
    properties: { name: group.name, ...group.tags, osm_type: 'street', way_ids: picked.map(w => w.id).sort((a, b) => a - b) },
    geometry: { type: 'MultiLineString', coordinates: picked.map(w => w.geometry.map(p => [p.lon, p.lat])) },
  };
}

// ---------------------------------------------------------------- polygons from relations

const ptKey = p => p[0] + ',' + p[1];

/** Join way segments end-to-end into closed rings; unjoinable leftovers are returned as `open`. */
function joinRings(segs) {
  const pool = segs.filter(s => s.length > 1).map(s => s.slice());
  const rings = [], open = [];
  while (pool.length) {
    let chain = pool.pop();
    let progressed = true;
    while (ptKey(chain[0]) !== ptKey(chain.at(-1)) && progressed) {
      progressed = false;
      const end = ptKey(chain.at(-1));
      for (let i = 0; i < pool.length; i++) {
        const s = pool[i];
        if (ptKey(s[0]) === end) { chain = chain.concat(s.slice(1)); pool.splice(i, 1); progressed = true; break; }
        if (ptKey(s.at(-1)) === end) { chain = chain.concat(s.slice(0, -1).reverse()); pool.splice(i, 1); progressed = true; break; }
      }
    }
    (ptKey(chain[0]) === ptKey(chain.at(-1)) && chain.length >= 4 ? rings : open).push(chain);
  }
  return { rings, open };
}

function inRing(pt, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Build a Polygon/MultiPolygon from a multipolygon/boundary relation's member ways.
 * Returns null when the outer ring can't be closed (e.g. clipped data) so the caller can fall back to lines.
 */
function assemblePolygons(members) {
  const ways = members.filter(m => m.type === 'way' && m.geometry);
  const coords = m => m.geometry.map(p => [p.lon, p.lat]);
  const outer = joinRings(ways.filter(m => m.role !== 'inner').map(coords));
  const inner = joinRings(ways.filter(m => m.role === 'inner').map(coords));
  if (!outer.rings.length || outer.open.length) return null;

  const polys = outer.rings.map(r => [r]);
  for (const ring of inner.rings) {
    const host = polys.find(p => inRing(ring[0], p[0]));
    if (host) host.push(ring);
  }
  return polys.length === 1
    ? { type: 'Polygon', coordinates: polys[0] }
    : { type: 'MultiPolygon', coordinates: polys };
}
