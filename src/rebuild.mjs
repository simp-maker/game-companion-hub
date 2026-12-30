import { planLayout } from "./plans.mjs";
const key = (x, y, z) => `${x},${y},${z}`;
const FACES = ["south", "west", "north", "east"];
const TURNS_RE = /_(?:stairs|trapdoor|door|fence_gate)$/;
const idOf = (c) => String(c[3][0]).replace(/^=/, "");

/** The plan's cells as the layout turns them, relative to the block drawn as 0 0 0: [dx, dy, dz, id, props]. */
function turned(plan, facing) {
  const [ox, oy, oz] = plan.origin || [0, 0, 0], X = -ox, Y = -oy, Z = -oz;   // where 0 0 0 is among the cells now
  const L = planLayout(plan, facing), w = plan.w, d = plan.d, z = d - 1 - Z;
  const [mx, mz] = facing === "south" ? [X, z] : facing === "north" ? [w - 1 - X, d - 1 - z] : facing === "east" ? [z, w - 1 - X] : [d - 1 - z, X];
  return L.cells.map((c) => [c[0] - mx, c[1] - Y, c[2] - mz, idOf(c), c[4] || null, c[6] || null]);
}

/** Where a drawing stands: { facing, x, y, z (its 0 0 0), share } or null. blocks = [[x, y, z, id]] from the game. */
export function locate(plan, blocks) {
  if (!plan?.cells?.length || !blocks?.length) return null;
  const real = new Map(blocks.map((b) => [key(b[0], b[1], b[2]), String(b[3])])), count = {};
  for (const b of blocks) count[b[3]] = (count[b[3]] || 0) + 1;
  let best = null;
  for (const facing of FACES) {
    const cells = turned(plan, facing), kinds = {};
    for (const c of cells) (kinds[c[3]] ||= []).push(c);
    // the three rarest kinds vote for the shift
    const votes = new Map();
    for (const id of Object.keys(kinds).filter((k) => count[k]).sort((a, b) => kinds[a].length * count[a] - kinds[b].length * count[b]).slice(0, 3))
      for (const c of kinds[id].slice(0, 60)) for (const b of blocks.filter((q) => q[3] === id).slice(0, 200)) { const k = key(b[0] - c[0], b[1] - c[1], b[2] - c[2]); votes.set(k, (votes.get(k) || 0) + 1); }
    for (const [k] of [...votes].sort((a, b) => b[1] - a[1]).slice(0, 6)) {
      const [x, y, z] = k.split(",").map(Number), hit = cells.reduce((n, c) => n + (real.get(key(x + c[0], y + c[1], z + c[2])) === c[3] ? 1 : 0), 0);
      if (!best || hit > best.hit) best = { facing, x, y, z, hit };
    }
  }
  if (!best) return null;
  const share = best.hit / Math.min(blocks.length, plan.cells.filter((c) => !c.upper).length);
  return share >= 0.6 ? { facing: best.facing, x: best.x, y: best.y, z: best.z, share } : null;
}

/**
 * The blocks that turn the standing build into `next`: [[x, y, z, id | "air", props, text]]. blocks = what stands;
 * `again` = every stair and trapdoor is set once more (their direction is not in the record).
 */
export function difference(next, spot, blocks, { old = null } = {}) {
  const want = new Map(turned(next, spot.facing).map((c) => { const p = [spot.x + c[0], spot.y + c[1], spot.z + c[2]]; return [key(...p), [...p, c[3], c[4], c[5]]]; }));
  const have = new Map(blocks.map((b) => [key(b[0], b[1], b[2]), String(b[3])])), out = [];
  // what the old drawing left out on purpose (skipped in the world) is not forced in when nothing changed there
  const was = old ? new Set(turned(old, spot.facing).map((c) => `${key(spot.x + c[0], spot.y + c[1], spot.z + c[2])}=${c[3]}`)) : null;
  for (const [k, id] of have) if (!want.has(k)) { const [x, y, z] = k.split(",").map(Number); out.push([x, y, z, "air", null, null, id]); }
  for (const [k, c] of want) {
    const same = have.get(k) === c[3];
    if (same ? TURNS_RE.test(c[3]) && c[4] : !(was?.has(`${k}=${c[3]}`) && !have.has(k))) out.push(c);
  }
  return out;
}

/** World cells as one build op (fixed place, level). */
export function cellsOp(cells) {
  const lo = (i) => Math.min(...cells.map((c) => c[i])), hi = (i) => Math.max(...cells.map((c) => c[i])), [x, y, z] = [lo(0), lo(1), lo(2)];
  const air = cells.filter((c) => c[3] === "air"), rest = cells.filter((c) => c[3] !== "air").sort((a, b) => a[1] - b[1]);
  return { x, y, z, w: hi(0) - x + 1, h: hi(1) - y + 1, d: hi(2) - z + 1, cells: [...air, ...rest].map((c) => [c[0] - x, c[1] - y, c[2] - z, [`=${c[3]}`], c[4] || 0, 0, ...(c[5] ? [c[5]] : [])]) };
}
/** The record of a place after the change. */
export function merged(blocks, cells, placed) {
  const m = new Map((blocks || []).map((b) => [key(b[0], b[1], b[2]), b])), real = placed && new Set(placed.map((b) => key(b[0], b[1], b[2])));
  for (const c of cells) { const k = key(c[0], c[1], c[2]); if (real && !real.has(k)) continue; if (c[3] === "air") m.delete(k); else m.set(k, [c[0], c[1], c[2], c[3]]); }
  return [...m.values()].slice(0, 1300);
}
