// Player state written by the hub's KubeJS server script (kubejs/companion_hub_state.json):
// turn it into a short text for the prompt, and notice changes worth a reaction.
const short = (id) => String(id || "").replace(/^minecraft:/, "");
const RARE = /(diamond|netherite|ancient_debris|emerald|elytra|totem_of_undying|nether_star|dragon_egg|dragon_head|trident|enchanted_golden_apple|heart_of_the_sea|beacon|shulker_shell)/;

export function timeOfDay(t) {
  if (t == null) return "";
  return t < 1000 ? "sunrise" : t < 11500 ? "day" : t < 13000 ? "sunset" : t < 22500 ? "night" : "just before dawn";
}

const NATURAL = /stone|deepslate|dirt|gravel|andesite|diorite|granite|tuff|_ore$|sand|calcite|basalt|dripstone|clay|mud|moss|bedrock|netherrack|blackstone|terracotta/;
const WORKED = /cobble|brick|tile|smooth_|polished|chiseled|cut_|pillar|glazed|packed_mud|_(?:slab|stairs|wall)$/;
const TREE = /leaves|_log$|_wood$|vine/;

/** Compass direction of (dx, dz) (north = -z, east = +x). */
export function compass(dx, dz) {
  if (Math.abs(dx) < 1 && Math.abs(dz) < 1) return "";
  const names = ["E", "SE", "S", "SW", "W", "NW", "N", "NE"];
  return names[((Math.round(Math.atan2(dz, dx) / (Math.PI / 4)) % 8) + 8) % 8];
}
/** Which way a Minecraft yaw looks (0 = south, 90 = west). */
export function facing(yaw) {
  if (yaw == null || !Number.isFinite(Number(yaw))) return "";
  return ["S", "SW", "W", "NW", "N", "NE", "E", "SE"][((Math.round(Number(yaw) / 45) % 8) + 8) % 8];
}

/** One body's surroundings (from the game script's block lookups) as a short English phrase. */
export function describeSense(t, house = "") {
  if (!t || typeof t !== "object") return "";
  const out = [];
  if (t.sky === true) out.push("outside, open sky above");
  else if (t.sky === false) {
    const roof = t.roofBlock ? `${short(t.roofBlock)} ${t.roof + 2} blocks above the feet` : "more than 25 blocks up";
    const kind = house ? `inside ${house} (a built house, not a cave)` : !t.roofBlock ? "under something high (huge cave or overhang)" : TREE.test(t.roofBlock) ? "outside under trees" : NATURAL.test(t.roofBlock) && !WORKED.test(short(t.roofBlock)) ? (t.cover > 0 && t.cover <= 2 ? "under a thin roof or overhang, not in a cave" : "UNDERGROUND / in a cave") : "indoors or under a built roof";
    out.push(`${kind} (ceiling: ${roof})`);
  }
  if (t.light != null && t.light <= 7) out.push(`dark (light ${t.light})`);
  if (t.inside) out.push(`standing in ${t.inside}`);
  if (t.on && short(t.on) !== "air") out.push(`standing on ${short(t.on)}`);
  if (t.open && typeof t.open === "object") {
    const dirs = Object.entries(t.open);
    const open = dirs.filter(([, v]) => v === "16+").map(([k]) => k);
    const tight = [], shut = [];
    for (const [k, v] of dirs) {
      if (v === "16+") continue;
      const [n, why] = String(v).split(" ");
      if (why === "wall" && Number(n) <= 1) tight.push(k); else shut.push(`${k} ${why === "wall" ? "wall" : why.toUpperCase()} after ${n}`);
    }
    out.push(`walkable ground: ${open.length === dirs.length ? "open in every direction" : open.length ? `open (16+ blocks) to ${open.join(", ")}` : "no direction is open for long"}${shut.length ? `; ${shut.join(", ")}` : ""}${tight.length ? `; wall right at ${tight.join(", ")}` : ""}`);
  }
  return out.join("; ");
}

/** The wider area (surface samples in 8 directions) as text. */
export function describeWide(w, s) {
  if (!w || !Array.isArray(w.samples) || !w.samples.length) return "";
  const byDir = new Map();
  for (const x of w.samples) {
    if (!byDir.has(x.dir)) byDir.set(x.dir, []);
    const top = short(x.top);
    const what = /water/.test(top) ? "water" : /lava/.test(top) ? "lava" : TREE.test(top) ? "trees" : /snow|ice/.test(top) ? "snow" : /sand/.test(top) ? "sand" : /grass|dirt|podzol|moss|farmland/.test(top) ? "grass" : NATURAL.test(top) ? "bare rock" : top;
    const dy = x.y - (w.y ?? s?.y ?? x.y);
    byDir.get(x.dir).push([x.r, `${[short(x.biome || ""), what].filter(Boolean).join("/")}${Math.abs(dy) >= 6 ? ` ${dy > 0 ? "+" : ""}${Math.round(dy / 4) * 4}` : ""}`]);
  }
  // Same thing at several distances / in several directions is said once.
  const perDir = new Map();
  for (const [d, list] of byDir) {
    const parts = [];
    for (const [r, text] of list) { const last = parts.at(-1); if (last && last.text === text) last.to = r; else parts.push({ from: r, to: r, text }); }
    const line = parts.length === 1 ? parts[0].text : parts.map((x) => `${x.text} (${x.from === x.to ? x.from : `${x.from}-${x.to}`})`).join(" > ");
    if (!perDir.has(line)) perDir.set(line, []);
    perDir.get(line).push(d);
  }
  return [...perDir].map(([line, ds]) => `${ds.length === 8 ? "all around" : ds.join(",")}: ${line}`).join(" | ").slice(0, 900);
}

/** Lines about each in-game companion's body: where it is relative to the player and what is around it. name(lowercase) -> text */
export function companionSenses(s, userName, houseOf = null) {
  const map = new Map();
  if (!s || !Array.isArray(s.companions)) return map;
  const who = userName || s.name || "the player";
  for (const c of s.companions) {
    if (!c || !c.name) continue;
    const dx = c.x - s.x, dy = c.y - s.y, dz = c.z - s.z;
    const dist = Math.round(Math.sqrt(dx * dx + dy * dy + dz * dz));
    const where = dist <= 3 ? `right next to ${who}` : `${dist} blocks from ${who} (to the ${compass(dx, dz) || "same spot"} of ${who}${Math.abs(dy) >= 3 ? `, ${Math.abs(dy)} blocks ${dy > 0 ? "above" : "below"}` : ""})`;
    const wait = c.waitBelow ? `waiting below because ${who} is up high (comes up when asked: come_up)` : "";
    map.set(String(c.name).toLowerCase(), [where, wait, describeSense(c, houseOf?.(c, c.dim))].filter(Boolean).join("; "));
  }
  return map;
}

/** name(lowercase) -> true / false: is that companion on a real job, as the mod itself says (missing = unknown). */
export function companionBusy(s) {
  const map = new Map();
  for (const c of (s && Array.isArray(s.companions) ? s.companions : [])) if (c?.name && typeof c.busy === "boolean") map.set(String(c.name).toLowerCase(), c.busy);
  return map;
}

export function summarizeState(s, userName, houseOf = null) {
  if (!s || typeof s !== "object") return "";
  const who = userName && s.name && userName.toLowerCase() !== String(s.name).toLowerCase() ? `${userName} (${s.name})` : userName || s.name || "The player";
  const out = [];
  let where = `${who} is at x=${s.x}, y=${s.y}, z=${s.z}`;
  if (s.dimension) where += ` in ${short(s.dimension)}`;
  if (s.biome) where += `, biome ${short(s.biome)}`;
  if (s.sky === false && !s.terrain) where += ", underground or indoors";
  if (facing(s.facing)) where += `, facing ${facing(s.facing)}`;
  out.push(where);
  const terrain = describeSense(s.terrain, houseOf?.(s.terrain || s, s.dimension));
  if (terrain) out.push(`surroundings: ${terrain}`);
  const vit = [];
  if (s.health != null) vit.push(`health ${s.health}/${s.maxHealth || 20}`);
  if (s.food != null) vit.push(`hunger ${s.food}/20`);
  if (s.xp != null) vit.push(`level ${s.xp}`);
  if (vit.length) out.push(vit.join(", "));
  if (s.held && short(s.held) !== "air") out.push(`holding ${short(s.held)}`);
  if (Array.isArray(s.lookAt) && s.lookAt.length >= 4) out.push(`looking at ${short(s.lookAt[3])} (block at ${s.lookAt.slice(0, 3).join(" ")})`);   // v0.38.3
  else if (s.looking && short(s.looking) !== "air") out.push(`looking at ${short(s.looking)}`);
  const sky = [timeOfDay(s.time), s.thunder ? "thunderstorm" : s.raining ? "raining" : ""].filter(Boolean).join(", ");
  if (sky) out.push(sky);
  const mobs = Object.entries(s.mobs || {}).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `${n} ${short(k)}`);
  if (mobs.length) out.push(`nearby: ${mobs.join(", ")}${s.hostile ? ` (${s.hostile} hostile)` : ""}`);
  const inv = Object.entries(s.inventory || {}).sort((a, b) => b[1] - a[1]).slice(0, 24).map(([k, n]) => `${short(k)} x${n}`);
  if (inv.length) out.push(`inventory: ${inv.join(", ")}`);
  const wide = describeWide(s.wide, s);
  if (wide) out.push(`wider area up to ~110 blocks (direction: biome/surface, height difference, distance): ${wide}`);
  return out.join(" | ").slice(0, 2600);
}

/** Changes between two states that are worth a reaction -> [{kind, text}] */
export function stateChanges(prev, cur, userName, opts = {}) {
  if (!prev || !cur) return [];
  const who = userName || cur.name || "The player";
  const out = [];
  const add = (kind, text) => out.push({ kind, text });
  if (cur.health != null && prev.health != null && cur.health <= 6 && prev.health > 6 && cur.health > 0) add("health", `${who}'s health just dropped low (${cur.health}/${cur.maxHealth || 20}).`);
  if (cur.food != null && prev.food != null && cur.food <= 6 && prev.food > 6) add("hunger", `${who} is getting very hungry (${cur.food}/20).`);
  if (cur.time != null && prev.time != null) {
    if (prev.time < 13000 && cur.time >= 13000) add("night", "Night is falling in the game.");
    if (prev.time >= 13000 && cur.time < 13000) add("morning", "A new day has started in the game.");
  }
  if (cur.dimension && prev.dimension && cur.dimension !== prev.dimension) add("dimension", `${who} just entered ${short(cur.dimension)} (from ${short(prev.dimension)}).`);
  else if (cur.biome && prev.biome && cur.biome !== prev.biome) add("biome", `${who} walked into a new biome: ${short(cur.biome)}.`);
  if ((cur.hostile || 0) >= 4 && (prev.hostile || 0) < 4) add("hostiles", `${cur.hostile} hostile mobs are close to ${who}.`);
  if (cur.y != null && prev.y != null && cur.y < 0 && prev.y >= 0) add("deep", `${who} went down below y=0 (deepslate level).`);
  if (cur.thunder && !prev.thunder) add("weather", "A thunderstorm started.");
  const seen = opts.rareSeen || null;
  const chestNear = (cur.storage || []).some((c) => Number.isFinite(c.x) && Number.isFinite(cur.x) && Math.hypot(c.x + 0.5 - cur.x, (c.y ?? cur.y) - (cur.y ?? 0), c.z + 0.5 - cur.z) <= 6);
  if (seen) for (const [id, n] of Object.entries(prev.inventory || {})) if (RARE.test(id)) seen[id] = Math.max(Number(seen[id] || 0), Number(n) || 0);
  for (const [id, n] of Object.entries(cur.inventory || {})) {
    if (!RARE.test(id) || !prev.inventory) continue;
    const had = Number(prev.inventory[id] || 0), most = seen ? Number(seen[id] || 0) : 0;
    if (seen) seen[id] = Math.max(most, Number(n) || 0);
    if (had > 0 || (seen && Number(n) <= most) || chestNear) continue;
    add("item:" + id, `${who} just got ${short(id)} x${n}.`);
  }
  return out;
}
