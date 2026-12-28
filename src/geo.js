// GeoJSON helpers shared by the page and the import worker (no DOM / map dependencies).

export const COORD_DEPTH = { Point: 0, MultiPoint: 1, LineString: 1, MultiLineString: 2, Polygon: 2, MultiPolygon: 3 };

export function validCoords(c, depth) {
  if (!Array.isArray(c) || !c.length) return false;
  if (depth === 0) {
    return c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]) && Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90;
  }
  for (let i = 0; i < c.length; i++) if (!validCoords(c[i], depth - 1)) return false;
  return true;
}

/** Turn any parsed GeoJSON value into a flat list of plain features (GeometryCollections are split up). */
export function toFeatureList(json) {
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

/** Extend [w, s, e, n] with every position in `coords` (any nesting depth). */
export function extendBBox(bb, coords) {
  if (typeof coords[0] === 'number') {
    if (coords[0] < bb[0]) bb[0] = coords[0];
    if (coords[1] < bb[1]) bb[1] = coords[1];
    if (coords[0] > bb[2]) bb[2] = coords[0];
    if (coords[1] > bb[3]) bb[3] = coords[1];
  } else {
    for (let i = 0; i < coords.length; i++) extendBBox(bb, coords[i]);
  }
  return bb;
}
