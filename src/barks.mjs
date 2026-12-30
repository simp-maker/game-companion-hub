// Ready-made voice lines ("돌려쓰는 대사"): short lines recorded once per character and replayed for free
// whenever a character says exactly that line, instead of paying for text-to-speech again.
//   data/barks.json            { [characterId]: [{ id, tag, text, file }] }   (file "" = not recorded yet)
//   data/barks/<characterId>/  the audio files
import fs from "node:fs";
import path from "node:path";
import { newId } from "./store.mjs";
import { cardText } from "./person.mjs";

export const BARK_TAGS = ["ack", "done", "no", "greet", "bye", "thanks", "sorry", "laugh", "surprise", "hurt", "danger", "wait", "come", "praise", "tease", "bored", "tired", "think", "cheer", "found"];

/** Same line? Ignores acting cues in [brackets], case, punctuation and spaces. */
export function lineKey(text) {
  return String(text || "").replace(/\[[^\]\n]{1,30}\]/g, " ").toLowerCase().replace(/[\s.,!?~…"'`’‘“”\-—:;()]+/g, "");
}

const safeId = (id) => /^[\w-]{1,60}$/.test(String(id || ""));
export const barkDir = (store, characterId) => path.join(store.dir, "barks", characterId);

export function barksOf(store, characterId) {
  return Array.isArray(store.barks?.[characterId]) ? store.barks[characterId] : [];
}

/** The recorded line that matches what the character is about to say, or null. */
export function findBark(store, characterId, text) {
  const key = lineKey(text);
  if (!key) return null;
  for (const b of barksOf(store, characterId)) {
    if (b.file && lineKey(b.text) === key && fs.existsSync(path.join(barkDir(store, characterId), b.file))) return b;
  }
  return null;
}

/** Lines that are recorded and may be offered to the model: [text, ...] */
export function readyLines(store, characterId, max = 40) {
  return barksOf(store, characterId).filter((b) => b.file).slice(0, max).map((b) => b.text);
}

/** Replace a character's list with edited rows; audio is kept only while the text is unchanged. */
export function saveBarks(store, characterId, items) {
  if (!safeId(characterId)) throw new Error("캐릭터를 찾지 못했어요.");
  const old = new Map(barksOf(store, characterId).map((b) => [b.id, b]));
  const next = [];
  for (const it of Array.isArray(items) ? items.slice(0, 200) : []) {
    const text = String(it?.text || "").replace(/\s+/g, " ").trim().slice(0, 200);
    if (!text) continue;
    const was = safeId(it?.id) ? old.get(it.id) : null;
    const keep = was && lineKey(was.text) === lineKey(text);
    next.push({ id: was ? was.id : newId("bk"), tag: String(it?.tag || was?.tag || "").trim().slice(0, 20), text, file: keep ? was.file || "" : "" });
  }
  const kept = new Set(next.map((b) => b.file).filter(Boolean));
  for (const b of old.values()) if (b.file && !kept.has(b.file)) fs.rmSync(path.join(barkDir(store, characterId), b.file), { force: true });
  store.barks[characterId] = next;
  store.write("barks.json", store.barks);
  return next;
}

/** Store the audio of one line. */
export function setBarkAudio(store, characterId, id, audio) {
  const b = barksOf(store, characterId).find((x) => x.id === id);
  if (!b) throw new Error("그 대사를 찾지 못했어요.");
  const dir = barkDir(store, characterId);
  fs.mkdirSync(dir, { recursive: true });
  if (b.file) fs.rmSync(path.join(dir, b.file), { force: true });
  b.file = `${b.id}-${Date.now().toString(36)}.${audio.ext}`;   // new name each time so the browser does not replay the old take
  fs.writeFileSync(path.join(dir, b.file), audio.buffer);
  store.write("barks.json", store.barks);
  return b;
}

/** Prompt asking the model for a set of short reusable lines in this character's voice. */
export function suggestMessages(character, config, existing, count) {
  const user = config.userName || "the player";
  return [
    { role: "system", content: [
      config.game?.mode==="general" ? `Write short reusable spectator reactions to watching ${user} play. You have no in-game body or controls.` :
      `You write short voice lines for one character who plays video games together with their friend ${user}. The lines are recorded once and replayed many times, like the callouts of a game character.`,
      `Write them in ${config.language || "한국어"}, exactly in this character's own voice and vocabulary (pet names, slang, attitude) as shown in the sheet.`,
      "Rules: each line is 1 to 7 words, natural to hear again and again, and makes sense without any context. No names of items, places, numbers or times. No stage directions, no emoji, no brackets. Do not address anyone but the friend. Every line is different from the others.",
      config.game?.mode==="general" ? "Use the tags greet, thanks, laugh, surprise, danger, praise, tease, think or cheer." :
      `Spread them over these situations (tag -> meaning): ack = agreeing to do something; done = finished a task; no = refusing / can't; greet; bye; thanks; sorry; laugh = a laugh or amused reaction; surprise; hurt = took damage; danger = warning the friend; wait = asking to wait; come = calling the friend over; praise; tease; bored = idle remark; tired; think = hmm / let me see; cheer = celebrating; found = spotted something.`,
      `Reply with JSON only: {"lines":[{"tag":"ack","text":"..."}]} with exactly ${count} lines.`,
      "", `<character name="${character.name}">`, (cardText(character) || "(no description)").slice(0, 12000), "</character>",
    ].join("\n") },
    { role: "user", content: `${existing.length ? `Already have (do not repeat or paraphrase these):\n${existing.map((t) => `- ${t}`).join("\n")}\n\n` : ""}Write the ${count} lines now.` },
  ];
}

/** Model reply -> [{tag, text}] without duplicates of existing lines. */
export function parseSuggestions(json, existing) {
  const seen = new Set(existing.map(lineKey));
  const out = [];
  for (const it of Array.isArray(json?.lines) ? json.lines : []) {
    const text = String(it?.text || "").replace(/\[[^\]\n]{1,30}\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
    const key = lineKey(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ tag: BARK_TAGS.includes(String(it?.tag)) ? String(it.tag) : "", text });
  }
  return out;
}

/** Prompt block listing the recorded lines per character ("" when there are none). */
export function readyBlock(store, characters) {
  // v0.29: per character switch - with full TTS the list only makes the answers worse (barksPrompt false)
  const rows = characters.filter((c) => c && c.barksPrompt !== false).map((c) => [c.name, readyLines(store, c.id)]).filter(([, l]) => l.length);
  if (!rows.length) return "";
  return [
    "Ready-made voice lines (already recorded in that character's voice: using one costs nothing and plays at once).",
    "When a quick reaction is all that is needed (agreeing, thanks, a laugh, a warning, a small remark), use one of the character's own lines below EXACTLY as written, as the whole line. Write a new sentence only when there is something specific to say. Mix both; do not use the same ready-made line twice in a row.",
    ...rows.map(([name, lines]) => `${name}: ${lines.map((t) => `"${t}"`).join(" | ")}`),
  ].join("\n");
}
