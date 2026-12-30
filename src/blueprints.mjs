// v0.89.0: houses are drawn with material roles (see palette() / house() below); the legacy* makers are the houses of
// v0.88 and before, kept so a half-built old house is finished the way it was started.
// Small buildings a companion can put up block by block (the body mod has no command for placing blocks).
// The hub turns a blueprint into a list of cells; the game script finds a free spot, walks the companion around it
// and places each block from the companion's own inventory. Material "slots" are groups the script understands:
// planks, log, stone, dirt, glass, door, torch, fence, gate, note, plate, any (= planks, log, stone or dirt).

const WALL = ["planks", "stone", "log"];
const FRAME = ["log", "planks", "stone"];
const ROOF = ["planks", "stone", "log"];

/** Local cells: x across (0..w-1), z from back (0) to front (d-1), y up from the floor level (0). */
function legacyHut() {
  const w = 7, d = 7, out = [];
  for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) out.push({ x, y: 0, z, slots: WALL, part: "floor" });
  for (let y = 1; y <= 3; y++) {
    for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) {
      if (x > 0 && x < w - 1 && z > 0 && z < d - 1) continue;
      const corner = (x === 0 || x === w - 1) && (z === 0 || z === d - 1);
      if (x === 3 && z === d - 1 && y <= 2) continue;                                  // door opening
      const window = y === 2 && ((z === 3 && (x === 0 || x === w - 1)) || (z === 0 && (x === 2 || x === 4)) || (z === d - 1 && (x === 1 || x === 5)));
      if (window) { out.push({ x, y, z, slots: ["glass", ...WALL], part: "window" }); continue; }
      out.push({ x, y, z, slots: corner ? FRAME : WALL, part: corner ? "frame" : "walls" });
    }
  }
  out.push(...door(3, 1, d - 1));
  for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) out.push({ x, y: 4, z, slots: ROOF, part: "roof" });
  out.push({ x: 1, y: 1, z: 1, slots: ["torch"], optional: true, part: "torch" }, { x: 5, y: 1, z: 1, slots: ["torch"], optional: true, part: "torch" });
  return { w, d, h: 5, cells: out };
}

function legacyCabin() {
  const w = 9, d = 9, out = [];
  for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) out.push({ x, y: 0, z, slots: WALL, part: "floor" });
  for (let y = 1; y <= 4; y++) {
    for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) {
      if (x > 0 && x < w - 1 && z > 0 && z < d - 1) continue;
      const corner = (x === 0 || x === w - 1) && (z === 0 || z === d - 1);
      if (x === 4 && z === d - 1 && y <= 2) continue;
      const window = (y === 2 || y === 3) && (((z === 2 || z === 6) && (x === 0 || x === w - 1)) || (z === d - 1 && (x === 1 || x === 2 || x === 6 || x === 7)) || (z === 0 && (x === 3 || x === 5)));
      if (window) { out.push({ x, y, z, slots: ["glass", ...WALL], part: "window" }); continue; }
      out.push({ x, y, z, slots: corner || y === 4 ? FRAME : WALL, part: corner || y === 4 ? "frame" : "walls" });
    }
  }
  out.push(...door(4, 1, d - 1));
  for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) out.push({ x, y: 5, z, slots: ROOF, part: "roof" });
  for (let x = 1; x < w - 1; x++) for (let z = 1; z < d - 1; z++) out.push({ x, y: 6, z, slots: ROOF, part: "roof" });
  for (let x = 2; x < w - 2; x++) for (let z = 2; z < d - 2; z++) out.push({ x, y: 7, z, slots: ROOF, part: "roof" });
  for (let x = 3; x < w - 3; x++) for (let z = 3; z < d - 3; z++) out.push({ x, y: 8, z, slots: ROOF, part: "roof" });
  out.push({ x: 1, y: 1, z: 1, slots: ["torch"], optional: true, part: "torch" }, { x: 7, y: 1, z: 1, slots: ["torch"], optional: true, part: "torch" }, { x: 4, y: 1, z: 4, slots: ["torch"], optional: true, part: "torch" });
  return { w, d, h: 9, cells: out };
}

// All three use a sunk floor and a full-height doorway. Build each roof as a shell
// so a large silhouette does not require solid layers of material.
function legacyHome(style) {
  const tower = style === "tower", shop = style === "workshop";
  const w = tower ? 7 : 9, d = shop ? 7 : tower ? 7 : 9, mid = (w-1)/2;
  const stone = ["stone","planks","log"], out = [];
  const put = (x,y,z,slots,part) => out.push({x,y,z,slots,part});
  for (let x=0; x<w; x++) for (let z=0; z<d; z++) {
    const side = x===0 || x===w-1, end = z===0 || z===d-1;
    const roof = tower ? 6 : shop ? 4+Math.floor(x/4) : 4+Math.floor((mid-Math.abs(x-mid)+1)/2);
    const chimney = shop && x===1 && z===1;
    put(x,0,z,shop || tower ? stone : WALL,"floor");
    if (side || end) for (let y=1; y<roof; y++) {
      if (x===mid && z===d-1 && y<=2) continue;
      const beam = side && end || y===3 && !shop;
      const window = !beam && (tower ? (y===2 || y===4) && (side ? z===mid : x===mid || x===1 || x===w-2)
        : shop ? y===2 && (side ? z%2===1 : x!==mid) : (y===2 && (side ? z%3===1 : x===2 || x===6) || y===4 && x===mid));
      put(x,y,z,window ? ["glass",...WALL] : beam ? FRAME : tower || shop && y===1 ? stone : WALL,
        window ? "window" : beam ? "frame" : "walls");
    }
    put(x,roof,z,tower || chimney ? stone : ROOF,"roof");
    if (tower && (side || end) && (x+z)%2===0) put(x,roof+1,z,stone,"roof");
    if (chimney) for (let y=roof+1; y<=7; y++) put(x,y,z,stone,"roof");
  }
  out.push(...door(mid,1,d-1));
  for (const x of [1,w-2]) out.push({x,y:1,z:1,slots:["torch"],optional:true,part:"torch"});
  return {w,d,h:shop || tower ? 8 : 7,cells:out};
}
export const WOODS = ["oak", "spruce", "birch", "jungle", "acacia", "dark_oak", "mangrove", "cherry"];
const DARK = new Set(["spruce", "dark_oak", "mangrove"]);
export const isDarkWood = (w) => DARK.has(w);
export const STONES = ["cobblestone", "stone_bricks", "mossy_cobblestone", "bricks", "cobbled_deepslate"];
/** The blocks a house is made of. o = { wood, roof (wood of the roof, gables and shutters), stone }. */
export function palette(o = {}) {
  const wood = WOODS.includes(o.wood) ? o.wood : "oak";
  const roof = WOODS.includes(o.roof) ? o.roof : wood;
  const stone = STONES.includes(o.stone) ? o.stone : "cobblestone";
  return {
    wood, roof, stone,
    "@floor": [`=${wood}_planks`], "@wall": [`=${wood}_planks`], "@frame": [`=${wood}_log`], "@logwall": [`=${wood}_log`],
    "@base": [`=${stone}`], "@roof": [`=${roof}_stairs`], "@ridge": [`=${roof}_slab`], "@gable": [`=${roof}_planks`],
    "@pane": ["=glass_pane", "glass"], "@shutter": [`=${roof}_trapdoor`], "@light": ["=lantern", "torch"], "@torch": ["torch"],
  };
}

/**
 * One house. spec: W x D outer walls (both odd: the door sits in the middle of the front, the ridge on a block),
 * wallH, roof "z" (gables front and back) | "x" (gables on the sides) | "hip" (four slopes), walls "plank" (log
 * corner posts, a stone course at the bottom, a log beam at the top) | "log" (log cabin) | "frame" (timber frame:
 * posts every 4 blocks) | "stone" (stone walls, log corners), stoneUp (stone courses from the floor), tall
 * (windows two blocks high), upper (a second row of windows high up), chimney.
 */
function house(spec) {
  const { W, D, wallH } = spec;
  const w = W + 2, d = D + 2, x0 = 1, x1 = W, z0 = 1, z1 = D, mid = (w - 1) / 2;
  const out = [], taken = new Set();
  const put = (x, y, z, slots, part, props = null, optional = false) => {
    const k = `${x},${y},${z}`;
    if (taken.has(k)) return;
    taken.add(k);
    out.push({ x, y, z, slots, part, ...(props ? { props } : {}), ...(optional ? { optional: true } : {}) });
  };
  // roof height over a column (the stair / slab layer that covers it)
  const alongX = spec.roof === "x";
  const roofK = (x, z) => spec.roof === "hip" ? Math.min(x, w - 1 - x, z, d - 1 - z) : alongX ? Math.min(z, d - 1 - z) : Math.min(x, w - 1 - x);
  const chimney = spec.chimney ? { x: x0 + 1, z: z0 } : null;
  const isChimney = (x, z) => !!chimney && x === chimney.x && z === chimney.z;
  if (chimney) for (let y = 1; y <= wallH + roofK(chimney.x, chimney.z) + 2; y++) put(chimney.x, y, chimney.z, ["@base"], y <= wallH ? "walls" : "roof");
  // floor: stone under the walls, planks inside
  for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
    const edge = x === x0 || x === x1 || z === z0 || z === z1;
    put(x, 0, z, edge ? ["@base"] : ["@floor"], "floor");
  }
  // windows: two on the front (beside the door), every other block on the back and the sides (never at a corner)
  const rows = [...(spec.tall && wallH >= 4 ? [2, 3] : [2]), ...(spec.upper ? [wallH - 2, wallH - 1].filter((y) => y > 4) : [])];
  const every = (p, L) => p >= 2 && p <= L - 3 && p % 2 === 0;
  const isWindow = (x, y, z) => {
    if (!rows.includes(y) || isChimney(x, z)) return false;
    if (z === z1) return x === mid - 2 || x === mid + 2;
    if (z === z0) return every(x - x0, W);
    return (x === x0 || x === x1) && every(z - z0, D);
  };
  const stoneUp = spec.stoneUp ?? 1;
  for (let y = 1; y <= wallH; y++) for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
    const side = x === x0 || x === x1, end = z === z0 || z === z1;
    if (!side && !end) continue;
    if (x === mid && z === z1 && y <= 2) continue;   // doorway
    const along = end ? "x" : "z";
    if (side && end) { put(x, y, z, ["@frame"], "frame", { axis: "y" }); continue; }
    if (isWindow(x, y, z)) { put(x, y, z, ["@pane"], "window"); continue; }
    if (spec.walls === "stone") { put(x, y, z, ["@base"], "walls"); continue; }
    if (spec.walls === "frame" && (end ? x - x0 : z - z0) % 4 === 0) { put(x, y, z, ["@frame"], "frame", { axis: "y" }); continue; }
    if (y === wallH) { put(x, y, z, ["@frame"], "beam", { axis: along }); continue; }
    if (y <= stoneUp) { put(x, y, z, ["@base"], "walls"); continue; }
    if (spec.walls === "log") { put(x, y, z, ["@logwall"], "walls", { axis: along }); continue; }
    put(x, y, z, ["@wall"], "walls");
  }
  out.push(...door(mid, 1, z1));
  // the roof: stairs facing up the slope from a 1-block overhang, a slab ridge; gables close the ends
  for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) {
    if (isChimney(x, z)) continue;
    const k = roofK(x, z), y = wallH + k;
    let f = null;
    if (spec.roof === "hip") {
      const top = Math.min(Math.floor((w - 1) / 2), Math.floor((d - 1) / 2));
      if (k < top) f = x === k ? "+x" : x === w - 1 - k ? "-x" : z === k ? "+z" : "-z";   // the top line / point: slabs
    } else if (alongX) { if (z !== (d - 1) / 2) f = z < (d - 1) / 2 ? "+z" : "-z"; }
    else if (x !== mid) f = x < mid ? "+x" : "-x";
    put(x, y, z, f ? ["@roof"] : ["@ridge"], "roof", f ? { facing: f } : null);
  }
  if (spec.roof !== "hip") {
    const half = alongX ? (d - 1) / 2 : mid;
    for (const g of alongX ? [x0, x1] : [z0, z1]) for (let s = 1; s <= (alongX ? D : W); s++) {
      const x = alongX ? g : s, z = alongX ? s : g, k = roofK(x, z);
      for (let y = wallH + 1; y < wallH + k; y++) {
        const pane = s === half && y === wallH + 2 && half >= 4;
        put(x, y, z, pane ? ["@pane"] : ["@gable"], pane ? "window" : "gable");
      }
    }
  }
  // shutters on the outer side of the front windows, lanterns either side of the door, two torches inside
  for (const wx of [mid - 2, mid + 2]) for (const y of rows.filter((r) => r < wallH)) put(wx < mid ? wx - 1 : wx + 1, y, d - 1, ["@shutter"], "shutter", { facing: "+z", open: "true", half: "bottom" }, true);
  for (const lx of [mid - 1, mid + 1]) put(lx, 1, d - 1, ["@light"], "light", null, true);
  put(x0 + 1, 1, z0 + 1, ["@torch"], "torch", null, true);
  put(x1 - 1, 1, z0 + 1, ["@torch"], "torch", null, true);
  return { w, d, h: Math.max(...out.map((c) => c.y)) + 1, cells: out };
}
const HOUSES = {
  hut: () => house({ W: 7, D: 7, wallH: 3, roof: "z", walls: "plank" }),
  cabin: () => house({ W: 9, D: 9, wallH: 4, roof: "z", walls: "log", tall: true }),
  workshop: () => house({ W: 9, D: 7, wallH: 4, roof: "x", walls: "plank", stoneUp: 2, chimney: true }),
  lodge: () => house({ W: 11, D: 9, wallH: 5, roof: "x", walls: "frame", tall: true }),
  tower: () => house({ W: 7, D: 7, wallH: 8, roof: "hip", walls: "stone", tall: true, upper: true }),
};
const LEGACY = { hut: legacyHut, cabin: legacyCabin, workshop: () => legacyHome("workshop"), lodge: () => legacyHome("lodge"), tower: () => legacyHome("tower") };

export const HOUSE_TYPES = ["hut","cabin","workshop","lodge","tower"];
export const isHouse = bp => HOUSE_TYPES.includes(bp);

function shelter() {
  const w = 3, d = 3, out = [];
  for (let y = 0; y <= 1; y++) for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) {
    if (x === 1 && z === 1) continue;
    if (x === 1 && z === d - 1) continue;                                                  // way in
    out.push({ x, y, z, slots: ["any"], part: "walls" });
  }
  out.push(...door(1, 0, d - 1));
  for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) out.push({ x, y: 2, z, slots: ["any"], part: "roof" });
  return { w, d, h: 3, cells: out };
}

function farmFence() {
  const w = 11, d = 11, out = [];
  for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) {
    if (x > 0 && x < w - 1 && z > 0 && z < d - 1) continue;
    if (x === 5 && z === d - 1) { out.push({ x, y: 0, z, slots: ["gate"], optional: true, part: "gate", props: { facing: "FRONT", open: "false" } }); continue; }
    out.push({ x, y: 0, z, slots: ["fence"], part: "fence" });
  }
  return { w, d, h: 2, cells: out };
}

function noteplate() {
  return { w: 1, d: 1, h: 2, cells: [{ x: 0, y: 0, z: 0, slots: ["note"], part: "note block" }, { x: 0, y: 1, z: 0, slots: ["plate"], part: "pressure plate" }] };
}

/** Door in the front wall (two blocks, one item). "FRONT"/"BACK" are turned into real directions later. */
function door(x, y, z) {
  return [
    { x, y, z, slots: ["door"], optional: true, part: "door", props: { half: "lower", facing: "BACK", hinge: "left", open: "false" } },
    { x, y: y + 1, z, slots: ["door"], optional: true, free: true, part: "door", props: { half: "upper", facing: "BACK", hinge: "left", open: "false" } },
  ];
}

export const BLUEPRINTS = {
  hut: { make: HOUSES.hut, label: "오두막", en: "cottage, walls 7x7 (5x5 inside): stone base course, log corner posts and top beam, plank walls, glass-pane windows, stair gable roof with overhang, shutters and lanterns" },
  cabin: { make: HOUSES.cabin, label: "통나무집", en: "log cabin, walls 9x9: log walls on a stone course, tall glass-pane windows, steep stair gable roof with an attic window" },
  workshop: { make: HOUSES.workshop, label: "공방", en: "workshop, walls 9x7: stone lower half, plank upper half, stair roof sloping front and back, stone chimney" },
  lodge: { make: HOUSES.lodge, label: "산장", en: "lodge, walls 11x9, 5 high: timber frame (log posts every 4 blocks), tall windows, big side-gable stair roof" },
  tower: { make: HOUSES.tower, label: "망루", en: "watchtower, walls 7x7, 8 high: stone walls, log corners, two rows of tall windows, pointed four-sided stair roof" },
  shelter: { make: shelter, label: "임시 대피소", en: "tiny 3x3 shelter of any blocks (dirt is fine) for a night" },
  farm_fence: { make: farmFence, label: "밭 울타리", en: "fence ring 11x11 with a gate: a pen for animals or around a field" },
  noteplate: { make: noteplate, label: "장난 발판", en: "prank: note block with a pressure plate on top - whoever steps on it makes it ding" },
};
const ALIAS = { 공방:"workshop", 작업장:"workshop", 산장:"lodge", 망루:"tower", watchtower:"tower", house: "hut", 오두막: "hut", 집: "hut", log_cabin: "cabin", 통나무집: "cabin", 대피소: "shelter", fence: "farm_fence", farm: "farm_fence", 울타리: "farm_fence", prank: "noteplate", trap: "noteplate", 장난: "noteplate", note_plate: "noteplate" };
export const blueprintName = (word) => { const k = String(word || "").toLowerCase().trim(); return BLUEPRINTS[k] ? k : ALIAS[k] || ""; };

const DIRS = ["north", "east", "south", "west"];
const opposite = (f) => DIRS[(DIRS.indexOf(f) + 2) % 4];

/**
 * Cells turned so the front (door side) faces `facing`, in build order (bottom up; per layer floor/frame first,
 * windows, doors and torches last). Returns { w, d, h, cells:[[dx, dy, dz, slots, props|0, flags]] , need }. (v0.35.1: 0, not null - a null in a list
 * read by the game script made Rhino throw on every tick of a build.)
 * flags: 1 = optional (skip when the companion has none), 2 = free (uses the item of the cell below, e.g. upper door).
 */
// v0.89.0: a local direction ("+x" … "-z") turned with the building: south = as drawn (+x east, +z south)
const VEC_DIR = { "1,0": "east", "-1,0": "west", "0,1": "south", "0,-1": "north" };
function turnDir(local, f) {
  const v = { "+x": [1, 0], "-x": [-1, 0], "+z": [0, 1], "-z": [0, -1] }[local];
  if (!v) return local;
  const [x, z] = v;
  const [a, b] = f === "south" ? [x, z] : f === "north" ? [-x, -z] : f === "east" ? [z, -x] : [-z, x];
  return VEC_DIR[`${a},${b}`];
}

/**
 * opts (v0.89.0): { palette } = the blocks of a house (palette()); { legacy: true } = the house as it was drawn before
 * v0.89.0 (to finish an old half-built one). Role slots ("@wall") become exact blocks ("=oak_planks").
 */
export function layout(name, facing = "south", made = null, opts = {}) {
  const key = blueprintName(name);
  const bp = made ? { make: () => made } : opts.legacy && LEGACY[key] ? { make: LEGACY[key] } : BLUEPRINTS[key];
  if (!bp) return null;
  const f = DIRS.includes(facing) ? facing : "south";
  const { w, d, h, cells } = bp.make();
  const pal = opts.palette && typeof opts.palette === "object" && opts.palette["@wall"] ? opts.palette : palette(opts.palette || {});
  const slotsOf = (slots) => slots.flatMap((s) => (String(s).startsWith("@") ? pal[s] || ["any"] : [s]));
  const turn = (x, z) => f === "south" ? [x, z] : f === "north" ? [w - 1 - x, d - 1 - z] : f === "east" ? [z, w - 1 - x] : [d - 1 - z, x];
  const order = { floor: 0, fence: 0, "note block": 0, frame: 1, beam: 1, walls: 2, sign: 4, roof: 2, gable: 2, "pressure plate": 3, window: 3, gate: 4, door: 5, shutter: 5, light: 6, torch: 6 };
  const sideways = f === "east" || f === "west";
  const out = cells.map((c, i) => {
    const [dx, dz] = turn(c.x, c.z);
    let props = c.props ? { ...c.props } : null;
    if (props?.facing === "BACK") props.facing = opposite(f);
    if (props?.facing === "FRONT") props.facing = f;
    if (props?.facing && /^[+-][xz]$/.test(props.facing)) props.facing = turnDir(props.facing, f);
    if (props?.axis && sideways && props.axis !== "y") props.axis = props.axis === "x" ? "z" : "x";
    if (props?.rotation && /^[+-][xz]$/.test(props.rotation)) props.rotation = String({ south: 0, west: 4, north: 8, east: 12 }[turnDir(props.rotation, f)]);   // a standing sign
    // flags 4 (v0.89.0): on the ground of its own column (build_plan); text = a sign's lines
    return { i, dx, dy: c.y, dz, slots: slotsOf(c.slots), props, flags: (c.optional ? 1 : 0) | (c.free ? 2 : 0) | (c.ground ? 4 : 0), part: c.part, text: c.text || null };
  });
  // torches go in at the very end (the companion may still be fetching some while the walls go up)
  const last = (c) => (c.part === "torch" || c.part === "light" || c.part === "shutter" ? 1 : 0);   // v0.89.0: the optional trim too
  out.sort((a, b) => last(a) - last(b) || a.dy - b.dy || (order[a.part] ?? 2) - (order[b.part] ?? 2) || a.i - b.i);
  // the upper half of a door right after its lower half
  const sorted = [];
  for (const c of out) { if (c.flags & 2) continue; sorted.push(c); if (c.part === "door") { const up = out.find((u) => u.flags & 2 && u.dx === c.dx && u.dz === c.dz && u.dy === c.dy + 1); if (up) sorted.push(up); } }
  const need = {};
  for (const c of sorted) if (!(c.flags & 2)) { const key = c.slots.join("|"); need[key] = (need[key] || 0) + 1; }
  const rw = f === "east" || f === "west" ? d : w, rd = f === "east" || f === "west" ? w : d;
  // v0.46.3: a building whose bottom layer is all floor is laid into the ground (its floor replaces the top layer)
  const bottom = out.filter((c) => c.dy === 0);
  const sunk = bottom.length > 0 && bottom.every((c) => c.part === "floor");
  const dl = out.find((c) => c.part === "door" && !(c.flags & 2));
  const roles = cells.some((c) => c.slots.some((g) => String(g).startsWith("@")));
  return { name: made ? name : key, facing: f, w: rw, d: rd, h, sunk, door: dl ? [dl.dx, dl.dy, dl.dz] : null, cells: sorted.map((c) => (c.text ? [c.dx, c.dy, c.dz, c.slots, c.props || 0, c.flags, c.text] : [c.dx, c.dy, c.dz, c.slots, c.props || 0, c.flags])), need,
    ...(roles ? { palette: { wood: pal.wood, roof: pal.roof, stone: pal.stone } } : {}) };
}

/** Plain-language material list ("planks/stone/log x44, glass (or wall material) x2, door x1 (optional)"). */
export function needText(need) {
  return Object.entries(need).map(([k, n]) => {
    const g = k.split("|");
    const label = g[0] === "glass" ? "glass (or wall material)" : g.map((x) => x.replace(/^=/, "")).join("/");
    return `${label} x${n}${["door", "torch", "gate", "=lantern"].includes(g[0]) || /_trapdoor$/.test(g[0]) ? " (optional)" : ""}`;
  }).join(", ");
}

/** Lines for the prompt: what can be built and with what. */
export function blueprintSheet() {
  return Object.entries(BLUEPRINTS).map(([k, b]) => `      ${k}: ${b.en} - needs ${needText(layout(k).need).replace(/\boak_/g, isHouse(k) ? "<wood>_" : "oak_")}`).join("\n");
}

/**
 * v0.34: a box-shaped building of any size ("9x7, 4 high, oak planks"). w across, d deep, h = wall height (inside).
 * opts: wall / floor / roof = item id ("oak_planks") or a group ("planks", "stone", "log"); floor false = none;
 * roof "flat" | "none"; door (default on, middle of the front); windows (default on: every 3rd block at eye height).
 * Same cell format as the fixed blueprints (layout() turns it to the facing).
 */
export function boxBlueprint(w, d, h, opts = {}) {
  w = Math.max(3, Math.min(32, Math.round(w) || 7)); d = Math.max(3, Math.min(32, Math.round(d) || 7)); h = Math.max(2, Math.min(12, Math.round(h) || 4));
  const slot = (m, dflt) => (m ? (/^(planks|log|stone|dirt|glass|any)$/.test(m) ? [m] : [`=${String(m).replace(/^minecraft:/, "")}`]) : dflt);
  const WALLS = slot(opts.wall, WALL), FLOOR = slot(opts.floor, WALLS), ROOFS = slot(opts.roof, WALLS);
  const frame = opts.frame ? slot(opts.frame, FRAME) : WALLS;
  const out = [];
  if (opts.floor !== false) for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) out.push({ x, y: 0, z, slots: FLOOR, part: "floor" });
  const doorX = Math.floor(w / 2);
  for (let y = 1; y <= h; y++) {
    for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) {
      if (x > 0 && x < w - 1 && z > 0 && z < d - 1) continue;
      const corner = (x === 0 || x === w - 1) && (z === 0 || z === d - 1);
      if (opts.door !== false && x === doorX && z === d - 1 && y <= 2) continue;
      const along = z === 0 || z === d - 1 ? x : z;
      const len = z === 0 || z === d - 1 ? w : d;
      const window = opts.windows !== false && !corner && y === 2 && h >= 3 && along % 3 === 1 && along < len - 1 && !(z === d - 1 && Math.abs(x - doorX) <= 1);
      if (window) { out.push({ x, y, z, slots: ["glass", ...WALLS], part: "window" }); continue; }
      out.push({ x, y, z, slots: corner ? frame : WALLS, part: corner ? "frame" : "walls" });
    }
  }
  if (opts.door !== false) out.push(...door(doorX, 1, d - 1));
  if (opts.roof !== "none") for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) out.push({ x, y: h + 1, z, slots: ROOFS, part: "roof" });
  if (w >= 5 && d >= 5) out.push({ x: 1, y: 1, z: 1, slots: ["torch"], optional: true, part: "torch" });
  return { w, d, h: h + 2, cells: out };
}
