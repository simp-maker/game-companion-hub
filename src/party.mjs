const HOUR = 3_600_000;
const obj = (v) => { if (typeof v === "string") { try { v = JSON.parse(v); } catch { v = null; } } return v && typeof v === "object" && !Array.isArray(v) ? v : {}; };
const low = (t) => String(t || "").trim().toLowerCase();

/** v0.119.0: a film to watch together (src/film.mjs). Such an ask always goes into the save of the films. */
const isFilm = (x) => x?.what === "film", named = (x) => x && typeof x === "object" ? x.game : x;
/** The hub's game behind the name typed in Marinara: {mode, edition}; mode "" = not known. */
export function gameOf(name) {
  if (name && typeof name === "object") { if (isFilm(name)) return { mode: "general", edition: 0 }; name = name.game; }
  const t = low(name);
  if (/마인크래프트|(?:^|[^가-힣])마크(?=$|[^가-힣])|minecraft|선릿|sunlit/i.test(t)) return { mode: "minecraft", edition: 0 };
  if (/좀보이드|zomboid/.test(t)) return { mode: "zomboid", edition: 0 };
  if (/심즈|\bsims\b/.test(t)) return { mode: "sims", edition: /4/.test(t) ? 4 : /3/.test(t) ? 3 : 0 };
  if (/발더스|baldur|디스코|disco elysium/.test(t)) return { mode: "general", edition: 0 };
  return { mode: "", edition: 0 };
}

export class Party {
  constructor(link, { look = 30_000 } = {}) {
    Object.assign(this, { link, every: look, next: 0, looks: 0, fails: 0, held: null, rows: null });
    if (link.engine.film) link.engine.film.wish = () => [this.c.party, this.c.ask].find(isFilm)?.game || "";   // the title the browser extension starts with
    link.engine.saveHook = { before: () => this.hold(), after: () => this.release() };
  }
  get c() { return this.link.c; }
  get store() { return this.link.store; }
  get engine() { return this.link.engine; }
  get world() { return this.store.config.world; }
  /** The conversations the saves trade memories with. Without one Marinara is never asked. */
  linked() { return [...new Set([this.c.chat, ...this.store.saves().map(({name}) => this.store.saveMeta[name]?.marinaraChat)].filter(Boolean))]; }
  busy() { return Boolean(this.c.party || this.c.ask || this.linked().length); }
  isDone(id) { return (this.c.done || []).includes(id); }
  close(id) { this.c.done = [...(this.c.done || []).filter((x) => x !== id), id].slice(-60); if (this.c.ask?.id === id) this.c.ask = null; }
  key(chat, game) { const g = gameOf(game); return `${chat}|${g.mode && g.mode !== "general" ? g.mode + (g.edition || "") : low(named(game))}`; }
  /** Remembers which save this conversation plays this game in. */
  used(chat, game) { if (!isFilm(game) && this.fits(this.world, game)) this.c.saves = { ...this.c.saves, [this.key(chat, game)]: this.world }; }

  // ---------- saves ----------
  edition(name) { return this.store.saveMeta[name]?.sims?.edition === 4 ? 4 : 3; }
  /** Is this a save of that game? A game the hub does not know may be any. */
  fits(name, game) { return this.store.isMinecraft(name) && !isFilm(game) && gameOf(game).mode === "minecraft"; }
  titled(name, game) { return [name, this.store.saveMeta[name]?.watch?.game].some((x) => low(x) === low(named(game))); }
  /** The saves of that game, the last played first. */
  saves(game) {
    if (!this.rows || Date.now() - this.rows.at > 10_000) {
      const last = new Map();
      for (const s of this.engine.listSessions()) if (this.store.ownsSession(s) && !(last.get(s.world) >= s.startedAt)) last.set(s.world, s.startedAt);
      this.rows = { at: Date.now(), last };
    }
    return this.store.saveNames().filter((n) => this.fits(n, game)).map((name) => ({ name, last: this.rows.last.get(name) || 0 })).sort((a, b) => b.last - a.last || a.name.localeCompare(b.name));
  }
  /** The save to show first: the last one of this conversation and game, or the only one there is. "" = the user picks. */
  guess(ask) {
    const list = this.saves(ask.game).map((x) => x.name), was = this.c.saves?.[this.key(ask.chat, ask.game)], g = gameOf(ask.game);
    if (was && list.includes(was)) return was;
    const own = g.mode && g.mode !== "general" ? list : list.filter((n) => this.titled(n, ask.game));
    return own.length === 1 ? own[0] : "";
  }

  // ---------- the friends of this game ----------
  /** In Zomboid the one with the body cannot be left out: the others only talk. */
  stays(world = this.world) { return this.store.saveGame(world) === "zomboid" && world === this.world ? this.engine.pz?.actor?.()?.id || "" : ""; }
  /** Puts on / off in place: the page, the game and the log reader know at once. */
  flip(want) {
    const now = {};
    for (const c of this.store.characters) {
      if (!(c.id in want) || (c.enabled !== false) === want[c.id]) continue;
      c.enabled = now[c.id] = want[c.id];
      if (!c.enabled && c.embodied) this.engine.modBrain?.forgetChar?.(c.name);
    }
    if (!Object.keys(now).length) return;
    this.store.saveCharacters();
    if (this.engine.tailOpts) this.engine.tailOpts.names = this.engine.activeCharacters().map((c) => c.name);
    try { this.engine.writeCfg?.(); } catch {}
    this.engine.emit?.("cast", now);
  }
  set({ id, chat, game, what, who }) {
    const was = Object.fromEntries(this.store.characters.map((c) => [c.id, c.enabled !== false])), stay = this.stays();
    this.c.party = { id, chat, game, ...(what ? { what } : {}), who, was, at: Date.now(), session: this.engine.session?.id || "" };
    this.flip(Object.fromEntries(this.store.characters.map((c) => [c.id, who.includes(c.id) || c.id === stay])));
  }
  /** Everybody as before. */
  end() { const p = this.c.party; if (!p) return; this.c.party = null; this.flip(p.was); this.link.changed(); }
  /** The save changes (also by itself, when another Minecraft world opens): the old one gets its own friends back, the new one these. */
  hold() { this.held = this.c.party; this.end(); }
  release() { const p = this.held; this.held = null; if (p && this.fits(this.world, p)) { this.set(p); this.link.changed(); } }

  // ---------- looking ----------
  async step(now = Date.now()) {
    const p = this.c.party, s = this.engine.session;
    if (p && s) { if (p.session !== s.id || p.leftAt) { p.session = s.id; delete p.leftAt; this.link.save(); } }
    else if (p?.session) { if (!p.leftAt) { p.leftAt = now; this.link.save(); } if (now - p.leftAt >= this.link.leave) this.end(); }
    else if (p && now - p.at > 12 * HOUR) this.end();
    if (now < this.next) return;
    this.next = now + this.every;
    // Marinara may be off all day: that is no error to show, only asked less and less often
    try { await this.look(now); this.fails = 0; } catch { this.next = now + Math.min(600_000, 30_000 * 2 ** this.fails++); }
  }
  async look(now) {
    const run = this.c.run, s = this.engine.session;
    if (s && run?.state === "playing" && (this.isDone(run.id) || this.c.party?.id === run.id)) return;
    const read = new Map(), take = (id, name, meta) => read.set(id, { id, name: String(name || ""), mine: obj(obj(meta).companionHub) });
    // the whole list also shows games in private chats, but it is long: every fourth time, and not during a game
    if (this.linked().length && this.looks++ % 4 === 0 && !s) { for (const c of await this.link.api("GET", "/chats")) if (c?.mode === "conversation") take(c.id, c.name, c.metadata); }
    else for (const id of new Set([this.c.party?.chat, this.c.ask?.chat, this.link.bedChat()].filter(Boolean))) {
      const at = await this.link.readChat(id).catch((e) => { if (e.status === 404) return null; throw e; });
      if (at) take(id, at.chat.name, at.chat.metadata); else read.set(id, { id, name: "", mine: {} });
    }
    const over = (x) => x && read.has(x.chat) && !(read.get(x.chat).mine.now?.id === x.id && read.get(x.chat).mine.now.state === "playing");
    if (!s && over(this.c.late)) this.c.late = null;
    if (over(this.c.ask)) { this.close(this.c.ask.id); this.link.changed(); }
    if (over(this.c.party) && !this.c.party.session) this.end();   // called off before it began
    const open = [...read.values()].filter(({ mine: { now: n } }) => n?.state === "playing" && n.by !== "hub" && Array.isArray(n.charIds) && n.charIds.length && now - n.startedAt < 12 * HOUR && !this.isDone(n.id) && n.id !== this.c.party?.id)
      .sort((a, b) => b.mine.now.startedAt - a.mine.now.startedAt)[0];
    if (!open || this.c.ask?.id === open.mine.now.id) return;
    const n = open.mine.now, ask = { id: n.id, chat: open.id, chatName: open.name, game: String(n.game || ""), ...(isFilm(n) ? { what: "film" } : {}), people: await this.link.people(n.charIds), ...(n.late ? { late: n.late } : {}), at: now };
    if (!this.fits(this.world, ask)) {   // another game or a film: said once, then left alone
      this.close(ask.id); this.link.save();
      return this.engine.notice?.("info", `마리나라에서 '${ask.game}' 신청이 왔지만, 이 허브는 마인크래프트만 함께할 수 있어요. 마인크래프트라면 신청할 때 게임 이름에 '마인크래프트'를 넣어 주세요.`);
    }
    this.link.planLate(ask, ask.chat);
    if (this.ready(ask)) { this.close(ask.id); this.used(ask.chat, ask); return this.link.save(); }
    this.c.ask = ask;
    this.link.changed();
    this.engine.notice?.("info", `${ask.people.map((m) => m.shown).join(", ")} · ${ask.game}, 같이 ${isFilm(ask) ? "보기로" : "하기로"} 했어요. 플레이 화면에서 준비할 수 있어요.`);
  }
  hubs(ask) { return ask.people.map((m) => this.link.hubChar(m)).filter(Boolean); }
  /** Nothing to prepare: the right save is open and exactly these friends are on. */
  ready(ask) {
    const who = this.hubs(ask).map((c) => c.id), on = this.store.characters.filter((c) => c.enabled !== false && c.id !== this.stays()).map((c) => c.id);
    if (isFilm(ask) && !(this.engine.film.on && low(this.engine.film.title) === low(ask.game))) return false;
    return who.length === ask.people.length && (this.engine.session ? this.fits(this.world, ask) : this.guess(ask) === this.world) && on.every((id) => who.includes(id)) && who.every((id) => on.includes(id) || id === this.stays());
  }

  // ---------- the play screen ----------
  view() {
    const a = this.c.ask, p = this.c.party, s = this.engine.session, on = this.store.characters.filter((c) => c.enabled !== false);
    const name = (c) => ({ id: c.id, name: c.name });
    return {
      ask: a ? { id: a.id, game: a.game, film: isFilm(a), chatName: a.chatName, later: Boolean(s && !this.fits(this.world, a)), live: Boolean(s), world: this.world,
        people: a.people.map((m) => ({ id: m.id, name: m.shown, hub: this.link.hubChar(m)?.id || "", late: a.late?.[m.id]?.at || 0 })), on: on.map((c) => c.id), stays: Object.fromEntries(this.store.saveNames().map((n) => [n, this.store.saveGame(n) === "zomboid" ? this.actorOf(n) : ""]).filter((x) => x[1])),
        save: s ? this.world : this.guess(a), saves: s || isFilm(a) ? [] : this.saves(a.game), fresh: !s && !isFilm(a) && !this.saves(a.game).some((x) => gameOf(a.game).mode && gameOf(a.game).mode !== "general" || this.titled(x.name, a.game)) } : null,
      party: p ? { game: p.game, film: isFilm(p), on: on.map(name), off: this.store.characters.filter((c) => c.enabled === false).map(name) } : null,
    };
  }
  actorOf(name) { if (this.store.saveMeta[name]?.pzVoice) return ""; const id = this.store.saveMeta[name]?.pzId; return (id ? this.store.characters.find((c) => c.id === id) : this.store.characters.find((c) => low(c.name) === "Steve"))?.id || ""; }
  async action(body) {
    const a = this.c.ask, know = (id) => this.store.characters.some((c) => c.id === id);
    if (body.action === "partyOff") { this.end(); return; }
    if (body.action === "partyAdd") {
      if (!this.c.party || !know(body.hub)) throw new Error("그 친구를 찾지 못했어요. 새로고침해 주세요.");
      this.c.party.who = [...new Set([...this.c.party.who, body.hub])]; this.flip({ [body.hub]: true });
      return;
    }
    if (!a || a.id !== body.id) throw new Error("이미 지나간 신청이에요.");
    if (body.action === "askSkip") return this.close(a.id);
    if (!this.fits(this.world, a)) throw new Error("마인크래프트 신청만 준비할 수 있어요.");
    const who = [...new Set((Array.isArray(body.who) ? body.who : []).map(String))].filter(know), s = this.engine.session;
    if (!who.length) throw new Error("함께할 친구를 한 명은 골라 주세요.");
    if (s && (!this.fits(this.world, a) || !isFilm(a) && body.save !== this.world)) throw new Error("지금 하는 세션이 끝난 뒤에 준비할 수 있어요.");
    if (!s && !isFilm(a)) {
      if (!body.save) throw new Error("세이브를 골라 주세요.");
      if (body.save !== "+new" && !this.saves(a.game).some((x) => x.name === body.save)) throw new Error("그 세이브를 찾지 못했어요. 새로고침해 주세요.");
    }
    for (const [id, hub] of Object.entries(obj(body.is))) if (a.people.some((m) => m.id === id) && know(hub)) this.link.identify(id, hub);
    this.end();
    if (body.save === "+new") this.create(a.game);
    else if (body.save !== this.world) this.engine.switchSaveByHand(() => this.store.useSave(body.save));
    this.rows = null;
    this.used(a.chat, a); this.close(a.id);
    this.set({ id: a.id, chat: a.chat, game: a.game, what: a.what, who });
    this.link.planLate(a, a.chat); if (s) this.engine.late.begin();
    this.link.wake(this.c.slept.filter((x) => who.includes(x.hub)).map((x) => x.id));
    this.link.nextLook = 0;
    return a.chat;
  }
  /** A first save for a game that has none. */
  create(game) {
    const g = gameOf(game), base = g.mode && g.mode !== "general" ? { minecraft: "마인크래프트", zomboid: "좀보이드", sims: `심즈 ${g.edition || 3}` }[g.mode] + " 세이브" : game.trim().slice(0, 50) || "스트리밍 세이브";
    let name = base; for (let i = 2; this.store.saveNames().includes(name); i++) name = `${base} ${i}`;
    this.engine.switchSaveByHand(() => {
      this.store.createSave(name, g.mode || "general", { bondFrom: this.world });
    });
  }
}
