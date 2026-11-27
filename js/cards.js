/**
 * cards.js — 环绕圣诞树的照片卡片
 * 卡片：世界空间中的平面 + 相纸边框贴图，始终面向相机（billboard）。
 */
import * as THREE from 'three';

export const CARD_W = 1.1;
export const CARD_H = 1.375;

const TEX_W = 600;
const TEX_H = 750;
const TAU = Math.PI * 2;

/* 三套轨道：照片少时用原来那三圈（构图已经定型，不要动）；
   数量变多就加圈，让卡片沿树高铺开，再往上就该"塞满屏幕"了。
   r 是设计半径，y 是高度，weight 决定这一圈分到多少张。 */
const RINGS3 = [
  { r: 5.35, y: 2.35, weight: 0.4, phase: 0.15, speed: 1 },
  { r: 4.3, y: 4.3, weight: 0.35, phase: 0.85, speed: 0.86 },
  { r: 3.25, y: 6.05, weight: 0.25, phase: 1.95, speed: 0.74 },
];

const RINGS4 = [
  { r: 5.6, y: 1.95, weight: 0.28, phase: 0.15, speed: 1 },
  { r: 4.75, y: 3.5, weight: 0.26, phase: 0.85, speed: 0.92 },
  { r: 3.9, y: 5.05, weight: 0.24, phase: 1.95, speed: 0.83 },
  { r: 3.3, y: 6.6, weight: 0.22, phase: 2.75, speed: 0.74 },
];

const RINGS5 = [
  { r: 5.95, y: 1.8, weight: 0.22, phase: 0.15, speed: 1 },
  { r: 5.35, y: 3.1, weight: 0.21, phase: 0.85, speed: 0.94 },
  { r: 4.3, y: 4.35, weight: 0.2, phase: 1.95, speed: 0.86 },
  { r: 3.55, y: 5.6, weight: 0.19, phase: 2.65, speed: 0.8 },
  { r: 3.25, y: 6.8, weight: 0.18, phase: 3.45, speed: 0.74 },
];

/** 按张数挑一套轨道：≤30 保持原样，再往上加圈 */
function ringsFor(n) {
  if (n <= 30) return RINGS3;
  if (n <= 70) return RINGS4;
  return RINGS5;
}

const easeOutBack = (x) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
};

/* ---------------- 贴图 ---------------- */

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function makeCardTexture(img) {
  const canvas = document.createElement('canvas');
  canvas.width = TEX_W;
  canvas.height = TEX_H;
  const ctx = canvas.getContext('2d');

  /* 相纸底 */
  const paper = ctx.createLinearGradient(0, 0, TEX_W, TEX_H);
  paper.addColorStop(0, '#fffdf7');
  paper.addColorStop(0.62, '#f8f1e2');
  paper.addColorStop(1, '#ece1cd');
  roundRect(ctx, 2, 2, TEX_W - 4, TEX_H - 4, 20);
  ctx.fillStyle = paper;
  ctx.fill();

  /* 照片区域 */
  const pad = 24;
  const bottom = 104;
  const pw = TEX_W - pad * 2;
  const ph = TEX_H - pad * 2 - bottom + 32;

  ctx.save();
  roundRect(ctx, pad, pad, pw, ph, 8);
  ctx.clip();

  const iw = img.naturalWidth || img.width || 1;
  const ih = img.naturalHeight || img.height || 1;
  const scale = Math.max(pw / iw, ph / ih);
  const sw = pw / scale;
  const sh = ph / scale;
  ctx.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, pad, pad, pw, ph);

  /* 照片内缘压暗，增加实体感 */
  const edge = ctx.createLinearGradient(pad, pad, pad, pad + ph);
  edge.addColorStop(0, 'rgba(0,0,0,0.16)');
  edge.addColorStop(0.18, 'rgba(0,0,0,0)');
  edge.addColorStop(0.86, 'rgba(0,0,0,0)');
  edge.addColorStop(1, 'rgba(0,0,0,0.1)');
  ctx.fillStyle = edge;
  ctx.fillRect(pad, pad, pw, ph);
  ctx.restore();

  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(pad + 0.75, pad + 0.75, pw - 1.5, ph - 1.5);

  /* 底部相纸留白的一条细线 */
  ctx.fillStyle = 'rgba(120,100,70,0.14)';
  ctx.fillRect(pad, TEX_H - bottom + 30, pw, 1);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}

function haloTexture() {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,238,196,0.5)');
  g.addColorStop(0.45, 'rgba(255,206,126,0.16)');
  g.addColorStop(1, 'rgba(255,180,80,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/* ---------------- 卡片环 ---------------- */

export class CardRing {
  constructor({ scene, camera, mobile = false, radiusScale = 1 }) {
    this.camera = camera;
    this.mobile = mobile;
    this.radiusScale = radiusScale;
    this.group = new THREE.Group();
    scene.add(this.group);

    this.geo = new THREE.PlaneGeometry(CARD_W, CARD_H);
    this.haloGeo = new THREE.PlaneGeometry(CARD_W * 1.9, CARD_H * 1.75);
    this.haloMap = haloTexture();
    this.ray = new THREE.Raycaster();

    this.cards = [];
    this.spin = 0;
    /* rad/s：0.13 ≈ 48 秒一圈，肉眼可辨又不会晃眼 */
    this.spinTarget = 0.13;
    this.hovered = null;
    this.focused = null;
    this.dim = 1;
    this.baseScale = mobile ? 1.16 : 1.2;
    this.scaleMul = mobile ? 1.14 : 1;
    /* 张数多时的整体缩放系数，由 layout() 按数量算 */
    this.sizeMul = 1;
    /* 布局算完之后告诉外面「最外圈到哪儿」，相机据此后退，卡片才会刚好铺满画面 */
    this.orbitRadius = 5.9;
    this.onLayout = null;

    this._dir = new THREE.Vector3();
    this._v = new THREE.Vector3();
    this._ref = new THREE.Vector3();
  }

  get pickables() {
    return this.cards.map((c) => c.mesh);
  }

  /* ---------------- 创建 ---------------- */

  createCard(photo, animate = true) {
    const material = new THREE.MeshBasicMaterial({
      map: makeCardTexture(photo.img),
      transparent: true,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    });

    const mesh = new THREE.Mesh(this.geo, material);
    mesh.userData.photoId = photo.id;
    mesh.scale.setScalar(0.001);
    /* 不设 renderOrder：交给透明物体按视深排序，卡片才会真的绕过树的后侧 */

    const halo = new THREE.Mesh(
      this.haloGeo,
      new THREE.MeshBasicMaterial({
        map: this.haloMap,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        opacity: 0,
        toneMapped: false,
      })
    );
    halo.position.z = -0.03;
    mesh.add(halo);

    this.group.add(mesh);

    const card = {
      photo,
      mesh,
      halo,
      slot: 0,
      slotTarget: 0,
      r: RINGS3[0].r,
      rTarget: RINGS3[0].r,
      y: 1.5,
      yTarget: 1.5,
      spawn: animate ? 0 : 1,
      hover: 0,
      phase: Math.random() * TAU,
      radiusJitter: Math.random() * 0.24 - 0.12,
      speedMul: 1,
      born: performance.now(),
    };

    this.cards.push(card);
    return card;
  }

  setPhotos(photos) {
    this.clear();
    photos.forEach((p) => this.createCard(p, false));
    this.layout(true);
  }

  addPhotos(photos) {
    const created = photos.map((p) => this.createCard(p, true));
    this.layout();
    return created;
  }

  removeById(id) {
    const i = this.cards.findIndex((c) => c.photo.id === id);
    if (i < 0) return;
    const [card] = this.cards.splice(i, 1);
    this.group.remove(card.mesh);
    card.mesh.material.map?.dispose();
    card.mesh.material.dispose();
    card.halo.material.dispose();
    if (this.hovered === card) this.hovered = null;
    if (this.focused === card) this.focused = null;
    this.layout();
  }

  clear() {
    this.cards.forEach((c) => {
      this.group.remove(c.mesh);
      c.mesh.material.map?.dispose();
      c.mesh.material.dispose();
      c.halo.material.dispose();
    });
    this.cards = [];
    this.hovered = null;
    this.focused = null;
  }

  /* ---------------- 布局 ---------------- */

  layout(instant = false) {
    const n = this.cards.length;
    if (!n) {
      this.orbitRadius = 5.9;
      return;
    }

    const rings = ringsFor(n);
    /* 卡片越多，单张略微缩小：既少糊成一片，也能给树留出一点轮廓。
       45 张以内保持原尺寸，之后线性收到 0.78 就不再变。 */
    this.sizeMul = n <= 45 ? 1 : Math.max(0.78, 1 - (n - 45) / 300);
    let counts;
    if (rings === RINGS3 && n <= 8) {
      /* 少量照片时用上下两圈，包围整棵树而不是挤在树干下部 */
      counts = [Math.ceil(n / 2), 0, Math.floor(n / 2)];
    } else {
      counts = rings.map((r) => Math.max(1, Math.round(n * r.weight)));
      while (counts.reduce((a, b) => a + b, 0) > n) {
        const max = counts.indexOf(Math.max(...counts));
        counts[max] = Math.max(1, counts[max] - 1);
      }
      while (counts.reduce((a, b) => a + b, 0) < n) {
        const min = counts.indexOf(Math.min(...counts));
        counts[min] += 1;
      }
    }

    /* 一张卡占的弧长（世界单位）：卡宽再加一点呼吸，低于这个值就会互相压住 */
    const gap = CARD_W * this.baseScale * this.scaleMul * this.sizeMul * 1.16;
    let farR = 0;
    let idx = 0;

    rings.forEach((ring, ri) => {
      const count = counts[ri];
      if (!count) return;

      /* 一圈排不下就往后退：半径由「这一圈要放几张」反推，
         设计半径只作为下限。照片越多，卡片就一圈圈往外扩，直到铺满画面。 */
      const fitR = (count * gap) / TAU;
      const baseR = Math.max(ring.r * this.radiusScale, fitR);
      /* 相邻圈错开半格以内，避免投影叠在一起 */
      const stagger = (ri * Math.PI) / (count * 2);

      for (let j = 0; j < count; j++) {
        const card = this.cards[idx++];
        if (!card) continue;
        card.ringIndex = ri;
        card.speedMul = ring.speed || 1;
        card.slotTarget = ring.phase + stagger + (j / count) * TAU;
        card.rTarget = baseR + card.radiusJitter * 0.35;
        card.yTarget = ring.y + (j % 2 === 0 ? 0.1 : -0.1);
        farR = Math.max(farR, card.rTarget);
        if (instant) {
          card.slot = card.slotTarget;
          card.r = card.rTarget;
          card.y = card.yTarget;
        }
      }
    });

    /* 相机要退到「最外圈 + 半张卡」之外，画面才会刚好被卡片环框满 */
    this.orbitRadius = farR + (CARD_W * this.baseScale * this.scaleMul * this.sizeMul) / 2;
    this.onLayout?.(this.orbitRadius);
  }

  /* ---------------- 交互 ---------------- */

  pick(ndc) {
    if (!this.cards.length) return null;
    this.ray.setFromCamera(ndc, this.camera);
    const hits = this.ray.intersectObjects(this.pickables, false);
    if (!hits.length) return null;
    const id = hits[0].object.userData.photoId;
    return this.cards.find((c) => c.photo.id === id) || null;
  }

  setHovered(card) {
    this.hovered = card;
  }

  setFocus(card) {
    this.focused = card || null;
    this.spinTarget = card ? 0.045 : 0.13;
  }

  /** 把卡片投影成屏幕矩形，用于"从卡片飞出来"的动画 */
  rectOf(card) {
    const p = new THREE.Vector3();
    card.mesh.getWorldPosition(p);

    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
    const halfW = (CARD_W * card.mesh.scale.x) / 2;

    const center = p.clone().project(this.camera);
    const edge = p.clone().addScaledVector(right, halfW).project(this.camera);

    const halfPx = Math.abs(edge.x - center.x) * 0.5 * window.innerWidth;
    const cx = (center.x * 0.5 + 0.5) * window.innerWidth;
    const cy = (-center.y * 0.5 + 0.5) * window.innerHeight;
    const w = halfPx * 2;
    const h = w * (CARD_H / CARD_W);

    return { x: cx - w / 2, y: cy - h / 2, w, h };
  }

  /* ---------------- 每帧 ---------------- */

  update(dt, t) {
    const k = 1 - Math.exp(-dt * 5);
    this.spin += dt * this.spinTarget;

    /* 相机朝向（用于判断卡片在树的近侧还是远侧） */
    this.camera.updateMatrixWorld();
    const dir = this.camera.getWorldDirection(this._dir);
    const camPos = this.camera.position;

    for (const card of this.cards) {
      /* 角度插值（走最短弧） */
      let d = card.slotTarget - card.slot;
      d = ((d + Math.PI) % TAU + TAU) % TAU - Math.PI;
      card.slot += d * k;

      card.r += (card.rTarget - card.r) * k;
      card.y += (card.yTarget - card.y) * k;

      card.spawn = Math.min(1, card.spawn + dt / 0.8);

      const a = this.spin * (card.speedMul || 1) + card.slot;
      const bob = Math.sin(t * 0.65 + card.phase) * 0.1;
      card.mesh.position.set(Math.cos(a) * card.r, card.y + bob, Math.sin(a) * card.r * 0.92);
      card.mesh.quaternion.copy(this.camera.quaternion);

      const isHover = card === this.hovered && !this.focused;
      card.hover += ((isHover ? 1 : 0) - card.hover) * (1 - Math.exp(-dt * 10));

      const mat = card.mesh.material;

      /* 远近衰减：depth 越大越远离相机，转到树背面时压暗并偏冷绿 */
      const refDepth = this._ref.set(0, card.y, 0).sub(camPos).dot(dir);
      const depth = this._v.copy(card.mesh.position).sub(camPos).dot(dir);
      const farness = THREE.MathUtils.clamp((depth - refDepth) / (card.r * 1.6), -1, 1);
      const shade = 1 - 0.46 * Math.max(0, farness);
      mat.color.setRGB(shade * 0.88, shade * 0.97, shade * 0.95);

      const spawnEase = card.spawn >= 1 ? 1 : easeOutBack(card.spawn);
      const s =
        this.baseScale * this.scaleMul * this.sizeMul * spawnEase * (1 + card.hover * 0.09);
      card.mesh.scale.setScalar(Math.max(0.001, s));

      const dimTarget = (this.focused ? (card === this.focused ? 0 : 0.24) : 1) *
        this.dim *
        (1 - 0.34 * Math.max(0, farness));
      mat.opacity += (dimTarget - mat.opacity) * (1 - Math.exp(-dt * 8));
      card.halo.material.opacity += (card.hover * 0.85 - card.halo.material.opacity) * (1 - Math.exp(-dt * 8));
    }
  }
}
