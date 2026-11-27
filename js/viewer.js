/**
 * viewer.js — 卡片展开查看器
 * 从 3D 卡片（或照片墙图块）的屏幕位置"飞"到屏幕中央，关闭时飞回。
 */
const EASE = 'cubic-bezier(0.16, 0.84, 0.28, 1)';
const DURATION = 680;

export class Viewer {
  constructor({ getPhotos, ring, audio = null }) {
    this.getPhotos = getPhotos;
    this.ring = ring;
    this.audio = audio;
    this.index = 0;
    this.isOpen = false;

    this.el = document.getElementById('viewer');
    this.gridEl = document.getElementById('grid-view');
    this.polaroid = document.getElementById('polaroid');
    this.frame = this.polaroid.querySelector('.polaroid__frame');
    this.img = document.getElementById('viewer-img');
    this.sign = document.getElementById('viewer-sign');
    this.text = document.getElementById('viewer-text');
    this.count = document.getElementById('viewer-count');
    this.btnDelete = document.getElementById('btn-delete');
    this.navPrev = document.getElementById('nav-prev');
    this.navNext = document.getElementById('nav-next');
    this.timer = null;

    this.el.querySelectorAll('[data-close]').forEach((n) =>
      n.addEventListener('click', () => this.close())
    );
    this.navPrev.addEventListener('click', () => this.go(-1));
    this.navNext.addEventListener('click', () => this.go(1));

    this.btnDelete.addEventListener('click', () => {
      this.onDelete?.(this.getPhotos()[this.index]);
    });
  }

  get total() {
    return this.getPhotos().length;
  }

  /* ---------------- 内容 ---------------- */

  fill(index) {
    const photos = this.getPhotos();
    if (!photos.length) return;
    this.index = ((index % photos.length) + photos.length) % photos.length;
    const p = photos[this.index];

    this.img.src = p.src;
    this.img.alt = p.name || '照片';

    /* 让相纸比例贴合照片，避免出现黑边 */
    const iw = p.img?.naturalWidth || 4;
    const ih = p.img?.naturalHeight || 5;
    this.frame.style.aspectRatio = String(Math.min(1.2, Math.max(0.62, iw / ih)));

    this.sign.textContent = p.name || '';
    this.text.textContent = p.text || '';
    this.count.textContent = `${String(this.index + 1).padStart(2, '0')} / ${String(photos.length).padStart(2, '0')}`;
    this.btnDelete.hidden = !p.local;

    const single = photos.length < 2;
    this.navPrev.disabled = single;
    this.navNext.disabled = single;
  }

  /* ---------------- 打开 / 关闭 ---------------- */

  open(index, rect, onClosed, opts = {}) {
    const photos = this.getPhotos();
    if (!photos.length) return;

    clearTimeout(this.timer);
    this.fill(index);
    this.onClosed = onClosed || null;
    this.origin = opts.from || 'scene';
    this.isOpen = true;
    this.audio?.open();

    this.polaroid.style.transition = 'none';
    this.polaroid.style.transform = 'scale(0.96)';
    this.polaroid.style.opacity = '0';
    this.el.hidden = false;

    /* 测量目标位置 */
    const final = this.polaroid.getBoundingClientRect();
    const from = rect || { x: final.x, y: final.y, w: final.width, h: final.height };

    const dx = from.x + from.w / 2 - (final.x + final.width / 2);
    const dy = from.y + from.h / 2 - (final.y + final.height / 2);
    const scale = Math.max(0.04, Math.min(1.1, from.w / final.width));

    this.polaroid.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${scale})`;
    this.polaroid.style.opacity = '0.15';

    /* 强制回流后释放 */
    void this.polaroid.offsetHeight;
    requestAnimationFrame(() => {
      this.el.classList.add('is-in');
      this.polaroid.style.transition = `transform ${DURATION}ms ${EASE}, opacity 420ms ease`;
      this.polaroid.style.transform = 'translate3d(0,0,0) scale(1)';
      this.polaroid.style.opacity = '1';
    });
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    clearTimeout(this.timer);
    this.audio?.close();

    const final = this.polaroid.getBoundingClientRect();
    let to = null;

    if (this.origin === 'grid') {
      /* 从照片墙打开：飞回对应的图块；找不到就原地淡出 */
      const tile = this.gridEl?.querySelector(`.tile[data-index="${this.index}"]`);
      if (tile) {
        to = tile.getBoundingClientRect();
        tile.classList.add('is-flash');
        setTimeout(() => tile.classList.remove('is-flash'), 1100);
      }
    } else {
      const photo = this.getPhotos()[this.index];
      const card = this.ring?.cards.find((c) => c.photo.id === photo?.id);
      if (card) to = this.ring.rectOf(card);
    }

    const dx = to ? to.x + to.w / 2 - (final.x + final.width / 2) : 0;
    const dy = to ? to.y + to.h / 2 - (final.y + final.height / 2) : 0;
    const scale = to ? Math.max(0.04, Math.min(1, to.w / final.width)) : 0.96;

    this.el.classList.remove('is-in');
    this.polaroid.style.transition = `transform 520ms ${EASE}, opacity 460ms ease`;
    this.polaroid.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${scale})`;
    this.polaroid.style.opacity = '0';

    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.el.hidden = true;
      this.polaroid.style.transition = 'none';
      this.polaroid.style.transform = '';
      this.polaroid.style.opacity = '';
      this.ring?.setFocus(null);
      this.onClosed?.();
    }, 540);
  }

  /* ---------------- 切换 ---------------- */

  go(delta) {
    const n = this.total;
    if (n < 2) return;
    this.audio?.tap();
    this.polaroid.style.transition = 'opacity 160ms ease, transform 260ms ease';
    this.polaroid.style.opacity = '0';
    this.polaroid.style.transform = 'scale(0.965)';

    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.fill(this.index + delta);
      this.polaroid.style.transition = `opacity 300ms ease, transform 380ms ${EASE}`;
      this.polaroid.style.opacity = '1';
      this.polaroid.style.transform = 'translate3d(0,0,0) scale(1)';
    }, 165);
  }

  /** 照片列表变化后（例如删除）刷新内容 */
  refresh(preferIndex) {
    const n = this.total;
    if (!n) {
      this.close();
      return;
    }
    this.fill(preferIndex ?? this.index);
  }
}
