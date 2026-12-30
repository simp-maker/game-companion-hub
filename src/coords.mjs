import fs from "node:fs";
import path from "node:path";

/** The parts of a save's life that are spots in one Minecraft world. Friendships, routines and history stay with the save. */
export const COORD_FIELDS = { places: () => [], chests: () => ({}), chestHomes: () => ({}), finds: () => [], haunts: () => ({}), pranks: () => [], projects: () => ({}) };

const sameSeed = (a, b) => String(a) === String(b) || (Number.isFinite(Number(a)) && Number(a) === Number(b));
export const worldId = (w) => w?.id || (w?.key ? w.key + (w.seed ? `#${w.seed}` : "") : "");
/** Same folder and (when both are known) same seed: a world deleted and made again under its old name is another world. */
export const sameWorld = (a, b) => Boolean(a?.key && a.key === b?.key && (!a.seed || !b.seed || sameSeed(a.seed, b.seed)));
/** Another folder with the same seed: the world was copied, renamed or moved to another pack. */
export const copiedWorld = (a, b) => Boolean(a?.key && b?.key && a.key !== b.key && a.seed && b.seed && sameSeed(a.seed, b.seed));
/** Every world a save was played in: the one it is tied to first. */
export const worldsOf = (meta) => [meta?.mcWorld, ...(Array.isArray(meta?.mcPast) ? meta.mcPast : [])].filter((w) => w?.key);

/** When a Minecraft world was made, as far as its files tell (0 = unknown). Copied files keep their old dates. */
export function worldBorn(dir) {
  const at = [];
  const look = (f) => { try { const s = fs.statSync(f); for (const t of [s.birthtimeMs, s.mtimeMs]) if (t > 0) at.push(t); } catch {} };
  look(dir); look(path.join(dir, "icon.png"));
  try { for (const f of fs.readdirSync(path.join(dir, "region")).slice(0, 400)) look(path.join(dir, "region", f)); } catch {}
  return at.length ? Math.min(...at) : 0;
}
/** Can these spots be of a world made at `born`? Not when every one of them is older than the world. */
export function spotsFit(life, born) {
  const at = [...(life?.places || []), ...Object.values(life?.chests || {})].map((x) => Number(x?.at)).filter((t) => t > 0);
  return !born || !at.length || Math.max(...at) >= born - 60_000;
}
export const isEmptySet = (set) => !set || Object.keys(COORD_FIELDS).every((k) => !Object.keys(set[k] || {}).length);
