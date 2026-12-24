import { cursor, digitsFor, h, nice, num, put, s, signed } from "./dom.js";

const watch = new ResizeObserver((entries) => entries.forEach((entry) => entry.target.redraw?.()));
/** An SVG that redraws at its real width, so text never scales. */
export function chart(label, draw) {
  const svg = s("svg", { class: "chart", role: "img", "aria-label": label });
  svg.redraw = () => {
    const width = svg.clientWidth;
    if (width) draw(svg, width);
  };
  watch.observe(svg);
  return svg;
}

function axis(lo, hi, rows = 4) {
  const step = nice((hi - lo) / rows), ticks = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-6; v += step) ticks.push(v);
  return { ticks, digits: digitsFor(step) };
}
const path = (points) => points.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");

export class ScoreChart {
  constructor({ onStep }) {
    this.tip = h("p", { class: "tip", "aria-live": "polite" });
    this.svg = chart("Score of every program", (svg, width) => this.draw(svg, width));
    this.svg.setAttribute("tabindex", "0");
    this.marks = [];
    this.at = -1;
    cursor(this.svg, {
      count: () => this.marks.length,
      nearest: (x, y) => {
        let best = -1, far = Infinity;
        this.marks.forEach((mark, i) => {
          const d = (mark.x - x) ** 2 * 4 + (mark.y - y) ** 2;
          if (d < far) [best, far] = [i, d];
        });
        return best;
      },
      show: (index) => { this.at = index; this.point(); },
      pick: (index) => onStep(this.marks[index].roll.step),
    });
  }

  show(run, cursorStep, planned) {
    Object.assign(this, { run, cursorStep, planned });
    this.svg.redraw();
  }

  draw(svg, width) {
    if (!this.run) return;
    const { run, cursorStep } = this;
    const height = 250, left = 44, right = width - 78, top = 14, rail = height - 34, floor = rail - 22;
    const steps = run.list, rolls = steps.flatMap((step) => step.rollouts);
    const task = run.start?.task || {};
    const passed = rolls.filter((roll) => roll.passed).map((roll) => roll.score);
    const refs = [["Goal", task.goal], ["Start", task.baseline_score]].filter(([, v]) => v != null);
    const all = [...passed, ...refs.map(([, v]) => v)];
    let lo = all.length ? Math.min(...all) : 0, hi = all.length ? Math.max(...all) : 1;
    if (hi - lo < 1e-9) [lo, hi] = [lo - 0.5, hi + 0.5];
    const room = (hi - lo) * 0.05;
    [lo, hi] = [lo - room, hi + room];
    const total = Math.max(rolls.length, this.planned || 0, 1);
    const X = (i) => left + ((i + 0.5) / total) * (right - left);
    const Y = (v) => floor - ((v - lo) / (hi - lo)) * (floor - top);
    const { ticks, digits } = axis(lo, hi);
    const body = [], labels = [], line = [];
    for (const tick of ticks) {
      body.push(s("line", { class: "grid", x1: left, x2: right, y1: Y(tick), y2: Y(tick) }));
      labels.push(s("text", { x: left - 8, y: Y(tick) + 4, "text-anchor": "end" }, num(tick, digits)));
    }
    body.push(s("line", { class: "grid", x1: left, x2: right, y1: rail, y2: rail }));
    labels.push(s("text", { x: left - 8, y: rail + 4, "text-anchor": "end" }, "Fail"));
    refs.forEach(([name, value]) => {
      body.push(s("line", { class: "ref", x1: left, x2: right, y1: Y(value), y2: Y(value) }));
      labels.push(s("text", { x: right + 8, y: Y(value) + 4 }, `${name} ${num(value, 2)}`));
    });
    this.marks = [];
    let best = task.baseline_score ?? null, lastLabel = -100, i = 0;
    for (const step of steps) {
      const start = left + (i / total) * (right - left), late = step.n > cursorStep;
      if (step.rollouts.length) {
        body.push(s("line", { class: "grid", x1: start, x2: start, y1: rail, y2: rail + 8 }));
        if (start - lastLabel > 28) {
          labels.push(s("text", { x: start + 3, y: rail + 24 }, (lastLabel < 0 ? "Step " : "") + step.n));
          lastLabel = start + (lastLabel < 0 ? 26 : 0);
        }
      }
      if (step.guards.some((g) => g.action === "rollback")) body.push(s("path", { class: `flag${late ? " late" : ""}`, d: `M${start + 1} ${top - 8}l10 4l-10 4z` }));
      for (const roll of step.rollouts) {
        const x = X(i++), y = roll.passed ? Y(roll.score) : rail, dim = late ? " late" : "";
        this.marks.push({ x, y, roll });
        body.push(roll.passed ? s("circle", { class: `dot${dim}`, cx: x, cy: y, r: 4 })
          : s("path", { class: `miss${dim}`, d: `M${x - 3} ${y - 3}l6 6m0 -6l-6 6` }));
        if (roll.passed && (best === null || roll.score > best)) {
          if (!late && best !== null) line.push([x, Y(best)]);
          best = roll.score;
        } else if (!line.length && best !== null && !late) line.push([left, Y(best)]);
        if (!late && best !== null) line.push([x, Y(best)]);
      }
    }
    if (line.length) {
      const [x, y] = line[line.length - 1];
      body.push(s("path", { class: "best", d: path(line) }), s("circle", { cx: x, cy: y, r: 4, fill: "var(--ink)" }));
    }
    this.ring = s("circle", { class: "cursor", r: 8, visibility: "hidden" });
    svg.setAttribute("height", height);
    put(svg, body, labels, this.ring);
    this.point();
  }

  point() {
    const mark = this.marks[this.at];
    this.ring?.setAttribute("visibility", mark ? "visible" : "hidden");
    if (!mark) return put(this.tip, this.marks.length ? "Point at a mark to see how that program did, or use the arrow keys. Click it to jump to its step." : "Waiting for the first programs.");
    const { roll } = mark;
    this.ring.setAttribute("cx", mark.x);
    this.ring.setAttribute("cy", mark.y);
    put(this.tip, h("b", {}, roll.passed ? num(roll.score) : "Failed"), ` in step ${roll.step}, program ${roll.index + 1}, ${roll.tokens} tokens. ${roll.feedback}`);
  }
}

export const times = (nats) => {
  const factor = Math.exp(nats);
  return factor >= 1000 ? "over 1,000×" : factor < 0.001 ? "under 0.001×" : `${num(factor, factor >= 10 ? 0 : factor >= 0.1 ? 1 : 3)}×`;
};

/** How much likelier one rewrite made each program: bars right of the middle line gained. */
export function effect(rows, onPoint) {
  const TALL = 26, TOP = 26, FAR = Math.log(1000);
  let at = -1, groups = [];
  const svg = chart("How much more or less likely each program became", (svg, width) => {
    const left = 58, right = width - 52, top = TOP, height = top + rows.length * TALL + 4;
    const reach = (sign) => Math.min(FAR, Math.max(Math.LN10, ...rows.map((row) => sign * row.shift)));
    const lo = -reach(-1), hi = reach(1);
    const X = (v) => left + ((Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * (right - left);
    const ticks = [-3, -2, -1, 0, 1, 2, 3].filter((p) => p * Math.LN10 >= lo - 1e-9 && p * Math.LN10 <= hi + 1e-9);
    const stride = Math.ceil(76 / (X(Math.LN10) - X(0)));
    const words = (p) => (p ? `${num(10 ** Math.abs(p), 0)}× ${p > 0 ? "more" : "less"}` : "Same");
    svg.setAttribute("height", height);
    put(svg,
      ticks.map((p) => [s("line", { class: p ? "grid" : "even", x1: X(p * Math.LN10), x2: X(p * Math.LN10), y1: top - 4, y2: height }),
        p % stride === 0 && s("text", { x: X(p * Math.LN10), y: 12, "text-anchor": "middle" }, words(p))]),
      groups = rows.map((row, i) => {
        const y = top + i * TALL, from = X(0), to = X(row.shift);
        return s("g", { class: `gain${row.rewarded ? " rewarded" : ""}${i === at ? " at" : ""}` },
          s("rect", { class: "hit", x: 0, y, width, height: TALL }),
          s("text", { x: left - 10, y: y + 17, "text-anchor": "end" }, row.roll.passed ? num(row.roll.score) : "Failed"),
          s("rect", { class: "bar", x: Math.min(from, to), y: y + 5, width: Math.max(1.5, Math.abs(to - from)), height: 16, rx: 3 }),
          row.rewarded && s("text", { class: "strong", x: Math.max(from, to) + 6, y: y + 17 }, times(row.shift)));
      }));
  });
  svg.setAttribute("tabindex", "0");
  cursor(svg, {
    count: () => rows.length,
    nearest: (x, y) => Math.max(0, Math.min(rows.length - 1, Math.floor((y - TOP) / TALL))),
    show: (index) => {
      groups[at]?.classList.remove("at");
      at = index;
      groups[at]?.classList.add("at");
      onPoint(rows[at] || null);
    },
    down: true,
  });
  return svg;
}

/** One measure over steps, small and quiet. */
export function drift(label, rows, at) {
  return chart(label, (svg, width) => {
    const height = 96, left = 44, right = width - 8, top = 10, floor = height - 20;
    const hi = Math.max(...rows.map(([, v]) => v), 1e-9), step = nice(hi / 2);
    const X = (n) => left + (rows.length < 2 ? 0 : ((n - rows[0][0]) / (rows[rows.length - 1][0] - rows[0][0])) * (right - left));
    const Y = (v) => floor - (v / (step * 2)) * (floor - top);
    svg.setAttribute("height", height);
    const seen = rows.filter(([n]) => n <= at);
    // Missing measurements break the line rather than dropping to zero.
    const trace = (points) => points.map(([n, v], i) => {
      if (!Number.isFinite(v)) return "";
      return `${i && Number.isFinite(points[i - 1][1]) ? "L" : "M"}${X(n)},${Y(v)}`;
    }).join(" ");
    put(svg,
      [0, 1, 2].map((k) => [s("line", { class: "grid", x1: left, x2: right, y1: Y(k * step), y2: Y(k * step) }),
        s("text", { x: left - 8, y: Y(k * step) + 4, "text-anchor": "end" }, num(k * step, digitsFor(step)))]),
      s("path", { class: "line late", d: trace(rows) }),
      s("path", { class: "line", d: trace(seen) }),
      seen.slice(-1).filter(([, v]) => Number.isFinite(v)).map(([n, v]) => s("circle", { cx: X(n), cy: Y(v), r: 4, fill: "var(--ink)" })),
      s("text", { x: left, y: height - 2 }, `Step ${rows[0][0]}`),
      rows.length > 1 && s("text", { x: right, y: height - 2, "text-anchor": "end" }, rows[rows.length - 1][0]));
  });
}

// ------------------------------------------------------------------ pictures of an answer

export function picture(payload) {
  if (payload?.kind === "circles") {
    const [w, t] = payload.container, pad = Math.max(w, t) * 0.005;
    return h("figure", { class: "picture" },
      s("svg", { viewBox: `${-pad} ${-pad} ${w + pad * 2} ${t + pad * 2}`, role: "img", "aria-label": `${payload.circles.length} circles in a ${w} by ${t} container` },
        s("rect", { width: w, height: t, fill: "none", stroke: "var(--faint)", "stroke-width": pad }),
        s("g", { transform: `translate(0 ${t}) scale(1 -1)`, class: "shapes", "stroke-width": pad * 0.8 },
          payload.circles.map(([cx, cy, r]) => s("circle", { cx, cy, r })))),
      h("figcaption", {}, `${payload.circles.length} circles, ${w} by ${t}`));
  }
  if (payload?.kind === "image") {
    if (!payload.png_base64) return null;
    const views = payload.views?.length ? `Views, row by row: ${payload.views.join(", ")}` : "";
    return h("figure", { class: "picture" },
      h("img", { src: `data:image/png;base64,${payload.png_base64}`, width: payload.width, height: payload.height, alt: views || "Rendered result" }),
      views && h("figcaption", {}, views));
  }
  if (payload?.kind === "series" && payload.x.length) {
    const points = payload.x.map((x, i) => [x, payload.y[i]]).filter(([x, y]) => x != null && y != null);
    return h("figure", { class: "picture" }, lines(`${payload.y_label} by ${payload.x_label}`, [{ points, color: "var(--rewired)" }], payload.x_label),
      h("figcaption", {}, `${payload.y_label} by ${payload.x_label}`));
  }
  if (payload?.kind === "bars" && payload.values.length) {
    const top = Math.max(...payload.values.map(Math.abs), 1e-9);
    return h("figure", { class: "picture" }, chart("Bars", (svg, width) => {
      svg.setAttribute("height", payload.values.length * 40);
      put(svg, payload.values.map((value, i) => [
        s("text", { x: 0, y: i * 40 + 13 }, payload.labels[i]),
        s("text", { class: "strong", x: width, y: i * 40 + 13, "text-anchor": "end" }, `${num(value, Math.abs(value) >= 100 ? 0 : 2)} ${payload.unit || ""}`),
        s("rect", { x: 0, y: i * 40 + 19, width: Math.max(1, (Math.abs(value) / top) * width), height: 10, rx: 2, fill: "var(--rewired)" })]));
    }));
  }
  return null;
}

/** Lines on one pair of axes: series = [{points, color, dash, width}] */
export function lines(label, series, xLabel) {
  return chart(label, (svg, width) => {
    const height = 240, left = 46, right = width - 8, top = 8, floor = height - 40;
    const points = series.flatMap((one) => one.points);
    const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
    const [x0, x1] = [Math.min(...xs), Math.max(...xs)], span = Math.max(...ys) - Math.min(...ys) || 1;
    const [y0, y1] = [Math.min(...ys) - span * 0.04, Math.max(...ys) + span * 0.04];
    const X = (v) => left + ((v - x0) / (x1 - x0 || 1)) * (right - left), Y = (v) => floor - ((v - y0) / (y1 - y0)) * (floor - top);
    const yt = axis(y0, y1), xt = axis(x0, x1, 4);
    svg.setAttribute("height", height);
    put(svg,
      yt.ticks.map((v) => [s("line", { class: "grid", x1: left, x2: right, y1: Y(v), y2: Y(v) }), s("text", { x: left - 8, y: Y(v) + 4, "text-anchor": "end" }, num(v, yt.digits))]),
      xt.ticks.map((v) => s("text", { x: X(v), y: floor + 16, "text-anchor": "middle" }, num(v, xt.digits))),
      s("text", { x: (left + right) / 2, y: height - 4, "text-anchor": "middle" }, xLabel),
      series.map((one) => s("path", { class: "series", d: path(one.points.map(([x, y]) => [X(x), Y(y)])), stroke: one.color, "stroke-width": one.width || 2, "stroke-dasharray": one.dash })));
  });
}

// -------------------------------------------------------------------- bench and transfer

const key = (dash, color) => s("svg", { viewBox: "0 0 18 12" }, s("path", { d: "M1 6h16", stroke: color, "stroke-width": 2, "stroke-dasharray": dash }));
const table = (head, rows) => h("div", { class: "scroll" }, h("table", {},
  h("thead", {}, h("tr", {}, head.map((text) => h("th", { scope: "col" }, text)))),
  h("tbody", {}, rows.map((row) => h("tr", {}, row.map((cell, i) => h(i ? "td" : "th", i ? {} : { scope: "row" }, cell)))))));

export function bench(item) {
  const { arms, comparisons } = item;
  const plot = (arm, column, label) => h("figure", {},
    h("h3", {}, column ? "With the same amount of time" : "With the same number of programs"),
    lines(`Best score by ${label.toLowerCase()}, one line per seed`,
      [[arm, "var(--frozen)", "5 4"], ["rewire", "var(--rewired)", null]].flatMap(([name, color, dash]) =>
        (arms[name] || []).map((seed) => ({ points: seed.curve.map((row) => [row[column], row[2]]), color, dash, width: 1.5 }))), label),
    versus(comparisons[arm]));
  return h("article", { class: "group" },
    h("header", {}, h("h2", {}, item.task), h("span", { class: "muted small" }, `${item.bench_id}, ${item.seeds.length} seed${item.seeds.length === 1 ? "" : "s"}`)),
    h("p", {}, item.verdict),
    h("p", { class: "legend" }, h("span", {}, key(null, "var(--rewired)"), "Rewriting"), h("span", {}, key("5 4", "var(--frozen)"), "Frozen")),
    h("div", { class: "charts" }, plot("frozen_rollouts", 0, "Programs"), plot("frozen_wallclock", 1, "Seconds")),
    table(["Seed", "Rewriting, best", "Frozen, same programs", "Frozen, same time"], item.seeds.map((seed) =>
      [seed, ...["rewire", "frozen_rollouts", "frozen_wallclock"].map((arm) => num(arms[arm]?.find((row) => row.seed === seed)?.best_score))])));
}
const interval = (ci) => ci ? `95% interval ${signed(ci[0])} to ${signed(ci[1])}` : "no interval from fewer than six pairs";
const versus = (c) => c && h("p", { class: "small muted" },
  `Best score ${signed(c.best_diff)} (${interval(c.best_ci95)}). Rewriting won ${c.wins}, tied ${c.ties}, lost ${c.losses}.`);

export function transfer(item) {
  const sides = [["Frozen", item.frozen, "var(--frozen)"], ["Rewritten", item.rewired, "var(--rewired)"]];
  const label = "Scores of every sample, frozen above rewritten, with the mean marked";
  const strip = chart(label, (svg, width) => {
    const left = 66, right = width - 10, all = sides.flatMap(([, side]) => side.scores);
    const hi = Math.max(...all, 1e-9), lo = Math.min(...all, 0), bins = Math.max(12, Math.floor((right - left) / 9));
    const X = (v) => left + ((v - lo) / (hi - lo)) * (right - left);
    const stacks = sides.map(([, side]) => {
      const tall = new Map();
      return side.scores.map((score) => {
        const bin = Math.round(((score - lo) / (hi - lo)) * bins);
        tall.set(bin, (tall.get(bin) || 0) + 1);
        return [lo + (bin / bins) * (hi - lo), tall.get(bin)];
      });
    });
    const most = Math.max(...stacks.flat().map(([, n]) => n)), gap = Math.min(8, 120 / most), tall = most * gap + 34;
    const { ticks, digits } = axis(lo, hi, 5);
    svg.setAttribute("height", tall * 2 + 24);
    put(svg, sides.map(([name, side, color], k) => {
      const floor = tall * (k + 1);
      return [s("line", { class: "grid", x1: left, x2: right, y1: floor, y2: floor }),
        s("text", { x: 0, y: floor }, name),
        stacks[k].map(([v, n]) => s("circle", { cx: X(v), cy: floor - n * gap + gap / 2 - 2, r: Math.min(3.5, gap * 0.45 + 0.6), fill: color })),
        s("path", { class: "cursor", d: `M${X(side.mean_score)} ${floor + 5}V${floor - 22}` }),
        s("text", { class: "strong", x: X(side.mean_score) + 6, y: floor - 14 }, `Mean ${num(side.mean_score, 2)}`)];
    }), ticks.map((v) => s("text", { x: X(v), y: tall * 2 + 20, "text-anchor": "middle" }, num(v, digits))));
  });
  return h("article", { class: "group" },
    h("header", {}, h("h2", {}, item.task), h("span", { class: "muted small" }, `${item.transfer_id}, weights learned on ${item.source_task}`)),
    h("p", {}, `${item.verdict} Mean difference ${signed(item.mean_diff)}, ${interval(item.ci95)}, p = ${num(item.p_value, 3)}.`),
    strip,
    table(["Model", "Samples", "Passed", "Mean score", "Best score"], sides.map(([name, side]) =>
      [name, side.scores.length, `${num(side.passed_rate * 100, 0)}%`, num(side.mean_score), num(side.best_score)])));
}
