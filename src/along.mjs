import { compass } from "./gamestate.mjs";
import { homeBase, protectRadius } from "./life.mjs";

export const ALONG_NOTE_RE = /^Info:\s*\[hub\]\s*\(along:(\w+)\)/i;
const short = (id) => String(id || "").replace(/^minecraft:/, "");

// structure id part -> [English for the model, Korean for the feed, worth (3 big, 2 nice, 1 small, 0 skip)]
const STRUCTS = [
  [/village/, "a village (villagers to trade with, beds, hay, crops)", "마을", 3],
  [/pillager_outpost/, "a pillager outpost (crossbow raiders - dangerous)", "약탈자 전초기지", 3],
  [/mansion/, "a woodland mansion (illagers inside - very dangerous)", "삼림 대저택", 3],
  [/monument/, "an ocean monument (guardians, gold blocks inside)", "바다 유적", 3],
  [/stronghold/, "a stronghold (the End portal room is somewhere inside)", "요새", 3],
  [/ancient_city/, "an ancient city (the Warden - stay quiet, crouch, no running)", "고대 도시", 3],
  [/fortress/, "a nether fortress (blazes and wither skeletons)", "네더 요새", 3],
  [/bastion/, "a bastion remnant (piglins, gold, brutes)", "보루 잔해", 3],
  [/end_city/, "an end city (shulkers; maybe an end ship with an elytra)", "엔드 시티", 3],
  [/desert_pyramid|desert_temple/, "a desert temple (loot under the middle - a TNT trap under it)", "사막 사원", 2],
  [/jungle_pyramid|jungle_temple/, "a jungle temple (arrow traps, a lever puzzle)", "정글 사원", 2],
  [/igloo/, "an igloo (maybe a hidden basement)", "이글루", 2],
  [/swamp_hut|witch_hut/, "a witch hut", "마녀 오두막", 2],
  [/ruined_portal/, "a ruined portal (obsidian, a gold loot chest)", "폐허가 된 포털", 2],
  [/shipwreck/, "a shipwreck (chests, maybe a treasure map)", "난파선", 2],
  [/trail_ruins/, "trail ruins (suspicious gravel to brush)", "오솔길 폐허", 2],
  [/ocean_ruin/, "ocean ruins", "바다 폐허", 1],
  [/mineshaft/, "an abandoned mineshaft (rails, chests, cave spiders)", "폐광", 1],
  [/buried_treasure|nether_fossil|^minecraft:fossil/, "", "", 0],
];
/** What a structure id is: { en, ko, worth } (a modded one gets its own name). */
export function structInfo(id) {
  const s = String(id || "");
  for (const [re, en, ko, worth] of STRUCTS) if (re.test(s)) return { en, ko, worth };
  const name = s.replace(/^[^:]*:/, "").replace(/[/_]+/g, " ").trim();
  return { en: `a structure: ${name}`, ko: name, worth: 1 };
}
// biome id part -> what a player notices / gets there
const BIOME_TIPS = [
  [/cherry/, "pink cherry trees and petals - pretty; cherry logs"],
  [/mushroom/, "mushroom fields: mooshrooms, big mushrooms, no hostile mobs spawn"],
  [/badlands|mesa/, "badlands: colored terracotta, gold ore higher up, mineshafts on the surface"],
  [/desert/, "desert: sand, cactus, dead bushes; temples and villages"],
  [/jungle|bamboo/, "jungle: bamboo, cocoa beans, melons, parrots, ocelots"],
  [/swamp|mangrove/, "swamp: clay, slime at night, lily pads, witch huts; mangroves and mud"],
  [/dark_forest/, "dark forest: dark oak, big mushrooms; dark even by day (mobs)"],
  [/birch/, "birch forest: birch logs, flowers, bees"],
  [/old_growth|redwood|giant/, "huge spruce trees, podzol, moss boulders"],
  [/taiga|snowy_taiga/, "taiga: spruce logs, sweet berries, foxes, wolves"],
  [/ice_spikes|frozen|snowy|ice|grove|peaks|slopes/, "snow and ice: powder snow traps, goats, packed ice; cold"],
  [/savanna|plateau/, "savanna: acacia trees, horses, llamas, villages"],
  [/meadow|flower|sunflower/, "meadow / flowers: bees, flowers for dyes, wide views"],
  [/plains/, "plains: horses, flowers, open ground for building, villages"],
  [/forest/, "forest: lots of wood, apples, wolves"],
  [/windswept|hills|gravelly|stony_peaks|mountain/, "hills: emerald and iron ore in the stone, goats, steep drops"],
  [/deep_ocean|ocean/, "ocean: shipwrecks, ruins, monuments; boats help"],
  [/lush_caves/, "lush caves: glow berries, azalea, axolotls, moss"],
  [/dripstone/, "dripstone caves: pointed dripstone (falls), copper"],
  [/deep_dark/, "the deep dark: sculk - the Warden comes if it hears you"],
  [/nether_wastes/, "nether wastes: quartz, gold, ghasts"],
  [/crimson/, "crimson forest: hoglins (food, dangerous), crimson stems"],
  [/warped/, "warped forest: endermen, warped stems, safer"],
  [/soul_sand|soul/, "soul sand valley: skeletons, ghasts, bones, soul sand"],
  [/basalt/, "basalt deltas: magma cubes, lava everywhere - careful"],
  [/end/, "the End: endermen (do not look at them), the void at the edges"],
];
export function biomeTip(biome) {
  const b = short(biome);
  for (const [re, tip] of BIOME_TIPS) if (re.test(b)) return tip;
  return "";
}
// biomes walked in and out of all the time along a way (no comment)
const PASSING = /(^|_)(river|beach|shore|stony_shore)$|^river$|^beach$/;
const FOOD = /(^|_)(cooked_|bread|apple|carrot|potato|beef|porkchop|mutton|chicken|cod|salmon|melon_slice|sweet_berries|glow_berries|pumpkin_pie|cookie|stew|soup|rabbit)/;
const ANIMALS = { "minecraft:cow": "cows (beef, leather)", "minecraft:sheep": "sheep (wool, mutton)", "minecraft:pig": "pigs (porkchops)", "minecraft:chicken": "chickens (chicken, feathers)", "minecraft:rabbit": "rabbits", "minecraft:mooshroom": "mooshrooms" };

export class Along {
  constructor(brain) {
    this.b = brain;
    this.pend = new Map();      // lowercase name -> { kind, text, at, image }
    this.asked = new Map();     // lowercase name -> when it last got a tag-along note
    this.hour = [];             // when notes went out (per-hour cap)
    this.lastAt = 0;
    this.queue = [];            // waiting moments { kind, at, until, ... }
    this.biomeSaid = new Map(); // biome -> when it was last talked about
    this.biomeCand = null;      // { biome, since } (a new biome counts once the player stays in it a few seconds)
    this.lookAt = 0; this.lookPos = null; this.gatherAt = 0;
    this.still = null;          // { x, z, dim, since } where the player has been standing about
    this.outsideAt = 0; this.insideSince = 0;
    this.sending = false;
  }
  get e() { return this.b.engine; }
  mc() { return this.b.mc(); }
  on() { return this.mc().followLively !== false; }
  nick() { return this.e.gameStatus?.playerName || this.mc().playerName || this.b.store.config.userName || ""; }
  user() { return this.b.store.config.userName || "the player"; }
  log(text) { this.e.log?.("hub", text); }

  /** Companions following the player right now, in its dimension and close by. */
  followers(cur, maxD = 48) {
    const out = [];
    if (!cur || !Number.isFinite(cur.x)) return out;
    for (const c of this.b.present()) {
      const me = c.name.toLowerCase();
      if (!/^follow\b/i.test(String(this.b.jobs.get(me) || "")) || this.b.handBusy(me)) continue;
      const body = (cur.companions || []).find((x) => String(x.name).toLowerCase() === me);
      if (!body || !Number.isFinite(body.x) || (body.dim && cur.dimension && body.dim !== cur.dimension)) continue;
      const d = Math.hypot(body.x - cur.x, body.z - cur.z);
      if (d > maxD) continue;
      out.push({ c, me, body, d, ordered: this.b.orders.get(me)?.kind === "follow" });
    }
    return out;
  }
  /** A follow the player ordered and has not paused (by staying put). */
  followOrders() {
    const out = [];
    for (const c of this.b.present()) {
      const o = this.b.orders.get(c.name.toLowerCase());
      if (o?.kind === "tag" || (o?.kind === "follow" && !o.pinned && !o.trip)) out.push({ c, me: c.name.toLowerCase(), o });
    }
    return out;
  }

  /** Every game state (≈5 s): follow ending, then the tag-along moments. */
  tick(prev, cur) {
    // An undelivered note must not keep pend.has(me) true forever.
    for (const [me, top] of this.pend) {
      const notes = this.pending(me);
      if (notes.length !== 1 + (top.others?.length || 0)) this.storePending(me, notes);
    }
    if (!cur || !Number.isFinite(cur.x) || Date.now() - (cur.at || Date.now()) > 30_000) return;
    try { this.endTick(cur); } catch (e) { this.log(`follow end: ${e.message}`); }
    const finds = this.findsIn(cur);
    if (!this.on()) { this.queue = []; return; }
    const fl = this.followers(cur);
    if (!fl.length) { this.queue = []; return; }
    const now = Date.now(), mc = this.mc();
    const add = (t) => { if (!this.queue.some((q) => q.kind === t.kind && q.key === t.key)) this.queue.push({ at: now, until: now + 120_000, ...t }); };
    for (const f of finds) add({ kind: "find", key: f.key, find: f, until: now + 300_000, shot: true });
    if (prev?.dimension && cur.dimension && prev.dimension !== cur.dimension) add({ kind: "dim", key: cur.dimension, dim: cur.dimension });
    else if (cur.biome && mc.alongBiome !== false) {
      if (!PASSING.test(short(cur.biome)) && cur.biome !== this.biomeCand?.biome) this.biomeCand = { biome: cur.biome, since: now, from: this.biomeCand?.biome || prev?.biome || "" };
      const bc = this.biomeCand;
      if (bc && bc.from && bc.from !== bc.biome && now - bc.since >= 8000 && !bc.sent && cur.biome === bc.biome) {
        bc.sent = true;
        if (now - (this.biomeSaid.get(bc.biome) || 0) > 30 * 60_000) add({ kind: "biome", key: bc.biome, biome: bc.biome, shot: true, until: now + 60_000 });
      }
    }
    if (prev && Number(prev.time) < 13000 && Number(cur.time) >= 13000 && /overworld/.test(String(cur.dimension || "overworld"))) add({ kind: "night", key: "night", until: now + 90_000 });
    const lookMin = Number(mc.alongLookMin ?? 6) || 0;
    const moved = this.lookPos ? Math.hypot(cur.x - this.lookPos.x, cur.z - this.lookPos.z) : 999;
    if (lookMin > 0 && mc.alongShots !== false && now - this.lookAt > lookMin * 60_000 && moved >= 40) add({ kind: "look", key: "look", shot: true, until: now + 60_000 });
    const gatherMin = Number(mc.alongGatherMin ?? 4) || 0;
    if (gatherMin > 0 && this.b.mc().grabHand !== false && fl.some(f=>!this.b.company?.(f.me)) && now - this.gatherAt > gatherMin * 60_000) add({ kind: "gather", key: "gather", until: now + 60_000 });
    this.queue = this.queue.filter((q) => q.until > now).slice(-6);
    if (!this.queue.length || !this.canAsk(cur, now)) return;
    const order = ["find", "dim", "biome", "night", "look", "gather"];
    this.queue.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
    const t = this.queue.shift();
    this.fire(t, cur, fl);
  }
  canAsk(cur, now = Date.now()) {
    const mc = this.mc();
    if (this.sending) return false;
    if (now - this.lastAt < Math.max(20, Number(mc.alongGapSec ?? 75) || 75) * 1000) return false;
    this.hour = this.hour.filter((t) => now - t < 3_600_000);
    if (this.hour.length >= Math.max(1, Number(mc.alongPerHour ?? 12) || 12)) return false;
    if (now - (this.b.playerLine?.at || 0) < 15_000) return false;                  // the player is talking: their turn
    if ((cur.hostile || 0) >= 3) return false;                                       // a fight
    if (this.b.plans?.some?.((p) => !p.done && now - p.at < 60_000)) return false;   // a group answer is on its way
    return true;
  }
  pick(fl, t) {
    const now = Date.now();
    const ok = fl.filter((f) => !this.pend.has(f.me) && !this.b.deaf?.get(f.me)?.stage && now - (this.b.lastReq?.get(f.me)?.at || 0) > 8_000);
    if (!ok.length) return null;
    if (t.kind === "gather") {
      // the one with room in its pockets that is not picking anything up yet
      ok.sort((a, b) => (this.b.grabs?.has(a.me) ? 1 : 0) - (this.b.grabs?.has(b.me) ? 1 : 0) || (this.asked.get(a.me) || 0) - (this.asked.get(b.me) || 0));
      const f = ok[0];
      if (this.b.grabs?.has(f.me) && now - (this.b.grabs.get(f.me)?.at || 0) < 10 * 60_000) return null;
      if (Number.isFinite(f.body.free) && f.body.free <= 1) return null;
      return f;
    }
    if (t.kind === "find" && t.find) ok.sort((a, b) => Math.hypot(a.body.x - t.find.x, a.body.z - t.find.z) - Math.hypot(b.body.x - t.find.x, b.body.z - t.find.z));
    else ok.sort((a, b) => (this.asked.get(a.me) || 0) - (this.asked.get(b.me) || 0));
    return ok[0];
  }
  fire(t, cur, fl) {
    const f = this.pick(fl, t);
    const now = Date.now();
    if (t.kind === "gather") this.gatherAt = now;
    if (t.kind === "look") { this.lookAt = now; this.lookPos = { x: cur.x, z: cur.z }; }
    if (!f) return false;
    if (t.kind === "biome") this.biomeSaid.set(t.biome, now);
    const text = this.prompt(t, f, cur);
    if (!text) return false;
    this.lastAt = now; this.hour.push(now); this.asked.set(f.me, now);
    const go = (image) => this.send(f.c.name, t.kind, text, image, t);
    if (t.shot && this.mc().alongShots !== false && this.e.takeShot) {
      this.sending = true;
      Promise.resolve(this.e.takeShot(3500)).catch(() => null).then((url) => go(url || null)).finally(() => { this.sending = false; });
    } else go(null);
    return true;
  }
  send(name, kind, text, image, t = {}) {
    const me = String(name).toLowerCase();
    // v0.50.0: friend moments use the same note (mode talk | visit | give; meta: find key, the job to go back to)
    const mode = t.mode || (kind === "settle" || kind === "free" ? "own" : "along");
    const note = { kind, text, at: Date.now(), image: image || null, mode, meta: t.meta || (t.find ? { find: t.find.key } : null), slot: t.slot || "" };
    const head = t.head || { find: `spotted ${t.find?.en || "something"}`, biome: `walked into ${short(t.biome)}`, dim: `came along into ${short(t.dim)}`, night: "night is falling", look: "a look at the player's screen", gather: "anything to pick up on the way?", settle: "the player stays put - own thing near by", free: "the player let it go" }[kind] || kind;
    const sent = this.e.pushOp({ op: "info", name, text: `[hub] (along:${kind}) ${String(head).slice(0, 120)}` });
    if (sent === 0) return false;
    // A newer reaction can replace an older one of the same kind, never a pending job.
    const pending = this.pending(me).filter(p => p.kind !== kind);
    this.storePending(me, [note, ...pending]);
    this.log(`${name}: tag-along (${kind}${image ? ", screenshot" : ""}) -> ${head}`);
    if (kind === "find" && t.find) this.e.add?.({ kind: "event", type: "note", text: `${name}: ${t.find.ko} 발견 (${t.find.x}, ${t.find.z} · ${t.find.d}칸)` });
    return true;
  }

  /** What the group is short of (food, torches, wood), from the pockets of everyone. */
  needs(cur) {
    const tot = {};
    const addInv = (inv) => { for (const [k, n] of Object.entries(inv || {})) { const id = short(k); tot[id] = (tot[id] || 0) + (Number(n) || 0); } };
    addInv(cur.inventory);
    for (const b of cur.companions || []) addInv(b.inv);
    const sum = (re) => Object.entries(tot).filter(([k]) => re.test(k)).reduce((a, [, n]) => a + n, 0);
    const out = [];
    if (sum(FOOD) < 12) out.push("food");
    if (this.e.packProfile?.()?.id !== "sunlit" && sum(/^torch$/) < 16) out.push(sum(/^(coal|charcoal)$/) < 4 ? "coal (for torches)" : "torches");
    if (sum(/_(log|stem)$/) + sum(/_planks$/) / 4 < 16) out.push("wood (logs)");
    if (sum(/^(sugar_cane|leather)$/) < 3 && sum(/^book$/) < 3) out.push("sugar cane / leather (books for enchanting)");
    return out;
  }
  /** Animals / trees around the player, for the gather question. */
  around(cur) {
    const out = [];
    for (const [id, n] of Object.entries(cur.mobs || {})) if (ANIMALS[id] && n >= 2) out.push(`${n} ${ANIMALS[id]}`);
    const wide = cur.wide?.samples || [];
    const near = wide.filter((s) => s.r <= 32);
    if (near.some((s) => /leaves|_log$/.test(String(s.top)))) out.push("trees close by");
    if (near.some((s) => /sand$/.test(String(s.top)))) out.push("sand");
    if (near.some((s) => /water/.test(String(s.top)))) out.push("water (sugar cane, clay along the edges)");
    if (cur.biome) out.push(`biome ${short(cur.biome)}${biomeTip(cur.biome) ? ` (${biomeTip(cur.biome)})` : ""}`);
    return out;
  }
  prompt(t, f, cur) {
    const user = this.user(), nick = this.nick();
    const dir = (x, z) => { const c = compass(x - cur.x, z - cur.z); return c ? `to the ${c}` : "right here"; };
    const needs = this.needs(cur);
    const needText = needs.length ? `The group is short of: ${needs.join(", ")}.` : "The group has the basics (food, torches, wood).";
    const grab = this.b.grabText?.(f.c.name) || "";
    const small = this.b.company?.(f.c.name) ? `Stay near ${user}, even when they stop. You may eat or notice loose drops close by. No mining, collecting blocks, contests or new projects. Command "" keeps following.` : this.e.packProfile?.()?.id === "sunlit" ? `Stay with ${user}. Notice farms, animals, seasonal fruit and fishing spots. No mining or races. Command "" keeps following.` : `You may also do ONE small thing on the way, then keep following: \`follow_grab <what>\` (you keep following and grab <what> within a few blocks: logs, sand, sugar_cane, mushrooms, flowers, ores …), or a quick \`mine <block> <up to 12>\` / \`get <item> <up to 8>\` close by (the hub sends you after ${user} again right after). Or command "" = just keep following. No long jobs, no building, never walk off alone.`;
    const frame = `TAG-ALONG MOMENT - you are out and about with ${user} (following them${f.ordered ? ", they asked you to come along" : ""}). Be a friend walking next to them, not a silent bodyguard.`;
    const tail = `"message": ONE short, natural line in your own voice - or "" when there is nothing worth saying (silence is fine; do not narrate, do not repeat what others just said). ${grab ? `You already pick up: ${grab}.` : ""}`;
    switch (t.kind) {
      case "find": {
        const s = t.find;
        return `${frame}\nYou spot ${s.en} about ${s.d} blocks ${dir(s.x, s.z)} of ${user} (around x=${s.x} z=${s.z})${s.inside ? " - you are standing in it right now" : ""}. Point it out to ${user} like a friend would (what it is, why it is cool or dangerous, maybe suggest checking it out together). You do not walk off to it alone - ${user} decides.${t.image ? " A screenshot of what they see is attached." : ""}${this.mc().placeNames !== false ? ` You may give the place a short, fun name the group will remember it by (your style, e.g. after its look or something that just happened): add "name":"<name>" to your answer, and use the name in your line.` : ""}\n${small}\n${tail}`;
      }
      case "biome": {
        const tip = biomeTip(t.biome);
        return `${frame}\nYou just walked into ${short(t.biome)} together${tip ? ` (${tip})` : ""}. If it is worth a word (the look of it, what it is good for, a joke, a memory), say it; otherwise nothing.${t.image ? " A screenshot of what they see is attached." : ""} ${needText}\n${small}\n${tail}`;
      }
      case "dim":
        return `${frame}\nYou came along into ${short(t.dim)}${/nether/.test(t.dim) ? " (lava, ghasts, piglins - gold armor keeps piglins calm)" : /end/.test(t.dim) ? " (endermen: do not look at them; the void at the edges)" : ""}. One line if it fits (excited, nervous, a plan). Command "" (keep following).\n${tail}`;
      case "night":
        if ((() => { try { return this.b?.engine?.packProfile?.()?.id === "sunlit"; } catch { return false; } })()) return `${frame}\nNight is falling while you are out with ${user}. In this pack no monsters come out on the surface at night - it is a calm farm evening, nothing to fear. One line if it fits (the sky, the day's work, dinner, sleep); never about mobs or danger. ${needText}\n${small}\n${tail}`;
        return `${frame}\nNight is falling while you are out with ${user}${cur.sky === false ? " (you are underground / inside)" : ""}. One line if it fits: torches, a bed or a shelter, heading back, or staying close in the dark. ${needText}\n${small}\n${tail}`;
      case "look":
        return `${frame}\nThis is what ${user} sees right now (screenshot attached). Look at it like a friend next to them: if something stands out (a view, an animal, a structure, ores in a wall, danger, something ${user} built or holds), say ONE line about exactly that. If nothing does: "message":"" and command "".\n${small}\n${tail}`;
      case "gather": {
        const around = this.around(cur);
        return `${frame}\nYou have been walking behind ${user} for a while. Decide like a player would whether to pick something up on the way that the group can use. ${needText}${around.length ? ` Around here: ${around.join("; ")}.` : ""}\n${small}\nPick at most one thing and only when it is really around here; nothing useful -> command "". "message" is normally "" (one line only to announce it, e.g. "I'll grab some sugar cane on the way").`;
      }
      case "settle":
        return `${user} has stopped here for a while${cur.held && short(cur.held) !== "air" ? ` (holding ${short(cur.held)})` : ""}${cur.sky === false ? " (underground / inside)" : ""} and does not need you right behind them now. Do something useful NEAR here (within ~30 blocks) instead of standing around: gather what the group lacks, help with what ${user} is doing, light the place up, craft, or your own project if it is close. Not \`follow\`. When ${user} moves on, the hub calls you to follow again. ${needText}\n"message": "" or one line.`;
      case "free":
        return `${user} crouched at you twice = "you don't have to follow me now - go do your thing". Pick your own next thing (your project, something useful for the group) and start it now. Not \`follow\`. "message": a line or nothing (a wave is enough).`;
      default:
        return "";
    }
  }
  pending(me) {
    const top = this.pend.get(me);
    if (!top) return [];
    const { others = [], ...first } = top;
    return [first, ...others].filter(p => Date.now() - p.at <= (p.kind === "poke" ? 12_000 : p.mode === "talk" ? 45_000 : 120_000));
  }
  storePending(me, notes) {
    if (!notes.length) this.pend.delete(me);
    else this.pend.set(me, { ...notes[0], others: notes.slice(1) });
  }
  /** The prompt of a pending note (taken once), or null when it is stale / gone. */
  take(me, kind) {
    const notes = this.pending(me);
    const i = notes.findIndex(p => !kind || p.kind === kind);
    const result = i < 0 ? null : notes.splice(i, 1)[0];
    this.storePending(me, notes);
    return result;
  }
  /** The model's answer to a tag-along note: only small things on the way, following again afterwards. */
  fix(name, a, kind, mode = "", meta = null) {
    const nick = this.nick();
    const parts = String(a.command || "").split(";").map((s) => s.trim()).filter(Boolean);
    mode ||= kind === "settle" || kind === "free" ? "own" : "along";
    // "talk" = words only (inline gestures allowed), "give" = + give, "visit" = + one goto
    // (then back to its job), "own" = its own choice (not follow)
    if (mode === "talk") return { message: a.message || "", command: "" };
    if (mode === "give" || mode === "visit") {
      const out = [];
      let walked = false;
      for (const part of parts) {
        if (/^(bodylang|eat_food|equip|give|drop|toss)\b/i.test(part)) { out.push(part); continue; }
        if (mode === "visit" && !walked && /^goto\s+-?\d+(\s+-?\d+){1,2}\s*$/i.test(part)) { out.push(part); walked = true; continue; }
        this.log(`${name}: ${kind} answer "${part}" dropped (${mode})`);
      }
      if (walked && meta?.back) out.push(meta.back);
      a.command = out.join("; ");
      delete a.steps; delete a.order;
      if (kind === "find") delete a.name;
      return a;
    }
    const own = mode === "own";
    const travel = !own && (this.b.company?.(name) || this.b.orders?.get(String(name).toLowerCase())?.trip || this.e.packProfile?.()?.id === "sunlit");
    const out = [];
    let quick = false;
    for (const part of parts) {
      let m;
      if (travel && /^pickup_drops$/i.test(part)) { out.push(part); continue; }
      if (travel && /^(?:mine|get|collect|gather|follow_\w+|\w+_along)\b/i.test(part)) { a.message = ""; continue; }
      if (/^(follow_grab|follow_collect|follow_gather|collect_along|gather_along|grab_along|follow_pick)\b/i.test(part)) { if (!own) out.push(part); continue; }
      if (/^(follow|come)\b/i.test(part)) continue;   // it follows already (own time: not following is the point)
      if (own) { out.push(part); continue; }
      if (!quick && (m = /^(mine|get|collect)\s+(?:minecraft:)?([a-z0-9_]+)(?:\s+(\d+))?/i.exec(part))) {
        const cap = m[1].toLowerCase() === "get" ? 8 : 12;
        out.push(`${m[1].toLowerCase()} ${m[2].toLowerCase()} ${Math.max(1, Math.min(cap, Number(m[3]) || cap))}`);
        quick = true;
        continue;
      }
      if (/^(bodylang|eat_food|equip|give|drop|toss)\b/i.test(part)) { out.push(part); continue; }
      this.log(`${name}: tag-along answer "${part}" dropped (only small things on the way)`);
    }
    if (quick && nick) out.push(`follow ${nick}`);
    a.command = out.join("; ");
    if (!own) delete a.steps;
    else if (Array.isArray(a.steps)) a.steps = a.steps.filter((s) => !/^(follow|come)\b/i.test(String(s).trim()));
    delete a.order;
    return a;
  }

  // ---------- structures ----------
  /** New structures in the game state -> remembered in the world's life (finds); returns the new ones worth a word. */
  findsIn(cur) {
    const list = Array.isArray(cur.structures) ? cur.structures : [];
    if (!list.length) return [];
    const life = this.b.store.life();
    life.finds ||= [];
    const out = [];
    for (const row of list) {
      if (!Array.isArray(row) || row.length < 6) continue;
      const [id, x, y, z, inside, d] = row;
      const info = structInfo(id);
      if (!info.worth || !Number.isFinite(Number(x))) continue;
      if (/mineshaft/.test(id) && !inside) continue;
      if (!inside && Number(d) > (info.worth >= 3 ? 112 : info.worth === 2 ? 80 : 40)) continue;
      const key = `${cur.dimension || ""}|${short(id)}|${Math.round(x)}|${Math.round(z)}`;
      if (life.finds.some((f) => f.key === key)) continue;
      const f = { key, id: short(id), ko: info.ko, en: info.en, x: Math.round(x), y: Math.round(y), z: Math.round(z), dim: cur.dimension || "", at: Date.now(), d: Math.round(d), inside: Boolean(inside) };
      life.finds.push(f);
      life.finds = life.finds.slice(-150);
      out.push(f);
      try { this.e?.story?.found(f, info.worth); } catch {}
      this.log(`structure found near the player: ${short(id)} at ${f.x} ${f.y} ${f.z} (${f.d} blocks)`);
    }
    if (out.length) { try { this.b.store.saveLife(); } catch {} }
    return out;
  }
  /** Lines for the prompt: structures found within 400 blocks (same dimension). */
  findLines(pos) {
    const finds = this.b.store.life().finds || [];
    if (!pos || !Number.isFinite(pos.x) || !finds.length) return "";
    const near = finds.filter((f) => (!f.dim || !pos.dim || f.dim === pos.dim) && Math.hypot(f.x - pos.x, f.z - pos.z) <= 400)
      .map((f) => ({ f, d: Math.round(Math.hypot(f.x - pos.x, f.z - pos.z)) })).sort((a, b) => a.d - b.d).slice(0, 5);
    if (!near.length) return "";
    return near.map(({ f, d }) => `${f.en.replace(/ \(.*$/, "")}${f.name ? ` "${f.name}" (named by ${f.namedBy || "you"})` : ""} ${d} blocks ${compass(f.x - pos.x, f.z - pos.z) || "here"} (x=${f.x} z=${f.z})`).join("; ");
  }

  // ---------- follow ending ----------
  endTick(cur) {
    const mc = this.mc(), mode = String(mc.followEnd ?? "both");
    const now = Date.now();
    // where the player stands still
    if (!this.still || this.still.dim !== (cur.dimension || "") || Math.hypot(cur.x - this.still.x, cur.z - this.still.z) > 10) this.still = { x: cur.x, z: cur.z, dim: cur.dimension || "", since: now };
    const orders = this.followOrders().filter(({ c, me, o }) => {
      if (o.kind !== "tag") return true;
      const expired = now - o.at >= this.b.tagMinutes() * 60_000 || (o.photoEnd && now >= o.photoEnd);
      if (!expired) return !o.trip && !o.requested && !this.b.handBusy(me) && !this.b.steps?.get(me)?.list?.length;
      // The temporary order may have been overtaken by mining or another job.
      // Never cancel a newer task or its queued steps.
      if (this.b.handBusy(me) || this.b.building?.has(me) || this.b.steps?.get(me)?.list?.length || !/^follow\b/i.test(this.b.jobs.get(me) || "")) {
        this.b.endOrder(c.name, "동행 시간 종료", true);
        if (o.back) this.b.orders.set(me, o.back);
      } else {
        this.stopFollow(c);
        if (o.back) this.b.orders.set(me, o.back);
        else this.b.setOrder(c.name, {kind:"free"}, "temporary follow expired");
        this.e.systemChat?.(`§7[허브] ${c.name} ${o.photoEnd ? "사진 끝" : "동행 시간 종료"} · ${o.back ? "하던 일 마저 해요" : "각자 할 일 해요"}§r`);
      }
      return false;
    });
    // a paused follow comes back when the player moves on; it ends after followPauseMax
    for (const { c, me, o } of orders) {
      if (!o.paused) continue;
      const away = o.paused.dim !== (cur.dimension || "") || Math.hypot(cur.x - o.paused.x, cur.z - o.paused.z) > 40;
      if (away) { this.resume(c, o); continue; }
      if (now - o.paused.at > Math.max(1, Number(mc.followPauseMax ?? 20) || 20) * 60_000) {
        this.b.endOrder(c.name, "settled");
        this.b.setOrder(c.name, { kind: "free" }, "the player stayed put a long time");
        this.log(`${c.name}: paused follow over (the player stayed put ${Math.round((now - o.paused.at) / 60000)} min) -> free time`);
      }
    }
    if (mode === "off" || !orders.length) { this.insideSince = 0; return; }
    // home: back at the base after being away
    if (mode === "home" || mode === "both") {
      const base = homeBase(this.b.store.life().places, { x: cur.x, z: cur.z, dim: cur.dimension || "" });
      if (base && (!base.dim || !cur.dimension || base.dim === cur.dimension)) {
        const r = protectRadius(base) + 4, d = Math.hypot(cur.x - base.x, cur.z - base.z);
        if (d > r + 16) this.outsideAt = now;
        if (d <= r) this.insideSince ||= now; else this.insideSince = 0;
        if (this.insideSince && now - this.insideSince >= 15_000) {
          const rel = orders.filter(({ o }) => (o.at || 0) < this.outsideAt);
          if (rel.length) { this.releaseAll(rel.map((x) => x.c), "home", base.name); return; }
        }
      } else this.insideSince = 0;
    }
    // settle: the player has stayed within 10 blocks for followSettleMin
    if (mode === "settle" || mode === "both") {
      const min = Math.max(1, Number(mc.followSettleMin ?? 3) || 3) * 60_000;
      // still this long, and this long since the follow was (re)given
      const pause = orders.filter(({ me, o }) => !o.paused && now - Math.max(this.still.since, o.at || 0) >= min && !this.b.building?.has(me));
      if (pause.length) this.pauseAll(pause, cur);
    }
  }
  stopFollow(c) {
    const me = c.name.toLowerCase();
    if (/^follow\b/i.test(String(this.b.jobs.get(me) || ""))) {
      this.e.pushOp({ op: "cmd", name: c.name, line: "stop", started: -1 });
      this.b.jobs.delete(me);
    }
    this.b.steps?.delete(me);
    if (this.b.grabs?.has(me)) this.b.grabStop?.(c.name, "follow over");
  }
  pauseAll(list, cur) {
    const names = [];
    for (const { c, o } of list) {
      o.paused = { x: this.still.x, z: this.still.z, dim: this.still.dim, at: Date.now() };
      this.stopFollow(c);
      names.push(c.name);
    }
    this.log(`the player stayed put ${Math.round((Date.now() - this.still.since) / 60000)} min -> ${names.join(", ")} do their own thing near by (follow again when the player moves on)`);
    this.e.add?.({ kind: "event", type: "note", text: `${names.join(", ")}: 내가 한자리에 있어서 근처에서 각자 할 일 (움직이면 다시 따라옴)` });
    this.e.systemChat?.(`§7[허브] 여기 좀 있을 것 같아서 ${names.join(", ")} 근처에서 각자 할 일 해요 · 움직이면 다시 따라와요§r`);
    // one call each (they know why), within the hourly cap
    for (const { c } of list) {
      if (this.hour.filter((t) => Date.now() - t < 3_600_000).length >= Math.max(1, Number(this.mc().alongPerHour ?? 12) || 12) + 4) break;
      this.hour.push(Date.now());
      this.send(c.name, "settle", this.prompt({ kind: "settle" }, { c, ordered: true }, cur), null);
    }
  }
  resume(c, o) {
    const me = c.name.toLowerCase(), nick = this.nick();
    o.paused = null;
    if (o.kind !== "tag") o.at = Date.now();
    if (!nick || this.b.building?.has(me)) return;
    this.b.steps?.delete(me);
    this.b.jobs.set(me, `follow ${nick}`); this.b.jobAt.set(me, Date.now());
    this.b.lastSource?.set(me, "player");
    this.b.note?.(me, `follow ${nick}`);
    this.e.pushOp({ op: "follow", name: c.name, to: nick, why: "order" });
    this.log(`${c.name}: the player moved on -> follows again`);
    if (!this.resumeSaid || Date.now() - this.resumeSaid > 20_000) { this.resumeSaid = Date.now(); this.e.systemChat?.(`§7[허브] 다시 출발 · 따라와요§r`); }
  }
  releaseAll(list, why, where = "") {
    const names = [];
    for (const c of list) {
      this.b.endOrder(c.name, why === "home" ? "home" : "stopped", true);
      this.b.setOrder(c.name, { kind: "free" }, why === "home" ? "back at the base" : "the player let them go");
      this.stopFollow(c);
      names.push(c.name);
    }
    if (!names.length) return names;
    this.log(`${why === "home" ? `back at ${where || "the base"}` : "crouch signal"} -> follow over for ${names.join(", ")} (free time)`);
    this.e.add?.({ kind: "event", type: "note", text: `${names.join(", ")}: ${why === "home" ? "기지 도착 → 따라오기 끝" : "따라오기 끝"} (자유시간)` });
    this.e.systemChat?.(`§7[허브] ${why === "home" ? "기지 도착 · " : ""}따라오기 끝 → ${names.join(", ")} 각자 할 일 해요§r`);
    // one shared free-time turn a few seconds later (the game state shows them idle by then)
    const t = setTimeout(() => { try { this.e.freeTimeCheck?.(true); } catch {} }, 5000);
    t.unref?.();
    return names;
  }

  // ---------- crouch signals ----------
  sneak(ev) {
    if (this.mc().sneakFollow === false || !ev) return null;
    const cur = this.e.stateRaw, nick = this.nick();
    if (!nick) return null;
    const isFollowing = (c) => { const me = c.name.toLowerCase(), o = this.b.orders.get(me); return (o?.kind === "follow" && !o.paused) || /^follow\b/i.test(String(this.b.jobs.get(me) || "")); };
    if (Number(ev.n) === 2) {
      const c = ev.target ? this.b.resolve(ev.target) : null;
      if (!c) return null;
      if (isFollowing(c)) {
        this.releaseOne(c);
        return { who: [c.name], did: "free" };
      }
      return { who: this.callAll([c]), did: "follow" };
    }
    // three or more: everyone near
    const near = this.b.present().filter((c) => {
      const b = (cur?.companions || []).find((x) => String(x.name).toLowerCase() === c.name.toLowerCase());
      return b && Number.isFinite(b.x) && (!b.dim || !ev.dim || b.dim === ev.dim) && Math.hypot(b.x - ev.x, b.z - ev.z) <= 32;
    });
    if (!near.length) return null;
    const fol = near.filter(isFollowing);
    if (fol.length) { this.releaseAll(fol, "sneak"); for (const c of fol) this.e.act?.(c.name, "wave"); return { who: fol.map((c) => c.name), did: "free" }; }
    return { who: this.callAll(near), did: "follow" };
  }
  releaseOne(c) {
    const me = c.name.toLowerCase();
    if (this.b.orders.get(me)?.kind === "follow") this.b.endOrder(c.name, "stopped", true);
    this.b.setOrder(c.name, { kind: "free" }, "crouch signal");
    this.stopFollow(c);
    this.e.act?.(c.name, "wave");
    this.e.systemChat?.(`§7[허브] ${c.name}: 따라오기 끝 → 자기 일§r`);
    this.log(`${c.name}: crouch signal -> follow over, its own thing`);
    this.hour.push(Date.now());
    this.send(c.name, "free", this.prompt({ kind: "free" }, { c }, this.e.stateRaw || {}), null);
  }
  /** v0.109.0: everyone comes to the player and stays there until the picture is taken (or the short company is over). */
  gatherAll(list, photo) {
    const nick = this.nick(), out = [], busy = [], cur = this.e.stateRaw || {};
    for (const c of list) {
      const me = c.name.toLowerCase();
      if (this.b.building?.has(me)) { busy.push(c.name); continue; }
      const had = this.b.orders.get(me);
      if (had?.kind === "follow" && (had.pinned || had.trip) && !had.target) { delete had.paused; had.photo = photo; }
      else {
        const o = this.b.setOrder(c.name, { kind: "tag", requested: true, photo }, photo ? "together for a picture" : "called together");
        if (had?.kind === "job") o.back = had; else if (had?.back) o.back = had.back;
      }
      if (this.b.grabs?.has(me)) this.b.grabStop?.(c.name, "called together");
      this.b.steps?.delete(me);
      this.b.owed?.delete(me); this.b.idlePending?.delete(me);
      this.b.jobs.set(me, `follow ${nick}`); this.b.jobAt.set(me, Date.now());
      this.b.lastSource?.set(me, "player");
      this.b.note?.(me, `follow ${nick}`);
      const body = (cur.companions || []).find((x) => String(x.name).toLowerCase() === me);
      if (body?.dim && cur.dimension && body.dim !== cur.dimension) this.e.pushOp({ op: "summon", name: c.name, why: "gather" });
      this.e.pushOp({ op: "follow", name: c.name, to: nick, why: "gather" });
      out.push(c.name);
    }
    if (out.length || busy.length) this.e.systemChat?.(`§7[허브] ${out.length ? `${out.join(", ")}: ${photo ? "사진 찍으러 " : ""}모여요` : ""}${busy.length ? `${out.length ? " · " : ""}${busy.join(", ")}: 짓는 중이라 못 가요` : ""}§r`);
    if (out.length) this.log(`called together${photo ? " for a picture" : ""} -> ${out.join(", ")} follow${busy.length ? ` (${busy.join(", ")} building)` : ""}`);
    return out;
  }
  /** The player took a picture: those who came for it may go again shortly after (another picture keeps them longer). */
  photoTaken() {
    for (const o of this.b.orders.values()) if (o.photo) { if (o.kind === "tag") o.photoEnd = Date.now() + 25_000; else delete o.photo; }
  }
  callAll(list) {
    const nick = this.nick(), out = [], busy = [];
    for (const c of list) {
      const me = c.name.toLowerCase();
      if (this.b.building?.has(me)) { busy.push(c.name); continue; }
      this.b.setOrder(c.name, { kind: "follow", pinned: true }, "crouch signal");
      this.b.steps?.delete(me);
      this.b.jobs.set(me, `follow ${nick}`); this.b.jobAt.set(me, Date.now());
      this.b.lastSource?.set(me, "player");
      this.b.note?.(me, `follow ${nick}`);
      this.e.pushOp({ op: "follow", name: c.name, to: nick, why: "sneak" });
      this.e.act?.(c.name, "nod");
      out.push(c.name);
    }
    if (out.length) this.e.systemChat?.(`§7[허브] ${out.join(", ")}: 따라와요${busy.length ? ` · ${busy.join(", ")}는 짓던 거 마저 지어요` : ""}§r`);
    else if (busy.length) this.e.systemChat?.(`§7[허브] ${busy.join(", ")}: 짓는 중이라 다 짓고 갈게요§r`);
    if (out.length) this.log(`crouch signal -> ${out.join(", ")} follow${busy.length ? ` (${busy.join(", ")} building)` : ""}`);
    return out;
  }
}
