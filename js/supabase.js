/**
 * supabase.js — 朋友共享：弹幕 + 访客照片
 *
 * 不引任何 SDK，直接用 Supabase 的 REST（PostgREST）与 Storage HTTP 接口，
 * 保持这个项目「零构建、零 npm 依赖」。
 *
 * 前端只放 anon public key。它本来就是设计给浏览器公开使用的，真正的权限在：
 *   · public.danmaku / public.visitor_photos 的 RLS：anon 只能 SELECT + INSERT
 *   · storage.objects 的 policy：anon 只能往 visitor/ 上传、公开读取
 * 所以别人即使拿到 key，也删不掉照片和弹幕，只能新增。
 *
 * 没有配置 url / anonKey 时，所有函数都直接返回空结果，不会发任何网络请求。
 */
import { CONFIG } from './config.js';

const S = CONFIG.supabase || {};
const MB = 1024 * 1024;
const TIMEOUT = 15000;

export function supabaseEnabled() {
  const key = String(S.anonKey || '').trim();
  /* 防止有人把新版的 secret key 误填进来；前端只能用 publishable / anon */
  if (key.startsWith('sb_secret_')) return false;
  return Boolean(S.enabled !== false && String(S.url || '').trim() && key);
}

function baseUrl() {
  return String(S.url || '').trim().replace(/\/+$/, '');
}

function anonKey() {
  return String(S.anonKey || '').trim();
}

function apiHeaders(extra = {}) {
  const key = anonKey();
  const headers = {
    apikey: key,
    ...extra,
  };
  /* 新版 Publishable key（sb_publishable_…）不是 JWT，只放 apikey；
     旧版 anon key（eyJ…）再补一个 Authorization，兼容老项目。 */
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;
  return headers;
}

async function http(url, options = {}, timeout = TIMEOUT) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal, cache: 'no-store' });
  } finally {
    clearTimeout(timer);
  }
}

function tableUrl(table, query = '') {
  return `${baseUrl()}/rest/v1/${encodeURIComponent(table)}${query ? `?${query}` : ''}`;
}

function parseError(text) {
  try {
    const json = JSON.parse(text);
    return json.message || json.error_description || json.error || text;
  } catch {
    return String(text || '').slice(0, 200);
  }
}

function photoUrl(path) {
  const bucket = encodeURIComponent(S.bucket || 'visitor-photos');
  const encoded = String(path || '')
    .split('/')
    .map(encodeURIComponent)
    .join('/');
  return `${baseUrl()}/storage/v1/object/public/${bucket}/${encoded}`;
}

function normalizeDanmaku(row, index) {
  if (!row || typeof row !== 'object') return null;
  const text = String(row.text || '').trim();
  if (!text) return null;
  return {
    id: String(row.client_id || `sb-dm-${row.id || index}`),
    text: text.slice(0, CONFIG.danmaku.maxLength),
    name: String(row.name || '').slice(0, CONFIG.danmaku.maxNameLength),
    ts: Date.parse(row.created_at) || 0,
  };
}

/** 拉共享弹幕；失败时安静地返回空数组，不拖垮主站 */
export async function fetchSupabaseDanmaku() {
  if (!supabaseEnabled()) return [];
  try {
    const limit = Math.max(1, Number(S.maxDanmaku) || 300);
    const query = `select=client_id,text,name,created_at&order=created_at.asc&limit=${limit}`;
    const res = await http(tableUrl(S.danmakuTable || 'danmaku', query), {
      headers: apiHeaders(),
    });
    if (!res.ok) return [];
    const rows = await res.json();
    return (Array.isArray(rows) ? rows : [])
      .map((row, i) => normalizeDanmaku(row, i))
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * 发一条共享弹幕。成功返回 { ok:true }；失败返回 { ok:false, reason, message }
 * reason：unconfigured / offline / server
 */
export async function sendSupabaseDanmaku(item) {
  if (!supabaseEnabled()) return { ok: false, reason: 'unconfigured' };
  try {
    const res = await http(tableUrl(S.danmakuTable || 'danmaku'), {
      method: 'POST',
      headers: apiHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        client_id: item.id,
        text: item.text,
        name: item.name || '',
      }),
    });

    /* client_id 有唯一约束：重试时 409 也算成功 */
    if (res.ok || res.status === 409) return { ok: true };
    const message = parseError(await res.text().catch(() => ''));
    return { ok: false, reason: 'server', message: message || `HTTP ${res.status}` };
  } catch {
    return { ok: false, reason: 'offline' };
  }
}

/** 拉访客照片的元数据；失败时返回空数组 */
export async function fetchVisitorPhotos() {
  if (!supabaseEnabled()) return [];
  try {
    const limit = Math.max(1, Number(S.maxPhotos) || 500);
    const query = `select=client_id,path,name,text,size,width,height,created_at&order=created_at.asc&limit=${limit}`;
    const res = await http(tableUrl(S.photosTable || 'visitor_photos', query), {
      headers: apiHeaders(),
    });
    if (!res.ok) return [];
    const rows = await res.json();
    return (Array.isArray(rows) ? rows : [])
      .filter((row) => row && typeof row.path === 'string' && row.path)
      .map((row) => ({
        id: `sb-${row.client_id || row.path}`,
        raw: row.path,
        src: photoUrl(row.path),
        name: String(row.name || ''),
        text: String(row.text || ''),
        size: Number(row.size) || 0,
        w: Number(row.width) || 0,
        h: Number(row.height) || 0,
        ts: Date.parse(row.created_at) || 0,
        visitor: true,
        local: false,
      }));
  } catch {
    return [];
  }
}

async function dataUrlToBlob(dataUrl) {
  try {
    const res = await fetch(dataUrl);
    if (!res.ok) return null;
    return await res.blob();
  } catch {
    return null;
  }
}

/**
 * 把压缩后的照片上传到 Supabase Storage，再写一行元数据。
 * items 来自 uploader：{ src: dataURL, name, text, bytes, w, h }
 * 成功返回 { ok:true, items:[{ id, src, raw, name, text, size, ts, visitor }] }
 */
export async function uploadVisitorPhotos(items) {
  if (!supabaseEnabled()) return { ok: false, reason: 'unconfigured' };

  const uploaded = [];
  const bucket = S.bucket || 'visitor-photos';
  const folder = String(S.photoFolder || 'visitor').replace(/^\/+|\/+$/g, '');
  const maxBytes = (Number(CONFIG.upload.maxOutputMB) || 2) * MB;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    try {
      const blob = await dataUrlToBlob(item.src);
      if (!blob || !blob.size) throw new Error('图片数据无效');
      if (blob.size > maxBytes) throw new Error('压缩后仍然超过 2MB');

      const clientId = `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}${i}`;
      const path = `${folder}/${clientId}.jpg`;
      const storageUrl = `${baseUrl()}/storage/v1/object/${encodeURIComponent(bucket)}/${path
        .split('/')
        .map(encodeURIComponent)
        .join('/')}`;

      const up = await http(
        storageUrl,
        {
          method: 'POST',
          headers: apiHeaders({ 'Content-Type': blob.type || 'image/jpeg' }),
          body: blob,
        },
        30000
      );
      if (!up.ok) {
        const message = parseError(await up.text().catch(() => ''));
        throw new Error(`图片上传失败：${message || 'HTTP ' + up.status}`);
      }

      const row = {
        client_id: clientId,
        path,
        name: item.name || '',
        text: item.text || '',
        size: blob.size,
        width: Number(item.w) || 0,
        height: Number(item.h) || 0,
      };
      const meta = await http(tableUrl(S.photosTable || 'visitor_photos'), {
        method: 'POST',
        headers: apiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(row),
      });
      if (!meta.ok && meta.status !== 409) {
        const message = parseError(await meta.text().catch(() => ''));
        throw new Error(`照片记录写入失败：${message || 'HTTP ' + meta.status}`);
      }

      uploaded.push({
        id: `sb-${clientId}`,
        src: photoUrl(path),
        raw: path,
        name: row.name,
        text: row.text,
        size: row.size,
        w: row.width,
        h: row.height,
        ts: Date.now(),
        visitor: true,
        local: false,
      });
    } catch (err) {
      return {
        ok: false,
        reason: 'server',
        message: err?.message || '上传失败',
        uploaded,
      };
    }
  }

  return { ok: true, items: uploaded };
}
