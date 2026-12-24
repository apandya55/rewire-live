// All runs. Reads finished runs and replays them; there is no server and no build step.
// Run files can come from anywhere, so their text only ever reaches the page as text nodes.
import { Run } from './shared/model.js';
import { place, Stack } from './shared/stack.js';
import { many, title } from './tell.js';

const ARMS = { rewire: 'Rewriting', frozen_rollouts: 'Left alone, same programs', frozen_wallclock: 'Left alone, same time', transfer: 'Transfer' };
const KEYS = ['step', 'mode', 'wall_seconds', 'best_score', 'mean_score', 'all_scores', 'reward_breakdown', 'kl_div', 'grad_norm', 'lr',
  'rollback_triggered', 'layer_delta_norms', 'best_code', 'task_name', 'task_visual_payload', 'behavioral_diffs'];
const TITLES = {
  threejs_scene: '3D robot',
  circle_packing: 'Circle packing',
  heldout_kernel: 'Gaussian kernel',
  hidden_minimum: 'Hidden minimum',
  next_bit: 'Next bit',
  short_tour: 'Short tour',
};
const PUZZLES = {
  threejs_scene: 'Build a small standing robot in 3D. The score, from 0 to 1, rates what four cameras see of it.',
  circle_packing: 'Fit 26 circles into a square. The score is the sum of their radii.',
  heldout_kernel: 'Compute a Gaussian kernel as fast as possible. The score is the log of the speed-up over a plain loop.',
  hidden_minimum: 'Find the lowest point of a hidden landscape in 40 tries. The score is the number of correct digits, up to 4.',
};
const STUDIES = ['Test 1: same number of programs', 'Test 2: same amount of time'];
const MATRICES = { q_proj: 'query matrix', v_proj: 'value matrix' };
const RAMP = ['#25292e', '#22405f', '#2f6aa6', '#4a8fd6', '#b9d7f5'].map((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)));
const PACE = 950; // ms a step stays on screen while playing

const state = { all: [], studies: new Map(), featured: null, at: 0, arm: 'rewire', step: 0, axis: 'rollouts', view: 'live', playing: null, diff: 'run', seed: 0 };
const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------------------- helpers

function el(name, attributes = {}, ...children) {
  const vector = ['svg', 'path', 'line', 'rect', 'circle', 'text', 'g'].includes(name);
  const node = vector ? document.createElementNS('http://www.w3.org/2000/svg', name) : document.createElement(name);
  for (const [key, value] of Object.entries(attributes)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'style') node.style.cssText = value; // the page's policy blocks style attributes
    else if (value === undefined || value === null) continue;
    else if (key.startsWith('aria-')) node.setAttribute(key, String(value));
    else if (value !== false) node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}
const show = (value) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'none';
  return Math.abs(value) >= 1000 ? Math.round(value).toLocaleString('en') : value.toFixed(value !== 0 && Math.abs(value) < 0.01 ? 5 : 3);
};
const signed = (value) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'none';
  return `${value > 0 ? '+' : ''}${show(value)}`;
};
const rate = (value) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'unavailable';
  return value ? value.toExponential(1) : '0';
};
const clock = (seconds) => {
  const s = Math.round(seconds);
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
};
const short = (value) => String(Math.round(value * 1e6) / 1e6);
const shade = (share) => {
  const at = Math.min(1, Math.max(0, share)) * (RAMP.length - 1), i = Math.min(Math.floor(at), RAMP.length - 2);
  return `rgb(${RAMP[i].map((a, k) => Math.round(a + (RAMP[i + 1][k] - a) * (at - i))).join(' ')})`;
};
function ticks(low, high, count) {
  const top = high > low ? high : low + (Math.abs(low) || 1);
  const raw = (top - low) / Math.max(1, count - 1), power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw * 0.999);
  const start = Math.floor(low / step + 1e-9) * step;
  return Array.from({ length: Math.ceil((top - start) / step - 1e-9) + 1 }, (_, i) => start + i * step);
}

const now = () => state.all[state.at];
const records = (arm = state.arm) => now().arms[arm];
const here = () => records()[state.step];
/** Horizontal position of each step of an arm: programs checked so far, or minutes. */
function reach(arm) {
  let done = 0;
  return records(arm).map((r) => (state.axis === 'rollouts' ? (done += r.all_scores.length) : r.wall_seconds / 60));
}
const reached = (xs, x) => xs.filter((v) => v <= x + 1e-9).length - 1;

function benchKey(e) {
  return e.bench_id || (e.kind === 'benchmark' ? e.id.replace(/-seed\d+$/, '') : null);
}

function seedNumber(e) {
  if (typeof e.seed === 'number') return e.seed;
  const match = /-seed(\d+)$/.exec(e.id);
  return match ? Number(match[1]) : null;
}

// ------------------------------------------------------------------------------- drawing

function barsPicture(payload, { small = false, step = 0 } = {}) {
  const values = (payload.values || []).map((v) => (Number.isFinite(v) ? v : 0));
  const labels = payload.labels || values.map((_, i) => `#${i + 1}`);
  const unit = payload.unit ? ` ${payload.unit}` : '';
  if (!values.length) return small ? null : el('p', { class: 'blank' }, 'No bar measurements recorded for this step.');
  const peak = Math.max(...values.map(Math.abs), 1e-9);
  if (small) {
    const w = 64, h = 64, pad = 6, gap = 2;
    const bw = Math.max(2, (w - 2 * pad - gap * (values.length - 1)) / values.length);
    return el('svg', { viewBox: `0 0 ${w} ${h}`, 'aria-hidden': 'true' },
      el('rect', { width: w, height: h, fill: '#16181b' }),
      values.map((v, i) => {
        const bh = Math.max(2, (Math.abs(v) / peak) * (h - 2 * pad));
        return el('rect', { x: pad + i * (bw + gap), y: h - pad - bh, width: bw, height: bh, rx: 1, fill: shade(0.35 + 0.6 * (Math.abs(v) / peak)) });
      }));
  }
  const size = 440, pad = 28, top = 54, bottom = 24;
  const count = values.length;
  const band = (size - top - bottom) / count;
  const barH = Math.min(24, Math.max(8, band * 0.44));
  const labelW = Math.min(118, Math.max(44, Math.max(...labels.map((s) => String(s).length)) * 7.5 + 12));
  const valW = 86;
  const x0 = pad + labelW, barW = size - x0 - pad - valW;
  const avg = values.reduce((a, b) => a + b, 0) / count;
  const fmt = (v) => `${Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2)}${unit}`;
  return el('svg', {
    viewBox: `0 0 ${size} ${size}`, role: 'img',
    'aria-label': `Step ${step} measurements across ${count} items: ${labels.map((l, i) => `${l} ${fmt(values[i])}`).join(', ')}`,
  },
  el('rect', { width: size, height: size, fill: '#16181b' }),
  el('text', { x: pad, y: 30, fill: '#a9b1b9', 'font-size': 13, 'font-weight': 500 },
    payload.unit === 'ms' ? 'Running time, shorter is better' : payload.unit === 'digits' ? 'Correct digits on each hidden function' : payload.unit ? `Measured in ${payload.unit}` : 'Measurements'),
  count > 2 && el('text', { x: size - pad, y: 30, fill: '#8a939c', 'font-size': 12.5, 'text-anchor': 'end' }, `Mean ${fmt(avg)}`),
  el('line', { x1: x0, x2: size - pad - valW, y1: top - 10, y2: top - 10, stroke: 'rgb(230 233 236 / 0.08)' }),
  values.map((v, i) => {
    const y = top + i * band + (band - barH) / 2;
    const share = Math.abs(v) / peak;
    const w = Math.max(2, share * barW);
    return [
      el('text', { x: x0 - 10, y: y + barH * 0.72, fill: '#a9b1b9', 'font-size': count > 8 ? 11.5 : 13, 'text-anchor': 'end' }, String(labels[i])),
      el('rect', { x: x0, y, width: barW, height: barH, rx: 3, fill: '#22262c' }),
      el('rect', { x: x0, y, width: w, height: barH, rx: 3, fill: shade(0.32 + 0.64 * share) }),
      el('text', { x: size - pad, y: y + barH * 0.72, fill: '#e6e9ec', 'font-size': count > 8 ? 11.5 : 13, 'text-anchor': 'end' }, fmt(v)),
    ];
  }));
}

function seriesPicture(payload, { small = false, step = 0 } = {}) {
  const pts = (payload.x || []).map((x, i) => [x, (payload.y || [])[i]]).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
  if (!pts.length) return small ? null : el('p', { class: 'blank' }, 'No series points recorded for this step.');
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
  const dx = x1 - x0 || 1, dy = y1 - y0 || 1;
  if (small) {
    const w = 64, h = 64, pad = 8;
    const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${pad + ((x - x0) / dx) * (w - 2 * pad)} ${h - pad - ((y - y0) / dy) * (h - 2 * pad)}`).join('');
    return el('svg', { viewBox: `0 0 ${w} ${h}`, 'aria-hidden': 'true' },
      el('rect', { width: w, height: h, fill: '#16181b' }),
      el('path', { d, fill: 'none', stroke: '#4a8fd6', 'stroke-width': 2 }));
  }
  const size = 440, left = 56, right = size - 24, top = 46, bottom = size - 48;
  const px = (v) => left + ((v - x0) / dx) * (right - left);
  const py = (v) => bottom - ((v - y0) / dy) * (bottom - top);
  const yTicks = ticks(y0, y1, 5), xTicks = ticks(x0, x1, 5);
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${px(x).toFixed(1)} ${py(y).toFixed(1)}`).join('');
  return el('svg', {
    viewBox: `0 0 ${size} ${size}`, role: 'img',
    'aria-label': `${payload.y_label || 'Value'} by ${payload.x_label || 'x'} at step ${step}`,
  },
  el('rect', { width: size, height: size, fill: '#16181b' }),
  el('text', { x: 24, y: 28, fill: '#a9b1b9', 'font-size': 13, 'font-weight': 500 },
    `${payload.y_label || 'Value'} by ${payload.x_label || 'x'}`),
  yTicks.map((y) => [
    el('line', { x1: left, x2: right, y1: py(y), y2: py(y), stroke: 'rgb(230 233 236 / 0.08)' }),
    el('text', { x: left - 8, y: py(y) + 4, fill: '#8a939c', 'font-size': 11.5, 'text-anchor': 'end' }, short(y)),
  ]),
  xTicks.map((x) => el('text', { x: px(x), y: bottom + 18, fill: '#8a939c', 'font-size': 11.5, 'text-anchor': 'middle' }, short(x))),
  el('text', { x: (left + right) / 2, y: size - 10, fill: '#a9b1b9', 'font-size': 12, 'text-anchor': 'middle' }, payload.x_label || ''),
  el('path', { d, fill: 'none', stroke: '#4a8fd6', 'stroke-width': 2.2, 'stroke-linejoin': 'round' }),
  el('circle', { cx: px(pts.at(-1)[0]), cy: py(pts.at(-1)[1]), r: 4, fill: '#b9d7f5' }));
}

function picture(payload, { small = false, step = 0 } = {}) {
  if (payload?.kind === 'image' && (payload.png_path || payload.png_base64)) {
    const src = payload.png_base64 ? `data:image/png;base64,${payload.png_base64}` : payload.png_path;
    const views = (payload.views || []).join(', ');
    return el('img', { src, alt: small ? '' : `Best scene after step ${step}, seen from: ${views}`, width: payload.width, height: payload.height, decoding: 'async' });
  }
  if (payload?.kind === 'circles') {
    const [w, h] = payload.container, pad = small ? 0 : 0.03 * w;
    const largest = Math.max(...payload.circles.map((c) => c[2]));
    return el('svg', { viewBox: `${-pad} ${-pad} ${w + 2 * pad} ${h + 2 * pad}`, role: small ? null : 'img', 'aria-hidden': small || null,
      'aria-label': small ? null : `Best packing after step ${step}: ${payload.circles.length} circles` },
    el('rect', { width: w, height: h, fill: '#16181b', stroke: '#8a939c', 'stroke-width': 0.003 * w }),
    payload.circles.map(([x, y, r]) => el('circle', { cx: x, cy: h - y, r, fill: shade(0.15 + 0.75 * (r / largest) ** 1.5), stroke: '#1b2026', 'stroke-width': 0.0025 * w })));
  }
  if (payload?.kind === 'bars') return barsPicture(payload, { small, step });
  if (payload?.kind === 'series') return seriesPicture(payload, { small, step });
  return small ? null : el('p', { class: 'blank' }, 'This program has no picture. Switch to Code to read it.');
}

function lines(code, marked = new Set()) {
  return el('pre', { tabindex: 0 }, (code || 'No program').split('\n').map((line, i) => el('span', { class: marked.has(i) ? 'only' : null }, line)));
}

/** The live view loads on first use. A browser without WebGL falls back to the stills. */
let viewer = null, flat = false;
const solid = () => !flat && here().task_visual_payload?.kind === 'image' && now().task === 'threejs_scene';
async function drawLive(r) {
  viewer ||= import('./viewer.js').then(({ createViewer }) => createViewer((why) => say(`The live view could not run this program: ${why}`)));
  try {
    const { canvas, show: run } = await viewer;
    if (here() !== r || view() !== 'live') return;
    canvas.setAttribute('aria-label', `Best scene after step ${r.step}. Drag or use the arrow keys to turn it.`);
    if ($('frame').firstChild !== canvas) $('frame').replaceChildren(canvas, el('p', { class: 'hint' }, 'Drag to turn'));
    await run(r.best_code);
  } catch {
    flat = true;
    say('This browser cannot draw the live 3D view, so the four rendered views are shown.');
    drawArtifact();
  }
}
const view = () => (state.view === 'live' && !solid() ? 'picture' : state.view);

/** The set a run belongs to: a study, an earlier trial of pairs, or the single runs. */
function setOf(e) {
  if (e.source) return 'From your files';
  if (state.studies.has(e.id)) return STUDIES[state.studies.get(e.id)] || 'Study';
  if (e.kind !== 'benchmark') return 'Single runs';
  const trials = [...new Set(state.all.filter((o) => o.task === e.task && o.kind === 'benchmark' && !state.studies.has(o.id)).map(benchKey))];
  return trials.length > 1 ? `Practice ${trials.indexOf(benchKey(e)) + 1}` : 'Practice';
}

function nameOf(e) {
  const seed = seedNumber(e), steps = Object.values(e.arms)[0].length;
  if (e.scripted) return 'Scripted edits, no model';
  if (e.kind === 'benchmark' && seed !== null) return `Pair ${seed}`;
  if (e.source) return e.id;
  if (e.id === state.featured) return 'The run on the front page';
  return `${e.transfer ? 'Run with a transfer test' : e.backend === 'cuda' ? 'Run on an NVIDIA GPU' : 'Short run'}, ${many(steps, 'step')}`;
}

/** The run a task opens on: one with a picture of learning against frozen, never the scripted one if there is another. */
function first(task) {
  const mine = state.all.filter((e) => e.task === task), last = mine.filter((e) => e.kind === 'benchmark').at(-1);
  return state.all.indexOf(mine.find((e) => last && benchKey(e) === benchKey(last)) || mine.find((e) => !e.scripted) || mine[0]);
}

/** The runs of one task, as buttons. A mark shows which arm finished ahead. */
function drawPicker() {
  const task = now().task, names = [...new Set(state.all.map((e) => e.task))];
  $('tasks').replaceChildren(...names.map((name) => el('button', {
    type: 'button', 'data-task': name, 'aria-pressed': name === task, onclick: () => open(first(name)),
  }, state.all.find((e) => e.task === name).title)));
  $('puzzle').textContent = PUZZLES[task] || '';
  const sets = new Map();
  let marked = false;
  state.all.map((e, i) => [e, i]).filter(([e]) => e.task === task).sort(([a], [b]) => !!a.scripted - !!b.scripted).forEach(([e, i]) => {
    // The study with the same amount of time is about the frozen run that went on for as long.
    const rival = state.studies.get(e.id) === 1 ? 'frozen_wallclock' : 'frozen_rollouts';
    const [a, b] = ['rewire', rival].map((m) => e.arms[m]?.at(-1).best_score);
    const ahead = !Number.isFinite(a) || !Number.isFinite(b) || a === b ? null : a > b ? 'rewire' : 'frozen_rollouts';
    marked ||= !!ahead;
    const set = setOf(e);
    if (!sets.has(set)) sets.set(set, []);
    sets.get(set).push(el('button', { type: 'button', 'data-run': i, 'aria-pressed': i === state.at, onclick: () => open(i) },
      ahead && el('i', { class: `arm-mark ${ahead}`, 'aria-hidden': 'true' }), nameOf(e), ahead && el('span', { class: 'hush' }, ahead === 'rewire' ? ', rewriting ahead' : ', left alone ahead')));
  });
  $('picker').replaceChildren(...[...sets].map(([name, buttons]) => el('div', { class: 'set', role: 'group', 'aria-label': name }, el('span', { 'aria-hidden': 'true' }, name), el('div', {}, buttons))));
  $('ahead').hidden = !marked;
}

function drawArtifact() {
  const r = here(), as = view();
  const kind = r.task_visual_payload?.kind;
  const pictureLabel = solid() ? 'Four views' : kind === 'bars' ? 'Breakdown' : kind === 'series' ? 'Chart' : 'Picture';
  for (const button of document.querySelectorAll('[data-view]')) {
    button.setAttribute('aria-pressed', button.dataset.view === as);
    if (button.dataset.view === 'live') button.hidden = !solid();
    if (button.dataset.view === 'picture') button.textContent = pictureLabel;
  }
  $('copy-code').hidden = as !== 'code' || !r.best_code;
  if (as === 'live') drawLive(r);
  else $('frame').replaceChildren(as === 'code' ? lines(r.best_code) : picture(r.task_visual_payload, { step: r.step }));
  for (const [i, item] of [...$('film').children].entries()) item.firstChild.setAttribute('aria-current', i === state.step);
  const film = $('film'), item = film.children[state.step];
  if (item) film.scrollTo({ left: item.offsetLeft - film.offsetLeft - film.clientWidth / 2 + 32 });
}

function drawFilm() {
  let last = null;
  $('film').replaceChildren(...records().map((r, i) => {
    const key = JSON.stringify(r.task_visual_payload), same = key === last;
    last = key;
    return el('li', { class: same ? 'same' : null }, el('button', { type: 'button', 'aria-label': `Step ${r.step}, best score ${show(r.best_score)}`, onclick: () => seek(i) },
      el('i', {}, picture(r.task_visual_payload, { small: true })), String(r.step)));
  }));
}

function drawStepStats() {
  const r = here(), scores = r.all_scores || [], rb = r.reward_breakdown || {};
  const passedCount = Number.isFinite(rb.passed) && rb.passed <= scores.length && Number.isInteger(rb.passed)
    ? rb.passed : scores.filter((s) => Number.isFinite(s) && s > 0).length;
  const items = [
    ['Passed', `${passedCount} / ${scores.length}`],
    ['Mean score', show(r.mean_score)],
    ...(state.arm === 'rewire' ? [
      ['Distance (KL)', Number.isFinite(r.kl_div) ? `${show(r.kl_div)} nats` : 'unavailable'],
      ['Gradient size', Number.isFinite(r.grad_norm) ? show(r.grad_norm) : 'unavailable'],
      ['Learning rate', rate(r.lr)],
      ['Safety check', ...(r.rollback_triggered ? ['Undid a rewrite', 'warn'] : ['No action'])],
    ] : [
      ['Elapsed', clock(r.wall_seconds)],
    ]),
    ...(Number.isFinite(rb.replayed) && rb.replayed > 0 ? [['Replayed programs', String(rb.replayed)]] : []),
  ];
  $('step-stats').replaceChildren(...items.map(([label, value, cls]) =>
    el('div', {}, el('dt', {}, label), el('dd', { class: cls || null }, value))));
}

function drawCurve() {
  const start = now().baseline_score, traces = {}, head = reach(state.arm)[state.step];
  $('curve-title').textContent = `Best score after ${state.axis === 'rollouts' ? `${head} programs` : clock(head * 60)}`;
  $('arms').replaceChildren(...Object.keys(now().arms).map((arm) => {
    const i = reached(reach(arm), head), score = i < 0 ? start : records(arm)[i].best_score;
    return el('button', { type: 'button', class: arm, 'aria-pressed': arm === state.arm, onclick: () => follow(arm) },
      el('svg', { viewBox: '0 0 28 8', 'aria-hidden': true }, el('path', { class: 'trace', d: 'M0 4H28' })), el('span', {}, now().scripted ? 'Scripted edits' : ARMS[arm]), el('b', {}, show(score)));
  }));
  drawStepStats(); // before measuring: the plot gets the height that the figures leave
  const box = $('curve'), width = Math.max(260, box.clientWidth), height = Math.max(220, box.clientHeight);
  const [left, right, top, bottom] = [44, width - 8, 10, height - 42];
  for (const arm of Object.keys(now().arms)) {
    const xs = reach(arm);
    traces[arm] = [...(Number.isFinite(start) ? [[0, start]] : []), ...records(arm).map((r, i) => [xs[i], r.best_score])];
  }
  const every = Object.values(traces).flat();
  const xs = ticks(0, Math.max(...every.map((p) => p[0])), width < 480 ? 4 : 6);
  const ys = ticks(Math.min(...every.map((p) => p[1])), Math.max(...every.map((p) => p[1])), 5);
  const px = (v) => left + ((v - xs[0]) / (xs.at(-1) - xs[0])) * (right - left);
  const py = (v) => bottom - ((v - ys[0]) / (ys.at(-1) - ys[0])) * (bottom - top);
  const path = (points) => `M${px(points[0][0])} ${py(points[0][1])}${points.slice(1).map(([x, y]) => `H${px(x)}V${py(y)}`).join('')}`;
  const at = reach(state.arm);
  const order = Object.keys(traces).sort((a, b) => (a === state.arm) - (b === state.arm));
  const chart = el('svg', { viewBox: `0 0 ${width} ${height}`, height, role: 'img', 'aria-label': 'Best score so far for each run. The table of runs above gives the values at the playhead.' },
    ys.map((y) => [el('line', { class: 'grid', x1: left, x2: right, y1: py(y), y2: py(y) }), el('text', { x: left - 8, y: py(y) + 4, 'text-anchor': 'end' }, short(y))]),
    xs.map((x) => el('text', { x: px(x), y: bottom + 18, 'text-anchor': 'middle' }, short(x))),
    el('text', { x: (left + right) / 2, y: height - 4, 'text-anchor': 'middle' }, state.axis === 'rollouts' ? 'Programs checked' : 'Minutes'),
    el('g', { class: state.arm }, records().flatMap((r, i) => r.all_scores.filter((v) => v >= ys[0] && v !== 0).map((v) =>
      el('circle', { class: i > state.step ? 'program ahead' : 'program', cx: px(at[i]), cy: py(v), r: 2 })))),
    order.map((arm) => {
      const points = traces[arm], past = points.filter((p) => p[0] <= head + 1e-9);
      const end = past.at(-1);
      return el('g', { class: arm }, el('path', { class: 'trace ahead', d: path(points) }),
        end && el('path', { class: 'trace', d: `${path(past)}${past.length < points.length ? `H${px(head)}` : ''}` }),
        end && el('circle', { class: 'dot', cx: px(past.length < points.length ? head : end[0]), cy: py(end[1]), r: 5 }));
    }),
    el('line', { class: 'needle', x1: px(head), x2: px(head), y1: top - 6, y2: bottom }));
  const place = (event) => xs[0] + ((event.clientX - chart.getBoundingClientRect().left - left) / (right - left)) * (xs.at(-1) - xs[0]);
  chart.addEventListener('pointermove', (event) => {
    const x = Math.max(0, place(event));
    tip(event, `${state.axis === 'rollouts' ? `${Math.round(x)} programs` : clock(x * 60)}`,
      Object.entries(traces).map(([arm, points]) => [ARMS[arm], show((points.filter((p) => p[0] <= x).at(-1) || points[0])[1])]));
  });
  chart.addEventListener('pointerleave', () => tip());
  chart.addEventListener('click', (event) => {
    const mine = reach(state.arm), x = place(event);
    seek(mine.reduce((best, v, i) => (Math.abs(v - x) < Math.abs(mine[best] - x) ? i : best), 0));
  });
  box.replaceChildren(chart);
}

/** A run's telemetry as events, the form that the shared drawing code reads. */
function asRun(e, rows) {
  const run = new Run(), { norms = {}, restored = {} } = e.weights || {}, known = (r) => (Object.keys(r.layer_delta_norms || {}).length ? r.layer_delta_norms : null);
  const layers = Object.keys(known(rows.findLast(known) || {}) || {});
  run.apply({ type: 'run_start', layers, layer_weight_norms: norms });
  let before = {};
  for (const r of rows) {
    const after = known(r), changed = after && layers.some((key) => Math.abs((after[key] || 0) - (before[key] || 0)) > 1e-9);
    if (r.rollback_triggered) run.apply({ type: 'guard', step: r.step, action: 'rollback', restored_step: restored[r.step] ?? null });
    else if (changed) run.apply({ type: 'update', step: r.step, accepted: true, layer_delta_norms: after });
    run.apply({ type: 'step_end', step: r.step, layer_delta_norms: after });
    before = after || before;
  }
  return run;
}

let stack = null, followed = {}, matrix = () => {};
function drawWeights() {
  const rows = records(), step = here().step, old = followed;
  if (followed.rows !== rows) {
    const run = asRun(now(), rows), frames = run.frames();
    followed = { rows, run, frames, peak: Math.max(0, ...frames.flatMap((f) => f.values)) };
  }
  const { run, frames, peak } = followed, moves = run.layers.length > 0;
  $('screen').hidden = $('matrix').hidden = !moves;
  $('weights-title').textContent = moves ? title(run, frames, step) : 'The weights';
  $('weights-note').textContent = moves ? '' : now().scripted ? 'No model took part in this run, so there are no weights to change.'
    : state.arm === 'rewire' ? 'No step in this run changed the weights.' : 'This model was left alone, so its weights never change. Pick the rewriting run to see them move.';
  if (!moves) return;
  const shown = frames.filter((f) => f.step <= step), frame = shown.at(-1), past = shown.at(-2), bands = run.bands(shown);
  const lost = frame.rollback && past.values.some((value, i) => value > frame.values[i] + 1e-9);
  const legend = `Each bar is one part of the model. Every rewrite adds a band, and the taller the bar, the more that part has changed.${lost ? ' The dashed outlines show what was undone.' : ''}`;
  matrix = (index) => {
    const { block, name } = index < 0 ? {} : place(run.layers[index]), value = frame.values[index];
    const words = index < 0 ? legend : `Block ${block}, ${MATRICES[name] || name}: ${Number.isFinite(value) ? `${value.toFixed(2)}${run.relative ? '%' : ''} different from the original` : 'unavailable'}`;
    $('matrix').textContent = words;
    if (index >= 0) { $('screen').setAttribute('aria-valuenow', index); $('screen').setAttribute('aria-valuetext', words); }
  };
  stack ||= new Stack($('screen'), { onCursor: (index) => matrix(index) });
  $('screen').setAttribute('aria-valuemax', run.layers.length - 1);
  stack.show({ layers: run.layers, relative: run.relative, bands, values: frame.values, step: frame.step, peak, undone: lost ? past.values : null, animate: old.rows === rows });
  matrix(stack.at);
}

function drawTransfer() {
  const t = now().transfer, section = $('transfer');
  if (!t || !t.frozen?.scores?.length || !t.rewired?.scores?.length) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  const targetTitle = TITLES[t.task] || t.task.replaceAll('_', ' ');
  const sure = t.ci95 && (t.ci95[0] > 0 || t.ci95[1] < 0);
  $('transfer-note').textContent = `I took the model that rewrote itself on this puzzle, stopped it from changing any further, and had it write ${t.samples} programs for a different one, ${targetTitle}. The original model did the same. ${sure ? `The rewritten model scored ${t.mean_diff > 0 ? 'higher' : 'lower'}.` : 'I couldn’t measure a difference.'}`;

  const box = $('transfer-plot'), width = Math.max(280, box.clientWidth), height = 160;
  const left = 74, right = width - 16;
  const sides = [
    ['Original', t.frozen, '#d98032'],
    ['Rewritten', t.rewired, '#6fb1f7'],
  ];
  const all = sides.flatMap(([, s]) => s.scores);
  const xs = ticks(Math.min(0, ...all), Math.max(...all, 1e-9), width < 480 ? 4 : 6);
  const px = (v) => left + ((v - xs[0]) / (xs.at(-1) - xs[0])) * (right - left);

  const dots = sides.flatMap(([name, side, color], row) => {
    const cy = 44 + row * 62;
    const piles = new Map();
    return [
      el('text', { x: left - 12, y: cy + 4, 'text-anchor': 'end', fill: '#e6e9ec' }, name),
      el('line', { class: 'grid', x1: left, x2: right, y1: cy, y2: cy }),
      ...side.scores.map((score) => {
        const slot = Math.round(px(score) / 7);
        const count = (piles.get(slot) || 0) + 1;
        piles.set(slot, count);
        const lift = Math.floor(count / 2) * (count % 2 ? 6 : -6);
        return el('circle', {
          cx: px(score), cy: cy + Math.max(-22, Math.min(22, lift)), r: 3.6,
          fill: color, 'fill-opacity': 0.78, stroke: '#1d2024',
          onpointermove: (event) => tip(event, `${name} sample`, [['Score', show(score)]]),
          onpointerleave: () => tip(),
        });
      }),
      el('line', { x1: px(side.mean_score), x2: px(side.mean_score), y1: cy - 22, y2: cy + 22, stroke: '#e6e9ec', 'stroke-width': 2 }),
      // The label goes on the side of the line with room for it.
      el('text', { x: px(side.mean_score) + (px(side.mean_score) - left > 88 ? -6 : 6), y: cy - 13, fill: '#e6e9ec', 'text-anchor': px(side.mean_score) - left > 88 ? 'end' : 'start' }, `mean ${show(side.mean_score)}`),
    ];
  });

  box.replaceChildren(el('svg', { viewBox: `0 0 ${width} ${height}`, height, role: 'img', 'aria-label': `Scores on ${targetTitle} of the original model and the rewritten one` },
    xs.map((x) => [
      el('line', { class: 'grid', x1: px(x), x2: px(x), y1: 14, y2: 132 }),
      el('text', { x: px(x), y: 150, 'text-anchor': 'middle' }, short(x)),
    ]),
    dots));

  const ci = t.ci95 ? `${signed(t.ci95[0])} to ${signed(t.ci95[1])}` : 'fewer than 6 pairs';
  $('transfer-summary').replaceChildren(
    ...[
      ['Original: mean and passed', `${show(t.frozen.mean_score)}, ${Math.round(t.frozen.passed_rate * 100)}%`],
      ['Rewritten: mean and passed', `${show(t.rewired.mean_score)}, ${Math.round(t.rewired.passed_rate * 100)}%`],
      ['Difference', signed(t.mean_diff)],
      ['95% interval', ci],
    ].map(([label, value]) => el('div', {}, el('dt', {}, label), el('dd', {}, value))));
}

/** Marks the lines that only one side has, from the longest common subsequence. */
function compare(a, b) {
  const [x, y] = [a.split('\n'), b.split('\n')];
  if (x.length * y.length > 4e6) return [new Set(), new Set()];
  const best = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) best[i][j] = x[i] === y[j] ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
  const [left, right] = [new Set(x.keys()), new Set(y.keys())];
  for (let i = 0, j = 0; i < x.length && j < y.length;) {
    if (x[i] === y[j]) { left.delete(i++); right.delete(j++); } else if (best[i + 1][j] >= best[i][j + 1]) i++; else j++;
  }
  return [left, right];
}

function drawBehaviour() {
  const own = Object.values(now().arms).flatMap((arm) => arm.at(-1).behavioral_diffs || []);
  const sources = { run: own, transfer: now().transfer?.behavioral_diffs || [] };
  if (!sources[state.diff].length) state.diff = sources.run.length || !sources.transfer.length ? 'run' : 'transfer';
  const diffs = sources[state.diff];
  const names = { run: 'This puzzle', transfer: TITLES[now().transfer?.task] || 'The other puzzle' };
  $('diff-source').replaceChildren(...(sources.transfer.length && sources.run.length ? Object.keys(sources) : []).map((key) =>
    el('button', { type: 'button', 'aria-pressed': key === state.diff, onclick: () => { state.diff = key; state.seed = 0; drawBehaviour(); } }, names[key])));
  state.seed = Math.min(state.seed, Math.max(0, diffs.length - 1));
  $('seeds').replaceChildren(...(diffs.length > 1 ? diffs : []).map((_, i) =>
    el('button', { type: 'button', 'aria-pressed': i === state.seed, 'aria-label': `Sample ${i + 1}`, onclick: () => { state.seed = i; drawBehaviour(); } }, String(i + 1))));
  const d = diffs[state.seed];
  $('behaviour').hidden = !d;
  $('diff-note').textContent = !d ? '' : `The same question with the same random seed (${d.seed}), answered by the original model and by the rewritten one. The marked lines are where they differ.`;
  if (!d) { $('pair').replaceChildren(); return; }
  const marks = compare(d.before.code || '', d.after.code || '');
  $('pair').replaceChildren(...[['before', 'Original model'], ['after', 'After rewriting itself']].map(([side, title], i) =>
    el('article', { class: `side ${side}` }, el('header', {}, el('h3', {}, title), el('b', { class: d[side].passed ? 'pass' : 'fail' }, d[side].passed ? show(d[side].score) : 'Failed'), el('p', {}, d[side].feedback)),
      lines(d[side].code, marks[i]))));
}

function drawAbout() {
  const e = now(), c = e.config || {};
  const setup = [
    c.groups && c.rollouts && `${c.groups * c.rollouts} programs a step`,
    c.max_tokens && `up to ${c.max_tokens} tokens each`,
    !e.scripted && c.lora_rank && `LoRA rank ${c.lora_rank} on the last ${c.lora_layers} blocks`,
    !e.scripted && c.lr && `learning rate ${c.lr}`,
    !e.scripted && c.kl_forward > 0 && `forward KL ${c.kl_forward}`,
    !e.scripted && c.frozen_share > 0 && `${Math.round(c.frozen_share * 100)}% of the programs written by the original model`,
    !e.scripted && c.replay_elites > 0 && `replaying ${c.replay_elites} elites`,
  ].filter(Boolean);
  const names = { rollout_curve: 'score by programs', wallclock_curve: 'score by time', layer_delta_heatmap: 'weight change', transfer_comparison: 'transfer test' };
  $('about').replaceChildren(...[
    el('p', {}, `${e.scripted ? 'Scripted edits, with no model' : e.model}${{ cuda: ' on an NVIDIA GPU', mlx: ' on Apple Silicon' }[e.backend] || ''}. ${setup.join(', ')}.`),
    e.stopped && el('p', {}, `This run ended early, after ${Object.values(e.arms)[0].length} of ${c.steps} planned steps.`),
    e.kind === 'benchmark' && el('p', {}, ...(state.studies.has(e.id) ? ['This is one of the pairs from my tests. ', el('a', { href: './#results' }, 'See how they turned out'), '.']
      : ['This was a practice run. Those have at most three pairs, too few to say whether rewriting helped.'])),
    (e.charts || []).length > 0 && el('p', {}, 'Charts as SVG files: ', e.charts.flatMap((href, i) => [i ? ', ' : '', el('a', { href }, names[href.split('/').at(-1).replace('.svg', '')] || href)])),
  ].filter(Boolean));
}

function drawTransport() {
  const rows = records(), r = here(), scrub = $('scrub');
  scrub.max = rows.length - 1;
  scrub.value = state.step;
  scrub.setAttribute('aria-valuetext', `Step ${r.step} of ${rows.length}, best score ${show(r.best_score)}`);
  const scores = rows.map((x) => x.best_score), low = Math.min(now().baseline_score ?? scores[0], ...scores), span = Math.max(...scores) - low || 1;
  $('ticks').replaceChildren(...rows.map((x, i) => {
    const before = i ? rows[i - 1].best_score : now().baseline_score ?? x.best_score;
    return el('i', { class: x.rollback_triggered ? 'undone' : x.best_score > before ? 'better' : null, style: `left:${rows.length > 1 ? (100 * i) / (rows.length - 1) : 50}%;height:${5 + (19 * (x.best_score - low)) / span}px` });
  }));
  $('readout').replaceChildren(el('b', {}, `Step ${r.step} of ${rows.at(-1).step}`), `${clock(r.wall_seconds)}, best ${show(r.best_score)}`);
  $('transport').classList.toggle('playing', !!state.playing);
  $('play').setAttribute('aria-label', state.playing ? 'Pause' : 'Play');
}

function claim() {
  const e = now(), last = (arm) => e.arms[arm]?.at(-1), start = e.baseline_score;
  const from = Number.isFinite(start) ? ` from ${show(start)}` : '';
  const [mine, rollouts, time] = ['rewire', 'frozen_rollouts', 'frozen_wallclock'].map(last);
  if (mine && rollouts) {
    const frozen = time && show(time.best_score) !== show(rollouts.best_score) ? `${show(rollouts.best_score)} on the same number of programs and ${show(time.best_score)} in the same time` : show(rollouts.best_score);
    return `While rewriting itself, the model took the best score${from} to ${show(mine.best_score)}. The same model left alone got to ${frozen}.`;
  }
  const arm = Object.keys(e.arms)[0], end = last(arm);
  if (e.scripted) return `Scripted edits took the score${from} to ${show(end.best_score)} in ${end.step} steps. No model took part.`;
  if (arm === 'rewire') return `The best score went${from} to ${show(end.best_score)} in ${many(end.step, 'step')}. I didn’t do a run without rewriting to compare it with.`;
  return `Left alone, the model took the best score${from} to ${show(end.best_score)} in ${end.step} steps.`;
}

function tip(event, title, rows = []) {
  const box = $('tip');
  box.hidden = !event;
  if (!event) return;
  box.replaceChildren(title, ...rows.map(([name, value]) => el('div', {}, el('span', {}, `${name} `), value)));
  const { width, height } = box.getBoundingClientRect();
  box.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, event.clientX + 14))}px`;
  box.style.top = `${Math.max(8, Math.min(innerHeight - height - 8, event.clientY - height - 14))}px`;
}

// ------------------------------------------------------------------------------- actions

function seek(step) {
  state.step = Math.min(records().length - 1, Math.max(0, step));
  drawArtifact(); drawCurve(); drawWeights(); drawTransport();
}

function follow(arm) {
  const head = reach(state.arm)[state.step];
  state.arm = arm;
  state.step = Math.max(0, reached(reach(arm), head));
  drawFilm();
  seek(state.step);
}

function open(index) {
  pause();
  state.at = index;
  state.arm = Object.keys(now().arms)[0];
  state.step = records().length - 1;
  state.diff = 'run';
  state.seed = 0;
  $('claim').textContent = claim();
  $('transport').hidden = false;
  if (!now().source) history.replaceState(null, '', `#${now().id}`);
  drawPicker(); drawFilm(); drawTransfer(); drawBehaviour(); drawAbout();
  seek(state.step);
}

function pause() {
  clearTimeout(state.playing);
  state.playing = null;
}
function play() {
  if (state.step >= records().length - 1) seek(0);
  const next = () => {
    if (state.step >= records().length - 1) { pause(); drawTransport(); return; }
    seek(state.step + 1);
    state.playing = setTimeout(next, PACE);
  };
  state.playing = setTimeout(next, PACE);
  drawTransport();
}

// --------------------------------------------------------------------------------- files

function parse(text, name) {
  const rows = [];
  text.split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    let row;
    try { row = JSON.parse(line); } catch { throw new Error(`${name}, line ${i + 1} is not valid JSON.`); }
    const missing = KEYS.filter((k) => !row || typeof row !== 'object' || !(k in row));
    if (missing.length) throw new Error(`${name}, line ${i + 1} is missing ${missing.slice(0, 3).join(', ')}. Choose a file from results/runs.`);
    if (!Object.hasOwn(ARMS, row.mode) || !Array.isArray(row.all_scores)) throw new Error(`${name}, line ${i + 1} has an unknown mode or no scores.`);
    rows.push(row);
  });
  if (!rows.length) throw new Error(`${name} is empty.`);
  return rows;
}

async function load(files) {
  const opened = [];
  try {
    for (const file of files) {
      const rows = parse(await file.text(), file.name), { mode, task_name: task } = rows[0];
      let home = opened.find((e) => e.task === task && !e.arms[mode]);
      if (!home) {
        home = { id: file.name, task, title: TITLES[task] || task.replaceAll('_', ' '), model: 'unknown model', source: 'from file', scripted: false, config: {}, baseline_score: null, verdict: '', arms: {}, charts: [] };
        opened.push(home);
      }
      home.arms[mode] = rows;
    }
  } catch (error) {
    say(error.message);
    return;
  }
  if (!opened.length) return;
  for (const e of opened) e.arms = Object.fromEntries(Object.keys(ARMS).filter((m) => e.arms[m]).map((m) => [m, e.arms[m]]));
  say(`Opened ${files.length === 1 ? files[0].name : `${files.length} files`}.`);
  state.all.push(...opened);
  open(state.all.length - opened.length);
}

function say(words) {
  $('notice').hidden = !words;
  $('notice').textContent = words || '';
}

// --------------------------------------------------------------------------------- start

for (const button of document.querySelectorAll('[data-view], [data-axis]')) {
  button.addEventListener('click', () => {
    const key = button.dataset.view ? 'view' : 'axis';
    state[key] = button.dataset[key];
    button.parentNode.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b === button));
    if (state.all.length) (key === 'view' ? drawArtifact : drawCurve)();
  });
}
$('copy-code').addEventListener('click', async () => {
  const btn = $('copy-code');
  const text = here()?.best_code || '';
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Copied';
  } catch {
    btn.textContent = 'Copy failed';
  }
  setTimeout(() => { btn.textContent = 'Copy code'; }, 1500);
});
$('scrub').addEventListener('input', (event) => { pause(); seek(Number(event.target.value)); });
$('play').addEventListener('click', () => { if (state.playing) { pause(); drawTransport(); } else play(); });
$('files').addEventListener('change', (event) => { load([...event.target.files]); event.target.value = ''; });
addEventListener('dragover', (event) => { event.preventDefault(); $('drop').hidden = false; });
addEventListener('dragleave', (event) => { if (!event.relatedTarget) $('drop').hidden = true; });
addEventListener('drop', (event) => { event.preventDefault(); $('drop').hidden = true; load([...event.dataTransfer.files]); });
addEventListener('keydown', (event) => {
  if (!state.all.length || event.metaKey || event.ctrlKey || event.altKey) return;
  const tag = event.target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'CANVAS' || tag === 'PRE' || event.target?.id === 'screen') return;
  if (event.key === 'ArrowLeft') { event.preventDefault(); pause(); seek(state.step - 1); }
  else if (event.key === 'ArrowRight') { event.preventDefault(); pause(); seek(state.step + 1); }
  else if (event.key === ' ' && tag !== 'BUTTON' && tag !== 'A') {
    event.preventDefault();
    if (state.playing) { pause(); drawTransport(); } else play();
  }
});
addEventListener('hashchange', () => { const at = linked(); if (at >= 0 && at !== state.at) open(at); });
let width = innerWidth;
addEventListener('resize', () => { if (state.all.length && innerWidth !== width) { width = innerWidth; drawCurve(); drawTransfer(); } });

const linked = () => state.all.findIndex((e) => e.id === decodeURIComponent(location.hash.slice(1)));
const get = async (path) => {
  const reply = await fetch(path);
  if (!reply.ok) throw new Error(String(reply.status));
  return reply.json();
};
try {
  const [data, { studies }] = await Promise.all([get('data/bundle.json'), get('data/studies.json').catch(() => ({ studies: [] }))]);
  state.all = data.experiments || [];
  state.featured = data.featured;
  studies.forEach((study, i) => study.pairs.forEach((pair) => state.studies.set(pair.run, i)));
  // Without a link to one run, start on a pair whose programs draw as a picture.
  const at = linked();
  open(at >= 0 ? at : first('circle_packing'));
} catch {
  say('The runs didn’t load. Try reloading the page. If you’re looking at a copy on your own computer, open it through a web server.');
}
