import { splitMoments, addLive, realQuotes } from "./memory.mjs";
import { newId } from "./store.mjs";

const FRESH = 15;   // the newest routine lines stay word for word: what is going on right now
/** What the Sims did (one dish alone is seven records) and their own small talk. What the player typed and every other note of the game is not routine. */
export const routine = (e) => e.type === "sims" && Boolean(e.simEvent || (e.simLine && !e.simLine.typed));

/** One line for a run of routine: "써니 노박 (Sunny): 달걀 토스트 요리하기, 낮잠 자기; …". Orders that never started and small talk are left out. */
function digestRoutine(run) {
  const by = new Map();
  for (const { text, simEvent: x } of run) {
    if (!x?.label || x.phase === "selected") continue;
    const who = (x.clock && text.startsWith(x.clock + " · ") ? text.slice(x.clock.length + 3) : text).split(/ → | · /)[0];
    const did = by.get(who) || [], act = x.label + (x.target ? " → " + (/ → (.+?) · /.exec(text)?.[1] || x.on || "") : "");
    by.set(who, [...did.filter((t) => t !== act), act].slice(-4));
  }
  if (!by.size) return null;
  return { ...run.at(-1), simEvent: undefined, simLine: undefined, text: ("(meanwhile) " + [...by].map(([who, did]) => `${who}: ${did.join(", ")}`).join("; ")).slice(0, 320) };
}

/** The last `limit` lines for a turn. A run of older routine counts as one line. */
export function promptHistory(entries, limit) {
  const out = [];
  let run = [], fresh = FRESH;
  const flush = () => { const line = run.length && digestRoutine(run); if (line) out.unshift(line); run = []; };
  for (let i = entries.length - 1; i >= 0 && out.length < limit; i--) {
    const e = entries[i];
    if (routine(e) && fresh-- <= 0) { run.unshift(e); continue; }
    flush();
    if (out.length < limit) out.unshift(e);
  }
  if (out.length < limit) flush();
  return out;
}

/** Merges lines that left the prompt into the notes of the session, in the background. owner keeps recapBusy / recapAt. */
export function noteSession(engine, owner, { batch, about, moments, game = "" }) {
  const s = engine.session, store = owner.store, user = store.config.userName || "the player", rc = s.recap || { text: "", upTo: 0, at: 0 };
  const lines = batch.filter((e) => e.via !== "convo").map((e) => e.kind === "event" ? `[${String(e.text).slice(0, 200)}]` : `${e.kind === "user" ? user : e.who}: ${String(e.text).replace(/\[bl:[a-z_]+\]/gi, "").slice(0, 300)}`);
  const messages = [
    { role: "system", content: `You keep the running notes of one play session of a game group: ${about}. Merge the new lines into the notes. Keep what matters later: plans, promises, requests, decisions, rules of a game they agreed on, contests and scores, what was built / found / lost / given, where they went, jokes and teasing worth coming back to, who did what. Drop small talk that leads nowhere and the hub's routine reports. At most 12 short lines, each starting with "- ", oldest first, past tense, under 1500 characters in all. Write in English; keep names, places and item names as they are. Reply with the notes only.${moments ? ` If something in the NEW lines is worth telling weeks from now (a first time, a disaster, a gift, a fight and how it ended, something personal somebody told), add a line "MOMENTS" after the notes and under it up to 3 lines: names that were there (or all) | what happened, one full sentence | 3-5 words ${user} would type${/[가-힣]/.test(lines.join("")) ? " in Korean" : ""} when talking about it, separated by commas | only when words made the moment: name: one line copied letter for letter from the new lines, never translated. Routine work is not a moment; mostly there is none.` : ""}` },
    { role: "user", content: `Notes so far:\n${rc.text || "(none yet)"}\n\nNew lines, oldest first ([...] = what the hub saw happen):\n${lines.join("\n")}` },
  ];
  owner.recapBusy = true; owner.recapAt = Date.now();
  const upTo = batch.at(-1).n, usageId = s.id ?? null;
  return Promise.resolve().then(() => engine.chatSlot("worker", messages, { ...engine.limits(), temperature: 0.3, maxTokens: 1500 }))
    .then((r) => {
      engine.count?.(r, "worker", usageId);
      const got = splitMoments(String(r?.text || "").replace(/^```[a-z]*\s*|```\s*$/g, ""), store.characters.map((c) => c.name));
      realQuotes(got.scenes, batch, user);
      const text = got.notes.slice(0, 1800);
      if (!text || engine.session !== s || (s.recap?.upTo || 0) >= upTo) return;
      s.recap = { text, upTo, at: Date.now() };
      engine.saveMeta?.();
      if (moments && got.scenes.length && store.ownsSession(s)) {   // v0.91.0: kept in the save at once, so a long session does not lose its beginning
        const kept = addLive(store.memory(s.world), { sessionId: s.id, at: s.startedAt }, got.scenes.map((x) => game ? { ...x, game } : x), newId);
        if (kept) { store.saveMemory(); engine.emit?.("memory", { world: s.world }); engine.log("hub", `${kept} moment(s) of this session written down`); }
      }
      engine.log("hub", `session notes brought up to date (${batch.length} line(s) -> ${text.split("\n").length} note(s))`);
    })
    .catch((e) => engine.log("hub", `session notes failed: ${e.message}`))
    .finally(() => { owner.recapBusy = false; });
}

/** Enough old lines, or old lines that have waited long enough? */
export const notesDue = (old, rc, startedAt, every) => old.length > 0 && (old.length >= every || (Date.now() - (rc.at || startedAt || 0) > 300_000 && Date.now() - old[0].t > 600_000));
