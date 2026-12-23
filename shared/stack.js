// The model, block by block. Every rewrite lays one more band on the matrices it changed.
import { cursor, digitsFor, nice } from "./dom.js";

const PAD = { right: 4, top: 14, bottom: 30 };
const SWEEP = 0.14; // seconds by which the first block trails the last: updates are worked out from the end
const FONT = '13px "Hanken Grotesk", system-ui, sans-serif';
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const NEWEST = "#9accff", OLDEST = [31, 61, 95], NEWER = [52, 116, 180];

/** Older rewrites are darker. The step buttons use the same colours, so they are the key. */
export function shade(index, count) {
  if (index === count - 1) return NEWEST;
  const part = count > 2 ? index / (count - 2) : 0;
  return `rgb(${OLDEST.map((v, i) => Math.round(v + (NEWER[i] - v) * part)).join(" ")})`;
}

/** The block a matrix belongs to, counted from 1, and its short name. */
export function place(key) {
  const match = /layers\.(\d+)\.(?:.*\.)?([^.]+)$/.exec(key);
  return match ? { block: Number(match[1]) + 1, name: match[2] } : { block: null, name: key };
}

export class Stack {
  /** Without a gutter the scale sits over the blocks that never change, and `onLayout` says where they end. */
  constructor(host, { onCursor, onLayout, gutter = 44 }) {
    Object.assign(this, { host, onLayout, gutter });
    this.canvas = host.querySelector("canvas");
    this.ink = this.canvas.getContext("2d");
    this.bars = [];
    this.at = -1;
    cursor(host, {
      count: () => this.bars.length,
      nearest: (x) => {
        let best = -1, far = Infinity;
        this.bars.forEach((bar, i) => {
          const d = Math.abs(bar.x + bar.w / 2 - x);
          if (d < far) [best, far] = [i, d];
        });
        return best;
      },
      show: (index) => { this.at = index; this.paint(); onCursor(index); },
    });
    new ResizeObserver(() => this.resize()).observe(host);
    document.fonts?.ready.then(() => this.paint());
  }

  resize() {
    const ratio = devicePixelRatio || 1;
    [this.w, this.h] = [this.host.clientWidth, this.host.clientHeight];
    this.canvas.width = this.w * ratio;
    this.canvas.height = this.h * ratio;
    this.ink.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.layout();
    this.paint();
  }

  /** `bands` are the rewrites still in the weights, `values` the heights now, `undone` those just lost. */
  show({ layers, relative, bands, values, undone, step, peak, animate }) {
    const old = this.now;
    this.now = { bands, values, undone, step };
    this.layers = layers;
    this.relative = relative;
    this.top = (peak || 1) * 1.06;
    this.tick = nice(this.top / 4.5);
    this.moving = null;
    cancelAnimationFrame(this.timer);
    if (animate && old && old.step !== step && old.values.length === values.length && values.length && !calm.matches) {
      const falling = bands.length < old.bands.length;
      this.moving = { began: performance.now(), from: old.values, bands: falling ? old.bands : bands };
    }
    this.layout();
    this.paint();
  }

  layout() {
    if (!this.w || !this.layers) return;
    const places = this.layers.map(place), known = places.every((p) => p.block);
    const blocks = known ? Math.max(0, ...places.map((p) => p.block)) : this.layers.length;
    const mine = Array.from({ length: blocks }, () => []);
    places.forEach((p, i) => mine[known ? p.block - 1 : i].push(i));
    // Blocks that never change get narrower columns, which leaves the room to the ones that do.
    const share = this.w < 700 ? 0.3 : 0.5, weight = mine.map((own) => (own.length ? 1 : share));
    const left = mine[0]?.length ? Math.max(this.gutter, 44) : this.gutter;
    const unit = (this.w - left - PAD.right) / Math.max(1, weight.reduce((a, b) => a + b, 0));
    this.bars = [];
    this.columns = [];
    let x = left;
    mine.forEach((own, b) => {
      const wide = weight[b] * unit, room = wide * (own.length ? 0.84 : 0.7), start = x + (wide - room) / 2;
      const gap = own.length > 1 ? Math.min(2, room / own.length / 4) : 0;
      const w = own.length ? (room - gap * (own.length - 1)) / own.length : room;
      this.columns.push({ x: start, w: room, own, name: known ? b + 1 : null });
      own.forEach((index, k) => { this.bars[index] = { x: start + k * (w + gap), w }; });
      x += wide;
    });
    this.axis = left || (this.columns.find((column) => column.own.length)?.x ?? 0) - 10;
    this.onLayout?.(this.axis);
  }

  y(value) { return this.h - PAD.bottom - (value / this.top) * (this.h - PAD.top - PAD.bottom); }

  paint() {
    const { ink, now } = this;
    if (!this.w || !now) return;
    ink.clearRect(0, 0, this.w, this.h);
    this.grid();
    let { values, bands } = now;
    if (this.moving) {
      // A critically damped spring: quick to start, no overshoot.
      const age = (performance.now() - this.moving.began) / 1000;
      const left = (late) => { const t = Math.max(0, age - late) * 9; return (1 + t) * Math.exp(-t); };
      if (left(SWEEP) > 0.004) {
        values = values.map((value, i) => value + (this.moving.from[i] - value) * left(SWEEP * (1 - this.bars[i].x / this.w)));
        bands = this.moving.bands;
        this.timer = requestAnimationFrame(() => this.paint());
      } else this.moving = null;
    }
    this.bars.forEach((bar, i) => {
      if (!values.length) return;
      if (this.at === i) { ink.fillStyle = "rgb(230 233 236 / 0.08)"; ink.fillRect(bar.x - 2, PAD.top, bar.w + 4, this.h - PAD.top - PAD.bottom); }
      // A band ends where the weights stood after it, or lower if they have come back since.
      const ends = bands.map((band) => band.values[i]);
      for (let k = ends.length - 2; k >= 0; k--) ends[k] = Math.min(ends[k], ends[k + 1]);
      let from = 0;
      bands.forEach((band, k) => {
        const to = k === bands.length - 1 && !this.moving ? values[i] : Math.min(ends[k], values[i]);
        const low = this.y(from), high = this.y(to);
        if (low - high > 0.4) {
          ink.fillStyle = shade(k, bands.length);
          ink.beginPath();
          ink.roundRect(bar.x, high, bar.w, Math.max(0.6, low - high - (low - high > 4 ? 1.5 : 0.5)), Math.min(2, bar.w / 3));
          ink.fill();
        }
        from = Math.max(from, to);
      });
      if (now.undone && !this.moving) {
        const high = this.y(now.undone[i]);
        ink.strokeStyle = "#e8967f";
        ink.lineWidth = 1;
        ink.setLineDash([3, 3]);
        ink.strokeRect(bar.x + 0.5, high, Math.max(1, bar.w - 1), Math.max(0, this.y(values[i]) - high));
        ink.setLineDash([]);
      }
    });
  }

  grid() {
    const { ink } = this, floor = this.h - PAD.bottom;
    ink.font = FONT;
    ink.fillStyle = "#98a1aa";
    ink.textAlign = "right";
    ink.textBaseline = "middle";
    for (let v = this.tick; v <= this.top && this.layers.length; v += this.tick) {
      const y = Math.round(this.y(v)) + 0.5;
      ink.fillText(v.toFixed(digitsFor(this.tick)) + (this.relative ? "%" : ""), this.axis - 8, y);
      ink.strokeStyle = "rgb(230 233 236 / 0.09)";
      ink.beginPath();
      ink.moveTo(this.axis, y);
      ink.lineTo(this.w - PAD.right, y);
      ink.stroke();
    }
    ink.textAlign = "center";
    let last = -Infinity;
    const still = this.columns.filter((column) => !column.own.length);
    for (const { x, w, own, name } of this.columns) {
      const on = own.length && this.now.values.some((v) => v > 0);
      ink.fillStyle = "#3a4048";
      if (!on) { ink.beginPath(); ink.roundRect(x, floor - 4, w, 4, 2); ink.fill(); }
      const middle = x + w / 2;
      if (name && own.length && middle - last >= 34) {
        ink.fillStyle = "#98a1aa";
        ink.fillText(name, middle, floor + 17);
        last = middle;
      }
    }
    if (still.length && still[still.length - 1].name === still.length) {
      const left = still[0].x, right = still[still.length - 1].x + still[still.length - 1].w;
      const words = [`Blocks 1 to ${still.length} never change`, `1 to ${still.length}`].find((text) => ink.measureText(text).width <= right - left - 8);
      ink.fillStyle = "#98a1aa";
      if (words) ink.fillText(words, (left + right) / 2, floor + 17);
    }
  }
}
