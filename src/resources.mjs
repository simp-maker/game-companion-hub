// v0.38: the resource map - what the game script saw in each 16x16 chunk (logs, exposed sand / gravel / clay / dirt /
// stone / ores, plants, open water, buildings), kept per world in data/resources.json, plus the spots that did not
// work out lately (unreachable, nothing got). The material planner (modbrain.mjs) asks it where to go for an item.

/** Source blocks for a material (what to mine for it), in the order to try. */
const ORE = (m) => [`${m}_ore`, `deepslate_${m}_ore`];
export const SOURCES = {
  log: (k) => /_(log|stem)$/.test(k), planks: (k) => /_(log|stem)$/.test(k), stick: (k) => /_(log|stem)$/.test(k),
  crafting_table: (k) => /_(log|stem)$/.test(k), chest: (k) => /_(log|stem)$/.test(k), wood: (k) => /_(log|stem)$/.test(k),
  dirt: ["dirt", "coarse_dirt", "rooted_dirt", "podzol", "mud"],
  cobblestone: ["stone"], stone: ["stone"], cobbled_deepslate: ["deepslate"],
  sand: ["sand"], red_sand: ["red_sand"], glass: ["sand", "red_sand"], gravel: ["gravel"], flint: ["gravel"], clay: ["clay"], clay_ball: ["clay"],
  coal: ORE("coal"), raw_iron: ORE("iron"), iron_ingot: ORE("iron"), iron_ore: ORE("iron"), raw_copper: ORE("copper"), copper_ingot: ORE("copper"),
  raw_gold: [...ORE("gold"), "nether_gold_ore"], gold_ingot: [...ORE("gold"), "nether_gold_ore"], redstone: ORE("redstone"), lapis_lazuli: ORE("lapis"),
  diamond: ORE("diamond"), emerald: ORE("emerald"), quartz: ["nether_quartz_ore"], ancient_debris: ["ancient_debris"], netherite_scrap: ["ancient_debris"],
  sugar_cane: ["sugar_cane"], paper: ["sugar_cane"], pumpkin: ["pumpkin"], melon_slice: ["melon"], melon: ["melon"], cactus: ["cactus"], bamboo: ["bamboo"],
  brown_mushroom: ["brown_mushroom"], red_mushroom: ["red_mushroom"], sweet_berries: ["sweet_berry_bush"], kelp: ["kelp_plant", "kelp"],
  netherrack: ["netherrack"], blackstone: ["blackstone"], basalt: ["basalt"], soul_sand: ["soul_sand"], soul_soil: ["soul_soil"], obsidian: ["obsidian"],
  glowstone_dust: ["glowstone"], glowstone: ["glowstone"], sandstone: ["sandstone", "sand"], terracotta: ["terracotta"], snowball: ["snow_block"],
};
// v0.133.0: how long a seen chunk / a good spot stays known. Was 6 h (dropped after 12 h) and 3 h: every new day of play
// began with only the loaded ground known, so "nothing around" was said with the forest of yesterday 150 blocks away.
export const KEEP_MS = 14 * 24 * 3600_000, GOOD_MS = 7 * 24 * 3600_000;
/** Items that are the block itself when mined (mine <block> gives them); others come from it (ore -> raw, log -> planks …). */
const SELF = /^(dirt|sand|red_sand|gravel|clay|stone|cobblestone|deepslate|netherrack|blackstone|basalt|soul_sand|soul_soil|obsidian|sugar_cane|pumpkin|melon|cactus|bamboo|brown_mushroom|red_mushroom|kelp|sandstone|terracotta|[a-z_]+_(log|stem))$/;

/** v0.39: does this source test take logs (trees)? */
const treeSource = (hit) => hit("oak_log") || hit("spruce_log") || hit("birch_log") || hit("jungle_log") || hit("acacia_log") || hit("dark_oak_log") || hit("mangrove_log") || hit("cherry_log");
const norm = (id) => String(id || "").toLowerCase().replace(/^minecraft:/, "").trim();
/** Which block ids count as a source of item. A plain log id (oak_log) is its own source; any other log does for "log". */
export function sourcesFor(item) {
  const it = norm(item);
  if (/_(log|stem)$/.test(it)) return (k) => k === it;
  if (/_planks$/.test(it)) { const wood = it.replace(/_planks$/, ""); return (k) => k === `${wood}_log` || k === `${wood}_stem`; }
  const s = SOURCES[it];
  if (!s) return null;
  return typeof s === "function" ? s : (k) => s.includes(k);
}
/** "mine <what> <n>" for an item from a chosen source block. */
export function mineLine(item, block, n) {
  const it = norm(item);
  const what = block || it;
  return `mine ${what} ${n}`;
}
/** After mining the source: the item itself still has to be made (planks from logs, ingots from raw ore …)? */
export function needsMaking(item, block) {
  const it = norm(item);
  return !(SELF.test(it) || it === block || /^(raw_|coal$|diamond$|emerald$|redstone$|lapis_lazuli$|quartz$|flint$|clay_ball$|glowstone_dust$|melon_slice$|sweet_berries$|snowball$)/.test(it));
}

const ASIDE = "\u0000";   // v0.139.0: "<save>\0<world id>" = a map put aside
export class ResourceMap {
  constructor(store) {
    this.store = store;
    this.data = store.read("resources.json", {}) || {};
    this.dirty = false; this.savedAt = 0;
    // v0.139.0: the map follows the Minecraft world like the places do (store.useCoords)
    for (const w of Object.keys(this.data)) {
      if (w.includes(ASIDE)) continue;
      const of = store.lifeByWorld?.[w]?.coordsOf;
      if (!of) continue;
      if (this.data[w].of === undefined) this.data[w].of = of;
      else if (this.data[w].of !== of) this.moveWorld(w, this.data[w].of, of);
    }
    this.listen();
  }
  /** The store tells this map (the last one that listens) when the Minecraft world changes. */
  listen() { this.store.onCoords = (w, from, to, carry) => this.moveWorld(w, from, to, carry); }
  /** v0.139.0: another Minecraft world in the same save: its own map comes out, the one before is put aside. */
  moveWorld(w, from, to, carry = false) {
    const d = this.data[w];
    if (d) {
      if (!carry) { if (Object.keys(d.chunks || {}).length || d.good?.length) this.data[w + ASIDE + (from || "?")] = d; delete this.data[w]; }
      else if (from) this.data[w + ASIDE + from] = structuredClone(d);
    }
    const back = this.data[w + ASIDE + to];
    if (back) { this.data[w] = back; delete this.data[w + ASIDE + to]; }
    (this.data[w] ||= { chunks: {}, bad: [] }).of = to;
    this.dirty = true; this.save(true);
  }
  world() { const w = String(this.store.config.world || "default"); const d = (this.data[w] ||= { chunks: {}, bad: [] }); d.good ||= []; return d; }
  /** v0.47.3: a renamed / deleted save takes its map along / away. */
  renameWorld(from, to) { if (!this.data[from]) return; this.data[to] = this.data[from]; delete this.data[from]; for (const k of Object.keys(this.data)) if (k.startsWith(from + ASIDE)) { this.data[to + k.slice(from.length)] = this.data[k]; delete this.data[k]; } this.dirty = true; this.save(true); }
  dropWorld(name) { const all = Object.keys(this.data).filter((k) => k === name || k.startsWith(name + ASIDE)); if (!all.length) return; for (const k of all) delete this.data[k]; this.dirty = true; this.save(true); }
  save(force = false) {
    if (!this.dirty || (!force && Date.now() - this.savedAt < 60_000)) return;
    try { this.store.write("resources.json", this.data); this.dirty = false; this.savedAt = Date.now(); } catch {}
  }
  /** Scans from the game script ({dim, cx, cz, y, c, s, w, b, n}). Old entries (14 days) are dropped; at most 6000 chunks. */
  ingest(scans) {
    const w = this.world();
    let n = 0;
    for (const r of scans || []) {
      if (!r || !Number.isFinite(Number(r.cx)) || !Number.isFinite(Number(r.cz))) continue;
      w.chunks[`${r.dim || ""}|${r.cx}|${r.cz}`] = { dim: String(r.dim || ""), cx: Number(r.cx), cz: Number(r.cz), y: Number(r.y) || 64, c: r.c || {}, s: r.s || {}, water: (Number(r.w) || 0) / Math.max(1, Number(r.n) || 64), built: Number(r.b) || 0, village: r.village === true, trees: Number(r.t) >= 2 ? 2 : r.t ? 1 : 0, at: Date.now() };
      n++;
    }
    if (n) {
      const keys = Object.keys(w.chunks);
      if (keys.length > 6000) keys.sort((a, b) => w.chunks[a].at - w.chunks[b].at).slice(0, keys.length - 6000).forEach((k) => delete w.chunks[k]);
      for (const k of keys) if (Date.now() - w.chunks[k].at > KEEP_MS) delete w.chunks[k];
      this.dirty = true; this.save();
    }
    return n;
  }
  chunkAt(dim, x, z) { return this.world().chunks[`${dim || ""}|${Math.floor(x) >> 4}|${Math.floor(z) >> 4}`] || null; }
  /** A spot that did not work for item (unreachable, timed out, nothing got): left out for ms (one chunk around it). */
  markBad(dim, item, x, z, ms = 30 * 60_000, why = "") {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    const w = this.world();
    w.bad = (w.bad || []).filter((b) => b.until > Date.now()).slice(-80);
    w.bad.push({ dim: String(dim || ""), item: norm(item), x: Math.floor(x), z: Math.floor(z), until: Date.now() + ms, why: String(why).slice(0, 80) });
    this.dirty = true; this.save();
  }
  markGood(dim, item, block, x, y, z, n) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    const w = this.world(), it = norm(item);
    w.good = w.good.filter((g) => Date.now() - g.at < GOOD_MS && !(g.item === it && Math.abs(g.x - x) <= 12 && Math.abs(g.z - z) <= 12)).slice(-39);
    w.good.push({ dim: String(dim || ""), item: it, block: norm(block || item), x: Math.floor(x), y: Math.floor(y || 64), z: Math.floor(z), n: Number(n) || 4, at: Date.now() });
    this.dirty = true; this.save();
  }
  /** Known amount of item's sources around a spot (non-built chunks within r), or null when nothing there is known. */
  localCount(item, from, r = 24) {
    const hit = sourcesFor(item);
    if (!hit || !from) return null;
    // v0.39: only when most of the ground around is known - a village chunk next to an unscanned forest said "none
    // around" and sent them 100 blocks away; with half of it unknown the mod's own nearby list decides
    const x0 = (Math.floor(from.x) - r) >> 4, x1 = (Math.floor(from.x) + r) >> 4, z0 = (Math.floor(from.z) - r) >> 4, z1 = (Math.floor(from.z) + r) >> 4;
    let all = 0, seen = 0, n = 0;
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
      all++;
      const w = this.world().chunks, d = from.dim || "minecraft:overworld";
      const ch = w[`${d}|${cx}|${cz}`] || w[`|${cx}|${cz}`] || null;
      if (!ch || Date.now() - ch.at > 3 * 3600_000) continue;
      seen++;
      if (ch.built >= 3 && !(ch.trees >= 2 && treeSource(hit))) continue;   // v0.42.1: leaf-checked scans only
      for (const [b, c] of Object.entries(ch.c || {})) {
        const p = ch.s?.[b];
        if (hit(b) && !(p && this.isBad(d,item,p[0],p[2]))) n += c;
      }
    }
    return seen && seen * 2 >= all ? n : null;
  }
  isBad(dim, item, x, z) {
    const it = norm(item);
    return (this.world().bad || []).some((b) => b.until > Date.now() && (!b.dim || !dim || b.dim === dim) && (b.item === it || b.item === "*") && Math.abs(b.x - x) <= 20 && Math.abs(b.z - z) <= 20);
  }
  /** Fewer of block left at a spot after mining there (so the next pick may be another one). */
  used(dim, block, x, z, n) {
    const ch = this.chunkAt(dim, x, z);
    if (!ch || !ch.c[block]) return;
    ch.c[block] = Math.max(0, ch.c[block] - Math.max(1, Math.round(n / 2)));
    if (!ch.c[block]) delete ch.s[block];
    this.dirty = true;
  }
  /** Share of open water along the straight line from a to b (known chunks only), 0..1. */
  waterOnLine(dim, a, b) {
    const d = Math.hypot(b.x - a.x, b.z - a.z), steps = Math.max(1, Math.ceil(d / 12));
    let wet = 0, known = 0, run = 0, worst = 0;
    for (let i = 1; i < steps; i++) {
      const x = a.x + ((b.x - a.x) * i) / steps, z = a.z + ((b.z - a.z) * i) / steps;
      const ch = this.chunkAt(dim, x, z);
      if (!ch) { run = 0; continue; }
      known++;
      if (ch.water > 0.5) { wet++; run++; worst = Math.max(worst, run); } else run = 0;
    }
    return { share: known ? wet / known : 0, run: worst };
  }
  /**
   * The best places to get item from, near `from` ({x, y, z, dim}). opts: { max (blocks), avoid: [{x, z, r}],
   * min (count in a chunk), notBuilt }. Each: { block, x, y, z, count, dist, across (water run), score }.
   */
  find(item, from, opts = {}) {
    const hit = sourcesFor(item);
    if (!hit || !from || !Number.isFinite(from.x)) return [];
    const max = Number(opts.max) || 320, min = Number(opts.min) || (/_ore$|^(?:raw_|diamond$|emerald$|coal$|redstone$|lapis_lazuli$|quartz$|ancient_debris$)/.test(norm(item)) ? 1 : 3);
    const out = [];
    for (const ch of Object.values(this.world().chunks)) {
      if ((ch.dim || "") !== (from.dim || ch.dim || "")) continue;
      if (Date.now() - ch.at > KEEP_MS) continue;
      for (const [block, count] of Object.entries(ch.c || {})) {
        if (!hit(block) || count < min || !ch.s?.[block]) continue;
        const [x, y, z] = ch.s[block];
        const dist = Math.hypot(x - from.x, z - from.z);
        if (dist > max) continue;
        // villages and bases: never dig there (trees too: they are usually someone's)
        // v0.39: tree logs (scans since v0.39 count only those) may be cut in a village chunk too; houses never
        // v0.42: only scans that checked for leaves (t: 2) - before, house posts with open air on top counted as trees
        if (opts.notBuilt !== false && ch.built >= 3 && !(ch.trees >= 2 && /_(log|stem)$/.test(block))) continue;
        // v0.42: logs seen before the leaf check (t < 2) only count where no building was seen at all
        if (/_(log|stem)$/.test(block) && ch.trees !== 2 && ch.built > 0) continue;
        if ((opts.avoid || []).some((a) => Math.hypot(a.x - x, a.z - z) <= (Number(a.r) || 8) + 8)) continue;
        if (this.isBad(ch.dim, item, x, z)) continue;
        const wl = this.waterOnLine(ch.dim, from, { x, z });
        const across = wl.run >= 3 ? wl.run : 0;
        const age = (Date.now() - ch.at) / 60_000;
        const score = dist + across * 40 + wl.share * 60 + Math.min(age / 5, 40) - Math.min(count, 40) * 1.5 + Math.abs((y || 64) - (from.y || 64)) * 1.5;
        const good = (this.world().good || []).some((g) => Date.now() - g.at < GOOD_MS && hit(g.block) && Math.hypot(g.x - x, g.z - z) <= 24);
        out.push({ block, x, y, z, count, dist: Math.round(dist), across, score: score - (good ? 40 : 0), dim: ch.dim, good });
      }
    }
    // v0.38.1: good spots from before count even when their chunk was not scanned (or was counted as built)
    for (const g of this.world().good || []) {
      if (Date.now() - g.at > GOOD_MS || !hit(g.block) || (g.dim || "") !== (from.dim || g.dim || "")) continue;
      if (out.some((c) => Math.hypot(c.x - g.x, c.z - g.z) <= 16) || this.isBad(g.dim, item, g.x, g.z)) continue;
      if ((opts.avoid || []).some((a) => Math.hypot(a.x - g.x, a.z - g.z) <= (Number(a.r) || 8) + 8)) continue;
      const dist = Math.hypot(g.x - from.x, g.z - from.z);
      if (dist > max) continue;
      const wl = this.waterOnLine(g.dim, from, g);
      const across = wl.run >= 3 ? wl.run : 0;
      out.push({ block: g.block, x: g.x, y: g.y, z: g.z, count: g.n, dist: Math.round(dist), across, score: dist + across * 40 - 40, dim: g.dim, good: true });
    }
    return out.sort((a, b) => a.score - b.score);
  }
  /** Short text of the nearest known sources for the prompt: "oak_log 140 blocks NE (x z)". */
  nearText(from, items = ["log", "dirt", "cobblestone", "sand", "clay", "gravel", "coal", "raw_iron"], opts = {}) {
    const rows = [];
    for (const it of items) {
      const best = this.find(it, from, { ...opts, max: opts.max || 256 })[0];
      if (best) rows.push(`${best.block} ${best.dist} blocks ${dirOf(best.x - from.x, best.z - from.z)} (${best.x} ${best.z})${best.across ? " across water" : ""}`);
    }
    return rows;
  }
  stats() { const w = this.world(); return { chunks: Object.keys(w.chunks).length, bad: (w.bad || []).filter((b) => b.until > Date.now()).length }; }
}
const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
function dirOf(dx, dz) { const a = (Math.atan2(dx, -dz) * 180) / Math.PI; return DIRS[Math.round(((a + 360) % 360) / 45) % 8]; }
