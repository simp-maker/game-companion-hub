const MIN = 60_000, LEAST = 3 * MIN, OLD = 30 * MIN, LULL = 45_000;
const low = (s) => String(s || "").toLowerCase();
const flat = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);

export class Late {
  constructor(engine) { this.e = engine; this.wait = new Map(); this.came = []; this.fresh = []; this.s = null; this.up = ""; }
  char(id) { return this.e.store.characters.find((c) => c.id === id); }
  actor(id) { return this.e.cfg.game.mode === "zomboid" && this.e.pz.actor()?.id === id; }   // whoever has the body in Zomboid cannot be missing
  waiting(c) { return Boolean(this.e.session) && this.wait.has(c.id) && !this.actor(c.id); }
  due(id) { return this.wait.get(id)?.due || 0; }
  /** When the body may log on: known here once the session runs, before that as it was when the world opened. */
  bodyDue(c, was) { return this.wait.has(c.id) ? this.due(c.id) : this.e.session && this.s === this.e.session ? 0 : was; }
  /** Of all who take part somebody has to be there from the start: the one who would come first. */
  first(list) { const all = this.e.activeCharacters(); return list.length && all.every((c) => list.some((x) => x.c === c)) ? list.reduce((a, b) => b.due < a.due ? b : a) : null; }
  /** Who stays packed when a Minecraft world opens: [{c, due}]. */
  packed(chars, now = Date.now()) {
    const list = chars.map((c) => ({ c, due: this.expect(c, now) })).filter((x) => x.due), one = this.first(list);
    this.up = one?.c.id || "";
    return list.filter((x) => x !== one);
  }
  /** Asked when a Minecraft world opens, mostly before the session starts: until when is this one still out? 0 = comes with the others. */
  expect(c, now = Date.now()) {
    if (this.e.session && this.wait.has(c.id)) return this.due(c.id);
    const p = this.e.latePlan?.()?.who?.[c.id];
    return p && !this.here(c) && p.at > now - OLD ? Math.max(p.at, now + LEAST) : 0;
  }
  /** Already taking part: said something in this session, or stands in the world. */
  here(c) {
    return Boolean(this.e.session?.entries.some((x) => x.kind === "line" && x.characterId === c.id)) || this.body(c);
  }
  open() { const raw = this.e.stateRaw; return raw && Date.now() - (raw.at || 0) < 15_000 ? raw : null; }
  body(c) { return this.e.cfg.game.mode === "minecraft" && (this.open()?.companions || []).some((b) => low(b.name) === low(c.name)); }
  /** A session starts, or it turns out what was agreed on. Never later than told, but the start is always without them. */
  begin(now = Date.now()) {
    const e = this.e, s = e.session, plan = s && e.latePlan?.();
    if (this.s !== s) { this.s = s; this.wait.clear(); this.came = []; this.fresh = []; }
    if (!plan) return;
    const add = [];
    for (const [id, p] of Object.entries(plan.who || {})) {
      const c = this.char(id);
      if (!c || c.enabled === false || e.away?.has(id) || this.wait.has(id)) continue;
      if (this.actor(id) || this.up === id || this.here(c) || !(p.at > now - OLD)) { this.onCame?.(c); continue; }   // with the others after all
      add.push({ c, due: Math.max(p.at, s.startedAt + LEAST), doing: flat(p.doing, 80) });
    }
    const one = this.first(add);
    if (one) { add.splice(add.indexOf(one), 1); this.onCame?.(one.c); }
    for (const x of add) {
      this.wait.set(x.c.id, { due: x.due, doing: x.doing, hurry: false });
      e.add({ kind: "event", type: "note", text: `${x.c.name}: 조금 늦게 와요` });
    }
    if (add.length) { e.log("hub", `late: ${add.map((x) => `${x.c.name} in ${Math.round((x.due - now) / MIN)} min`).join(", ")}`); this.tell(); }
  }
  tell() { const e = this.e; if (e.tailOpts) e.tailOpts.names = e.activeCharacters().map((c) => c.name); try { e.writeCfg?.(); } catch {} e.emit("status", e.status()); }
  /** The button: no more waiting. */
  now(id) { const w = this.wait.get(id); if (!w) return false; w.due = Date.now(); w.hurry = true; this.tick(); return true; }
  tick(now = Date.now()) {
    const e = this.e, f = e.film;
    if (!e.session || this.s !== e.session) return;
    for (const [id, w] of [...this.wait]) {
      const c = this.char(id);
      if (!c || c.enabled === false || e.away?.has(id) || this.actor(id)) { this.wait.delete(id); continue; }
      if (e.arrivalsLog?.waiting(c.name)) continue;   // the body comes first, then arrivals.mjs calls arrived()
      if (this.body(c)) { this.arrived(c, now); continue; }   // called by hand in the game
      if (now < w.due || e.cfg.game.mode === "minecraft" && c.embodied && !this.open()) continue;
      // not into the middle of a scene, when a quiet moment is near
      if (!w.hurry && f.on && f.linked && f.playing && !f.lull(now) && now - w.due < LULL) continue;
      this.arrived(c, now);
    }
  }
  arrived(c, now = Date.now()) {
    const e = this.e, w = this.wait.get(c.id);
    if (!w || !e.session) return false;
    const min = Math.max(1, Math.round((now - e.session.startedAt) / MIN)), x = { name: c.name, min, doing: w.doing };
    this.wait.delete(c.id); this.came.push(x);
    const entry = e.add({ kind: "event", type: "note", text: `${c.name}: 왔어요 (${min}분 늦음)` });
    e.log("hub", `late: ${c.name} is here after ${min} min`);
    this.tell(); this.onCame?.(c);
    if (e.modCharacters().some((y) => y.id === c.id)) {
      const s = e.session, t = setTimeout(() => { if (e.session === s) e.hubNote(c.name, `(late) ${this.hello(x)}`); }, 4000); t.unref?.();
    } else { this.fresh.push(x); e.pending.push(entry); e.schedule(3); }
    return true;
  }
  hello({ name, min, doing }) {
    const user = this.e.cfg.userName || "the player";
    return `${name} has only just joined, about ${min} minutes after the others${doing ? `; before that: ${doing}` : ""}. ${name} says hello to ${user} and the others now, short and in their own way, and may ask what they missed. No long apology, no made-up drama.`;
  }
  /** For the prompt of everybody: who is still missing, and what the late ones did not get. */
  lines() {
    if (!this.e.session || this.s !== this.e.session) return "";
    const film = this.e.film.on, out = [];
    for (const [id, w] of this.wait) { const c = this.char(id); if (c && this.waiting(c)) out.push(`${c.name} is not here yet and joins in a few minutes${w.doing ? ` (until then: ${w.doing})` : ""}. Everybody knows it; until then ${c.name} hears and sees nothing of this, and nobody speaks for ${c.name}.`); }
    for (const x of this.came) out.push(`${x.name} joined about ${x.min} minutes after the others and did not get what was said and ${film ? "shown" : "done"} before that, only what somebody tells them.`);
    return out.join("\n");
  }
  /** Once, for the answer that greets them. */
  greeting() { return this.fresh.splice(0).map((x) => this.hello(x) + ` ${x.name}'s line belongs into this answer; one of the others may answer it.\n\n`).join(""); }
  view() { return this.e.session ? [...this.wait].filter(([id]) => { const c = this.char(id); return c && c.enabled !== false && this.waiting(c); }).map(([id, w]) => ({ id, at: w.due })) : []; }
}
