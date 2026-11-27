/**
 * admin.js — 照片后台（UOS 专用）
 *
 * 数据只在 UOS 上：清单 photos.json 与图片 photos/* 都存在桶里，
 * 后台不碰本地文件夹、不需要任何目录授权。
 * 所有写操作都走本机的 /api/save，密钥只在本机的 tools/uos.config.json 里，
 * 由本地 Node 交给 uas.exe，浏览器从头到尾没见过它。
 */
import { CDN_ENTRY, CONFIG } from './config.js';
import { photoCache } from './photo-cache.js';

const IMAGE_RE = /\.(jpe?g|png|webp|avif|gif)$/i;
const MAX_EDGE = 1600;
const MAX_BYTES = 2 * 1024 * 1024;

/* 这一页只属于这台电脑：本机地址 + 本机服务都得在。
   服务端已经把 admin.html 对本机之外返回 404，这里再兜一层——
   万一把 admin.html 传到静态托管上，页面也不会显示任何相册内容。 */
const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname);

const state = {
  entries: [], // { src, name, text, url, bytes, blob?, isNew }
  note: '',
  dirty: false,
  busy: false,
  remote: { count: 0, bytes: 0, orphans: [], syncedAt: '' },
  dm: { items: [], note: '', loaded: false, dirty: false, busy: false },
  visitor: {
    loaded: false,
    busy: false,
    tab: 'photos', // 'photos' | 'dm'
    photos: [],
    danmaku: [],
    configured: false,
  },
};

const uos = { ready: false, busy: false };

const $ = (id) => document.getElementById(id);
const el = {
  bucket: $('bucket'),
  status: $('status'),
  count: $('count'),
  size: $('size'),
  orphan: $('orphan'),
  remote: $('remote'),
  list: $('list'),
  loading: $('loading'),
  failed: $('failed'),
  drop: $('drop'),
  btnSave: $('btn-save'),
  btnReload: $('btn-reload'),
  fileInput: $('file-input'),
  toast: $('toast'),
  chip: $('uos'),
  chipText: $('uos-text'),
  pub: $('pub'),
  pubTitle: $('pub-title'),
  pubMeta: $('pub-meta'),
  pubLog: $('pub-log'),
  pubClose: $('pub-close'),
  /* 弹幕管理 */
  dmSection: $('dm-section'),
  dmCount: $('dm-count'),
  dmList: $('dm-list'),
  dmEmpty: $('dm-empty'),
  dmText: $('dm-text'),
  dmName: $('dm-name'),
  btnDmAdd: $('btn-dm-add'),
  btnDmSave: $('btn-dm-save'),
  btnDmReload: $('btn-dm-reload'),
  /* 访客内容管理 */
  visitorSection: $('visitor-section'),
  visitorCount: $('visitor-count'),
  visitorChip: $('visitor-chip'),
  visitorChipText: $('visitor-chip-text'),
  visitorHint: $('visitor-hint'),
  visitorList: $('visitor-list'),
  visitorEmpty: $('visitor-empty'),
  tabVisitorPhotos: $('tab-visitor-photos'),
  tabVisitorDm: $('tab-visitor-dm'),
  btnVisitorReload: $('btn-visitor-reload'),
};

/* ---------------- 小工具 ---------------- */

let toastTimer = 0;
function toast(msg, bad = false) {
  el.toast.textContent = msg;
  el.toast.classList.toggle('is-bad', bad);
  el.toast.classList.add('is-in');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('is-in'), 2400);
}

const stem = (n) => n.replace(/\.[^.]+$/, '');
const ext = (n) => (n.match(/\.[^.]+$/) || ['.jpg'])[0].toLowerCase();

function slug(name) {
  return (
    stem(name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28) || 'photo'
  );
}

function uniqueName(base) {
  const taken = new Set(state.entries.map((e) => e.src.replace(/^photos\//, '')));
  let n = base;
  let i = 2;
  while (taken.has(n)) {
    n = base.replace(/(\.[^.]+)$/, `-${i}$1`);
    i += 1;
  }
  return n;
}

function setDirty(v) {
  state.dirty = v;
  el.btnSave.disabled = !v || state.busy || !uos.ready;
  el.status.textContent = v ? '有未保存的改动' : '与线上一致';
  el.btnSave.classList.toggle('is-dirty', v);
}

function syncButtons() {
  el.btnSave.disabled = !state.dirty || state.busy || !uos.ready;
  el.btnSave.textContent = state.busy ? '保存中…' : '保存到 UOS';
  el.drop.classList.toggle('is-disabled', state.busy);
}

/* ---------------- UOS 通道自检 ---------------- */

function setChip(text, kind, title) {
  el.chip.className = 'chip' + (kind ? ' is-' + kind : '');
  el.chipText.textContent = text;
  if (title) el.chip.title = title;
}

async function probeUos() {
  setChip('检测中…');
  try {
    const res = await fetch('/api/status', { cache: 'no-store' });

    /* 服务在，但没有这个接口 = 那是旧版本的进程（静态文件照跑，后台接口没有） */
    if (res.status === 404) {
      uos.ready = false;
      setChip('服务是旧版', 'warn', '这个端口上的 Node 进程还是旧版本');
      fail(
        '本地服务还是旧版本：页面和图片能打开，但它没有后台需要的 /api 接口。\n' +
          '把那个黑窗口关掉，重新双击 start.bat（它会自动换一个端口启动新版）。'
      );
      syncButtons();
      return false;
    }
    if (!res.ok) throw new Error('HTTP ' + res.status);

    const s = await res.json();
    uos.ready = Boolean(s.uas && s.config);
    state.visitor.configured = Boolean(s.supabaseAdmin?.configured);
    if (uos.ready) {
      setChip('UOS 就绪', 'on', `bucket ${s.bucket}\n凭据：${s.configPath}`);
      el.bucket.textContent = s.bucket ? s.bucket.slice(0, 8) + '…' : '—';
      el.bucket.title = s.bucket || '';
    } else {
      const miss = !s.uas ? '缺少 tools/uas.exe' : '缺少 tools/uos.config.json';
      setChip('UOS 未配置', 'warn', miss);
      fail('本机通道没配好：' + miss);
    }
  } catch {
    uos.ready = false;
    setChip('本机服务未响应', 'bad', '双击 start.bat 启动服务后，通过 http://127.0.0.1 打开本页');
    fail(
      '连不上本机服务（请求根本没到）。\n' +
        '请确认：① start.bat 的黑窗口还开着；② 浏览器地址是 http://127.0.0.1:端口/admin.html，不是 file:// 打开的。'
    );
  }
  syncButtons();
  return uos.ready;
}

function fail(msg) {
  el.loading.hidden = true;
  el.failed.hidden = false;
  el.failed.textContent = msg;
  el.drop.classList.add('is-disabled');
}

/* ---------------- 读取：以 UOS 为准 ---------------- */

async function load() {
  el.loading.hidden = false;
  el.failed.hidden = true;
  el.list.innerHTML = '';
  el.drop.classList.remove('is-disabled');

  try {
    const res = await fetch('/api/state', { cache: 'no-store' });
    const s = await res.json();
    if (!res.ok || !s.ok) throw new Error(s.error || '读取失败');

    state.note = s.manifest?.note || '';
    state.entries = (s.manifest?.photos || []).map((p) => ({
      src: p.src,
      name: p.name || '',
      text: p.text || '',
      url: CDN_ENTRY(p.src.replace(/^\.?\//, '')),
      bytes: (s.files || []).find((f) => f.path === p.src)?.size || 0,
      isNew: false,
    }));
    state.remote = {
      count: s.count || 0,
      bytes: s.bytes || 0,
      orphans: s.orphans || [],
      syncedAt: s.syncedAt || '',
    };

    /* 缩略图先看本地缓存，只有新图才去 CDN 取（每次打开都重下 1MB 太浪费） */
    if (photoCache.supported && state.entries.length) {
      const items = state.entries.map((e) => ({ key: e.src, url: e.url, fp: String(e.bytes || 0) }));
      const cached = await photoCache.hydrate(items, { concurrency: 3 });
      state.entries.forEach((e) => {
        const blobUrl = cached.get(e.src);
        if (blobUrl) e.url = blobUrl;
      });
      photoCache.prune(new Map(items.map((i) => [i.key, i.fp])));
    }

    el.loading.hidden = true;
    setDirty(false);
    render();
  } catch (err) {
    fail('读取 UOS 失败：' + (err?.message || err));
  }
}

/* ---------------- 渲染 ---------------- */

function render() {
  el.list.innerHTML = '';
  const frag = document.createDocumentFragment();

  state.entries.forEach((entry, i) => {
    const card = document.createElement('div');
    card.className = 'card';
    card.draggable = true;
    card.dataset.i = String(i);

    const idx = document.createElement('div');
    idx.className = 'card__idx';
    idx.textContent = String(i + 1).padStart(2, '0');
    idx.title = '按住拖动可以调整顺序';

    const thumb = document.createElement('img');
    thumb.className = 'card__thumb';
    thumb.loading = 'lazy';
    thumb.alt = entry.name || '';
    thumb.src = entry.url;

    const body = document.createElement('div');
    body.className = 'card__body';

    const src = document.createElement('div');
    src.className = 'card__src';
    src.textContent = entry.src;
    if (entry.isNew) {
      const tag = document.createElement('span');
      tag.className = 'card__tag';
      tag.textContent = '待上传';
      src.appendChild(tag);
    }
    body.appendChild(src);

    const inputs = document.createElement('div');
    inputs.className = 'card__inputs';

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.placeholder = '署名（可选）';
    nameInput.value = entry.name;
    nameInput.maxLength = 16;
    nameInput.addEventListener('input', () => {
      entry.name = nameInput.value;
      setDirty(true);
    });

    const textInput = document.createElement('input');
    textInput.type = 'text';
    textInput.placeholder = '想说的话（可选）';
    textInput.value = entry.text;
    textInput.maxLength = 40;
    textInput.addEventListener('input', () => {
      entry.text = textInput.value;
      setDirty(true);
    });

    inputs.append(nameInput, textInput);
    body.appendChild(inputs);

    const actions = document.createElement('div');
    actions.className = 'card__actions';
    const up = mkBtn('↑', '上移', () => move(i, -1), i === 0);
    const down = mkBtn('↓', '下移', () => move(i, 1), i === state.entries.length - 1);
    const del = mkBtn('✕', '从相册移除', () => removeEntry(i), false);
    del.classList.add('btn--danger');
    actions.append(up, down, del);

    card.append(idx, thumb, body, actions);
    bindDrag(card, i);
    frag.appendChild(card);
  });

  el.list.appendChild(frag);
  paintStats();
}

function mkBtn(label, title, onClick, disabled) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn btn--icon';
  b.textContent = label;
  b.title = title;
  b.disabled = disabled;
  b.addEventListener('click', onClick);
  return b;
}

function paintStats() {
  const total = state.entries.reduce((n, e) => n + (e.bytes || 0), 0);
  el.count.textContent = `${state.entries.length} 张`;
  el.size.textContent = total ? `约 ${(total / 1048576).toFixed(1)} MB` : '';

  const orphans = state.remote.orphans || [];
  el.orphan.textContent = orphans.length ? `线上有 ${orphans.length} 个文件不在相册里，保存时清掉` : '';

  el.remote.hidden = false;
  el.remote.textContent = state.remote.count
    ? `线上 ${state.remote.count} 张 · ${(state.remote.bytes / 1048576).toFixed(1)} MB`
    : '线上还是空的';
  el.remote.title = state.remote.syncedAt ? '最后同步：' + state.remote.syncedAt : '';
}

function move(from, delta) {
  const to = from + delta;
  if (to < 0 || to >= state.entries.length) return;
  const [item] = state.entries.splice(from, 1);
  state.entries.splice(to, 0, item);
  setDirty(true);
  render();
}

function removeEntry(i) {
  const [gone] = state.entries.splice(i, 1);
  if (gone?.url?.startsWith('blob:')) URL.revokeObjectURL(gone.url);
  setDirty(true);
  render();
  toast(`已从相册移除，保存后线上也会删掉`);
}

/* ---------------- 拖动排序 ---------------- */

let dragFrom = -1;

/** 拖进来的是文件（不是卡片）——卡片排序要让路给「拖拽添加」 */
function isFileDrag(e) {
  return [...(e.dataTransfer?.types || [])].includes('Files');
}

function bindDrag(card, i) {
  card.addEventListener('dragstart', (e) => {
    if (isFileDrag(e)) return;
    dragFrom = i;
    card.classList.add('is-drag');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(i));
  });
  card.addEventListener('dragend', () => {
    card.classList.remove('is-drag');
    document.querySelectorAll('.card.is-over').forEach((n) => n.classList.remove('is-over'));
  });
  card.addEventListener('dragover', (e) => {
    if (isFileDrag(e)) return;
    e.preventDefault();
    card.classList.add('is-over');
  });
  card.addEventListener('dragleave', () => card.classList.remove('is-over'));
  card.addEventListener('drop', (e) => {
    if (isFileDrag(e)) return; // 交给全局的拖拽添加
    e.preventDefault();
    card.classList.remove('is-over');
    const from = dragFrom >= 0 ? dragFrom : Number(e.dataTransfer.getData('text/plain'));
    if (!Number.isFinite(from) || from === i) return;
    const [item] = state.entries.splice(from, 1);
    state.entries.splice(i, 0, item);
    dragFrom = -1;
    setDirty(true);
    render();
  });
}

/* ---------------- 新增照片 ---------------- */

async function addFiles(fileList) {
  const files = [...fileList].filter((f) => IMAGE_RE.test(f.name) || /^image\//.test(f.type));
  if (!files.length) {
    toast('没识别到图片（JPG / PNG / WebP）', true);
    return;
  }

  toast(`正在压缩 ${files.length} 张…`);
  for (const file of files) {
    const blob = await compress(file);
    if (!blob) {
      toast(`跳过：${file.name}`, true);
      continue;
    }
    const name = uniqueName(`${slug(file.name || 'photo')}${ext(file.name || 'x.jpg')}`);
    state.entries.push({
      src: `photos/${name}`,
      name: '',
      text: '',
      url: URL.createObjectURL(blob),
      bytes: blob.size,
      blob,
      isNew: true,
      fileName: name,
    });
  }

  setDirty(true);
  render();
  toast(`已加入 ${files.length} 张，点右上角保存到 UOS`, false);
}

/** 缩到最长边 1600、JPEG，必要时继续降质量，直到 ≤2MB */
async function compress(file) {
  try {
    const bmp = await createImageBitmap(file);
    let scale = Math.min(1, MAX_EDGE / Math.max(bmp.width, bmp.height));
    let out = null;

    for (let round = 0; round < 4 && !out; round++) {
      const w = Math.max(1, Math.round(bmp.width * scale));
      const h = Math.max(1, Math.round(bmp.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d').drawImage(bmp, 0, 0, w, h);

      for (const q of [0.82, 0.72, 0.6]) {
        const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', q));
        if (blob && blob.size <= MAX_BYTES) {
          out = blob;
          break;
        }
      }
      scale *= 0.75;
    }

    bmp.close?.();
    return out;
  } catch {
    return file.size <= MAX_BYTES ? file : null;
  }
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error('读取图片失败'));
    fr.readAsDataURL(blob);
  });
}

/* ---------------- 保存到 UOS ---------------- */

function openPub() {
  el.pub.hidden = false;
  document.body.classList.add('has-pub');
  el.pubLog.textContent = '';
  el.pubTitle.textContent = '保存到 UOS';
  el.pubMeta.textContent = '准备中…';
  el.pubMeta.className = 'pub__meta';
}

function pubLine(text, kind) {
  const span = document.createElement('span');
  if (kind) span.className = 'ln-' + kind;
  span.textContent = text + '\n';
  el.pubLog.appendChild(span);
  el.pubLog.scrollTop = el.pubLog.scrollHeight;
}

async function save() {
  if (state.busy || !uos.ready) return;
  if (!state.entries.length) {
    toast('相册是空的，先拖几张照片进来', true);
    return;
  }

  openPub();
  state.busy = true;
  syncButtons();
  setDirty(state.dirty); // 刷新按钮禁用状态

  try {
    pubLine('整理待上传的图片…');
    const uploads = [];
    for (const e of state.entries) {
      if (!e.isNew || !e.blob) continue;
      const dataUrl = await blobToDataUrl(e.blob);
      uploads.push({ name: e.fileName, dataUrl });
      pubLine(`  ${e.fileName} · ${(e.blob.size / 1024).toFixed(0)} KB`);
    }
    if (!uploads.length) pubLine('  没有新图，只更新顺序与文案');

    pubLine(`提交到本机通道 · 共 ${state.entries.length} 条…`);

    const res = await fetch('/api/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        note: state.note,
        photos: state.entries.map((e) => ({ src: e.src, name: e.name || '', text: e.text || '' })),
        uploads,
      }),
    });

    if (!res.ok) {
      const info = await res.json().catch(() => ({}));
      throw new Error(info.error || `本机接口返回 ${res.status}`);
    }
    if (!res.body) throw new Error('当前浏览器不支持流式响应');

    /* NDJSON：一行一个事件 */
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let result = null;

    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });

      let cut;
      while ((cut = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, cut).trim();
        buf = buf.slice(cut + 1);
        if (!line) continue;

        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }

        if (msg.type === 'log') pubLine('  ' + msg.text);
        else if (msg.type === 'done') result = msg.result;
        else if (msg.type === 'error') throw new Error(msg.message);
      }
    }

    if (!result) throw new Error('保存没有返回结果');

    /* 本地状态对齐线上 */
    state.entries.forEach((e) => {
      if (e.isNew) {
        e.isNew = false;
        e.blob = null;
      }
      e.bytes = e.bytes || 0;
    });
    state.remote = {
      count: result.photos,
      bytes: state.remote.bytes + result.sentBytes,
      orphans: [],
      syncedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
    };

    const kb = (result.sentBytes / 1024).toFixed(0);
    const bits = [];
    if (result.added.length) bits.push(`新增 ${result.added.length}`);
    if (result.replaced.length) bits.push(`替换 ${result.replaced.length}`);
    if (result.deleted.length) bits.push(`删掉 ${result.deleted.length}`);
    pubLine(`完成：${result.photos} 张 · 上传 ${kb} KB · ${result.seconds}s` + (bits.length ? ` · ${bits.join(' / ')}` : ''), 'ok');
    pubLine('线上清单：' + result.manifestUrl, 'key');

    el.pubTitle.textContent = '已保存';
    el.pubMeta.textContent = `${result.photos} 张 · ${result.seconds}s`;
    el.pubMeta.className = 'pub__meta is-ok';

    setDirty(false);
    render();
    toast('已保存到 UOS（线上约 1–4 分钟生效）');
  } catch (err) {
    pubLine('保存失败：' + (err?.message || err), 'bad');
    if (/Failed to fetch|NetworkError/i.test(String(err))) {
      pubLine('  → 本机服务没响应，确认 start.bat 的窗口还开着', 'bad');
    }
    el.pubTitle.textContent = '保存失败';
    el.pubMeta.textContent = '';
    el.pubMeta.className = 'pub__meta is-bad';
    toast('保存失败，看下面的日志', true);
  } finally {
    state.busy = false;
    syncButtons();
    setDirty(state.dirty);
  }
}

/* ---------------- 弹幕管理 ---------------- */

function setDmDirty(v) {
  state.dm.dirty = v;
  el.btnDmSave.disabled = !v || state.dm.busy || !uos.ready;
  el.btnDmSave.textContent = state.dm.busy ? '保存中…' : '保存弹幕到 UOS';
  el.btnDmSave.classList.toggle('is-dirty', v);
}

async function loadDanmaku() {
  el.dmSection.hidden = false;
  el.dmEmpty.hidden = false;
  el.dmEmpty.textContent = '正在读取线上弹幕…';
  el.dmList.innerHTML = '';

  try {
    const res = await fetch('/api/danmaku/list', { cache: 'no-store' });
    const s = await res.json();
    if (!res.ok || !s.ok) throw new Error(s.error || `接口返回 ${res.status}`);
    state.dm.items = (s.items || []).map((item) => ({ ...item, isNew: false }));
    state.dm.note = typeof s.note === 'string' ? s.note : '';
    state.dm.loaded = true;
    setDmDirty(false);
    renderDanmaku();
  } catch (err) {
    state.dm.loaded = false;
    el.dmEmpty.textContent = '弹幕读取失败：' + (err?.message || err);
  }
}

function renderDanmaku() {
  el.dmCount.textContent = state.dm.loaded ? `线上 ${state.dm.items.length} 条` : '';
  el.dmList.innerHTML = '';

  if (!state.dm.loaded) {
    el.dmEmpty.hidden = false;
    return;
  }
  if (!state.dm.items.length) {
    el.dmEmpty.hidden = false;
    el.dmEmpty.textContent = '线上还没有弹幕，在上方写一条添加吧。';
    setDmDirty(state.dm.dirty);
    return;
  }
  el.dmEmpty.hidden = true;

  const frag = document.createDocumentFragment();
  state.dm.items.forEach((item, i) => {
    const row = document.createElement('div');
    row.className = 'dm__row';

    const idx = document.createElement('span');
    idx.className = 'dm__idx';
    idx.textContent = String(i + 1).padStart(2, '0');

    const body = document.createElement('div');
    body.className = 'dm__body';

    const src = document.createElement('div');
    src.className = 'dm__meta';
    src.textContent = item.id;
    if (item.isNew) {
      const tag = document.createElement('span');
      tag.className = 'card__tag';
      tag.textContent = '待上传';
      src.appendChild(tag);
    }
    body.appendChild(src);

    const inputs = document.createElement('div');
    inputs.className = 'dm__inputs';

    const textInput = document.createElement('input');
    textInput.type = 'text';
    textInput.placeholder = '弹幕内容';
    textInput.maxLength = CONFIG.danmaku.maxLength;
    textInput.value = item.text;
    textInput.addEventListener('input', () => {
      item.text = textInput.value;
      setDmDirty(true);
    });

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.placeholder = '署名（可选）';
    nameInput.maxLength = CONFIG.danmaku.maxNameLength;
    nameInput.value = item.name || '';
    nameInput.addEventListener('input', () => {
      item.name = nameInput.value;
      setDmDirty(true);
    });

    inputs.append(textInput, nameInput);
    body.appendChild(inputs);
    row.append(idx, body);

    const actions = document.createElement('div');
    actions.className = 'card__actions';
    const del = mkBtn('✕', '删除这条弹幕', () => {
      state.dm.items.splice(i, 1);
      setDmDirty(true);
      renderDanmaku();
      toast('已删除，保存后线上也会删掉');
    });
    del.classList.add('btn--danger');
    actions.appendChild(del);
    row.appendChild(actions);

    frag.appendChild(row);
  });

  el.dmList.appendChild(frag);
  setDmDirty(state.dm.dirty);
}

function addDanmaku() {
  const text = state.dm.loaded ? el.dmText.value.replace(/\s+/g, ' ').trim() : '';
  if (!text) {
    toast('先写点弹幕内容', true);
    el.dmText.focus();
    return;
  }
  if (state.dm.items.length >= CONFIG.danmaku.maxItems) {
    toast(`线上最多保留 ${CONFIG.danmaku.maxItems} 条，先删几条再加`, true);
    return;
  }

  state.dm.items.push({
    id: `dm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    text: text.slice(0, CONFIG.danmaku.maxLength),
    name: el.dmName.value.replace(/\s+/g, ' ').trim().slice(0, CONFIG.danmaku.maxNameLength),
    ts: Date.now(),
    isNew: true,
  });
  el.dmText.value = '';
  el.dmName.value = '';
  setDmDirty(true);
  renderDanmaku();
  toast('已加入列表，点「保存弹幕到 UOS」后线上才生效');
}

async function saveDanmaku() {
  if (state.dm.busy || !uos.ready || !state.dm.loaded) return;
  state.dm.busy = true;
  setDmDirty(state.dm.dirty);
  el.btnDmSave.textContent = '保存中…';

  try {
    const res = await fetch('/api/danmaku/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        note: state.dm.note,
        items: state.dm.items.map(({ id, text, name, ts }) => ({ id, text, name, ts })),
      }),
    });
    const s = await res.json().catch(() => ({}));
    if (!res.ok || !s.ok) throw new Error(s.error || `接口返回 ${res.status}`);

    state.dm.items.forEach((item) => (item.isNew = false));
    setDmDirty(false);
    renderDanmaku();
    toast(`已保存 ${s.count} 条弹幕到 UOS（线上约 1–4 分钟生效）`);
  } catch (err) {
    toast('弹幕保存失败：' + (err?.message || err), true);
  } finally {
    state.dm.busy = false;
    setDmDirty(state.dm.dirty);
  }
}

/* ---------------- 访客内容管理（Supabase，改删立即生效） ---------------- */

function fmtTime(iso) {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  } catch {
    return '';
  }
}

function visitorUrl(path) {
  const base = (CONFIG.supabase?.url || '').replace(/\/+$/, '');
  if (!base || !path) return '';
  const seg = String(path).split('/').map(encodeURIComponent).join('/');
  return `${base}/storage/v1/object/public/${CONFIG.supabase.bucket}/${seg}`;
}

function setVisitorChip() {
  el.visitorChip.className = 'chip' + (state.visitor.configured ? ' is-on' : ' is-warn');
  el.visitorChipText.textContent = state.visitor.configured ? 'Supabase 就绪' : '未配置密钥';
  el.visitorChip.title = state.visitor.configured
    ? '用本机保存的 service_role key 管理，密钥不出这台电脑'
    : `打开 tools/supabase.config.json，把 service_role key 填进 serviceKey 字段后重启服务`;
}

async function loadVisitor() {
  el.visitorSection.hidden = false;
  el.visitorEmpty.hidden = false;
  el.visitorEmpty.textContent = '正在读取云端访客内容…';
  el.visitorList.innerHTML = '';
  setVisitorChip();

  try {
    const [pRes, dRes] = await Promise.all([
      fetch('/api/visitor/photos', { cache: 'no-store' }),
      fetch('/api/visitor/danmaku', { cache: 'no-store' }),
    ]);
    const p = await pRes.json().catch(() => ({}));
    const d = await dRes.json().catch(() => ({}));
    if (!pRes.ok || !p.ok) throw new Error(p.error || `照片接口返回 ${pRes.status}`);
    if (!dRes.ok || !d.ok) throw new Error(d.error || `弹幕接口返回 ${dRes.status}`);

    state.visitor.photos = (p.items || []).map((it) => ({ ...it, url: visitorUrl(it.path) }));
    state.visitor.danmaku = d.items || [];
    state.visitor.loaded = true;
    renderVisitor();
  } catch (err) {
    state.visitor.loaded = false;
    el.visitorEmpty.textContent = '访客内容读取失败：' + (err?.message || err);
  }
}

function renderVisitor() {
  const photos = state.visitor.photos.length;
  const dm = state.visitor.danmaku.length;
  el.visitorCount.textContent = state.visitor.loaded
    ? `照片 ${photos} 张 · 弹幕 ${dm} 条`
    : '';
  el.visitorList.innerHTML = '';
  el.tabVisitorPhotos.classList.toggle('is-active', state.visitor.tab === 'photos');
  el.tabVisitorDm.classList.toggle('is-active', state.visitor.tab === 'dm');

  if (!state.visitor.loaded) {
    el.visitorEmpty.hidden = false;
    return;
  }

  if (state.visitor.tab === 'photos') {
    if (!photos) {
      el.visitorEmpty.hidden = false;
      el.visitorEmpty.textContent = '云端还没有访客照片。朋友从网站上传后会出现在这里。';
      return;
    }
    el.visitorEmpty.hidden = true;
    const frag = document.createDocumentFragment();
    state.visitor.photos.forEach((item) => {
      const card = document.createElement('div');
      card.className = 'dm__row visitor__row';

      const thumb = document.createElement('img');
      thumb.className = 'visitor__thumb';
      thumb.loading = 'lazy';
      thumb.alt = '';
      thumb.src = item.url || '';

      const body = document.createElement('div');
      body.className = 'dm__body';

      const meta = document.createElement('div');
      meta.className = 'dm__meta';
      meta.textContent = `${fmtTime(item.created_at)} · ${(item.size / 1024).toFixed(0)} KB · ${item.path}`;
      body.appendChild(meta);

      const inputs = document.createElement('div');
      inputs.className = 'dm__inputs';

      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.placeholder = '署名（可选）';
      nameInput.maxLength = 16;
      nameInput.value = item.name || '';

      const textInput = document.createElement('input');
      textInput.type = 'text';
      textInput.placeholder = '想说的话（可选）';
      textInput.maxLength = 40;
      textInput.value = item.text || '';

      inputs.append(nameInput, textInput);
      body.appendChild(inputs);
      card.append(thumb, body);

      const actions = document.createElement('div');
      actions.className = 'card__actions';

      const save = mkBtn('存', '保存修改（立即生效）', async () => {
        save.disabled = true;
        try {
          const res = await fetch('/api/visitor/photos/update', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: item.id, name: nameInput.value, text: textInput.value }),
          });
          const s = await res.json().catch(() => ({}));
          if (!res.ok || !s.ok) throw new Error(s.error || `接口返回 ${res.status}`);
          item.name = nameInput.value.trim();
          item.text = textInput.value.trim();
          toast('已保存修改');
        } catch (err) {
          toast('保存失败：' + (err?.message || err), true);
        } finally {
          save.disabled = false;
        }
      });
      const del = mkBtn('✕', '删除这张照片（含云端文件，不可恢复）', () => {
        if (!confirm('确定删除这张访客照片？云端文件与记录会一起删除，不可恢复。')) return;
        void visitorDelete('/api/visitor/photos/delete', item.id, () => {
          state.visitor.photos = state.visitor.photos.filter((x) => x.id !== item.id);
          renderVisitor();
        });
      });
      del.classList.add('btn--danger');
      actions.append(save, del);
      card.appendChild(actions);

      frag.appendChild(card);
    });
    el.visitorList.appendChild(frag);
    return;
  }

  /* 访客弹幕 */
  if (!dm) {
    el.visitorEmpty.hidden = false;
    el.visitorEmpty.textContent = '云端还没有访客弹幕。朋友从网站发送后会出现在这里。';
    return;
  }
  el.visitorEmpty.hidden = true;
  const frag = document.createDocumentFragment();
  state.visitor.danmaku.forEach((item) => {
    const row = document.createElement('div');
    row.className = 'dm__row';

    const body = document.createElement('div');
    body.className = 'dm__body';

    const meta = document.createElement('div');
    meta.className = 'dm__meta';
    meta.textContent = fmtTime(item.created_at);
    body.appendChild(meta);

    const inputs = document.createElement('div');
    inputs.className = 'dm__inputs';

    const textInput = document.createElement('input');
    textInput.type = 'text';
    textInput.placeholder = '弹幕内容';
    textInput.maxLength = 40;
    textInput.value = item.text || '';

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.placeholder = '署名（可选）';
    nameInput.maxLength = 16;
    nameInput.value = item.name || '';

    inputs.append(textInput, nameInput);
    body.appendChild(inputs);
    row.appendChild(body);

    const actions = document.createElement('div');
    actions.className = 'card__actions';

    const save = mkBtn('存', '保存修改（立即生效）', async () => {
      save.disabled = true;
      try {
        const res = await fetch('/api/visitor/danmaku/update', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: item.id, text: textInput.value, name: nameInput.value }),
        });
        const s = await res.json().catch(() => ({}));
        if (!res.ok || !s.ok) throw new Error(s.error || `接口返回 ${res.status}`);
        item.text = textInput.value.trim();
        item.name = nameInput.value.trim();
        toast('已保存修改');
      } catch (err) {
        toast('保存失败：' + (err?.message || err), true);
      } finally {
        save.disabled = false;
      }
    });
    const del = mkBtn('✕', '删除这条弹幕', () => {
      if (!confirm('确定删除这条访客弹幕？')) return;
      void visitorDelete('/api/visitor/danmaku/delete', item.id, () => {
        state.visitor.danmaku = state.visitor.danmaku.filter((x) => x.id !== item.id);
        renderVisitor();
      });
    });
    del.classList.add('btn--danger');
    actions.append(save, del);
    row.appendChild(actions);

    frag.appendChild(row);
  });
  el.visitorList.appendChild(frag);
}

async function visitorDelete(api, id, onSuccess) {
  try {
    const res = await fetch(api, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    const s = await res.json().catch(() => ({}));
    if (!res.ok || !s.ok) throw new Error(s.error || `接口返回 ${res.status}`);
    toast('已删除');
    onSuccess?.();
  } catch (err) {
    toast('删除失败：' + (err?.message || err), true);
  }
}

/* ---------------- 事件绑定 ---------------- */

el.btnSave.addEventListener('click', save);

el.drop.addEventListener('click', () => el.fileInput.click());
el.drop.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    el.fileInput.click();
  }
});

el.fileInput.addEventListener('change', async (e) => {
  await addFiles(e.target.files);
  el.fileInput.value = '';
});

el.btnReload.addEventListener('click', async () => {
  if (state.dirty && !confirm('有未保存的改动，重新载入会丢弃它们。继续？')) return;
  state.entries.forEach((e) => e.url && e.url.startsWith('blob:') && URL.revokeObjectURL(e.url));
  await load();
  toast('已从 UOS 重新载入');
});

el.pubClose.addEventListener('click', () => {
  el.pub.hidden = true;
  document.body.classList.remove('has-pub');
});

/* 弹幕管理 */
el.btnDmAdd.addEventListener('click', addDanmaku);
el.btnDmSave.addEventListener('click', saveDanmaku);
el.btnDmReload.addEventListener('click', async () => {
  if (state.dm.dirty && !confirm('弹幕有未保存的改动，重新载入会丢弃它们。继续？')) return;
  await loadDanmaku();
  toast('已重新载入线上弹幕');
});
[el.dmText, el.dmName].forEach((node) =>
  node.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addDanmaku();
    }
  })
);

/* 访客内容管理 */
el.tabVisitorPhotos.addEventListener('click', () => {
  state.visitor.tab = 'photos';
  renderVisitor();
});
el.tabVisitorDm.addEventListener('click', () => {
  state.visitor.tab = 'dm';
  renderVisitor();
});
el.btnVisitorReload.addEventListener('click', async () => {
  await loadVisitor();
  toast('已重新载入云端访客内容');
});

/* ---------------- 拖拽添加 ---------------- */

let dragDepth = 0;

function clearDragUi() {
  dragDepth = 0;
  document.body.classList.remove('is-file-drag');
  el.drop.classList.remove('is-over');
}

window.addEventListener('dragenter', (e) => {
  if (!uos.ready || state.busy || !isFileDrag(e)) return;
  e.preventDefault();
  dragDepth += 1;
  document.body.classList.add('is-file-drag');
});

window.addEventListener('dragover', (e) => {
  if (!uos.ready || state.busy || !isFileDrag(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  const onDrop = e.target === el.drop || el.drop.contains(e.target);
  el.drop.classList.toggle('is-over', onDrop);
});

window.addEventListener('dragleave', (e) => {
  if (!uos.ready || !isFileDrag(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) clearDragUi();
});

window.addEventListener('drop', async (e) => {
  if (!uos.ready || state.busy || !isFileDrag(e)) return;
  e.preventDefault();
  clearDragUi();
  if (!e.dataTransfer?.files?.length) {
    toast('没有识别到图片文件', true);
    return;
  }
  await addFiles(e.dataTransfer.files);
});

window.addEventListener('beforeunload', (e) => {
  if (!state.dirty) return;
  e.preventDefault();
  e.returnValue = '';
});

/* ---------------- 启动 ---------------- */

/** 不是本机打开：不读也不写，直接说清楚原因 */
function blockRemote() {
  uos.ready = false;
  document.body.classList.add('is-blocked');
  setChip('仅限本机', 'bad', '这个后台只能在保存着 uos.config.json 的那台电脑上打开');
  el.status.textContent = '';
  el.count.textContent = '';
  el.size.textContent = '';
  el.orphan.textContent = '';
  el.remote.hidden = true;
  el.bucket.textContent = '—';
  el.btnSave.disabled = true;
  el.btnReload.disabled = true;
  el.drop.hidden = true;
  el.drop.classList.add('is-disabled');
  el.list.innerHTML = '';
  fail(
    '这个页面只能在那台「存着 tools/uos.config.json 的电脑」上使用。\n' +
      '请在那台电脑上双击 start.bat，然后从窗口里打印的 http://127.0.0.1:端口/admin.html 打开。'
  );
}

(async () => {
  el.status.textContent = '';
  if (!LOCAL) {
    blockRemote();
    return;
  }
  const ok = await probeUos();
  if (ok) {
    await load();
    await loadDanmaku();
    await loadVisitor();
  }
})();
