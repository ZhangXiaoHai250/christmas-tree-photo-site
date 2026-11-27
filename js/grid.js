/**
 * grid.js — 照片墙：按顺序把全部照片平铺
 * 图片使用 loading="lazy" + IntersectionObserver，只为视口内的项解码，节省流量。
 */
export class GridView {
  constructor({ getPhotos, onPick }) {
    this.getPhotos = getPhotos;
    this.onPick = onPick;

    this.el = document.getElementById('grid-view');
    this.scroll = document.getElementById('grid-scroll');
    this.grid = document.getElementById('grid');
    this.countEl = document.getElementById('grid-count');
    this.isOpen = false;

    this.el.querySelectorAll('[data-close]').forEach((n) =>
      n.addEventListener('click', () => this.close())
    );

    this.grid.addEventListener('click', (e) => {
      const tile = e.target.closest('.tile');
      if (!tile) return;
      const index = Number(tile.dataset.index);
      const rect = tile.getBoundingClientRect();
      /* 保持照片墙开启：查看器直接叠在上面，关闭后自然回到墙上 */
      this.onPick(index, rect);
    });

    this.observer =
      'IntersectionObserver' in window
        ? new IntersectionObserver(
            (entries) => {
              entries.forEach((entry) => {
                if (!entry.isIntersecting) return;
                const img = entry.target;
                if (img.dataset.src && !img.src) img.src = img.dataset.src;
                this.observer.unobserve(img);
              });
            },
            { root: this.scroll, rootMargin: '240px 0px' }
          )
        : null;
  }

  render() {
    const photos = this.getPhotos();
    this.countEl.textContent = `${photos.length} 张`;
    this.grid.innerHTML = '';

    const frag = document.createDocumentFragment();
    photos.forEach((p, i) => {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'tile';
      tile.dataset.index = String(i);
      tile.style.animationDelay = `${Math.min(i * 32, 420)}ms`;

      const img = document.createElement('img');
      img.alt = p.name || `照片 ${i + 1}`;
      img.loading = 'lazy';
      img.decoding = 'async';
      if (this.observer) {
        img.dataset.src = p.src;
      } else {
        img.src = p.src;
      }
      tile.appendChild(img);

      const idx = document.createElement('span');
      idx.className = 'tile__idx';
      idx.textContent = String(i + 1).padStart(2, '0');
      tile.appendChild(idx);

      if (p.name) {
        const cap = document.createElement('span');
        cap.className = 'tile__cap';
        cap.textContent = p.name;
        tile.appendChild(cap);
      }

      frag.appendChild(tile);
      if (this.observer) this.observer.observe(img);
    });

    this.grid.appendChild(frag);
  }

  open() {
    if (this.isOpen) return;
    this.render();
    this.isOpen = true;
    this.el.hidden = false;
    this.scroll.scrollTop = 0;
    requestAnimationFrame(() => this.el.classList.add('is-in'));
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.el.classList.remove('is-in');
    setTimeout(() => {
      if (!this.isOpen) this.el.hidden = true;
    }, 420);
  }
}
