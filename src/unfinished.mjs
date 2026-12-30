import { planLayout, levelGroups, CREATIVE_LIMITS } from "./plans.mjs";
import { planOf } from "./design.mjs";
import { footprint } from "./siting.mjs";
const REACH = 160, TRIES = 5;
/** "Noor's perch (3, 4)" -> "perch" */
export const bareName = (pl) => String(pl?.name || "").replace(/^.*?'s\s+/, "").replace(/\s*\(-?\d+, -?\d+\)$/, "");
/** cells = the layout's cells; ev = the game's start event (ys: the height of each, base: blocks under the edge). */
export function todoOf(cells, ev) {
  if (!Array.isArray(cells) || !Array.isArray(ev?.ys) || ev.ys.length !== cells.length || !Number.isFinite(ev.x)) return null;
  const list = (Array.isArray(ev.base) ? ev.base : []).map((b) => [Number(b[0]), Number(b[1]), Number(b[2]), b[3].map(String), 0, 0]);
  cells.forEach((c, i) => { if (Number.isFinite(ev.ys[i])) list.push([ev.x + c[0], ev.ys[i], ev.z + c[2], c[3], c[4] || 0, (c[5] || 0) & ~4, ...(c[6] ? [c[6]] : [])]); });
  return list.length ? { at: Date.now(), placed: 0, cells: list } : null;
}
/** What of it may stand, for "!철거" (the game only takes a block that is still the same). */
export const todoBlocks = (todo) => todo.cells.map((c) => [c[0], c[1], c[2], c[5] & 2 ? "" : String(c[3][0]).replace(/^=/, "")]);
/** v0.175.0: "!철거" keeps what it took down (the newest three), "!철거 취소" brings it back. was = how each block stood. */
export function keepUndone(life, pl, was) {
  if (!pl || !Array.isArray(was) || !was.length) return;
  const { unbuildOp, unbuildAt, todo, finish, blocks, expires, ...place } = pl;
  life.undone = [{ at: Date.now(), place, was, wasBuilt: !!pl.built, rest: todo ? todo.cells.filter((c) => !was.some((w) => w[0] === c[0] && w[1] === c[1] && w[2] === c[2])) : [] }, ...(life.undone || [])].slice(0, 3);
}
export const pickUndone = (life, dim, said) => (life.undone || []).find((u) => (!u.place.dim || !dim || u.place.dim === dim) && (!said || String(u.place.name).toLowerCase().includes(said.toLowerCase())));
/** The game's word: it stands again. What could not be set goes on the list its builder finishes later. Returns the place. */
export function putBack(life, u, ev) {
  const on = new Set(ev.stand || []), cell = (w) => [w[0], w[1], w[2], ["=" + w[3]], w[4] && Object.keys(w[4]).length ? w[4] : 0, w[6] || 0, ...(w[5] ? [w[5]] : [])];
  const pl = { ...u.place, cleanup: { keep: true } }, stood = u.was.filter((_, i) => on.has(i)), left = [...u.was.filter((_, i) => !on.has(i)).map(cell), ...u.rest];
  if (life.places.some((p) => p.name === pl.name)) pl.name = `${pl.name} (${pl.x}, ${pl.z})`;
  pl.blocks = stood.map((w) => [w[0], w[1], w[2], w[6] ? "" : w[3]]);
  if (left.length && !pl.prop) { pl.todo = { at: Date.now(), placed: stood.length, cells: [...stood.map(cell), ...left] }; delete pl.built; delete pl.blocks; } else if (u.wasBuilt) pl.built = true;
  life.places.push(pl);
  life.undone = life.undone.filter((x) => x !== u);
  return pl;
}
/** The game's word about a build that goes on. */
export function unfinishedEvent(pl, ev, { playerAt = 0 } = {}) {
  if (!pl || !/^(done|failed|stopped|stalled)$/.test(ev.state)) return;
  if (ev.state === "done") { delete pl.todo; delete pl.finish; pl.built = true; return; }
  if (/taken down/.test(ev.reason || "")) { delete pl.todo; pl.gone = true; return; }
  if (pl.todo && Number(ev.placed) > pl.todo.placed) { pl.todo.placed = Number(ev.placed); if (pl.finish) pl.finish.tries = Math.min(pl.finish.tries, 2); }   // it got further: worth another day
  if (ev.state === "stopped" && Date.now() - playerAt < 60_000) pl.halted = true;   // the player said stop: only when asked again
}
const open = (p) => !p.built && !p.gone && !p.prop && !p.house && !p.unbuildOp && (p.todo?.cells?.length || (p.site?.w > 0 && p.parts?.length));
export function unfinishedOf(places, { name, x, z, dim = "", busy = [], any = false }) {
  const me = String(name).toLowerCase(), taken = busy.map((b) => String(b || "").toLowerCase());
  return places.filter((p) => open(p) && (!p.dim || !dim || p.dim === dim) && Math.hypot(p.x - x, p.z - z) <= REACH
    && (any || (String(p.owner || "").toLowerCase() === me && p.cleanup?.keep && !p.halted && (p.finish?.tries || 0) < TRIES && !taken.includes(p.name.toLowerCase()) && !taken.includes(bareName(p).toLowerCase()))))
    .sort((a, b) => (String(b.owner).toLowerCase() === me) - (String(a.owner).toLowerCase() === me) || !!b.todo - !!a.todo || (b.at || 0) - (a.at || 0));
}
export function pickUnfinished(list, said, name) {
  const key = (s) => String(s).toLowerCase().replace(/[_\s]+/g, " ").trim(), w = key(said), me = String(name).toLowerCase();
  if (!w) return list.find((p) => String(p.owner || "").toLowerCase() === me) || null;
  return list.find((p) => key(bareName(p)) === w || key(p.name) === w) || list.find((p) => key(p.name).includes(w)) || null;
}
/** An older one: its drawing, laid out the way it stood. */
function redraw(pl) {
  const plan = planOf({ parts: pl.parts }, bareName(pl), CREATIVE_LIMITS);
  return plan.error ? null : { plan, L: planLayout(plan, pl.site?.facing || "south") };
}
/** { "=birch_slab": n, "=a|=b": n } of what is still missing (about: the first `placed` stand). */
export function finishNeed(pl) {
  const cells = pl.todo ? pl.todo.cells.slice(pl.todo.placed) : redraw(pl)?.L.cells || [], need = {};
  for (const c of cells) if (!(c[5] & 2)) { const k = c[3].join("|"); need[k] = (need[k] || 0) + 1; }
  return need;
}
/** The build op for the rest: { op } or null. */
export function finishOp(pl) {
  if (pl.todo?.cells?.length) {
    const c = pl.todo.cells, lo = (i) => Math.min(...c.map((q) => q[i])), hi = (i) => Math.max(...c.map((q) => q[i])), [x, y, z] = [lo(0), lo(1), lo(2)];
    return { op: { room: true, fill: true, had: pl.todo.placed, x, y, z, w: hi(0) - x + 1, h: hi(1) - y + 1, d: hi(2) - z + 1, facing: pl.site?.facing || "", cells: c.map((q) => [q[0] - x, q[1] - y, q[2] - z, ...q.slice(3)]) } };
  }
  const r = pl.site && pl.parts?.length ? redraw(pl) : null, f = footprint(pl);
  if (!r || !f) return null;
  const level = levelGroups(r.plan, r.L);
  return { op: { clean: true, ...(level.length ? { level } : {}), x: pl.site.x, y: pl.y, z: pl.site.z, w: r.L.w, d: r.L.d, h: r.L.h, facing: r.L.facing, cells: r.L.cells } };
}
