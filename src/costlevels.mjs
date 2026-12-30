// v0.56.0: cost levels - one choice sets how often the companions call the model on their own
// (free time, tag-along remarks, moments, screenshots). Answers to what the player says are never cut.
// Every value stays editable one by one; a level is "custom" as soon as one of them differs.

const MC = "game.minecraft.", D = "director.";

export const COST_LEVELS = [
  {
    id: "save", name: "아껴 쓰기",
    about: "말을 걸면 대답하고, 스스로 하는 일은 가끔만. 화면 캡처는 내가 '이거 봐' 할 때만 보내요.",
    values: {
      [MC + "modAutonomyMinutes"]: 6, [MC + "modAutonomyPerHour"]: 6, [MC + "idleNudgeSec"]: 120, [MC + "modAutonomyShot"]: false,
      [MC + "alongShots"]: false, [MC + "alongLookMin"]: 0, [MC + "alongGatherMin"]: 8, [MC + "alongGapSec"]: 180, [MC + "alongPerHour"]: 6, [MC + "alongModel"]: "worker",
      [MC + "momentsPerHour"]: 8, [MC + "campfireGapMin"]: 60, [MC + "deathReactMax"]: 2,
      [D + "chattiness"]: "quiet", [D + "recallScenes"]: 2, [D + "idleMinutes"]: 10,
    },
  },
  {
    id: "normal", name: "보통",
    about: "몇 분마다 스스로 할 일을 찾고, 따라다니며 가끔 한마디. 대부분은 이걸로 충분해요.",
    values: {
      [MC + "modAutonomyMinutes"]: 3, [MC + "modAutonomyPerHour"]: 12, [MC + "idleNudgeSec"]: 45, [MC + "modAutonomyShot"]: true,
      [MC + "alongShots"]: true, [MC + "alongLookMin"]: 6, [MC + "alongGatherMin"]: 4, [MC + "alongGapSec"]: 75, [MC + "alongPerHour"]: 12, [MC + "alongModel"]: "main",
      [MC + "momentsPerHour"]: 20, [MC + "campfireGapMin"]: 30, [MC + "deathReactMax"]: 5,
      [D + "chattiness"]: "normal", [D + "recallScenes"]: 4, [D + "idleMinutes"]: 5,
    },
  },
  {
    id: "lively", name: "활발하게",
    about: "여럿이 자주 끼어들고, 내 화면도 자주 보고, 조용하면 금방 먼저 말을 걸어요. 호출이 가장 많아요.",
    values: {
      [MC + "modAutonomyMinutes"]: 2, [MC + "modAutonomyPerHour"]: 20, [MC + "idleNudgeSec"]: 30, [MC + "modAutonomyShot"]: true,
      [MC + "alongShots"]: true, [MC + "alongLookMin"]: 4, [MC + "alongGatherMin"]: 3, [MC + "alongGapSec"]: 50, [MC + "alongPerHour"]: 20, [MC + "alongModel"]: "main",
      [MC + "momentsPerHour"]: 30, [MC + "campfireGapMin"]: 30, [MC + "deathReactMax"]: 5,
      [D + "chattiness"]: "lively", [D + "recallScenes"]: 4, [D + "idleMinutes"]: 3,
    },
  },
];

const get = (o, p) => p.split(".").reduce((x, k) => (x == null ? x : x[k]), o);
const set = (o, p, v) => { const ks = p.split("."), last = ks.pop(); ks.reduce((x, k) => (x[k] ??= {}), o)[last] = v; };

/** { id: "save" | "normal" | "lively" | "custom", near, diff }: near = the level with the fewest differences. */
export function costLevelOf(config) {
  let best = null;
  for (const l of COST_LEVELS) {
    const diff = Object.entries(l.values).filter(([p, v]) => get(config, p) !== v).map(([p]) => p);
    if (!best || diff.length < best.diff.length) best = { id: l.id, diff };
  }
  return best.diff.length ? { id: "custom", near: best.id, diff: best.diff } : { id: best.id, near: best.id, diff: [] };
}

/** Write a level's values into the config (in place). */
export function applyCostLevel(config, id) {
  const l = COST_LEVELS.find((x) => x.id === id);
  if (!l) throw new Error(`unknown cost level: ${id}`);
  for (const [p, v] of Object.entries(l.values)) set(config, p, v);
  return config;
}

/** Subtotal for free time + tag-along + moments. Per-character self checks and other calls are separate. */
export function autoCallsPerHour(config) {
  const mc = get(config, "game.minecraft") || {};
  const n = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const auto = n(mc.modAutonomyMinutes, 3) > 0 ? Math.min(n(mc.modAutonomyPerHour, 12), Math.floor(60 / Math.max(1, n(mc.modAutonomyMinutes, 3)))) : 0;
  const along = mc.followLively === false ? 0 : Math.min(n(mc.alongPerHour, 12), Math.floor(3600 / Math.max(10, n(mc.alongGapSec, 75))));
  const moments = n(mc.momentsPerHour, 20);
  return auto + along + moments;
}
