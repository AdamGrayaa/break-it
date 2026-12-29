// Watches the frames go by and writes a report for every time something broke.
import { ALARMS, FAULTS, PARTS, SERVICES, condition, shoppers } from "./shop.js";

const QUIET = 4; // seconds of calm before an incident is over

export class Incidents {
  constructor(past = []) {
    this.past = past;
    this.now = null;
    this.before = null;
  }

  /** Take in one frame. Returns true when an incident has just ended. */
  see(frame) {
    const last = this.before;
    this.before = frame;
    if (!last) return false;
    const trouble = this.trouble(frame);
    if (!this.now) {
      if (!trouble) return false;
      this.now = { id: Math.round(frame.time), start: frame.time, protected: frame.protected, failed: 0, stand_in: 0, served: 0, events: [], causes: [], quiet: null };
    }
    const now = this.now;
    const seen = shoppers(frame), passed = Math.min(3, frame.time - last.time);
    this.compare(last, frame); // the cause first, then what it did
    if (frame.failed_total > last.failed_total) {
      if (!now.failed) { now.hurt = frame.time; this.note(frame, "hurt", "The first shopper got an error"); }
      now.failed += Math.round(frame.failed_total - last.failed_total);
    }
    now.stand_in += seen.stand_in * passed;
    now.served += seen.ok * passed;
    if (trouble) { now.quiet = null; return false; }
    now.quiet ??= frame.time;
    if (frame.time - now.quiet < QUIET) return false;
    now.end = now.quiet;
    now.events.push({ time: now.end, kind: "good", text: "Everything back to normal" });
    now.events.sort((a, b) => a.time - b.time);
    now.stand_in = Math.round(now.stand_in);
    now.served = Math.round(now.served);
    this.past = [now, ...this.past].slice(0, 20);
    this.now = null;
    return true;
  }

  trouble(frame) {
    const seen = shoppers(frame);
    return Object.keys(PARTS).some((name) => condition(frame, name) !== "working") || seen.failed > 0.02 * seen.all
      || seen.stand_in > 0.02 * seen.all || frame.alarms.some((name) => name !== "BudgetGone") || frame.rush;
  }

  note(frame, kind, text) {
    if (this.now.events.length < 60) this.now.events.push({ time: frame.time, kind, text });
  }

  compare(last, frame) {
    const now = this.now;
    for (const [name, part] of Object.entries(PARTS)) {
      const was = last.faults[name]?.kind, is = frame.faults[name]?.kind;
      if (is && is !== was) {
        now.causes.push(`${part.name} ${{ down: "cut off", slow: "slowed down", errors: "made to fail" }[is]}`);
        this.note(frame, "bad", `${part.name}: ${FAULTS[is].state.toLowerCase()} on purpose`);
      } else if (was && !is) { now.fixed = frame.time; this.note(frame, "good", `${part.name}: fixed`); }
    }
    for (const name of SERVICES) {
      const up = (picture) => (picture.services[name]?.copies || []).filter((copy) => copy.up).length;
      const known = (picture) => (picture.services[name]?.copies || []).length;
      if (known(last) - up(last) < known(frame) - up(frame) || (up(frame) < up(last) && !frame.rush && !last.rush)) {
        now.causes.push(`${PARTS[name].name} copy crashed`);
        this.note(frame, "bad", `${PARTS[name].name}: one copy crashed, ${up(frame)} left`);
      } else if (up(frame) > up(last)) this.note(frame, "good", `${PARTS[name].name}: now ${up(frame)} copies`);
    }
    for (const link in frame.links) {
      if (!frame.links[link].open === !last.links[link]?.open) continue;
      const [from, to] = link.split(">").map((name) => PARTS[name]?.name || name);
      this.note(frame, frame.links[link].open ? "info" : "good", frame.links[link].open ? `${from} stopped calling ${to}` : `${from} is calling ${to} again`);
    }
    for (const name of frame.alarms) if (!last.alarms.includes(name) && ALARMS[name]) {
      now.noticed ??= frame.time;
      this.note(frame, "alarm", `Alarm: ${ALARMS[name].name.toLowerCase()}`);
    }
    if (frame.rush && !last.rush) { now.causes.push("Rush hour"); this.note(frame, "info", "Rush hour starts"); }
    if (!frame.rush && last.rush) { now.fixed = frame.time; this.note(frame, "good", "Rush hour ends"); }
    if (frame.protected !== last.protected) this.note(frame, "info", `Protections switched ${frame.protected ? "on" : "off"}`);
  }
}

export function title(incident) {
  const causes = [...new Set(incident.causes)];
  if (!causes.length) return "Shoppers were affected";
  return causes.length < 3 ? causes.join(", then ").replace(/, then (\w)/, (_, letter) => `, then ${letter.toLowerCase()}`) : `${causes[0]} and ${causes.length - 1} more`;
}

/** The report as a document, in the shape real teams use after an incident. */
export function report(incident, { clock, span }) {
  const visits = incident.failed + incident.stand_in + incident.served;
  return `# ${title(incident)}

${new Date(incident.start * 1000).toLocaleString()}. Protections were ${incident.protected ? "on" : "off"}.

## Impact

- Lasted ${span(incident.end - incident.start)}
- ${incident.failed} of about ${visits} visits failed (${(100 * incident.failed / Math.max(1, visits)).toFixed(1)}%)
- ${incident.stand_in} visits got a stand-in instead of the real thing

## How fast

- First error a shopper saw: ${incident.hurt ? `after ${span(incident.hurt - incident.start)}` : "none"}
- First alarm: ${incident.noticed ? `after ${span(incident.noticed - incident.start)}` : "none"}
- Back to normal: ${incident.fixed ? `${span(Math.max(0, incident.end - incident.fixed))} after the fix` : `${span(incident.end - incident.start)}, without anyone fixing it`}

## Timeline

${incident.events.map((event) => `- ${clock(event.time)} ${event.text}`).join("\n")}

## What we change so it hurts less next time

_Write this part yourself. No blame: ask what made it possible, not who did it._
`;
}
