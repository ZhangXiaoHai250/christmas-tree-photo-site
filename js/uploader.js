/**
 * uploader.js — 上传弹窗
 * 策略：单张体积上限、单次张数上限、每人次数上限；全部在浏览器内压缩后再进入场景。
 */
import { CONFIG } from './config.js';

const U = CONFIG.upload;
const MB = 1024 * 1024;
const OUTPUT_LIMIT = U.maxOutputMB * MB; // 压缩后单张硬上限：2MB

const fmtSize = (bytes) => (bytes >= MB ? `${(bytes / MB).toFixed(1)}MB` : `${Math.round(bytes / 1024)}KB`);

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function decodeImage(file) {
  if ('createImageBitmap' in window) {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      /* 某些浏览器不支持该选项，走 <img> 兜底 */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    return await loadImage(url);
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
}

function encode(src, w, h, quality) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0b0e14';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, w, h);
  const url = canvas.toDataURL('image/jpeg', quality);
  return { url, bytes: Math.round((url.length - 22) * 0.75), w, h };
}

async function compress(file) {
  const src = await decodeImage(file);
  const iw = src.width || src.naturalWidth;
  const ih = src.height || src.naturalHeight;

  let maxDim = U.maxDimension;
  let quality = U.quality;
  let scale = Math.min(1, maxDim / Math.max(iw, ih));
  let out = encode(src, Math.round(iw * scale), Math.round(ih * scale), quality);

  /* 先降质量、再降尺寸，直到落在 2MB 以内 */
  let guard = 0;
  while (out.bytes > OUTPUT_LIMIT && guard < 7) {
    guard += 1;
    if (guard <= 3) {
      quality = Math.max(0.62, quality - 0.06);
    } else {
      maxDim = Math.round(maxDim * 0.82);
      quality = Math.max(0.6, quality - 0.04);
    }
    scale = Math.min(1, maxDim / Math.max(iw, ih));
    out = encode(src, Math.round(iw * scale), Math.round(ih * scale), quality);
  }

  src.close?.();
  return out;
}

export class Uploader {
  constructor({ getQuota, onSubmit, toast, isAlbumOnline = () => false }) {
    this.getQuota = getQuota;
    this.onSubmit = onSubmit;
    this.toast = toast;
    /* 有没有「写进相册」的通道：决定这段说明该怎么说，不能对线上访客空口承诺 */
    this.isAlbumOnline = isAlbumOnline;

    this.el = document.getElementById('upload-modal');
    this.drop = document.getElementById('drop');
    this.input = document.getElementById('file-input');
    this.thumbs = document.getElementById('thumbs');
    this.sign = document.getElementById('sign-input');
    this.text = document.getElementById('text-input');
    this.confirm = document.getElementById('btn-confirm');
    this.label = document.getElementById('confirm-label');
    this.note = document.getElementById('upload-note');
    this.quotaEl = document.getElementById('upload-quota');
    this.descEl = this.el.querySelector('.modal__desc');

    this.queue = [];
    this.busy = false;
    this.isOpen = false;

    document.getElementById('btn-upload').addEventListener('click', () => this.open());
    this.el.querySelectorAll('[data-close]').forEach((n) =>
      n.addEventListener('click', () => this.close())
    );

    /* #drop 是包裹着 input 的 <label>，点击由浏览器原生转发打开文件选择器。
       不要再手动 input.click()：同一手势双重触发在移动端（iOS Safari / 微信内置
       浏览器）会导致相册弹不出来或被立即取消。 */
    this.input.addEventListener('change', () => {
      this.addFiles([...this.input.files]);
      this.input.value = '';
    });

    ['dragenter', 'dragover'].forEach((ev) =>
      this.drop.addEventListener(ev, (e) => {
        e.preventDefault();
        this.drop.classList.add('is-over');
      })
    );
    ['dragleave', 'drop'].forEach((ev) =>
      this.drop.addEventListener(ev, (e) => {
        e.preventDefault();
        this.drop.classList.remove('is-over');
      })
    );
    this.drop.addEventListener('drop', (e) => {
      const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (files.length) this.addFiles(files);
    });

    this.confirm.addEventListener('click', () => this.submit());

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) this.close();
    });
  }

  /* ---------------- 配额 ---------------- */

  updateQuotaText() {
    const { remainingPhotos } = this.getQuota();
    const left = Number.isFinite(remainingPhotos) ? `还能添加 ${remainingPhotos} 张 · ` : '';
    this.quotaEl.textContent = `${left}单张原图 ≤ ${U.maxFileMB}MB，自动压缩到 ${U.maxDimension}px 内且不超过 ${U.maxOutputMB}MB`;
  }

  open() {
    const { remainingPhotos } = this.getQuota();
    if (remainingPhotos <= 0) {
      this.toast('这台设备的上传名额已用完');
      return;
    }
    this.queue = [];
    this.renderThumbs();
    this.note.textContent = '';
    this.updateQuotaText();
    this.syncDesc();
    this.isOpen = true;
    this.el.hidden = false;
    requestAnimationFrame(() => this.el.classList.add('is-in'));
  }

  /** 说明文字跟着通道走：能写相册就说「所有人都能看到」，不能就别乱承诺 */
  syncDesc() {
    if (!this.descEl) return;
    this.descEl.textContent = this.isAlbumOnline()
      ? '照片会压缩后发进相册，所有人都能在这棵树上看到。'
      : '当前是线上浏览模式，没有写入相册的通道——照片只会留在这台设备上，别人看不到。';
  }

  close(force = false) {
    if (this.busy && !force) return;
    this.isOpen = false;
    this.el.classList.remove('is-in');
    setTimeout(() => {
      if (!this.isOpen) this.el.hidden = true;
    }, 380);
  }

  /* ---------------- 选图 ---------------- */

  addFiles(files) {
    const { remainingPhotos } = this.getQuota();
    const maxBatch = Math.min(U.maxFilesPerBatch, remainingPhotos);
    this.note.textContent = '';

    if (this.queue.length >= maxBatch) {
      this.note.textContent =
        this.queue.length >= U.maxFilesPerBatch
          ? `单次最多 ${U.maxFilesPerBatch} 张`
          : '没有更多上传名额了';
      return;
    }

    let rejectedSize = 0;
    let rejectedType = 0;
    let added = 0;

    for (const file of files) {
      if (this.queue.length >= maxBatch) break;
      if (!file.type.startsWith('image/')) {
        rejectedType += 1;
        continue;
      }
      if (file.size > U.maxFileMB * MB) {
        rejectedSize += 1;
        continue;
      }
      this.queue.push(file);
      added += 1;
    }

    if (rejectedSize) this.note.textContent = `有 ${rejectedSize} 张超过 ${U.maxFileMB}MB，已跳过`;
    else if (rejectedType) this.note.textContent = `有 ${rejectedType} 个文件不是图片`;
    else if (files.length > added) this.note.textContent = `单次最多 ${U.maxFilesPerBatch} 张`;

    this.renderThumbs();
  }

  renderThumbs() {
    this.thumbs.innerHTML = '';
    this.thumbs.hidden = !this.queue.length;
    this.confirm.disabled = !this.queue.length || this.busy;

    this.queue.forEach((file, i) => {
      const box = document.createElement('div');
      box.className = 'thumb';

      const img = document.createElement('img');
      const url = URL.createObjectURL(file);
      img.src = url;
      img.onload = () => URL.revokeObjectURL(url);
      box.appendChild(img);

      const size = document.createElement('span');
      size.className = 'thumb__size';
      size.textContent = fmtSize(file.size);
      box.appendChild(size);

      const del = document.createElement('button');
      del.type = 'button';
      del.textContent = '×';
      del.setAttribute('aria-label', '移除');
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        this.queue.splice(i, 1);
        this.renderThumbs();
      });
      box.appendChild(del);

      this.thumbs.appendChild(box);
    });
  }

  /* ---------------- 提交 ---------------- */

  async submit() {
    if (!this.queue.length || this.busy) return;
    const { remainingPhotos } = this.getQuota();
    if (this.queue.length > remainingPhotos) {
      this.note.textContent = `最多还能添加 ${remainingPhotos} 张`;
      return;
    }

    this.busy = true;
    this.confirm.disabled = true;
    const items = [];

    try {
      for (let i = 0; i < this.queue.length; i++) {
        this.label.textContent = `正在压缩 ${i + 1}/${this.queue.length}`;
        const out = await compress(this.queue[i]);
        items.push({
          id: `local-${Date.now()}-${i}`,
          src: out.url,
          file: this.queue[i].name,
          name: this.sign.value.trim(),
          text: this.text.value.trim(),
          bytes: out.bytes,
          w: out.w,
          h: out.h,
          ts: Date.now() + i,
          local: true,
        });
      }

      this.label.textContent = '正在挂到树上…';
      const res = await this.onSubmit(items);
      if (!res.ok) {
        this.note.textContent = res.message || '添加失败，请稍后重试';
        return;
      }
      this.queue = [];
      this.renderThumbs();
      this.sign.value = '';
      this.text.value = '';
      this.busy = false;
      this.close(true);
    } catch (err) {
      console.error(err);
      this.note.textContent = '照片处理失败，请换一张试试';
    } finally {
      this.busy = false;
      this.label.textContent = '加入圣诞树';
      this.confirm.disabled = !this.queue.length;
    }
  }
}
