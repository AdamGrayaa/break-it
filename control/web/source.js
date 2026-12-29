// Where the frames come from: the control room's server, or a shop simulated right here.
import { Shop } from "./sim.js";

// The control room's server writes "live" into the page. Anywhere else it is a demo.
export const connect = (show) => (document.documentElement.dataset.mode === "live" ? live(show) : demo(show));

function live(show) {
  const stream = new EventSource("api/stream"); // reconnects by itself
  stream.onmessage = (event) => show(JSON.parse(event.data));
  return {
    async send(order) {
      const answer = await fetch("api/command", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(order) });
      if (!answer.ok) throw new Error((await answer.json()).error);
    },
  };
}

function demo(show) {
  const shop = new Shop();
  const beat = () => show(shop.tick());
  const past = Array.from({ length: 120 }, () => shop.tick()); // so that the charts start full
  show(past.pop(), past);
  setInterval(() => document.hidden || beat(), 1000);
  return { send: async (order) => shop.command(order) };
}
