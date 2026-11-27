/**
 * store.js — 本地持久化
 * 照片存 IndexedDB（体积大），配额计数存 localStorage（体积小）。
 * 全部失败时回落到内存，保证功能不崩溃。
 */

const DB_NAME = 'xmas-tree-v1';
const DB_VERSION = 1;
const PHOTOS = 'photos';
const META = 'meta';
const QUOTA_KEY = 'xmas:quota:v1';

let dbPromise = null;
const memory = { photos: [], meta: new Map() };

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('no-idb'));
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PHOTOS)) db.createObjectStore(PHOTOS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: 'k' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch((err) => {
    dbPromise = null;
    throw err;
  });
  return dbPromise;
}

function tx(db, store, mode = 'readonly') {
  return db.transaction(store, mode).objectStore(store);
}

const req2promise = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

export const store = {
  async all() {
    try {
      const db = await openDB();
      const list = await req2promise(tx(db, PHOTOS).getAll());
      return list.sort((a, b) => a.ts - b.ts);
    } catch {
      return [...memory.photos];
    }
  },

  async count() {
    try {
      const db = await openDB();
      return await req2promise(tx(db, PHOTOS).count());
    } catch {
      return memory.photos.length;
    }
  },

  async putMany(list) {
    try {
      const db = await openDB();
      await new Promise((resolve, reject) => {
        const t = db.transaction(PHOTOS, 'readwrite');
        const os = t.objectStore(PHOTOS);
        list.forEach((item) => os.put(item));
        t.oncomplete = () => resolve();
        t.onerror = () => reject(t.error);
      });
      return true;
    } catch {
      list.forEach((item) => {
        const i = memory.photos.findIndex((p) => p.id === item.id);
        if (i >= 0) memory.photos[i] = item;
        else memory.photos.push(item);
      });
      return false;
    }
  },

  async remove(id) {
    try {
      const db = await openDB();
      await req2promise(tx(db, PHOTOS, 'readwrite').delete(id));
    } catch {
      memory.photos = memory.photos.filter((p) => p.id !== id);
    }
  },

  /* -------- 配额 -------- */

  quota() {
    const fallback = { batches: 0 };
    try {
      const raw = localStorage.getItem(QUOTA_KEY);
      const parsed = raw ? JSON.parse(raw) : fallback;
      return { batches: Number(parsed.batches) || 0 };
    } catch {
      return memory.meta.get('batches') ? { batches: memory.meta.get('batches') } : fallback;
    }
  },

  bumpBatch() {
    const q = this.quota();
    q.batches += 1;
    try {
      localStorage.setItem(QUOTA_KEY, JSON.stringify(q));
    } catch {
      memory.meta.set('batches', q.batches);
    }
    return q.batches;
  },
};

/* ---------------- 弹幕本地持久化 ----------------
 * 单独开一个库（xmas-danmaku-v1），不改照片库的版本号：
 * 照片库已经存在，升版本会卡在别的标签页还没关闭的时候。
 * 弹幕很小，只在这台设备上留一份「发过 / 没发出去」的副本。
 */

const DM_DB_NAME = 'xmas-danmaku-v1';
const DM_STORE = 'items';
const dmMemory = [];

let dmDbPromise = null;
function openDanmakuDB() {
  if (dmDbPromise) return dmDbPromise;
  dmDbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('no-idb'));
    const req = indexedDB.open(DM_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DM_STORE)) db.createObjectStore(DM_STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch((err) => {
    dmDbPromise = null;
    throw err;
  });
  return dmDbPromise;
}

export const danmakuStore = {
  /** 本机留存的弹幕（按时间正序） */
  async all() {
    try {
      const db = await openDanmakuDB();
      const list = await req2promise(db.transaction(DM_STORE, 'readonly').objectStore(DM_STORE).getAll());
      return list.sort((a, b) => (a.ts || 0) - (b.ts || 0));
    } catch {
      return [...dmMemory];
    }
  },

  async put(item) {
    try {
      const db = await openDanmakuDB();
      await new Promise((resolve, reject) => {
        const t = db.transaction(DM_STORE, 'readwrite');
        t.objectStore(DM_STORE).put(item);
        t.oncomplete = () => resolve();
        t.onerror = () => reject(t.error);
      });
      return true;
    } catch {
      const i = dmMemory.findIndex((x) => x.id === item.id);
      if (i >= 0) dmMemory[i] = item;
      else dmMemory.push(item);
      return false;
    }
  },

  async remove(id) {
    try {
      const db = await openDanmakuDB();
      await req2promise(db.transaction(DM_STORE, 'readwrite').objectStore(DM_STORE).delete(id));
    } catch {
      const i = dmMemory.findIndex((x) => x.id === id);
      if (i >= 0) dmMemory.splice(i, 1);
    }
  },
};
