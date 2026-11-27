/**
 * main.js — 装配与交互
 */
import * as THREE from 'three';
import { CONFIG, CDN_ENTRY } from './config.js';
import { World } from './scene.js';
import { CardRing } from './cards.js';
import { Viewer } from './viewer.js';
import { GridView } from './grid.js';
import { Uploader } from './uploader.js';
import { store } from './store.js';
import { photoCache } from './photo-cache.js';
import { AudioBus } from './audio.js';
import { Fireworks } from './fireworks.js';
import { Danmaku } from './danmaku.js';
import {
  supabaseEnabled,
  fetchVisitorPhotos,
  uploadVisitorPhotos,
  sendSupabaseDanmaku,
} from './supabase.js';

/* ---------------- 环境判断 ---------------- */

const canvas = document.getElementById('scene');
const mobile =
  window.matchMedia('(max-width: 860px)').matches ||
  window.matchMedia('(pointer: coarse)').matches;
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const state = {
  photos: [],
  world: null,
  ring: null,
  viewer: null,
  grid: null,
  uploader: null,
  audio: null,
  fx: null,
  danmaku: null,
};

/* ---------------- 工具 ---------------- */

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    /* CDN 图片必须走 CORS：卡片贴图会把它画进 canvas，再交给 WebGL 上传。
       不带 crossOrigin 时 canvas 被 taint，WebGL 会报 SecurityError，照片卡片直接消失。
       UOS CDN 返回 Access-Control-Allow-Origin: *，所以这里加 anonymous 是安全的。 */
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`image failed: ${src.slice(0, 60)}`));
    img.src = src;
  });
}

const isAbsolute = (src) => /^(data:|blob:|https?:)/i.test(src);

/** 页面是不是从那台「有写桶密钥」的电脑上打开的 */
const localHost = /^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname);

/** data URL 的原始字节数（base64 长度反推，去掉 padding） */
function dataUrlBytes(url) {
  const i = url.indexOf(',');
  if (i < 0) return -1;
  const b64 = url.slice(i + 1);
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - pad;
}

function resolveSrc(src, remote) {
  if (isAbsolute(src)) return src;
  return remote ? CDN_ENTRY(src.replace(/^\.?\//, '')) : src;
}

let toastTimer = null;
function toast(message) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.classList.add('is-in');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-in'), 2600);
}

function syncCount() {
  const badge = document.getElementById('grid-badge');
  if (badge) badge.textContent = String(state.photos.length);
}

/* ---------------- 照片清单 ---------------- */

async function fetchManifest() {
  /* 先读线上清单，读不到（断网 / CDN 抽风）才回落到本地 photos.json。
     反过来的顺序会出问题：后台只写桶、不写磁盘，本地那份迟早是旧的，
     于是「后台 19 张、前端只显示 10 张」。 */
  const targets = [
    { url: CONFIG.manifestRemote, remote: true },
    { url: CONFIG.manifestLocal, remote: false },
  ];

  for (const target of targets) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4500);
      const res = await fetch(target.url, { signal: ctrl.signal, cache: 'no-cache' });
      clearTimeout(timer);
      if (!res.ok) continue;
      const json = await res.json();
      if (Array.isArray(json.photos)) return { photos: json.photos, remote: target.remote };
    } catch {
      /* 尝试下一个来源 */
    }
  }
  return { photos: [], remote: false };
}

async function buildPhotos() {
  const [manifest, locals, visitorManifest] = await Promise.all([
    fetchManifest(),
    store.all(),
    fetchVisitorPhotos(),
  ]);

  const remoteItems = manifest.photos
    .filter((p) => p && typeof p.src === 'string')
    .map((p, i) => ({
      id: p.id || `cdn-${i}`,
      raw: p.src,
      src: resolveSrc(p.src, manifest.remote),
      name: p.name || '',
      text: p.text || '',
      size: Number(p.size) || 0,
      local: false,
      order: i,
    }));

  /* 朋友通过 Supabase 上传的照片：和 UOS 相册平级展示，排在相册之后 */
  const visitorItems = visitorManifest.map((p) => ({
    id: p.id,
    raw: p.raw,
    src: p.src,
    name: p.name || '',
    text: p.text || '',
    size: Number(p.size) || 0,
    local: false,
    visitor: true,
    order: 0,
  }));

  const onlineItems = [...remoteItems, ...visitorItems];
  onlineItems.forEach((it, i) => {
    it.order = i;
  });

  /* 清单里的指纹 → 本地缓存：命中的直接用本地那份，没命中的才去 CDN 取。
     没有 size 的条目（老清单）跳过缓存，免得拿不准失效条件。 */
  const cacheable = onlineItems.filter((it) => it.size > 0);
  if (cacheable.length && photoCache.supported) {
    const items = cacheable.map((it) => ({ key: it.raw, url: it.src, fp: String(it.size) }));
    const cached = await photoCache.hydrate(items, {
      concurrency: 4,
      onProgress: setLoaderProgress,
    });
    onlineItems.forEach((it) => {
      const blobUrl = cached.get(it.raw);
      if (blobUrl) it.src = blobUrl;
    });
    photoCache.prune(new Map(items.map((i) => [i.key, i.fp])));
  }

  const localItems = locals.map((p, i) => ({
    id: p.id,
    src: p.src,
    name: p.name || '',
    text: p.text || '',
    local: true,
    pending: Boolean(p.pending),
    order: onlineItems.length + i,
  }));

  /* 相册里有多少张就挂多少张：卡片环按数量自己往外扩，没有「最多挂几张」的上限 */
  const all = [...onlineItems, ...localItems];

  const loaded = await Promise.all(
    all.map(async (item) => {
      try {
        const img = await loadImage(item.src);
        return { ...item, img };
      } catch {
        /* 用本地清单预览时，可能引用着本地没有的文件（相册只在 UOS 上）。
           再往 CDN 要一次，免得整张照片被悄悄丢掉。 */
        if (!isAbsolute(item.src)) {
          try {
            const cdn = CDN_ENTRY(item.src.replace(/^\.?\//, ''));
            const img = await loadImage(cdn);
            return { ...item, src: cdn, img };
          } catch {
            /* 两边都没有，这张确实取不到 */
          }
        }
        return null;
      }
    })
  );

  const photos = loaded.filter(Boolean);

  /* 同一张图可能既在线上相册、又被本机上传过（编码参数不同，字节数就对不上）。
     所以先比字节数，再退一步比 8×8 灰度指纹：同一张图重新压一遍，指纹几乎不变。 */
  const fingerprints = await Promise.all(photos.map((p) => perceptualHash(p.img)));
  photos.forEach((p, i) => {
    p.fp = fingerprints[i];
    p.bytes = p.size || dataUrlBytes(p.src);
    p.ratio = p.img.naturalWidth / Math.max(1, p.img.naturalHeight);
  });

  const online = photos.filter((p) => !p.local);
  const isDupOfOnline = (p) =>
    online.some(
      (o) =>
        Math.abs(o.ratio - p.ratio) < 0.02 &&
        ((o.bytes > 0 && p.bytes > 0 && o.bytes === p.bytes) || hamming(o.fp, p.fp) <= 4)
    );

  /* 相册以 UOS 为准：本机那些没进相册的照片（早先只存本机的）直接清掉，
     免得出现「后台 8 张、前端 9 张」。只有上传失败的 pending 条目留着，等下次发布。 */
  const toPurge = online.length > 0 ? photos.filter((p) => p.local && !p.pending) : [];
  for (const p of toPurge) {
    try {
      await store.remove(p.id);
    } catch {
      /* 删不掉也不影响展示 */
    }
  }
  if (toPurge.length) {
    console.info(`[xmas] 已清理 ${toPurge.length} 张没进相册的本机照片`);
    setTimeout(() => toast(`已清理 ${toPurge.length} 张没进相册的本机照片`), 2200);
  }

  const purged = new Set(toPurge.map((p) => p.id));
  const deduped = photos.filter((p) => !purged.has(p.id) && (!p.local || !isDupOfOnline(p)));

  const hidden = photos.filter((p) => !purged.has(p.id) && p.local && isDupOfOnline(p)).length;
  if (hidden) console.info(`[xmas] 本机有 ${hidden} 张照片和线上相册重复，已隐藏`);

  return deduped;
}

/** 8×8 灰度平均哈希：返回 64 位字符串 */
function perceptualHash(img) {
  try {
    const c = document.createElement('canvas');
    c.width = 8;
    c.height = 8;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, 8, 8);
    const { data } = ctx.getImageData(0, 0, 8, 8);
    const gray = [];
    for (let i = 0; i < 64; i++) {
      gray.push(0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]);
    }
    const avg = gray.reduce((a, b) => a + b, 0) / 64;
    return gray.map((g) => (g > avg ? '1' : '0')).join('');
  } catch {
    return '';
  }
}

function hamming(a, b) {
  if (!a || !b || a.length !== b.length) return 64;
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
  return d;
}

function setLoaderProgress(done, total) {
  const el = document.querySelector('.loader__text');
  if (el && done < total) el.textContent = `正在点亮圣诞树 · ${done}/${total}`;
}

/* ---------------- 上传后直接写进 UOS 相册 ---------------- */

/** /api/append 从这个版本开始有；低于它的服务是旧进程，重启 start.bat 即可 */
const API_NEED = 4;
/** /api/danmaku 从 v5 开始有；旧版服务仍能传照片，只是弹幕暂时只能留在本机 */
const API_DANMAKU_NEED = 5;

const api = { state: 'unknown', v: 0, message: '', danmaku: false };

/** 开机探一次：服务在不在、是不是旧版 */
async function checkApi() {
  /* 部署到静态托管后没有本机 Node 通道，不必让每个访客都去请求一个必然 404 的 /api/status */
  if (!localHost) {
    api.state = 'stale';
    api.danmaku = false;
    return;
  }

  try {
    const res = await fetch('/api/status', { cache: 'no-store' });
    if (res.status === 404) {
      api.state = 'stale';
      api.danmaku = false;
      return;
    }
    if (!res.ok) {
      api.state = 'error';
      api.message = 'HTTP ' + res.status;
      api.danmaku = false;
      return;
    }
    const info = await res.json();
    api.v = Number(info.v) || 0;
    api.state = api.v >= API_NEED ? 'ok' : 'stale';
    api.danmaku = api.v >= API_DANMAKU_NEED;
  } catch {
    api.state = 'offline';
    api.danmaku = false;
  }
}

function albumFileName(item, i) {
  const base =
    String(item.file || 'photo')
      .replace(/\.[^.]+$/, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || 'photo';
  return `${base}-${Date.now().toString(36).slice(-5)}${i}.jpg`;
}

/**
 * 成功返回 { ok: true, items? }；失败返回 { ok:false, reason, message, via? }
 * 先走本机 UOS 通道；本机没有通道（部署站）时走 Supabase 共享相册。
 * reason: offline（连不上）/ stale（服务是旧版）/ server（服务端报错）
 */
async function publishToAlbum(items) {
  let uosError = null;

  if (api.state === 'ok') {
    try {
      const uploads = items.map((it, i) => ({
        file: albumFileName(it, i),
        name: it.name || '',
        text: it.text || '',
        dataUrl: it.src,
      }));

      const res = await fetch('/api/append', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uploads }),
      });

      if (res.status === 404) {
        api.state = 'stale';
        uosError = { reason: 'stale' };
      } else if (!res.ok) {
        const info = await res.json().catch(() => ({}));
        uosError = { reason: 'server', message: info.error || `HTTP ${res.status}` };
      } else {
        const json = await res.json();
        if (json && json.ok) return { ok: true };
        uosError = { reason: 'server', message: (json && json.error) || '未知错误' };
      }
    } catch {
      uosError = { reason: 'offline' };
    }
  }

  /* 本机 UOS 通道不可用（或刚好失败）时，改用朋友共享的 Supabase 相册 */
  if (supabaseEnabled()) {
    const shared = await uploadVisitorPhotos(items);
    if (shared.ok) return { ok: true, via: 'supabase', items: shared.items };
    return {
      ok: false,
      reason: shared.reason || 'server',
      message: shared.message || '共享相册上传失败',
      via: 'supabase',
    };
  }

  if (api.state === 'stale') return { ok: false, reason: 'stale' };
  if (api.state === 'offline' || api.state === 'error') return { ok: false, reason: 'offline' };
  return { ok: false, ...(uosError || { reason: 'server' }) };
}

function publishFailMessage(reason, message, shared = false) {
  /* 已经尝试过 Supabase：失败原因来自共享相册，不要再说「没有写入通道」 */
  if (shared) return `共享相册上传失败：${message || '服务端没返回原因'}，先存在你这台设备上`;
  /* 线上访客没有本机通道，别让他们看到「重启 start.bat」这种只有本机才成立的话 */
  if (!localHost) return '线上站点没有写入通道，这张只保存在你这台设备上';
  if (reason === 'stale') return '本机服务是旧版本，关掉黑窗口重新双击 start.bat 就能发到相册';
  if (reason === 'offline') return '没连上本机服务，这张先存在这台电脑上';
  return `上传失败：${message || '服务端没返回原因'}`;
}

/* ---------------- 弹幕：发送通道（与照片上传同一套原理） ---------------- */

function danmakuFailMessage(reason, message) {
  if (!localHost) return '线上站点没有写入通道，这条弹幕只飘在你这台设备上';
  if (reason === 'stale') return '本机服务是旧版本，重启 start.bat 后弹幕才能发到线上';
  if (reason === 'offline') return '没连上本机服务，这条弹幕先留在你这台电脑上';
  return `弹幕没发出去：${message || '服务端没返回原因'}`;
}

/** 弹窗顶部说明：按「共享 / 本机 / 旧版服务 / 没服务」说清楚这条弹幕会去哪 */
function describeDanmakuChannel() {
  if (api.danmaku || supabaseEnabled()) {
    return '弹幕会飘在屏幕顶部；发出去之后，所有人都能在这棵树上看到。';
  }
  if (!localHost) return '当前是线上浏览模式，没有写入线上的通道——这条弹幕只会飘在你这台设备上。';
  if (api.state === 'stale' || api.state === 'ok') {
    return '本机服务是旧版本——重启 start.bat 后弹幕就能发到线上（现在只会飘在这台设备上）。';
  }
  if (api.state === 'error') return '本机服务暂时不可用——这条弹幕只会飘在你这台设备上。';
  return '没连上本机服务——这条弹幕只会飘在你这台设备上。';
}

/**
 * 成功返回 { ok: true }；失败返回 { ok:false, reason, message }
 * 先走本机 UOS 通道；部署站没有本机通道时走 Supabase 共享弹幕。
 */
async function publishDanmaku(item) {
  let uosError = null;

  if (api.danmaku) {
    try {
      const res = await fetch('/api/danmaku', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(item),
      });

      if (res.status === 404) {
        api.danmaku = false;
        uosError = { reason: 'stale' };
      } else if (!res.ok) {
        const info = await res.json().catch(() => ({}));
        uosError = { reason: 'server', message: info.error || `HTTP ${res.status}` };
      } else {
        const json = await res.json();
        if (json && json.ok) return { ok: true };
        uosError = { reason: 'server', message: (json && json.error) || '未知错误' };
      }
    } catch {
      uosError = { reason: 'offline' };
    }
  }

  if (supabaseEnabled()) {
    const shared = await sendSupabaseDanmaku(item);
    if (shared.ok) return { ok: true, via: 'supabase' };
    return {
      ok: false,
      reason: shared.reason || 'server',
      message: `共享弹幕没发出去：${shared.message || 'Supabase 没返回原因'}，先留在你这台设备上`,
      via: 'supabase',
    };
  }

  if (uosError) {
    return {
      ok: false,
      reason: uosError.reason,
      message: danmakuFailMessage(uosError.reason, uosError.message),
    };
  }
  if (!api.danmaku) {
    if (api.state === 'offline') {
      return { ok: false, reason: 'offline', message: danmakuFailMessage('offline') };
    }
    if (api.state === 'error') {
      return { ok: false, reason: 'offline', message: '本机服务暂时不可用，这条弹幕先留在你这台电脑上' };
    }
    return { ok: false, reason: 'stale', message: danmakuFailMessage('stale') };
  }
  return { ok: false, reason: 'server' };
}

/* ---------------- 配额 ---------------- */

function getQuota() {
  const localCount = state.photos.filter((p) => p.local).length;
  const batches = store.quota().batches;
  return {
    remainingPhotos: Math.max(0, CONFIG.upload.maxPhotosPerUser - localCount),
    remainingBatches: Math.max(0, CONFIG.upload.maxBatchesPerUser - batches),
    localCount,
  };
}

/* ---------------- 启动 ---------------- */

async function boot() {
  await checkApi();

  /* 弹幕：先用默认祝福把顶部点亮；网络清单回来后 setItems 会替换成真实弹幕 */
  const danmaku = new Danmaku({
    mobile,
    reduced,
    toast,
    canPublish: () => api.danmaku || supabaseEnabled(),
    describe: describeDanmakuChannel,
    publish: publishDanmaku,
  });
  state.danmaku = danmaku;
  danmaku.setItems([]);
  danmaku.load().catch((err) => console.warn('[xmas] 弹幕清单读取失败：', err?.message || err));

  let photos = [];
  try {
    photos = await buildPhotos();
  } catch (err) {
    console.error(err);
  }

  const world = new World(canvas, { mobile, reduced });
  const radiusScale = mobile ? 0.68 : 1;
  const ring = new CardRing({
    scene: world.scene,
    camera: world.camera,
    mobile,
    radiusScale,
  });
  world.setOrbitRadius(ring.orbitRadius);

  /* 相机距离交给卡片环自己算：照片多到一圈排不下时它会往外扩，这里跟着后退，
     让最外圈刚好落在画面边缘——所以不需要一个「最多挂几张」的上限。 */
  ring.onLayout = (radius) => {
    /* 环明显变大/变小后重新构图；否则用户手动缩放过的视角会把外圈卡片切在屏幕外 */
    if (world.orbitRadius && Math.abs(radius - world.orbitRadius) > world.orbitRadius * 0.08) {
      world.userZoomed = false;
    }
    world.setOrbitRadius(radius);
  };
  world.bindControls();

  /* 相册有多少挂多少；maxCards 只当极端保护（例如有人一次塞进几百张），正常相册碰不到 */
  const ringPhotos = photos.length > CONFIG.maxCards ? photos.slice(0, CONFIG.maxCards) : photos;
  if (ringPhotos.length < photos.length) {
    console.warn(`[xmas] 相册 ${photos.length} 张，超出安全上限 ${CONFIG.maxCards}，树上只挂前 ${CONFIG.maxCards} 张`);
  }
  ring.setPhotos(ringPhotos);
  state.photos = photos;
  state.world = world;
  state.ring = ring;
  syncCount();

  /* 声音与烟花 */
  const audio = new AudioBus();
  state.audio = audio;

  const fx = new Fireworks({
    scene: world.scene,
    camera: world.camera,
    dpr: world.dpr,
    mobile,
    reduced,
    audio,
  });
  state.fx = fx;

  /* 查看器 */
  const viewer = new Viewer({ getPhotos: () => state.photos, ring, audio });
  state.viewer = viewer;

  /* 照片墙 */
  const grid = new GridView({
    getPhotos: () => state.photos,
    onPick: (index, rect) => {
      const photo = state.photos[index];
      if (!photo) return;
      const card = ring.cards.find((c) => c.photo.id === photo.id);
      if (card) ring.setFocus(card);
      viewer.open(index, rect, () => ring.setFocus(null), { from: 'grid' });
    },
  });
  state.grid = grid;
  document.getElementById('btn-grid').addEventListener('click', () => {
    audio.tap();
    const wasOpen = viewer.isOpen;
    if (wasOpen) viewer.close();
    setTimeout(() => grid.open(), wasOpen ? 260 : 0);
  });

  /* 音乐开关 */
  const musicBtn = document.getElementById('btn-music');
  const syncMusic = () => {
    const on = audio.musicOn;
    musicBtn.classList.toggle('is-off', !on);
    musicBtn.classList.toggle('is-pulse', on && !audio.unlocked);
    musicBtn.setAttribute('aria-pressed', String(on));
    musicBtn.setAttribute('aria-label', on ? '关闭背景音乐' : '开启背景音乐');
  };
  syncMusic();
  audio.onChange = syncMusic;

  musicBtn.addEventListener('click', () => {
    /* 还没出声时，第一次点按视为"开启"，不要直接关掉 */
    if (!audio.unlocked && audio.musicOn) {
      audio.unlock();
      syncMusic();
      toast('背景音乐已开启');
      return;
    }
    const on = audio.toggleMusic();
    syncMusic();
    toast(on ? '背景音乐已开启' : '背景音乐已关闭');
  });

  /* 浏览器要求先有一次用户手势才允许出声 */
  const unlock = (e) => {
    if (e && e.target && e.target.closest && e.target.closest('#btn-music')) return;
    audio.unlock();
  };
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock);

  /* 上传 */
  const uploader = new Uploader({
    getQuota,
    toast,
    isAlbumOnline: () => api.state === 'ok' || supabaseEnabled(),
    onSubmit: async (items) => {
      const quota = getQuota();
      if (items.length > quota.remainingPhotos)
        return { ok: false, message: `最多还能添加 ${quota.remainingPhotos} 张` };
      if (quota.remainingBatches <= 0) return { ok: false, message: '上传次数已用完' };

      /* 本机有 UOS 通道就写 UOS；部署站没有通道时写 Supabase 共享相册。
         两边都失败才退回「只存本机」，并说清为什么。 */
      const pub = await publishToAlbum(items);

      if (!pub.ok) {
        /* 没发出去：先存本机（打上 pending，下次能被认出来），别丢照片 */
        await store.putMany(items.map((it) => ({ ...it, pending: true })));
        console.warn('[xmas] 发布到相册失败：', pub.reason, pub.message || '');
      }
      store.bumpBatch();

      const remoteItems = Array.isArray(pub.items) ? pub.items : null;
      const loaded = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const remote = remoteItems ? remoteItems[i] : null;
        let src = remote?.src || item.src;
        try {
          let img;
          try {
            img = await loadImage(src);
          } catch {
            /* 共享图片偶尔加载失败时，先用本机压缩后的 data URL 显示，别让卡片消失 */
            if (!remote) throw new Error('image failed');
            src = item.src;
            img = await loadImage(src);
          }
          loaded.push({
            ...item,
            ...(remote || {}),
            src,
            local: !pub.ok,
            visitor: Boolean(remote),
            img,
          });
        } catch {
          /* 忽略单张失败 */
        }
      }

      state.photos.push(...loaded);
      ring.addPhotos(loaded);
      syncCount();
      audio.done();
      toast(
        pub.ok
          ? `已发到相册 ${loaded.length} 张，所有人都能看到`
          : publishFailMessage(pub.reason, pub.message, pub.via === 'supabase')
      );
      return { ok: true };
    },
  });
  state.uploader = uploader;

  /* 删除 */
  viewer.onDelete = async (photo) => {
    if (!photo || !photo.local) return;
    await store.remove(photo.id);
    ring.removeById(photo.id);
    const i = state.photos.findIndex((p) => p.id === photo.id);
    if (i >= 0) state.photos.splice(i, 1);
    syncCount();
    if (grid.isOpen) grid.render();
    if (state.photos.length) {
      viewer.refresh(Math.min(i, state.photos.length - 1));
    } else {
      viewer.close();
    }
    toast('已从树上移除');
  };

  /* 拾取 */
  const ndc = new THREE.Vector2();
  let hoverRaf = 0;

  canvas.addEventListener('pointermove', (e) => {
    if (world.drag.active) {
      canvas.classList.remove('is-hovering');
      ring.setHovered(null);
      return;
    }
    if (hoverRaf) return;
    hoverRaf = requestAnimationFrame(() => {
      hoverRaf = 0;
      ndc.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
      const card = ring.pick(ndc);
      ring.setHovered(card);
      canvas.classList.toggle('is-hovering', !!card);
    });
  });

  canvas.addEventListener('pointerleave', () => {
    ring.setHovered(null);
    canvas.classList.remove('is-hovering');
  });

  canvas.addEventListener('pointerup', (e) => {
    if (world.drag.moved > 12) return;
    if (performance.now() - world.drag.t > 800) return;
    ndc.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
    const card = ring.pick(ndc);
    if (!card) {
      /* 点在空白处：放一朵烟花 */
      fx.launchAtScreen(e.clientX, e.clientY);
      return;
    }
    const index = state.photos.findIndex((p) => p.id === card.photo.id);
    if (index < 0) return;
    ring.setFocus(card);
    viewer.open(index, ring.rectOf(card), () => ring.setFocus(null));
  });

  /* 键盘 */
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (viewer.isOpen) viewer.close();
      else if (grid.isOpen) grid.close();
      return;
    }
    if (!viewer.isOpen) return;
    if (e.key === 'ArrowRight') viewer.go(1);
    if (e.key === 'ArrowLeft') viewer.go(-1);
  });

  /* 尺寸变化 */
  let resizeTimer = 0;
  const onResize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => world.resize(), 120);
  };
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onResize);

  /* 渲染循环 */
  if (/^(127\.0\.0\.1|localhost)$/.test(location.hostname)) {
    window.__XMAS__ = { world, ring, viewer, grid, state, audio, fx, danmaku };
  }

  let last = performance.now();
  const loop = () => {
    requestAnimationFrame(loop);
    const now = performance.now();
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    if (document.hidden) return;
    world.update(dt);
    ring.update(dt, world.time);
    fx.update(dt);
    world.render();
  };

  /* 首帧 */
  world.update(0.016);
  ring.update(0.016, 0.016);
  world.render();
  loop();

  const hint = document.querySelector('.hint');
  if (hint) hint.textContent = '拖动旋转 · 点卡片翻开 · 点空白放烟花';

  /* 揭开帷幕 */
  const loader = document.getElementById('loader');
  setTimeout(() => {
    loader.classList.add('is-done');
    document.getElementById('hero').classList.add('is-in');
    document.getElementById('hud').classList.add('is-in');
    danmaku.start();
    setTimeout(() => (loader.hidden = true), 1000);
  }, 520);
}

boot();
