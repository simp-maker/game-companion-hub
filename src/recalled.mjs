// v0.91.0: what came to mind lately. A memory stays at hand while a conversation goes on, then rests for a while, so
// nobody brings up the same evening every time a word fits; the memory page shows what was picked and why.
const TALK = 6 * 60_000, REST = 90 * 60_000;

export class Recalled {
  constructor() { this.at = new Map(); this.log = []; }
  key(world, who, s) { return [world, String(who).toLowerCase(), s.id || s.what].join("|"); }
  /** Has everybody of `who` had this one on their mind already, in an earlier conversation? */
  resting(world, who, s, now = Date.now()) {
    const names = [].concat(who).filter(Boolean);
    return names.length > 0 && names.every((n) => { const e = this.at.get(this.key(world, n, s)); return Boolean(e) && now - e.last < REST && now - e.first > TALK; });
  }
  note(world, who, query, scenes, now = Date.now()) {
    if (!scenes.length) return;
    const names = [].concat(who).filter(Boolean);
    for (const s of scenes) for (const n of names) {
      const k = this.key(world, n, s), e = this.at.get(k);
      this.at.set(k, { first: e && now - e.last < REST ? e.first : now, last: now });
    }
    if (this.at.size > 3000) for (const [k, e] of this.at) if (now - e.last >= REST) this.at.delete(k);
    const q = String(query || "").replace(/\s+/g, " ").trim().slice(0, 160), ids = scenes.map((s) => s.id).join();
    const prev = this.log.at(-1);
    if (prev && prev.world === world && prev.who.join() === names.join() && prev.ids === ids) { prev.at = now; prev.query = q; return; }
    this.log.push({ at: now, world, who: names, query: q, ids, scenes: scenes.map((s) => ({ day: s.day || "", what: String(s.what).slice(0, 300), kind: s.kind || "" })) });
    if (this.log.length > 30) this.log.shift();
  }
  recent(world, n = 12) { return this.log.filter((r) => r.world === world).slice(-n).reverse().map(({ ids, ...r }) => r); }
}
