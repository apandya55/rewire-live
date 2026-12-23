// The front page. It plays one recorded run back: every step, every rewrite and what each one did.
import { chart, effect, picture, times } from "./shared/charts.js";
import { changes } from "./shared/code.js";
import { h, num, put, s, signed } from "./shared/dom.js";
import { Run } from "./shared/model.js";
import { place, shade, Stack } from "./shared/stack.js";
import { favoured, many, tell, title, tries } from "./story.js";

const $ = (id) => document.getElementById(id);
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const WRITE_MS = 1100, READ_MS = 2300; // how long a step shows its programs, then its rewrite
const MATRICES = { q_proj: "query matrix", k_proj: "key matrix", v_proj: "value matrix", o_proj: "output matrix" };
const ABOUT = $("readout").textContent;

const get = async (path) => {
  const reply = await fetch(path);
  if (!reply.ok) throw new Error(String(reply.status));
  return reply.json();
};

// -------------------------------------------------------------------------- the recording

class Playback {
  constructor(events) {
    this.run = new Run();
    events.forEach((event) => this.run.apply(event));
    this.frames = this.run.frames();
    this.last = this.frames[this.frames.length - 1].step;
    this.peak = Math.max(...this.frames.flatMap((frame) => frame.values));
    this.code = new Map([["p0", this.run.start.task.baseline_code]]);
    this.run.list.forEach((step) => step.rollouts.forEach((roll) => roll.program_id && this.code.set(roll.program_id, roll.code)));
    this.at = this.last;
    this.stack = new Stack($("screen"), {
      gutter: 0,
      onCursor: (index) => this.readout(index),
      onLayout: (edge) => {
        $("instrument").classList.toggle("beside", edge > 320);
        $("instrument").style.setProperty("--clear", `${Math.round(edge)}px`);
      },
    });
    $("screen").setAttribute("aria-valuemax", this.run.layers.length - 1);
    this.digit = this.marked();
    $("transport").hidden = $("effects").hidden = $("packing").hidden = false;
    $("play").addEventListener("click", () => (this.playing ? this.pause() : this.play()));
    $("steps").addEventListener("keydown", (event) => {
      const next = { ArrowRight: this.at + 1, ArrowLeft: this.at - 1, Home: 0, End: this.last }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      this.go(Math.max(0, Math.min(this.last, next)));
    });
    this.show(this.at);
  }

  /** `writing` shows the step's programs while the weights are still those of the step before. */
  show(step, { animate = false, writing = false } = {}) {
    const before = this.at;
    this.at = step;
    const { run, frames } = this, weights = writing ? step - 1 : step;
    const shown = frames.filter((frame) => frame.step <= weights), frame = shown[shown.length - 1], past = shown[shown.length - 2];
    const lost = frame.rollback && past.values.some((value, i) => value > frame.values[i] + 1e-9);
    this.frame = frame;
    this.lost = lost;
    this.bands = run.bands(shown);
    this.stack.show({ layers: run.layers, relative: run.relative, bands: this.bands, values: frame.values, step: frame.step, animate, undone: lost ? past.values : null, peak: this.peak });
    this.readout(this.stack.at);
    this.controls();
    this.now(step, writing, weights, animate);
    if (writing) return;
    this.packing();
    if (before !== step || !this.drawn) { this.gains(); this.odds(); this.asked(); }
    this.drawn = true;
  }

  go(step) { this.pause(); this.show(step); }

  play() {
    this.playing = true;
    if (this.at >= this.last) this.show(0);
    this.controls();
    const next = () => {
      const step = this.at + 1;
      this.show(step, { writing: true });
      this.timer = setTimeout(() => {
        this.show(step, { animate: true });
        if (step >= this.last) return this.pause();
        this.timer = setTimeout(next, READ_MS);
      }, WRITE_MS);
    };
    this.timer = setTimeout(next, this.at ? 200 : 900);
  }

  pause() {
    clearTimeout(this.timer);
    this.playing = false;
    this.auto = false;
    if (this.writing) this.show(this.at, { animate: true });
    this.controls();
  }

  now(step, writing, weights, animate) {
    const { run } = this, marks = step ? tries(run, step) : [];
    this.writing = writing;
    put($("where"), step ? `Step ${step} of ${this.last}` : "Before the first step");
    put($("title"), title(run, this.frames, weights));
    const count = (kind) => marks.filter((mark) => mark === kind).length;
    const total = (kind) => count(kind) > 0 && h("li", { class: kind }, h("i"), `${count(kind)} ${kind}`);
    // The marks stay in place while a step goes from writing to rewriting, so the rewarded ones can light up.
    const row = $("detail").querySelector(".tries"), kept = !writing && animate && row?.children.length === marks.length ? row : null;
    if (kept) marks.forEach((mark, i) => { kept.children[i].className = mark; });
    const words = [step > 0 && h("ul", { class: `counts${writing ? " later" : ""}` }, ["rewarded", "worked", "failed"].map(total)),
      h("p", {}, writing ? `It writes ${many(marks.length, "program")} and runs them.` : tell(run, this.frames, step))];
    if (kept) {
      while (kept.nextSibling) kept.nextSibling.remove(); // moving the row itself would make its marks land again
      kept.after(...words.filter(Boolean));
    } else put($("detail"), step > 0 && h("ol", { class: `tries${writing && !calm.matches ? " fresh" : ""}`, "aria-hidden": "true" },
      marks.map((mark, i) => h("li", { class: writing && mark === "rewarded" ? "worked" : mark, "--i": i }))), words);
    $("now").setAttribute("aria-live", this.playing ? "off" : "polite");
  }

  controls() {
    const { bands, frames, at } = this, steps = $("steps"), focused = steps.contains(document.activeElement);
    put($("play"), s("svg", { viewBox: "0 0 14 14", "aria-hidden": "true" }, s("path", { d: this.playing ? "M2 1h3.5v12H2zM8.5 1H12v12H8.5z" : "M3 1l10 6-10 6z" })),
      h("span", {}, this.playing ? "Pause" : at >= this.last ? "Play again" : "Play"));
    put(steps, Array.from({ length: this.last + 1 }, (_, n) => {
      const band = bands.findIndex((one) => one.step === n), gone = n > 0 && n <= this.frame.step && band < 0 && frames.find((one) => one.step === n)?.changed;
      return h("button", { type: "button", class: `${band >= 0 ? "kept" : ""}${band >= 0 && band === bands.length - 1 ? " newest" : ""}${gone ? " undone" : ""}`,
        "--band": band >= 0 ? shade(band, bands.length) : null, "aria-pressed": String(n === at), tabindex: n === at ? 0 : -1,
        "aria-label": n ? `Step ${n}${gone ? ", undone" : ""}` : "Before the first step", onclick: () => this.go(n) }, n || "Start");
    }));
    if (focused) steps.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
  }

  readout(index) {
    const { frame, frames, run } = this, screen = $("screen");
    if (!frame) return;
    if (index < 0) return put($("readout"), ABOUT, this.lost && " The dashed outlines show what was undone.");
    const { block, name } = place(run.layers[index]), before = frames[frames.indexOf(frame) - 1], change = before ? frame.values[index] - before.values[index] : 0;
    const text = `Block ${block}, ${MATRICES[name] || name}: ${num(frame.values[index], 2)}% away from the original`;
    screen.setAttribute("aria-valuenow", index);
    screen.setAttribute("aria-valuetext", text);
    put($("readout"), h("b", {}, text), Math.abs(change) >= 0.005 && `, ${signed(change, 2)} in this step`);
  }

  packing() {
    const best = this.run.bestAt(this.at), base = this.run.start.task.baseline_score;
    const drawn = best ? best.visual_payload : this.run.probes[0].visual_payload;
    const key = best?.program_id || "start";
    if (key === this.packed) return;
    this.packed = key;
    put($("packing"), picture(drawn).firstChild,
      h("figcaption", {}, best ? "Best packing so far" : "The packing it starts from",
        h("span", {}, h("b", {}, num(best ? best.score : base)), best ? `, up from ${num(base)}` : ", all radii added up")));
  }

  // ------------------------------------------------------------------ what the rewrites did

  gains() {
    const { run, at } = this, own = run.gains(at).some((row) => row.shift != null);
    // A step without a rewrite shows the last one that is still in the weights.
    const step = own ? at : this.bands[this.bands.length - 1]?.step;
    if (!step) {
      put($("gains-text"), "Nothing has been rewritten yet. Press Play or choose a step.");
      put($("gains"));
      return put($("picked"));
    }
    const rows = run.gains(step).filter((row) => row.shift != null).sort((a, b) => b.shift - a.shift);
    put($("gains-text"), !own && (this.lost ? `Step ${at} undid a rewrite, so this is the last one that stayed. ` : `Step ${at} made no rewrite, so this is the last one still in the weights. `), favoured(run, step));
    const first = [...rows].filter((row) => row.rewarded).sort((a, b) => b.roll.score - a.roll.score)[0];
    const point = (row) => {
      const { roll, shift } = row || first, before = this.code.get(roll.parent);
      put($("picked"), h("p", {}, row ? "" : "The best of them: ", h("b", {}, roll.passed ? `scored ${num(roll.score)}` : "failed"), `, now ${times(shift)} as likely.`, !roll.passed && ` ${roll.feedback}`),
        h("pre", { class: "diff", tabindex: 0, "aria-label": "What it changed in the program it started from" }, roll.passed && before && before !== roll.code ? changes(before, roll.code, 0).filter((node) => node.className !== "gap") : h("span", {}, "No lines changed")));
    };
    put($("gains"), effect(rows, point));
    point(null);
  }

  /** The token of the final best program whose chance moved most at any step. */
  marked() {
    const shifts = this.run.list.map((step) => step.shift).filter(Boolean), id = shifts[shifts.length - 1].program_id;
    const mine = shifts.filter((shift) => shift.program_id === id), chance = (nats) => Math.exp(nats) * 100;
    let index = 0, most = 0;
    for (const shift of mine) {
      shift.tokens.forEach((_, i) => {
        const moved = Math.abs(chance(shift.rewired_logprobs[i]) - chance(shift.base_logprobs[i]));
        if (moved > most) [index, most] = [i, moved];
      });
    }
    const { tokens, base_logprobs: base } = mine[0], text = (from, to) => tokens.slice(from, to).join("");
    const head = text(0, index), tail = text(index + 1);
    put($("line"), head.slice(head.lastIndexOf("\n") + 1).trimStart(), h("mark", {}, tokens[index]), tail.slice(0, tail.indexOf("\n")));
    return { start: chance(base[index]), after: new Map(mine.map((shift) => [shift.step, chance(shift.rewired_logprobs[index])])), found: mine[0].step };
  }

  odds() {
    const { start, after, found } = this.digit, seen = [];
    let now = null;
    for (let n = 0; n <= this.last; n++) {
      if (after.has(n)) now = after.get(n); // a step without a new measurement had the weights of the one before
      seen.push(n === 0 ? start : n < found ? null : now);
    }
    const frames = this.frames, gone = new Set(frames.filter((frame) => frame.changed && !this.run.bands(frames).some((band) => band.step === frame.step)).map((frame) => frame.step));
    put($("odds"), seen.map((value, n) => h("button", { type: "button", class: `${n === this.at ? "at" : ""}${gone.has(n) ? " undone" : ""}`, disabled: value == null, tabindex: -1, "--p": value == null ? null : `${value}%`, // the step buttons do the same by keyboard
      "aria-label": value == null ? `Step ${n}: not written yet` : `${n ? `Step ${n}` : "Before the first step"}: ${num(value, 0)} in 100${gone.has(n) ? ", undone later" : ""}`, onclick: () => this.go(n) },
      h("i", {}, value != null && h("b", {}, `${num(value, 0)}%`)), h("span", {}, n || "Start"))));
  }

  asked() {
    const probe = this.run.probeAt(this.at), first = this.run.probes[0], same = probe.code === first.code;
    if (probe === this.answered) return;
    this.answered = probe;
    const side = (name, one) => h("figure", { class: one === first ? "" : "after" }, picture(one.visual_payload).firstChild, h("figcaption", {}, h("b", {}, one.passed ? num(one.score) : "Failed"), name));
    put($("asked"), side("Original weights", first), side(probe.weights_step ? `Weights after step ${probe.weights_step}` : "Now", probe));
    put($("asked-code"), h("p", {}, probe === first ? "The two will be compared here after the first rewrite." : same ? "Word for word the same program." : "What changed in its answer:"),
      !same && h("pre", { class: "diff", tabindex: 0, "aria-label": "What changed in its answer" }, changes(first.code, probe.code, 0).filter((node) => node.className !== "gap")));
  }
}

// --------------------------------------------------------------------------- the two studies

const share = (value) => `${num(value * 100, 0)}%`;

function pairs(box, study) {
  const arm = box.dataset.against, low = 0.4, high = 1.2, x = (value) => `${((value - low) / (high - low)) * 100}%`;
  const row = (name, one, link) => {
    const [a, b] = [one.rewire, one[arm]], ahead = a > b ? "learning" : "frozen";
    return h(link ? "a" : "div", { class: `row${link ? "" : " mean"}`, href: link, "aria-label": link && `${name}: learning ${share(a)}, frozen ${share(b)}. Open both runs` },
      h("span", {}, name), h("span", { class: "rail", "--from": x(Math.min(a, b)), "--to": x(Math.max(a, b)) }, h("i", { class: `gap ${ahead}` }), h("i", { class: "dot frozen", "--x": x(b) }), h("i", { class: "dot learning", "--x": x(a) })),
      h("b", {}, signed((a - b) * 100, 0)));
  };
  const mean = { rewire: study.arms.rewire.best, [arm]: study.arms[arm].best };
  put(box, h("figcaption", {}, h("span", {}, h("i", { class: "dot learning" }), "Learning"), h("span", {}, h("i", { class: "dot frozen" }), arm === "frozen_wallclock" ? "Frozen, same time" : "Frozen"), h("span", {}, "Choose a pair to see its runs")),
    [...study.pairs].sort((a, b) => b.rewire - b[arm] - (a.rewire - a[arm])).map((one) => row(`Pair ${one.seed}`, one, `runs.html#${one.run}`)),
    row("Mean", mean),
    h("div", { class: "scale", "aria-hidden": "true" }, h("div", {}, [0.4, 0.6, 0.8, 1, 1.2].map((v) => h("span", { "--x": x(v) }, v === 1 ? "Goal" : share(v))))));
}

// -------------------------------------------------------------------------------- start

const source = document.querySelector('meta[name="source"]').content;
if (source) {
  $("run-it").hidden = $("run-link").hidden = false;
  put($("source"), h("a", { href: source }, "Source code"), ". ");
  document.querySelector(".bar nav").append(h("a", { href: source }, "Code"));
  $("commands").prepend(h("span", {}, `git clone ${source}`), "\n", h("span", {}, `cd ${source.replace(/\/$|\.git$/g, "").split("/").pop()}`), "\n");
}
$("copy").hidden = !navigator.clipboard;
$("copy").addEventListener("click", async () => {
  await navigator.clipboard.writeText($("commands").textContent).then(() => put($("copy"), "Copied"), () => put($("copy"), "Copy failed"));
  setTimeout(() => put($("copy"), "Copy"), 1500);
});

try {
  const { events } = await get("data/recording.json"), playback = new Playback(events);
  new IntersectionObserver(([entry]) => $("transport").classList.toggle("stuck", entry.boundingClientRect.top < 0 && !entry.isIntersecting), { threshold: 1, rootMargin: "-1px 0px 0px" }).observe($("transport"));
  // It plays once by itself, while it is on screen, unless the visitor asked for less motion or came for another part.
  if (!calm.matches && !location.hash) {
    playback.show(0);
    playback.auto = true;
    new IntersectionObserver(([entry], watch) => {
      if (entry.isIntersecting && playback.auto && !playback.playing) playback.play(), (playback.auto = true);
      else if (!entry.isIntersecting && playback.auto) {
        // Reading on: leave the page on the step whose effects are easiest to see.
        watch.disconnect();
        playback.pause();
        playback.show(playback.digit.found);
      } else if (!playback.auto) watch.disconnect();
    }, { threshold: 0.25 }).observe($("instrument"));
  }
} catch {
  $("notice").hidden = false;
  put($("notice"), "The recording did not load. Reload the page, or open this folder through a web server if you are looking at a copy on your own disk.");
}
try {
  const { studies } = await get("data/studies.json");
  document.querySelectorAll(".pairs").forEach((box) => pairs(box, studies[Number(box.dataset.study)]));
} catch { /* the results are in the text and tables as well */ }
