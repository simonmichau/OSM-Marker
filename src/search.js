// Place search via Nominatim (OSM's geocoder). Used politely: one request per submit, never per keystroke.
const URL_ = 'https://nominatim.openstreetmap.org/search';
const OSM_TYPES = { N: 'node', W: 'way', R: 'relation' };
let last = 0;

/** Search for `q`, biased (not limited) to `view` = [west, south, east, north]. Returns normalised results. */
export async function searchPlaces(q, view) {
  const wait = last + 1100 - Date.now(); // Nominatim policy: at most 1 request per second
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  last = Date.now();
  const params = new URLSearchParams({ q, format: 'jsonv2', limit: '8', dedupe: '1' });
  if (view) params.set('viewbox', view.join(','));
  const res = await fetch(`${URL_}?${params}`, { headers: { 'Accept-Language': navigator.language || 'en' } });
  if (res.status === 429) throw new Error('Search is rate-limited — wait a moment and try again');
  if (!res.ok) throw new Error(`Search failed (${res.status})`);
  return (await res.json()).map(r => {
    const [s, n, w, e] = (r.boundingbox ?? []).map(Number);
    const parts = String(r.display_name ?? '').split(', ');
    return {
      type: OSM_TYPES[String(r.osm_type ?? '')[0]?.toUpperCase()] ?? null, // nodes, ways and relations can be highlighted
      id: r.osm_id,
      name: r.name || parts[0] || q,
      detail: parts.slice(1, 4).join(', '),
      kind: (r.type ?? '').replace(/_/g, ' '),
      lat: Number(r.lat), lon: Number(r.lon),
      bbox: [s, n, w, e].every(Number.isFinite) ? [w, s, e, n] : null,
    };
  }).filter(r => Number.isFinite(r.lat) && Number.isFinite(r.lon));
}
