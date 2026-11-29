import { fmtPace } from './format.js';

/**
 * 距離を横軸に、ペース・心拍・標高を縦に重ねたグラフ。
 * onSeek(distance) はクリック・ドラッグで呼ばれ、onHover(distance|null) はマウスを動かすと呼ばれる。
 */
export class TrackChart {
  constructor(canvas, { onSeek, onHover }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onSeek = onSeek;
    this.onHover = onHover;
    this.cursor = null;
    this.hover = null;
    this.data = null;
    this.pad = { l: 44, r: 12, t: 6, b: 18 };

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(canvas);

    let dragging = false;
    const dAt = (e) => {
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const w = r.width - this.pad.l - this.pad.r;
      const k = Math.min(1, Math.max(0, (x - this.pad.l) / w));
      return k * this.maxDist;
    };
    canvas.addEventListener('pointerdown', (e) => {
      if (!this.data) return;
      dragging = true;
      canvas.setPointerCapture(e.pointerId);
      this.onSeek(dAt(e));
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!this.data) return;
      const d = dAt(e);
      if (dragging) this.onSeek(d);
      this.hover = d;
      this.onHover(d);
      this.draw();
    });
    const end = () => { dragging = false; };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('pointerleave', () => {
      this.hover = null;
      this.onHover(null);
      this.draw();
    });
  }

  setData(points, theme) {
    this.theme = theme;
    this.maxDist = points.at(-1).dist;
    const pick = (key) => points.map((p) => [p.dist, p[key]]).filter((v) => v[1] != null);
    const paces = pick('pace');
    // ペースは信号待ちなどで極端な値が出るので、表示範囲は 2〜98 パーセンタイルで決める
    const sorted = paces.map((v) => v[1]).sort((a, b) => a - b);
    const q = (k) => sorted[Math.floor(k * (sorted.length - 1))];
    this.series = [
      { key: 'pace', label: 'ペース', unit: '/km', data: paces, min: q(0.02) - 15, max: q(0.98) + 15, invert: true, fmt: fmtPace, color: theme.ink },
      { key: 'hr', label: '心拍', unit: 'bpm', data: pick('hr'), color: theme.accent, fmt: (v) => Math.round(v) },
      { key: 'alt', label: '標高', unit: 'm', data: pick('alt'), color: theme.muted, fill: theme.fill, fmt: (v) => Math.round(v) },
    ];
    for (const s of this.series) {
      if (s.min == null) {
        const vs = s.data.map((v) => v[1]);
        const lo = Math.min(...vs);
        const hi = Math.max(...vs);
        const m = (hi - lo) * 0.1 || 1;
        s.min = lo - m;
        s.max = hi + m;
      }
    }
    this.data = points;
    this.resize();
  }

  setCursor(d) {
    this.cursor = d;
    this.draw();
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.w = r.width;
    this.h = r.height;
    this.draw();
  }

  draw() {
    const { ctx, w, h, pad, theme } = this;
    ctx.clearRect(0, 0, w, h);
    if (!this.data || !w) return;

    const pw = w - pad.l - pad.r;
    const n = this.series.length;
    const gap = 8;
    const ph = (h - pad.t - pad.b - gap * (n - 1)) / n;
    const X = (d) => pad.l + (d / this.maxDist) * pw;

    ctx.font = `11px ${theme.fontNum}`;
    ctx.textBaseline = 'middle';

    this.series.forEach((s, si) => {
      const top = pad.t + si * (ph + gap);
      const Y = (v) => {
        const k = (v - s.min) / (s.max - s.min);
        const kk = s.invert ? k : 1 - k;
        return top + Math.min(1, Math.max(0, kk)) * ph;
      };

      // 区切り線と目盛り（上下 2 本だけ）
      ctx.strokeStyle = theme.rule;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.l, Math.round(top + ph) + 0.5);
      ctx.lineTo(pad.l + pw, Math.round(top + ph) + 0.5);
      ctx.stroke();

      ctx.fillStyle = theme.muted;
      ctx.textAlign = 'right';
      const hiV = s.invert ? s.min : s.max;
      const loV = s.invert ? s.max : s.min;
      ctx.fillText(s.fmt(hiV), pad.l - 8, top + 6);
      ctx.fillText(s.fmt(loV), pad.l - 8, top + ph - 6);

      // 線
      ctx.beginPath();
      // 横 1px あたり 1 点に間引いて描く
      const step = Math.max(1, Math.floor(s.data.length / pw));
      for (let i = 0; i < s.data.length; i += step) {
        const [d, v] = s.data[i];
        if (i === 0) ctx.moveTo(X(d), Y(v)); else ctx.lineTo(X(d), Y(v));
      }
      if (s.fill) {
        ctx.save();
        ctx.lineTo(X(s.data.at(-1)[0]), top + ph);
        ctx.lineTo(X(s.data[0][0]), top + ph);
        ctx.closePath();
        ctx.fillStyle = s.fill;
        ctx.fill();
        ctx.restore();
        ctx.beginPath();
        for (let i = 0; i < s.data.length; i += step) {
          const [d, v] = s.data[i];
          if (i === 0) ctx.moveTo(X(d), Y(v)); else ctx.lineTo(X(d), Y(v));
        }
      }
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 1.25;
      ctx.lineJoin = 'round';
      ctx.stroke();

      // 系列名
      ctx.textAlign = 'left';
      ctx.fillStyle = theme.ink;
      ctx.font = `11px ${theme.fontUi}`;
      ctx.fillText(s.label, pad.l + 4, top + 7);
      ctx.font = `11px ${theme.fontNum}`;
    });

    // 距離の目盛り
    ctx.fillStyle = theme.muted;
    ctx.textAlign = 'center';
    const km = this.maxDist / 1000;
    const every = km > 30 ? 5 : km > 12 ? 2 : 1;
    for (let k = every; k < km; k += every) {
      const x = X(k * 1000);
      ctx.fillText(`${k}`, x, h - pad.b / 2);
      ctx.strokeStyle = theme.rule;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, pad.t);
      ctx.lineTo(Math.round(x) + 0.5, h - pad.b);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.textAlign = 'right';
    ctx.fillText('km', w - pad.r, h - pad.b / 2);

    if (this.hover != null) {
      ctx.strokeStyle = theme.muted;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(X(this.hover)) + 0.5, pad.t);
      ctx.lineTo(Math.round(X(this.hover)) + 0.5, h - pad.b);
      ctx.stroke();
    }
    if (this.cursor != null) {
      ctx.strokeStyle = theme.accent;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(X(this.cursor), pad.t);
      ctx.lineTo(X(this.cursor), h - pad.b);
      ctx.stroke();
    }
  }
}
