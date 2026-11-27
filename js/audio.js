/**
 * audio.js — 背景音乐与音效
 *
 * 素材全部是现成的免费录音，不是程序合成的：
 *   audio/music.mp3      leberch — christmas（Pixabay Content License，已重编码 128kbps）
 *   audio/firework.mp3   Distant Explosion — Mr_KeybOred（CC0）
 *   audio/card.mp3       Card.wav — CaptainYulef（CC0）
 * 许可与来源详见 audio/CREDITS.md。
 *
 * 播放用 Web Audio（AudioBuffer），好处是循环无缝、可以单独控音量与声像，
 * 并且浏览器自动播放策略要求的"一次用户手势"能统一处理。
 */

const FILES = {
  /* v 后缀用于换曲时绕过浏览器缓存（fetch 用了 force-cache，不换 URL 会一直放旧文件） */
  music: './audio/music.mp3?v=2',
  firework: './audio/firework.mp3',
  card: './audio/card.mp3',
};

const KEY = 'xmas:music:v1';

/* 音量表：烟花刻意压得很低，只是画面的"空气感"，不抢戏 */
const MIX = {
  music: 0.42,
  firework: 0.14,
  card: 0.4,
};

/**
 * 去掉 MP3 首尾编码静音造成的接缝。
 * 做法：裁掉开头 fade 秒，再把被裁掉的那段交叉淡化进结尾，循环时听不出断点。
 */
function seamless(ctx, buf, fade = 0.16) {
  const sr = buf.sampleRate;
  const n = Math.min(Math.floor(sr * fade), Math.floor(buf.length * 0.2));
  if (n < 64) return buf;

  const ch = buf.numberOfChannels;
  const out = ctx.createBuffer(ch, buf.length - n, sr);
  const fadeIn = new Float32Array(n);

  for (let c = 0; c < ch; c++) {
    const src = buf.getChannelData(c);
    const dst = out.getChannelData(c);

    /* 被裁掉的开头，用来和结尾做等功率交叉淡化 */
    for (let i = 0; i < n; i++) fadeIn[i] = src[i];
    for (let i = n; i < buf.length; i++) dst[i - n] = src[i];

    const len = dst.length;
    for (let i = 0; i < n; i++) {
      const w = (i + 1) / n;
      const tail = Math.cos((w * Math.PI) / 2);
      const head = Math.sin((w * Math.PI) / 2);
      const j = len - n + i;
      dst[j] = dst[j] * tail + fadeIn[i] * head;
    }
  }

  return out;
}

export class AudioBus {
  constructor() {
    this.ctx = null;
    this.unlocked = false;
    this.musicOn = true;
    this.musicPlaying = false;
    this.buffers = {};
    this.onChange = null;

    this.master = null;
    this.musicGain = null;
    this.musicNode = null;
    this._wantMusic = false;
    this._loading = null;
    this._lastBoom = 0;

    try {
      this.musicOn = localStorage.getItem(KEY) !== 'off';
    } catch {
      /* 隐私模式 */
    }

  }

  /* ---------------- 初始化 ---------------- */

  unlock() {
    if (this.unlocked) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;

    if (!this.ctx) {
      const ctx = new Ctx();
      this.ctx = ctx;

      this.master = ctx.createGain();
      this.master.gain.value = 0.9;

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.knee.value = 20;
      comp.ratio.value = 3;
      comp.attack.value = 0.004;
      comp.release.value = 0.25;

      this.master.connect(comp);
      comp.connect(ctx.destination);
    }

    const done = () => {
      if (this.unlocked) return;
      this.unlocked = true;
      this._load();
      if (this.musicOn) this.startMusic();
      this.onChange?.(this);
    };

    if (this.ctx.state === 'suspended') {
      this.ctx.resume().then(done).catch(done);
    } else {
      done();
    }
  }

  _load() {
    if (this._loading) return this._loading;
    const ctx = this.ctx;

    const jobs = Object.keys(FILES).map(async (name) => {
      try {
        const res = await fetch(FILES[name], { cache: 'force-cache' });
        if (!res.ok) return;
        const raw = await res.arrayBuffer();
        const buf = await ctx.decodeAudioData(raw);
        this.buffers[name] = name === 'music' ? seamless(ctx, buf) : buf;
      } catch {
        /* 单个文件失败不影响其它声音 */
      }
    });

    this._loading = Promise.all(jobs).then(() => {
      if (this._wantMusic || (this.musicOn && !this.musicPlaying)) this.startMusic();
      this.onChange?.(this);
    });

    return this._loading;
  }

  /* ---------------- 背景音乐 ---------------- */

  startMusic() {
    if (!this.ctx || !this.musicOn) return;
    if (this.musicPlaying) return;

    const buf = this.buffers.music;
    if (!buf) {
      this._wantMusic = true;
      this._load();
      return;
    }

    this._wantMusic = false;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(MIX.music, now + 1.8);
    gain.connect(this.master);

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.connect(gain);
    src.start(now);

    this.musicGain = gain;
    this.musicNode = src;
    this.musicPlaying = true;
    this.onChange?.(this);
  }

  stopMusic() {
    this._wantMusic = false;
    if (!this.musicPlaying) {
      this.onChange?.(this);
      return;
    }

    const ctx = this.ctx;
    const now = ctx.currentTime;
    const gain = this.musicGain;
    const node = this.musicNode;

    this.musicPlaying = false;
    this.musicGain = null;
    this.musicNode = null;

    if (gain) {
      const v = Math.max(0.0002, gain.gain.value);
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(v, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.7);
    }
    if (node) {
      try {
        node.stop(now + 0.75);
      } catch {
        /* 已停止 */
      }
    }
    setTimeout(() => {
      try {
        gain?.disconnect();
      } catch {
        /* 已断开 */
      }
    }, 1000);

    this.onChange?.(this);
  }

  toggleMusic() {
    this.musicOn = !this.musicOn;
    try {
      localStorage.setItem(KEY, this.musicOn ? 'on' : 'off');
    } catch {
      /* 忽略 */
    }
    if (this.musicOn) {
      this.unlock();
      this.startMusic();
    } else {
      this.stopMusic();
    }
    return this.musicOn;
  }

  /* ---------------- 音效 ---------------- */

  _play(name, { gain = 1, rate = 1, pan = 0 } = {}) {
    if (!this.ctx || !this.buffers[name]) return false;
    const ctx = this.ctx;

    const src = ctx.createBufferSource();
    src.buffer = this.buffers[name];
    src.playbackRate.value = Math.max(0.5, Math.min(2, rate));

    const g = ctx.createGain();
    g.gain.value = gain;
    src.connect(g);

    let tail = g;
    if (pan && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      g.connect(p);
      tail = p;
    }
    tail.connect(this.master);

    src.start();
    return true;
  }

  /** 升空：刻意不出声，只留爆炸，整体更克制 */
  launch() {}

  /**
   * 烟花爆炸：音量很低，且限制频率与叠音，避免连续齐射时轰成一片。
   * @param {number} scale 0.4~1.3，越远越小
   * @param {number} pan  -1~1
   */
  burst(scale = 1, pan = 0) {
    if (!this.ctx || !this.buffers.firework) return;

    const now = this.ctx.currentTime;
    if (now - this._lastBoom < 0.8) return;
    if (Math.random() > 0.72) return;
    this._lastBoom = now;

    const k = Math.max(0.4, Math.min(1.2, scale));
    this._play('firework', {
      gain: MIX.firework * k,
      rate: 0.94 + Math.random() * 0.1,
      pan: pan * 0.45,
    });
  }

  open() {
    this._play('card', { gain: MIX.card, rate: 1 });
  }

  close() {
    this._play('card', { gain: MIX.card * 0.7, rate: 0.92 });
  }

  tap() {
    this._play('card', { gain: MIX.card * 0.5, rate: 1.12 });
  }

  done() {
    this._play('card', { gain: MIX.card, rate: 1.06 });
  }
}
