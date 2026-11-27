/**
 * danmaku.js — 顶部弹幕
 *
 * 原理和「上传照片」完全一致：
 *   读取：先读 UOS CDN 上的 danmaku.json，读不到（断网 / 还没发布过）才回落本地 danmaku.json
 *   发送：POST /api/danmaku → 本机 Node 用 uas.exe 写回 UOS；没有写入通道时退回本机 IndexedDB，
 *         并在界面上说清楚「这条只在你自己的设备上」
 *
 * 展示：只出现在页面上方的一条不规则带里——随机高度、随机水平位置、随机速度与方向，
 *       不是固定轨道排队，所以看起来是「集中在顶部不规则地冒出来」。
 */
import { CONFIG } from './config.js';
import { danmakuStore } from './store.js';
import { fetchSupabaseDanmaku } from './supabase.js';

const D = CONFIG.danmaku;
const REMOTE_MANIFEST = `${CONFIG.cdnRoot}/entry_by_path/content/?path=danmaku.json`;
const LOCAL_MANIFEST = './danmaku.json';
const LAST_SENT_KEY = 'xmas:danmaku:last';
const NAME_KEY = 'xmas:danmaku:name';

const TONES = ['candy', 'mint', 'gold', 'cream'];
const rand = (min, max) => min + Math.random() * (max - min);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

/** 去掉换行 / 控制字符，收紧空白，并按字数截断（服务端还会再校验一次） */
function clean(value, max) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function normalize(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const text = clean(raw.text, D.maxLength);
  if (!text) return null;
  const id =
    typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim().slice(0, 64)
      : `dm-${index}-${text.slice(0, 8)}`;
  return { id, text, name: clean(raw.name, D.maxNameLength), ts: Number(raw.ts) || 0 };
}

async function fetchJson(url, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-cache' });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export class Danmaku {
  constructor({
    mobile = false,
    reduced = false,
    toast = () => {},
    canPublish = () => false,
    describe = null,
    publish = null,
  } = {}) {
    this.layer = document.getElementById('danmaku-layer');
    this.hero = document.getElementById('hero');
    this.mobile = mobile;
    this.reduced = reduced;
    this.toast = toast;
    this.canPublish = canPublish;
    this.describe = describe;
    this.publish = publish;

    this.items = [];
    this.pool = [];
    this.active = [];
    this.recent = [];
    this.timer = 0;
    this.started = false;
    this.paused = false;

    /* 发送弹窗 */
    this.modal = document.getElementById('danmaku-modal');
    this.input = document.getElementById('danmaku-text');
    this.nameInput = document.getElementById('danmaku-name');
    this.sendBtn = document.getElementById('btn-danmaku-send');
    this.sendLabel = document.getElementById('danmaku-send-label');
    this.noteEl = document.getElementById('danmaku-note');
    this.countEl = document.getElementById('danmaku-count');
    this.descEl = document.getElementById('danmaku-desc');
    this.isOpen = false;
    this.sending = false;

    this.bindComposer();

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && this.started) this.schedule(900);
    });
  }

  /* ---------------- 数据 ---------------- */

  async load() {
    /* UOS 清单和 Supabase 共享弹幕并行拉；Supabase 没配置时直接返回空数组 */
    const [remote, shared] = await Promise.all([
      fetchJson(REMOTE_MANIFEST, 4500),
      fetchSupabaseDanmaku(),
    ]);
    const fallback = remote ? null : await fetchJson(LOCAL_MANIFEST, 2500);

    const byId = new Map();
    const incoming = [
      ...(Array.isArray(remote?.items) ? remote.items : []),
      ...(Array.isArray(fallback?.items) ? fallback.items : []),
      ...(Array.isArray(shared) ? shared : []),
    ];
    incoming.forEach((raw, i) => {
      const item = normalize(raw, i);
      if (item) byId.set(item.id, item);
    });

    /* 本机留着的副本：发到线上之后线上也会有同一条，靠 id 去重 */
    const locals = await danmakuStore.all().catch(() => []);
    locals.forEach((raw, i) => {
      const item = normalize(raw, i);
      if (item && !byId.has(item.id)) byId.set(item.id, item);
    });

    this.setItems([...byId.values()]);
    return this.items.length;
  }

  setItems(items) {
    const seen = new Set();
    this.items = items
      .filter((item) => {
        if (!item || seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      })
      .sort((a, b) => (a.ts || 0) - (b.ts || 0));
    this.buildPool();
  }

  buildPool() {
    /* 云端还没什么真实弹幕时，混一些默认祝福，顶部才不至于空荡荡；
       真实弹幕满 6 条之后只飘真实弹幕。 */
    const texts = new Set(this.items.map((item) => item.text));
    const seeds = D.seeds
      .filter((text) => !texts.has(text))
      .map((text, i) => ({ id: `seed-${i}`, text, name: '', ts: 0, seed: true }));

    if (this.items.length >= 6) this.pool = [...this.items];
    else this.pool = [...this.items, ...seeds];
    if (!this.pool.length) this.pool = seeds;
  }

  /* ---------------- 显示 ---------------- */

  start() {
    if (this.started || !this.layer || !this.pool.length) return;
    this.started = true;

    const burst = this.reduced ? 1 : this.mobile ? 2 : 3;
    for (let i = 0; i < burst; i++) {
      setTimeout(() => this.spawn(), i * rand(220, 580));
    }
    this.schedule(rand(1200, 1900));
  }

  schedule(delay) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.tick(), delay);
  }

  tick() {
    if (!this.started) return;
    if (document.hidden || this.paused) {
      this.schedule(1800);
      return;
    }
    if (this.active.length < this.limit()) this.spawn();
    const scale = this.reduced ? 2.4 : 1;
    this.schedule(rand(D.spawnMinMs, D.spawnMaxMs) * scale);
  }

  limit() {
    if (this.reduced) return 3;
    return this.mobile ? Math.min(6, D.maxActive) : D.maxActive;
  }

  /** 顶部不规则带：从标题下方开始，到屏幕上方约 40% 的位置结束 */
  band() {
    const vh = window.innerHeight || 800;
    const heroBottom = this.hero ? this.hero.getBoundingClientRect().bottom : 0;
    /* 留出 18px，向上漂一点也不会压到标题 */
    const top = Math.max(heroBottom + 18, vh * 0.13 + 6);
    const maxSpan = Math.max(this.mobile ? 100 : 140, Math.min(vh * 0.26, vh - top - 90));
    return { top, bottom: Math.min(top + maxSpan, vh - 70) };
  }

  pickItem() {
    if (!this.pool.length) return null;
    let item = null;
    for (let i = 0; i < 14; i++) {
      const candidate = pick(this.pool);
      if (!this.recent.includes(candidate.id)) {
        item = candidate;
        break;
      }
    }
    item = item || pick(this.pool);
    this.recent.push(item.id);
    if (this.recent.length > Math.min(4, Math.max(1, this.pool.length - 1))) this.recent.shift();
    return item;
  }

  /** 尽量不重叠：和当前还挂着的弹幕保持至少 32–40px 的纵向距离 */
  nextY(band) {
    const gap = this.mobile ? 32 : 40;
    const used = this.active.map((el) => Number(el.dataset.y)).filter((y) => Number.isFinite(y));

    let best = rand(band.top, band.bottom);
    let bestGap = -1;
    for (let i = 0; i < 16; i++) {
      const y = rand(band.top, band.bottom);
      const nearest = used.length ? Math.min(...used.map((u) => Math.abs(u - y))) : Infinity;
      if (nearest >= gap) return y;
      if (nearest > bestGap) {
        bestGap = nearest;
        best = y;
      }
    }
    return best;
  }

  spawn(item) {
    if (!this.layer || !this.pool.length) return;
    const data = item || this.pickItem();
    if (!data) return;

    const vw = window.innerWidth || 1200;
    const band = this.band();
    const y = this.nextY(band);
    const x = rand(vw * 0.04, vw * 0.72);
    const duration = this.reduced ? 7.2 : rand(5.4, 8.2);

    const node = document.createElement('div');
    node.className = 'danmaku';
    node.dataset.tone = pick(TONES);
    node.dataset.y = String(Math.round(y));
    node.style.left = `${Math.round(x)}px`;
    node.style.top = `${Math.round(y)}px`;
    node.style.fontSize = `${(Math.round(rand(this.mobile ? 12.5 : 14.5, this.mobile ? 15.5 : 18.5) * 2) / 2).toFixed(1)}px`;
    node.style.setProperty('--dy', `${Math.round(rand(-6, 8))}px`);
    node.style.setProperty('--rot', `${rand(-1.4, 1.4).toFixed(2)}deg`);
    node.style.setProperty('--dur', `${duration.toFixed(2)}s`);

    if (data.name) {
      const name = document.createElement('span');
      name.className = 'danmaku__name';
      name.textContent = data.name;
      node.appendChild(name);
    }

    const text = document.createElement('span');
    text.className = 'danmaku__text';
    text.textContent = data.text;
    node.appendChild(text);

    this.layer.appendChild(node);

    /* 长弹幕贴到右边时往回收一点；往左漂的距离也不能超过起点，
       否则窄屏上会整条漂出屏幕、文字被切掉。 */
    const width = node.offsetWidth;
    let left = Math.round(x);
    if (left + width > vw - 12) left = Math.max(12, vw - 12 - width);
    node.style.left = `${left}px`;
    const drift = Math.min(Math.round(rand(45, 130)), Math.max(0, left - 12));
    node.style.setProperty('--dx', `-${drift}px`);

    const el = node;
    this.active.push(el);
    const done = () => {
      if (el.dataset.done) return;
      el.dataset.done = '1';
      el.remove();
      this.active = this.active.filter((n) => n !== el);
    };
    el.addEventListener('animationend', done, { once: true });
    setTimeout(done, duration * 1000 + 900);

    requestAnimationFrame(() => el.classList.add('is-live'));
    return el;
  }

  /* ---------------- 新增一条（发送成功后 / 本机兜底） ---------------- */

  add(raw) {
    const item = normalize(raw, this.items.length);
    if (!item) return null;

    if (!this.items.some((x) => x.id === item.id)) {
      this.items.push(item);
      this.buildPool();
    }
    danmakuStore.put(item).catch(() => {});
    if (this.started) this.spawn(item);
    return item;
  }

  /* ---------------- 发送弹窗 ---------------- */

  bindComposer() {
    const btn = document.getElementById('btn-danmaku');
    if (this.modal) {
      this.modal.querySelectorAll('[data-close]').forEach((node) =>
        node.addEventListener('click', () => this.close())
      );
      this.modal.querySelectorAll('[data-wish]').forEach((node) =>
        node.addEventListener('click', () => {
          this.input.value = node.dataset.wish || '';
          this.noteEl.textContent = '';
          this.updateCount();
          this.input.focus({ preventScroll: true });
        })
      );
      this.input.addEventListener('input', () => {
        this.updateCount();
        this.noteEl.textContent = '';
      });
      this.input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          this.submit();
        }
      });
      this.nameInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          this.submit();
        }
      });
      this.sendBtn.addEventListener('click', () => this.submit());
    }

    if (btn) btn.addEventListener('click', () => this.open());

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) this.close();
    });
  }

  open() {
    if (!this.modal || this.isOpen) return;
    this.isOpen = true;
    this.noteEl.textContent = '';
    this.input.value = '';
    try {
      this.nameInput.value = localStorage.getItem(NAME_KEY) || '';
    } catch {
      this.nameInput.value = '';
    }
    this.updateCount();
    this.syncDesc();
    this.modal.hidden = false;
    requestAnimationFrame(() => {
      this.modal.classList.add('is-in');
      setTimeout(() => this.input.focus({ preventScroll: true }), 120);
    });
  }

  close(force = false) {
    if (this.sending && !force) return;
    if (!this.modal || !this.isOpen) return;
    this.isOpen = false;
    this.modal.classList.remove('is-in');
    setTimeout(() => {
      if (!this.isOpen) this.modal.hidden = true;
    }, 380);
  }

  syncDesc() {
    if (!this.descEl) return;
    if (this.describe) {
      this.descEl.textContent = this.describe();
      return;
    }
    this.descEl.textContent = this.canPublish()
      ? '弹幕会飘在屏幕顶部；发出去之后，所有人都能在这棵树上看到。'
      : '当前是线上浏览模式，没有写入线上的通道——这条弹幕只会飘在你这台设备上。';
  }

  updateCount() {
    if (this.countEl) this.countEl.textContent = `${this.input.value.length}/${D.maxLength}`;
  }

  cooldownLeft() {
    try {
      const last = Number(localStorage.getItem(LAST_SENT_KEY)) || 0;
      const left = D.cooldownMs - (Date.now() - last);
      return left > 0 ? Math.ceil(left / 1000) : 0;
    } catch {
      return 0;
    }
  }

  markSent() {
    try {
      localStorage.setItem(LAST_SENT_KEY, String(Date.now()));
      const name = clean(this.nameInput.value, D.maxNameLength);
      if (name) localStorage.setItem(NAME_KEY, name);
    } catch {
      /* 隐私模式：忽略 */
    }
  }

  async submit() {
    if (!this.modal || this.sending) return;

    const text = clean(this.input.value, D.maxLength);
    if (!text) {
      this.noteEl.textContent = '写点什么再发吧';
      this.input.focus({ preventScroll: true });
      return;
    }

    const wait = this.cooldownLeft();
    if (wait > 0) {
      this.noteEl.textContent = `慢一点，${wait} 秒后可以再发一条`;
      return;
    }

    const item = {
      id: `dm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      text,
      name: clean(this.nameInput.value, D.maxNameLength),
      ts: Date.now(),
    };

    this.sending = true;
    this.sendBtn.disabled = true;
    this.sendLabel.textContent = '正在送上屏幕…';
    this.noteEl.textContent = '';

    let result = { ok: false, message: '弹幕没发出去' };
    try {
      if (this.publish) result = (await this.publish(item)) || result;
    } catch {
      result = { ok: false, message: '弹幕没发出去，先留在本机了' };
    }

    /* 无论线上有没有写成功，都先让它飞起来、并在本机留一份 */
    this.add(item);
    this.markSent();
    this.sending = false;
    this.sendBtn.disabled = false;
    this.sendLabel.textContent = '让弹幕飞起来';
    this.input.value = '';
    this.updateCount();
    this.close(true);
    this.toast(result.ok ? '弹幕已飞上屏幕，其他人稍后也能看到' : result.message || '弹幕只留在了这台设备上');
  }
}
