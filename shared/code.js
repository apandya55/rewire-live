// Programs as text: keywords and comments picked out, and what changed between two versions.
import { h } from "./dom.js";
import { diff } from "./model.js";

const TEXT = String.raw`"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'`;
const KEYS = String.raw`\b(?:def|return|for|while|if|elif|else|in|import|from|class|lambda|and|or|not|function|const|let|var|new)\b`;
const grammar = (comment) => new RegExp(`(${comment}|"""[\\s\\S]*?""")|${TEXT}|(${KEYS})`, "g");
const GRAMMARS = { python: grammar("#.*"), javascript: grammar(String.raw`\/\/.*`) };

export function ink(code, language) {
  const out = [];
  let end = 0;
  for (const match of code.matchAll(GRAMMARS[language] || GRAMMARS.python)) {
    if (!match[1] && !match[2]) continue;
    out.push(code.slice(end, match.index), h("span", { class: match[1] ? "com" : "key" }, match[0]));
    end = match.index + match[0].length;
  }
  return [...out, code.slice(end)];
}

/** The changed lines, with `around` lines of context and a note for each stretch left out. */
export function changes(before, after, around = 3) {
  const rows = diff(before, after), out = [], near = rows.map(() => false);
  rows.forEach(([kind], i) => { if (kind !== "same") for (let k = i - around; k <= i + around; k++) near[k] = true; });
  for (let i = 0, hidden = 0; i <= rows.length; i++) {
    if (i < rows.length && !near[i]) { hidden++; continue; }
    if (hidden) out.push(h("span", { class: "gap" }, `  ${hidden} unchanged line${hidden > 1 ? "s" : ""}`));
    hidden = 0;
    if (i < rows.length) out.push(h("span", { class: rows[i][0] }, `${{ same: " ", add: "+", del: "−" }[rows[i][0]]} ${rows[i][1]}`));
  }
  return out;
}
