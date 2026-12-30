export const RANGES = {
  "game.sims.talkMinutes": { min: 1, max: 240, unit: "분", zero: true, cost: { below: 3 } },
  "game.zomboid.talkMinutes": { min: 1, max: 240, unit: "분", zero: true, cost: { below: 3 } },
  "director.idleMinutes": { min: 1, max: 240, unit: "분", zero: true, cost: { below: 3 } },
  "game.minecraft.modAutonomyMinutes": { min: 1, max: 240, unit: "분", zero: true, cost: { below: 3 } },
  "game.minecraft.caveMax": { min: 1, max: 20, unit: "명", zero: true, whole: true },
  "game.minecraft.quirkRate": { min: 0.3, max: 3, unit: "배" },
  "game.minecraft.houseYard": { min: 4, max: 80, unit: "칸", whole: true },
  "director.chattiness": { min: 1, max: 10, unit: "명", whole: true, cost: { above: 4 } },
  "watch.seconds": { min: 10, max: 3600, unit: "초", whole: true, cost: { below: 30 } },
  "film.lines": { min: 5, max: 400, unit: "줄", whole: true, cost: { above: 200 } },
  "film.talk": { min: 0.5, max: 60, unit: "분", cost: { below: 1.25 } },
  "film.picture": { min: 30, max: 3600, unit: "초", whole: true, cost: { below: 60 } },
  "convo.recent": { min: 1, max: 50, unit: "개", zero: true, whole: true },
  "convo.share": { min: 1, max: 30, unit: "개", zero: true, whole: true },
  "link.days": { min: 1, max: 60, unit: "일", zero: true, whole: true, cost: { above: 14 } },
  "link.sessions": { min: 1, max: 50, unit: "개", zero: true, whole: true },
};
/** The nearest number that is allowed, or null when it is none. */
export function inRange(key, value) {
  const r = RANGES[key], n = typeof value === "number" || typeof value === "string" && value.trim() ? Number(value) : NaN;
  if (!r || !Number.isFinite(n)) return null;
  if (r.zero && n <= 0) return 0;
  const v = Math.max(r.min, Math.min(r.max, n));
  return r.whole ? Math.round(v) : Math.round(v * 100) / 100;
}
const CONFIG = /^(game|director)\./;
/** A config as it came from the page: every number of these is brought back into its range, words ("normal") stay. */
export function keepRanges(config) {
  for (const key of Object.keys(RANGES)) {
    if (!CONFIG.test(key)) continue;
    const path = key.split("."), last = path.pop(), at = path.reduce((o, k) => o?.[k], config), n = at && inRange(key, at[last]);
    if (at && n !== null) at[last] = n;
  }
  return config;
}
