// Reads, parses and validates a GeoJSON file or a saved project file (.json.gz) off the main thread,
// so big files don't freeze the page.
import { COORD_DEPTH, validCoords, toFeatureList, extendBBox } from './geo.js';

const say = text => postMessage({ type: 'progress', text });

/** Keep only features with usable geometry; also returns their bounding box. */
function validate(list) {
  const features = [];
  let invalid = 0;
  const bbox = [Infinity, Infinity, -Infinity, -Infinity];
  for (const raw of list) {
    const depth = COORD_DEPTH[raw.geometry?.type];
    if (depth === undefined || !validCoords(raw.geometry.coordinates, depth)) { invalid++; continue; }
    extendBBox(bbox, raw.geometry.coordinates);
    features.push(raw);
  }
  return { features, invalid, bbox };
}

async function readText(file) {
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  const gzipped = head[0] === 0x1f && head[1] === 0x8b;
  try {
    if (!gzipped) return await file.text();
    say('Decompressing…');
    return await new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).text();
  } catch (err) {
    throw new Error(gzipped && !(err instanceof RangeError) ? 'could not decompress the file (is it damaged?)' : 'file is too large for this browser to read as text');
  }
}

self.onmessage = async ({ data: file }) => {
  try {
    say('Reading file…');
    let text = await readText(file);

    say('Parsing…');
    let json;
    try { json = JSON.parse(text); }
    catch (err) {
      throw new Error(err instanceof RangeError ? 'file is too large for this browser to parse' : 'not valid JSON');
    }
    text = null;

    say('Checking geometry…');
    if (json?.format === 'osm-picker-project') {
      if (json.version !== 1 || !Array.isArray(json.pages)) throw new Error('unsupported project file version');
      const pages = json.pages.map(p => ({
        name: p?.name, view: p?.view, ...validate(toFeatureList({ type: 'FeatureCollection', features: Array.isArray(p?.features) ? p.features : [] })),
      }));
      postMessage({ type: 'done', project: { active: Number.isInteger(json.active) ? json.active : 0, pages } });
      return;
    }

    const crs = json?.crs?.properties?.name;
    if (crs && !/CRS84|4326/i.test(crs)) throw new Error(`unsupported coordinate system (${crs}); GeoJSON must be WGS84`);
    const list = toFeatureList(json);
    json = null;
    if (!list.length) throw new Error('no GeoJSON features found');
    postMessage({ type: 'done', ...validate(list), total: list.length });
  } catch (err) {
    postMessage({ type: 'error', message: err.message });
  }
};
