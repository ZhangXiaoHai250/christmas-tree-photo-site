/**
 * fireworks.js — 3D 粒子烟花
 *  · 6 种形状：球形 / 爱心 / 五角星 / 圆环 / 垂柳 / 双层菊
 *  · 每颗粒子都有"拖尾"线段，两个 draw call 画完
 *  · 先升空、再炸开，音效由 audio.js 同步发声
 */
import * as THREE from 'three';

const TAU = Math.PI * 2;
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[(Math.random() * arr.length) | 0];
const clamp = THREE.MathUtils.clamp;

/* 配色：每朵随机挑一组，双色渐变 */
const PALETTES = [
  [[1.0, 0.34, 0.46], [1.0, 0.8, 0.44]], // 玫瑰金
  [[0.5, 0.86, 1.0], [0.86, 0.97, 1.0]], // 冰蓝
  [[0.42, 1.0, 0.7], [0.92, 1.0, 0.86]], // 翡翠
  [[0.76, 0.48, 1.0], [1.0, 0.68, 0.95]], // 紫罗兰
  [[1.0, 0.58, 0.22], [1.0, 0.92, 0.58]], // 琥珀
  [[0.62, 0.72, 1.0], [1.0, 1.0, 1.0]], // 星白
  [[1.0, 0.26, 0.32], [1.0, 0.72, 0.7]], // 圣诞红
];

const STYLES = [
  { id: 'peony', weight: 0.22 },
  { id: 'heart', weight: 0.24 },
  { id: 'star', weight: 0.18 },
  { id: 'ring', weight: 0.12 },
  { id: 'willow', weight: 0.13 },
  { id: 'chrysanthemum', weight: 0.11 },
];

const STYLE_LABEL = {
  peony: '球形',
  heart: '爱心',
  star: '五角星',
  ring: '圆环',
  willow: '垂柳',
  chrysanthemum: '双色球',
};

/* ------------------------------------------------------------------ */
/* 形状采样                                                            */
/* ------------------------------------------------------------------ */

/** 经典心形参数方程，归一化到 ±1 */
function heartPoint(t) {
  const x = 16 * Math.pow(Math.sin(t), 3);
  const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
  return [x / 17, y / 17];
}

/** 五角星顶点，t ∈ [0,1) */
function starPoint(t) {
  const segs = 10;
  const s = Math.floor(t * segs) % segs;
  const f = (t * segs) % 1;
  const a0 = (s / segs) * TAU + Math.PI / 2;
  const a1 = ((s + 1) / segs) * TAU + Math.PI / 2;
  const r0 = s % 2 === 0 ? 1 : 0.44;
  const r1 = s % 2 === 0 ? 0.44 : 1;
  const x0 = Math.cos(a0) * r0;
  const y0 = Math.sin(a0) * r0;
  const x1 = Math.cos(a1) * r1;
  const y1 = Math.sin(a1) * r1;
  return [x0 + (x1 - x0) * f, y0 + (y1 - y0) * f];
}

/**
 * 关键：按"弧长"重采样。
 * 直接对参数 t 均分会造成心形尖角处堆积、两侧稀疏散点，
 * 看起来像断断续续的虚线。这里先密采样求累计弧长，再等距取点。
 */
function resampleByArc(fn, close, count) {
  const S = 1024;
  const raw = [];
  const cum = [0];
  for (let i = 0; i <= S; i++) raw.push(fn(close ? (i % S) / S : i / S));
  for (let i = 1; i <= S; i++) {
    cum.push(cum[i - 1] + Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]));
  }
  const total = cum[S];
  const out = [];
  let j = 0;
  for (let i = 0; i < count; i++) {
    const target = (i / count) * total;
    while (j < S - 1 && cum[j + 1] < target) j++;
    const seg = cum[j + 1] - cum[j] || 1e-6;
    const f = (target - cum[j]) / seg;
    out.push([
      raw[j][0] + (raw[j + 1][0] - raw[j][0]) * f,
      raw[j][1] + (raw[j + 1][1] - raw[j][1]) * f,
    ]);
  }
  return out;
}

const HEART_PTS = resampleByArc((u) => heartPoint(u * TAU), true, 640);
const STAR_PTS = resampleByArc(starPoint, true, 640);

/* ------------------------------------------------------------------ */
/* 着色器                                                              */
/* ------------------------------------------------------------------ */

const POINT_VERT = /* glsl */ `
  attribute vec3 aColor;
  attribute float aSize;
  attribute float aAlpha;
  uniform float uPR;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = clamp(aSize * uPR * (300.0 / max(-mv.z, 0.5)), 0.0, 40.0);
    vColor = aColor;
    vAlpha = aAlpha;
    gl_Position = projectionMatrix * mv;
  }
`;

const POINT_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    if (vAlpha <= 0.001) discard;
    vec2 c = gl_PointCoord - 0.5;
    float d = dot(c, c) * 4.0;
    if (d > 1.0) discard;
    float a = pow(1.0 - d, 1.7) * vAlpha;
    /* 注意 Additive 混合会再乘一次 alpha，所以这里只补一点点色，避免整片冲白 */
    gl_FragColor = vec4(vColor * (0.95 + 0.75 * a), a);
  }
`;

const LINE_VERT = /* glsl */ `
  attribute vec3 aColor;
  attribute float aAlpha;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vColor = aColor;
    vAlpha = aAlpha;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const LINE_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    if (vAlpha <= 0.001) discard;
    gl_FragColor = vec4(vColor, vAlpha);
  }
`;

/* ------------------------------------------------------------------ */

export class Fireworks {
  constructor({ scene, camera, dpr = 1, mobile = false, reduced = false, audio = null }) {
    this.scene = scene;
    this.camera = camera;
    this.mobile = mobile;
    this.reduced = reduced;
    this.audio = audio;

    this.max = mobile ? 3000 : 6400;
    this.head = 0;
    this.time = 0;
    this.timer = 1.2;
    this.launched = 0;
    this.rockets = [];
    this.queue = [];
    this.alive = 0;

    this._tmp = new THREE.Vector3();
    this._ndc = new THREE.Vector2();
    this._ray = new THREE.Raycaster();
    this._p = new THREE.Vector3();
    this._proj = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._r2 = new THREE.Vector3();
    this._u2 = new THREE.Vector3();

    this._alloc();
    this._build(dpr);
  }

  /* ---------------- 缓冲区 ---------------- */

  _alloc() {
    const n = this.max;
    this.pPos = new Float32Array(n * 3);
    this.pVel = new Float32Array(n * 3);
    this.pCol = new Float32Array(n * 3);
    this.pTrail = new Float32Array(n * 3);
    this.pTtl = new Float32Array(n);
    this.pLife = new Float32Array(n);
    this.pSize = new Float32Array(n);
    this.pAlpha = new Float32Array(n);
    this.pDrag = new Float32Array(n);
    this.pGrav = new Float32Array(n);
    this.pSeed = new Float32Array(n);

    this.lPos = new Float32Array(n * 2 * 3);
    this.lCol = new Float32Array(n * 2 * 3);
    this.lAlpha = new Float32Array(n * 2);
  }

  _build(dpr) {
    const n = this.max;

    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(this.pPos, 3));
    pGeo.setAttribute('aColor', new THREE.BufferAttribute(this.pCol, 3));
    pGeo.setAttribute('aSize', new THREE.BufferAttribute(this.pSize, 1));
    pGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.pAlpha, 1));

    this.pointMat = new THREE.ShaderMaterial({
      vertexShader: POINT_VERT,
      fragmentShader: POINT_FRAG,
      uniforms: { uPR: { value: dpr } },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
    });

    this.points = new THREE.Points(pGeo, this.pointMat);
    this.points.frustumCulled = false;
    this.pointsGeo = pGeo;
    this.scene.add(this.points);

    const lGeo = new THREE.BufferGeometry();
    lGeo.setAttribute('position', new THREE.BufferAttribute(this.lPos, 3));
    lGeo.setAttribute('aColor', new THREE.BufferAttribute(this.lCol, 3));
    lGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.lAlpha, 1));

    this.lineMat = new THREE.ShaderMaterial({
      vertexShader: LINE_VERT,
      fragmentShader: LINE_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
    });

    this.lines = new THREE.LineSegments(lGeo, this.lineMat);
    this.lines.frustumCulled = false;
    this.linesGeo = lGeo;
    this.scene.add(this.lines);
  }

  /* ---------------- 发射 ---------------- */

  _pickStyle() {
    let r = Math.random();
    for (const s of STYLES) {
      r -= s.weight;
      if (r <= 0) return s.id;
    }
    return 'peony';
  }

  _pan(pos) {
    this._tmp.copy(pos).applyMatrix4(this.camera.matrixWorldInverse);
    return clamp(this._tmp.x / 16, -1, 1) * 0.8;
  }

  /** 在指定世界坐标放一朵，返回风格名（便于调试/提示） */
  launch(pos, opt = {}) {
    const style = opt.style || this._pickStyle();
    const palette = opt.palette || pick(PALETTES);
    const radius =
      opt.radius ?? (this.mobile ? rnd(1.7, 2.6) : rnd(2.5, 3.9));

    this.rockets.push({
      x: pos.x,
      z: pos.z,
      y0: rnd(0.2, 0.7),
      y1: pos.y,
      y: 0.4,
      t: 0,
      dur: rnd(0.62, 0.92),
      style,
      palette,
      radius,
    });
    this.audio?.launch(this._pan(pos));
    this.launched += 1;
    return { style, label: STYLE_LABEL[style] };
  }

  /** 点击屏幕空白处：把点击位置投到天空再放一朵 */
  launchAtScreen(cx, cy) {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this._ndc.set((cx / w) * 2 - 1, -(cy / h) * 2 + 1);
    this._ray.setFromCamera(this._ndc, this.camera);

    const p = this._ray.ray.at(28, this._p);
    p.y = clamp(p.y, 6.4, 16);

    /* 别让烟花在树干里炸 */
    let r = Math.hypot(p.x, p.z);
    if (r < 6.2) {
      const s = 6.2 / Math.max(r, 0.001);
      p.x *= s;
      p.z *= s;
      r = 6.2;
    }
    if (r > 30) {
      const s = 30 / r;
      p.x *= s;
      p.z *= s;
    }

    return this.launch(p, { radius: this.mobile ? rnd(2.0, 2.8) : rnd(2.6, 3.6) });
  }

  /**
   * 随机挑一个"在画面里、且尽量避开树心"的爆点。
   * 用投影反查做拒绝采样，保证不会炸到屏幕外。
   */
  _pickSpot() {
    const cam = this.camera;
    /* 手机上画面窄，烟花本身占的角度大，横向要收得更紧 */
    const maxX = this.mobile ? 0.5 : 0.78;
    const maxY = this.mobile ? 0.46 : 0.58;
    let best = null;
    let bestScore = -Infinity;

    for (let i = 0; i < 10; i++) {
      const a = Math.random() * TAU;
      const R = rnd(8, 16);
      const y = rnd(6.4, 11);
      this._p.set(Math.cos(a) * R, y, Math.sin(a) * R);
      this._proj.copy(this._p).project(cam);

      if (Math.abs(this._proj.x) > maxX || this._proj.y < -0.3 || this._proj.y > maxY) continue;

      /* 偏向两侧，别老是炸在树干里 */
      const score = Math.abs(this._proj.x) * 1.8 - Math.abs(this._proj.y - 0.1) * 0.5;
      if (score > bestScore) {
        bestScore = score;
        best = this._p.clone();
      }
    }

    return best || new THREE.Vector3(rnd(-5, 5), 9, -6);
  }

  _autoLaunch() {
    this.launch(this._pickSpot());
  }

  /* ---------------- 爆炸 ---------------- */

  _basis() {
    const m = this.camera.matrixWorld;
    this._right.setFromMatrixColumn(m, 0).normalize();
    this._up.setFromMatrixColumn(m, 1).normalize();

    /* 绕视线随机滚一点，避免每次都是正对着的"贴纸"感 */
    const roll = rnd(-0.3, 0.3);
    const c = Math.cos(roll);
    const s = Math.sin(roll);
    this._r2.copy(this._right).multiplyScalar(c).addScaledVector(this._up, s);
    this._u2.copy(this._up).multiplyScalar(c).addScaledVector(this._right, -s);
  }

  _planar(u, v) {
    return [
      this._r2.x * u + this._u2.x * v,
      this._r2.y * u + this._u2.y * v,
      this._r2.z * u + this._u2.z * v,
    ];
  }

  burst(x, y, z, style, palette, radius) {
    this._basis();

    const planar = style === 'heart' || style === 'star' || style === 'ring';
    const count = Math.round(
      (this.mobile ? 200 : 360) * (style === 'willow' ? 0.7 : style === 'chrysanthemum' ? 1.1 : 1)
    );

    const c1 = palette[0];
    const c2 = palette[1];

    /* 中心闪光 */
    this._spawn(x, y, z, 0, 0, 0, 0.26, 2.6, 1, 0.96, 0.86, 1, 4);

    /* 形状参数 */
    let drag = 0.976;
    let grav = 1.5;
    let ttl = 2.0;
    if (planar) {
      drag = 0.972;
      grav = 0.55;
      ttl = 2.2;
    } else if (style === 'willow') {
      drag = 0.986;
      grav = 3.0;
      ttl = 2.9;
    } else if (style === 'chrysanthemum') {
      drag = 0.979;
      grav = 1.0;
      ttl = 2.35;
    }

    const speed = radius / 0.55;

    for (let i = 0; i < count; i++) {
      let dx = 0;
      let dy = 0;
      let dz = 0;
      let layer = 1;

      if (planar) {
        let u = 0;
        let v = 0;
        if (style === 'heart') {
          const p = HEART_PTS[((i / count) * HEART_PTS.length) | 0];
          u = p[0] + rnd(-0.014, 0.014);
          v = p[1] + 0.16 + rnd(-0.014, 0.014);
        } else if (style === 'star') {
          const p = STAR_PTS[((i / count) * STAR_PTS.length) | 0];
          u = p[0] + rnd(-0.014, 0.014);
          v = p[1] + rnd(-0.014, 0.014);
        } else {
          const a = (i / count) * TAU;
          const rr = rnd(0.975, 1.025);
          u = Math.cos(a) * rr;
          v = Math.sin(a) * rr;
        }
        const k = rnd(0.988, 1.012);
        const [px, py, pz] = this._planar(u * k, v * k);
        dx = px;
        dy = py;
        dz = pz;

        /* 内侧再补一层，轮廓之间不会显得空 */
        if (style === 'heart' || style === 'star') layer = i % 4 === 0 ? 0.72 : 1;
      } else if (style === 'willow') {
        const u = rnd(-1, 1);
        const phi = Math.random() * TAU;
        const s = Math.sqrt(1 - u * u);
        dx = s * Math.cos(phi);
        dy = u * 0.55 + 0.62; /* 上半球为主，落下来才有"柳"的感觉 */
        dz = s * Math.sin(phi);
      } else if (style === 'chrysanthemum') {
        const u = rnd(-1, 1);
        const phi = Math.random() * TAU;
        const s = Math.sqrt(1 - u * u);
        layer = i % 2 === 0 ? 1 : 0.58;
        dx = s * Math.cos(phi);
        dy = u;
        dz = s * Math.sin(phi);
      } else {
        const u = rnd(-1, 1);
        const phi = Math.random() * TAU;
        const s = Math.sqrt(1 - u * u);
        const rr = rnd(0.86, 1.0);
        dx = s * Math.cos(phi) * rr;
        dy = u * rr;
        dz = s * Math.sin(phi) * rr;
      }

      const sp = speed * layer * rnd(0.94, 1.06);
      const vx = dx * sp;
      const vy = dy * sp;
      const vz = dz * sp;

      const mix = Math.random() * Math.random();
      const cr = (c1[0] + (c2[0] - c1[0]) * mix) * rnd(0.94, 1.08);
      const cg = (c1[1] + (c2[1] - c1[1]) * mix) * rnd(0.94, 1.08);
      const cb = (c1[2] + (c2[2] - c1[2]) * mix) * rnd(0.94, 1.08);

      this._spawn(
        x + dx * 0.12,
        y + dy * 0.12,
        z + dz * 0.12,
        vx,
        vy,
        vz,
        ttl * rnd(0.86, 1.14),
        rnd(0.3, 0.52) * (style === 'willow' ? 0.8 : 1),
        cr,
        cg,
        cb,
        drag,
        grav
      );
    }

    const pan = this._pan(this._p.set(x, y, z));
    const dist = this._tmp.length();
    this.audio?.burst(clamp(1.35 - dist / 34, 0.4, 1.3), pan);
  }

  /* ---------------- 粒子 ---------------- */

  _spawn(x, y, z, vx, vy, vz, ttl, size, r, g, b, drag, grav) {
    const i = this.head;
    this.head = (i + 1) % this.max;
    const i3 = i * 3;

    this.pPos[i3] = x;
    this.pPos[i3 + 1] = y;
    this.pPos[i3 + 2] = z;

    this.pTrail[i3] = x;
    this.pTrail[i3 + 1] = y;
    this.pTrail[i3 + 2] = z;

    this.pVel[i3] = vx;
    this.pVel[i3 + 1] = vy;
    this.pVel[i3 + 2] = vz;

    this.pCol[i3] = r;
    this.pCol[i3 + 1] = g;
    this.pCol[i3 + 2] = b;

    this.pTtl[i] = ttl;
    this.pLife[i] = ttl;
    this.pSize[i] = size;
    this.pAlpha[i] = 1;
    this.pDrag[i] = drag;
    this.pGrav[i] = grav;
    this.pSeed[i] = Math.random();

    const j = i * 6;
    this.lPos[j] = x;
    this.lPos[j + 1] = y;
    this.lPos[j + 2] = z;
    this.lPos[j + 3] = x;
    this.lPos[j + 4] = y;
    this.lPos[j + 5] = z;

    this.lCol[j] = r * 0.35;
    this.lCol[j + 1] = g * 0.35;
    this.lCol[j + 2] = b * 0.35;
    this.lCol[j + 3] = r;
    this.lCol[j + 4] = g;
    this.lCol[j + 5] = b;

    this.lAlpha[i * 2] = 0;
    this.lAlpha[i * 2 + 1] = 1;
  }

  /* ---------------- 每帧 ---------------- */

  update(dt) {
    this.time += dt;

    /* 延时队列（齐射用） */
    for (let i = this.queue.length - 1; i >= 0; i--) {
      if (this.time >= this.queue[i].at) {
        const job = this.queue[i];
        this.queue.splice(i, 1);
        job.fn();
      }
    }

    /* 升空 */
    for (let i = this.rockets.length - 1; i >= 0; i--) {
      const r = this.rockets[i];
      r.t += dt;
      const k = Math.min(1, r.t / r.dur);
      const e = 1 - Math.pow(1 - k, 2);
      r.y = r.y0 + (r.y1 - r.y0) * e;

      /* 尾迹 */
      this._spawn(
        r.x + rnd(-0.06, 0.06),
        r.y + rnd(-0.05, 0.05),
        r.z + rnd(-0.06, 0.06),
        rnd(-0.3, 0.3),
        rnd(-1.6, -0.3),
        rnd(-0.3, 0.3),
        rnd(0.16, 0.34),
        rnd(0.15, 0.28),
        1,
        0.8,
        0.46,
        0.93,
        0.5
      );

      if (k >= 1) {
        this.burst(r.x, r.y1, r.z, r.style, r.palette, r.radius);
        this.rockets.splice(i, 1);
      }
    }

    /* 自动放 */
    this.timer -= dt;
    if (this.timer <= 0) {
      this.timer = this.reduced ? rnd(8, 14) : rnd(2.8, 5.4);
      if (!this.reduced && this.launched > 0 && this.launched % 6 === 0) {
        for (let i = 0; i < 3; i++) {
          this.queue.push({ at: this.time + i * 0.26, fn: () => this._autoLaunch() });
        }
      } else {
        this._autoLaunch();
      }
    }

    this._integrate(dt);
  }

  _integrate(dt) {
    const n = this.max;
    const pos = this.pPos;
    const vel = this.pVel;
    const trail = this.pTrail;
    const lPos = this.lPos;
    const lAlpha = this.lAlpha;

    const frame = dt * 60;
    const kTrail = 1 - Math.pow(0.75, frame);
    let alive = 0;

    for (let i = 0; i < n; i++) {
      const life = this.pLife[i];
      if (life <= 0) continue;

      const next = life - dt;
      if (next <= 0) {
        this.pLife[i] = 0;
        this.pAlpha[i] = 0;
        this.pSize[i] = 0;
        lAlpha[i * 2] = 0;
        lAlpha[i * 2 + 1] = 0;
        continue;
      }

      this.pLife[i] = next;
      const i3 = i * 3;

      const d = Math.pow(this.pDrag[i], frame);
      const vx = vel[i3] * d;
      const vy = vel[i3 + 1] * d - this.pGrav[i] * dt;
      const vz = vel[i3 + 2] * d;

      vel[i3] = vx;
      vel[i3 + 1] = vy;
      vel[i3 + 2] = vz;

      pos[i3] += vx * dt;
      pos[i3 + 1] += vy * dt;
      pos[i3 + 2] += vz * dt;

      const ttl = this.pTtl[i];
      const age = ttl - next;
      const t = next / ttl;

      let a = Math.pow(t, 1.15);
      a *= 0.74 + 0.26 * Math.sin(age * 26 + this.pSeed[i] * TAU);
      if (age < 0.07) a *= 0.5 + 0.5 * (age / 0.07);
      this.pAlpha[i] = a;

      trail[i3] += (pos[i3] - trail[i3]) * kTrail;
      trail[i3 + 1] += (pos[i3 + 1] - trail[i3 + 1]) * kTrail;
      trail[i3 + 2] += (pos[i3 + 2] - trail[i3 + 2]) * kTrail;

      const j = i * 6;
      lPos[j] = trail[i3];
      lPos[j + 1] = trail[i3 + 1];
      lPos[j + 2] = trail[i3 + 2];
      lPos[j + 3] = pos[i3];
      lPos[j + 4] = pos[i3 + 1];
      lPos[j + 5] = pos[i3 + 2];

      lAlpha[i * 2] = 0;
      lAlpha[i * 2 + 1] = a * 0.75;

      alive += 1;
    }

    this.alive = alive;

    this.pointsGeo.attributes.position.needsUpdate = true;
    this.pointsGeo.attributes.aColor.needsUpdate = true;
    this.pointsGeo.attributes.aSize.needsUpdate = true;
    this.pointsGeo.attributes.aAlpha.needsUpdate = true;

    this.linesGeo.attributes.position.needsUpdate = true;
    this.linesGeo.attributes.aColor.needsUpdate = true;
    this.linesGeo.attributes.aAlpha.needsUpdate = true;
  }
}
