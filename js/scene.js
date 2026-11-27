/**
 * scene.js — 粒子圣诞树 · 星尘 · 落雪 · 相机
 * 全部使用原生 Three.js 着色器实现，无额外依赖。
 */
import * as THREE from 'three';
import { CONFIG } from './config.js';

const TAU = Math.PI * 2;
const rnd = (a, b) => a + Math.random() * (b - a);

export const TREE_HEIGHT = 9.2;
export const TREE_RADIUS = 3.35;

/* ------------------------------------------------------------------ */
/* 着色器                                                              */
/* ------------------------------------------------------------------ */

const TREE_VERT = /* glsl */ `
  attribute vec3 aColor;
  attribute vec3 aStart;
  attribute float aSize;
  attribute float aPhase;
  attribute float aDelay;

  uniform float uTime;
  uniform float uProgress;
  uniform float uPixelRatio;
  uniform float uSizeScale;

  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    float p = clamp((uProgress - aDelay * 0.55) / 0.45, 0.0, 1.0);
    p = p * p * (3.0 - 2.0 * p);

    vec3 pos = mix(aStart, position, p);

    /* 微风：只做极轻微的位移，让整棵树"呼吸" */
    float sway = sin(uTime * 0.8 + aPhase * 6.283 + pos.y * 0.55) * 0.028 * p;
    pos.x += sway;
    pos.z += cos(uTime * 0.66 + aPhase * 6.283 + pos.y * 0.42) * 0.024 * p;

    vec4 mv = modelViewMatrix * vec4(pos, 1.0);

    float twinkle = 0.58 + 0.42 * sin(uTime * 2.0 + aPhase * 62.83);
    vAlpha = twinkle * (0.18 + 0.82 * p);
    vColor = aColor;

    gl_PointSize = clamp(aSize * uSizeScale * uPixelRatio * (560.0 / max(-mv.z, 0.5)), 1.0, 26.0);
    gl_Position = projectionMatrix * mv;
  }
`;

const TREE_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = dot(c, c) * 4.0;
    if (d > 1.0) discard;
    float a = 1.0 - d;
    a = a * a * (0.55 + 0.9 * a);
    float alpha = a * vAlpha;
    gl_FragColor = vec4(vColor * alpha * 1.35, alpha);
  }
`;

const SNOW_VERT = /* glsl */ `
  attribute float aSeed;
  uniform float uTime;
  uniform float uPixelRatio;
  uniform float uHeight;
  uniform float uSize;

  varying float vAlpha;

  void main() {
    vec3 p = position;
    float speed = 0.32 + aSeed * 0.62;
    p.y = mod(position.y - uTime * speed, uHeight);
    p.x += sin(uTime * 0.42 + aSeed * 20.0) * 0.85;
    p.z += cos(uTime * 0.33 + aSeed * 13.0) * 0.65;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = clamp((0.5 + aSeed) * uSize * uPixelRatio * (340.0 / max(-mv.z, 0.5)), 1.0, 12.0);
    vAlpha = (0.2 + aSeed * 0.55) * smoothstep(0.0, 3.0, p.y);
    gl_Position = projectionMatrix * mv;
  }
`;

const SNOW_FRAG = /* glsl */ `
  varying float vAlpha;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = dot(c, c) * 4.0;
    if (d > 1.0) discard;
    float a = (1.0 - d) * (1.0 - d) * vAlpha;
    gl_FragColor = vec4(vec3(0.88, 0.95, 1.0) * a, a);
  }
`;

/* ------------------------------------------------------------------ */
/* 泛光（Bloom）着色器                                                  */
/* ------------------------------------------------------------------ */

const FS_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/* 只留下超过阈值的亮部，阈值边缘用 smoothstep 做软过渡 */
const EXTRACT_FRAG = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform float uThreshold;
  uniform float uKnee;
  varying vec2 vUv;

  void main() {
    vec3 c = texture2D(tDiffuse, vUv).rgb;
    float lum = max(c.r, max(c.g, c.b));
    float w = smoothstep(uThreshold, uThreshold + uKnee, lum);
    gl_FragColor = vec4(c * w, 1.0);
  }
`;

/* 9-tap 可分离高斯：横向 / 纵向各跑一遍，两次不同半径叠出更宽的光晕 */
const BLUR_FRAG = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform vec2 uTexel;
  uniform vec2 uDir;
  uniform float uRadius;
  varying vec2 vUv;

  void main() {
    vec2 off = uTexel * uDir * uRadius;
    vec3 sum = texture2D(tDiffuse, vUv).rgb * 0.227027;
    sum += (texture2D(tDiffuse, vUv + off * 1.384615).rgb +
            texture2D(tDiffuse, vUv - off * 1.384615).rgb) * 0.316216;
    sum += (texture2D(tDiffuse, vUv + off * 3.230769).rgb +
            texture2D(tDiffuse, vUv - off * 3.230769).rgb) * 0.070270;
    gl_FragColor = vec4(sum, 1.0);
  }
`;

/* 泛光用加色叠回已经画好的主画面，所以这里只输出光晕本身 */
const COMPOSITE_FRAG = /* glsl */ `
  uniform sampler2D tBloom;
  uniform vec3 uTint;
  uniform float uStrength;
  varying vec2 vUv;

  void main() {
    vec3 bloom = texture2D(tBloom, vUv).rgb * uTint * uStrength;
    gl_FragColor = vec4(bloom, 1.0);
  }
`;

/* ------------------------------------------------------------------ */
/* 贴图工具                                                            */
/* ------------------------------------------------------------------ */

function canvas2d(size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return c;
}

function glowTexture(colorStops, size = 256) {
  const c = canvas2d(size);
  const ctx = c.getContext('2d');
  const m = size / 2;
  const g = ctx.createRadialGradient(m, m, 0, m, m, m);
  colorStops.forEach(([stop, color]) => g.addColorStop(stop, color));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function starTexture() {
  const size = 256;
  const c = canvas2d(size);
  const ctx = c.getContext('2d');
  const m = size / 2;

  const core = ctx.createRadialGradient(m, m, 0, m, m, m);
  core.addColorStop(0, 'rgba(255,253,242,1)');
  core.addColorStop(0.1, 'rgba(255,241,203,0.95)');
  core.addColorStop(0.26, 'rgba(255,210,124,0.45)');
  core.addColorStop(0.55, 'rgba(255,186,88,0.11)');
  core.addColorStop(1, 'rgba(255,170,60,0)');
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, size, size);

  ctx.globalCompositeOperation = 'lighter';
  const ray = (w, h) => {
    const g = ctx.createRadialGradient(m, m, 0, m, m, m);
    g.addColorStop(0, 'rgba(255,248,222,0.9)');
    g.addColorStop(0.35, 'rgba(255,220,150,0.22)');
    g.addColorStop(1, 'rgba(255,190,90,0)');
    ctx.save();
    ctx.translate(m, m);
    ctx.scale(w / size, h / size);
    ctx.translate(-m, -m);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    ctx.restore();
  };
  ray(size * 1.0, size * 0.075);
  ray(size * 0.075, size * 1.0);

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/* ------------------------------------------------------------------ */
/* 树体几何                                                            */
/* ------------------------------------------------------------------ */

function buildTree(count) {
  const pos = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const size = new Float32Array(count);
  const phase = new Float32Array(count);
  const delay = new Float32Array(count);
  const start = new Float32Array(count * 3);

  const c = new THREE.Color();

  for (let i = 0; i < count; i++) {
    const r = Math.random();
    let t, rad, ang, kind;

    if (r < 0.52) {
      /* 表层针叶：按面积分布，再掺入一部分均匀高度，让上半段不至于太空 */
      t = Math.random() < 0.45 ? 1 - Math.sqrt(Math.random()) : Math.random();
      ang = Math.random() * TAU;
      rad = TREE_RADIUS * Math.pow(1 - t, 1.08) * rnd(0.7, 1.0);
      kind = 'leaf';
    } else if (r < 0.79) {
      /* 螺旋灯带：半径与角速度都带扰动，避免变成一根"铁丝" */
      t = Math.pow(Math.random(), 0.88);
      ang = t * TAU * 6.0 + rnd(-0.55, 0.55) + Math.sin(t * 19.0) * 0.22;
      rad =
        TREE_RADIUS *
        Math.pow(1 - t, 1.06) *
        (1.0 + Math.sin(t * 26.0 + 1.1) * 0.07) *
        rnd(0.96, 1.18);
      kind = 'garland';
    } else if (r < 0.925) {
      /* 内部体积 */
      t = 1 - Math.sqrt(Math.random());
      ang = Math.random() * TAU;
      rad = TREE_RADIUS * Math.pow(1 - t, 1.03) * Math.random() * 0.92;
      kind = 'inner';
    } else {
      /* 外围星尘 */
      t = Math.random();
      ang = Math.random() * TAU;
      rad = TREE_RADIUS * Math.pow(1 - t, 1.0) * rnd(1.14, 1.55);
      kind = 'dust';
    }

    const y = t * TREE_HEIGHT + rnd(-0.055, 0.055);
    const i3 = i * 3;
    pos[i3] = Math.cos(ang) * rad;
    pos[i3 + 1] = y;
    pos[i3 + 2] = Math.sin(ang) * rad * 0.94;

    /* 颜色 */
    let s, l;
    if (kind === 'leaf') {
      c.setHSL(rnd(0.4, 0.47), rnd(0.5, 0.86), rnd(0.3, 0.56));
      s = rnd(0.06, 0.145);
    } else if (kind === 'garland') {
      c.setHSL(rnd(0.11, 0.13), 0.92, rnd(0.6, 0.72));
      s = rnd(0.08, 0.165);
    } else if (kind === 'inner') {
      c.setHSL(rnd(0.4, 0.46), rnd(0.5, 0.8), rnd(0.16, 0.3));
      s = rnd(0.045, 0.105);
    } else {
      c.setHSL(0.12, 0.35, rnd(0.72, 0.92));
      s = rnd(0.05, 0.115);
    }

    /* 少量红/暖白"装饰球" */
    const ornament = Math.random();
    if (ornament < 0.045 && kind !== 'inner') {
      c.setHSL(rnd(0.985, 1.0), 0.85, rnd(0.52, 0.62));
      s = rnd(0.1, 0.185);
    } else if (ornament > 0.972) {
      c.setHSL(0.11, 0.2, 0.94);
      s = rnd(0.09, 0.16);
    }

    col[i3] = c.r;
    col[i3 + 1] = c.g;
    col[i3 + 2] = c.b;

    size[i] = s;
    phase[i] = Math.random();
    delay[i] = Math.random() * 0.62 + (1 - t) * 0.12;

    /* 从四周收拢的起始位置 */
    const a = Math.random() * TAU;
    const phi = Math.acos(rnd(-1, 1));
    const R = rnd(9, 17);
    start[i3] = Math.sin(phi) * Math.cos(a) * R;
    start[i3 + 1] = TREE_HEIGHT * 0.45 + Math.cos(phi) * R * 0.6;
    start[i3 + 2] = Math.sin(phi) * Math.sin(a) * R;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
  geo.setAttribute('aDelay', new THREE.BufferAttribute(delay, 1));
  geo.setAttribute('aStart', new THREE.BufferAttribute(start, 3));
  geo.computeBoundingSphere();
  return geo;
}

/* ------------------------------------------------------------------ */
/* World                                                               */
/* ------------------------------------------------------------------ */

export class World {
  constructor(canvas, { mobile = false, reduced = false } = {}) {
    this.canvas = canvas;
    this.mobile = mobile;
    this.reduced = reduced;
    this.pointer = new THREE.Vector2(-10, -10);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !mobile,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.dpr = Math.min(window.devicePixelRatio || 1, mobile ? 1.8 : 2);
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x04070e, 1);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      mobile ? 58 : 42,
      window.innerWidth / window.innerHeight,
      0.1,
      300
    );

    this.root = new THREE.Group();
    this.scene.add(this.root);

    this.cam = { theta: 0.42, phi: 0.085, dist: 17, base: 17, targetY: TREE_HEIGHT * 0.5 };
    this.drag = { active: false, id: null, x: 0, y: 0, moved: 0, t: 0 };
    this.idle = 0;

    /* 先铺环境，再种树：雪地要垫在树的下面 */
    this.buildTree();
    this.buildStar();
    this.buildGround();
    this.buildSnow();

    this.clock = new THREE.Clock();
    this.time = 0;
    this.progress = 0;
    this.bloom = false;
    this.buildBloom();
    this.resize();
  }

  /* ---------------- 组件 ---------------- */

  buildTree() {
    const count = this.mobile ? 8200 : 19000;
    this.treeMat = new THREE.ShaderMaterial({
      vertexShader: TREE_VERT,
      fragmentShader: TREE_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uProgress: { value: 0 },
        uPixelRatio: { value: this.dpr },
        uSizeScale: { value: this.mobile ? 1.24 : 1 },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
    });

    const geo = buildTree(count);
    this.tree = new THREE.Points(geo, this.treeMat);
    this.tree.frustumCulled = false;
    this.root.add(this.tree);

    /* 锥体体积光：让粒子树有"实体"而非只有轮廓 */
    const coneGeo = new THREE.ConeGeometry(TREE_RADIUS * 0.96, TREE_HEIGHT, 48, 1, true);
    const coneMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uProgress: { value: 0 } },
      vertexShader: /* glsl */ `
        varying float vY;
        varying vec3 vN;
        varying vec3 vView;
        void main() {
          vY = uv.y;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vN = normalize(normalMatrix * normal);
          vView = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uProgress;
        varying float vY;
        varying vec3 vN;
        varying vec3 vView;
        void main() {
          float body = smoothstep(0.02, 0.36, vY) * (1.0 - smoothstep(0.6, 1.0, vY));
          float facing = abs(dot(normalize(vN), normalize(vView)));
          float a = body * pow(facing, 0.75) * 0.09 * uProgress;
          gl_FragColor = vec4(vec3(0.06, 0.42, 0.28) * a * 1.6, a);
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    const cone = new THREE.Mesh(coneGeo, coneMat);
    cone.position.y = TREE_HEIGHT / 2;
    cone.renderOrder = 0;
    this.root.add(cone);
    this.cone = cone;
    this.coneMat = coneMat;
  }

  buildStar() {
    this.starMat = new THREE.SpriteMaterial({
      map: starTexture(),
      color: 0xffffff,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      opacity: 0,
    });
    this.star = new THREE.Sprite(this.starMat);
    this.star.position.set(0, TREE_HEIGHT + 0.34, 0);
    this.star.scale.setScalar(2.4);
    this.root.add(this.star);

    const halo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: glowTexture([
          [0, 'rgba(120,255,205,0.5)'],
          [0.28, 'rgba(46,190,150,0.22)'],
          [0.62, 'rgba(20,110,110,0.07)'],
          [1, 'rgba(10,60,80,0)'],
        ]),
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        opacity: 0.55,
      })
    );
    halo.position.set(0, TREE_HEIGHT * 0.46, -1.5);
    halo.scale.setScalar(24);
    this.root.add(halo);
    this.halo = halo;
  }

  buildGround() {
    const tex = glowTexture([
      [0, 'rgba(80,255,190,0.5)'],
      [0.22, 'rgba(40,200,150,0.2)'],
      [0.55, 'rgba(20,120,110,0.06)'],
      [1, 'rgba(0,0,0,0)'],
    ]);
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(16, 16),
      new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        opacity: 0.85,
      })
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = -0.04;
    this.root.add(mesh);
    this.ground = mesh;
  }

  buildSnow() {
    const count = this.mobile ? 420 : 900;
    const pos = new Float32Array(count * 3);
    const seed = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      pos[i3] = rnd(-26, 26);
      pos[i3 + 1] = rnd(0, 30);
      pos[i3 + 2] = rnd(-22, 14);
      seed[i] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));

    this.snowMat = new THREE.ShaderMaterial({
      vertexShader: SNOW_VERT,
      fragmentShader: SNOW_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: this.dpr },
        uHeight: { value: 30 },
        uSize: { value: this.mobile ? 1.15 : 1 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.snow = new THREE.Points(geo, this.snowMat);
    this.snow.frustumCulled = false;
    this.root.add(this.snow);
  }

  /* ---------------- 泛光 ---------------- */

  /**
   * 泛光走「另画一遍低分辨率场景」的路子：
   * 主画面仍然按原来的方式直接渲染到 canvas，一个像素都不动；
   * 再在低分辨率 target 里画一遍，提亮部、模糊、加色叠回去。
   * 这样不会改变原来的色调，也不会因为 render target 的 colorSpace 把内置材质压暗。
   */
  buildBloom() {
    const B = CONFIG.bloom || {};
    if (B.enabled === false) return;

    this.bloomStrength = Math.max(0, Number(B.strength) || 0) * (this.mobile ? 0.88 : 1);
    this.bloomScale = THREE.MathUtils.clamp(Number(B.scale) || 0.42, 0.2, 0.6) * (this.mobile ? 0.9 : 1);
    this.bloomRadius = Math.max(1, Number(B.radius) || 2.2);

    this.extractMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uThreshold: { value: Number(B.threshold) || 0.7 },
        uKnee: { value: Math.max(0.001, Number(B.knee) || 0.18) },
      },
      vertexShader: FS_VERT,
      fragmentShader: EXTRACT_FRAG,
      depthTest: false,
      depthWrite: false,
    });

    this.blurMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uTexel: { value: new THREE.Vector2(1, 1) },
        uDir: { value: new THREE.Vector2(1, 0) },
        uRadius: { value: 1 },
      },
      vertexShader: FS_VERT,
      fragmentShader: BLUR_FRAG,
      depthTest: false,
      depthWrite: false,
    });

    this.compositeMat = new THREE.ShaderMaterial({
      uniforms: {
        tBloom: { value: null },
        uTint: { value: new THREE.Vector3(1, 0.96, 0.9) },
        uStrength: { value: this.bloomStrength },
      },
      vertexShader: FS_VERT,
      fragmentShader: COMPOSITE_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
    });

    this.fsScene = new THREE.Scene();
    this.fsQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.extractMat);
    this.fsQuad.frustumCulled = false;
    this.fsScene.add(this.fsQuad);
    this.fsCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    this.bloomType = THREE.UnsignedByteType;
    this._clearColor = new THREE.Color();
    this.bloom = true;
  }

  ensureBloomTargets() {
    if (!this.bloom) return;

    const w = Math.max(64, Math.round(this.canvas.width * this.bloomScale));
    const h = Math.max(64, Math.round(this.canvas.height * this.bloomScale));
    if (this.bloomSource && this.bloomSource.width === w && this.bloomSource.height === h) return;

    [this.bloomSource, this.bloomA, this.bloomB].forEach((t) => t?.dispose());

    const base = {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: this.bloomType,
      stencilBuffer: false,
      generateMipmaps: false,
    };

    this.bloomSource = new THREE.WebGLRenderTarget(w, h, { ...base, depthBuffer: true });
    this.bloomA = new THREE.WebGLRenderTarget(w, h, { ...base, depthBuffer: false });
    this.bloomB = new THREE.WebGLRenderTarget(w, h, { ...base, depthBuffer: false });
  }

  drawFullscreen(material, target) {
    this.fsQuad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.autoClear = true;
    this.renderer.render(this.fsScene, this.fsCamera);
  }

  /** 横向 + 纵向各一遍，结果留在 from 里 */
  blurPass(from, to, radius) {
    const u = this.blurMat.uniforms;
    u.tDiffuse.value = from.texture;
    u.uRadius.value = radius;

    u.uDir.value.set(1, 0);
    this.drawFullscreen(this.blurMat, to);

    u.tDiffuse.value = to.texture;
    u.uDir.value.set(0, 1);
    this.drawFullscreen(this.blurMat, from);
  }

  renderBloom() {
    if (!this.bloom || !this.bloomSource) return;

    const r = this.renderer;
    const src = this.bloomSource;
    r.getClearColor(this._clearColor);
    const prevAlpha = r.getClearAlpha();

    /* 1. 低分辨率重绘场景，只当泛光来源。
       体积光 / 星云光晕 / 地面光本来就是大块柔光，再泛光会把整棵树糊成一团；
       它们只留在主画面里，泛光源只取粒子、星星、照片与烟花这些真正的亮点。 */
    r.setRenderTarget(src);
    r.setClearColor(0x000000, 1);
    r.autoClear = true;
    const pr = this.dpr * this.bloomScale;
    this.treeMat.uniforms.uPixelRatio.value = pr;
    this.snowMat.uniforms.uPixelRatio.value = pr;

    const soft = [this.cone, this.halo, this.ground];
    const softVisible = soft.map((o) => (o ? o.visible : false));
    soft.forEach((o) => {
      if (o) o.visible = false;
    });
    try {
      r.render(this.scene, this.camera);
    } finally {
      soft.forEach((o, i) => {
        if (o) o.visible = softVisible[i];
      });
      this.treeMat.uniforms.uPixelRatio.value = this.dpr;
      this.snowMat.uniforms.uPixelRatio.value = this.dpr;
    }

    /* 2. 提取亮部 */
    this.extractMat.uniforms.tDiffuse.value = src.texture;
    this.drawFullscreen(this.extractMat, this.bloomA);

    /* 3. 两轮可分离模糊。半径按 dpr 放大：泛光缓冲跟着画布像素走，
       Retina 上目标更大，半径也要同比放大，肉眼看到的光晕宽度才一致。 */
    const u = this.blurMat.uniforms;
    u.uTexel.value.set(1 / src.width, 1 / src.height);
    this.blurPass(this.bloomA, this.bloomB, this.dpr);
    this.blurPass(this.bloomA, this.bloomB, this.bloomRadius * this.dpr);

    /* 4. 加色叠回主画面（不能再清一次屏） */
    this.compositeMat.uniforms.tBloom.value = this.bloomA.texture;
    this.compositeMat.uniforms.uStrength.value = this.bloomStrength;
    this.fsQuad.material = this.compositeMat;
    r.setRenderTarget(null);
    r.setClearColor(this._clearColor, prevAlpha);
    r.autoClear = false;
    r.render(this.fsScene, this.fsCamera);
    r.autoClear = true;
  }

  /* ---------------- 相机 ---------------- */

  setOrbitRadius(r) {
    this.orbitRadius = r;
    this.resize();
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(w, h, false);
    this.ensureBloomTargets();

    const vTan = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
    const hTan = vTan * this.camera.aspect;

    const contentR = Math.max((this.orbitRadius || 5.2) * 0.96 + 0.85, TREE_HEIGHT * 0.5 + 0.45);
    const treeH = TREE_HEIGHT + 0.55;

    /* 顶部标题与底部按钮占位（px），树在这两块之间构图 */
    const heroPx = this.mobile ? 132 : 160;
    const hudPx = this.mobile ? 138 : 112;
    const availFrac = Math.max(0.42, (h - heroPx - hudPx) / h);

    const distByWidth = contentR / hTan;
    const distByHeight = treeH / availFrac / 2 / vTan;
    const dist = Math.max(distByWidth, distByHeight) * 1.02;

    this.cam.base = dist;
    if (!this.userZoomed) this.cam.dist = dist;

    /* 垂直构图：树高放得下就居中，放不下就贴住标题下沿；矮屏再让一点 */
    const halfH = dist * vTan;
    const treePx = (treeH / (2 * halfH)) * h;
    const slack = h - heroPx - hudPx - treePx;
    const shortBump = Math.max(0, (880 - h) * 0.1);
    const topPx = heroPx + Math.max(0, slack * 0.46) + shortBump;
    const topY = TREE_HEIGHT + 0.34;
    this.cam.targetY = topY - (0.5 - topPx / h) * 2 * halfH;
  }

  /* ---------------- 交互 ---------------- */

  bindControls() {
    const el = this.canvas;

    el.addEventListener('pointerdown', (e) => {
      if (this.drag.active) return;
      this.drag.active = true;
      this.drag.id = e.pointerId;
      this.drag.x = e.clientX;
      this.drag.y = e.clientY;
      this.drag.moved = 0;
      this.drag.t = performance.now();
      el.setPointerCapture?.(e.pointerId);
      el.classList.add('is-dragging');
    });

    el.addEventListener('pointermove', (e) => {
      this.pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
      this.pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;
      this.pointerCss = { x: e.clientX, y: e.clientY };

      if (!this.drag.active || e.pointerId !== this.drag.id) return;
      const dx = e.clientX - this.drag.x;
      const dy = e.clientY - this.drag.y;
      this.drag.x = e.clientX;
      this.drag.y = e.clientY;
      this.drag.moved += Math.abs(dx) + Math.abs(dy);
      this.cam.theta -= dx * 0.0045;
      this.cam.phi = THREE.MathUtils.clamp(this.cam.phi + dy * 0.0022, -0.22, 0.52);
      this.idle = 0;
    });

    const end = (e) => {
      if (!this.drag.active) return;
      this.drag.active = false;
      el.classList.remove('is-dragging');
      this.tap = this.drag.moved < 10 && performance.now() - this.drag.t < 700;
      this.tapPos = { x: this.drag.x, y: this.drag.y };
      el.releasePointerCapture?.(e.pointerId);
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);

    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.zoom(e.deltaY * 0.0012);
      },
      { passive: false }
    );

    /* 双指缩放 */
    let pinch = 0;
    el.addEventListener(
      'touchmove',
      (e) => {
        if (e.touches.length !== 2) return;
        e.preventDefault();
        const [a, b] = e.touches;
        const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        if (pinch) this.zoom((pinch - d) * 0.004);
        pinch = d;
      },
      { passive: false }
    );
    el.addEventListener('touchend', () => (pinch = 0));
  }

  zoom(amount) {
    const d = THREE.MathUtils.clamp(this.cam.dist * (1 + amount), this.cam.base * 0.62, this.cam.base * 1.7);
    this.cam.dist = d;
    this.userZoomed = true;
    this.idle = 0;
  }

  /* ---------------- 每帧 ---------------- */

  update(dt) {
    this.time += dt;
    const t = this.time;

    if (!this.reduced) {
      this.progress = Math.min(1, this.progress + dt * 0.36);
    } else {
      this.progress = Math.min(1, this.progress + dt * 1.4);
    }

    this.treeMat.uniforms.uTime.value = t;
    this.treeMat.uniforms.uProgress.value = this.progress;
    this.coneMat.uniforms.uProgress.value = this.progress;
    this.snowMat.uniforms.uTime.value = t;

    /* 星星：树成形后亮起 */
    const starIn = THREE.MathUtils.clamp((this.progress - 0.72) / 0.28, 0, 1);
    this.starMat.opacity = starIn * (0.92 + 0.08 * Math.sin(t * 2.4));
    this.star.scale.setScalar(2.25 + Math.sin(t * 1.6) * 0.09 + starIn * 0.14);
    if (this.halo) this.halo.material.opacity = 0.45 * starIn + 0.1;

    /* 相机：闲置时极缓慢自转 */
    this.idle += dt;
    if (this.idle > 1.2) this.cam.theta += dt * 0.014;

    const phi = this.cam.phi;
    const cy = this.cam.targetY;
    const rxz = Math.cos(phi) * this.cam.dist;
    this.camera.position.set(
      Math.sin(this.cam.theta) * rxz,
      cy + Math.sin(phi) * this.cam.dist,
      Math.cos(this.cam.theta) * rxz
    );
    this.camera.lookAt(0, cy, 0);
  }

  render() {
    this.renderer.setRenderTarget(null);
    this.renderer.autoClear = true;
    this.renderer.render(this.scene, this.camera);
    this.renderBloom();
  }
}
