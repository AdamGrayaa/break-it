// What the shop is made of, in words a person can follow. Both the live room and the demo use this.

export const PARTS = {
  web: { name: "Storefront", does: "The website. The only part shoppers ever talk to.", kind: "service", without: "There is no shop.", bare: "There is no shop." },
  catalog: { name: "Catalog", does: "Knows the names and prices of the umbrellas.", kind: "service", without: "The storefront shows the last list it saw.", bare: "Nobody can browse." },
  basket: { name: "Basket", does: "Remembers what each shopper picked.", kind: "service", without: "Shoppers fill their basket on their own device for now.", bare: "Nobody can fill a basket." },
  stock: { name: "Stock", does: "Counts what is left and reserves it for an order.", kind: "service", without: "Browsing goes on without stock numbers. Orders fail, because we can't promise what we can't count.", bare: "Nobody can browse or order." },
  orders: { name: "Orders", does: "Takes the order, asks for the payment and writes it all down.", kind: "service", without: "Nobody can check out. Browsing goes on.", bare: "Nobody can check out." },
  payment: { name: "Payment", does: "Charges the card. A pretend bank, no real money.", kind: "service", without: "Orders are accepted and charged later.", bare: "Every order fails." },
  mail: { name: "Mail", does: "Sends a confirmation for each paid order.", kind: "service", without: "Mails wait in the queue. Shoppers notice nothing.", bare: "Mails wait in the queue. Shoppers notice nothing." },
  database: { name: "Database", does: "Keeps products, stock and orders for good. Postgres.", kind: "store", without: "Browsing lives on saved copies. Orders stop.", bare: "Nobody can browse or order." },
  redis: { name: "Queue", does: "Holds baskets, and the line of mails to send. Redis.", kind: "store", without: "Baskets stay on the device. Mails go out later.", bare: "Nobody can fill a basket. Mails go out later." },
};

export const SERVICES = Object.keys(PARTS).filter((name) => PARTS[name].kind === "service");

export const FAULTS = {
  down: { button: "Cut off", state: "Cut off", tells: "Every call to it is refused." },
  slow: { button: "Slow down", state: "Slow", tells: "Every answer takes 8 seconds longer." },
  errors: { button: "Make it fail", state: "Failing", tells: "Half of its answers are errors." },
};

export const ALARMS = {
  ShoppersFailing: { name: "Shoppers get errors", tells: "More than 1 in 20 visits fail.", urgent: true },
  ShopSlow: { name: "Shop is slow", tells: "1 in 20 shoppers waits longer than 1.5 seconds.", urgent: true },
  BudgetGone: { name: "Error budget spent", tells: "More than 1% of visits failed in the last 10 minutes.", urgent: true },
  StandIns: { name: "Stand-ins in use", tells: "Shoppers get a saved copy or a promise instead of the real thing." },
  BreakerOpen: { name: "Breaker open", tells: "A service has stopped calling another one, to give it rest." },
  CopyMissing: { name: "Copy missing", tells: "A copy of a service does not answer." },
  PaymentsWaiting: { name: "Payments waiting", tells: "More than 10 orders are not paid yet." },
  MailsWaiting: { name: "Mails waiting", tells: "More than 25 confirmations are not sent yet." },
};

/** How a part is doing right now: working, down, slow, errors, restarting or crashed. */
export function condition(frame, name) {
  const fault = frame.faults[name]?.kind;
  if (fault) return fault;
  const copies = frame.services[name]?.copies;
  if (copies?.length && copies.every((copy) => !copy.up)) return "crashed";
  if (copies?.some((copy) => !copy.up)) return "restarting";
  return "working";
}

export function shoppers(frame) {
  const sum = { ok: 0, stand_in: 0, failed: 0 };
  for (const kind of Object.values(frame.visits)) for (const key in sum) sum[key] += kind[key] || 0;
  sum.all = sum.ok + sum.stand_in + sum.failed;
  return sum;
}

/** One sentence for the top of the screen. */
export function headline(frame) {
  const seen = shoppers(frame);
  const broken = Object.keys(PARTS).filter((name) => condition(frame, name) !== "working");
  const failed = seen.all ? seen.failed / seen.all : 0;
  const what = broken.length > 1 ? `${broken.length} parts are broken` : broken.length ? `${PARTS[broken[0]].name} is ${WORDS[condition(frame, broken[0])]}` : "";
  if (seen.all < 0.5) return { mood: "calm", text: "Waiting for the first shoppers." };
  if (failed > 0.9) return { mood: "bad", text: what ? `${what}, and the shop is closed.` : "Nothing is broken now. The storefront is working through its line." };
  if (failed > 0.02) return { mood: "bad", text: what ? `${what}. ${percent(failed)} of shoppers get an error.` : `${percent(failed)} of shoppers get an error.` };
  if (frame.wait > 1.5) return { mood: "warn", text: what ? `${what}, and shoppers are waiting.` : "Nothing is broken, but the storefront still has a line." };
  if (what) return { mood: "warn", text: seen.stand_in / seen.all > 0.02 ? `${what}. The shop works around it.` : `${what}. Shoppers haven't noticed.` };
  if (frame.rush) return { mood: "calm", text: "Rush hour, and the shop keeps up." };
  return { mood: "calm", text: "The shop is open and everyone is served." };
}
const WORDS = { down: "cut off", slow: "slow", errors: "failing", restarting: "restarting", crashed: "gone, every copy crashed" };

export const STATES = { working: "Working", restarting: "Restarting", crashed: "All copies crashed", down: "Cut off", slow: "Slow", errors: "Failing" };

export const percent = (share) => (share > 0 && share < 0.01 ? "Under 1%" : `${Math.round(share * 100)}%`);
export const clock = (time) => new Date(time * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
export const span = (seconds) => (seconds < 60 ? `${Math.round(seconds)} s` : `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`);
