import { layout } from "./blueprints.mjs";

export const PLAN_LIMITS = { w: 16, d: 64, h: 8, blocks: 256 };
export const CREATIVE_LIMITS = { w: 32, d: 48, h: 20, blocks: 1200, rich: true };
import { BY_RE } from "./siting.mjs";
const WOOD = "(?:oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry)";
const COLOR = "(?:white|orange|magenta|light_blue|yellow|lime|pink|gray|light_gray|cyan|purple|blue|brown|green|red|black)";
const STONE_KIN = "(?:cobblestone|mossy_cobblestone|stone|stone_brick|mossy_stone_brick|brick|sandstone|smooth_sandstone|red_sandstone|andesite|diorite|granite|polished_andesite|polished_diorite|polished_granite|deepslate_brick|deepslate_tile|cobbled_deepslate|polished_deepslate|mud_brick|blackstone|polished_blackstone|polished_blackstone_brick|quartz|smooth_quartz|smooth_stone)";
/** Blocks a plan may use: vanilla building and decoration blocks only. */
// (the first part: names the lists below make that the game does not have)
export const PLAN_BLOCK_RE = new RegExp("^(?!(?:stone|smooth_stone|(?:smooth_)?quartz|smooth_sandstone|polished_(?:andesite|diorite|granite))_wall$|smooth_stone_stairs$|mangrove_sapling$)(?:" + [
  `${WOOD}_(?:planks|log|wood|stairs|slab|fence|fence_gate|trapdoor|sign|pressure_plate|button)`,
  `stripped_${WOOD}_(?:log|wood)`,
  `${STONE_KIN}_(?:stairs|slab|wall)`,
  "cobblestone|mossy_cobblestone|stone|stone_bricks|mossy_stone_bricks|cracked_stone_bricks|chiseled_stone_bricks|bricks|sandstone|smooth_sandstone|cut_sandstone|red_sandstone|smooth_stone|andesite|diorite|granite|polished_andesite|polished_diorite|polished_granite|deepslate_bricks|deepslate_tiles|cobbled_deepslate|polished_deepslate|mud_bricks|packed_mud|blackstone|polished_blackstone|polished_blackstone_bricks|quartz_block|smooth_quartz|tuff|calcite",
  `${COLOR}_(?:wool|carpet|terracotta|concrete|stained_glass|stained_glass_pane|glazed_terracotta)`,
  "glass|glass_pane|terracotta|hay_block|target|lantern|soul_lantern|torch|barrel|chest|crafting_table|furnace|smoker|bookshelf|flower_pot|composter|iron_bars|chain|cauldron|loom|lectern|dirt|coarse_dirt|gravel|sand|clay|moss_block|moss_carpet|pumpkin|carved_pumpkin|jack_o_lantern|melon|note_block|sea_lantern|glowstone|white_bed|bone_block|dried_kelp_block|honeycomb_block|bamboo_block",
  "dandelion|poppy|blue_orchid|allium|azure_bluet|red_tulip|orange_tulip|white_tulip|pink_tulip|oxeye_daisy|cornflower|lily_of_the_valley|sunflower|lilac|rose_bush|peony",
  `${WOOD}_sapling`,
  `${WOOD}_(?:leaves|door)`, "azalea_leaves|flowering_azalea_leaves|azalea|flowering_azalea|fern|grass|dead_bush|cobweb",
  `(?:${COLOR}_)?candle|${COLOR}_banner`, "campfire|soul_campfire|soul_torch|end_rod|shroomlight|(?:ochre|verdant|pearlescent)_froglight|bell|scaffolding|decorated_pot",
  "quartz_pillar|quartz_bricks|chiseled_quartz_block|prismarine|prismarine_bricks|dark_prismarine|(?:prismarine|prismarine_brick|dark_prismarine|purpur|nether_brick|red_nether_brick|end_stone_brick)_(?:stairs|slab)|(?:prismarine|nether_brick|red_nether_brick|end_stone_brick)_wall|purpur_block|purpur_pillar|nether_bricks|red_nether_bricks|end_stone|end_stone_bricks|amethyst_block|basalt|polished_basalt|smooth_basalt|dripstone_block|snow_block|packed_ice|red_mushroom_block|brown_mushroom_block|mushroom_stem|nether_wart_block|warped_wart_block",
  "(?:waxed_)?(?:(?:exposed|weathered|oxidized)_)?(?:cut_copper(?:_stairs|_slab)?)|(?:waxed_)?copper_block|(?:waxed_)?(?:exposed|weathered|oxidized)_copper",
].join("|") + ")$");
/** v0.136.0: blocks made of what a survival world has to dig for a long time: only where blocks are free. */
export const RICH_BLOCK_RE = /^(?:gold|iron|diamond|emerald|lapis|netherite|coal|redstone|raw_gold|raw_iron|raw_copper)_block$|^(?:obsidian|crying_obsidian|blue_ice)$/;
const AXIS_RE = /_(?:log|wood|pillar)$|^(?:basalt|polished_basalt|chain|bone_block|hay_block|bamboo_block)$/;
/** v0.136.0: how a block is set: leaves that do not wither, candles that burn, a banner turned to its side. */
export const ownProps = (id, face, n) => /_leaves$/.test(id) ? { persistent: "true" } : /(?:^|_)candle$/.test(id) ? { lit: "true", candles: String(Math.max(1, Math.min(4, n || 1))) }
  : /_banner$/.test(id) ? { rotation: face || "+z" } : /_glazed_terracotta$|^(?:campfire|soul_campfire|bell|chest|barrel|furnace|smoker|loom|lectern|carved_pumpkin|jack_o_lantern|decorated_pot)$/.test(id) && face ? { facing: face } : null;
const SIDE = { front: "+z", back: "-z", left: "-x", right: "+x", 앞: "+z", 뒤: "-z", 왼쪽: "-x", 오른쪽: "+x" };
/** v0.160.0: as the block itself names it, seen by somebody who stands in front (south) of the build. */
const COMPASS = { north: "-z", south: "+z", west: "-x", east: "+x" };
const AWAY = { "+x": "-x", "-x": "+x", "+z": "-z", "-z": "+z" };
const STEP = { "+x": [1, 0], "-x": [-1, 0], "+z": [0, -1], "-z": [0, 1] };   // in the plan's own numbers: its z grows to the back
const TEMPLATES = { range: "range", shooting_range: "range", archery_range: "range", 사격장: "range", 활터: "range", 과녁: "range" };

const clean = (id) => String(id || "").toLowerCase().replace(/^minecraft:/, "").trim();
const num = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : NaN);

/** A shooting range: a counter at the shooting line, a target on hay every 10 m, a distance sign beside each, a backstop. */
function rangeParts(o) {
  const L = Math.max(10, Math.min(60, num(o.length) || 30)), W = Math.max(3, Math.min(7, num(o.width) || 5)), wood = o.wood || "oak";
  const mid = Math.floor(W / 2), out = [];
  out.push(`line ${wood}_slab 0 0 0 ${W - 1} 0 0`);
  for (let z = 10; z <= L; z += 10) {
    out.push(`block hay_block ${mid} 0 ${z}`, `block target ${mid} 1 ${z}`, `sign 0 0 ${z - 1} front "[${z}m]"`);
  }
  out.push(`box ${wood}_planks 0 0 ${L + 2} ${W - 1} 2 ${L + 2}`);
  return out;
}

/**
 * The plan from a build_plan line (without the word build_plan). Returns { name, cells, w, d, h, errors, wood } -
 * cells in plan coordinates { x, y, z, id, alt, props, text } - or { error } when nothing usable is left.
 */
const dirWord = (t, re) => { const i = t.findIndex((w) => re.test(w)); return i >= 0 ? t[i + 1] || "" : ""; };
const ONTOP_RE = /_(?:carpet|pressure_plate|candle)$|^(?:candle|flower_pot)$/;
const SMALL_RE = /_(?:carpet|button|pressure_plate|sign|banner|door|tulip)$|candle$|lantern$|torch$|^(?:chain|end_rod|flower_pot|poppy|dandelion|fern|grass)$/;
const FRONTED_RE = /^(?:chest|furnace|smoker|loom|lectern|carved_pumpkin|jack_o_lantern)$/;
export function turnRight(list) {
  const map = new Map(list.map((c) => [`${c.x},${c.y},${c.z}`, c])), fix = [];
  const at = (c, dir, up = 0) => { const [x, z] = STEP[dir]; return map.get(`${c.x + x},${c.y + up},${c.z + z}`); };
  const full = (c) => !!c && solidBlock(c.id), stair = (c) => !!c && /_stairs$/.test(c.id);
  const openTrap = (c) => !!c && /_trapdoor$/.test(c.id) && c.props?.open === "true";
  const big = (c) => !!c && !SMALL_RE.test(c.id);
  const holds = (c) => big(c) && !openTrap(c);   // something a panel can lie against
  // a wall, not a table: higher than what somebody sits at
  const wall = (c, dir) => full(at(c, dir)) && (c.y >= 2 ? full(at(c, dir, 1)) || stair(at(c, dir, 1)) : full(at(c, dir, 1)) && full(at(c, dir, 2)));
  for (const c of list) {
    const f = c.props?.facing;
    if (stair(c)) {
      if (!f) { c.props = { ...c.props, facing: ["-z", "-x", "+x", "+z"].find((d) => full(at(c, d)) && !full(at(c, AWAY[d]))) || "-z" }; continue; }
      if (c.sure || !AWAY[f]) continue;
      const low = AWAY[f], climbs = (dir) => { const o = at(c, dir, 1); return stair(o) && o.props?.half !== "top"; };
      if (big(at(c, f)) || big(at(c, f, 1))) continue;                   // its high side has something to belong to
      if ((c.props.half !== "top" && climbs(low) && (at(c, low, 1).props?.facing || low) === low) // the next step of the slope is behind its low side
        || wall(c, low)                                                  // its low side looks into a wall
        || (c.props.half !== "top" && openTrap(at(c, low)) && at(c, low).props.facing.slice(1) === f.slice(1))) fix.push(c);   // the back board of a chair is on its low side
    } else if (openTrap(c)) {
      if (!f) { const d = ["-z", "-x", "+x", "+z"].find((k) => holds(at(c, k))); c.props = { ...c.props, facing: d ? AWAY[d] : "+z" }; continue; }
      if (!c.sure && AWAY[f] && !holds(at(c, AWAY[f])) && holds(at(c, f))) fix.push(c);
    } else if (FRONTED_RE.test(c.id) && !f) c.props = { ...c.props, facing: "+z" };
  }
  // a row that was written in one go turns as one: whole when at least half of it is wrong, else not at all
  const wrong = new Set(fix), done = new Set(); let turned = 0;
  for (const c of fix) {
    if (done.has(c)) continue;
    const f = c.props.facing, row = [c]; done.add(c);
    for (const dir of /x$/.test(f) ? ["+z", "-z"] : ["+x", "-x"]) for (let o = at(c, dir); o && !o.sure && o.id === c.id && o.props?.facing === f && o.props.half === c.props.half && o.props.open === c.props.open; o = at(o, dir)) { row.push(o); done.add(o); }
    if (row.filter((o) => wrong.has(o)).length * 2 < row.length) continue;
    row.forEach((o) => { o.props = { ...o.props, facing: AWAY[f] }; }); turned += row.length;
  }
  return turned;
}
/** v0.160.0: which way the stairs and open trapdoors of a plan really lie, in plain words (for the second look). */
export function turnWords(plan, max = 16) {
  const name = { "+z": "front", "-z": "back", "-x": "left", "+x": "right" }, [ox, oy, oz] = plan.origin || [0, 0, 0], groups = new Map();
  for (const c of plan.cells) {
    const f = c.props?.facing, trap = /_trapdoor$/.test(c.id) && c.props?.open === "true";
    if (!AWAY[f] || !(trap || (/_stairs$/.test(c.id) && !c.roof))) continue;
    const key = [c.id, f, c.props.half, c.y, trap ? "t" : "s", /x$/.test(f) ? c.x : c.z].join();
    const g = groups.get(key); if (g) { g.n++; g.b = c; } else groups.set(key, { a: c, b: c, n: 1, trap, f });
  }
  const pos = (c) => `${c.x + ox} ${c.y + oy} ${c.z + oz}`;
  return [...groups.values()].slice(0, max).map(({ a, b, n, trap, f }) => `- ${a.id} ${n > 1 ? `${pos(a)} to ${pos(b)}` : pos(a)}: ${trap ? `panel at the ${name[AWAY[f]]} edge of its cell` : a.props.half === "top" ? `upside down, full side at the ${name[f]}` : `high side at the ${name[f]}; as a seat it looks ${name[AWAY[f]]}`}`);
}

export function closedRooms(list, least = 2) {
  const map = new Map(list.map((c) => [`${c.x},${c.y},${c.z}`, c])), at = (x, y, z) => map.get(`${x},${y},${z}`);
  const W = Math.max(0, ...list.map((c) => c.x)), H = Math.max(0, ...list.map((c) => c.y)), D = Math.max(0, ...list.map((c) => c.z));
  const PASS = /_(?:door|fence_gate|carpet|button|pressure_plate|sign|banner|sapling|tulip)$|torch$|^(?:poppy|dandelion|fern|grass|vine)$/;
  const open = (x, y, z) => { const c = at(x, y, z); return !c || PASS.test(c.id); };
  const stands = (x, y, z) => y >= 0 && open(x, y, z) && open(x, y + 1, z) && (y === 0 || !open(x, y - 1, z));
  const seen = new Set(), DIRS = [[0, 1], [-1, 0], [1, 0], [0, -1]];
  const fill = (start) => {
    const got = [], todo = [start]; seen.add(start.join());
    while (todo.length) {
      const [x, y, z] = todo.pop(); got.push([x, y, z]);
      for (const [dx, dz] of DIRS) {
        const [nx, nz] = [x + dx, z + dz]; if (nx < -1 || nz < -1 || nx > W + 1 || nz > D + 1) continue;
        // one up needs head room here; any way down is a way out
        for (const ny of [...(open(x, y + 2, z) ? [y + 1] : []), y, ...(open(nx, y, nz) && open(nx, y + 1, nz) ? Array.from({ length: y }, (_, i) => y - 1 - i) : [])]) {
          if (stands(nx, ny, nz)) { const k = [nx, ny, nz].join(); if (!seen.has(k)) { seen.add(k); todo.push([nx, ny, nz]); } if (ny <= y) break; }
        }
      }
    }
    return got;
  };
  fill([-1, 0, -1]); const free = new Set(seen), out = [];
  for (let y = 0; y <= H; y++) for (let x = 0; x <= W; x++) for (let z = 0; z <= D; z++) {
    if (seen.has([x, y, z].join()) || !stands(x, y, z)) continue;
    const room = fill([x, y, z]);
    // on a roof or a wall top it can jump down; a room has a roof or walls all around
    if (room.length < least || !room.some(([a, b, c]) => { for (let q = b + 2; q <= H; q++) if (at(a, q, c)) return true; return false; })) continue;
    let door = null;
    for (const [i, [dx, dz]] of DIRS.entries()) for (const [a, b, c] of room) for (let k = 1; k <= 4; k++) {
      const [ex, ez] = [a + dx * k, c + dz * k];
      if (room.some((r) => r[0] === ex && r[2] === ez)) break;
      if (![b + 1, b, b - 1].some((q) => free.has([ex, q, ez].join()))) continue;
      const cost = k * 4 + i + (Math.abs(dx ? c - D / 2 : a - W / 2)) / 50;
      if (k > 1 && (!door || cost < door.cost)) door = { cost, box: [a + dx, b, c + dz, ex - dx, b + 1, ez - dz] };
      break;
    }
    out.push({ x, y, z, n: room.length, door: door?.box || null });
  }
  return out;
}

export function parsePlan(text, limits = PLAN_LIMITS) {
  const segs = String(text || "").split("|").map((s) => s.trim()).filter(Boolean);
  if (!segs.length) return { error: "empty plan" };
  const headText = segs.shift();
  const head = headText.split(/\s+/);
  const opts = {};
  // v0.92.0: cleanup and place
  let cleanup = null;
  const tm = /\b(?:temp|temporary|remove|for|임시)\s*(\d+)\s*(h|hours?|시간|m|min|mins|minutes?|분)?/i.exec(headText);
  if (tm) cleanup = { minutes: Math.max(5, Math.min(24 * 60, Number(tm[1]) * (/^(h|hour|시간)/i.test(tm[2] || "") ? 60 : 1))) };
  else if (/\b(?:keep|permanent|stay|stays)\b|계속|유지|영구/i.test(headText)) cleanup = { keep: true };
  const atm = /\bat\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)/i.exec(headText);
  const at = atm ? [Number(atm[1]), Number(atm[2]), Number(atm[3])] : null;
  const ask = /\bask\b|물어|찍어/i.test(headText);
  const by = BY_RE.exec(headText)?.[1] || "", inside = /\binside\b/i.test(headText);   // v0.160.0
  for (let i = 1; i < head.length - 1; i++) if (/^(length|width|wood|len|길이|폭)$/i.test(head[i])) opts[{ len: "length", 길이: "length", 폭: "width" }[head[i]] || head[i].toLowerCase()] = clean(head[i + 1]);
  if (opts.wood && !new RegExp(`^${WOOD}$`).test(opts.wood)) delete opts.wood;
  const kind = TEMPLATES[clean(head[0])];
  const name = String(head[0] || "project").replace(/[^\p{L}\p{N}_ -]/gu, "").slice(0, 24) || "project";
  if (kind === "range") segs.unshift(...rangeParts(opts));
  const wood = opts.wood || "oak";
  const cells = new Map(), errors = [], err = (t) => { if (errors.length < 24) errors.push(t); };
  let full = false;
  // cells are collected wherever they are drawn; at the end the lowest corner becomes 0 0 0 (v0.156.0)
  const put = (x, y, z, id, props = null, extra = {}) => {
    [x, y, z] = [x, y, z].map(Math.round);
    if (![x, y, z].every(Number.isFinite)) return;
    if (id === "air") { cells.delete(`${x},${y},${z}`); return; }
    if (cells.size > 60_000) { full = true; return; }
    // v0.160.0 (12-27 cabin_table: plates and pots drawn INTO the table top left holes in it): a small thing goes on top
    const under = ONTOP_RE.test(id) && cells.get(`${x},${y},${z}`);
    if (under && !ONTOP_RE.test(under.id) && (solidBlock(under.id) || /_slab$|_trapdoor$/.test(under.id)) && under.props?.open !== "true") {
      const above = cells.get(`${x},${y + 1},${z}`);
      if (above && !ONTOP_RE.test(above.id)) return;
      y++;
    }
    cells.set(`${x},${y},${z}`, { x, y, z, id, props, ...extra });
  };
  /** "stone_bricks+cracked_stone_bricks" = a mix; "air" takes blocks away again. -> (x, y, z) => id, or null */
  const pick = (word, what) => {
    const ids = String(word || "").split("+").map(clean).filter(Boolean);
    if (ids.length === 1 && ids[0] === "air" && what !== "roof") return () => "air";
    const good = ids.filter((id) => { const ok = PLAN_BLOCK_RE.test(id) || (limits.rich && RICH_BLOCK_RE.test(id)); if (!ok) err(`${id} is not allowed in a plan`); return ok; });
    if (!ids.length) err("(no block) is not allowed in a plan");
    return !good.length ? null : good.length === 1 ? () => good[0] : (x, y, z) => good[(((Math.round(x) * 73856093) ^ (Math.round(y) * 19349663) ^ (Math.round(z) * 83492791)) >>> 7) % good.length];
  };
  /** One part of the plan, moved by off = [x, y, z] (repeat). */
  const part = (seg, off = [0, 0, 0]) => {
    const quoted = [...seg.matchAll(/"([^"]*)"|“([^”]*)”/g)].map((m) => (m[1] ?? m[2]).slice(0, 15));
    const t = seg.replace(/"[^"]*"|“[^”]*”/g, " ").replace(/\b(?:open|half|type)\s*=\s*(?:false|bottom)\b/gi, " ").replace(/[[\]=,]/g, " ").trim().split(/\s+/);
    const what = clean(t[0]);
    // v0.160.0: `high left` (stairs) and `panel left` (an open trapdoor) say where the block really is; `facing` is the game's own word
    const dirAfter = (re) => { const i = t.findIndex((w) => re.test(w)), w = i >= 0 ? String(t[i + 1] || "").toLowerCase() : ""; return SIDE[w] || COMPASS[w] || null; };
    const high = dirAfter(/^high$/i), panel = dirAfter(/^panel$/i), looks = dirAfter(/^(?:looks?|looking)$/i);
    const face = high || AWAY[panel] || dirAfter(/^facing$/i) || (t.some((w) => /^facing$/i.test(w)) ? null : SIDE[String(t.find((x) => SIDE[String(x).toLowerCase()]) || "").toLowerCase()] || null);
    const has = (w) => t.slice(2).some((x) => x.toLowerCase() === w) || (w === "open" && !!panel);
    const sure = /^(?:roof|pyramid)$/.test(what) ? { sure: true, roof: true } : high || panel || what === "seat" ? { sure: true } : {};
    const add = (x, y, z, id, props, extra) => put(x + off[0], y + off[1], z + off[2], id, props, { ...sure, ...extra });
    if (what === "repeat") {   // repeat <times> <dx> <dy> <dz> <part>
      const [n, dx, dy, dz] = t.slice(1, 5).map(Number), rest = seg.trim().split(/\s+/).slice(5).join(" ");
      if (![n, dx, dy, dz].every(Number.isFinite) || !rest || /^(repeat|mirror)\b/i.test(rest)) { err("repeat needs: repeat <times> <dx> <dy> <dz> <part>"); return; }
      for (let i = 0; i < Math.min(48, n); i++) part(rest, [off[0] + dx * i, off[1] + dy * i, off[2] + dz * i]);
      return;
    }
    if (what === "mirror") {   // mirror x <middle>: everything drawn so far also on the other side
      const ax = clean(t[1]), c = Number(t[2]);
      if (!/^[xz]$/.test(ax) || !Number.isFinite(c)) { err("mirror needs: mirror x|z <middle>"); return; }
      const swap = (v) => (String(v).endsWith(ax) && /^[+-]/.test(v) ? (v[0] === "+" ? "-" : "+") + ax : v);
      for (const q of [...cells.values()]) {
        const n = { ...q, [ax]: 2 * c - q[ax] }, k = [n.x, n.y, n.z].map(Math.round).join();
        if (cells.has(k)) continue;
        const props = q.props && { ...q.props };
        if (props?.facing) props.facing = swap(props.facing);
        if (props?.rotation) props.rotation = swap(props.rotation);
        if (props?.hinge) props.hinge = props.hinge === "left" ? "right" : "left";
        const { x, y, z, id, props: _, ...extra } = n;
        put(x, y, z, id, props, extra);
      }
      return;
    }
    if (what === "sign") {
      const [x, y, z] = t.slice(1, 4).map(num);
      if (!quoted.length) { err(`sign at ${x} ${y} ${z} has no text`); return; }
      add(x, y, z, `${wood}_sign`, { rotation: face || "+z" }, { text: quoted.slice(0, 4) });
      return;
    }
    if (what === "seat") {   // v0.160.0: seat <stairs> x1 y1 z1 [x2 y2 z2] looks <dir> [arms <trapdoor>]: the back is behind whoever sits there
      const id = clean(t[1]), q = t.slice(2).map(Number).filter(Number.isFinite).map(Math.round), to = looks || face, arm = clean(dirWord(t, /^arms$/i));
      if (!/_stairs$/.test(id) || !PLAN_BLOCK_RE.test(id) || q.length < 3 || !to) { err("seat needs: seat <…_stairs> <x1> <y1> <z1> [<x2> <y2> <z2>] looks front|back|left|right"); return; }
      const [x1, y, z1, x2 = x1, , z2 = z1] = q, [xa, xb, za, zb] = [Math.min(x1, x2), Math.max(x1, x2), Math.min(z1, z2), Math.max(z1, z2)];
      if (xb - xa > 64 || zb - za > 64) { full = true; return; }
      for (let x = xa; x <= xb; x++) for (let z = za; z <= zb; z++) add(x, y, z, id, { facing: AWAY[to] });
      if (arm && (!/_trapdoor$/.test(arm) || !PLAN_BLOCK_RE.test(arm))) err(`${arm} is no arm of a seat (a wooden trapdoor)`);
      else if (arm) for (const dir of /x$/.test(to) ? ["+z", "-z"] : ["+x", "-x"]) {   // it lies against the seat, so it points away from it
        const [dx, dz] = STEP[dir];
        for (let x = xa; x <= xb; x++) for (let z = za; z <= zb; z++) {
          const [ex, ez] = [x + dx, z + dz];
          if ((ex < xa || ex > xb || ez < za || ez > zb) && !cells.has(`${ex + off[0]},${y + off[1]},${ez + off[2]}`)) add(ex, y, ez, arm, { facing: dir, half: "bottom", open: "true" });
        }
      }
      return;
    }
    if (!/^(block|line|box|place|sphere|ball|dome|cylinder|disc|cone|pyramid|roof)$/.test(what)) { err(`unknown part "${t[0]}"`); return; }
    const of = pick(t[1], what);
    if (!of) return;
    const f = t.slice(2).map(Number).filter(Number.isFinite), n = f.map(Math.round), id0 = of(0, 0, 0);
    const ax = /\baxis\s+([xyz])\b/i.exec(seg)?.[1]?.toLowerCase();
    const propsOf = (id) => {
      if (id === "air") return null;
      const p = face && /_(stairs|trapdoor|fence_gate)$/.test(id) ? { facing: face } : ownProps(id, face, what === "block" || what === "place" ? n[3] : 0);
      const o = p ? { ...p } : {};
      if (/_trapdoor$/.test(id)) { if (p || has("top") || has("open")) o.half = has("top") ? "top" : "bottom"; if (has("open")) o.open = "true"; }
      if (/_stairs$/.test(id) && has("top")) o.half = "top";
      if (/_slab$/.test(id) && has("top")) o.type = "top";
      if (ax && AXIS_RE.test(id)) o.axis = ax;
      return Object.keys(o).length ? o : null;
    };
    const set = (x, y, z, more) => { const id = of(x, y, z); add(x, y, z, id, more ? { ...propsOf(id), ...more } : propsOf(id)); };
    if (/_door$/.test(id0)) {   // v0.136.0: both halves; a door is one block of the plan
      if (what !== "block" && what !== "place") { err(`${id0} goes in with block`); return; }
      const dp = { facing: face || "-z", hinge: "left" };
      add(n[0], n[1], n[2], id0, { ...dp, half: "lower" }); add(n[0], n[1] + 1, n[2], id0, { ...dp, half: "upper" }, { upper: true });
      return;
    }
    if (what === "block" || what === "place") { if (n.length < 3) { err(`block ${id0} needs x y z`); return; } set(n[0], n[1], n[2]); return; }
    const hollow = /\bhollow\b/i.test(seg);
    if (what === "line" || what === "box") {
      if (n.length < 6) { err(`${what} ${id0} needs two corners (6 numbers)`); return; }
      const [x1, y1, z1, x2, y2, z2] = n;
      if (what === "line") {
        const steps = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1), Math.abs(z2 - z1));
        // v0.136.0: a lying beam shows its bark along its length
        const axis = !ax && AXIS_RE.test(id0) && steps && y1 === y2 && (x1 === x2 || z1 === z2) ? { axis: x1 === x2 ? "z" : "x" } : null;
        for (let s = 0; s <= steps && s <= 64; s++) { const k = steps ? s / steps : 0; set(Math.round(x1 + (x2 - x1) * k), Math.round(y1 + (y2 - y1) * k), Math.round(z1 + (z2 - z1) * k), axis); }
        return;
      }
      const [a1, a2, b1, b2, c1, c2] = [Math.min(x1, x2), Math.max(x1, x2), Math.min(y1, y2), Math.max(y1, y2), Math.min(z1, z2), Math.max(z1, z2)];
      if ((a2 - a1 + 1) * (b2 - b1 + 1) * (c2 - c1 + 1) > 60_000) { full = true; return; }
      for (let x = a1; x <= a2; x++) for (let y = b1; y <= b2; y++) for (let z = c1; z <= c2; z++) {
        if (hollow && x > a1 && x < a2 && z > c1 && z < c2 && y > b1 && y < b2) continue;
        set(x, y, z);
      }
      return;
    }
    if (what === "roof" || what === "pyramid") {   // <block> x1 y z1 x2 z2
      if (n.length < 5) { err(`${what} ${id0} needs x1 y z1 x2 z2`); return; }
      const [x1, x2, z1, z2] = [Math.min(n[0], n[3]), Math.max(n[0], n[3]), Math.min(n[2], n[4]), Math.max(n[2], n[4])], y = n[1];
      const stairs = /_stairs$/.test(id0), slab = id0.replace(/_stairs$/, "_slab"), top = stairs && PLAN_BLOCK_RE.test(slab) ? slab : null;
      const step = (x, yy, z, dir) => set(x, yy, z, stairs ? { facing: dir } : null);
      const gable = what === "roof" ? /\bgable\s+([xz])\b/i.exec(seg)?.[1]?.toLowerCase() || (/\bhip\b/i.test(seg) ? "" : x2 - x1 >= z2 - z1 ? "x" : "z") : "";
      const fillM = /\bfill\s+([a-z0-9_:+]+)/i.exec(seg), wall = fillM && pick(fillM[1], "roof"), over = Math.max(0, Math.min(3, Number(/\bover\s+(\d)/i.exec(seg)?.[1]) || 0));
      const ridge = (x, yy, z) => (top ? add(x, yy, z, top, null) : set(x, yy, z));
      for (let k = 0; k < 32; k++) {
        const [xa, xb, za, zb] = [gable === "x" ? x1 : x1 + k, gable === "x" ? x2 : x2 - k, gable === "z" ? z1 : z1 + k, gable === "z" ? z2 : z2 - k];
        if (xa > xb || za > zb) break;
        if (gable === "x") {
          for (let x = xa; x <= xb; x++) if (za === zb) ridge(x, y + k, za); else { step(x, y + k, za, "-z"); step(x, y + k, zb, "+z"); }
          if (wall) for (const x of [xa + over, xb - over]) for (let z = za + 1; z < zb; z++) add(x, y + k, z, wall(x, y + k, z), null);
        } else if (gable === "z") {
          for (let z = za; z <= zb; z++) if (xa === xb) ridge(xa, y + k, z); else { step(xa, y + k, z, "+x"); step(xb, y + k, z, "-x"); }
          if (wall) for (const z of [za + over, zb - over]) for (let x = xa + 1; x < xb; x++) add(x, y + k, z, wall(x, y + k, z), null);
        } else if (xa === xb || za === zb) { for (let x = xa; x <= xb; x++) for (let z = za; z <= zb; z++) ridge(x, y + k, z); break; }
        else {
          for (let z = za; z <= zb; z++) { step(xa, y + k, z, "+x"); step(xb, y + k, z, "-x"); }
          for (let x = xa; x <= xb; x++) { step(x, y + k, za, "-z"); step(x, y + k, zb, "+z"); }
        }
      }
      return;
    }
    // round shapes: the middle may be a half (6.5); sphere / dome: x y z r [ry rz], cylinder / cone: x y z r height, disc: x y z r
    if (f.length < (what === "cylinder" || what === "cone" ? 5 : 4)) { err(`${what} ${id0} needs x y z radius${what === "cylinder" || what === "cone" ? " height" : ""}`); return; }
    const [cx, cy, cz, r] = f, long = Math.max(1, Math.min(64, Math.round(f[4] || 1)));
    if (!(r > 0) || r > 32) { err(`${what} ${id0}: radius ${r}`); return; }
    let inside, bx = r, by0 = cy, by1 = cy, bz = r;
    if (/^(sphere|ball|dome)$/.test(what)) {
      const [ry, rz] = [f[4] > 0 ? Math.min(32, f[4]) : r, f[5] > 0 ? Math.min(32, f[5]) : r];
      inside = (x, y, z) => ((x - cx) / (r + 0.25)) ** 2 + ((y - cy) / (ry + 0.25)) ** 2 + ((z - cz) / (rz + 0.25)) ** 2 <= 1;
      bz = rz; by0 = what === "dome" ? cy : cy - ry; by1 = cy + ry;
    } else if (what === "cone") {
      by1 = cy + long - 1;
      inside = (x, y, z) => { const k = (y - cy) / long; return k >= 0 && k < 1 && Math.hypot(x - cx, z - cz) <= Math.max(0.3, (r + 0.25) * (1 - k)); };
    } else {
      const len = what === "disc" ? 1 : long, a = ax || "y";   // axis x / z = lying
      const u = { x: [1, 2, 0], y: [0, 2, 1], z: [0, 1, 2] }[a], c = [cx, cy, cz];
      inside = (x, y, z) => { const p = [x, y, z], l = p[u[2]] - c[u[2]]; return l >= 0 && l < len && Math.hypot(p[u[0]] - c[u[0]], p[u[1]] - c[u[1]]) <= r + 0.25; };
      if (a === "y") by1 = cy + len - 1; else { by0 = cy - r; by1 = cy + r; bx = Math.max(r, len); bz = Math.max(r, len); }
    }
    const flat = /^(cylinder|disc|cone)$/.test(what), ring = !flat ? [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] : (ax || "y") === "y" ? [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]] : ax === "x" ? [[0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] : [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]];
    for (let x = Math.ceil(cx - bx - 0.5); x <= cx + bx + 0.5; x++) for (let y = Math.ceil(by0 - 0.01); y <= by1 + 0.01; y++) for (let z = Math.ceil(cz - bz - 0.5); z <= cz + bz + 0.5; z++) {
      if (!inside(x, y, z) || (hollow && ring.every(([i, j, k]) => inside(x + i, y + j, z + k)))) continue;
      set(x, y, z);
    }
  };
  for (const seg of segs) if (!/^(idea|size|palette|mood)\b\s*:?/i.test(seg)) part(seg);
  let all = [...cells.values()];
  const low = (k) => all.reduce((m, c) => Math.min(m, c[k]), 0), mx = low("x"), my = low("y"), mz = low("z"), out = new Set();
  for (const c of all) {
    c.x -= mx; c.y -= my; c.z -= mz;
    if (c.x >= limits.w || c.z >= limits.d || c.y >= limits.h) { out.add(c); if (!c.upper) err(`${c.id} at ${c.x} ${c.y} ${c.z} is outside ${limits.w}x${limits.d}x${limits.h}`); }
  }
  if (all.some((c) => c.upper)) {   // half a door is no door
    const at = new Map(all.map((c) => [`${c.x},${c.y},${c.z}`, c]));
    for (const c of all) if (/_door$/.test(c.id)) { const o = at.get(`${c.x},${c.y + (c.upper ? -1 : 1)},${c.z}`); if (!o || o.id !== c.id || out.has(o)) { if (!c.upper && !out.has(c)) err(`${c.id} at ${c.x} ${c.y} ${c.z} is too high`); out.add(c); } }
  }
  let list = out.size ? all.filter((c) => !out.has(c)) : all;
  const turned = turnRight(list), closed = limits.shell ? closedRooms(list) : [];   // before the hidden blocks are left out: a solid ball is no room
  if (full) return { error: "far too many blocks in one part", errors };
  if (!list.length) return { error: errors.length ? errors.slice(0, 4).join("; ") : "the plan has no blocks", errors };
  if (list.length > limits.blocks || limits.shell) list = shell(list);   // what nobody can see is left out
  if (list.length > limits.blocks) return { error: `${list.length} blocks - at most ${limits.blocks} in one plan (make it smaller or split it)`, errors };
  // the target falls back to a hay bale when the companion has no target block
  for (const c of list) if (c.id === "target") c.alt = ["hay_block"];
  const w = Math.max(...list.map((c) => c.x)) + 1, d = Math.max(...list.map((c) => c.z)) + 1, h = Math.max(...list.map((c) => c.y)) + 1;
  return { name, kind: kind || "custom", cells: list, w, d, h, errors, wood, cleanup, at, ask, by, inside, turned, closed, origin: [mx, my, mz] };
}

const OPEN_RE = /_(?:stairs|slab|fence|fence_gate|wall|pane|carpet|door|trapdoor|sign|button|pressure_plate|banner|leaves|sapling|bed|stained_glass)$|glass|candle|lantern$|torch$|_tulip$|^(?:chain|iron_bars|end_rod|bell|flower_pot|campfire|soul_campfire|scaffolding|cobweb|chest|lectern|cauldron|composter|decorated_pot|dandelion|poppy|blue_orchid|allium|azure_bluet|oxeye_daisy|cornflower|lily_of_the_valley|sunflower|lilac|rose_bush|peony|fern|grass|dead_bush|azalea|flowering_azalea)$/;
/** v0.157.0: does this block fill its whole cell (nothing behind it is seen)? */
export const solidBlock = (id) => id === "sea_lantern" || !OPEN_RE.test(id);
function shell(list) {
  const at = new Set(list.filter((c) => solidBlock(c.id)).map((c) => `${c.x},${c.y},${c.z}`));
  return list.filter((c) => c.y === 0 || ![[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].every(([i, j, k]) => at.has(`${c.x + i},${c.y + j},${c.z + k}`)));
}
/** v0.157.0: what the shapes are written like (for the design step). */
export const SHAPES = "`sphere <block> <x> <y> <z> <r> [ry rz] [hollow]` (x y z = its middle, halves like 6.5 are fine), `dome …` (its upper half), `cylinder <block> <x> <y> <z> <r> <height> [hollow] [axis x|z]`, `disc <block> <x> <y> <z> <r>`, `cone <block> <x> <y> <z> <r> <height>`, `pyramid <block> <x1> <y> <z1> <x2> <z2>`, `roof <…_stairs> <x1> <y> <z1> <x2> <z2> gable x|gable z|hip [over 1] [fill <block>]` (y = the eaves; gable x = the ridge runs along x; fill closes the gable ends), `seat <…_stairs> <x1> <y1> <z1> [<x2> <y2> <z2>] looks front|back|left|right [arms <…_trapdoor>]` (a chair or a sofa; looks = where the person sitting there looks, the back goes behind them by itself), `mirror x|z <middle>` (everything drawn BEFORE it also on the other side of that line), `repeat <times> <dx> <dy> <dz> <part>`. The block `air` takes blocks away again (doorways, windows, eye sockets); `a+b+c` as the block mixes blocks";

/** What the plan needs: { block id: count } (the first choice of each cell). */
export function planNeed(plan) {
  const need = {};
  for (const c of plan.cells) if (!c.upper) need[c.id] = (need[c.id] || 0) + 1;
  return need;
}

/**
 * The plan as building cells turned to `facing` (= towards the player): layout() cells with flag 4 (on the ground of
 * the column) and the sign text as a 7th element. Plan z grows away from the player, layout's front (+z) faces them.
 */
export function planLayout(plan, facing = "south") {
  const { w, d } = plan;
  const made = {
    w, d, h: plan.h + 1,
    cells: plan.cells.map((c) => ({ x: c.x, y: c.y, z: d - 1 - c.z, slots: [`=${c.id}`, ...(c.alt || []).map((a) => `=${a}`)], part: /_door$/.test(c.id) ? "door" : /_sign$|_banner$|candle$/.test(c.id) ? "sign" : c.y === 0 ? "floor" : "walls",
      ...(c.props ? { props: { ...c.props } } : {}), ground: true, ...(c.upper ? { free: true } : {}), ...(c.text ? { text: c.text } : {}) })),
  };
  return layout(plan.name, facing, made);
}

/** Prompt lines for the command sheet. */
export function planSheet() {
  return [
    "    build_plan <name> keep|temp <minutes> [at <x> <y> <z>] | <part> | <part> … - YOUR OWN small project (a shooting range, a bench, a flower bed, a lookout post, a sign-posted path, a stall for a game …), built block by block from your pockets. ALWAYS say in the head whether it stays: `keep` (it stays until the player takes it down) or `temp <minutes>` (5-1440: the hub takes it down by itself then and gives the blocks back - for a game, a party or a one-off thing). It goes on the nearest free ground in front of you (put `by <a known place>` in the head to have it beside that building, in line with it: `build_plan ticket_booth keep by bleachers | …`; or near `at <x> <y> <z>` close to you; `inside` in the head = furniture for the inside of your own finished house), never in a protected place, a base's yard or on anything built; add `ask` to let the player mark the spot instead. Parts: `block <block> <x> <y> <z> [facing front|back|left|right]`, `line <block> <x1> <y1> <z1> <x2> <y2> <z2>`, `box <block> <x1> <y1> <z1> <x2> <y2> <z2> [hollow]` (stairs: `high back` = their high side is at the back; an open trapdoor: `panel left` = it stands at the left edge of its cell), `seat <…_stairs> <x1> <y1> <z1> <x2> <y2> <z2> looks front [arms <…_trapdoor>]` (a bench or a chair, looks = where the person sitting there looks), `sign <x> <y> <z> [front|back|left|right] \"line 1\" \"line 2\"` (up to 4 lines, 15 letters each). Or leave the drawing to the design step: `build_plan <name> keep | idea: <what it is, how big, its mood and materials, in your own words>` - best for anything the player asks for and anything bigger than a bench; a careful builder's plan is made from it and built (about a minute). An animal, a head, a statue, a building of your own: always with idea, and as ONE plan (separate pieces land in different places). x = right, z = away from the player or you (0 = that side), y = up from the ground (0 = standing on it; every column follows the ground, so it need not be flat); you may also draw around the middle with negative numbers. Put the WHOLE thing into one plan (floor, posts, walls, roof, lights together): a later plan always stands beside it, never on or in it. At most 16 wide, 64 long, 8 high, 256 blocks; ordinary building and decoration blocks only (planks, logs, stairs, slabs, fences, stone, wool, glass, hay_block, target, lanterns, flowers, leaves, candles (a 4th number = how many), campfire, banners, copper, prismarine, quartz_pillar, doors with `block` …). Ready-made: `build_plan range [length 10-60] [width 3-7] [wood <type>]` = a shooting range with targets and [10m] … distance signs. The hub gets missing blocks first; \"!철거\" lets the player take it away again.",
  ];
}

const LOOSE_RE = /_(?:tulip|sapling|leaves|fence|fence_gate|wall|carpet|pressure_plate)$|lantern$|torch$|candle$|^(?:dandelion|poppy|blue_orchid|allium|azure_bluet|oxeye_daisy|cornflower|lily_of_the_valley|sunflower|lilac|rose_bush|peony|fern|large_fern|grass|short_grass|tall_grass|dead_bush|azalea|flowering_azalea|flower_pot|campfire|soul_campfire|pumpkin|carved_pumpkin|jack_o_lantern|melon|hay_block|moss_block|gravel|coarse_dirt|dirt_path|podzol|rooted_dirt|snow|chain)$/;
const PATH_RE = /\b(?:path|pathway|road|trail|walkway|track|lane|fence|garden|flowers?|flowerbed|farm|field)\b/i;
const NEAR8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
/** L = planLayout(plan, facing) -> [[dx, dz, group, "=own block for the base" | ""]], [] = everything follows the ground. */
export function levelGroups(plan, L) {
  if (plan.kind === "range") return [];
  const cols = new Map();
  for (const c of L.cells) {
    const k = `${c[0]},${c[2]}`, id = String(c[3][0]).replace(/^=/, ""), o = cols.get(k) || { x: c[0], z: c[2], low: 99, loose: true, own: "", g: -1 };
    if (c[1] < o.low) { o.low = c[1]; o.own = solidBlock(id) && !/_(?:planks|log|wood)$/.test(id) ? `=${id}` : ""; }
    if (!LOOSE_RE.test(id)) o.loose = false;
    cols.set(k, o);
  }
  // a flat strip on the ground is a path: it goes over the hill
  const flat = L.cells.every((c) => c[1] === 0 && !/_(?:stairs|trapdoor|bed)$/.test(c[3][0])), long = Math.max(L.w, L.d) >= 3 * Math.min(L.w, L.d);
  const low = L.cells.every((c) => c[1] <= 1);
  if ((flat && long) || (low && PATH_RE.test(String(plan.name || "").replace(/_/g, " ")))) return [];
  const all = [...cols.values()], fixed = (o) => !o.loose || o.low > 0;
  // a flower bed inside the walls belongs to them
  for (let i = 0; i < 2; i++) for (const o of all) if (!fixed(o) && NEAR8.slice(0, 4).filter(([a, b]) => { const n = cols.get(`${o.x + a},${o.z + b}`); return n && fixed(n); }).length >= 3) o.loose = false;
  let g = 0;
  for (const o of all) {
    if (o.g >= 0 || !fixed(o)) continue;
    const todo = [o]; o.g = g;
    while (todo.length) { const p = todo.pop(); for (const [a, b] of NEAR8) { const n = cols.get(`${p.x + a},${p.z + b}`); if (n && n.g < 0 && fixed(n)) { n.g = g; todo.push(n); } } }
    g++;
  }
  return all.filter((o) => o.g >= 0).map((o) => [o.x, o.z, o.g, o.own]);
}
