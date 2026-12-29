// Tests for the screen's logic and the demo shop:  node --test tests/
import assert from "node:assert/strict";
import { test } from "node:test";
import { Shop } from "../control/web/sim.js";
import { DRILLS } from "../control/web/drills.js";
import { Incidents, report, title } from "../control/web/incidents.js";
import { clock, condition, headline, shoppers, span } from "../control/web/shop.js";

// The same luck every time, so that a test never fails by chance.
function dice(seed) {
  return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
}
function open(seed = 7) {
  const shop = new Shop(dice(seed), 1000);
  for (let i = 0; i < 10; i++) shop.tick();
  return shop;
}
function pass(shop, seconds) { let frame; for (let i = 0; i < seconds; i++) frame = shop.tick(); return frame; }
const share = (frame, key) => shoppers(frame)[key] / shoppers(frame).all;
function drill(id) {
  const shop = open(), one = DRILLS.find((drill) => drill.id === id);
  shop.command({ do: "protect", on: one.protected });
  const before = shop.failedTotal;
  shop.command(one.order);
  const frame = pass(shop, one.seconds);
  return { shop, frame, failed: shop.failedTotal - before };
}

test("a healthy shop serves everyone", () => {
  const frame = pass(open(), 30);
  assert.equal(frame.failed_total, 0);
  assert.deepEqual(frame.alarms, []);
  assert.equal(headline(frame).mood, "calm");
});

test("drill: without the bank, orders are accepted and charged later", () => {
  const { shop, frame, failed } = drill("payment");
  assert.equal(failed, 0);
  assert.ok(frame.orders.waiting > 10);
  shop.command({ do: "fix-all" });
  assert.ok(pass(shop, 15).orders.waiting < 5);
});
test("drill: one slow part without protections takes everyone down", () => {
  const { frame } = drill("cascade");
  assert.ok(share(frame, "failed") > 0.9);
  assert.equal(frame.visits.basket.ok, 0);
});
test("drill: the same slow part with protections leaves browsing up", () => {
  const { frame } = drill("protected");
  assert.equal(frame.visits.browse.failed, 0);
  assert.ok(frame.visits.browse.stand_in > 0);
  assert.ok(frame.wait < 1);
});
test("drill: one crashed copy hurts a handful, then comes back", () => {
  const { frame, failed } = drill("crash");
  assert.ok(failed > 0 && failed < 25, `${failed} failed`);
  assert.equal(frame.services.web.copies.filter((copy) => copy.up).length, 2);
});
test("drill: mails wait and go out later", () => {
  const { shop, frame, failed } = drill("mail");
  assert.equal(failed, 0);
  assert.ok(frame.orders.mails > 25);
  shop.command({ do: "fix-all" });
  assert.equal(pass(shop, 10).orders.mails, 0);
});
test("drill: without the database people browse but can't order", () => {
  const { frame } = drill("database");
  assert.equal(frame.visits.browse.failed, 0);
  assert.equal(frame.visits.checkout.ok, 0);
  assert.ok(frame.visits.checkout.failed > 0);
});

test("rush hour adds copies until the shop keeps up", () => {
  const shop = open();
  shop.command({ do: "rush", on: true });
  assert.ok(share(pass(shop, 6), "failed") > 0.1);
  const frame = pass(shop, 40);
  assert.ok(frame.services.web.copies.length >= 4);
  assert.ok(share(frame, "failed") < 0.02);
});

test("a forgotten fault is fixed after three minutes", () => {
  const shop = open();
  shop.command({ do: "break", service: "mail", fault: "down" });
  assert.equal(condition(pass(shop, 100), "mail"), "down");
  pass(shop, 85);
  assert.equal(condition(shop.tick(), "mail"), "working");
});

test("an incident is noticed, timed and written up", () => {
  const shop = open(), log = new Incidents();
  log.see(shop.tick());
  shop.command({ do: "break", service: "orders", fault: "down" });
  for (let i = 0; i < 10; i++) log.see(shop.tick());
  assert.ok(log.now);
  shop.command({ do: "fix", service: "orders" });
  let ended = false;
  for (let i = 0; i < 40 && !ended; i++) ended = log.see(shop.tick());
  assert.ok(ended);
  const [one] = log.past;
  assert.equal(title(one), "Orders cut off");
  assert.ok(one.failed > 0 && one.noticed >= one.start && one.fixed > one.noticed && one.end >= one.fixed);
  const times = one.events.map((event) => event.time);
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
  const text = report(one, { clock, span });
  assert.match(text, /# Orders cut off/);
  assert.doesNotMatch(text, /undefined|NaN/);
});
