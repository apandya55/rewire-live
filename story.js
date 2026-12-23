// Says in plain words what one step of a run did. Every number comes from the run's own log.
import { num } from "./shared/dom.js";

export const many = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** A change in log-probability as "16 times" or "2.4 times". */
export const fold = (nats) => `${num(Math.exp(nats), Math.exp(nats) >= 5 ? 0 : 1)} times`;

const LIMIT = /ran longer than ([\d.]+) s/;
const STAY = "With nothing to learn from, the weights stayed as they were.";

/** Why the safety check stepped in, from the reason it logged (see guard.py). */
function trouble(reason) {
  if (reason.startsWith("entropy")) return "Its programs had become almost identical";
  if (reason.startsWith("KL")) return "The model had moved too far from the original";
  return `Its answers were getting worse (${reason})`;
}

/** The marks for a step's programs, in the order they were scored: rewarded, worked or failed. */
export function tries(run, n) {
  const learned = run.steps.get(n)?.update?.accepted;
  return run.gains(n).map(({ roll, rewarded }) => (!roll.passed ? "failed" : rewarded && learned ? "rewarded" : "worked"));
}

export function title(run, frames, n) {
  const shown = frames.filter((frame) => frame.step <= n), kept = run.bands(shown).length, moved = run.moved(shown[shown.length - 1]);
  if (!kept) return n ? "Its weights are still the original ones" : "The model as downloaded";
  if (moved == null) return `After ${many(kept, "rewrite")}`; // the run did not record how large its weights are
  return `After ${many(kept, "rewrite")}, its weights have moved ${num(moved, moved < 0.1 ? 2 : 1)}%`;
}

export function tell(run, frames, n) {
  if (!n) return "These are its 28 blocks of weights, side by side. Nothing has changed yet.";
  const step = run.steps.get(n), rows = run.gains(n), won = rows.filter((row) => row.rewarded);
  const guard = step.guards.find((one) => one.action === "rollback");
  if (guard) {
    const kept = (at) => run.bands(frames.filter((frame) => frame.step <= at)).length;
    const back = guard.restored_step ? `step ${guard.restored_step}` : "the original";
    if (kept(n) < kept(n - 1)) return `${trouble(guard.reason)}. A safety check took that as a warning, undid the last rewrite and went back to ${back}.`;
    return `The safety check stepped in again. The weights were already those of ${back}, so nothing was lost.`;
  }
  if (step.guards.length) return "The safety check turned rewriting off. The search goes on with the weights as they are.";
  if (step.update?.accepted) {
    const best = Math.max(...won.map((row) => row.shift));
    if (best > 0) return `The rewrite made ${won.length > 1 ? "one of the rewarded programs" : "the rewarded program"} ${fold(best)} as likely to be written again.`;
    if (Math.max(...won.map((row) => row.roll.advantage)) > 0.1) return "This rewrite did not make the rewarded programs any more likely.";
    return "The best of them improved by a hair, which earns almost no reward. The rewrite had little effect on what the model writes.";
  }
  if (step.update) return "The change would have been too large, so it was thrown away.";
  if (rows.some((row) => row.roll.passed)) return `None of them beat the program it started from. ${STAY}`;
  const slow = rows.map((row) => LIMIT.exec(row.roll.feedback || "")).filter(Boolean);
  return `None of them worked${slow.length ? `, and ${slow.length} ran past the ${slow[0][1]}-second limit` : ""}. ${STAY}`;
}

/** What the likelihood bars of the step show, in a sentence or two. */
export function favoured(run, n) {
  const rows = run.gains(n).filter((row) => row.shift != null), won = rows.filter((row) => row.rewarded), rest = rows.filter((row) => !row.rewarded);
  const rose = won.filter((row) => row.shift > 0), top = Math.max(...won.map((row) => row.shift)), fell = rest.filter((row) => row.shift < 0).length;
  const some = rose.length === won.length ? (won.length === 1 ? "It" : won.length === 2 ? "Both" : `All ${won.length}`) : rose.length ? `${rose.length} of them` : "Neither";
  const lead = rose.length ? `${some} became more likely${rose.length > 1 ? ", one of them" : ","} ${fold(top)} as likely as before.` : "The reward was too small to make them any more likely.";
  return `In step ${n}, ${many(won.length, "program")} ${won.length === 1 ? "was" : "were"} rewarded. ${lead} ${fell} of the other ${rest.length} became less likely.`;
}
