import { sentAwayNames } from "./p2nfix.mjs";

const lower = (s) => String(s || "").toLowerCase();
const GAP = [4000, 9000], FIRST = 4000, NO_ANSWER = 15_000, GIVE_UP = 180_000;

export class Arrivals {
  constructor(engine, { rnd = Math.random, supported = () => false, awayFor = () => Infinity } = {}) {
    Object.assign(this, { e: engine, rnd, supported, awayFor });
    this.wait = new Map(); this.at = 0; this.started = 0; this.first = null; this.quietUntil = 0; this.jobs = {};
  }
  mc() { return this.e.cfg.game.minecraft; }
  fresh(now) { return Boolean(this.e.stateRaw?.at) && now - this.e.stateRaw.at < 15_000; }
  /** Not in the world yet, but on the way. */
  waiting(name) { return this.wait.has(lower(name)); }
  names() { return [...this.wait.keys()]; }
  /** The jobs of those who are not here yet (kept when the game closes meanwhile). */
  held() { return Object.fromEntries(Object.entries(this.jobs).filter(([n]) => this.waiting(n))); }

  /** The mod asks who belongs to the player: on a join after a real break only the first one; else everybody. */
  list(chars, now = Date.now()) {
    if (this.e.cfg.game.mode !== "minecraft" || !this.e.late) return this.roster(chars, now);
    // v0.141.0: who joins minutes later stays packed until then (late.mjs knows when), also when the mod asks in the middle of the game
    if (this.fresh(now)) return this.roster(chars.filter((c) => !this.wait.get(lower(c.name))?.late), now);
    const late = this.supported() ? this.e.late.packed(chars, now) : [];
    if (!late.length) return this.roster(chars, now);
    const on = this.roster(chars.filter((c) => !late.some((x) => x.c === c)), now);
    if (![...this.wait.values()].some((w) => !w.late)) { this.at = now; this.started = 0; }
    for (const { c, due } of late) if (!this.e.modBrain?.isDismissed?.(c.name)) this.wait.set(lower(c.name), { c, late: true, due, sent: 0, tries: 0 });
    this.cfg();
    return on;
  }
  roster(chars, now) {
    if (this.mc().staggerJoin === false || this.e.cfg.game.mode !== "minecraft" || chars.length < 2 || this.fresh(now)) return chars;
    // the same join asked again
    if ([...this.wait.values()].some((w) => !w.late) && now - this.at < 60_000) return chars.filter((c) => c.id === this.first);
    if (this.awayFor(now) < Math.max(5, Number(this.mc().joinGreetMin ?? 20) || 20) * 60_000 || !this.supported()) { this.clear(); return chars; }
    const order = chars.map((c) => [this.rnd(), c]).sort((a, b) => a[0] - b[0]).map(([, c]) => c);
    const first = order.find((c) => !this.e.modBrain?.isDismissed?.(c.name));
    if (!first) return chars;
    this.first = first.id; this.at = now; this.started = 0; this.jobs = {};
    this.wait = new Map(order.filter((c) => c !== first && !this.e.modBrain?.isDismissed?.(c.name)).map((c) => [lower(c.name), { c, due: 0, sent: 0, tries: 0 }]));
    this.e.log("hub", `join: ${first.name} is on first, then ${[...this.wait.values()].map((w) => w.c.name).join(", ") || "nobody"} one by one`);
    this.cfg();
    this.e.makeToday?.();   // ready by the time the first one says hello
    return [first];
  }
  cfg() { try { this.e.writeCfg(); } catch {} }
  clear() { if (!this.wait.size) return; this.wait.clear(); this.jobs = {}; this.cfg(); }

  /** Every new game state. */
  tick(cur, now = Date.now()) {
    if (!this.wait.size) return;
    if (!this.started && now - this.at > GIVE_UP && !(this.e.late && [...this.wait.values()].every((w) => w.late))) { this.clear(); return; }
    if (!cur || !(cur.at > this.at) || !Number.isFinite(cur.x)) return;
    if (!this.started) {
      this.started = now;
      // the player sent some of them away on purpose: those stay away
      for (const n of sentAwayNames(this.e.instanceDir?.(), cur.world?.dir)) if (this.wait.delete(lower(n))) { this.e.modBrain?.markDismissed?.(n, "sent away before the last exit"); }
      let t = now + FIRST;
      for (const w of this.wait.values()) if (!w.late) { w.due = t; t += GAP[0] + this.rnd() * (GAP[1] - GAP[0]); }
      this.cfg();
    }
    for (const [me, w] of this.wait) {
      if (!w.sent && (cur.companions || []).some((b) => lower(b.name) === me)) { this.done(w.c.name, true, now); continue; }   // the mod or the player was faster
      if (w.sent && now - w.sent > NO_ANSWER) { this.done(w.c.name, false, now); return; }
      if (!w.sent && now >= (w.late ? this.e.late.bodyDue(w.c, w.due) : w.due)) {
        w.sent = now; w.tries++;
        this.quietUntil = now + 15_000;
        this.e.bringIn(w.c);
        return;
      }
    }
  }
  /** The game script's answer. */
  done(name, ok, now = Date.now()) {
    const me = lower(name), w = this.wait.get(me);
    if (!w) return;
    if (ok) {
      const job = Object.entries(this.jobs).find(([n]) => lower(n) === me);
      this.wait.delete(me);
      this.quietUntil = now + 12_000;
      this.cfg();
      if (!this.e.late?.arrived(w.c, now)) this.e.add?.({ kind: "event", type: "note", text: `${w.c.name} 접속` });
      if (job) this.e.modBrain?.resumeJobs?.(Object.fromEntries([job]));
      return;
    }
    if (w.tries < 2) { w.sent = 0; if (w.late) return; w.due = now + 4000; return; }
    this.e.log("hub", `join: ${w.c.name} did not come -> the mod brings everybody who is missing`);
    const jobs = this.held();
    for (const x of this.wait.values()) if (x.late) this.e.late.now(x.c.id);
    this.clear();
    this.e.pushOp({ op: "arrive", all: true });
    if (Object.keys(jobs).length) this.e.modBrain?.resumeJobs?.(jobs);
  }
}
