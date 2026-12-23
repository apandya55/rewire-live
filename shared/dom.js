// Small helpers. Text always goes in as text nodes: run files hold model output.
const SVG = "http://www.w3.org/2000/svg";

function fill(node, props, children) {
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key.startsWith("--")) node.style.setProperty(key, value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat(3).filter((child) => child != null && child !== false));
  return node;
}
export const h = (tag, props, ...children) => fill(document.createElement(tag), props, children);
export const s = (tag, props, ...children) => fill(document.createElementNS(SVG, tag), props, children);

export function put(node, ...children) {
  node.replaceChildren(...children.flat(3).filter((child) => child != null && child !== false));
  return node;
}

const formats = new Map();
export function num(value, digits = 3) {
  if (value == null || !Number.isFinite(value)) return "none";
  if (!formats.has(digits)) {
    formats.set(digits, new Intl.NumberFormat("en", { minimumFractionDigits: digits, maximumFractionDigits: digits }));
  }
  return formats.get(digits).format(Math.abs(value) < 0.5 * 10 ** -digits ? 0 : value).replace("-", "−");
}
export const signed = (value, digits = 3) => (value > 0 ? "+" : "") + num(value, digits);
export const rate = (value) => (value ? value.toExponential(1).replace("e-", "e−") : "0");
export const clock = (seconds) => {
  const whole = Math.max(0, Math.round(seconds || 0));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

/** Round step of 1, 2 or 5 times a power of ten, at least `raw`. */
export function nice(raw) {
  if (!(raw > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].find((m) => m * power >= raw * 0.9999) * power;
}
export const digitsFor = (step) => Math.max(0, Math.min(6, -Math.floor(Math.log10(step) + 1e-9)));

/** Pointer, arrow keys, Home and End move one cursor along `count()` items. */
export function cursor(node, { count, nearest, show, pick, down }) {
  const [ahead, back] = down ? ["ArrowDown", "ArrowUp"] : ["ArrowRight", "ArrowLeft"];
  let at = -1;
  const move = (index) => { at = index; show(index); };
  node.addEventListener("pointermove", (event) => {
    const box = node.getBoundingClientRect();
    move(nearest(event.clientX - box.left, event.clientY - box.top));
  });
  node.addEventListener("pointerleave", () => { if (document.activeElement !== node) move(-1); });
  node.addEventListener("blur", () => move(-1));
  node.addEventListener("click", () => { if (pick && at >= 0) pick(at); });
  node.addEventListener("keydown", (event) => {
    const last = count() - 1;
    const next = { [ahead]: at + 1, [back]: at < 0 ? last : at - 1, PageDown: at + 10, PageUp: at - 10, Home: 0, End: last }[event.key];
    if (event.key === "Enter" && pick && at >= 0) pick(at);
    if (next === undefined || last < 0) return;
    event.preventDefault();
    move(Math.max(0, Math.min(last, next)));
  });
}
