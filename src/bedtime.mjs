const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"], DAY = 1440, WEEK = DAY * 7, MIN = 60_000;
export function weekMinute(t, zone) {
  const o = { weekday: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  let p; try { p = new Intl.DateTimeFormat("en-US", { ...o, timeZone: zone || undefined }).formatToParts(t); } catch { p = new Intl.DateTimeFormat("en-US", o).formatToParts(t); }
  const get = (k) => p.find((x) => x.type === k)?.value;
  return Math.max(0, DAYS.indexOf(get("weekday"))) * DAY + (Number(get("hour")) % 24) * 60 + Number(get("minute"));
}
const WORDS = /(?:^|[^가-힣])잠(?!깐|시|수|입|복|긴|김|금)|[낮늦단꿀밤새]잠|취침|수면|숙면|꿈나라|자는 중|자러|\b(?:sleep(?:ing|s)?|asleep|nap(?:ping|s)?|bed ?time|in bed)\b/i;
const sleeps = (b, start, len) => String(b.status || "").toLowerCase() === "offline" && (WORDS.test(String(b.activity || "")) || (len >= 180 && (240 - start + DAY) % DAY < len));
/** The block of every minute of the week; where blocks overlap the one that starts later wins, as in Marinara. */
function paint(schedule) {
  const slots = new Array(WEEK).fill(null), pieces = [];
  DAYS.forEach((day, d) => [].concat(schedule?.days?.[day] || []).forEach((b, i) => {
    const m = /^\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*$/.exec(String(b?.time || ""));
    if (!m) return;
    const start = +m[1] * 60 + +m[2], from = d * DAY + start, len = (+m[3] * 60 + +m[4] - (+m[1] * 60 + +m[2]) + DAY) % DAY || DAY;
    b = { ...b, sleep: sleeps(b, start, len) };
    pieces.push({ key: from, i, from, to: Math.min(WEEK, from + len), b });
    if (from + len > WEEK) pieces.push({ key: from - WEEK, i, from: 0, to: from + len - WEEK, b });
  }));
  for (const x of pieces.sort((a, b) => a.key - b.key || a.i - b.i)) slots.fill(x.b, x.from, x.to);
  return slots;
}
/** The next time it falls asleep within 24 h: {at, until, activity}; null = no such time. Asleep already = the one after that. */
export function nextBed(schedule, zone, now = Date.now()) {
  const slots = paint(schedule), at = weekMinute(now, zone), base = Math.floor(now / MIN) * MIN;
  const off = (m) => Boolean(slots[(at + m) % WEEK]?.sleep);
  let m = 0;
  while (m < DAY && off(m)) m++;
  while (m < DAY && !off(m)) m++;
  if (m >= DAY) return null;
  let end = m;
  while (end < m + DAY && off(end)) end++;
  return { at: base + m * MIN, until: base + end * MIN, activity: String(slots[(at + m) % WEEK].activity || "") };
}
