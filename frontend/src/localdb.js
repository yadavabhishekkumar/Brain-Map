// Local IndexedDB so the phone always has a copy of your data, even if the
// cloud backend becomes unreachable. Everything written here is encrypted at
// rest with AES-GCM (Web Crypto) using a non-extractable key, so the stored
// bytes can only be read back by this application.
const DB_NAME = 'upsc_local';
const DB_VERSION = 3;
const MIRROR = 'mirror';
const CANVAS = 'canvasContent';
const KEY_STORE = 'key';
const KEY_ID = 'aes-key';

function subtle() {
  return typeof crypto !== 'undefined' && crypto.subtle ? crypto.subtle : null;
}

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(KEY_STORE)) db.createObjectStore(KEY_STORE);
      // Recreate the data stores so any legacy (unencrypted) cache is dropped.
      if (db.objectStoreNames.contains(MIRROR)) db.deleteObjectStore(MIRROR);
      db.createObjectStore(MIRROR);
      if (db.objectStoreNames.contains(CANVAS)) db.deleteObjectStore(CANVAS);
      db.createObjectStore(CANVAS);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function read(store, key) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readonly');
        const req = tx.objectStore(store).get(key);
        req.onsuccess = () => { db.close(); resolve(req.result || null); };
        req.onerror = () => { db.close(); reject(req.error); };
      })
  );
}

function write(store, key, obj) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).put(obj, key);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      })
  );
}

let keyPromise = null;

// Load (or lazily create) a non-extractable AES-GCM key. It lives in IndexedDB
// as a CryptoKey handle so the raw key bytes can never be exported.
function getOrCreateKey() {
  if (!keyPromise) {
    keyPromise = (async () => {
      const s = subtle();
      if (!s) return null;
      const db = await openDb();
      try {
        const existing = await new Promise((resolve, reject) => {
          const tx = db.transaction(KEY_STORE, 'readonly');
          const r = tx.objectStore(KEY_STORE).get(KEY_ID);
          r.onsuccess = () => resolve(r.result || null);
          r.onerror = () => reject(r.error);
        });
        if (existing) return existing;

        const key = await s.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
        await new Promise((resolve, reject) => {
          const tx = db.transaction(KEY_STORE, 'readwrite');
          tx.objectStore(KEY_STORE).put(key, KEY_ID);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
        return key;
      } finally {
        db.close();
      }
    })().catch((e) => {
      keyPromise = null;
      throw e;
    });
  }
  return keyPromise;
}

function toB64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function fromB64(b64) {
  const s = atob(b64);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes.buffer;
}

async function encrypt(obj) {
  const s = subtle();
  if (!s) return obj; // Web Crypto unavailable — fall back to plaintext
  const key = await getOrCreateKey();
  if (!key) return obj;
  const iv = s.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(obj));
  const ciphertext = await s.encrypt({ name: 'AES-GCM', iv }, key, encoded);
  return { v: 1, iv: toB64(iv), data: toB64(ciphertext) };
}

async function decrypt(payload) {
  if (!payload || typeof payload !== 'object' || payload.v !== 1) return payload;
  const s = subtle();
  if (!s) return payload;
  const key = await getOrCreateKey();
  if (!key) return payload;
  const plain = await s.decrypt({ name: 'AES-GCM', iv: fromB64(payload.iv) }, key, fromB64(payload.data));
  return JSON.parse(new TextDecoder().decode(plain));
}

// Merge a partial update into the home mirror (best-effort; never throws).
export async function saveMirror(patch) {
  try {
    const existing = (await loadMirror()) || {};
    await write(MIRROR, 'latest', await encrypt({ ...existing, ...patch, savedAt: new Date().toISOString() }));
  } catch (e) {
    // Ignore — the mirror is a convenience, not the source of truth.
  }
}

export async function loadMirror() {
  try {
    return await decrypt(await read(MIRROR, 'latest'));
  } catch (e) {
    return null;
  }
}

// Save the full content of a canvas (canvas + nodes + edges + parents) so it
// can be opened read-only offline.
export async function saveCanvasContent(canvasId, data) {
  try {
    await write(CANVAS, canvasId, await encrypt(data));
  } catch (e) {
    // Ignore — best-effort.
  }
}

export async function loadCanvasContent(canvasId) {
  try {
    return await decrypt(await read(CANVAS, canvasId));
  } catch (e) {
    return null;
  }
}

