// Route between waypoints with the public OSRM instances run by FOSSGIS.
// Note: fair-use demo servers, not for heavy traffic.

const SERVICES = {
  car: 'https://routing.openstreetmap.de/routed-car',
  bike: 'https://routing.openstreetmap.de/routed-bike',
  foot: 'https://routing.openstreetmap.de/routed-foot',
};

/** @param {[number, number][]} waypoints [lon, lat] list, >= 2 */
export async function route(profile, waypoints) {
  const coords = waypoints.map(([lon, lat]) => `${lon},${lat}`).join(';');
  const url = `${SERVICES[profile]}/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=false`;
  let res;
  try { res = await fetch(url); } catch { throw new Error('network error while contacting the routing server'); }
  if (res.status === 429) throw new Error('routing rate limit reached (HTTP 429). Please wait a minute and avoid rapid repeated requests.');
  if (!res.ok && res.status >= 500) throw new Error(`routing server unavailable (HTTP ${res.status}); try again shortly`);
  const data = await res.json().catch(() => ({}));
  if (data.code === 'NoRoute') throw new Error('no route found between these points for this profile');
  if (data.code !== 'Ok' || !data.routes?.length) throw new Error(data.message ?? data.code ?? `HTTP ${res.status}`);
  const r = data.routes[0];
  return { geometry: r.geometry, distance: r.distance, duration: r.duration };
}

export const PROFILES = Object.keys(SERVICES);
