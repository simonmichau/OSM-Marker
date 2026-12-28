// Project storage in IndexedDB (localStorage holds only ~5 MB, far too little for big boundary files).
// `meta`/state            → one small record: active page, page names and views
// `features` (page\0id)   → one record per highlight, so editing a colour rewrites only that feature

const DB_NAME = 'osm-picker';
const sep = '\u0000';
export const featureKey = (pageId, id) => pageId + sep + id;

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('meta');
      req.result.createObjectStore('features').createIndex('page', 'pageId');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('database blocked'));
  });
}

const wrap = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

/** Opens the database, or returns null when IndexedDB is unavailable (e.g. some private modes). */
export async function openStore() {
  let db;
  try { db = await open(); } catch { return null; }

  return {
    /** → { meta, features: Map<pageId, feature[]>, keys: Set<string> } or null when nothing is stored yet. */
    async load() {
      const tx = db.transaction(['meta', 'features'], 'readonly');
      const meta = await wrap(tx.objectStore('meta').get('state'));
      if (!meta) return null;
      const keys = await wrap(tx.objectStore('features').getAllKeys());
      const rows = await wrap(tx.objectStore('features').getAll());
      const features = new Map();
      for (const r of rows) {
        if (!features.has(r.pageId)) features.set(r.pageId, []);
        features.get(r.pageId).push(r.feature);
      }
      return { meta, features, keys: new Set(keys) };
    },
    /** Atomically write the state record, upsert `put` ([key, {pageId, feature}][]) and delete `del` (keys). */
    save(meta, put, del) {
      return new Promise((resolve, reject) => {
        const tx = db.transaction(['meta', 'features'], 'readwrite');
        tx.oncomplete = resolve;
        tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('write failed'));
        tx.objectStore('meta').put(meta, 'state');
        const fs = tx.objectStore('features');
        for (const [key, row] of put) fs.put(row, key);
        for (const key of del) fs.delete(key);
      });
    },
  };
}
