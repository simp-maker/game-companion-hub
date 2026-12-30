import { cardText, realClock } from "./person.mjs";

const HOUR = 3600_000;
export const DAY_LASTS = 10 * HOUR;
const pick = (rnd, rows) => { let r = rnd() * rows.reduce((s, [, w]) => s + w, 0); for (const [v, w] of rows) { r -= w; if (r < 0) return v; } return rows[0][0]; };
const ENERGY = { 1: "worn out", 2: "low", 3: "normal", 4: "good", 5: "wide awake, a bit much" };
const KINDS = [["an ordinary day, nothing worth telling", 45], ["one small annoying thing", 15], ["one small good thing", 15], ["in the middle of something that is not finished yet", 15], ["a long busy day", 10]];

/** The dice are ours: left alone a model gives everybody a dramatic day and the same mood. */
export function rollDays(chars, rnd = Math.random) {
  return chars.map((c) => ({ name: c.name, energy: pick(rnd, [[1, 8], [2, 22], [3, 35], [4, 25], [5, 10]]), kind: pick(rnd, KINDS) }));
}

export function buildTodayPrompt({ chars, rolls, config, past = [], people = {}, scene = "", now = Date.now(), game = "Minecraft" }) {
  const user = config.userName || "the player";
  const system = [
    `These are real people who are about to play ${game} together with their friend ${user}. For each of them write down the little that is true about them today, before they logged on. It is background they carry into the evening, not a story.`,
    `Reply with ONE JSON object: {"people":{"<exact name>":{"before":"...","mind":"...","wants":"...","sleepyInHours":3}}}`,
    `- "before": what they were doing right before (one plain clause, up to 15 words). Fits their life, the weekday and the clock at their home.`,
    `- "mind": the one small thing in their head today, following the given kind of day (up to 20 words). "" on an ordinary day.`,
    `- "wants": what they feel like doing in the game tonight (up to 12 words): a mood or a small thing of their own, not a job for the group. It may be "nothing much".`,
    `- "sleepyInHours": in how many hours they start to get sleepy, from their habits, the clock and their energy (0.5 to 8).`,
    `- Small and believable. No illness, accident, death, break-up, crime or money trouble. Nothing about ${user}'s life, nothing the others did, no real celebrities or news.`,
    `- Nothing may have happened in the world of ${game}: nobody was there.`,
    `- Do not make it about their job, brand or trademark hobby every time. Different things for different people.`,
    past.length ? `- Earlier days are listed. Something unfinished may have moved on or be over; do not repeat the same thing.` : "",
    `- Write in ${config.language || "한국어"}.`,
  ].filter(Boolean).join("\n");
  const user_ = [
    realClock(user, chars, now),
    scene ? `The world they play in: ${scene}` : "",
    ...chars.map((c) => `<person name="${c.name}">\n${cardText(c).slice(0, 6000) || "(no description)"}\n</person>`),
    Object.keys(people).length ? `What is known about them:\n${Object.entries(people).map(([k, v]) => `- ${k}: ${v}`).join("\n")}` : "",
    past.length ? `Earlier days:\n${past.map((d) => `- ${d.day}: ${Object.entries(d.people || {}).filter(([, p]) => p.mind).map(([, p]) => `${p.name}: ${p.mind}`).join("; ") || "nothing special"}`).join("\n")}` : "",
    `Today (already decided, keep to it):\n${rolls.map((r) => `- ${r.name}: ${r.kind}; energy ${ENERGY[r.energy]}`).join("\n")}`,
  ].filter(Boolean).join("\n\n");
  return [{ role: "system", content: system }, { role: "user", content: user_ }];
}

const text = (v, n) => String(typeof v === "string" ? v : "").replace(/\s+/g, " ").trim().slice(0, n);
/** The answer in our shape; somebody the model forgot still has the rolled energy. */
export function cleanToday(json, rolls) {
  const got = Object.fromEntries(Object.entries(json?.people && typeof json.people === "object" ? json.people : {}).map(([k, v]) => [k.toLowerCase(), v || {}]));
  return Object.fromEntries(rolls.map((r) => {
    const me = r.name.toLowerCase(), v = got[me] || {}, h = Number(v.sleepyInHours);
    return [me, { name: r.name, energy: r.energy, before: text(v.before, 160), mind: text(v.mind, 200), wants: text(v.wants, 120), sleepyIn: Math.round(Math.max(0.5, Math.min(8, Number.isFinite(h) && h > 0 ? h : 4)) * 10) / 10 }];
  }));
}

/** Still the same evening? */
export const sameDay = (rec, now = Date.now()) => Boolean(rec?.people) && now - rec.at < DAY_LASTS && now >= rec.at;

/** One person's day as it is at this hour. */
export function dayText(p, at, now = Date.now()) {
  const h = (now - at) / HOUR, late = h - p.sleepyIn;
  const parts = [
    p.before && h < 3 ? `before logging on: ${p.before}` : "",
    p.mind ? `on their mind: ${p.mind}` : "nothing special happened today",
    p.wants ? `feels like: ${p.wants}` : "",
    late >= 1.5 ? "energy: should be asleep by now, slow, few words" : late >= 0 ? "energy: getting sleepy" : `energy: ${ENERGY[p.energy] || ENERGY[3]}`,
  ];
  return parts.filter(Boolean).join("; ");
}

/** The lines for the changing part of the prompt; only the people this request speaks for. */
export function todayLines(rec, names, user, now = Date.now()) {
  if (!sameDay(rec, now)) return [];
  const rows = names.map((n) => rec.people[String(n).toLowerCase()]).filter(Boolean);
  if (!rows.length) return [];
  return [
    `- Today, outside the game (true and settled; each one knows only their own, the others learn it when it is said out loud):`,
    ...rows.map((p) => `    ${p.name}: ${dayText(p, rec.at, now)}.`),
    `    It shows in how much they talk, how patient they are and what they pick in free time. Never announce it. It may slip out once, in half a sentence, when it fits, and is then done with. Asked about their day they answer truthfully from this and invent no bigger story. Low energy means fewer and plainer words, not complaining, and never a reason to refuse or ignore ${user}. Sleepy: may say so once; nobody logs off or drops a job for it.`,
  ];
}
