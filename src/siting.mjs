const FACE = { south: [0, 1], north: [0, -1], east: [1, 0], west: [-1, 0] };
const back = { south: "north", north: "south", east: "west", west: "east" };
const GAP = 3;

/** { x0, z0, x1, z1, facing } of a known place, or null (no footprint known). */
export function footprint(pl) {
  const s = pl?.house || pl?.site;
  if (s && Number.isFinite(s.x) && s.w > 0 && s.d > 0) return { x0: s.x, z0: s.z, x1: s.x + s.w - 1, z1: s.z + s.d - 1, facing: FACE[s.facing] ? s.facing : "" };
  const b = (pl?.blocks || []).filter((c) => Number.isFinite(Number(c[0])) && Number.isFinite(Number(c[2])));
  if (!b.length) return null;
  const xs = b.map((c) => Number(c[0])), zs = b.map((c) => Number(c[2]));
  return { x0: Math.min(...xs), z0: Math.min(...zs), x1: Math.max(...xs), z1: Math.max(...zs), facing: "" };
}
const words = (t) => String(t || "").toLowerCase().replace(/\([^)]*\)/g, " ").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const DULL = new Set(["the", "a", "an", "my", "modern", "cute", "small", "big", "mega", "sleek", "new", "old", "festival", "festive", "spooky", "golden", "red", "white", "black", "dark", "corner", "post", "lighting", "lights", "light", "path", "paths", "face"]);
/** "Noor's bleachers (54, 18)" -> ["bleachers"] */
const labelWords = (pl) => words(String(pl.name).replace(/^.*?'s\s+/, ""));

/** The place a text talks of: { place, score } (whole label > part of it > owner). exact = said with "by". */
export function placeNamed(places, text, { exact = false, not = "" } = {}) {
  const said = words(text), has = (w) => said.includes(w) || (w.length > 4 && said.some((s) => s.length > 4 && (s === w + "s" || w === s + "s")));
  let best = null;
  for (const place of places) {
    const all = labelWords(place), lab = all.filter((w) => !DULL.has(w));
    if (!all.length || (not && all.join("_") === words(not).join("_"))) continue;
    const hit = lab.filter(has).length, whole = all.every(has);
    if (!whole && !(hit && (exact || hit === lab.length))) continue;
    if (!lab.length && !exact) continue;   // "lighting" in an idea is no place
    const score = (whole ? 10 : 0) + hit * 3 + (said.includes(String(place.owner || "").toLowerCase()) ? 2 : 0) + (place.house ? 1 : 0);
    if (!best || score > best.score || (score === best.score && (place.at || 0) > (best.place.at || 0))) best = { place, score };
  }
  return best?.place || null;
}

/**
 * The best spot beside `anchor` (a footprint). size(facing) -> { w, d }. boxes = every other footprint, circles =
 * [x, z, r] to stay out of, me / player = positions. -> { x, z (the middle, as the game script counts it), facing, side } or null
 */
export function besideSpot({ anchor, size, boxes = [], circles = [], me = null, player = null, gap = GAP }) {
  const A = anchor, front = A.facing || (player ? toward((A.x0 + A.x1) / 2, (A.z0 + A.z1) / 2, player) : "south"), out = [];
  const clear = (b, m) => boxes.every((o) => b.x1 + m < o.x0 || b.x0 - m > o.x1 || b.z1 + m < o.z0 || b.z0 - m > o.z1)
    && circles.every(([x, z, r]) => Math.hypot(Math.max(b.x0 - 1 - x, 0, x - b.x1 - 1), Math.max(b.z0 - 1 - z, 0, z - b.z1 - 1)) >= r);
  for (const [side, [dx, dz]] of Object.entries(FACE)) {
    // beside it: the same front, like houses in a street; before it: looking at it, over a small square; behind it last
    const kind = side === front ? "front" : side === back[front] ? "behind" : "beside", facing = kind === "front" ? back[front] : front;
    const { w, d } = size(facing);
    for (const g of kind === "front" ? [gap + 3, gap + 6] : [gap, gap + 3]) {
      const along = dx ? ["z", A.z0, A.z1, d] : ["x", A.x0, A.x1, w], [, a0, a1, len] = along;
      const line = FACE[front][dx ? 1 : 0];   // the front edge both share
      for (const [k, s] of new Map([["front edge", line > 0 ? a1 - len + 1 : a0], ["middle", Math.round((a0 + a1 + 1 - len) / 2)], ["back edge", line > 0 ? a0 : a1 - len + 1]])) {
        const x0 = dx > 0 ? A.x1 + 1 + g : dx < 0 ? A.x0 - g - w : s, z0 = dz > 0 ? A.z1 + 1 + g : dz < 0 ? A.z0 - g - d : s;
        const b = { x0, z0, x1: x0 + w - 1, z1: z0 + d - 1 };
        if (!clear(b, 2)) continue;
        const over = (p) => p && p.x > b.x0 - 1 && p.x < b.x1 + 2 && p.z > b.z0 - 1 && p.z < b.z1 + 2;
        if (over(player) || over(me)) continue;
        let score = { beside: 6, front: 4, behind: 0 }[kind] - (g - gap) * 0.4;
        if (k === (kind === "beside" ? "front edge" : "middle")) score += 2; else if (k === "middle") score += 1;
        if (me) score -= Math.hypot(x0 + w / 2 - me.x, z0 + d / 2 - me.z) / 24;
        out.push({ x: x0 + Math.floor(w / 2), z: z0 + Math.floor(d / 2), facing, side: kind, score });
      }
    }
  }
  return out.sort((p, q) => q.score - p.score)[0] || null;
}
function toward(x, z, p) {
  const dx = p.x - x, dz = p.z - z;
  return Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? "east" : "west") : dz > 0 ? "south" : "north";
}

export const BY_RE = /\b(?:by|beside|next\s+to|near)\s+(?!-?\d)(.+?)(?=\s+(?:keep|temp|permanent|at|ask|inside|for)\b|$)/i;
const FURNISH_RE = /\b(?:tables?|desk|chairs?|armchairs?|sofas?|couch|bench|bookshel(?:f|ves)|shel(?:f|ves)|rug|carpet|fireplace|hearth|bedroom|kitchen|counter|wardrobe|dresser|furniture|interior|lounge)\b/i;
/** Is this plan meant for the inside of its builder's own house? title "cabin_table" + a house called "Zuri's cabin", or said. */
export function meantInside(head, title, idea, house) {
  if (/\binside\b/i.test(head)) return true;
  if (!house || /\b(?:outside|outdoor|open[- ]air|garden|patio|terrace|porch)\b/i.test(`${title} ${idea}`)) return false;
  const t = String(title).replace(/_/g, " "), lab = labelWords(house).filter((w) => w.length > 2);
  if (/\b(?:interior|indoors?)\b|실내|인테리어/i.test(t)) return true;
  return FURNISH_RE.test(t) && lab.some((w) => words(t).includes(w));
}
/** The free room between the walls: { x, y, z, w, d, h, facing } (box = roomBox), the front of the plan at the door. */
export function roomSpace(box, house) {
  const x = box.x0 + 1, z = box.z0 + 1, w = box.x1 - box.x0 - 1, d = box.z1 - box.z0 - 1, [dx, , dz] = house.door.map(Number);
  const facing = dz >= box.z1 ? "south" : dz <= box.z0 ? "north" : dx >= box.x1 ? "east" : "west", side = facing === "east" || facing === "west";
  // the door in the plan's own numbers: x from the left, seen by somebody who stands in the doorway and looks in
  const door = { south: dx - x, north: x + w - 1 - dx, east: z + d - 1 - dz, west: dz - z }[facing];
  return { x, y: box.y0 + 1, z, w, d, h: 3, facing, pw: side ? d : w, pd: side ? w : d, door: Math.max(0, Math.min((side ? d : w) - 1, door)) };
}
/** Everything outside the room and the way from the door to the middle is left out. */
export function fitRoom(plan, room) {
  const mid = Math.floor(room.pd / 2);
  const way = (c) => c.y < 2 && !/_carpet$/.test(c.id) && c.x === room.door && c.z <= mid;
  const cells = plan.cells.filter((c) => c.x < room.pw && c.z < room.pd && c.y < room.h && !way(c));
  return { ...plan, cells, w: room.pw, d: room.pd, h: room.h };
}
export function roomBrief(room, found = []) {
  return `THIS IS AN INTERIOR: furniture and decoration for the inside of a room that already stands. Forget the sizes for heads and houses above. The room is ${room.pw} wide (x 0 to ${room.pw - 1}), ${room.pd} deep (z 0 to ${room.pd - 1}) and ${room.h} high (y 0 to ${room.h - 1}); y 0 is the first free layer on the floor. The walls stand right outside these numbers; floor, walls and roof exist: draw NONE of them, and no second house, no podium. The door is at the front at x ${room.door}: keep x ${room.door} free from z 0 to the middle, and leave room to walk everywhere. Use everything as small as it is in life: a table is 1 to 3 blocks, a chair is one \`seat\`, a shelf stands against a wall, a rug is carpet on y 0, lamps stand on something or hang from the top layer (y ${room.h - 1}). 10 to 40 blocks are enough.${found.length ? ` Already in the room (spots unknown, blocks that are in the way are left out): ${found.join(", ")}.` : ""}`;
}
