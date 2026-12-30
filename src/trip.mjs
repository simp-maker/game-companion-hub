import { addressed } from "./engine.mjs";
import { travelWords } from "./company.mjs";

export const HOME = "minecraft:overworld";
const PENDING_MS = 10 * 60_000, INVITE_MS = 3 * 60_000;
const PLACE_RE = /네더|지옥|엔더(?!\s*(?:맨|진주|상자|아이|눈))|엔드(?!\s*(?:스톤|시티\s*재료))|해골\s*광산|스컬\s*캐[번버]|다른\s*차원|포[탈털]|\bnether\b|\bthe end\b|\bskull cavern\b|\bportal\b/i;
const GO_RE = /가자|갈래|갈까|가\s*볼래|가\s*볼까|가\s*보자|같이\s*가|데리고\s*(?:가|갈)|데려\s*(?:가|갈)|따라\s*와|출발|들어가자|내려가자|\blet['’]?s (?:go|head|hit)\b|\bcome (?:with|along)\b/i;
const ASK_RE = /갈\s*(?:사람|친구|애|분)(?:\s|[?!.,~]|$)|누가\s*(?:나랑\s*)?(?:같이\s*)?갈|\bwho(?:['’]?s| is| wants to)\s+(?:com(?:e|ing)|go(?:ing)?|join(?:ing)?)\b|\banyone (?:want to |wanna )?(?:com(?:e|ing)|join(?:ing)?)\b/i;
const NO_RE = /못\s*가|안\s*(?:가(?!\s*(?:볼래|실래))|갈(?!\s*래)|갔)|가지\s*(?:마|말)|가자고|갔(?:다|었|을|던|지)|다녀왔|나중에|다음에|내일|혼자|\b(?:don['’]?t|do not|not|later|alone|tomorrow|went)\b/i;
const OUT_RE = /빼고|빠져|남아(?!\s*있는)|오지\s*(?:마|말)|안\s*와도|\b(?:except|without|stay (?:here|home|behind))\b/i;
const CALL_RE = /(?:너도|이리|일루|여기로?|로|빨리|얼른)\s*와(?:줘|봐|라|요)?(?=$|[\s.,!?~ㅋㅎㅠ])|와\s*(?:줘|줄래|봐|라)(?=$|[\s.,!?~ㅋㅎㅠ])|올래|오라고|따라\s*와|합류|같이\s*가|\bcome (?:here|over|along|down|with|join|to me)\b|\bjoin (?:me|us)\b/i;
const NO_CALL_RE = /오지\s*(?:마|말)|안\s*와|오면\s*안|\b(?:don['’]?t|do not)\b/i;
const ALL_RE = /다\s*같이|다들|모두|전부|얘들아|\b(?:everyone|everybody|all of (?:us|you))\b/i;
const NUM = { 한: 1, 하나: 1, 두: 2, 둘: 2, 세: 3, 셋: 3, 네: 4, 넷: 4, 다섯: 5, one: 1, two: 2, three: 3, four: 4, five: 5 };

/** "한 명", "두 명만", "둘만", "2명", "one of you" -> how many may come (0 = not said). */
export function tripCount(text) {
  const m = /(\d+|한|두|세|네|다섯)\s*(?:명|사람(?!\s*[?]))/.exec(text) || /(?:^|\s)(하나|둘|셋|넷)\s*만/.exec(text) || /\b(\d+|one|two|three|four|five)\s+(?:of you|people|person|friends?)\b/i.exec(text);
  return m ? Math.max(0, Math.min(20, NUM[m[1].toLowerCase()] ?? Number(m[1]) ?? 0)) : 0;
}
/** What the player's line says about a trip: { go, ask, place, count } or null. */
export function tripWords(text) {
  const s = String(text || "").trim();
  if (!s || NO_RE.test(s)) return null;
  const place = PLACE_RE.test(s), ask = ASK_RE.test(s), go = GO_RE.test(s), count = tripCount(s);
  if (!(place && (go || ask)) && !(ask && count)) return null;   // ("집에 갈 사람?" alone says nothing about who may come)
  return { go, ask, place, count };
}

const COMING_RE = /\b(?:coming (?:to you|your way|back|over|down|up)\b|coming(?:,| now|[.!]|$)|on my way\b|omw\b|heading (?:back|your way|over|to you|down to you|up to you)\b|be right there\b|right behind you\b|catching up\b|wait for me\b|i['’]?ll come (?:to )?you\b)/i;
const NOT_COMING_RE = /\b(?:not|never|no way|ain['’]?t|cannot|can['’]?t|won['’]?t|isn['’]?t|aren['’]?t|without|instead of|if|unless|until|before|when|who['’]?s|are you|you['’]?re|you|they|they['’]?re|he['’]?s|she['’]?s|something|someone|somebody|stop)\b[^.!?;]*$/i;
/**
 * Does the companion say that IT is on its way? Every part of the line is read by itself: "I'm not coming down there",
 * "you coming back?" and "if I'm coming over" are no yes.
 */
export function saysComing(text) {
  for (const part of String(text || "").replace(/\bdon['’]?t (?:worry|move|panic|go anywhere)\b/gi, " ").match(/[^.!?;,\n—]+[.!?;,\n—]*/g) || []) {
    const m = COMING_RE.exec(part.trim());
    if (m && !/\?/.test(part) && !NOT_COMING_RE.test(part.trim().slice(0, m.index))) return true;
  }
  return false;
}

export class Trip {
  constructor(brain) { this.b = brain; this.party = null; this.invite = null; }
  get e() { return this.b.engine; }
  low(n) { return String(n || "").toLowerCase(); }
  on() { return this.b.mc().dimFollow !== false; }
  dim() { return this.e.stateRaw?.dimension || ""; }
  away() { const d = this.dim(); return Boolean(d) && d !== HOME; }
  bodyDim(name) { return (this.e.stateRaw?.companions || []).find((x) => this.low(x.name) === this.low(name))?.dim || ""; }
  has(name) { return Boolean(this.party?.names.has(this.low(name))); }
  /** The player is in another dimension and this one is neither in the party nor there: it does not come by itself. */
  blocked(name) { return this.on() && this.away() && !this.has(name) && this.bodyDim(name) !== this.dim(); }
  label(names) { return this.b.embodied().filter((c) => names.has(this.low(c.name))).map((c) => c.name).join(", "); }
  tell(text) { this.e.systemChat?.(`§7[허브] ${text}§r`); }
  fresh() { return (this.party ||= { names: new Set(), picked: new Set(), at: Date.now(), gone: false }); }
  /** For the game script: who crosses (empty = whoever follows), and whom the player chose (they go past caveMax). */
  cfg() { return this.on() && this.party?.names.size ? { names: [...this.party.names], picked: [...this.party.picked] } : { names: [], picked: [] }; }
  /** Prompt lines. */
  lines(user, nick) {
    if (!this.on()) return [];
    const out = [], who = this.party ? this.label(this.party.names) : "";
    if (this.inviting()) out.push(`- ${user} is asking who comes along on a trip${this.invite.n ? ` (${this.invite.n} at most)` : ""}. If you want to go, answer with the command \`follow ${nick}\`; if not, say so with an empty command. Words alone do not take you along.`);
    if (who) out.push(`- On ${user}'s trip: ${who}. Everyone else stays home and does not go after them unless ${user} calls them by name.`);
    else if (this.away()) out.push(`- ${user} is in another dimension. Whoever is not there with ${user} stays home unless ${user} calls them by name.`);
    return out;
  }
  inviting() { return Boolean(this.invite && Date.now() - this.invite.at < INVITE_MS && !this.party?.gone && (!this.invite.n || (this.party?.names.size || 0) < this.invite.n)); }

  /** One companion joins. `picked` = the player chose it. Comes over at once when the player is already there. */
  join(c, picked, { follow = true } = {}) {
    const me = this.low(c.name), p = this.fresh(), nick = this.e.gameStatus?.playerName || this.b.mc().playerName || "";
    if (this.b.building?.has(me)) return false;
    p.names.add(me); if (picked) p.picked.add(me);
    p.at = Date.now();
    if (!follow || !nick) return true;
    const had = this.b.orders.get(me);
    if (!(had?.kind === "follow" && (had.pinned || had.trip) && !had.target)) this.b.setOrder(c.name, { kind: "follow", trip: true, party: true }, "in the trip's party");
    if (this.b.grabs?.has(me)) this.b.grabStop?.(c.name, "going on a trip");
    this.b.steps?.delete(me); this.b.owed?.delete(me); this.b.idlePending?.delete(me);
    this.b.jobs.set(me, `follow ${nick}`); this.b.jobAt.set(me, Date.now()); this.b.lastSource?.set(me, "player");
    if (this.away() && this.bodyDim(c.name) !== this.dim()) this.e.pushOp({ op: "summon", name: c.name, why: "player" });
    this.e.pushOp({ op: "follow", name: c.name, to: nick, why: "trip" });
    return true;
  }
  /** Out of the party. The follow that came with it ends too; one the player asked for before stays. */
  drop(c) {
    const me = this.low(c.name), o = this.b.orders.get(me);
    this.party?.names.delete(me); this.party?.picked.delete(me);
    if (o?.party) { this.b.endOrder(c.name, "stopped", true); if (/^follow\b/i.test(this.b.jobs.get(me) || "")) this.b.along?.stopFollow?.(c); }
  }
  /** Exactly these (the player's choice). Returns the ones who could not come. */
  pick(list, add = false) {
    if (!add) for (const c of this.b.embodied()) if (this.has(c.name) && !list.some((x) => x.name === c.name)) this.drop(c);
    this.invite = null;
    const busy = list.filter((c) => !this.join(c, true)).map((c) => c.name);
    const who = this.party ? this.label(this.party.names) : "";
    this.tell(`일행: ${who || "없음"}${busy.length ? ` · ${busy.join(", ")}: 짓는 중이라 못 가요` : ""}`);
    this.e.log("hub", `trip: party ${who || "(nobody)"}${busy.length ? `, building: ${busy.join(", ")}` : ""}`);
    return busy;
  }
  /** The player's chat line. */
  hear(text) {
    if (!this.on() || !this.b.mc().modBridge || !this.b.ordersOn()) return;
    this.tick();
    const cast = this.b.present().filter((c) => !this.b.match?.inMatch?.(this.low(c.name))), to = addressed(text, cast);
    const named = cast.filter((c) => to.ids.has(c.id)), w = tripWords(text), open = Boolean(this.party || this.inviting());
    if (named.length && OUT_RE.test(text) && (w || open)) {
      if (w) { const from = this.party ? cast.filter((c) => this.has(c.name)) : cast; this.pick(from.filter((c) => !named.includes(c))); if (from === cast) this.party?.picked.clear(); return; }
      if (!this.party) return;
      const out = named.filter((c) => this.has(c.name));
      for (const c of out) this.drop(c);
      if (out.length) this.tell(`일행: ${this.label(this.party.names) || "없음"}`);
      return;
    }
    if (named.length) {
      if (w) return void this.pick(named, Boolean(this.party && (this.party.gone || !w.place)));
      const called = CALL_RE.test(text) && !NO_CALL_RE.test(text), more = open && !NO_RE.test(text) && (GO_RE.test(text) || called);
      if (more || (called && this.away())) {
        const add = named.filter((c) => !this.has(c.name) && (!this.away() || this.bodyDim(c.name) !== this.dim()));
        if (add.length) this.pick(add, true);
      }
      return;
    }
    if (!w || this.party?.gone) return;
    if ((to.everyone || ALL_RE.test(text)) && !w.ask && !w.count) { this.pick(cast); this.party?.picked.clear(); return; }   // (everybody: caveMax still counts)
    if (this.party) for (const c of cast) if (this.has(c.name)) this.drop(c);
    this.party = null;
    this.invite = { at: Date.now(), n: w.count, text: String(text) };
    this.e.log("hub", `trip: asked who comes${w.count ? ` (${w.count})` : ""}`);
  }
  /** An answer that wants to go to the player: joins while the player asks who comes, else only the party may. */
  gate(name, answer, line = "") {
    if (!answer || !this.on()) return;
    const me = this.low(name), cmd = String(answer.command || "").split(";")[0].trim();
    if (!/^(?:follow(?:_grab)?|come|tp_to)\b/i.test(cmd)) return;
    const nick = this.low(this.e.gameStatus?.playerName || this.b.mc().playerName), whom = this.low(cmd.split(/\s+/)[1]);
    if (whom && whom !== nick && whom !== this.low(this.e.cfg?.userName)) return;
    const c = this.b.embodied().find((x) => this.low(x.name) === me);
    if (!c || this.has(me)) return;
    if (this.invite && !this.away() && Date.now() - this.invite.at < INVITE_MS && String(line).trim() === this.invite.text.trim()) {
      if (this.inviting() && this.join(c, this.invite.n > 0)) {
        this.tell(`일행: ${this.label(this.party.names)}`);
        this.e.log("hub", `trip: ${name} comes along`);
        return;
      }
    } else if (!this.blocked(me)) return;
    this.e.log("hub", `${name}: not in the trip's party -> "${cmd}" left out`);
    answer.command = ""; delete answer.steps;
    if (answer.order?.do === "follow") delete answer.order;
  }
  /** "!불러" while the player is away: it belongs to the party from now on. */
  called(name) {
    if (!this.on() || !this.away()) return;
    const p = this.fresh(); p.gone = true; p.names.add(this.low(name)); p.picked.add(this.low(name));
  }
  /** The game script saw the player change dimensions. `followers` = who was on follow. */
  crossed(ev, followers) {
    if (!this.on()) return;
    if (ev.to === HOME) return this.end();
    const names = this.party?.names.size ? [...this.party.names] : followers.map((n) => this.low(n));
    const p = this.fresh(), full = new Set((ev.full || []).map((n) => this.low(n)));
    p.gone = true; p.at = Date.now(); this.invite = null;
    p.names = new Set([...names, ...(ev.went || []).map((n) => this.low(n))].filter((n) => !full.has(n)));
    this.e.log("hub", `trip: ${ev.from} -> ${ev.to}, party ${this.label(p.names) || "(nobody)"}`);
  }
  stays(name) { this.party?.names.delete(this.low(name)); }
  /** Home again: the party's own follow becomes a short tag-along (a second trip right after takes the same friends). */
  end() {
    this.party = null; this.invite = null;
    for (const [me, o] of this.b.orders) if (o.party) this.b.orders.set(me, { kind: "tag", requested: true, target: o.target, at: Date.now(), prev: null });
  }
  /** Picked, but the player never left. */
  tick() {
    if (this.party && !this.party.gone && !this.away() && Date.now() - this.party.at > PENDING_MS) { this.e.log("hub", "trip: did not start -> party over"); this.end(); }
  }
}
