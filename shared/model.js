// Turns the event log into steps, and steps into the frames the page shows.
export class Run {
  constructor() {
    this.start = null;
    this.end = null;
    this.diffs = null;
    this.progress = null;
    this.t = 0;
    this.steps = new Map();
    this.probes = []; // the same question, asked again after each change of weights
  }

  step(n) {
    if (!this.steps.has(n)) this.steps.set(n, { n, rollouts: [], guards: [], update: null, best: null, shift: null, end: null });
    return this.steps.get(n);
  }

  apply(event) {
    if (event.t != null) this.t = event.t;
    const step = event.step ? this.step(event.step) : null; // step 0 is the untouched model
    switch (event.type) {
      case "run_start": this.start = event; break;
      case "step_start": step.parents = event.parents; break;
      case "progress": this.progress = event; break;
      case "rollout": step.rollouts.push(event); break;
      case "update": step.update = event; break;
      case "guard": step.guards.push(event); break;
      case "best": step.best = event; break;
      case "token_shift": step.shift = event; break;
      case "probe": this.probes.push(event); break;
      case "behavior": this.diffs = event.diffs; break;
      case "step_end": step.end = event; break;
      case "run_end": this.end = event; break;
    }
  }

  get list() { return [...this.steps.values()].sort((a, b) => a.n - b.n); }

  get layers() {
    if (this.start?.layers?.length) return this.start.layers;
    const seen = this.list.find((step) => Object.keys(step.update?.layer_delta_norms || {}).length);
    return seen ? Object.keys(seen.update.layer_delta_norms) : [];
  }

  /** True when heights are a share of each matrix's own norm, false when they are plain norms. */
  get relative() {
    const norms = this.start?.layer_weight_norms || {};
    return this.layers.length > 0 && this.layers.every((key) => norms[key] > 0);
  }

  /** Frame 0 is the untouched model; frame n is the weights after step n. */
  frames() {
    const { layers, relative } = this;
    const norms = this.start?.layer_weight_norms || {};
    const scale = (deltas) => layers.map((key) => ((deltas[key] || 0) / (relative ? norms[key] : 1)) * (relative ? 100 : 1));
    const frames = [{ step: 0, values: layers.map(() => 0) }];
    for (const step of this.list) {
      if (!step.end && !step.update && !step.guards.length) continue;
      const before = frames[frames.length - 1];
      const guard = step.guards.find((g) => g.action === "rollback");
      const known = step.end?.layer_delta_norms || (step.update?.accepted && step.update.layer_delta_norms);
      const missing = known && Object.values(known).some((v) => !Number.isFinite(v));
      const restored = guard && frames.find((frame) => frame.step === guard.restored_step);
      frames.push({
        step: step.n,
        values: missing ? [] : known ? scale(known) : (restored || before).values,
        rollback: guard || step.end?.rollback_triggered || null,
        held: Boolean(step.update && !step.update.accepted),
        changed: Boolean(step.update?.accepted),
      });
    }
    return frames;
  }

  /** The rewrites still in the weights at a frame: a rollback takes away all since the step it restored. */
  bands(frames) {
    let kept = [];
    for (const frame of frames) {
      if (frame.rollback) {
        const back = frame.rollback.restored_step;
        kept = kept.filter((one) => (back == null ? one.step < frame.step - 1 : one.step <= back));
      } else if (frame.changed && frame.values.length) kept.push(frame);
    }
    return kept;
  }

  /** How far all adapted weights together are from the original, in percent, or null when unknown. */
  moved(frame) {
    const norms = this.start?.layer_weight_norms || {};
    if (!this.relative || !frame.values.length) return null;
    const total = (pick) => Math.sqrt(this.layers.reduce((sum, key, i) => sum + pick(key, i) ** 2, 0));
    return total((key, i) => frame.values[i] * norms[key]) / total((key) => norms[key]);
  }

  /** One row for each program of a step: how much likelier the rewrite made it, and whether it was rewarded. */
  gains(n) {
    const step = this.steps.get(n), rolls = step?.rollouts || [], shifts = step?.update?.logprob_shift || [];
    // Beating the parent by a hair earns almost nothing, which is too little to steer the update.
    const most = Math.max(0, ...rolls.map((roll) => roll.advantage));
    return rolls.map((roll, i) => ({ roll, shift: shifts[i] ?? null, rewarded: most > 0 && roll.advantage >= most / 10 }));
  }

  bestAt(n) { return this.list.filter((step) => step.n <= n && step.best).pop()?.best || null; }
  probeAt(n) { return this.probes.filter((probe) => probe.step <= n).pop() || null; }
  shiftAt(n) {
    const steps = this.list.filter((step) => step.shift);
    // Runs without probes compare tokens once, at the end.
    return (this.probes.length ? steps.filter((step) => step.n <= n) : steps).pop()?.shift || null;
  }
  /** True when the run recorded what each rewrite did, which older runs did not. */
  get hasEffects() { return this.probes.length > 0 || this.list.some((step) => step.update?.logprob_shift?.length); }
}

/** Line diff by longest common subsequence: [["same" | "del" | "add", line], ...] */
export function diff(before, after) {
  const a = before.split("\n"), b = after.split("\n");
  let head = 0, tail = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail), y = b.slice(head, b.length - tail);
  const out = a.slice(0, head).map((line) => ["same", line]);
  if (x.length * y.length > 4e6) {
    out.push(...x.map((line) => ["del", line]), ...y.map((line) => ["add", line]));
  } else {
    const width = y.length + 1, table = new Uint32Array((x.length + 1) * width);
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) {
        table[i * width + j] = x[i] === y[j] ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { out.push(["same", x[i++]]); j++; }
      else if (j === y.length || (i < x.length && table[(i + 1) * width + j] >= table[i * width + j + 1])) out.push(["del", x[i++]]);
      else out.push(["add", y[j++]]);
    }
  }
  return out.concat(a.slice(a.length - tail).map((line) => ["same", line]));
}
