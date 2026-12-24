// The front page. It tells one recorded run as five short scenes, and nothing moves on until you ask.
import { picture } from "./shared/charts.js";
import { h, num, put, signed } from "./shared/dom.js";
import { Run } from "./shared/model.js";
import { Stack } from "./shared/stack.js";

const $ = (id) => document.getElementById(id);
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const STEP_MS = 420; // how long each step lasts in the fourth scene
const words = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

const get = async (path) => {
  const reply = await fetch(path);
  if (!reply.ok) throw new Error(String(reply.status));
  return reply.json();
};
const packing = (circles) => picture({ kind: "circles", container: [1, 1], circles }).firstChild;
const share = (value) => `${num(value * 100, 0)}%`;

// ------------------------------------------------------------------------------ the story

class Story {
  constructor(events, pictures, study) {
    this.run = new Run();
    events.forEach((event) => this.run.apply(event));
    Object.assign(this, { pictures, study });
    this.frames = this.run.frames();
    this.last = this.frames[this.frames.length - 1].step;
    this.peak = Math.max(...this.frames.flatMap((frame) => frame.values));
    this.first = this.run.gains(1);
    this.base = this.run.start.task.baseline_score;
    this.best = this.run.bestAt(this.last);
    this.scenes = [this.puzzle(), this.tries(), this.rewrite(), this.repeat(), this.verdict()];

    $("next").addEventListener("click", () => this.show(this.at + 1 < this.scenes.length ? this.at + 1 : 0));
    $("back").addEventListener("click", () => this.show(this.at - 1));
    put($("dots"), this.scenes.map((scene, i) => h("li", {}, h("button", { type: "button", "aria-label": `Part ${i + 1}: ${scene.title}`, onclick: () => this.show(i) }))));
    $("story").addEventListener("keydown", (event) => {
      const to = this.at + ({ ArrowRight: 1, ArrowLeft: -1 }[event.key] || 0);
      if (to === this.at || !this.scenes[to]) return;
      event.preventDefault();
      this.show(to);
    });
    $("controls").hidden = false;
    this.show(0);
  }

  show(at) {
    clearTimeout(this.timer);
    const scene = this.scenes[at];
    const focused = document.activeElement === $("back") && at === 0;
    this.at = at;
    put($("scene-title"), scene.title);
    put($("scene-text"), scene.text.map((text) => h("p", {}, text)));
    put($("stage"), scene.draw());
    $("stage").dataset.scene = at + 1;
    put($("next"), scene.next);
    $("back").hidden = at === 0;
    $("dots").querySelectorAll("button").forEach((dot, i) => (i === at ? dot.setAttribute("aria-current", "step") : dot.removeAttribute("aria-current")));
    if (focused) $("next").focus({ preventScroll: true });
    scene.begin?.();
  }

  puzzle() {
    return {
      title: "Here’s the puzzle",
      text: ["Fit 26 circles into a square. They can’t overlap, and the bigger they are, the better.",
        "The AI doesn’t draw the circles. It writes a small program that places them, and the score is all 26 radii added up. We start it off with a simple program that lines most of them up in rows."],
      next: "See what it tries",
      draw: () => h("figure", { class: "one" }, packing(this.pictures.start), h("figcaption", {}, "Starting score ", h("b", {}, num(this.base)))),
    };
  }

  tries() {
    const { first, pictures } = this, broke = first.filter((row) => !row.roll.passed).length, won = first.filter((row) => row.rewarded).length;
    return {
      title: `It takes ${first.length} shots at it`,
      text: [`It’s a small model, so it makes a lot of mistakes. ${words[broke].replace(/^./, (c) => c.toUpperCase())} of its ${first.length} programs crash or break the rules.`,
        `But ${words[won]} of them, in blue, beat the program it started from. Those are the ones it’ll learn from.`],
      next: "See it learn",
      draw: () => h("ol", { class: "tries" }, first.map(({ roll, rewarded }, i) => h("li", { class: roll.passed ? (rewarded ? "won" : "") : "broke", "--i": i },
        roll.passed ? packing(pictures.tries[i]) : h("i", { "aria-hidden": "true" }), h("span", {}, roll.passed ? num(roll.score) : "Broken")))),
    };
  }

  rewrite() {
    const won = this.first.map((row, i) => ({ ...row, i })).filter((row) => row.rewarded).sort((a, b) => b.shift - a.shift);
    const times = (row) => `${num(Math.exp(row.shift), 0)}×`;
    return {
      title: "Then it rewrites itself",
      text: [`It adjusts its own weights, the numbers inside it that decide what it writes, so that programs like those ${words[won.length]} come out more often. The best one is now about ${words[Math.round(Math.exp(won[0].shift))]} times as likely.`,
        "Each bar is one part of the model. The taller the bar, the more that part has changed."],
      next: "Let it keep going",
      draw: () => [
        h("ol", { class: "winners" }, won.map((row) => h("li", {}, packing(this.pictures.tries[row.i]), h("p", {}, h("b", {}, times(row)), " as likely as before")))),
        this.bars(),
      ],
      begin: () => {
        this.weights(0);
        this.timer = setTimeout(() => this.weights(1, true), 350);
      },
    };
  }

  repeat() {
    const { best, last, run } = this, all = run.list.reduce((sum, step) => sum + step.rollouts.length, 0);
    const undone = this.frames.find((frame) => frame.rollback)?.step;
    return {
      title: `It does that ${last} times`,
      text: [`Try, learn, try again. By step ${best.step} the score is up to ${num(best.score)}. It wrote ${all} programs in about ${words[Math.round(run.end.t / 60)]} minutes and never beat that.`,
        `More changing isn’t always better, either. By step ${undone} it was writing nearly the same program over and over, so a safety check undid its last rewrite.`],
      next: "So did it help?",
      draw: () => [
        h("figure", { class: "best" }, (this.picture = h("div")), (this.score = h("figcaption"))),
        this.bars(),
      ],
      begin: () => {
        const go = (n) => {
          this.moment(n, n > 0);
          if (n < last) this.timer = setTimeout(() => go(n + 1), n ? STEP_MS : 500);
        };
        if (calm.matches) this.moment(last); else go(0);
      },
    };
  }

  verdict() {
    const { rewire, frozen_rollouts: frozen } = this.study.arms;
    const lane = (name, arm, kind) => h("li", { class: kind, "--p": `${arm.best * 100}%` },
      h("p", {}, name, h("b", {}, share(arm.best))), h("div", { class: "lane" }, h("i")), h("small", {}, `${num(arm.minutes, 1)} minutes a run`));
    return {
      title: "Did rewriting itself help?",
      text: [`Not that I could tell. I gave the same model another puzzle, ${words[this.study.pairs.length]} times with rewriting and ${words[this.study.pairs.length]} times without. On average both got ${share(rewire.best)} of the way to the goal, and rewriting took twice as long.`,
        "So I can’t credit the rewriting for the score you just saw going up. Trying lots of programs may be all it took."],
      next: "Start over",
      draw: () => h("figure", { class: "verdict" }, h("figcaption", {}, "How far they got from the starting program to the goal"),
        h("ol", {}, lane("Rewriting itself", rewire, "learning"), lane("Left alone", frozen, "frozen"))),
    };
  }

  bars() {
    const host = h("div", { class: "screen", role: "img", "aria-label": "Bars showing how much each part of the model has changed" }, h("canvas"));
    this.stack = new Stack(host, { gutter: 40, onCursor: () => {} });
    return h("figure", { class: "bars" }, host, h("figcaption", {}, "How much each part of the model has changed"));
  }

  weights(n, animate = false) {
    const shown = this.frames.filter((frame) => frame.step <= n), frame = shown[shown.length - 1], past = shown[shown.length - 2];
    const lost = frame.rollback && past.values.some((value, i) => value > frame.values[i] + 1e-9);
    // One rewrite is small beside all of them, so the third scene gets a scale of its own.
    this.stack.show({ layers: this.run.layers, relative: this.run.relative, bands: this.run.bands(shown), values: frame.values, step: n, animate,
      undone: lost ? past.values : null, peak: this.at === 2 ? Math.max(...this.frames[1].values) * 1.15 : this.peak });
  }

  moment(n, animate = false) {
    const { run, last } = this, best = run.bestAt(n), key = best?.program_id || "start";
    this.weights(n, animate);
    if (this.picture.dataset.key !== key) {
      this.picture.dataset.key = key;
      put(this.picture, best ? packing(best.visual_payload.circles) : packing(this.pictures.start));
    }
    put(this.score, h("b", {}, num(best ? best.score : this.base)), n ? ` best score after step ${n} of ${last}` : " starting score");
  }
}

// --------------------------------------------------------------------------- the two studies

function pairs(box, study) {
  const arm = box.dataset.against, low = 0.4, high = 1.2, x = (value) => `${((value - low) / (high - low)) * 100}%`;
  const row = (name, one, link) => {
    const [a, b] = [one.rewire, one[arm]], ahead = a > b ? "learning" : "frozen";
    return h(link ? "a" : "div", { class: `row${link ? "" : " mean"}`, href: link, "aria-label": link && `${name}: rewriting ${share(a)}, left alone ${share(b)}. Open both runs` },
      h("span", {}, name), h("span", { class: "rail", "--from": x(Math.min(a, b)), "--to": x(Math.max(a, b)) }, h("i", { class: `gap ${ahead}` }), h("i", { class: "dot frozen", "--x": x(b) }), h("i", { class: "dot learning", "--x": x(a) })),
      h("b", {}, signed((a - b) * 100, 0)));
  };
  const mean = { rewire: study.arms.rewire.best, [arm]: study.arms[arm].best };
  put(box, h("figcaption", {}, h("span", {}, h("i", { class: "dot learning" }), "Rewriting"), h("span", {}, h("i", { class: "dot frozen" }), "Left alone"), h("span", {}, "Click a pair to see both runs")),
    [...study.pairs].sort((a, b) => b.rewire - b[arm] - (a.rewire - a[arm])).map((one) => row(`Pair ${one.seed}`, one, `runs.html#${one.run}`)),
    row("Average", mean),
    h("div", { class: "scale", "aria-hidden": "true" }, h("div", {}, [0.4, 0.6, 0.8, 1, 1.2].map((v) => h("span", { "--x": x(v) }, v === 1 ? "Goal" : share(v))))));
}

// -------------------------------------------------------------------------------- start

const source = document.querySelector('meta[name="source"]').content;
if (source) {
  $("run-it").hidden = $("run-link").hidden = false;
  put($("source"), h("a", { href: source }, "The code is on GitHub"), ". ");
  document.querySelector(".bar nav").append(h("a", { href: source }, "Code"));
  $("commands").prepend(h("span", {}, `git clone ${source}`), "\n", h("span", {}, `cd ${source.replace(/\/$|\.git$/g, "").split("/").pop()}`), "\n");
}
$("copy").hidden = !navigator.clipboard;
$("copy").addEventListener("click", async () => {
  await navigator.clipboard.writeText($("commands").textContent).then(() => put($("copy"), "Copied"), () => put($("copy"), "Copy failed"));
  setTimeout(() => put($("copy"), "Copy"), 1500);
});

const studies = get("data/studies.json").then((data) => data.studies);
studies.then((all) => document.querySelectorAll(".pairs").forEach((box) => pairs(box, all[Number(box.dataset.study)])), () => { /* the results are in the text and tables as well */ });
try {
  const [recording, pictures, all] = await Promise.all([get("data/recording.json"), get("data/pictures.json"), studies]);
  new Story(recording.events, pictures, all[0]);
} catch {
  $("notice").hidden = false;
  put($("notice"), "The demo didn’t load. Try reloading the page. If you’re looking at a copy on your own computer, open it through a web server.");
}
