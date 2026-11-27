/**
 * photo-cache.js — 照片的本地缓存层
 *
 * 为什么要自己做：CDN 的 entry 接口回的是 no-store（连 307 跳转都带缓存头），
 * 浏览器 HTTP 缓存一点忙都帮不上，所以每次打开都要把整本相册重下一遍。
 *
 * 做法：清单 photos.json 里每条照片带一个指纹 `size`。
 * 打开时先用指纹去 Cache Storage 里找 —— 找到了直接用本地那份，
 * 找不到（新图 / 换了图）才去 CDN 取，取回来顺手存下。
 * 再按当前清单清一遍缓存，删掉不再出现的照片。
 */
const CACHE_NAME = 'xmas-photos-v2';
const KEY_PREFIX = '/__photo-cache/';

const supported = typeof caches !== 'undefined' && typeof Response !== 'undefined';

/** 合成一个只用来做索引的地址，真正的文件在 item.url 上 */
function keyUrl(key, fp) {
  return `${location.origin}${KEY_PREFIX}${encodeURIComponent(key)}?v=${encodeURIComponent(fp)}`;
}

export const photoCache = {
  supported,

  /**
   * @param {Array<{key:string, url:string, fp:string|number}>} items
   * @returns {Promise<Map<string, string>>} key → objectURL（失败的不在 Map 里）
   */
  async hydrate(items, { concurrency = 4, onProgress } = {}) {
    const out = new Map();
    if (!supported || !items.length) return out;

    let cache;
    try {
      cache = await caches.open(CACHE_NAME);
    } catch {
      return out;
    }

    const total = items.length;
    let cursor = 0;
    let done = 0;

    const worker = async () => {
      for (;;) {
        const i = cursor++;
        if (i >= total) return;
        const item = items[i];

        try {
          const idx = keyUrl(item.key, item.fp);
          let blob = null;

          const hit = await cache.match(idx);
          if (hit) {
            blob = await hit.blob();
          } else {
            const res = await fetch(item.url, { cache: 'no-store' });
            if (res.ok) {
              blob = await res.blob();
              if (blob && blob.size) {
                /* 存一份干净的 Response：避免把 CDN 那些 Vary / no-store 头带进来 */
                await cache
                  .put(idx, new Response(blob, { headers: { 'Content-Type': blob.type || 'image/jpeg' } }))
                  .catch(() => {});
              }
            }
          }

          if (blob && blob.size) out.set(item.key, URL.createObjectURL(blob));
        } catch {
          /* 取不到就让调用方回落到原始地址 */
        }

        done += 1;
        onProgress?.(done, total);
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, total) }, worker));
    return out;
  },

  /**
   * 按当前清单清理缓存：不在清单里的、或者指纹变了的旧副本都删掉
   * @param {Map<string, string|number>} keep key → fp
   */
  async prune(keep) {
    if (!supported) return 0;
    try {
      const cache = await caches.open(CACHE_NAME);
      let removed = 0;

      for (const req of await cache.keys()) {
        let url;
        try {
          url = new URL(req.url);
        } catch {
          continue;
        }
        if (!url.pathname.startsWith(KEY_PREFIX)) continue;

        const key = decodeURIComponent(url.pathname.slice(KEY_PREFIX.length));
        const fp = url.searchParams.get('v');

        if (!keep.has(key) || String(keep.get(key)) !== fp) {
          await cache.delete(req);
          removed += 1;
        }
      }
      return removed;
    } catch {
      return 0;
    }
  },

  async clear() {
    if (!supported) return false;
    try {
      return await caches.delete(CACHE_NAME);
    } catch {
      return false;
    }
  },
};
