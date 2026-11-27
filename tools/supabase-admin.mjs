/**
 * supabase-admin.mjs — 本机管理 Supabase 上的访客内容（照片 / 弹幕）
 *
 * 访客上传的照片与弹幕存在 Supabase（visitor_photos 表 + visitor-photos 桶 + danmaku 表），
 * 数据库 RLS 只允许 anon 新增与读取，修改与删除是 anon 做不到的。
 * 这份模块给本机后台（admin.html → serve.mjs）提供一个受信任的管理通道：
 * 用 service_role 密钥直连 Supabase REST，绕过 RLS 完成改写与删除。
 *
 * 密钥只在 tools/supabase.config.json 里（已被 .gitignore 排除），
 * 由本进程读取后直接放进请求头，绝不出现在任何响应或前端代码中。
 * 没有这个文件 / 没填密钥时，管理接口会明确返回「未配置」。
 *
 * 注意：supabase.js（前端）用的是公开 publishable/anon key，与本文件无关；
 * 两条链路唯一的共同点是同一个 Supabase 项目。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = path.join(__dirname, 'supabase.config.json');

/** 与 SUPABASE_SETUP.md / config.js 中的字段保持一致 */
const BUCKET = 'visitor-photos';
const PHOTOS_TABLE = 'visitor_photos';
const DANMAKU_TABLE = 'danmaku';
const LIMIT_PHOTOS = 500;
const LIMIT_DANMAKU = 300;

/* ---------------- 配置 ---------------- */

/** service_role key 只有两种形态：旧版 JWT（eyJ 开头）/ 新版 secret key（sb_secret_ 开头） */
const SERVICE_KEY_RE = /^(eyJhbGciOi|sb_secret_)/;

export function readSupabaseConfig() {
  try {
    const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    const key = String(cfg.serviceKey || '').trim();
    if (!cfg.url || !SERVICE_KEY_RE.test(key)) return null;
    return { url: String(cfg.url).replace(/\/+$/, ''), serviceKey: key };
  } catch {
    return null;
  }
}

export function adminStatus() {
  const cfg = readSupabaseConfig();
  return {
    configured: Boolean(cfg),
    configPath: path.relative(path.resolve(__dirname, '..'), CONFIG_FILE),
    project: cfg ? cfg.url.replace(/^https?:\/\//, '').split('.')[0] : null,
  };
}

/* ---------------- REST 封装 ---------------- */

const CHECK = {
  photoName: (v) => String(v ?? '').length <= 16,
  photoText: (v) => String(v ?? '').length <= 40,
  dmText: (v) => {
    const s = String(v ?? '').trim();
    return s.length >= 1 && s.length <= 40;
  },
  dmName: (v) => String(v ?? '').length <= 16,
};

function clean(value, max) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

async function sbFetch(cfg, pathname, { method = 'GET', body } = {}) {
  const res = await fetch(cfg.url + pathname, {
    method,
    headers: {
      apikey: cfg.serviceKey,
      Authorization: `Bearer ${cfg.serviceKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(method !== 'GET' ? { Prefer: 'return=minimal' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  if (!res.ok) {
    let detail = '';
    try {
      const info = await res.json();
      detail = info.message || info.error_description || info.error || JSON.stringify(info);
    } catch {
      detail = await res.text().catch(() => '');
    }
    const err = new Error(`Supabase ${res.status}: ${String(detail).slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  if (res.status === 204) return null;
  return res.json();
}

const rest = (table, query) => `/rest/v1/${table}${query ? `?${query}` : ''}`;

/* ---------------- 访客照片 ---------------- */

export async function listVisitorPhotos() {
  const cfg = readSupabaseConfig();
  if (!cfg) throw notConfigured();
  const rows = await sbFetch(
    cfg,
    rest(PHOTOS_TABLE, `select=id,path,name,text,size,width,height,created_at&order=created_at.desc&limit=${LIMIT_PHOTOS}`)
  );
  return { ok: true, items: rows || [], count: rows?.length || 0, bucket: BUCKET, project: cfg.url };
}

export async function updateVisitorPhoto({ id, name, text }) {
  const cfg = readSupabaseConfig();
  if (!cfg) throw notConfigured();
  if (!id || typeof id !== 'string') throw badRequest('缺少照片 id');

  const patch = {};
  if (name !== undefined) {
    const v = clean(name, 16);
    if (!CHECK.photoName(v)) throw badRequest('署名过长（≤16 字）');
    patch.name = v;
  }
  if (text !== undefined) {
    const v = clean(text, 40);
    if (!CHECK.photoText(v)) throw badRequest('留言过长（≤40 字）');
    patch.text = v;
  }
  if (!Object.keys(patch).length) throw badRequest('没有要修改的字段');

  await sbFetch(cfg, rest(PHOTOS_TABLE, `id=eq.${encodeURIComponent(id)}`), { method: 'PATCH', body: patch });
  return { ok: true };
}

export async function deleteVisitorPhoto({ id }) {
  const cfg = readSupabaseConfig();
  if (!cfg) throw notConfigured();
  if (!id || typeof id !== 'string') throw badRequest('缺少照片 id');

  /* 先查 path，把桶里的文件本体也删掉，避免留下孤儿文件 */
  const rows = await sbFetch(cfg, rest(PHOTOS_TABLE, `select=path&id=eq.${encodeURIComponent(id)}`));
  const row = rows?.[0];
  if (!row) return { ok: true, removed: false, note: '记录不存在（可能已删除）' };

  if (row.path && String(row.path).startsWith('visitor/')) {
    try {
      await sbFetch(
        cfg,
        `/storage/v1/object/${BUCKET}/${row.path.split('/').map(encodeURIComponent).join('/')}`,
        { method: 'DELETE' }
      );
    } catch (err) {
      /* 404 = 文件已经不在了，记录照删；其他错误先抛出，避免产生孤儿 */
      if (Number(err?.status) !== 404) {
        throw Object.assign(new Error(`文件本体删除失败：${err.message}（记录未删除，可重试）`), { status: 502 });
      }
    }
  }

  await sbFetch(cfg, rest(PHOTOS_TABLE, `id=eq.${encodeURIComponent(id)}`), { method: 'DELETE' });
  return { ok: true, removed: true, path: row.path };
}

/* ---------------- 访客弹幕 ---------------- */

export async function listVisitorDanmaku() {
  const cfg = readSupabaseConfig();
  if (!cfg) throw notConfigured();
  const rows = await sbFetch(
    cfg,
    rest(DANMAKU_TABLE, `select=id,text,name,created_at&order=created_at.desc&limit=${LIMIT_DANMAKU}`)
  );
  return { ok: true, items: rows || [], count: rows?.length || 0, project: cfg.url };
}

export async function updateVisitorDanmaku({ id, text, name }) {
  const cfg = readSupabaseConfig();
  if (!cfg) throw notConfigured();
  if (!id || typeof id !== 'string') throw badRequest('缺少弹幕 id');

  const patch = {};
  if (text !== undefined) {
    const v = clean(text, 40);
    if (!CHECK.dmText(v)) throw badRequest('弹幕内容需 1–40 字');
    patch.text = v;
  }
  if (name !== undefined) {
    const v = clean(name, 16);
    if (!CHECK.dmName(v)) throw badRequest('署名过长（≤16 字）');
    patch.name = v;
  }
  if (!Object.keys(patch).length) throw badRequest('没有要修改的字段');

  await sbFetch(cfg, rest(DANMAKU_TABLE, `id=eq.${encodeURIComponent(id)}`), { method: 'PATCH', body: patch });
  return { ok: true };
}

export async function deleteVisitorDanmaku({ id }) {
  const cfg = readSupabaseConfig();
  if (!cfg) throw notConfigured();
  if (!id || typeof id !== 'string') throw badRequest('缺少弹幕 id');
  await sbFetch(cfg, rest(DANMAKU_TABLE, `id=eq.${encodeURIComponent(id)}`), { method: 'DELETE' });
  return { ok: true };
}

/* ---------------- 错误 ---------------- */

function notConfigured() {
  return Object.assign(
    new Error(
      '本机还没配置 Supabase 管理密钥：打开 tools/supabase.config.json，把 service_role key 填进 serviceKey 字段'
    ),
    { status: 400 }
  );
}

function badRequest(msg) {
  return Object.assign(new Error(msg), { status: 400 });
}
