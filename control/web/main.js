import { ALARMS, FAULTS, PARTS, STATES, clock, condition, headline, percent, shoppers, span } from "./shop.js";
import { Incidents, report, title } from "./incidents.js";
import { DRILLS } from "./drills.js";
import { connect } from "./source.js";
import { drawVisits, drawWait } from "./charts.js";

const $ = (selector) => document.querySelector(selector);
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

/** el("p", { class: "x" }, "text", child). Text is always text, never HTML. */
function el(tag, options = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(options)) {
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (value === true) node.setAttribute(key, "");
    else if (value !== false && value != null) node.setAttribute(key, value);
  }
  node.append(...children.filter((child) => child != null && child !== false));
  return node;
}

const saved = (key, otherwise) => { try { return JSON.parse(localStorage.getItem(key)) ?? otherwise; } catch { return otherwise; } };
const save = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private window: reports last until the page closes */ } };

let frame = null, chosen = "payment", machine = null, shop = null;
const history = [];
let recent = []; // the visits of the last few seconds
const incidents = new Incidents(saved("break-it.incidents", []));

// Orders to the shop

async function send(order) {
  try { await shop.send(order); }
  catch (problem) { toast(`That didn't work: ${problem.message}. Try again in a moment.`); }
}
const inView = (node) => { const box = node.getBoundingClientRect(); return box.top < innerHeight * 0.7 && box.bottom > innerHeight * 0.3; };
let toastTimer;
function toast(text) {
  $("#toast").textContent = text;
  $("#toast").classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("#toast").classList.remove("on"), 4500);
}

// The desk

function choose(name) {
  chosen = name;
  if (machine) machine.chosen = name;
  drawDesk(true);
  drawLabels();
  if (matchMedia("(max-width: 56rem)").matches) $("#desk").scrollIntoView({ behavior: still ? "auto" : "smooth" });
}

let deskShape = "";
function drawDesk(fresh) {
  if (!frame) return;
  const part = PARTS[chosen], state = condition(frame, chosen), data = frame.services[chosen], fault = frame.faults[chosen]?.kind;
  const effect = frame.protected ? part.without : part.bare;
  const copies = data?.copies, up = copies?.filter((copy) => copy.up).length;
  // Buttons are rebuilt only when something about them changed, so that a press never gets lost.
  const shape = [chosen, state, fault, frame.protected].join();
  if (fresh || shape !== deskShape) {
    deskShape = shape;
    const focus = document.activeElement?.dataset?.press;
    const press = (key, label, action, on) => el("button", { class: "key-cap", type: "button", "data-press": key, disabled: key === "crash" && up === 0, "aria-pressed": on == null ? null : String(on), onclick: action }, label);
    const keys = el("div", { class: "keys" });
    if (part.kind === "service") keys.append(press("crash", "Crash a copy", () => send({ do: "crash", service: chosen }).then(() => toast(`One copy of ${part.name} just crashed.`))));
    for (const [kind, words] of Object.entries(FAULTS)) {
      if (kind === "errors" && part.kind === "store") continue;
      const on = fault === kind;
      keys.append(press(kind, on ? "Fix it" : words.button, () => send(on ? { do: "fix", service: chosen } : { do: "break", service: chosen, fault: kind }).then(() => { if (!inView($(".view"))) setTimeout(() => toast(headline(frame).text), 3000); }), on));
    }
    $("#part").replaceChildren(
      el("p", { class: `state ${state}` }, STATES[state]),
      el("h2", {}, part.name), el("p", { class: "does" }, part.does), el("dl", { class: "gauges" }), keys, el("p", { class: "without" }, fault ? `${FAULTS[fault].tells} ${effect}` : `If it breaks: ${effect[0].toLowerCase()}${effect.slice(1)}`));
    if (focus) $(`[data-press="${focus}"]`)?.focus();
  }
  const gauge = (name, value) => el("div", {}, el("dt", {}, name), el("dd", {}, value));
  const links = Object.entries(frame.links).filter(([link]) => link.endsWith(`>${chosen}`)).map(([, link]) => link);
  const asked = part.kind === "store" ? links.reduce((sum, link) => sum + link.rate - link.skipped, 0) : data?.rate || 0;
  const bad = part.kind === "store" ? links.reduce((sum, link) => sum + link.bad, 0) : data?.bad || 0;
  $("#part .gauges").replaceChildren(
    gauge("Requests a second", Math.round(asked)), gauge("Failed", asked > 0.2 ? percent(Math.min(1, bad / asked)) : "0%"),
    copies ? gauge("Copies", up === copies.length ? up : `${up} of ${copies.length}`) : "");
}

function drawLabels() {
  const box = $("#labels");
  if (!box.children.length) for (const [name, part] of Object.entries(PARTS)) box.append(el("button", { type: "button", "data-part": name, onclick: () => choose(name) }, part.name, " ", el("span")));
  if (!frame) return;
  for (const button of box.children) {
    const name = button.dataset.part, state = condition(frame, name);
    button.className = `${state} ${name === chosen ? "chosen" : ""}`;
    button.querySelector("span").textContent = state === "working" ? "" : state === "crashed" ? "crashed" : STATES[state].toLowerCase();
  }
}
function placeLabels() {
  const spots = machine.labels();
  for (const button of $("#labels").children) {
    const [x, y] = spots[button.dataset.part];
    button.style.transform = `translate(${x}px,${y}px) translate(-50%,-10%)`;
  }
}

// Alarms

let ringing = new Set();
function drawAlarms() {
  const box = $("#alarms");
  if (!box.children.length) for (const [name, alarm] of Object.entries(ALARMS)) box.append(el("li", { "data-alarm": name, title: alarm.tells }, alarm.name));
  for (const item of box.children) {
    const name = item.dataset.alarm, on = frame.alarms.includes(name);
    item.className = on ? `on ${ALARMS[name].urgent ? "urgent" : ""} ${ringing.has(name) ? item.classList.contains("new") ? "new" : "" : "new"}` : "";
    item.setAttribute("aria-label", `${ALARMS[name].name}: ${on ? "on" : "off"}`);
  }
  ringing = new Set(frame.alarms);
}

// What a shopper sees

const UMBRELLAS = [["Belair", "#c8452f", 39], ["Grund", "#1f5c57", 45], ["Kirchberg", "#e0a526", 52], ["Pfaffenthal", "#3c4f9c", 34]];
let phoneShape = "";
function drawPhone() {
  // Judged over a few seconds: one second holds only three or four checkouts.
  const mainly = (kind) => {
    const sum = (key) => recent.reduce((total, one) => total + (one[kind]?.[key] || 0), 0), failed = sum("failed"), standIn = sum("stand_in"), all = sum("ok") + standIn + failed;
    return !all ? "none" : failed / all > 0.6 ? "failed" : failed / all > 0.04 ? "shaky" : standIn / all > 0.3 ? "stand_in" : "ok";
  };
  const browse = mainly("browse"), noList = condition(frame, "catalog") !== "working" || condition(frame, "database") !== "working";
  const shape = [browse, noList, browse === "failed" && frame.wait > 4].join();
  if (shape !== phoneShape) {
    phoneShape = shape;
    const bar = el("p", { class: "bar" }, "Parapluie"), phone = $("#phone");
    if (browse === "failed" && frame.wait > 4) phone.replaceChildren(bar, el("div", { class: "full" }, el("span", { class: "spinner" }), "Still loading"));
    else if (browse === "failed") phone.replaceChildren(bar, el("div", { class: "full" }, el("b", {}, "Something went wrong"), "Please come back later."));
    else {
      const list = el("ul");
      for (const [name, colour, price] of UMBRELLAS) {
        const item = el("li", {}, name, el("small", {}, `€${price}`));
        item.insertAdjacentHTML("afterbegin", `<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M2 17a14 14 0 0 1 28 0l-4.700-2-4.600 2-4.700-2-4.700 2-4.600-2z" fill="${colour}"/><path d="M16 3v23a3 3 0 0 0 6 0" fill="none" stroke="#17382f" stroke-width="1.800" stroke-linecap="round"/></svg>`);
        list.append(item);
      }
      phone.replaceChildren(bar, ...(browse === "stand_in" ? [el("p", { class: "note" }, noList ? "Showing the last product list we saw." : "We can't check the stock right now.")] : []), list);
    }
  }
  const words = {
    browse: ["Browsing", { ok: "Works", stand_in: noList ? "Works from a saved copy" : "Works without stock numbers", shaky: "Fails sometimes", failed: "Error", none: "Nobody right now" }],
    basket: ["Filling a basket", { ok: "Works", stand_in: "Kept on their device", shaky: "Fails sometimes", failed: "Error", none: "Nobody right now" }],
    checkout: ["Checking out", { ok: "Paid", stand_in: "Accepted, charged later", shaky: "Fails sometimes", failed: "Error", none: "Nobody right now" }],
  };
  $("#kinds").replaceChildren(...Object.entries(words).map(([kind, [name, says]]) => el("div", {}, el("dt", {}, name), el("dd", { class: mainly(kind) }, says[mainly(kind)]))));
}

function drawBooks() {
  const { orders, budget } = frame, allowed = budget.visits * 0.01, left = allowed ? Math.max(0, 1 - budget.failed / allowed) : 1;
  const row = (name, value) => el("div", {}, el("dt", {}, name), el("dd", {}, value.toLocaleString("en")));
  $("#books").replaceChildren(
    el("div", { class: "budget" }, el("dt", {}, `of the error budget left. 1 visit in 100 may fail, counted over 10 minutes. ${Math.round(budget.failed)} did.`),
      el("dd", {}, percent(left), el("div", { class: `meter ${left === 0 ? "gone" : left < 0.4 ? "low" : ""}`, style: "margin-top:.6rem" }, el("i", { style: `width:${left * 100}%` })))),
    row("orders paid", orders.paid), row("orders waiting for payment", orders.waiting), row("mails waiting", orders.mails), row("double charges prevented", orders.repeats));
}

// Drills

const results = saved("break-it.drills", {});
let drill = DRILLS[0], picked = null, run = null;
function drawDrills() {
  const inside = $(".drills").contains(document.activeElement);
  $("#drill-list").replaceChildren(...DRILLS.map((one) => el("li", {}, el("button", {
    type: "button", class: results[one.id] == null ? "" : results[one.id] ? "right" : "wrong", "aria-current": String(one === drill), disabled: Boolean(run),
    onclick: () => { drill = one; picked = null; drawDrills(); },
  }, el("span", { class: "mark", "aria-hidden": "true" }, results[one.id] == null ? "" : results[one.id] ? "✓" : "!"), one.title))));
  const box = $("#drill"), done = picked != null && !run;
  const choice = (text, i) => el("button", { type: "button", class: `choice ${done && i === drill.answer ? "correct" : ""} ${i === picked ? (done && i !== drill.answer ? "missed" : "picked") : ""}`, disabled: picked != null, onclick: () => start(i) }, text);
  box.replaceChildren(el("h3", { tabindex: "-1" }, drill.ask), el("div", { class: "choices" }, ...drill.choices.map(choice)));
  if (picked == null) box.append(el("p", { class: "why" }, "Pick your guess, and it breaks."));
  if (run) box.append(el("div", { class: "running" }, el("div", { class: "timer" }, el("i")), el("span", { id: "run-text" }, "")),
    el("div", { class: "go" }, el("button", { class: "outline", type: "button", onclick: () => stop(true) }, "Stop and fix it"), el("button", { class: "outline", type: "button", onclick: () => $(".room").scrollIntoView({ behavior: still ? "auto" : "smooth" }) }, "Watch the machine")));
  if (done) {
    const next = DRILLS[(DRILLS.indexOf(drill) + 1) % DRILLS.length], seen = drill.seen;
    box.append(el("p", { class: "why" }, el("b", {}, picked === drill.answer ? "Right. " : "Not this time. "), drill.why),
      seen && el("p", { class: "why" }, `What you just saw: ${seen.failed} of ${seen.all} visits failed, and ${seen.stand_in} got a stand-in.`),
      el("p", { class: "why" }, `The words for it: ${drill.learn}.`),
      el("div", { class: "go" }, el("button", { class: "solid", type: "button", onclick: () => { drill = next; picked = null; drawDrills(); } }, "Next drill"), el("button", { class: "outline", type: "button", onclick: () => { picked = null; drawDrills(); } }, "Do it again")));
  }
  if (inside) box.querySelector("h3").focus({ preventScroll: true }); // keep the keyboard where the person was
}
async function start(i) {
  picked = i;
  run = { began: null, failed: 0, stand_in: 0, all: 0, total: frame.failed_total };
  drawDrills();
  const order = drill.order;
  chosen = order.service; if (machine) machine.chosen = chosen;
  await send({ do: "fix-all" });
  await send({ do: "protect", on: drill.protected });
  await send(order);
  $(".room").scrollIntoView({ behavior: still ? "auto" : "smooth" });
}
function stepDrill(passed) {
  if (!run) return;
  run.began ??= frame.time;
  const seen = shoppers(frame), gone = frame.time - run.began;
  run.all += seen.all * passed; run.stand_in += seen.stand_in * passed;
  const bar = $("#drill .timer i"); if (bar) bar.style.width = `${Math.min(100, (gone / drill.seconds) * 100)}%`;
  const text = $("#run-text"); if (text) text.textContent = `${Math.max(0, Math.round(drill.seconds - gone))} seconds left`;
  if (gone >= drill.seconds) stop(false);
}
function stop(early) {
  if (!run) return;
  drill.seen = early ? null : { all: Math.round(run.all), stand_in: Math.round(run.stand_in), failed: Math.min(Math.round(run.all), Math.max(0, Math.round(frame.failed_total - run.total))) };
  run = null;
  send({ do: "fix-all" }).then(() => send({ do: "protect", on: true }));
  if (early) picked = null;
  else { results[drill.id] = picked === drill.answer; save("break-it.drills", results); if (!inView($("#drill"))) toast(picked === drill.answer ? "You guessed right. The answer is under Drills." : "Drill over. The answer is under Drills."); }
  drawDrills();
}

// Reports

function drawIncidents() {
  const box = $("#incidents");
  const all = [...(incidents.now ? [incidents.now] : []), ...incidents.past];
  if (!all.length) return box.replaceChildren(el("p", { class: "empty" }, "Nothing has broken yet. Press Crash a copy at the top to write the first report."));
  // A report keeps its element while it changes, so that it stays open and a click never misses.
  const old = new Map([...box.children].map((node) => [node.dataset.id, node]));
  const nodes = all.map((one) => {
    const live = one === incidents.now, end = one.end ?? frame.time, node = old.get(String(one.id)) || el("details", { "data-id": one.id }, el("summary"), el("div", { class: "body" }));
    if (!live && node.className === "report done") return node;
    node.className = `report ${live ? "live" : "done"}`;
    node.firstChild.replaceChildren(el("b", {}, title(one)), el("span", {}, live ? `Running for ${span(end - one.start)}` : `Lasted ${span(end - one.start)}`), el("span", {}, `${one.failed} ${one.failed === 1 ? "error" : "errors"}`), el("span", {}, one.protected ? "Protected" : "Unprotected"));
    node.lastChild.replaceChildren(
      el("ol", { class: "timeline" }, ...one.events.map((event) => el("li", { class: event.kind }, el("time", {}, clock(event.time)), el("span", {}, event.text)))),
      live ? "" : el("div", { class: "go" }, el("button", { class: "outline", type: "button", onclick: () => copy(one) }, "Copy report"), frame.mode === "live" && el("button", { class: "outline", type: "button", onclick: () => download(one) }, "Download")));
    return node;
  });
  if (nodes.length !== box.children.length || nodes.some((node, i) => node !== box.children[i])) box.replaceChildren(...nodes);
}
function copy(one) {
  navigator.clipboard.writeText(report(one, { clock, span })).then(() => toast("Report copied. Paste it anywhere."), () => toast("Your browser didn't allow copying."));
}
function download(one) {
  const link = el("a", { href: URL.createObjectURL(new Blob([report(one, { clock, span })], { type: "text/markdown" })), download: `incident-${new Date(one.start * 1000).toISOString().slice(0, 16).replace(/[:T]/g, "-")}.md` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// Every second

function show(next, past = []) {
  const last = frame;
  frame = next;
  recent = [...recent, frame.visits].slice(-4);
  for (const one of [...past, frame]) history.push({ time: one.time, ...shoppers(one), wait: one.wait });
  while (history.length && history[0].time < frame.time - 120) history.shift();
  const said = headline(frame).text;
  if ($("#headline").textContent !== said) $("#headline").textContent = said;
  if (!last) {
    $("#source").textContent = frame.mode === "live" ? `Live from ${frame.platform}. These are real services.` : "Demo. The shop is simulated in your browser, so break anything you like.";
    $("#open-shop").hidden = frame.mode !== "live";
    $("#open-shop").href = location.hostname.endsWith(".app.github.dev") ? location.origin.replace("-8000.", "-8080.") : `http://${location.hostname}:8080`;
    $("#about").textContent = frame.mode === "live"
      ? "The shoppers, the bank and the mails are pretend. The services, the crashes and the recovery are real, and the numbers come from Prometheus."
      : "This demo follows the same rules as the real shop: the same timeouts, breakers and stand-ins. The real one runs all nine parts on Kubernetes and measures them with Prometheus.";
  }
  if (document.activeElement !== $("#protect") || $("#protect").checked === frame.protected) $("#protect").checked = frame.protected;
  $("#rush").checked = frame.rush;
  machine?.show(frame);
  drawDesk(); drawLabels(); drawAlarms(); drawPhone(); drawBooks();
  drawVisits($("#chart-visits"), history); drawWait($("#chart-wait"), history);
  stepDrill(last ? Math.min(3, frame.time - last.time) : 0);
  const had = incidents.now, ended = incidents.see(frame);
  if (ended) save("break-it.incidents", incidents.past);
  if (had || incidents.now || !last) drawIncidents();
}

$("#protect").addEventListener("change", (event) => send({ do: "protect", on: event.target.checked }));
$("#rush").addEventListener("change", (event) => send({ do: "rush", on: event.target.checked }));
$("#fix-all").addEventListener("click", () => send({ do: "fix-all" }).then(() => toast("Everything is fixed. Watch it catch up.")));

drawLabels();
try {
  const { Machine } = await import("./scene.js");
  machine = new Machine($("#machine"), { pick: choose, still });
  machine.chosen = chosen;
  machine.resize();
  new ResizeObserver(() => { machine.resize(); placeLabels(); }).observe($("#machine"));
  machine.renderer.setAnimationLoop((now) => { if (scrollY < $(".room").offsetHeight) { machine.draw(now); placeLabels(); } });
} catch (problem) {
  console.warn("No 3D here:", problem);
  document.body.classList.add("flat");
}
shop = connect(show);
drawDrills();
if (new URLSearchParams(location.search).has("debug")) window.room = { machine, shop, show };
