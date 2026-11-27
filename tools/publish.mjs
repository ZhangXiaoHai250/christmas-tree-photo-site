/**
 * publish.mjs — 把 photos/ 与 photos.json 同步到 UOS CDN
 *
 * 后台页（POST /api/publish）与 tools/publish.bat 共用这一份实现，避免两套逻辑跑偏。
 * 密钥只在 tools/uos.config.json 里，由本进程读取后直接交给 uas.exe；
 * 它不会出现在任何 HTTP 响应里，前端也从来没有过。
 *
 * 为什么还要 staging：photos/raw/ 里躺着未压缩的原始大图（几十 MB），
 * 直接 sync 整个 photos 目录会把它们一起推上去。
 * 所以只把「清单里引用到的那些」复制到一个临时目录再同步，线上永远只有该有的文件。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CONFIG } from '../js/config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');
export const UAS = path.join(__dirname, process.platform === 'win32' ? 'uas.exe' : 'uas');
const CONFIG_FILE = path.join(__dirname, 'uos.config.json');

/* ---------------- 配置 ---------------- */

export function readConfig() {
  try {
    const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    if (!cfg.bucket || !cfg.appId || !cfg.appServiceSecret) return null;
    return cfg;
  } catch {
    return null;
  }
}

export function envStatus() {
  const cfg = readConfig();
  return {
    uas: fs.existsSync(UAS),
    config: Boolean(cfg),
    configPath: path.relative(ROOT, CONFIG_FILE),
    bucket: cfg?.bucket || null,
    cdn: cfg ? `https://a.unity.cn/client_api/v1/buckets/${cfg.bucket}` : null,
  };
}

/* ---------------- 跑 uas ---------------- */

function runUas(args, { onLog, dryRun } = {}) {
  return new Promise((resolve) => {
    const full = [...args, ...(dryRun ? ['--dryrun'] : []), '--interactive=false'];
    const child = spawn(UAS, full, { cwd: ROOT, windowsHide: true });

    let out = '';
    const feed = (chunk) => {
      out += chunk;
      if (!onLog) return;
      for (const line of chunk.split(/\r?\n/)) {
        const t = line.trim();
        if (t) onLog(t);
      }
    };

    child.stdout.on('data', (d) => feed(d.toString()));
    child.stderr.on('data', (d) => feed(d.toString()));
    child.on('error', (err) => resolve({ code: -1, out: out + String(err.message) }));
    child.on('close', (code) => resolve({ code, out }));
  });
}

/* ---------------- 远端条目 ---------------- */

/** 解析 `uas entries list` 的输出：`  2026-11-26 23:12:11       211711 photos/03-cocoa.jpg` */
function parseEntries(text) {
  const rows = [];
  const re = /(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\s+(\d+)\s+(\S.*)$/;
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(re);
    if (m) rows.push({ time: m[1], size: Number(m[2]), path: m[3].trim() });
  }
  return rows;
}

export async function listRemote({ onLog } = {}) {
  const cfg = readConfig();
  if (!cfg) return { ok: false, error: '缺少 tools/uos.config.json' };
  await runUas(['auth', 'login', '--uos_app_id', cfg.appId, '--uos_app_service_secret', cfg.appServiceSecret], {
    onLog: () => {},
  });
  const res = await runUas(['entries', 'list', '--bucket', cfg.bucket]);
  if (res.code !== 0) return { ok: false, error: 'list 失败' };
  const entries = parseEntries(res.out);
  return {
    ok: true,
    bucket: cfg.bucket,
    entries,
    count: entries.filter((e) => e.path.startsWith('photos/')).length,
    bytes: entries.reduce((n, e) => n + e.size, 0),
    syncedAt: entries.reduce((a, e) => (e.time > a ? e.time : a), ''),
  };
}

/* ---------------- 相册（纯 UOS：后台读写的唯一数据源） ---------------- */

export function cdnEntryUrl(bucket, entryPath) {
  return `https://a.unity.cn/client_api/v1/buckets/${bucket}/entry_by_path/content/?path=${encodeURIComponent(entryPath)}`;
}

/**
 * 读清单：走 CLI 直连存储桶，不走 CDN。
 * 为什么不用 CDN：entry_by_path 回的是 307 跳转到「内容哈希」地址，而这个 307 本身
 * 会被边缘缓存（X-Cache-Expires-In 两天、X-Cache-Stale-In 约 4 分钟），
 * 刚写完就读会拿到旧清单——后台据此删图会删错。
 */
async function readManifestViaCli(cfg) {
  const tmp = path.join(os.tmpdir(), `xmas-mf-${process.pid}-${Date.now()}.json`);
  try {
    const r = await runUas(['entries', 'download', 'photos.json', '-o', tmp, '--bucket', cfg.bucket]);
    if (r.code !== 0) return null;
    return JSON.parse(await fsp.readFile(tmp, 'utf8'));
  } catch {
    return null;
  } finally {
    await fsp.rm(tmp, { force: true }).catch(() => {});
  }
}

/** 线上现状：清单 + 桶里 photos/ 下的文件 + 谁没被引用 */
export async function albumState() {
  const cfg = readConfig();
  if (!cfg) return { ok: false, error: '缺少 tools/uos.config.json' };
  if (!fs.existsSync(UAS)) return { ok: false, error: '找不到 tools/uas.exe' };

  const list = await listRemote();
  if (!list.ok) return list;

  const manifest = await readManifestViaCli(cfg);
  const photos = Array.isArray(manifest?.photos) ? manifest.photos : [];
  const referenced = new Set(photos.map((p) => String(p.src || '').replace(/^\.?\//, '')));
  const files = list.entries.filter((e) => e.path.startsWith('photos/'));

  return {
    ok: true,
    bucket: cfg.bucket,
    manifest: { updated: manifest?.updated || '', note: manifest?.note || '', photos },
    count: photos.length,
    files: files.map((f) => ({ path: f.path, size: f.size, time: f.time })),
    bytes: files.reduce((n, f) => n + f.size, 0),
    orphans: files.map((f) => f.path).filter((p) => !referenced.has(p)),
    syncedAt: list.entries.reduce((a, e) => (e.time > a ? e.time : a), ''),
  };
}

function decodeDataUrl(dataUrl) {
  const m = /^data:[^;]+;base64,(.*)$/s.exec(String(dataUrl || ''));
  if (!m) return null;
  try {
    return Buffer.from(m[1], 'base64');
  } catch {
    return null;
  }
}

/**
 * 把整张相册存到 UOS：先传图 → 再写清单 → 最后删掉线上多余的文件。
 * 顺序是刻意的：清单先到会让访客拿到 404 的图片。
 * 顺带把本地 photos.json / photos/ 同步成一样（只是镜像，方便本地预览与版本管理）。
 */
export async function saveAlbum({ photos, note, uploads = [], onLog = () => {} } = {}) {
  const t0 = Date.now();
  const cfg = readConfig();
  if (!cfg) throw new Error('缺少 tools/uos.config.json（含 bucket / appId / appServiceSecret）');
  if (!fs.existsSync(UAS)) throw new Error('找不到 tools/uas.exe');
  if (!Array.isArray(photos) || !photos.length) throw new Error('相册是空的，没东西可存');

  onLog('登录 UOS…');
  const auth = await runUas(
    ['auth', 'login', '--uos_app_id', cfg.appId, '--uos_app_service_secret', cfg.appServiceSecret],
    { onLog }
  );
  if (auth.code !== 0) throw new Error('登录失败，检查 appId / service secret 是否有效');

  const list = await runUas(['entries', 'list', '--bucket', cfg.bucket]);
  if (list.code !== 0) throw new Error('读取线上文件列表失败');
  const listed = parseEntries(list.out);
  const sizeByPath = new Map(listed.map((e) => [e.path, e.size]));
  const remote = new Set(listed.map((e) => e.path).filter((p) => p.startsWith('photos/')));

  const keep = new Set(photos.map((p) => String(p.src || '').replace(/^\.?\//, '')));
  const stale = [...remote].filter((p) => !keep.has(p));

  const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'xmas-album-'));
  const added = [];
  const replaced = [];
  const written = []; // 这次上传的图，用来算清单里的 size
  let sentBytes = 0;

  try {
    /* 1. 图片 */
    for (const up of uploads) {
      const name = String(up.name || '');
      if (!/^[\w.-]+\.(jpe?g|png|webp|avif|gif)$/i.test(name)) throw new Error('文件名不合法：' + name);
      const buf = decodeDataUrl(up.dataUrl);
      if (!buf || !buf.length) throw new Error('图片数据无效：' + name);

      const tmp = path.join(work, name);
      await fsp.writeFile(tmp, buf);
      onLog(`上传 ${name} · ${(buf.length / 1024).toFixed(0)} KB…`);

      const r = await runUas(['entries', 'copy', tmp, `photos/${name}`, '--bucket', cfg.bucket]);
      if (r.code !== 0) throw new Error('上传失败：' + name);

      sentBytes += buf.length;
      written.push({ name, buf });
      (remote.has(`photos/${name}`) ? replaced : added).push(name);
    }

    /* 2. 清单（最后写，保证访客不会先看到不存在的图片）
       每条带上 size：前端用它当指纹判断本地缓存还能不能用，没变就不重下。 */
    const fresh = new Map(written.map((w) => [`photos/${w.name}`, w.buf.length]));
    const withSize = photos.map((p) => {
      const path = String(p.src || '').replace(/^\.?\//, '');
      return {
        src: p.src,
        name: p.name || '',
        text: p.text || '',
        size: fresh.get(path) ?? sizeByPath.get(path) ?? 0,
      };
    });

    const json = { updated: todayStr(), note: typeof note === 'string' ? note : '', photos: withSize };
    const text = JSON.stringify(json, null, 2) + '\n';
    const mf = path.join(work, 'photos.json');
    await fsp.writeFile(mf, text, 'utf8');

    onLog(`写入清单 · ${photos.length} 条`);
    const mr = await runUas(['entries', 'copy', mf, 'photos.json', '--bucket', cfg.bucket]);
    if (mr.code !== 0) throw new Error('清单写入失败');
    sentBytes += Buffer.byteLength(text);

    /* 3. 线上多余的照片（只动 photos/ 下的，bucket 里别的东西一概不碰） */
    for (const p of stale) {
      onLog(`删除线上多余文件 ${p}`);
      const r = await runUas(['entries', 'delete', p, '--bucket', cfg.bucket]);
      if (r.code !== 0) onLog(`  · 删除失败，先留着：${p}`);
    }

    /* 4. 不再往本地写副本：相册只有 UOS 一份，本地这些图纯属重复。
          要备份就自己定期导出，或者依赖 UOS 的版本机制。 */

    return {
      ok: true,
      bucket: cfg.bucket,
      photos: photos.length,
      added,
      replaced,
      deleted: stale,
      sentBytes,
      seconds: Math.round((Date.now() - t0) / 100) / 10,
      manifestUrl: cdnEntryUrl(cfg.bucket, 'photos.json'),
    };
  } finally {
    await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

/* ---------------- 追加：前台「上传照片」直接写进相册 ---------------- */

function uniqueFileName(name, taken) {
  let n = name;
  let i = 2;
  while (taken.has(n)) {
    n = name.replace(/(\.[^.]+)$/, `-${i}$1`);
    i += 1;
  }
  return n;
}

/**
 * 往相册末尾追加几张：以「当前线上清单」为底合并，不会覆盖别人刚做的改动。
 * @param {Array<{file:string,name?:string,text?:string,dataUrl:string}>} uploads
 */
export async function appendPhotos({ uploads = [], onLog = () => {} } = {}) {
  if (!uploads.length) throw new Error('没有要上传的照片');

  const state = await albumState();
  if (!state.ok) throw new Error(state.error || '读不到线上相册');

  const existing = state.manifest.photos || [];
  const taken = new Set(existing.map((p) => String(p.src).replace(/^photos\//, '')));
  const photos = [...existing];
  const files = [];

  for (const up of uploads) {
    const raw = String(up.file || `xmas-${Date.now()}.jpg`).replace(/[^\w.-]/g, '') || `xmas-${Date.now()}.jpg`;
    const name = uniqueFileName(raw, taken);
    taken.add(name);
    photos.push({ src: `photos/${name}`, name: up.name || '', text: up.text || '' });
    files.push({ name, dataUrl: up.dataUrl });
  }

  const result = await saveAlbum({ photos, note: state.manifest.note, uploads: files, onLog });
  return { ...result, addedNames: files.map((f) => f.name) };
}

/* ---------------- 弹幕：读写 UOS 上的 danmaku.json ---------------- */

const DANMAKU_FILE = 'danmaku.json';
const DANMAKU_NOTE = '弹幕清单：每条 { id, text, name, ts }。前端先读 CDN，读不到用本地 danmaku.json 兜底。';

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function cleanField(value, max) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function cleanDanmakuId(value) {
  const id = String(value ?? '').trim();
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : '';
}

/** 把一条原始数据洗成 { id, text, name, ts }；文字为空的条目直接丢掉 */
function normalizeDanmaku(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const text = cleanField(raw.text, CONFIG.danmaku.maxLength);
  if (!text) return null;
  return {
    id: cleanDanmakuId(raw.id) || `dm-legacy-${index}`,
    text,
    name: cleanField(raw.name, CONFIG.danmaku.maxNameLength),
    ts: Number(raw.ts) || 0,
  };
}

async function loginUos(cfg, onLog = () => {}) {
  const r = await runUas(
    ['auth', 'login', '--uos_app_id', cfg.appId, '--uos_app_service_secret', cfg.appServiceSecret],
    { onLog }
  );
  if (r.code !== 0) throw new Error('登录失败，检查 appId / service secret 是否有效');
}

/**
 * 读线上弹幕。文件还没发布过时 download 会失败，这里要区分「文件本来就不存在」
 * 和「网络 / 权限出错」：后者绝不能当成空清单，否则下一次写入会把别人的弹幕冲掉。
 */
async function downloadDanmaku(cfg) {
  const tmp = path.join(os.tmpdir(), `xmas-dm-${process.pid}-${Date.now()}.json`);
  try {
    const r = await runUas(['entries', 'download', DANMAKU_FILE, '-o', tmp, '--bucket', cfg.bucket]);
    if (r.code !== 0) {
      const out = String(r.out || '').toLowerCase();
      if (/not\s*found|no such|does not exist|404|不存在/.test(out)) {
        return { items: [], note: '', missing: true };
      }
      throw new Error('读取线上弹幕失败：' + (out.trim().split(/\r?\n/).pop() || `uas exit ${r.code}`));
    }

    let text;
    try {
      text = await fsp.readFile(tmp, 'utf8');
    } catch {
      throw new Error('读取线上弹幕失败：下载没有产出文件');
    }

    /* 下载成功但内容坏掉时不要当成空清单——那会在下一次写入时把线上弹幕冲掉 */
    const json = JSON.parse(text);
    const items = Array.isArray(json.items) ? json.items : [];
    return { items, note: typeof json.note === 'string' ? json.note : '', missing: false };
  } finally {
    await fsp.rm(tmp, { force: true }).catch(() => {});
  }
}

async function writeDanmaku(cfg, items, note = '') {
  const payload = {
    updated: todayStr(),
    note: note || DANMAKU_NOTE,
    items,
  };
  const tmp = path.join(os.tmpdir(), `xmas-dm-${process.pid}-${Date.now()}.json`);
  try {
    await fsp.writeFile(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    const r = await runUas(['entries', 'copy', tmp, DANMAKU_FILE, '--bucket', cfg.bucket]);
    if (r.code !== 0) throw new Error('弹幕写入失败');
  } finally {
    await fsp.rm(tmp, { force: true }).catch(() => {});
  }
}

function normalizeDanmakuList(items) {
  const out = [];
  const seen = new Set();
  (Array.isArray(items) ? items : []).forEach((raw, i) => {
    const item = normalizeDanmaku(raw, i);
    if (item && !seen.has(item.id)) {
      seen.add(item.id);
      out.push(item);
    }
  });
  return out;
}

/**
 * 往弹幕清单末尾追加一条（前台的「发弹幕」走这里）。
 * 以线上清单为底合并，只保留最近 maxItems 条；同一个 id 重复提交时直接返回已有的那条。
 * @param {{id?:string,text:string,name?:string,ts?:number}} input
 */
export async function appendDanmaku(input = {}) {
  const cfg = readConfig();
  if (!cfg) throw httpError(503, '缺少 tools/uos.config.json');
  if (!fs.existsSync(UAS)) throw httpError(503, '找不到 tools/uas.exe');

  const text = cleanField(input.text, CONFIG.danmaku.maxLength);
  if (!text) throw httpError(400, '弹幕内容不能为空');

  const id =
    cleanDanmakuId(input.id) || `dm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const name = cleanField(input.name, CONFIG.danmaku.maxNameLength);

  await loginUos(cfg);
  const current = await downloadDanmaku(cfg);
  const items = normalizeDanmakuList(current.items);

  const same = items.find((item) => item.id === id);
  if (same) return { item: same, count: items.length, duplicate: true };

  const item = { id, text, name, ts: Date.now() };
  items.push(item);
  const kept = items.slice(-CONFIG.danmaku.maxItems);
  await writeDanmaku(cfg, kept, current.note);
  return { item, count: kept.length };
}

/** 读完整弹幕清单（脚本 / 以后的后台管理可用） */
export async function readDanmaku() {
  const cfg = readConfig();
  if (!cfg) throw httpError(503, '缺少 tools/uos.config.json');
  if (!fs.existsSync(UAS)) throw httpError(503, '找不到 tools/uas.exe');
  await loginUos(cfg);
  const manifest = await downloadDanmaku(cfg);
  return { ...manifest, items: normalizeDanmakuList(manifest.items) };
}

/** 用一整份列表覆盖线上弹幕（清理 / 管理用） */
export async function replaceDanmaku(items = [], { note = '' } = {}) {
  const cfg = readConfig();
  if (!cfg) throw httpError(503, '缺少 tools/uos.config.json');
  if (!fs.existsSync(UAS)) throw httpError(503, '找不到 tools/uas.exe');
  const kept = normalizeDanmakuList(items).slice(-CONFIG.danmaku.maxItems);
  await loginUos(cfg);
  await writeDanmaku(cfg, kept, note);
  return { ok: true, count: kept.length };
}

/* ---------------- 发布 ---------------- */

/**
 * @param {object} opts
 * @param {Array<{src:string,name?:string,text?:string}>} [opts.manifest] 清单（不传则读 photos.json）
 * @param {string} [opts.note] 清单顶部的说明文字（不传沿用 photos.json 里的）
 * @param {(line:string)=>void} [opts.onLog]
 * @param {boolean} [opts.dryRun] 只打印将要做的操作
 * @param {boolean} [opts.prune] 删除线上 photos/ 下已不在清单里的条目
 */
export async function publish({ manifest, note, onLog = () => {}, dryRun = false, prune = true } = {}) {
  const t0 = Date.now();
  const cfg = readConfig();
  if (!cfg) throw new Error('缺少 tools/uos.config.json（含 bucket / appId / appServiceSecret）');
  if (!fs.existsSync(UAS)) throw new Error('找不到 tools/uas.exe');

  /* 清单：以本地 photos.json 为底，把这次要发布的内容盖上去。
     这样 note / updated 之类的手写字段不会被后台发布冲掉。 */
  let base = {};
  try {
    base = JSON.parse(await fsp.readFile(path.join(ROOT, 'photos.json'), 'utf8'));
  } catch {
    base = {};
  }

  const json = { ...base, updated: todayStr() };
  if (manifest) json.photos = manifest;
  if (typeof note === 'string') json.note = note;

  const photos = (json.photos || []).filter((p) => p && p.src);
  if (!photos.length) throw new Error('清单是空的，没有可发布的照片');

  /* staging：只放清单里引用到的文件 */
  const stage = await fsp.mkdtemp(path.join(os.tmpdir(), 'xmas-pub-'));
  const missing = [];
  const sizeBySrc = new Map();
  let bytes = 0;

  try {
    onLog(`准备 ${photos.length} 张照片…`);
    await fsp.mkdir(path.join(stage, 'photos'), { recursive: true });

    for (const p of photos) {
      const rel = p.src.replace(/^\.?\//, '');
      const from = path.join(ROOT, rel);
      /* 前缀比较挡不住同级的「圣诞节2\」这类目录，改成相对路径判断 */
      const inside = path.relative(ROOT, from);
      if (inside.startsWith('..') || path.isAbsolute(inside)) throw new Error('清单里有非法路径：' + p.src);
      try {
        const stat = await fsp.stat(from);
        if (!stat.isFile()) throw new Error('not file');
        bytes += stat.size;
        sizeBySrc.set(rel, stat.size);
        await fsp.copyFile(from, path.join(stage, rel));
      } catch {
        missing.push(p.src);
      }
    }

    if (missing.length) {
      throw new Error(
        `本地找不到这些文件，先「保存更改」再发布：\n` + missing.slice(0, 8).join('\n') +
          (missing.length > 8 ? `\n…共 ${missing.length} 个` : '')
      );
    }

    /* 顺手把每张图的 size 写进清单：前端拿它当缓存指纹 */
    json.photos = photos.map((p) => ({
      src: p.src,
      name: p.name || '',
      text: p.text || '',
      size: sizeBySrc.get(String(p.src).replace(/^\.?\//, '')) ?? p.size ?? 0,
    }));

    await fsp.writeFile(path.join(stage, 'photos.json'), JSON.stringify(json, null, 2) + '\n', 'utf8');
    bytes += Buffer.byteLength(JSON.stringify(json, null, 2));

    /* 登录 */
    onLog('登录 UOS…');
    const auth = await runUas(
      ['auth', 'login', '--uos_app_id', cfg.appId, '--uos_app_service_secret', cfg.appServiceSecret],
      { onLog }
    );
    if (auth.code !== 0) throw new Error('登录失败，检查 appId / service secret 是否有效');

    /* 同步 */
    onLog(dryRun ? '预演同步（不会真的上传）…' : `上传 ${photos.length + 1} 个文件…`);
    const sync = await runUas(['entries', 'sync', stage, '--bucket', cfg.bucket], { onLog, dryRun });
    if (sync.code !== 0) throw new Error('同步失败，检查网络或 bucket 是否可用');

    const acts = [...sync.out.matchAll(/(?:Would )?(Add(?:ed)?|Updat(?:e|ed)) Entry:/g)].map((m) =>
      m[1].toLowerCase()
    );
    const stat = {
      added: acts.filter((v) => v.startsWith('add')).length,
      updated: acts.filter((v) => v.startsWith('updat')).length,
      sentBytes: Number((sync.out.match(/Bytes uploaded:\s*(\d+)/) || [])[1] || 0),
    };

    /* 清理线上多余条目（只动 photos/ 下的，绝不碰 bucket 里别的东西） */
    let pruned = [];
    if (prune && !dryRun) {
      const keep = new Set(photos.map((p) => p.src.replace(/^\.?\//, '')));
      const list = await runUas(['entries', 'list', '--bucket', cfg.bucket]);
      pruned = parseEntries(list.out)
        .map((e) => e.path)
        .filter((p) => p.startsWith('photos/') && !keep.has(p));

      if (pruned.length) {
        onLog(`清理线上多余文件 ${pruned.length} 个…`);
        for (const p of pruned) {
          const del = await runUas(['entries', 'delete', p, '--bucket', cfg.bucket]);
          if (del.code !== 0) onLog(`  · 删除失败：${p}`);
        }
      }
    }

    const seconds = Math.round((Date.now() - t0) / 100) / 10;
    return {
      ok: true,
      dryRun,
      bucket: cfg.bucket,
      photos: photos.length,
      added: stat.added,
      updated: stat.updated,
      pruned,
      bytes,
      sentBytes: stat.sentBytes,
      seconds,
      manifestUrl: `https://a.unity.cn/client_api/v1/buckets/${cfg.bucket}/entry_by_path/content/?path=photos.json`,
    };
  } finally {
    await fsp.rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}

function todayStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/* ---------------- 命令行入口 ---------------- */

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dryRun = process.argv.includes('--dry-run');
  console.log('');
  publish({ dryRun, onLog: (l) => console.log('  ' + l) })
    .then((r) => {
      console.log('');
      console.log(`  完成：${r.photos} 张 / ${(r.bytes / 1048576).toFixed(1)} MB / ${r.seconds}s`);
      if (r.pruned.length) console.log(`  清理：${r.pruned.length} 个线上多余文件`);
      console.log('  清单：' + r.manifestUrl);
      console.log('');
    })
    .catch((err) => {
      console.error('\n  发布失败：' + err.message + '\n');
      process.exit(1);
    });
}
