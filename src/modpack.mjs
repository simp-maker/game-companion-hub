// v0.27: modpack helpers that use the game's item / recipe list (catalog.mjs):
// - recipe notes: chosen items -> keyword world-info entries "how this is made" (set "모드팩 제작법")
// - quest book: FTB Quests chapters (config/ftbquests/quests/chapters/*.snbt) -> item tasks -> group goals
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const NOTES_SET_ID = "wi_modpack_recipes";
export const NOTES_SET_NAME = "모드팩 제작법";

/** Item names (Korean or ids, separated by commas / new lines) -> { entries: [world-info entry], missing: [words] }. */
export function recipeNotes(cat, text, opts = {}) {
  const words = String(text || "").split(/[,，、\n]+/).map((w) => w.trim()).filter(Boolean).slice(0, 60);
  const entries = [], missing = [];
  for (const w of words) {
    const r = cat.resolve(w, { min: 0.7 });
    if (!r || !r.sure) { missing.push(w); continue; }
    const id = r.id;
    const name = cat.nameOf(id) || w;
    const how = cat.describe(id, {}, { machineHand: opts.machineHand !== false, user: opts.user });
    const chain = cat.chain(id, 4);
    const lines = [`${name} = ${id}${how ? `: ${how}` : ""}.`];
    if (chain.length > 1) lines.push(`How the parts are made: ${chain.slice(1).join("; ")}.`);
    const keys = [...new Set([name, name.replace(/\s+/g, ""), id, id.split(":").pop().replace(/_/g, " "), w].map((k) => String(k).trim()).filter((k) => k.length >= 2))];
    entries.push({ id: "we_rcp_" + crypto.createHash("sha1").update(id).digest("hex").slice(0, 12), name: `제작법: ${name}`, keys: keys.join(", "), content: lines.join("\n"), constant: false, enabled: true });
  }
  return { entries, missing };
}

/** Put recipe entries into the notes set (same item = replaced), make sure the set exists and is on for this save. */
export function addRecipeNotes(store, entries) {
  const sets = store.worldInfoSets().map((s) => ({ ...s, entries: [...s.entries] }));
  let set = sets.find((s) => s.id === NOTES_SET_ID);
  if (!set) { set = { id: NOTES_SET_ID, name: NOTES_SET_NAME, entries: [] }; sets.push(set); }
  for (const e of entries) {
    const i = set.entries.findIndex((x) => x.id === e.id);
    if (i >= 0) set.entries[i] = e; else set.entries.push(e);
  }
  store.setWorldInfoSets(sets);
  const active = store.activeWorldInfo();
  if (!active.includes(NOTES_SET_ID)) store.setActiveWorldInfo([...active, NOTES_SET_ID]);
  return { worldInfo: store.worldInfoSets(), activeWorldInfo: store.activeWorldInfo() };
}

// ---------- SNBT (FTB Quests files) ----------
/** A forgiving SNBT reader: { a: 1, b: "x", c: [ ... ] } with or without commas, number suffixes (1L, 2.0d, 1b). */
export function parseSnbt(text) {
  const s = String(text || "");
  let i = 0;
  const ws = () => { while (i < s.length && /[\s,]/.test(s[i])) i++; };
  const str = () => {
    const q = s[i++];
    let out = "";
    while (i < s.length && s[i] !== q) { if (s[i] === "\\") { out += s[i + 1]; i += 2; } else out += s[i++]; }
    i++;
    return out;
  };
  const bare = () => { let out = ""; while (i < s.length && /[^\s,:\[\]{}]/.test(s[i])) out += s[i++]; return out; };
  const value = () => {
    ws();
    const c = s[i];
    if (c === "{") {
      i++; const o = {};
      for (;;) {
        ws();
        if (i >= s.length) return o;
        if (s[i] === "}") { i++; return o; }
        const k = s[i] === '"' || s[i] === "'" ? str() : bare();
        ws(); if (s[i] === ":") i++;
        o[k] = value();
      }
    }
    if (c === "[") {
      i++;
      ws();
      if (/^[BIL];/.test(s.slice(i, i + 2))) i += 2;   // typed arrays [I; 1, 2]
      const a = [];
      for (;;) {
        ws();
        if (i >= s.length) return a;
        if (s[i] === "]") { i++; return a; }
        a.push(value());
      }
    }
    if (c === '"' || c === "'") return str();
    const b = bare();
    if (/^-?\d+(\.\d+)?[bBsSlLfFdD]?$/.test(b)) return Number(b.replace(/[bBsSlLfFdD]$/, ""));
    if (b === "true") return true;
    if (b === "false") return false;
    return b;
  };
  try { return value(); } catch { return null; }
}

function langTitles(dir) {
  // FTB Quests 2001.x keeps titles in quests/lang/<lang>.snbt ("quest.<id>.title": "...") when they are not inline
  const out = {};
  for (const lang of ["en_us", "ko_kr"]) {
    const f = path.join(dir, "lang", `${lang}.snbt`);
    if (!fs.existsSync(f)) continue;
    const o = parseSnbt(fs.readFileSync(f, "utf8")) || {};
    for (const [k, v] of Object.entries(o)) out[k] = Array.isArray(v) ? v.join(" ") : String(v);
  }
  return out;
}
const itemOf = (t) => {
  const it = t?.item;
  if (typeof it === "string") return it;
  if (it && typeof it === "object") return String(it.id || it.item || "");
  return "";
};
/** FTB Quests of an instance: { found, chapters: [{ title, quests: [{ title, items: [[id, n]] }] }] }. */
export function readQuests(instanceDir, cat = null) {
  const dir = path.join(instanceDir || "", "config", "ftbquests", "quests");
  const chDir = path.join(dir, "chapters");
  if (!instanceDir || !fs.existsSync(chDir)) return { found: false, chapters: [] };
  const lang = langTitles(dir);
  const chapters = [];
  for (const f of fs.readdirSync(chDir).filter((x) => x.endsWith(".snbt")).sort()) {
    const o = parseSnbt(fs.readFileSync(path.join(chDir, f), "utf8"));
    if (!o || typeof o !== "object") continue;
    const ctitle = o.title || lang[`chapter.${o.id}.title`] || String(o.filename || f.replace(/\.snbt$/, "")).replace(/_/g, " ");
    const quests = [];
    for (const q of Array.isArray(o.quests) ? o.quests : []) {
      const items = (Array.isArray(q.tasks) ? q.tasks : []).filter((t) => !t.type || String(t.type).endsWith("item")).map((t) => [itemOf(t).replace(/^minecraft:/, ""), Number(t.count) || 1]).filter(([id]) => id && !id.startsWith("ftbfiltersystem"));
      if (!items.length) continue;
      const title = q.title || lang[`quest.${q.id}.title`] || items.map(([id]) => (cat?.nameOf(id) || id)).join(", ");
      quests.push({ title: String(title).replace(/&[0-9a-fk-or]/gi, "").slice(0, 80), items });
    }
    if (quests.length) chapters.push({ title: String(ctitle).replace(/&[0-9a-fk-or]/gi, "").slice(0, 60), quests });
  }
  return { found: true, chapters };
}
/** Goals for one chapter (or all): "[퀘스트] Andesite Alloy: create:andesite_alloy x16". */
export function questGoals(chapters, which = "all") {
  const list = which === "all" ? chapters : [chapters[Number(which)]].filter(Boolean);
  return list.flatMap((c) => c.quests.map((q) => `[퀘스트] ${q.title}: ${q.items.map(([id, n]) => `${id} x${n}`).join(", ")}`.slice(0, 200)));
}
