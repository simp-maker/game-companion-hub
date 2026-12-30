import { BLUEPRINTS, isHouse, layout, blueprintName, boxBlueprint } from "./blueprints.mjs";

export const SITE_GO_RE = /^Info:\s*\[hub\]\s*\(site go\)\s*([\s\S]*?)\s*\|\|/i;
const AUTO_RE = /알아서|아무\s*(데|곳|자리)|네가\s*(골|정|찾)|니가\s*(골|정|찾)|너가\s*(골|정|찾)|맘대로|마음대로|you (pick|choose|decide)|anywhere|wherever|up to you|your call/i;
const CANCEL_RE = /(짓지\s*마|안\s*지어도|짓는\s*거\s*(취소|그만)|건축\s*취소|그만\s*지어|don'?t build|no building|cancel (the )?(build|house))/i;
const KO_DIR = { north: "북", south: "남", east: "동", west: "서" };
const sgn = (v, alt = 1) => (v > 0 ? 1 : v < 0 ? -1 : alt);

/**
 * Where a building goes from the player's marks. p1 = the start corner (block), p2 = the direction block (or null: the
 * way the player looks), yaw = where the player looked (Minecraft: 0 south, 90 west, 180 north, -90 east), player =
 * where they stood (the door faces them). size(facing) -> { w, d } (x / z extents after turning).
 * A rectangle (both sides ≥ 3) can set the size itself (fit). Returns { x0, z0, x1, z1, y, w, d, facing, mode }.
 */
export function siteFootprint({ p1, p2 = null, yaw = 0, player = null, size, fit = false }) {
  const a = (Number(yaw) || 0) * Math.PI / 180;
  const fx = -Math.sin(a), fz = Math.cos(a);          // the way the player looks
  const rx = -fz, rz = fx;                              // their right hand
  const dx = p2 ? p2.x - p1.x : 0, dz = p2 ? p2.z - p1.z : 0;
  let sx, sz, mode;
  const ox = player && Number.isFinite(player.x) ? p1.x - player.x : 0, oz = player && Number.isFinite(player.z) ? p1.z - player.z : 0;
  if (Math.abs(dx) >= 1 && Math.abs(dz) >= 1) { mode = "rect"; sx = sgn(dx); sz = sgn(dz); }
  else if (Math.abs(dx) >= 1) { mode = "line-x"; sx = sgn(dx); sz = Math.abs(oz) >= 1 ? sgn(oz) : Math.abs(fz) >= 0.25 ? sgn(fz) : sgn(rz); }   // the side away from them, never behind them
  else if (Math.abs(dz) >= 1) { mode = "line-z"; sz = sgn(dz); sx = Math.abs(ox) >= 1 ? sgn(ox) : Math.abs(fx) >= 0.25 ? sgn(fx) : sgn(rx); }
  else if (Math.abs(fx) >= Math.abs(fz)) { mode = "point"; sx = sgn(fx); sz = sgn(rz); }                          // forward, and to the right
  else { mode = "point"; sz = sgn(fz); sx = sgn(rx); }
  // the door faces the player: from about the middle of the site toward where they stood (else back the way they look)
  const guess = size("south");
  const g = Math.max(guess.w, guess.d);
  const cx = p1.x + sx * (g - 1) / 2, cz = p1.z + sz * (g - 1) / 2;
  let facing;
  const px = player && Number.isFinite(player.x) ? player.x - cx : -fx, pz = player && Number.isFinite(player.z) ? player.z - cz : -fz;
  if (mode === "line-x") facing = sz > 0 ? "north" : "south";
  else if (mode === "line-z") facing = sx > 0 ? "west" : "east";
  else facing = Math.abs(px) > Math.abs(pz) ? (px > 0 ? "east" : "west") : pz > 0 ? "south" : "north";
  let { w, d } = size(facing);
  if (fit && mode === "rect" && Math.abs(dx) >= 2 && Math.abs(dz) >= 2) { w = Math.abs(dx) + 1; d = Math.abs(dz) + 1; }
  const x0 = sx > 0 ? p1.x : p1.x - w + 1, z0 = sz > 0 ? p1.z : p1.z - d + 1;
  return { x0, z0, x1: x0 + w - 1, z1: z0 + d - 1, y: p1.y, w, d, facing, mode };
}

export class SiteAsk {
  constructor(brain) {
    this.b = brain;
    this.pending = new Map();   // lowercase name -> { name, kind: bp|box, word, rest, label, at, after, reminded }
    this.ok = new Map();        // lowercase name -> { at, auto } : the next build of it goes ahead (spot given / its choice)
    this.placed = new Map();    // lowercase name -> { at, foot } : built where the player marked (re-ask when it was blocked)
  }
  get e() { return this.b.engine; }
  mc() { return this.b.mc(); }
  on() { return this.mc().buildAskSite !== false; }
  user() { return this.b.store.config.userName || "the player"; }
  nick() { return this.e.gameStatus?.playerName || this.mc().playerName || this.b.store.config.userName || ""; }
  log(t) { this.e.log?.("hub", t); }
  oldest() { return [...this.pending.values()].sort((a, b) => a.at - b.at)[0] || null; }

  /** Does this build wait for the player's spot? (a house, no area / coordinates, not already cleared) */
  wants(name, kind, word, rest = "") {
    if (!this.on()) return false;
    const me = String(name).toLowerCase();
    if (kind === "bp" && !isHouse(blueprintName(word))) return false;
    if (kind === "box" && /\b(area|marked|region|zone)\b|구역/i.test(String(rest))) return false;
    if (kind === "bp" && (String(rest).match(/-?\d+(\.\d+)?/g) || []).length >= 3) return false;
    const ok = this.ok.get(me);
    if (ok && Date.now() - ok.at < 10 * 60_000) return false;
    return true;
  }
  /** The next build of this companion was cleared (spot marked / "알아서"); kept until that build starts (10 min at most). */
  cleared(name) {
    const me = String(name).toLowerCase(), ok = this.ok.get(me);
    if (!ok || Date.now() - ok.at > 10 * 60_000) { this.ok.delete(me); return null; }
    return ok;
  }
  sizeOf(p, facing) {
    if (p.kind === "bp") { const L = layout(blueprintName(p.word), facing); return { w: L.w, d: L.d }; }
    const [w, d] = p.dims;
    return facing === "east" || facing === "west" ? { w: d, d: w } : { w, d };
  }
  /** The companion asks the player for the spot (it comes over: the caller sends follow). */
  ask(name, { kind, word = "", rest = "", after = [], dims: planDims = null }) {
    const me = String(name).toLowerCase();
    if (this.pending.has(me)) return this.pending.get(me);
    let label, dims = null;
    if (kind === "bp") { const bp = blueprintName(word); const L = layout(bp, "south"); label = `${BLUEPRINTS[bp].label} ${L.w}x${L.d}`; word = bp; }
    else if (kind === "plan") { dims = planDims || [1, 1, 1]; label = `${word} ${dims[0]}x${dims[1]}`; }   // v0.89.0: its own project
    else {
      const nums = (String(rest).match(/\b\d+\b/g) || []).map(Number);
      const made = boxBlueprint(nums[0] || 7, nums[1] || 7, nums[2] || 4);
      dims = [made.w, made.d, Math.max(2, Math.min(12, nums[2] || 4))];   // wall height (made.h counts floor and roof too)
      label = `${made.w}x${made.d} 건물`;
    }
    const p = { name, kind, word, rest: String(rest || ""), dims, label, at: Date.now(), after: after.slice(0, 10), reminded: false };
    this.pending.set(me, p);
    this.b.hands.set(me, { kind: "site", at: Date.now() });
    // a clean pair of marks: the next !구역 is the start point
    this.e.marks = { next: 1 };
    const user = this.user();
    this.e.pushOp({ op: "info", name, text: `[hub] (site) Your materials for the ${kind === "bp" ? word : `${dims[0]}x${dims[1]} building`} are ready (the hub checked). Before you build, ask ${user} where it should go - in ONE short line in your own words, e.g. "where do you want my ${kind === "bp" ? word : "house"}? mark it with !구역". They mark it in chat with !구역: first the corner block where it starts, then one block in the direction it should go (two marks are enough). Command "" - you come over to ${user} now, and the hub starts the build the moment the spot is marked. If ${user} tells you to pick yourself, the hub picks a spot.` });
    this.e.systemChat?.(`§e[허브] ${name}: ${label} 지을 자리 정해 줘요 → 시작할 모서리 블록 보고 !구역, 지을 방향 쪽 블록 보고 한 번 더 !구역 · 한 줄로 찍으면 내가 보는 쪽으로 지어요 · "알아서" = 동료가 골라요 · !구역 취소§r`);
    this.e.add?.({ kind: "event", type: "note", text: `${name}: ${label} 재료 확인 끝 → 지을 자리 물어봄 (!구역 두 번)` });
    this.log(`${name}: ${kind === "bp" ? `build ${word}` : `build_box ${dims.join(" ")}`} - materials checked -> asks the player for the spot (!구역 start + direction)`);
    return p;
  }
  cancel(me, why = "") {
    const p = this.pending.get(me);
    if (!p) return false;
    this.pending.delete(me);
    if (this.b.hands.get(me)?.kind === "site") this.b.hands.delete(me);
    this.log(`${p.name}: build spot question dropped (${why})`);
    this.e.add?.({ kind: "event", type: "note", text: `${p.name}: ${p.label} 짓기 취소 (${why === "player" ? "내가 취소" : why === "timeout" ? "자리를 안 정해서" : why})` });
    return true;
  }
  /** "!구역 …" while a spot is asked: "여기" builds from the start point the way the player looks, "취소" drops it. */
  chatArg(arg) {
    const p = this.oldest();
    if (!p) return false;
    if (/^(clear|forget|reset|지움|지워|삭제|취소|cancel)/i.test(arg)) {
      this.cancel(p.name.toLowerCase(), "player");
      this.e.marks = null;
      this.e.systemChat?.(`§7[허브] ${p.name}: ${p.label} 짓기 취소§r`);
      this.e.hubNote?.(p.name, `(site) ${this.user()} cancelled your build for now (no spot). Say "ok" in a few words or nothing; do something else.`, 0);
      return true;
    }
    if (/^(here|여기|시작|go|ok|이대로|바로)/i.test(arg)) {
      const m = this.e.marks;
      if (!m?.[1]) { this.e.systemChat?.(`§7[허브] 먼저 시작할 모서리 블록을 보고 !구역§r`); return true; }
      return this.place(p, m[1], null);
    }
    return false;
  }
  /** A mark came in (engine). true = the site question used it (the normal corner message is not shown). */
  onMark(ev) {
    const p = this.oldest();
    if (!p) return false;
    const m = this.e.marks || {};
    if (Number(ev.n) !== 2 || !m[1]) {
      this.e.systemChat?.(`§e[허브] 시작점 ✓ (${ev.x}, ${ev.y}, ${ev.z}) · 이제 지을 방향 쪽 블록을 보고 !구역 · 여기서 내가 보는 쪽으로 바로: !구역 여기§r`);
      return true;
    }
    if (m[1].dim && m[2]?.dim && m[1].dim !== m[2].dim) { this.e.marks = { next: 1 }; return true; }
    return this.place(p, m[1], m[2]);
  }
  /** Turns the marks into a spot and starts the build there (served to the companion without a model call). */
  place(p, a, b) {
    const me = p.name.toLowerCase();
    const st = this.e.stateRaw || {};
    const yaw = Number.isFinite(b?.yaw) ? b.yaw : Number.isFinite(a.yaw) ? a.yaw : Number(st.facing) || 0;
    const player = Number.isFinite(b?.px) ? { x: b.px, z: b.pz } : Number.isFinite(a.px) ? { x: a.px, z: a.pz } : null;
    const f = siteFootprint({ p1: a, p2: b, yaw, player, size: (fc) => this.sizeOf(p, fc), fit: p.kind === "box" });
    const dim = a.dim || st.dimension || "";
    let cmd;
    if (p.kind === "bp") {
      cmd = `build ${p.word} ${f.x0} ${f.y + 1} ${f.z0} ${f.facing}`;
      this.e.marks = null;
    } else if (p.kind === "plan") {
      cmd = `build_plan_at ${f.x0} ${f.y + 1} ${f.z0} ${f.facing}`;   // v0.89.0: the plan it saved, from the near side (the player's)
      this.e.marks = null;
    } else {
      const opts = String(p.rest).replace(/\b\d+\b/g, " ").replace(/\b(area|marked|x|by)\b/gi, " ").replace(/\s+/g, " ").trim();
      this.e.marks = { 1: { x: f.x0, y: f.y, z: f.z0, dim, at: Date.now() }, 2: { x: f.x1, y: f.y, z: f.z1, dim, at: Date.now() }, next: 1 };
      cmd = `build_box ${f.w} ${f.d} ${p.dims[2] || 4}${opts ? ` ${opts}` : ""} area`;
    }
    const h = p.kind === "bp" ? (layout(p.word, f.facing)?.h || 5) : p.kind === "plan" ? Math.max(2, p.dims[2] || 2) : (p.dims[2] || 4) + 1;
    this.e.pushOp({ op: "showBox", box: [f.x0, f.y + 1, f.z0, f.x1, f.y + h, f.z1] });
    this.pending.delete(me);
    if (this.b.hands.get(me)?.kind === "site") this.b.hands.delete(me);
    this.ok.set(me, { at: Date.now(), spot: true });
    this.placed.set(me, { at: Date.now(), foot: f, p });
    const full = [cmd, ...p.after].join("; ");
    this.b.siteGo(p.name, full, `${this.user()} marked the spot`);
    this.e.act?.(p.name, "nod");
    this.e.systemChat?.(`§e[허브] ${p.name}: ${p.label.replace(/\d+x\d+/, `${f.w}x${f.d}`)} 여기에 지을게요 (${f.x0}, ${f.z0} ~ ${f.x1}, ${f.z1}) · ${p.kind === "plan" ? `앞쪽은 ${KO_DIR[f.facing] || f.facing}쪽` : `문은 ${KO_DIR[f.facing] || f.facing}쪽`}§r`);
    this.e.add?.({ kind: "event", type: "note", text: `${p.name}: 내가 찍은 자리에 ${p.label} 짓기 (${f.x0}, ${f.y + 1}, ${f.z0} · ${f.mode} · 문 ${KO_DIR[f.facing]})` });
    this.log(`${p.name}: spot marked (${f.mode}, yaw ${Math.round(yaw)}) -> ${cmd}`);
    return true;
  }
  /** The player's words while a spot is asked. */
  playerSaid(text) {
    const p = this.oldest();
    if (!p || !text) return false;
    const t = String(text);
    if (CANCEL_RE.test(t)) { this.cancel(p.name.toLowerCase(), "player"); return true; }
    if (!AUTO_RE.test(t)) return false;
    const me = p.name.toLowerCase();
    if (p.kind === "plan") {   // v0.89.0: its own project goes only where the player marks it
      this.e.systemChat?.(`§e[허브] ${p.name}: ${p.label}는 직접 자리를 찍어 줘야 지어요 → 시작 모서리 블록 보고 !구역, 길게 뻗을 쪽 블록 보고 한 번 더 !구역 (또는 !구역 여기) · !구역 취소§r`);
      return true;
    }
    this.pending.delete(me);
    if (this.b.hands.get(me)?.kind === "site") this.b.hands.delete(me);
    this.ok.set(me, { at: Date.now(), auto: true });
    const cmd = p.kind === "bp" ? `build ${p.word}` : `build_box ${p.dims.join(" ")} ${String(p.rest).replace(/\b\d+\b/g, " ").replace(/\s+/g, " ").trim()}`.trim();
    this.b.siteGo(p.name, [cmd, ...p.after].join("; "), `${this.user()} let you pick the spot`);
    this.e.add?.({ kind: "event", type: "note", text: `${p.name}: 자리는 알아서 → ${p.label}` });
    this.log(`${p.name}: the player let it pick the spot -> ${cmd}`);
    return true;
  }
  /** Reminder and time-out (engine state tick). */
  tick() {
    const now = Date.now();
    for (const [me, p] of this.pending) {
      if (now - p.at > 15 * 60_000) {
        this.cancel(me, "timeout");
        this.e.hubNote?.(p.name, `(site) ${this.user()} did not mark a spot for your ${p.label.replace(/[^\x00-\x7f]+/g, "building").trim()} in 15 minutes, so the build is off for now. Bring it up again later if you still want it; do something else now.`, 0);
      } else if (!p.reminded && now - p.at > 4 * 60_000) {
        p.reminded = true;
        this.e.systemChat?.(`§e[허브] ${p.name}가 ${p.label} 자리 기다려요 → 블록 보고 !구역 두 번 (시작 · 방향) · "알아서" · !구역 취소§r`);
      }
    }
  }
  /** A build event: a build at the player's spot that could not start there -> ask again. */
  buildEvent(ev) {
    const me = String(ev?.name || "").toLowerCase(), pl = this.placed.get(me);
    if (ev?.state === "start") this.ok.delete(me);
    if (!pl) return;
    if (ev.state === "start" || ev.state === "done") { this.placed.delete(me); this.ok.delete(me); return; }
    if (ev.state === "failed" && !ev.placed && Date.now() - pl.at < 5 * 60_000 && this.on()) {
      this.placed.delete(me);
      const p = { ...pl.p, at: Date.now(), reminded: false };
      this.pending.set(me, p);
      this.b.hands.set(me, { kind: "site", at: Date.now() });
      this.e.marks = { next: 1 };
      this.e.systemChat?.(`§e[허브] ${p.name}: 거기엔 못 지어요 (${ev.reason || "막혀 있음"}) → 다른 자리를 !구역 두 번으로 찍어 줘요§r`);
      this.log(`${p.name}: the marked spot did not work (${ev.reason || ev.state}) -> asks again`);
    }
  }
  /** One line for the companion's prompt while it waits. */
  promptLine(me) {
    const p = this.pending.get(String(me).toLowerCase());
    if (!p) return "";
    return `- You asked ${this.user()} where to build your ${p.kind === "bp" ? p.word : "building"} and are waiting for them to mark it with !구역 (start corner, then a block in the direction). Stay with them; the hub starts the build once it is marked (or picks a spot if they say you may choose).`;
  }
}
