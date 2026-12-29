// Two small charts, drawn as SVG once a second.
const NS = "http://www.w3.org/2000/svg", WINDOW = 120;
const KEYS = [["ok", "Served", "var(--ok)"], ["stand_in", "Stand-in", "var(--warn)"], ["failed", "Error", "var(--bad)"]];
const pointer = new WeakMap();

function svg(tag, options, text) {
  const node = document.createElementNS(NS, tag);
  for (const key in options) node.setAttribute(key, options[key]);
  if (text != null) node.textContent = text;
  return node;
}
const nice = (top) => [1, 2, 5, 10, 20, 30, 40, 60, 80, 120, 160, 240, 320, 400, 600, 1000].find((step) => step >= top) || top;

function frame(figure, history, top, unit) {
  const plot = figure.querySelector(".plot"), { clientWidth: w, clientHeight: h } = plot, left = 34, bottom = 22;
  if (!pointer.has(plot)) {
    pointer.set(plot, { x: null });
    plot.tabIndex = 0;
    plot.setAttribute("role", "img");
    const move = (event) => { pointer.get(plot).x = event.clientX - plot.getBoundingClientRect().left; plot.redraw?.(); };
    plot.addEventListener("pointermove", move);
    plot.addEventListener("pointerdown", move);
    plot.addEventListener("pointerleave", () => { pointer.get(plot).x = null; plot.redraw?.(); });
    plot.addEventListener("keydown", (event) => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (!step) return;
      event.preventDefault();
      pointer.get(plot).x = Math.min(plot.clientWidth, Math.max(34, (pointer.get(plot).x ?? plot.clientWidth) + step * ((plot.clientWidth - 34) / WINDOW)));
      plot.redraw();
    });
    plot.addEventListener("blur", () => { pointer.get(plot).x = null; plot.redraw?.(); });
  }
  const end = history.at(-1).time, root = svg("svg", { "aria-hidden": "true" });
  const x = (time) => left + (w - left) * (1 - (end - time) / WINDOW), y = (value) => (h - bottom) * (1 - Math.min(value, top) / top) + 1;
  for (const part of [0, 0.5, 1]) root.append(svg("line", { class: "grid", x1: left, x2: w, y1: y(top * part), y2: y(top * part) }), svg("text", { x: left - 8, y: y(top * part) + (part === 1 ? 11 : 4), "text-anchor": "end" }, +(top * part).toFixed(1) + unit));
  root.append(svg("text", { x: left, y: h - 2 }, "2 min ago"), svg("text", { x: w, y: h - 2, "text-anchor": "end" }, "now"));
  return { plot, root, x, y, w, h, bottom };
}

function finish({ plot, root, x, y, w, h, bottom }, history, tell) {
  const tip = document.createElement("div"), at = pointer.get(plot).x;
  let near = null;
  if (at != null) near = history.reduce((best, one) => (Math.abs(x(one.time) - at) < Math.abs(x(best.time) - at) ? one : best));
  if (near) {
    const px = x(near.time);
    root.append(svg("line", { class: "cross", x1: px, x2: px, y1: 0, y2: h - bottom }));
    tip.className = "tip";
    for (const line of tell(near)) { const row = document.createElement("div"); row.textContent = line; tip.append(row); }
    tip.style[px > w / 2 ? "right" : "left"] = `${(px > w / 2 ? w - px : px) + 10}px`;
  }
  plot.replaceChildren(root, ...(near ? [tip] : []));
}
const ago = (time, history) => { const s = Math.round(history.at(-1).time - time); return s ? `${s} s ago` : "Now"; };

export function drawVisits(figure, history) {
  const now = history.at(-1), top = nice(Math.max(...history.map((one) => one.all), 10) * 1.05), room = frame(figure, history, top, "");
  let floor = history.map(() => 0);
  for (const [key, , color] of KEYS) {
    const roof = history.map((one, i) => floor[i] + one[key]);
    const up = roof.map((value, i) => `${room.x(history[i].time).toFixed(1)},${room.y(value).toFixed(1)}`), down = floor.map((value, i) => `${room.x(history[i].time).toFixed(1)},${room.y(value).toFixed(1)}`).reverse();
    room.root.append(svg("polygon", { points: [...up, ...down].join(" "), fill: color }));
    floor = roof;
  }
  finish(room, history, (one) => [ago(one.time, history), ...KEYS.map(([key, name]) => `${Math.round(one[key])} ${name.toLowerCase()}`)]);
  room.plot.redraw = () => drawVisits(figure, history);
  room.plot.setAttribute("aria-label", KEYS.map(([key, name]) => `${name}: ${Math.round(now[key])} a second`).join(", "));
  figure.querySelector(".legend").replaceChildren(...KEYS.map(([key, name, color]) => {
    const item = document.createElement("div"), number = document.createElement("b"), mark = document.createElement("i");
    number.textContent = Math.round(now[key]); mark.style.setProperty("--c", color);
    item.append(number, mark, name);
    return item;
  }));
}

const seconds = (value) => (value < 1 ? `${Math.round(value * 1000)} ms` : `${value.toFixed(1)} s`);
export function drawWait(figure, history) {
  const now = history.at(-1), top = nice(Math.max(...history.map((one) => one.wait), 0.8)), room = frame(figure, history, top, " s");
  const line = history.map((one) => `${room.x(one.time).toFixed(1)},${room.y(one.wait).toFixed(1)}`).join(" ");
  room.root.append(svg("polyline", { points: line, fill: "none", stroke: "var(--ink)", "stroke-width": 2.5, "stroke-linejoin": "round" }));
  if (top > 1.5) room.root.append(svg("line", { x1: 34, x2: room.w, y1: room.y(1.5), y2: room.y(1.5), stroke: "var(--bad)", "stroke-width": 1.5, "stroke-dasharray": "5 5" }), svg("text", { x: 40, y: room.y(1.5) - 6 }, "Alarm at 1.5 s"));
  finish(room, history, (one) => [ago(one.time, history), seconds(one.wait)]);
  room.plot.redraw = () => drawWait(figure, history);
  room.plot.setAttribute("aria-label", `Now ${seconds(now.wait)}`);
  const number = document.createElement("b");
  number.textContent = seconds(now.wait);
  figure.querySelector(".legend").replaceChildren(number);
}
