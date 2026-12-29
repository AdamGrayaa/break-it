// A model of the shop that runs in the browser, for the demo without a server.
// It follows the same rules as the real services (see shop/service.py): the same
// timeouts, breakers, stand-ins and number of slots. The drills are tested against both.
import { PARTS, SERVICES, shoppers } from "./shop.js";

const SLOTS = 12, SLOW = 8, GIVE_UP = 5, PATIENCE = 30, RATE = 24, RUSH = 8;
const KINDS = { browse: 0.6, basket: 0.25, checkout: 0.15 };
const WORK = { web: 0.011, catalog: 0.003, basket: 0.002, stock: 0.004, orders: 0.012, payment: 0.065, mail: 0.012, database: 0.002, redis: 0.001 };
const COMES_BACK_AFTER = 5;

export class Shop {
  constructor(random = Math.random, start = Date.now() / 1000) {
    Object.assign(this, { random, time: start, protected: true, rush: false, faults: {}, breakers: {}, history: [], failedTotal: 0, paid: 0, waiting: [], mails: 0, repeats: 0, saved: false, alarmsSince: {}, rushFor: 0 });
    this.copies = Object.fromEntries(SERVICES.map((name) => [name, [this.copy(start - 900), this.copy(start - 840)]]));
    this.load = Object.fromEntries(Object.keys(PARTS).map((name) => [name, { work: 0, line: 0 }]));
  }

  copy(born) { return { id: Math.floor(this.random() * 1e6).toString(36).padStart(4, "0").slice(-4), born, backAt: null }; }

  command(order) {
    const { do: what, service } = order;
    if (what === "break") this.faults[service] = { kind: order.fault, since: this.time };
    if (what === "fix") delete this.faults[service];
    if (what === "fix-all") { this.faults = {}; this.rush = false; }
    if (what === "rush") this.rush = order.on;
    if (what === "protect") { this.protected = order.on; this.breakers = {}; }
    if (what === "crash") {
      const copy = this.copies[service].find((one) => !one.backAt);
      if (copy) copy.backAt = this.time + COMES_BACK_AFTER;
    }
  }

  up(name) { return this.copies[name]?.filter((copy) => !copy.backAt).length ?? 1; }

  // One call from one part to another. Answers { ok, time }.
  call(from, to, limit = 1, inner = null) {
    const key = `${from}>${to}`;
    const link = (this.links[key] ??= { rate: 0, bad: 0, skipped: 0, open: false });
    const breaker = (this.breakers[key] ??= { recent: [], opened: null });
    link.rate++;
    if (this.protected && breaker.opened !== null) {
      if (this.moment - breaker.opened < 4) { link.skipped++; return { ok: false, time: 0 }; }
    }
    const patience = this.protected ? limit : PATIENCE;
    const answer = this.answer(to, inner);
    let ok = answer.ok, time = answer.time;
    if (time > patience) { ok = false; time = patience; }
    if (!ok) link.bad++;
    if (this.protected) {
      if (breaker.opened !== null) {
        breaker.opened = ok ? null : this.moment;
        breaker.recent = [];
      } else {
        breaker.recent.push(ok);
        if (breaker.recent.length > 20) breaker.recent.shift();
        const bad = breaker.recent.filter((one) => !one).length;
        if (breaker.recent.length >= 8 && bad * 2 >= breaker.recent.length) breaker.opened = this.moment;
      }
    }
    return { ok, time };
  }

  // What happens inside a part when it is asked something.
  answer(name, inner) {
    const fault = this.faults[name]?.kind, load = this.load[name], part = (this.parts[name] ??= { rate: 0, bad: 0, times: [] });
    part.rate++;
    const store = PARTS[name].kind === "store";
    // A copy that has just crashed still gets a few calls before the others notice.
    const fresh = this.copies[name]?.some((copy) => copy.backAt && copy.backAt - this.time >= COMES_BACK_AFTER - 1);
    if (fault === "down" || !this.up(name) || (fresh && this.random() < 0.35)) { part.bad++; return { ok: false, time: 0.002 }; }
    const slots = store ? Infinity : SLOTS * this.up(name);
    const wait = load.line / slots;
    if (this.protected && wait > 0.25 && this.random() < load.shed) { part.bad++; return { ok: false, time: 0.002 }; }
    let time = WORK[name] * (0.6 + this.random() * 0.9), ok = true;
    if (fault === "slow") time += SLOW;
    if (fault === "errors" && this.random() < 0.5) ok = false;
    else if (inner) { const rest = inner(); time += rest.time; ok = rest.ok; }
    load.work += time;
    if (!ok) part.bad++;
    part.times.push(time + wait);
    return { ok, time: time + wait };
  }

  // The paths of the three kinds of visits, as in shop/web.py and shop/orders.py.
  visit(kind) {
    let standIn = false;
    const db = (from, limit = 1) => () => this.call(from, "database", limit);
    const page = this.answer("web", () => {
      if (kind === "browse") {
        const list = this.call("web", "catalog", 1, db("catalog"));
        if (!list.ok) { if (!this.protected) return list; standIn = true; }
        const levels = this.call("web", "stock", 0.5, db("stock"));
        if (!levels.ok) { if (!this.protected) return { ok: false, time: list.time + levels.time }; standIn = true; }
        return { ok: true, time: list.time + levels.time };
      }
      if (kind === "basket") {
        const added = this.call("web", "basket", 1, () => this.call("basket", "redis"));
        if (!added.ok) { if (!this.protected) return added; standIn = true; }
        return { ok: true, time: added.time };
      }
      const placed = this.call("web", "orders", 2.8, () => {
        const reserved = this.call("orders", "stock", 0.8, db("stock"));
        if (!reserved.ok) return reserved;
        const saved = this.call("orders", "database", 0.8);
        if (!saved.ok) return { ok: false, time: reserved.time + saved.time };
        const slow = this.faults.payment?.kind === "slow";
        const charged = this.call("orders", "payment", 0.8, db("payment"));
        const time = reserved.time + saved.time + charged.time;
        if (charged.ok) { this.paid++; this.mails++; return { ok: true, time }; }
        if (!this.protected) return { ok: false, time };
        this.waiting.push({ since: this.time, charged: slow });
        standIn = true;
        return { ok: true, time };
      });
      return placed;
    });
    const result = !page.ok || page.time > GIVE_UP ? "failed" : standIn ? "stand_in" : "ok";
    this.seen[kind][result]++;
    this.waits.push(Math.min(page.time, GIVE_UP));
  }

  /** Let one second pass and return the picture of it. */
  tick() {
    this.time += 1;
    this.links = {}; this.parts = {}; this.waits = [];
    this.seen = Object.fromEntries(Object.keys(KINDS).map((kind) => [kind, { ok: 0, stand_in: 0, failed: 0 }]));
    for (const list of Object.values(this.copies)) for (const copy of list) if (copy.backAt && this.time >= copy.backAt) Object.assign(copy, { backAt: null, born: this.time });
    this.scale();
    const count = Math.round(RATE * (this.rush ? RUSH : 1) * (0.85 + this.random() * 0.3));
    for (let i = 0; i < count; i++) {
      this.moment = this.time + i / count;
      let pick = this.random();
      const kind = Object.keys(KINDS).find((one) => (pick -= KINDS[one]) < 0) || "browse";
      this.visit(kind);
    }
    this.background();
    this.settleLines();
    return this.frame();
  }

  // Slots: a copy works on 12 requests at once. What does not fit stands in line.
  settleLines() {
    for (const [name, load] of Object.entries(this.load)) {
      const room = PARTS[name].kind === "store" ? Infinity : name === "web" ? Math.min(SLOTS * this.up(name), SLOTS * this.up(name)) : SLOTS * this.up(name);
      // The storefront also runs out of processor in a rush: one copy builds about 55 pages a second.
      const pages = name === "web" ? Math.max(0, (this.parts.web?.rate || 0) - 55 * this.up("web")) * 0.35 : 0;
      load.line = Math.min(GIVE_UP * 60, Math.max(0, load.line + load.work + pages - room));
      if (this.protected) load.line = Math.min(load.line, SLOTS * 2 * this.up(name) * 0.3);
      const asked = this.parts[name]?.rate || 1;
      load.shed = name === "web" && pages ? 1 - (55 * this.up("web")) / asked : load.work > room ? 1 - room / load.work : 0;
      load.work = 0;
    }
  }

  // Kubernetes adds storefront copies in a rush and takes them away again later.
  scale() {
    this.rushFor = this.rush ? this.rushFor + 1 : Math.max(0, Math.min(this.rushFor, 18) - 1);
    const web = this.copies.web, want = this.rush ? Math.min(6, 2 + 2 * Math.floor(Math.max(0, this.rushFor - 8) / 9)) : this.rushFor > 0 ? web.length : 2;
    while (web.length < want) web.push(this.copy(this.time));
    if (web.length > want && !this.rush) web.pop();
  }

  // The two jobs nobody waits for: charging late orders and sending mails.
  background() {
    this.moment = this.time;
    if (this.waiting.length && this.time - this.waiting[0].since >= 4) {
      for (let i = 0; i < 40 && this.waiting.length; i++) {
        if (!this.call("orders", "payment", 0.8, () => this.call("payment", "database")).ok) break;
        if (this.waiting.shift().charged) this.repeats++;
        this.paid++; this.mails++;
      }
    }
    const fault = this.faults.mail?.kind, gone = this.faults.redis || this.faults.database || fault === "down" || !this.up("mail");
    const sent = gone ? 0 : Math.min(this.mails, fault === "slow" ? 2 * this.up("mail") : 40 * this.up("mail"));
    this.mails -= fault === "errors" ? Math.round(sent / 2) : sent;
    if (!gone) { this.links["redis>mail"] = { rate: sent, bad: 0, skipped: 0, open: false }; this.parts.mail = { rate: sent, bad: fault === "errors" ? sent / 2 : 0, times: [WORK.mail + (fault === "slow" ? 1 : 0)] }; }
  }

  frame() {
    const p95 = (list) => (list.length ? [...list].sort((a, b) => a - b)[Math.floor(list.length * 0.95)] : 0);
    const services = {};
    for (const name of Object.keys(PARTS)) {
      const part = this.parts[name] || { rate: 0, bad: 0, times: [] };
      services[name] = { rate: part.rate, bad: part.bad, p95: p95(part.times) };
      if (this.copies[name]) services[name].copies = this.copies[name].map((copy) => ({ id: copy.id, up: !copy.backAt, age: copy.backAt ? 0 : this.time - copy.born }));
    }
    for (const [key, breaker] of Object.entries(this.breakers)) {
      const link = (this.links[key] ??= { rate: 0, bad: 0, skipped: 0, open: false });
      link.open = this.protected && breaker.opened !== null;
    }
    const frame = {
      time: this.time, mode: "demo", platform: "your browser", services, links: this.links, visits: this.seen, wait: p95(this.waits),
      faults: structuredClone(this.faults), protected: this.protected, rush: this.rush, fix_after: 180,
    };
    const seen = shoppers(frame);
    this.failedTotal += seen.failed;
    this.history.push({ all: seen.all, failed: seen.failed });
    if (this.history.length > 600) this.history.shift();
    const total = (key) => this.history.reduce((sum, second) => sum + second[key], 0);
    frame.failed_total = this.failedTotal;
    frame.budget = { visits: total("all"), failed: total("failed") };
    frame.orders = { paid: this.paid, waiting: this.waiting.length, mails: this.mails, repeats: this.repeats };
    frame.alarms = this.alarms(frame, seen);
    for (const [name, fault] of Object.entries(this.faults)) if (this.time - fault.since > frame.fix_after) delete this.faults[name];
    return frame;
  }

  // The same rules as chart/files/rules.yml. An alarm rings when its rule holds for two seconds.
  alarms(frame, seen) {
    const rules = {
      ShoppersFailing: seen.failed > 0.05 * seen.all, ShopSlow: frame.wait > 1.5, BudgetGone: frame.budget.failed > 0.01 * frame.budget.visits,
      StandIns: seen.stand_in > 0.05 * seen.all, BreakerOpen: Object.values(frame.links).some((link) => link.open),
      CopyMissing: SERVICES.some((name) => this.copies[name].some((copy) => copy.backAt)), PaymentsWaiting: this.waiting.length > 10, MailsWaiting: this.mails > 25,
    };
    for (const name in rules) this.alarmsSince[name] = rules[name] ? (this.alarmsSince[name] || 0) + 1 : 0;
    return Object.keys(rules).filter((name) => this.alarmsSince[name] > 2).sort();
  }
}
