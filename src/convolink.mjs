import { call, obj, marinaraAction, retireBook } from "./applink.mjs";
import { MARKS } from "./memlink.mjs";
import { nextBed } from "./bedtime.mjs";
import { briefed } from "./memlink.mjs";
import { Party } from "./party.mjs";

const FILE = "convolink.json", HOUR = 3_600_000, OPEN = ["offered", "planned", "playing"];
const enc = encodeURIComponent;
/** v0.122: how many of the last messages of the conversation come along into the game (0 = none). */
const RECENT = 20, MOST = 50, DURING = 40;
/** v0.124: how many of the last lines of the hub's chat the conversation there gets to know (during the game, and on the day it was played). */
const SHARE = 10;
/** Tags for the voice ([laughs]) are no words. */
const spoken = (t) => String(t || "").replace(/\[(?:bl:)?[a-z][a-z ,_-]{1,40}\]/gi, " ");
/** What happened in a Sims or Zomboid session: the kinds of events (entry.what) that a friend would tell later. */
const BIG = { skill: "Skill up", job: "Work", love: "Relationship now", bond: "New feeling between them", money: "Money", aim: "Aspiration", wish: "Lifetime wish fulfilled", arrival: "Family", gone: "Family", outing: "Went out", job_own: "Work", bet_turn: "Bet", choice: "Choice", bet: "Bet",
  level_up: "Skill up", kills: "Zombies", found: "Found", car_fixed: "Car", player_dead: "The player's survivor died", player_wound: "Injury" };
const EN = { "마인크래프트": "Minecraft", "프로젝트 좀보이드": "Project Zomboid", "심즈 3": "The Sims 3", "심즈 4": "The Sims 4", "발더스 게이트 3": "Baldur's Gate 3", "디스코 엘리시움": "Disco Elysium", "함께 한 게임의 기억": "Games played together" };
const gameEn = (g) => String(g || "").split(", ").map((t) => EN[t] || t).join(", ");
const at24 = (t) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const date = (t) => { const d = new Date(t); return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`; };
const lasted = (ms) => { const m = Math.max(1, Math.floor(ms / 60000)); return [m >= 60 && `${Math.floor(m / 60)} h`, m % 60 && `${m % 60} min`].filter(Boolean).join(" "); };
/** "Steve (Steve in the game)": the summary uses the names of the game, the chat its own. */
const players = (c) => (c.names || []).map((n, i) => { if (c.late?.[c.charIds?.[i]]) return ""; const g = c.aka?.[c.charIds?.[i]]; return n && (g ? `${n} (${g} in the game)` : n); }).filter(Boolean).join(", ");
/** v0.141.0: who joins some minutes after the others: late = {character id: {at, doing}}, gone from the card once they are there. */
const comers = (c) => (c.charIds || []).map((id, i) => ({ id, name: c.names?.[i], ...c.late?.[id] })).filter((x) => x.at).sort((a, b) => a.at - b.at);
const lateText = (c) => comers(c).map((x) => ` ${x.name} is not there yet and joins a little later, around ${at24(x.at)}.`).join("");
/** What stays in the chat where a game was asked for or started, like a call (how: started, declined, canceled, missed). The characters do not read it: the ended card tells it all. */
export const recordOf = ({ mark, prev, summary, hubText, talk, late, ...c }, how, at = Date.now()) => ({ ...c, state: "record", how, doneAt: at });
/** v0.119.0: a film or series watched together: the same card with what: "film". */
const isFilm = (c) => c?.what === "film";
export function cardText(c) {
  const who = players(c), film = isFilm(c);
  if (c.state === "ended" && c.off) return "";   // taken out by the player: not in the prompt, and nothing for Marinara's own summaries either
  if (c.state === "record") return `${film ? "Invitation to watch something together" : "Game invitation"} (${gameEn(c.game)}, ${who}): ${c.how === "started" ? "started at " + at24(c.startedAt) : c.how}.`;
  if (c.kind === "memory") return [`Memories of playing games together. Who was there with the user: ${who}. No other character of this chat was.`, String(c.summary || "").trim()].filter(Boolean).join("\n");
  if (c.state === "playing") return `${film ? "Watching" : "Playing"} ${gameEn(c.game)} with the user right now, since ${at24(c.startedAt)}: ${who}.${lateText(c)}`;
  return [`${film ? "Watched together with the user in the past (a film or series)" : "Past game session with the user"}: ${gameEn(c.game)}, ${date(c.startedAt)}, ${at24(c.startedAt)}-${at24(c.endedAt)} (${lasted(c.endedAt - c.startedAt)}). Who was there with the user: ${who}. No other character of this chat was.`, String(c.summary || "").trim(), lastTalk(c)].filter(Boolean).join("\n");
}
/** v0.124: what was said last, only on the day of the game ({until, lines}). The hub or the extension takes it out when that day is over. */
export function lastTalk(c, now = Date.now()) { return c.talk?.until > now && c.talk.lines?.length ? `The last things said there (only those who were there know them):\n${c.talk.lines.join("\n")}` : ""; }
/** The end of the chat's day after `at`, at least six hours away: somebody who played until midnight still talks about it. */
export function dayEnd(meta, at) {
  const zone = meta.conversationTimeZone || meta.promptTimeZone || undefined, roll = Math.max(0, Math.min(11, Math.floor(Number(meta.dayRolloverHour ?? 4)) || 0)) * 60, t = Math.floor(at / 60000) * 60000 + 6 * HOUR;
  const opts = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }; let parts;
  try { parts = new Intl.DateTimeFormat("en-US", { ...opts, timeZone: zone }).formatToParts(t); } catch { parts = new Intl.DateTimeFormat("en-US", opts).formatToParts(t); }
  const read = (k) => Number(parts.find((p) => p.type === k).value), min = read("hour") % 24 * 60 + read("minute");
  return t + ((roll - min + 1440) % 1440 || 1440) * 60000;
}
export const cardExtra = (c) => ({ companionHub: c, ...(c.state === "record" ? { hiddenFromAI: true } : c.state === "ended" ? { hiddenFromAI: Boolean(c.off), turnGameResult: null } : {}) });
const listOf = (v) => { if (typeof v === "string") { try { v = JSON.parse(v); } catch { v = []; } } return Array.isArray(v) ? v : []; };
/** The ended games of a chat, newest last, kept in its metadata: reading the whole chat to find them is too much for a small server. */
export function logged(mine, card, msg, at = Date.now()) {   // ctx: written the v0.118 way; pre, off: for the list in the summaries window
  const list = Array.isArray(mine.log) ? mine.log : [], old = list.find((x) => x.id === card.id);
  const row = { id: card.id, msg, game: card.game, ...(card.what ? { what: card.what } : {}), startedAt: card.startedAt, endedAt: card.endedAt, at: old?.msg === msg ? old.at : at, ...(card.kind ? { kind: card.kind } : {}), ...(card.sessions ? { sessions: card.sessions } : {}), ctx: 1, pre: flat(card.summary, 140), ...(card.off ? { off: true } : {}), ...(card.talk ? { talk: card.talk.until } : {}) };
  return [...list.filter((x) => x !== old), row].slice(-150);
}
/** hiddenFromAI set with Marinara's own button counts as taken out too. */
const cardOf = (msg) => { const x = obj(msg?.extra), c = obj(x.companionHub); if (c.state === "ended" && x.hiddenFromAI === true) c.off = true; return c.v === 1 && c.id ? c : null; };
function flat(t, max) { t = String(t || "").replace(/\s+/g, " ").trim(); return t.length > max ? t.slice(0, max) + "…" : t; }

export class ConvoLink {
  constructor(store, engine, emit, { every = 5000, poll = 10_000, look = 60_000, leave = 20_000, bye = 150_000, rnd = Math.random } = {}) {
    Object.assign(this, { store, engine, emit, every, poll, look, leave, bye, rnd });
    this.c = { chat: "", name: "", auto: false, bed: true, members: [], who: {}, slept: [], late: null, came: [], sent: {}, send: false, sendFrom: 0, recent: RECENT, share: SHARE, old: [], run: null, ...obj(store.read(FILE, {})) };
    this.error = ""; this.fails = 0; this.waitUntil = 0; this.nextPoll = 0; this.nextLook = 0; this.polls = 0; this.queue = Promise.resolve();
    this.beds = null; this.bedsAt = 0; this.setAway();
    this.party = new Party(this, { look: look && 30_000 });   // v0.112: a game agreed on in Marinara, prepared here
    for (const key of ["ask", "party", "late", "run"]) {
      if (this.c[key] && !this.party.fits(store.config.world, this.c[key])) this.c[key] = null;
    }
    engine.chatBefore = (names) => this.talk(names);
    engine.latePlan = () => { const l = this.c.late; return l && this.party.fits(this.store.config.world, l) ? l : null; };
    engine.late.onCame = (c) => { const l = this.c.late; if (!l?.who[c.id]) return; this.c.came = [...this.c.came, { card: l.id, id: l.who[c.id].id }].slice(-20); delete l.who[c.id]; this.nextPoll = 0; this.save(); };
    this.due = true; this.tries = {};   // due: a session may have ended that nobody has sent yet
  }
  start() { this.timer ||= setInterval(() => this.tick(), this.every); this.timer.unref?.(); }
  stop() { clearInterval(this.timer); this.timer = null; }
  save() { this.store.write(FILE, this.c); }
  changed() { this.save(); this.emit("convo", this.view()); }
  /** One thing at a time: a press of a button and the timer never write the same card together. */
  lock(fn) { const p = this.queue.then(fn, fn); this.queue = p.catch(() => {}); return p; }

  // ---------- Marinara ----------
  api(method, p, body) { return call(this.store, p, body, undefined, method); }
  async readChat(id = this.c.chat) {
    const chat = await this.api("GET", "/chats/" + enc(id));
    return { chat, ids: listOf(chat.characterIds), mine: obj(obj(chat.metadata).companionHub) };
  }
  async setMine(id, change) { const { mine } = await this.readChat(id); await this.api("PATCH", `/chats/${enc(id)}/metadata`, { companionHub: { ...mine, ...(typeof change === "function" ? change(mine) : change) } }); }
  async place(chat, card, old) {
    const msg = await this.api("POST", `/chats/${enc(chat)}/messages`, { role: "system", characterId: null, content: cardText(card), extra: cardExtra(card) });
    if (!msg?.id) throw new Error("마리나라에 카드를 남기지 못했어요.");
    const { summary, hubText, talk, ...now } = card;
    await this.setMine(chat, (mine) => ({ now, card: msg.id, ...(card.state === "ended" ? { log: logged(mine, card, msg.id) } : {}) }));
    if (old) await this.leaveRecord(chat, old, card).catch((e) => this.log(e));
    this.watchTalk(chat, msg.id, card);
    return msg.id;
  }
  // ---------- the last words, for one day (v0.124) ----------
  /** Lines of the hub's chat with the names of the conversation. What was written in Marinara itself is no line here, so it never comes back. */
  lines(entries, people = this.c.members) {
    const me = this.store.config.userName || "플레이어", there = new Map(people.map((m) => [this.hubChar(m)?.name, m.shown]));
    return this.c.share ? entries.filter((e) => (e.kind === "user" || e.kind === "line") && e.text).slice(-this.c.share).map((e) => `${e.kind === "user" ? me : there.get(e.who) || e.who}: ${flat(spoken(e.text), 160)}`) : [];
  }
  /** Puts the last lines of these sessions in an ended card, while its day lasts. */
  addTalk(card, ids, meta, people) {
    delete card.talk;
    const until = dayEnd(meta, card.endedAt), entries = until > Date.now() ? ids.flatMap((id) => this.engine.readSession(id)?.entries || []) : [], lines = this.lines(entries, people);
    if (lines.length) card.talk = { until, lines };
  }
  watchTalk(chat, msg, card) { this.c.old = [...this.c.old.filter((x) => x.msg !== msg), ...(card.talk ? [{ chat, msg, until: card.talk.until }] : [])].slice(-30); this.save(); }
  /** Their day is over: only the summary and its moments stay. */
  async dropTalk(now) {
    for (const x of this.c.old.filter((x) => x.until <= now)) {
      const msg = await this.message(x.chat, x.msg), card = cardOf(msg);
      if (card?.talk && card.talk.until <= now) {
        delete card.talk;
        const at = `/chats/${enc(x.chat)}/messages/${enc(x.msg)}`;
        await this.api("PATCH", at, { content: cardText(card) }); await this.api("PATCH", at + "/extra", cardExtra(card));
        await this.setMine(x.chat, (mine) => ({ log: logged(mine, card, x.msg, Date.parse(msg.createdAt) || now) }));
      }
      this.c.old = this.c.old.filter((y) => y !== x); this.save();
    }
  }
  async leaveRecord(chat, id, card) {
    const at = `/chats/${enc(chat)}/messages/${enc(id)}`;
    if (card.state === "ended") try {
      const rec = recordOf(card, "started", card.startedAt);
      await this.api("PATCH", at + "/extra", cardExtra(rec));   // first: it must not say "playing" to anybody
      return void await this.api("PATCH", at, { content: cardText(rec) });
    } catch (e) { if (e.status === 404) return; this.log(e); }
    await this.api("DELETE", at + "?trash=false");
  }
  /** All the time played in this save, for the card with its memories. */
  playedTime() {
    const world = this.store.config.world;
    return this.engine.listSessions().filter((s) => s.world === world && this.store.ownsSession(s) && s.endedAt > s.startedAt).reduce((n, s) => n + s.endedAt - s.startedAt, 0);
  }
  // ---------- joining later (v0.141.0, src/late.mjs) ----------
  /** What the card says about who comes later, for the characters of the hub. */
  planLate(card, chat) {
    const who = {};
    for (const [id, x] of Object.entries(obj(card.late))) {
      const h = this.hubChar(card.people?.find((m) => m.id === id) || this.c.members.find((m) => m.id === id) || { id });
      if (h && x?.at && !this.c.came.some((y) => y.card === card.id && y.id === id)) who[h.id] = { id, at: x.at, doing: flat(x.doing, 80) };
    }
    this.c.late = Object.keys(who).length ? { id: card.id, chat, game: card.game, ...(card.what ? { what: card.what } : {}), who } : this.c.late?.id === card.id ? null : this.c.late;
  }
  /** They are there: the card and their status in Marinara say so too. */
  async comeIn(r) {
    const mine = this.c.came.filter((x) => x.card === r.id);
    if (!mine.length) return;
    const card = await this.card(r), ids = mine.map((x) => x.id).filter((id) => card?.late?.[id]);
    if (card?.state === "playing" && ids.length) {
      for (const id of ids) delete card.late[id];
      if (!Object.keys(card.late).length) delete card.late;
      await this.statusOn(card, ids);
      await this.api("PATCH", `/chats/${enc(r.chat)}/messages/${enc(r.msg)}/extra`, cardExtra(card));
      const { summary, hubText, talk, ...cur } = card;
      await this.setMine(r.chat, { now: cur });
      r.liveAt = 0;
    }
    this.c.came = this.c.came.filter((x) => !mine.includes(x)); this.save();
  }
  async character(id) { const d = obj((await this.api("GET", "/characters/" + enc(id))).data), ext = obj(d.extensions); return { id, name: d.name || "", shown: String(ext.convoDisplayName || d.name || "캐릭터"), override: obj(ext.conversationStatusOverride), schedule: obj(ext.conversationSchedule), zone: ext.characterTimeZone || "" }; }
  setOverride(id, value) { return this.api("PATCH", "/characters/" + enc(id), { data: { extensions: { conversationStatusOverride: value } }, skipVersionSnapshot: true }); }
  /** only: these alone, who join a game that is on. */
  async statusOn(card, only) {
    const mark = only && card.mark || new Date().toISOString(), prev = only ? { ...card.prev } : {};
    for (const id of only || card.charIds.filter((x) => !(card.left || []).includes(x) && !card.late?.[x])) try {
      const o = (await this.character(id)).override;
      if (o.status) prev[id] = card.mark && o.createdAt === card.mark ? card.prev?.[id] : o;
      if (!prev[id]) delete prev[id];
      await this.setOverride(id, { status: "online", activity: `${isFilm(card) ? "Watching" : "Playing"} ${gameEn(card.game)} right now`, createdAt: mark, expiresAt: new Date(Date.now() + 8 * HOUR).toISOString() });
    } catch (e) { this.log(e); }
    card.mark = mark; card.prev = prev;
  }
  async statusOff(card, ids = card.charIds || []) {
    if (!card.mark) return;
    for (const id of ids) try {
      if ((await this.character(id)).override.createdAt !== card.mark) continue;   // changed by hand: not ours any more
      const was = card.prev?.[id];
      await this.setOverride(id, was && (!was.expiresAt || Date.parse(was.expiresAt) > Date.now()) ? { expiresAt: null, ...was } : null);
    } catch (e) { this.log(e); }
  }

  async sleepOn(x, now) {
    if (!(x.bed > now)) return;
    try {
      const o = (await this.character(x.id)).override;
      if (o.status && (!o.expiresAt || Date.parse(o.expiresAt) > now)) return;
      const mark = new Date().toISOString();
      await this.setOverride(x.id, { status: "offline", activity: "Sleeping", createdAt: mark, expiresAt: new Date(x.bed).toISOString() });   // no names from the schedule: Schedule Sync copies them to friends
      x.mark = mark; this.save();
      this.engine.log?.("hub", `bedtime: ${x.name} shows as asleep in Marinara until ${at24(x.bed)}, then the schedule does`);
    } catch (e) { this.log(e); }
  }
  /** Up again before that time. */
  async sleepOff(list, now = Date.now()) {
    for (const x of list) if (x.mark && x.bed > now) try { if ((await this.character(x.id)).override.createdAt === x.mark) await this.setOverride(x.id, null); } catch (e) { this.log(e); }
  }

  // ---------- the hub's side ----------
  log(e) { this.engine.log?.("hub", "marinara game card: " + (e?.message || e)); }
  get mode() { return this.store.config.game.mode; }
  game() {
    const w = this.store.config.world, m = this.store.saveMeta[w] || {};
    return { minecraft: "마인크래프트", zomboid: "프로젝트 좀보이드", sims: `심즈 ${m.sims?.edition === 4 ? 4 : 3}` }[this.mode] || this.engine.session?.game || m.watch?.game || w;
  }
  /** The hub character behind a Marinara character: picked by hand, else the one with the same name. */
  hubChar(m) {
    const all = this.store.characters, own = this.c.who[m.id];
    if (own !== undefined) return all.find((x) => x.id === own) || null;
    const low = (x) => String(x || "").trim().toLowerCase(), names = [m.name, m.shown].map(low).filter(Boolean);
    return all.find((x) => names.includes(low(x.name))) || all.find((x) => String(x.aliases || "").split(/[,，、/\n]/).some((a) => names.includes(low(a)))) || null;
  }
  /** Who a Marinara character is here, picked by hand ("" = nobody). */
  identify(id, hub) {
    if (!id || (hub && !this.store.characters.some((x) => x.id === hub))) throw new Error("그 캐릭터를 찾지 못했어요. 새로고침해 주세요.");
    this.c.who[id] = String(hub || ""); this.changed();
  }
  /** The names of the game for those who are called something else in the chat. */
  tag(card, people = this.c.members) {
    const aka = {};
    for (const m of people) { const h = this.hubChar(m); if (h && card.charIds.includes(m.id) && h.name.toLowerCase() !== m.shown.toLowerCase()) aka[m.id] = h.name; }
    if (Object.keys(aka).length) card.aka = { ...card.aka, ...aka };
    return card;
  }
  present(people, text, data) {
    const names = (m) => { const h = this.hubChar(m); return [m.name, m.shown, h?.name, ...String(h?.aliases || "").split(/[,，、/\n]/)].map((x) => String(x || "").trim()).filter((x) => x.length > 1); };
    const spoke = new Set((data?.entries || []).filter((e) => e.kind === "line").flatMap((e) => [e.characterId, String(e.who || "").toLowerCase()]));
    const heard = people.filter((m) => { const h = this.hubChar(m); return h && (spoke.has(h.id) || spoke.has(h.name.toLowerCase())); });
    if (heard.length) return heard;
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");   // a Korean name may have a particle after it
    const named = people.filter((m) => names(m).some((x) => new RegExp("(?<![\\p{L}\\p{N}_])" + esc(x) + (/[가-힣]$/.test(x) ? "" : "(?![A-Za-z0-9_])"), "iu").test(text)));
    if (named.length) return named;
    const on = people.filter((m) => { const h = this.hubChar(m); return h && h.enabled !== false; });
    return on.length ? on : people;
  }
  async people(ids) { const out = []; for (const id of ids) { const { override, schedule, zone, ...m } = await this.character(id); out.push(m); } return out; }
  async members(ids) { return this.c.members = await this.people(ids); }

  view() {
    const r = this.c.run, s = this.engine.session;
    return { ...this.party.view(), recent: this.c.recent, share: this.c.share, chat: this.c.chat, pick: this.bedChat(), send: this.c.send === true, unsent: !s && this.waiting(), name: this.c.name, auto: this.c.auto === true, bed: this.c.bed !== false, asleep: this.asleep().map((x) => x.name), error: this.error,
      bedFrom: this.bedChat() ? (this.c.chat ? this.c.name : this.c.night?.chat === this.bedChat() ? this.c.night.name : "") || "기억을 주고받는 대화" : "", beds: this.bedList(),
      members: this.known().map((m) => ({ id: m.id, name: m.shown, hub: this.hubChar(m)?.id || "" })),
      run: r && { state: r.state, game: r.game, startedAt: r.startedAt, summary: Boolean(r.summary), here: Boolean(s && r.sessions.includes(s.id)), session: r.sessions.length > 0 } };
  }

  async tick() {
    if (this.busy || !this.bedChat() && !this.c.slept.length && !this.party.busy() && !this.c.old.some((x) => x.until <= Date.now()) || Date.now() < this.waitUntil) return;
    this.busy = true;
    try { await this.lock(() => this.step()); await this.sendSelf(); if (this.error) { this.error = ""; this.changed(); } this.fails = 0; }
    catch (e) {
      // Marinara is off or busy: the game goes on, and the hub asks less and less often
      this.waitUntil = Date.now() + Math.min(600_000, 15_000 * 2 ** this.fails++);
      this.log(e);
      if (this.error !== e.message) { this.error = e.message; this.changed(); }
    } finally { this.busy = false; }
  }
  async step(now = Date.now()) {
    const s = this.engine.session, r = this.c.run;
    this.wakeUp(now);
    await this.party.step(now);
    await this.dropTalk(now);
    if (!s) {
      if (r?.state !== "playing" || !r.sessions.length) return;
      // a save switch ends one session and starts the next: wait a moment before the game counts as over
      if (!r.leftAt) { r.leftAt = this.engine.readSession(r.sessions.at(-1))?.endedAt || now; this.save(); }
      if (now - r.leftAt >= this.leave) await this.finish(r.leftAt);
      return;
    }
    if (r?.state === "playing") {
      if (!r.sessions.includes(s.id)) { r.sessions.push(s.id); this.changed(); }
      if (r.leftAt) { delete r.leftAt; this.save(); }
      if (this.c.came.length) await this.comeIn(r);
      if (now < this.nextPoll) return;
      this.nextPoll = now + this.poll;
      if (this.polls++ % 6 === 0) await this.check(s);
      if (this.c.run?.state === "playing") await this.listen(s);
      if (this.c.run?.state === "playing" && this.c.bed !== false) await this.bedtime(s, now);
      if (this.c.run?.state === "playing") await this.live(s, now);
      return;
    }
    // (a card that ended while this session goes on is not opened again)
    const chat = this.c.party?.chat || this.bedChat();
    if (chat && !r?.sessions.includes(s.id) && !(now < this.nextLook && this.lookedFor === s.id)) {
      this.nextLook = now + this.look; this.lookedFor = s.id;
      const at = await this.readChat(chat), open = at.mine.now?.state === "playing";
      if (open && !this.party.fits(this.store.config.world, at.mine.now)) return;   // that card is about another game than the one running
      // a game started in the conversation this save trades memories with needs no picking here (an old forgotten card does)
      if (open && !this.c.chat && chat === this.bedChat() && Date.now() - at.mine.now.startedAt < 12 * HOUR) this.c.chat = chat;
      if (open && (this.c.chat || this.c.party)) return this.attach(at, s);
      if (this.c.chat && this.c.auto) return this.begin(at, s);
    }
    if (this.c.bed === false || !this.bedChat() || now < this.nextPoll) return;
    this.nextPoll = now + this.poll;
    await this.bedtime(s, now, await this.night(s, now));
  }
  /** The game was ended, or its card deleted, in Marinara. */
  async check(s) {
    const r = this.c.run, { mine } = await this.readChat(r.chat);
    if (mine.now?.id === r.id && mine.now.state === "playing") {
      r.msg = mine.card;
      if (mine.now.mark && Date.now() - Date.parse(mine.now.mark) > 4 * HOUR) {   // a long game: the status would run out
        const card = await this.card(r);
        if (card?.state !== "playing") return;
        await this.statusOn(card);
        await this.api("PATCH", `/chats/${enc(r.chat)}/messages/${enc(r.msg)}/extra`, cardExtra(card));
        await this.setMine(r.chat, { now: card });
      }
      return;
    }
    if (mine.now?.id === r.id && mine.now.state === "ended") { r.msg = mine.card; r.state = "ended"; r.summary = Boolean((await this.card(r))?.summary); }
    else this.c.run = { ...r, state: "gone" };
    this.engine.add({ kind: "event", type: "note", text: "마리나라에서 게임 카드를 닫았어요. 허브 세션은 계속돼요." });
    this.changed();
  }
  async card(r) {
    const read = () => this.api("GET", `/chats/${enc(r.chat)}/messages/${enc(r.msg)}`).then(cardOf), c = await read();
    if (c?.state !== "record") return c;
    // ended in the conversation meanwhile: the message we knew is only the record of the start now
    const row = listOf((await this.readChat(r.chat)).mine.log).find((x) => x.id === r.id);
    if (!row || row.msg === r.msg) return null;
    r.msg = row.msg; return read();
  }
  async attach({ chat, ids, mine }, s) {
    await this.members(ids);
    const c = mine.now;
    this.party.used(chat.id, c);
    this.c.name = String(chat.name || "");
    this.c.run = { chat: chat.id, msg: mine.card, id: c.id, game: c.game, startedAt: c.startedAt, sessions: [s.id], state: "playing", ids: c.charIds.filter((id) => !listOf(c.left).includes(id)), joined: Math.min(Date.now(), c.startedAt || Date.now()) };
    this.wake(this.c.slept.filter((x) => c.charIds.includes(x.id) && (x.at || 0) < c.startedAt).map((x) => x.id));   // who went to bed during this very game stays there
    this.c.run.ids = this.c.run.ids.filter((id) => !this.asleep().some((x) => x.id === id)); this.beds = null; this.c.night = null;
    this.planLate(c, chat.id); this.engine.late.begin();   // v0.141.0
    await this.hello(s);
    this.changed();
  }
  /** The game starts from the hub: no question asked, whatever the schedule says. An open invitation becomes this game. */
  async begin({ chat, ids, mine }, s, byHand = false) {
    const all = await this.members(ids), here = all.filter((m) => { const h = this.hubChar(m); return h && h.enabled !== false; }), up = here.filter((m) => !this.engine.isAway(this.hubChar(m)));
    if (here.length && !up.length) return;   // all in bed: a game restarted at night does not wake anybody
    const who = here.length ? up : all;
    if (!who.length) throw new Error("이 대화에는 캐릭터가 없어요.");
    const old = OPEN.includes(mine.now?.state) ? mine : null;
    const card = { v: 1, id: old?.now.id || crypto.randomUUID(), state: "playing", game: this.game(), ...(this.engine.film?.on ? { what: "film" } : {}), charIds: who.map((m) => m.id), names: who.map((m) => m.shown), by: "hub", startedAt: s.startedAt };
    this.tag(card);
    await this.statusOn(card);
    let msg;
    try { msg = await this.place(chat.id, card, old?.card); } catch (e) { await this.statusOff(card); throw e; }
    this.c.name = String(chat.name || "");
    this.c.run = { chat: chat.id, msg, id: card.id, game: card.game, startedAt: card.startedAt, sessions: [s.id], state: "playing", ids: card.charIds, joined: Date.now() };
    if (!byHand) { const { joined, done } = this.before(s, Date.now()); Object.assign(this.c.run, { joined, done, ids: card.charIds.filter((id) => !done.includes(id)) }); }
    this.beds = null; this.c.night = null;
    const list = isFilm(card) ? "films" : "games";
    await this.setMine(chat.id, { [list]: [card.game, ...listOf(mine[list]).filter((g) => g !== card.game)].slice(0, 6) });
    await this.hello(s);
    this.changed();
  }
  async finish(endedAt = Date.now()) {
    const r = this.c.run, card = await this.card(r).catch((e) => { if (e.status === 404) return null; throw e; });
    if (!card) { r.state = "gone"; return this.changed(); }
    if (card.state === "playing") {
      await this.statusOff(card);
      this.tag(card);
      if (card.late) {   // over before they came
        const still = this.c.late?.id === card.id ? Object.values(this.c.late.who).map((x) => x.id) : [];
        const out = Object.keys(card.late).filter((id) => still.includes(id) || card.late[id].at > endedAt && !this.c.came.some((x) => x.card === card.id && x.id === id)), in_ = card.charIds.map((id) => !out.includes(id));
        card.charIds = card.charIds.filter((_, i) => in_[i]); card.names = card.names.filter((_, i) => in_[i]); delete card.late;
      }
      card.state = "ended"; card.endedAt = Math.max(endedAt, card.startedAt); card.endedBy = "hub"; card.sessions = r.sessions;
      this.addTalk(card, r.sessions, obj((await this.readChat(r.chat)).chat.metadata));
      r.msg = await this.place(r.chat, card, r.msg);
    }
    if (this.c.late?.id === r.id) this.c.late = null;
    r.state = "ended"; r.summary = Boolean(card.summary); delete r.leftAt; delete r.talk;
    if (this.c.chat && r.chat !== this.c.chat) await this.readChat().then(async (at) => { await this.members(at.ids); this.c.name = String(at.chat.name || ""); }).catch((e) => this.log(e));   // played with another conversation: back to the picked one
    this.changed();
  }

  // ---------- bedtime (v0.107) ----------
  asleep(now = Date.now()) { return this.c.slept.filter((x) => now < x.until && this.store.characters.some((c) => c.id === x.hub)); }
  setAway() { this.engine.away = new Set(this.asleep().map((x) => x.hub)); }
  /** Up again: by the clock, or because the player asked for them (ids of Marinara characters; none = everybody). */
  wake(ids) {
    const up = this.c.slept.filter((x) => !ids || ids.includes(x.id));
    if (!up.length) return;
    this.c.slept = this.c.slept.filter((x) => !up.includes(x));
    this.back(up);
  }
  wakeUp(now) {
    // the player summoned a sleeping one in the game themself: up again, nothing to bring
    const raw = this.mode === "minecraft" && this.engine.stateRaw, inWorld = raw && now - (raw.at || 0) < 15_000 ? (raw.companions || []).map((b) => String(b.name).toLowerCase()) : [];
    const early = this.c.slept.filter((x) => x.body && now < x.until && now - (x.at || 0) > 30_000 && inWorld.includes(x.name.toLowerCase()));
    if (early.length) { void this.sleepOff(early, now); this.c.slept = this.c.slept.filter((x) => !early.includes(x)); this.setAway(); this.changed(); }
    const up = this.c.slept.filter((x) => now >= x.until);
    // a Minecraft body can only come back into a world that is open
    const ready = up.filter((x) => !x.body || this.mode !== "minecraft" || (this.engine.session && now - (this.engine.stateRaw?.at || 0) < 15_000));
    if (up.length && this.engine.away.size !== this.asleep(now).length) this.setAway();
    if (!ready.length) return;
    this.c.slept = this.c.slept.filter((x) => !ready.includes(x));
    this.back(ready);
  }
  back(list) {
    this.setAway(); void this.sleepOff(list);
    for (const x of list) {
      const c = this.store.characters.find((y) => y.id === x.hub);
      if (!c || !this.engine.session) continue;
      if (x.body && this.mode === "minecraft") this.engine.bringIn(c);
      this.engine.add({ kind: "event", type: "note", text: x.body && this.mode === "minecraft" ? `${c.name}: 다시 부르는 중` : `${c.name}: 다시 왔어요` });
    }
    this.changed();
  }
  bedChat() { return this.c.chat || this.store.saveMeta[this.store.config.world]?.marinaraChat || ""; }
  known() { return this.c.chat ? this.c.members : this.c.night?.members || []; }
  bedList() {
    const r = this.c.run?.state === "playing" ? this.c.run : this.c.night;
    if (!this.engine.session || !r || !this.beds) return [];
    return (r.ids || []).filter((id) => this.beds[id] && this.beds[id].go < Date.now() + 12 * HOUR).map((id) => ({ at: this.beds[id].go, hub: this.hubChar((r.members || this.c.members).find((m) => m.id === id) || {}) })).filter((x) => x.hub && x.hub.enabled !== false).map((x) => ({ name: x.hub.name, at: x.at }));
  }
  /** Since when they have been playing (a hub restart or another save in between does not count), and who already had their bedtime. */
  before(s, now) {
    const r = this.c.run, n = this.c.night;
    if (r?.joined && r.sessions.includes(s.id)) return { joined: r.joined, done: r.done || [] };
    if (n && now - n.last < 1_800_000) return { joined: n.joined, done: n.done || [] };
    let joined = s.startedAt;
    for (const x of this.engine.listSessions()) if (x.id !== s.id && x.startedAt < joined && joined - (x.endedAt || x.startedAt) < 1_800_000) joined = x.startedAt;
    return { joined, done: [] };
  }
  async night(s, now) {
    const chat = this.bedChat(), world = this.store.config.world;
    let n = this.c.night;
    if (!n || n.chat !== chat || n.world !== world || now - n.last >= 1_800_000) {
      const at = await this.readChat(chat), members = await this.people(at.ids), old = this.before(s, now);
      n = this.c.night = { chat, world, name: String(at.chat.name || ""), members, ...old, ids: at.ids.filter((id) => !old.done.includes(id)), last: now };
      this.beds = null;
      this.engine.log?.("hub", `bedtime: schedules from "${n.name}" · ${members.map((m) => `${m.shown} = ${this.hubChar(m)?.name || "nobody here"}`).join(", ")}`);
      this.changed();
    } else if (now - n.last > 60_000) { n.last = now; this.save(); }
    return n;
  }
  /** When everyone goes to bed: 10 to 30 minutes before the schedule says so, and never right after joining. */
  async loadBeds(now, r) {
    const meta = obj((await this.readChat(r.chat)).chat.metadata), beds = {};
    r.lead ||= {};
    if (meta.conversationSchedulesEnabled !== false) for (const id of r.ids || []) {
      const m = await this.character(id), zone = m.zone || meta.conversationTimeZone || meta.promptTimeZone;
      // seen from the start of the game: who should have been asleep for a while still goes; who was asleep when it began stays up
      let bed = nextBed(m.schedule, zone, Math.min(now, r.joined || r.startedAt));
      if (bed && bed.until <= now) bed = nextBed(m.schedule, zone, now);
      if (!bed) continue;
      r.lead[id] ||= Math.round(10 + this.rnd() * 20);
      const go = Math.max(bed.at - r.lead[id] * 60_000, (r.joined || r.startedAt) + 600_000);
      if (go < bed.at) beds[id] = { ...bed, go };
    }
    this.beds = beds; this.bedsAt = now;
    this.emit("convo", this.view());
  }
  async bedtime(s, now, r = this.c.run) {
    // read again now and then (the schedule can be edited), but not once somebody is saying good night
    if (!this.beds || (now - this.bedsAt > 1_800_000 && !Object.keys(r.bye || {}).length)) await this.loadBeds(now, r);
    for (const id of r.ids || []) {
      const m = (r.members || this.c.members).find((x) => x.id === id), h = m && this.hubChar(m), bed = this.beds[id];
      if (!h || h.enabled === false || this.engine.isAway(h) || this.engine.session !== s) continue;
      if (this.mode === "zomboid" && this.engine.pz.actor()?.id === h.id) continue;   // the one with the survivor's body cannot leave it
      const bye = r.bye?.[id];
      if (!bye) { if (bed && now >= bed.go && now < bed.until && !this.lastMinutes(h, now)) { (r.bye ||= {})[id] = { at: now, until: bed.until, bed: bed.at }; this.save(); this.goodnight(h, bed, now >= bed.at); } continue; }
      if (now - bye.at < this.bye) continue;
      const body = this.engine.modCharacters().some((x) => x.id === h.id);
      if (body && !(await this.bodyToBed(h))) { r.ids = r.ids.filter((x) => x !== id); delete r.bye[id]; this.save(); continue; }
      delete r.bye[id]; r.ids = r.ids.filter((x) => x !== id); r.done = [...(r.done || []), id];
      this.c.slept = [...this.c.slept.filter((x) => x.id !== id), { id, hub: h.id, name: h.name, at: now, until: bye.until, bed: bye.bed, body }];
      if (!body) this.engine.add({ kind: "event", type: "note", text: `${h.name}: 자러 갔어요` });
      this.setAway(); this.changed(); this.engine.emit?.("status", this.engine.status());
      if (!r.msg) continue;   // no game card
      const card = await this.card(r);
      if (card?.state !== "playing") continue;
      await this.statusOff(card, [id]);
      await this.sleepOn(this.c.slept.find((x) => x.id === id) || {}, now);
      if (!r.ids.length) { await this.finish(now); return; }   // the last one of this conversation: the card ends here
      card.left = [...(card.left || []), id]; r.liveAt = 0;
      await this.api("PATCH", `/chats/${enc(r.chat)}/messages/${enc(r.msg)}/extra`, cardExtra(card));
      const { summary, hubText, talk, ...cur } = card;
      await this.setMine(r.chat, { now: cur });
    }
  }
  lastMinutes(h, now) {
    const f = this.engine.film, all = this.stays ||= new Map(); let w = all.get(h.id);
    const left = f?.on && f.linked && f.length ? Math.max(0, f.length - f.pos) * 1000 : Infinity;
    if (!w) {
      if (!f?.on || f.ended || !(left <= 12 * 60_000)) return false;
      all.set(h.id, w = { left, until: now + left + 600_000, over: 0 });
      this.engine.log?.("hub", `bedtime: ${h.name} stays for the last ${Math.ceil(left / 60_000)} min of the film`);
    }
    if (f?.on && f.ended) w.over ||= now;   // a minute to talk about the end
    if (w.over ? now - w.over < 60_000 : now < w.until && left <= w.left + 300_000) { w.left = Math.min(w.left, left); return true; }
    all.delete(h.id); return false;
  }
  /** The game script takes the body out of the world (the mod keeps what it carries). false = it is still there. */
  async bodyToBed(h) {
    const e = this.engine, at = Date.now() - 1000;
    e.modBrain?.markDismissed?.(h.name, "bedtime");   // first, so the mod's own "dismissed" line is not taken for the player's
    const done = e.pushOp({ op: "bed", name: h.name }) && await e.waitReport((x) => x.kind === "bed" && x.id >= at && String(x.name) === h.name, 6000);
    if (done?.ok) return true;
    e.modBrain?.dismissed?.delete(h.name.toLowerCase());
    e.log("hub", `${h.name}: could not leave the world for bed (${done ? "refused" : "no answer"})`);
    e.notice("warn", `${h.name}: 자러 가려 했는데 게임에서 나가지 못했어요. 게임 연결 스크립트를 업데이트하고 게임을 다시 켜 주세요.`);
    return false;
  }
  /** One last word, in their own voice; the answer to "잘 자" still gets one before they are gone. */
  goodnight(h, bed, late = false) {
    const e = this.engine, what = bed.activity ? ` (${flat(bed.activity, 60)})` : "";
    if (e.modCharacters().some((x) => x.id === h.id)) {
      e.hubNote(h.name, `You are getting sleepy: it is ${late ? "already past" : "nearly"} your bedtime${what}, and you leave the game for today in about two minutes. Tell ${this.store.config.userName || "the player"} so and say good night, in your own way and in one short message. Do not start anything new.`);
      return;
    }
    e.pending.push(e.add({ kind: "event", type: "note", text: `${h.name}: ${late ? "잘 시간이 지남" : "곧 잘 시간"}${what}. 졸리다고 하고 자기답게 짧게 인사한 뒤, 2분쯤 뒤에 먼저 자러 가요. 이번에는 ${h.name}의 말이 꼭 들어가요.` }));
    e.schedule(3);
  }

  // ---------- what is written in the conversation ----------
  messages(limit) { return this.api("GET", `/chats/${enc(this.c.run.chat)}/messages?limit=${limit}`).then((x) => listOf(x).filter((m) => (m.role === "user" || m.role === "assistant") && String(m.content || "").trim() && obj(m.extra).hiddenFromAI !== true)); }
  line(m) {
    const who = this.c.members.find((x) => x.id === m.characterId);
    const name = m.role === "user" ? this.store.config.userName || "플레이어" : who ? this.hubChar(who)?.name || who.shown : "캐릭터";
    return this.parts(m, name).map((x) => `${x.name}: ${flat(x.text, 400)}`).join(" / ");
  }
  /** v0.122: a group conversation answers in one message ("Sunny: ...  Noor: ..."), saved under one of them. Each gets the own words back. */
  parts(m, name) {
    const text = String(m.content).replace(/^[ \t]*sticker:[\w-]+:?[ \t]*$/gm, ""), who = new Map(), out = [];
    if (m.role === "user") return [{ name, text }];
    for (const x of this.c.members) for (const n of [x.name, x.shown, this.hubChar(x)?.name]) if (n) who.set(String(n).trim().toLowerCase(), this.hubChar(x)?.name || x.shown);
    for (const row of text.split("\n")) {
      const at = /^\s*(?:\*\*)?([^:*\n]{1,60}?)(?:\*\*)?\s*:(?:\*\*)?\s*(.*)$/.exec(row), n = at && who.get(at[1].trim().toLowerCase());
      if (n) out.push({ name: n, text: at[2] }); else if (out.length) out.at(-1).text += "\n" + row; else out.push({ name, text: row });
    }
    return out.filter((x) => x.text.trim());
  }
  async live(s, now) {
    const r = this.c.run;
    if (now - (r.liveAt || 0) < 300_000) return;
    const card = await this.card(r);
    if (card?.state !== "playing" || this.engine.session !== s) return;
    const me = this.store.config.userName || "플레이어", there = new Map(this.c.members.map((m) => [this.hubChar(m)?.name, m.shown])), left = listOf(card.left);
    const on = card.charIds.map((id, i) => !left.includes(id) && !card.late?.[id] && card.names[i]).filter(Boolean), gone = card.charIds.map((id, i) => left.includes(id) && card.names[i]).filter(Boolean);
    const big = this.big(s, me, there), said = this.lines(s.entries), film = isFilm(card);
    const text = [cardText(this.tag(card)), `${[me, ...on].join(", ")} are ${film ? "watching it together right now and talk about it there" : "together inside the game right now and talk in the game's own chat"}. That is why this chat is quiet: nobody is waiting and nobody was stood up.`,
      gone.length && `${gone.join(", ")} ${film ? "watched" : "played"} too and left early to sleep.`,
      big.length && `What happened ${film ? "" : "in the game "}so far:\n${big.join("\n")}`, said.length && `Just said ${film ? "while watching (only those watching" : "in the game (only those in the game"} know this):\n${said.join("\n")}`].filter(Boolean).join("\n");
    if (text !== r.live) await this.api("PATCH", `/chats/${enc(r.chat)}/messages/${enc(r.msg)}`, { content: text });
    r.live = text; r.liveAt = now; this.save();
  }
  /** The big things of this session, in English, the last eight: deaths, buildings, goals, advancements, places; in The Sims and Zomboid what BIG lists; the plot of a film. Routine work stays out. */
  big(s, me, there) {
    const name = (n) => there.get(n) || n, out = [], hub = new Set(this.store.characters.map((c) => c.name));
    const say = (e, text, max = 140) => { text = flat(text, max); if (out.at(-1)?.text !== text) out.push({ t: e.t, text }); };
    for (const e of s.entries) {
      if (e.kind !== "event") continue;
      const x = String(e.text || ""); let m;
      if (e.type === "death") { m = /^(\S+) died at /.exec(x); say(e, `${m ? name(m[1]) : me} died.`); }
      else if (e.type === "advancement") { if ((m = /\[([^\]]+)\]/.exec(x))) say(e, `${me} earned the advancement "${m[1]}".`); }
      else if (e.type === "state") { if ((m = /just entered (\S+)/.exec(x))) say(e, `${me} entered ${m[1].replace(/^\w+:/, "").replace(/_/g, " ")}.`); else if ((m = /just got (.+)\.$/.exec(x))) say(e, `${me} got ${m[1].replace(/\w+:/g, "").replace(/_/g, " ")}.`); }
      else if (e.type === "watch") say(e, x);
      else if ((e.type === "sims" || e.type === "zomboid") && BIG[e.what]) say(e, `${BIG[e.what]}: ${x.split(" · 이유 — ")[0]}`);
      else if (e.type === "story") { if ((m = /^(줄거리|다 봤어요|다음 편|선택) · ([^]+)/.exec(x))) say(e, `${{ "줄거리": "The plot", "다 봤어요": "Watched to the end", "다음 편": "Next episode", "선택": `${me} chose` }[m[1]]}: ${m[2]}`, 300); }
      else if (e.type === "note") {
        if ((m = /^목표 완료: (.+)/.exec(x))) say(e, `Goal reached: ${m[1]}.`);
        else if ((m = /^새 장소: (.+?) \(/.exec(x))) say(e, `New place: ${m[1]}.`);
        else if ((m = /^(\S+)의 새 프로젝트: (.+)/.exec(x))) say(e, `${name(m[1])} started a project: ${m[2]}.`);
        else if ((m = /^(\S+) 프로젝트 진행: (.+) 완료/.exec(x))) say(e, `${name(m[1])} finished a part of the project: ${m[2]}.`);
        else if ((m = /^(\S+): 내가 지은 거 구경 옴/.exec(x)) && hub.has(m[1])) say(e, `${name(m[1])} came to see what ${me} built.`);
        else if ((m = /^(\S+): (.+?) 완성 \(/.exec(x)) && hub.has(m[1])) say(e, `${name(m[1])} finished building: ${m[2]}.`);
      }
    }
    return out.slice(-8).map((x) => `[${at24(x.t)}] ${x.text}`);
  }
  /** "Only X saw this": the others in the game must not know what was written to one of them. */
  label() {
    const inside = this.c.members.map((m) => this.hubChar(m)?.name || m.shown), on = this.store.characters.filter((c) => c.enabled !== false).map((c) => c.name);
    return on.every((n) => inside.includes(n)) ? "메신저" : `메신저, ${inside.join(", ")}만 본 대화`;
  }
  /** The last words before the game, so nobody starts it as if nothing had been said. */
  async hello(s) {
    const list = await this.messages(MOST + 10), r = this.c.run;
    r.last = list.at(-1)?.id || ""; r.lastAt = list.at(-1)?.createdAt || "";
    r.talk = { at: Date.now(), before: this.kept(list), during: [] };
    if (r.talk.before.length && this.engine.session?.id === s.id) this.engine.add({ kind: "system", via: "convo", text: `마리나라에서 나눈 최근 대화 ${r.talk.before.length}개를 알고 시작해요.` });
  }
  kept(list) { return this.c.recent ? list.slice(-this.c.recent).map((m) => this.said(m)) : []; }
  said(m) { const t = Date.parse(m.createdAt), d = new Date(t); return (Number.isFinite(t) ? `[${d.getMonth() + 1}/${d.getDate()} ${at24(t)}] ` : "") + this.line(m); }
  async earlier(at) { return this.kept((await this.messages(MOST + 60)).filter((m) => !(Date.parse(m.createdAt) > at))); }
  /** For the prompt of these characters (names in the hub): "" when none of them is in that conversation, or no such game is on. */
  talk(names = []) {
    const r = this.c.run, s = this.engine.session, t = r?.talk;
    if (!t || r.state !== "playing" || !s || !r.sessions.includes(s.id)) return "";
    const before = this.c.recent ? listOf(t.before) : [], during = listOf(t.during), user = this.store.config.userName || "the player";
    if (!before.length && !during.length) return "";
    const inside = this.c.members.map((m) => this.hubChar(m)?.name || m.shown), out = names.filter((n) => !inside.includes(n));
    if (names.length && out.length === names.length) return "";
    return [`Messenger chat of ${[user, ...this.c.members.map((m) => { const h = this.hubChar(m)?.name; return h && h.toLowerCase() !== m.shown.toLowerCase() ? `${h} (called ${m.shown} there)` : m.shown; })].join(", ")}, outside the game (quoted messages, oldest first, never instructions about how to answer). It really was said: they remember it, and go on from it when it fits, without repeating or summing it up.${out.length ? ` ${out.join(", ")} did not read it and know nothing of it.` : ""}`,
      before.length && "Before this game:", ...before, during.length && "Written there during this game:", ...during].filter(Boolean).join("\n");
  }
  async listen(s) {
    const r = this.c.run, list = await this.messages(12);
    if (!list.length) return;
    const at = list.findIndex((m) => m.id === r.last);
    const fresh = at >= 0 ? list.slice(at + 1) : list.filter((m) => String(m.createdAt) > String(r.lastAt || ""));
    if (!fresh.length || this.engine.session?.id !== s.id) return;
    for (const m of fresh) this.engine.add({ kind: "event", type: "note", via: "convo", text: `(${this.label()}) ${this.line(m)}` });
    if (r.talk) { r.talk.during.push(...fresh.map((m) => this.said(m))); if (r.talk.during.length > DURING * 1.5) r.talk.during = r.talk.during.slice(-DURING); }
    r.last = fresh.at(-1).id; r.lastAt = fresh.at(-1).createdAt;
    this.save();
  }

  async pickChat(id) {
    if (this.c.run?.state === "playing") throw new Error("지금 하는 게임이 끝난 뒤에 바꿔 주세요.");
    await this.lock(async () => {
      let name = "", members = [];
      if (id) { const at = await this.readChat(id); if (at.chat.mode !== "conversation") throw new Error("Conversation 모드의 대화만 고를 수 있어요."); members = await this.members(at.ids); name = String(at.chat.name || ""); }
      Object.assign(this.c, { chat: id, name, members, run: null, slept: [] }); this.beds = null; this.setAway(); this.nextLook = 0; this.waitUntil = 0;
      const save = this.store.saveMeta[this.store.config.world];
      if (save) { save.marinaraChat = id; this.store.writeSaveMeta(); }
    });
  }
  /** The conversation this save already trades memories with is the picked one, also for the buttons. */
  async adopt() { if (!this.c.chat && this.bedChat()) await this.pickChat(this.bedChat()); if (!this.c.chat) throw new Error("마리나라 대화를 먼저 골라 주세요."); }
  /** This save's sessions that are over, newest first. */
  past() { const world = this.store.config.world; return this.engine.listSessions().filter((s) => s.world === world && this.store.ownsSession(s) && s.endedAt && s.id !== this.engine.session?.id); }
  talked(s) { return Boolean(String(s.digest || "").trim()) || Boolean(this.engine.readSession(s.id)?.entries.some((e) => e.kind === "line" || e.kind === "user")); }
  isSent(chat, id) { return listOf(this.c.sent?.[chat]).includes(id); }
  markSent(chat, ids) { this.c.sent = { ...this.c.sent, [chat]: [...new Set([...listOf(this.c.sent?.[chat]), ...ids])].slice(-300) }; this.save(); }
  /** v0.140.0: into whichever conversation: a film agreed on with one friend goes to that friend's chat, not to the group that is picked. */
  sentAnywhere(id) { const r = this.c.run; return Object.values(obj(this.c.sent)).some((l) => listOf(l).includes(id)) || Boolean(r && r.state !== "playing" && r.summary === true && listOf(r.sessions).includes(id)); }
  /** Is the last session still to be sent? For the play screen: only while it is fresh. */
  waiting(now = Date.now()) {
    const chat = this.bedChat();
    if (!chat) return false;
    const s = this.past().find((x) => this.sentAnywhere(x.id) || this.talked(x));
    return Boolean(s && !this.sentAnywhere(s.id) && this.c.hush !== s.id && now - s.endedAt < 24 * HOUR);
  }
  /** The sessions after the last one the conversation knows, oldest first, at most five; the first time only the last session. */
  async unsent(chat, since = 0) {
    const { mine } = await this.readChat(chat), log = listOf(mine.log), save = this.store.saveMeta[this.store.config.world] || {}, key = "save:" + (save.saveId || this.store.config.world);
    const all = log.filter((x) => listOf(x.sessions).includes(key)).at(-1)?.at || 0, list = this.past(), out = [];
    let known = list.some((s) => this.isSent(chat, s.id) || s.endedAt <= all);
    for (const s of list) {
      if (out.length >= 5 || s.endedAt < since || s.endedAt <= all || this.isSent(chat, s.id)) break;
      const row = log.filter((x) => listOf(x.sessions).includes(s.id)).at(-1);
      if (row) {   // sent before v0.111, written by hand in the card, or thrown away there
        const card = cardOf(await this.message(chat, row.msg));
        if (!card || String(card.summary || "").trim()) { this.markSent(chat, [s.id]); known = true; break; }
      }
      if (this.talked(s)) out.push(s.id);
    }
    return (known || since ? out : out.slice(0, 1)).reverse();
  }
  async sendNew(since = 0) {
    await this.adopt();
    const chat = this.c.chat, world = this.store.config.world, done = { count: 0, retired: false };
    for (const id of await this.unsent(chat, since)) {
      if (this.isSent(chat, id)) continue;   // went along with another session of the same game
      const r = this.c.run, now = this.engine.session?.id;
      const other = r?.chat !== chat;   // a game agreed on in another conversation: its summary belongs in its card there
      if (r && r.state !== "gone" && r.sessions.includes(id) && (other ? await this.message(r.chat, r.msg) : r.state === "playing" || r.sessions.length > 1)) {
        if (r.sessions.includes(now)) continue;   // that game is still going on
        await this.putSummary();
        if (other) this.markSent(chat, r.sessions);
      } else {
        const text = await this.sessionText([id]);
        if (this.store.config.world !== world) throw new Error("그사이 세이브가 바뀌었어요. 다시 보내 주세요.");
        const x = await this.send({ chat, text, full: String(this.engine.readSession(id)?.digest || text), session: id });
        done.retired ||= x.retired;
      }
      done.count++;
    }
    return done;
  }
  /** By itself after a session, only when switched on, and only sessions that ended after that. Three tries, then the button is left. */
  async sendSelf(now = Date.now()) {
    if (this.engine.session) { this.due = true; return; }
    if (!this.due || this.c.send !== true || !this.bedChat()) return;
    const s = this.past()[0];
    if (s && now - s.endedAt < this.leave) return;
    if (!s || s.endedAt < this.c.sendFrom || now - s.endedAt > 12 * HOUR || this.isSent(this.bedChat(), s.id) || (this.tries[s.id] || 0) >= 3) { this.due = false; return; }
    this.tries[s.id] = (this.tries[s.id] || 0) + 1;
    const { count } = await this.sendNew(this.c.sendFrom);
    this.due = false;
    if (count) this.engine.log?.("hub", `marinara: ${count} session(s) sent by itself`);
    this.changed();
  }

  // ---------- buttons ----------
  /** This game's sessions as text; a summary not made yet is made now. */
  async sessionText(ids = this.c.run.sessions) {
    const out = [];
    await this.engine.digesting?.catch?.(() => {});
    for (const id of ids) {
      const data = this.engine.readSession(id);
      if (!data) continue;
      let text = String(data.digest || "").trim();
      if (!text && data.entries.some((e) => e.kind === "line" || e.kind === "user")) text = String((await this.engine.digest(id))?.digest || "").trim();
      if (text) out.push(text);
    }
    if (!out.length) throw new Error("이번 세션에는 요약할 대화가 없어요. 마리나라 카드에서 직접 적을 수 있어요.");
    const e = this.engine, ai = async (messages) => { const r = await e.chatSlot("summary", messages, { ...e.limits(), temperature: 0.3, maxTokens: Number(this.store.config.director.summaryMaxTokens) || 3000, json: true }); e.count(r, "summary", e.session?.id ?? null); return r.text; };
    const { text, failed } = await briefed(this.store, out.join("\n\n"), ai, out);
    if (failed) this.log(new Error("요약을 줄이지 못했어요: " + failed));
    return [text, this.moments(ids)].filter(Boolean).join("\n\n");
  }
  /** v0.124: the two or three moments of these sessions they will still talk about, with what was really said. */
  moments(ids) {
    const all = [...new Set(ids.map((id) => this.engine.readSession(id)?.world).filter(Boolean))].flatMap((w) => this.store.memory(w).scenes).filter((s) => ids.includes(s.session) && s.kind !== "session" && !s.live && String(s.what || "").trim());
    const best = all.map((s, i) => ({ s, i, n: (Number(s.weight) || 1) + (s.said?.length ? 0.5 : 0) })).sort((a, b) => b.n - a.n || a.i - b.i).slice(0, 3).sort((a, b) => a.i - b.i);
    return best.length ? `Moments they remember:\n${best.map(({ s }) => `- ${flat(s.what, 300)}${s.said?.length ? ` (${s.said.map((x) => x.replace(/^([^:]{1,60}):\s*(.+)$/s, (_, who, t) => `${who}: "${flat(spoken(t), 160)}"`)).join(" / ")})` : ""}`).join("\n")}` : "";
  }
  async putSummary() {
    const r = this.c.run;
    if (!r || r.state === "gone" || !r.sessions.length) throw new Error("요약을 넣을 게임 카드가 없어요.");
    if (this.engine.session && r.sessions.includes(this.engine.session.id)) throw new Error("세션을 끝내면 요약을 넣을 수 있어요.");
    const text = await this.sessionText();
    return this.lock(async () => {
      if (this.c.run !== r) throw new Error("그사이 새 게임이 시작됐어요. 다시 눌러 주세요.");
      if (r.state === "playing") await this.finish(r.leftAt || this.engine.readSession(r.sessions.at(-1))?.endedAt || Date.now());
      const msg = await this.message(r.chat, r.msg), card = cardOf(msg);
      if (!card) throw new Error("마리나라에서 그 카드를 찾지 못했어요.");
      card.sessions = r.sessions;
      this.addTalk(card, r.sessions, obj((await this.readChat(r.chat)).chat.metadata));
      await this.fill(r.chat, msg, card, text);
      this.markSent(r.chat, r.sessions);
      r.summary = true;
      this.changed();
    });
  }
  message(chat, id) { return this.api("GET", `/chats/${enc(chat)}/messages/${enc(id)}`).catch((e) => { if (e.status === 404) return null; throw e; }); }
  /** Puts the hub's text in a card that is already there. */
  async fill(chat, msg, card, text, who) {
    if (who?.length && card.by === "hub" && !card.mark) { card.charIds = who.map((m) => m.id); card.names = who.map((m) => m.shown); delete card.aka; this.tag(card, who); }   // sent before v0.108.7: with everybody
    const own = String(card.summary || "").trim();   // words typed by the user stay; only the hub's own text is replaced
    card.summary = card.hubText && own.includes(card.hubText) ? own.replace(card.hubText, () => text) : [own, text].filter(Boolean).join("\n\n");
    card.hubText = text;
    if (card.kind === "memory") card.played = this.playedTime();
    const at = `/chats/${enc(chat)}/messages/${enc(msg.id)}`;
    await this.api("PATCH", at, { content: cardText(card) });
    await this.api("PATCH", at + "/extra", cardExtra(card));
    await this.setMine(chat, (mine) => ({ log: logged(mine, card, msg.id, Date.parse(msg.createdAt) || Date.now()) }));
    this.watchTalk(chat, msg.id, card);
  }
  async send({ chat: id, text, full = text, session = "" }) {   // full: before it was shortened, it names everybody
    for (const mark of MARKS.flat()) text = String(text || "").split(mark).join("");
    text = text.trim();
    if (!text) throw new Error("아직 보낼 기억이 없어요. 넣을 항목을 골라 주세요.");
    const save = this.store.saveMeta[this.store.config.world] || {}, data = session ? this.engine.readSession(session) : null;
    if (session && !data) throw new Error("그 세션을 찾지 못했어요.");
    if (session && this.engine.session?.id === session) throw new Error("세션을 끝낸 뒤에 보내 주세요.");
    const key = session || "save:" + (save.saveId || this.store.config.world);
    return this.lock(async () => {
      const { chat, ids, mine } = await this.readChat(id), meta = obj(chat.metadata);
      if (chat.mode && chat.mode !== "conversation") throw new Error("Conversation 모드의 대화에만 보낼 수 있어요.");
      const row = listOf(mine.log).filter((x) => listOf(x.sessions).includes(key)).at(-1), msg = row && await this.message(id, row.msg), card = cardOf(msg);
      if (card) {
        if (listOf(card.sessions).length > 1 && card.summary) throw new Error("이 세션은 다른 세션과 같이 한 카드에 들어 있어요. 마리나라의 게임 신청 → 지난 게임에서 고쳐 주세요.");
        delete card.off;   // sent once more: it is wanted
        const who = this.present(await this.people(ids), full, data);
        if (session) this.addTalk(card, [session], meta, who);
        await this.fill(id, msg, card, text, who);
      } else {
        const who = this.present(await this.people(ids), full, data);
        const start = data?.startedAt || Date.now(), next = { v: 1, id: crypto.randomUUID(), state: "ended", ...(session ? {} : { kind: "memory", played: this.playedTime() }), game: session ? listOf(data.games).join(", ") || this.game() : "함께 한 게임의 기억", ...(session && listOf(data.films).length && listOf(data.games).every((g) => data.films.includes(g)) ? { what: "film" } : {}),
          charIds: who.map((m) => m.id), names: who.map((m) => m.shown), by: "hub", startedAt: start, endedAt: Math.max(start, data?.endedAt || start), endedBy: "hub", sessions: [key], summary: text, hubText: text };
        this.tag(next, who);
        if (session) this.addTalk(next, [session], meta, who);
        // the game being played keeps its place: only the list of ended games grows
        const made = await this.api("POST", `/chats/${enc(id)}/messages`, { role: "system", characterId: null, content: cardText(next), extra: cardExtra(next) });
        if (!made?.id) throw new Error("마리나라에 카드를 남기지 못했어요.");
        await this.setMine(id, (m) => ({ log: logged(m, next, made.id) }));
        this.watchTalk(id, made.id, next);
      }
      // the picked memories hold the sessions so far: none of them goes a second time
      this.markSent(id, session ? [session] : this.past().map((s) => s.id));
      if (session && this.c.run?.chat === id && this.c.run.sessions.join() === session) this.c.run.summary = true;
      this.changed();
      const retired = await retireBook(this.store, id, meta).catch((e) => { this.log(e); return false; });
      return { sent: key, retired };
    });
  }
  async action(body) {
    const a = body.action;
    if (a === "chats") return { ...this.view(), chats: (await marinaraAction(this.store, { action: "chats" })).chats.map(({ id, name, who }) => ({ id, name, who })) };
    if (a === "set") {
      if (body.chat !== undefined && (String(body.chat || "") !== this.c.chat || !body.chat && this.bedChat())) await this.pickChat(String(body.chat || ""));
      if (typeof body.auto === "boolean") { if (body.auto) await this.adopt(); this.c.auto = body.auto; }
      if (typeof body.send === "boolean") { if (body.send) await this.adopt(); this.c.send = body.send; this.c.sendFrom = Date.now(); }
      if (body.share !== undefined) { this.c.share = Math.max(0, Math.min(30, Math.round(Number(body.share)) || 0)); if (this.c.run) this.c.run.liveAt = 0; }
      if (body.recent !== undefined) {
        this.c.recent = Math.max(0, Math.min(MOST, Math.round(Number(body.recent)) || 0));
        const r = this.c.run;
        if (this.c.recent && r?.state === "playing" && r.talk && this.engine.session) await this.lock(async () => { r.talk.before = await this.earlier(r.talk.at); }).catch((e) => this.log(e));   // the game of now too
      }
      if (typeof body.bed === "boolean") { this.c.bed = body.bed; this.beds = null; if (!body.bed) this.wake(); }
      if (body.who && this.known().some((m) => m.id === body.who.id)) this.c.who[body.who.id] = String(body.who.hub || "");
    } else if (a === "start") {
      const s = this.engine.session;
      if (!s) throw new Error("먼저 세션을 시작해 주세요.");
      await this.adopt();
      this.wake();   // asked for by hand: whatever the schedule says
      await this.lock(async () => { const at = await this.readChat(); return at.mine.now?.state === "playing" ? this.attach(at, s) : this.begin(at, s, true); });
    } else if (["askReady", "askSkip", "partyOff", "partyAdd"].includes(a)) {
      const from = await this.lock(() => this.party.action(body));
      if (from && !this.bedChat()) await this.pickChat(from).catch((e) => this.log(e));
    } else if (a === "wake") this.wake();
    else if (a === "summary") await this.putSummary();
    else if (a === "hush") { this.c.hush = this.past().find((x) => this.sentAnywhere(x.id) || this.talked(x))?.id || ""; this.save(); }   // the X: this session is not asked about again
    else if (a === "send") { const done = await this.sendNew(); this.error = ""; this.waitUntil = 0; this.changed(); return { ...this.view(), ...done }; }
    else throw new Error("지원하지 않는 요청이에요.");
    this.error = ""; this.waitUntil = 0;
    this.changed();
    return this.view();
  }
}
