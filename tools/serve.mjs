/**
 * serve.mjs — 零依赖静态服务器 + 本地发布接口
 *
 * 用法：node tools/serve.mjs [port] [--open]
 *
 * 三处关键行为：
 *   1. 端口被占用时自动往后顺延，不会"闪一下就退出"
 *   2. 只有监听成功之后才唤浏览器（--open），避免浏览器抢在服务器前面
 *   3. /api/append 与 /api/danmaku 是本机的写入通道：前台传照片 / 发弹幕直接写 UOS，
 *      密钥只在这个进程里，从不出现在任何响应中
 */
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { albumState, saveAlbum, appendPhotos, appendDanmaku, readDanmaku, replaceDanmaku, envStatus } from './publish.mjs';
import {
  adminStatus,
  listVisitorPhotos,
  updateVisitorPhoto,
  deleteVisitorPhoto,
  listVisitorDanmaku,
  updateVisitorDanmaku,
  deleteVisitorDanmaku,
} from './supabase-admin.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
const OPEN = args.includes('--open');
const startPort = Number(args.find((a) => /^\d+$/.test(a)) || 5173);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp3': 'audio/mpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

/* ---------------- 本机接口的守卫 ---------------- */

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const API_VERSION = 7;
let listeningPort = startPort;
let saving = false;

/* 弹幕写入是「读线上清单 → 合并 → 写回」，同一时间只跑一条；
   再加一个很短的最小间隔，挡住双击 / 并发标签页的重复提交。 */
let danmakuSaving = false;
let lastDanmakuAt = 0;

/**
 * 只允许本站页面调用。
 * 别的网站也能往 http://127.0.0.1 发 POST（CSRF / DNS rebinding），所以：
 *   · Host 必须是 127.0.0.1:<本端口> 或 localhost:<本端口> —— 挡 DNS rebinding
 *   · 写操作（POST）要求 Origin 精确等于本站，且必须是 application/json
 *     （自定义 Content-Type 会强制预检，预检不过浏览器不会发真请求）
 */
function hostOk(req) {
  const m = (req.headers.host || '').toLowerCase().match(/^(\[[^\]]+\]|[^:]+):(\d+)$/);
  return Boolean(m) && LOCAL_HOSTS.has(m[1]) && Number(m[2]) === listeningPort;
}

function originOk(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    const u = new URL(origin);
    return u.protocol === 'http:' && LOCAL_HOSTS.has(u.hostname) && Number(u.port || 80) === listeningPort;
  } catch {
    return false;
  }
}

function isLoopback(req) {
  const addr = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  return addr === '127.0.0.1' || addr === '::1';
}

function cors(res, origin) {
  res.setHeader('Access-Control-Allow-Origin', origin || 'null');
  res.setHeader('Vary', 'Origin');
}

/**
 * 回一个 JSON。
 * origin 只在「已经验证过确实是本站」时才传进来：403 响应不该给陌生来源
 * 带上 Access-Control-Allow-Origin，否则别人的页面能读到错误内容。
 */
function json(res, code, body, origin) {
  if (origin) cors(res, origin);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** 请求确实来自这台机器上的本站页面（回环地址 + Host 是本机本端口） */
function localRequest(req) {
  return isLoopback(req) && hostOk(req) && !proxied(req);
}

/**
 * 被隧道 / 反向代理转发进来的请求不算本机。
 * 这类工具一定会加上转发头，而它们把 Host 改写成 127.0.0.1:端口 之后，
 * 光看 Host 是分不出来的——后台和写接口都不能让这种请求过去。
 */
const PROXY_HEADERS = [
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'forwarded',
  'cf-connecting-ip',
  'true-client-ip',
];

function proxied(req) {
  return PROXY_HEADERS.some((h) => Boolean(req.headers[h]));
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * 「读 JSON → 调处理函数 → 统一回 JSON / 错误」的小封装，给访客内容管理接口用。
 */
async function withJsonBody(req, res, origin, fn) {
  if (!(req.headers['content-type'] || '').includes('application/json')) {
    return json(res, 415, { error: '需要 application/json' }, origin);
  }
  let payload;
  try {
    payload = JSON.parse(await readBody(req, 64 * 1024));
  } catch (err) {
    return json(res, 413, { ok: false, error: '请求体过大或不是合法 JSON：' + err.message }, origin);
  }
  try {
    return json(res, 200, await fn(payload), origin);
  } catch (err) {
    return json(res, Number(err?.status) || 502, { ok: false, error: err?.message || String(err) }, origin);
  }
}

/* ---------------- 接口 ---------------- */

async function handleApi(req, res, pathname) {
  const rawOrigin = req.headers.origin;
  /* 只有验证通过的来源才回显，其余一律当作「没有来源」处理 */
  const origin = rawOrigin && originOk(req) ? rawOrigin : null;

  if (!localRequest(req)) return json(res, 403, { error: '只接受本机访问' });

  if (req.method === 'OPTIONS') {
    if (!origin) return json(res, 403, { error: 'forbidden' });
    cors(res, origin);
    res.writeHead(204, {
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '600',
    });
    return res.end();
  }

  /* 读接口：同源 GET 不会带 Origin，允许为空；带了就必须是本站 */
  const isWrite = req.method === 'POST';
  if (isWrite ? !origin : rawOrigin && !origin) {
    return json(res, 403, { error: '只接受本机页面调用' });
  }

  /* 环境自检：uas 在不在、配置有没有。v 用来让页面识别「服务是不是旧版」 */
  if (pathname === '/api/status') {
    return json(res, 200, { ok: true, v: API_VERSION, ...envStatus(), supabaseAdmin: adminStatus() }, origin);
  }

  /* 线上现状：清单 + 桶里的文件（后台唯一的数据源） */
  if (pathname === '/api/state') {
    try {
      const state = await albumState();
      return json(res, state.ok ? 200 : 502, state, origin);
    } catch (err) {
      return json(res, 502, { ok: false, error: err.message }, origin);
    }
  }

  /* 前台「上传照片」：往相册末尾追加，直接写进 UOS */
  if (pathname === '/api/append' && req.method === 'POST') {
    if (saving) return json(res, 409, { error: '上一次保存还没结束' }, origin);
    if (!(req.headers['content-type'] || '').includes('application/json')) {
      return json(res, 415, { error: '需要 application/json' }, origin);
    }

    let payload;
    try {
      payload = JSON.parse(await readBody(req, 48 * 1024 * 1024));
    } catch (err) {
      return json(res, 413, { error: '请求体过大或不是合法 JSON：' + err.message }, origin);
    }

    saving = true;
    try {
      const uploads = Array.isArray(payload.uploads) ? payload.uploads : [];
      const result = await appendPhotos({ uploads });
      return json(
        res,
        200,
        { ok: true, added: result.addedNames, photos: result.photos, seconds: result.seconds },
        origin
      );
    } catch (err) {
      return json(res, 502, { ok: false, error: err?.message || String(err) }, origin);
    } finally {
      saving = false;
    }
  }

  /* 前台「发弹幕」：往 UOS 的 danmaku.json 末尾追加一条 */
  if (pathname === '/api/danmaku' && req.method === 'POST') {
    if (!(req.headers['content-type'] || '').includes('application/json')) {
      return json(res, 415, { error: '需要 application/json' }, origin);
    }

    let payload;
    try {
      payload = JSON.parse(await readBody(req, 16 * 1024));
    } catch (err) {
      return json(res, 413, { error: '请求体过大或不是合法 JSON：' + err.message }, origin);
    }

    const now = Date.now();
    if (now - lastDanmakuAt < 1200) {
      return json(res, 429, { ok: false, error: '发得太快了，缓一缓再发' }, origin);
    }
    if (danmakuSaving) {
      return json(res, 409, { ok: false, error: '上一条弹幕还在发送' }, origin);
    }

    danmakuSaving = true;
    try {
      const result = await appendDanmaku(payload || {});
      lastDanmakuAt = Date.now();
      return json(res, 200, { ok: true, item: result.item, count: result.count }, origin);
    } catch (err) {
      return json(
        res,
        Number(err?.status) || 502,
        { ok: false, error: err?.message || String(err) },
        origin
      );
    } finally {
      danmakuSaving = false;
    }
  }

  /* 后台「弹幕管理」：读整份线上弹幕清单 */
  if (pathname === '/api/danmaku/list' && req.method === 'GET') {
    try {
      const manifest = await readDanmaku();
      return json(res, 200, { ok: true, items: manifest.items, note: manifest.note }, origin);
    } catch (err) {
      return json(
        res,
        Number(err?.status) || 502,
        { ok: false, error: err?.message || String(err) },
        origin
      );
    }
  }

  /* 后台「弹幕管理」：整份覆盖保存（增 / 删 / 改都在这一步生效） */
  if (pathname === '/api/danmaku/save' && req.method === 'POST') {
    if (danmakuSaving) return json(res, 409, { ok: false, error: '上一次弹幕保存还没结束' }, origin);
    if (!(req.headers['content-type'] || '').includes('application/json')) {
      return json(res, 415, { error: '需要 application/json' }, origin);
    }

    let payload;
    try {
      payload = JSON.parse(await readBody(req, 512 * 1024));
    } catch (err) {
      return json(res, 413, { error: '请求体过大或不是合法 JSON：' + err.message }, origin);
    }

    danmakuSaving = true;
    try {
      const result = await replaceDanmaku(Array.isArray(payload?.items) ? payload.items : [], {
        note: typeof payload?.note === 'string' ? payload.note : '',
      });
      return json(res, 200, { ok: true, count: result.count }, origin);
    } catch (err) {
      return json(
        res,
        Number(err?.status) || 502,
        { ok: false, error: err?.message || String(err) },
        origin
      );
    } finally {
      danmakuSaving = false;
    }
  }

  /* 后台「访客内容管理」：读 Supabase 上的访客照片（service_role，绕过 RLS） */
  if (pathname === '/api/visitor/photos' && req.method === 'GET') {
    try {
      return json(res, 200, await listVisitorPhotos(), origin);
    } catch (err) {
      return json(res, Number(err?.status) || 502, { ok: false, error: err?.message || String(err) }, origin);
    }
  }

  if (pathname === '/api/visitor/photos/update' && req.method === 'POST') {
    return await withJsonBody(req, res, origin, (payload) => updateVisitorPhoto(payload || {}));
  }

  if (pathname === '/api/visitor/photos/delete' && req.method === 'POST') {
    return await withJsonBody(req, res, origin, (payload) => deleteVisitorPhoto(payload || {}));
  }

  /* 后台「访客内容管理」：读 Supabase 上的访客弹幕 */
  if (pathname === '/api/visitor/danmaku' && req.method === 'GET') {
    try {
      return json(res, 200, await listVisitorDanmaku(), origin);
    } catch (err) {
      return json(res, Number(err?.status) || 502, { ok: false, error: err?.message || String(err) }, origin);
    }
  }

  if (pathname === '/api/visitor/danmaku/update' && req.method === 'POST') {
    return await withJsonBody(req, res, origin, (payload) => updateVisitorDanmaku(payload || {}));
  }

  if (pathname === '/api/visitor/danmaku/delete' && req.method === 'POST') {
    return await withJsonBody(req, res, origin, (payload) => deleteVisitorDanmaku(payload || {}));
  }

  /* 保存整张相册到 UOS：以 NDJSON 流式回传日志 */
  if (pathname === '/api/save' && req.method === 'POST') {
    if (saving) return json(res, 409, { error: '上一次保存还没结束' }, origin);
    if (!(req.headers['content-type'] || '').includes('application/json')) {
      return json(res, 415, { error: '需要 application/json' }, origin);
    }

    let payload;
    try {
      payload = JSON.parse(await readBody(req, 48 * 1024 * 1024));
    } catch (err) {
      return json(res, 413, { error: '请求体过大或不是合法 JSON：' + err.message }, origin);
    }

    saving = true;
    cors(res, origin);
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    });
    const send = (o) => res.write(JSON.stringify(o) + '\n');

    try {
      const result = await saveAlbum({
        photos: Array.isArray(payload.photos) ? payload.photos : [],
        note: typeof payload.note === 'string' ? payload.note : '',
        uploads: Array.isArray(payload.uploads) ? payload.uploads : [],
        onLog: (text) => send({ type: 'log', text }),
      });
      send({ type: 'done', result });
    } catch (err) {
      send({ type: 'error', message: err?.message || String(err) });
    } finally {
      saving = false;
      res.end();
    }
    return;
  }

  return json(res, 404, { error: 'unknown api' }, origin);
}

/* ---------------- 静态文件 ---------------- */

/**
 * 后台三个文件只对本机开放。
 * 光靠前端那句 hostname 判断不够：只要有人把这个文件夹起起来、或者把
 * admin.html 传到静态托管上，页面本身就会露出来。这里在服务端直接挡掉，
 * 并且用 404 而不是 403 —— 不告诉对方「这里本来就有个后台」。
 */
const ADMIN_ONLY = new Set(['/admin.html', '/css/admin.css', '/js/admin.js']);

const server = http.createServer(async (req, res) => {
  /* 解码失败（例如 /%）不能让进程挂掉：以前这里直接抛 URIError，
     任何一个扫描器发一个畸形地址，整个站点就没了。 */
  let urlPath;
  try {
    urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('400 Bad Request');
    return;
  }

  if (urlPath.startsWith('/api/')) {
    try {
      await handleApi(req, res, urlPath);
    } catch (err) {
      if (!res.headersSent) json(res, 500, { error: err.message });
      else res.end();
    }
    return;
  }

  if (ADMIN_ONLY.has(urlPath) && !localRequest(req)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404 Not Found');
    return;
  }

  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const file = path.join(ROOT, rel);

  /* 只比字符串前缀是不够的：同级的 Christmas2\ 也能匹配上。
     改用相对路径判断，跳出根目录的一律拒掉。 */
  const inside = path.relative(ROOT, file);
  if (inside.startsWith('..') || path.isAbsolute(inside)) {
    res.writeHead(403).end('Forbidden');
    return;
  }

  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404 Not Found');
      return;
    }
    const headers = {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    };
    if (ADMIN_ONLY.has(urlPath)) {
      headers['Cache-Control'] = 'no-store';
      headers['X-Robots-Tag'] = 'noindex, nofollow';
    }
    res.writeHead(200, headers);
    fs.createReadStream(file).pipe(res);
  });
});

/* Windows 的 SO_REUSEADDR 允许两个进程绑同一个端口，所以不能指望 EADDRINUSE。
   改成先连一下：连得上说明已经有人占了，换下一个端口。 */
function isFree(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host: '127.0.0.1' });
    const done = (v) => {
      sock.destroy();
      resolve(v);
    };
    sock.once('connect', () => done(false));
    sock.once('error', () => done(true));
    sock.setTimeout(400, () => done(true));
  });
}

async function pickPort(start) {
  for (let p = start; p < start + 20; p++) {
    if (await isFree(p)) return p;
  }
  return start;
}

/* 端口上跑的是什么版本？
   { kind:'ok', v }      本站（v 是接口版本）
   { kind:'stale', v:0 } 本站旧版（连 404 都算）
   { kind:'other' }      别的程序
   false                 没人 */
function probeVersion(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/status', timeout: 700 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => {
        body += d;
        if (body.length > 4096) res.destroy();
      });
      res.on('end', () => {
        if (res.statusCode === 404) return resolve({ kind: 'stale', v: 0 });
        if (res.statusCode !== 200) return resolve({ kind: 'other', v: 0 });
        try {
          const info = JSON.parse(body);
          resolve({ kind: 'ok', v: Number(info.v) || 0 });
        } catch {
          resolve({ kind: 'other', v: 0 });
        }
      });
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function openBrowser(url) {
  if (process.env.NO_BROWSER) {
    console.log('  （NO_BROWSER 已设置，跳过打开浏览器）');
    return;
  }
  const [cmd, cmdArgs] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  try {
    spawn(cmd, cmdArgs, { detached: true, stdio: 'ignore' }).unref();
  } catch {
    /* 浏览器没打开也不影响服务本身 */
  }
}

/* 已经有一个「同版本」在跑，就别再起第二个，直接把浏览器指过去。
   只按端口 200 判断是不够的：旧进程同样会答 200，但缺接口——那才是「提示我是旧的」的根源。 */
if (OPEN) {
  let running = 0;
  let stalePort = 0;

  for (let p = startPort; p < startPort + 10; p++) {
    const info = await probeVersion(p);
    if (!info) continue;
    if (info.kind === 'ok' && info.v >= API_VERSION) {
      running = p;
      break;
    }
    if (!stalePort && (info.kind === 'stale' || info.kind === 'ok')) stalePort = p;
  }

  if (running) {
    const url = `http://127.0.0.1:${running}/`;
    console.log('\n  站点已经在运行了（v' + API_VERSION + '），直接打开：' + url + '\n');
    openBrowser(url);
    process.exit(0);
  }

  if (stalePort) {
    console.log('');
    console.log('  端口 ' + stalePort + ' 上是个旧版服务（接口版本低于 v' + API_VERSION + '），换端口启动。');
    console.log('  那个旧窗口可以关掉了。');
  }
}

function listen(port) {
  server.once('error', (err) => {
    console.error('\n  启动失败：' + err.message + '\n');
    process.exit(1);
  });

  server.listen(port, '127.0.0.1', () => {
    listeningPort = port;
    const url = `http://127.0.0.1:${port}/`;
    const st = envStatus();
    const sb = adminStatus();
    const uosNote = !st.uas
      ? '缺 tools/uas.exe'
      : !st.config
        ? '未配置（缺 tools/uos.config.json）'
        : '已就绪 · bucket ' + String(st.bucket).slice(0, 8);
    console.log('');
    console.log('  圣诞树已点亮  ->  ' + url);
    console.log('  照片后台      ->  ' + url + 'admin.html');
    console.log('  发布到 UOS    ->  ' + uosNote);
    console.log(
      '  访客管理      ->  ' +
        (sb.configured ? '已就绪 · 项目 ' + sb.project : '未配置（在 ' + sb.configPath + ' 里填 service_role key）')
    );
    console.log('');
    console.log('  这个窗口不要关，关掉网站就打不开了。按 Ctrl+C 停止。');
    console.log('');

    if (!OPEN) return;
    openBrowser(url);
  });
}

listen(await pickPort(startPort));
