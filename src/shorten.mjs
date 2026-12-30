import { briefed, isLong } from "./memlink.mjs";

const flat = (t) => String(t || "").replace(/\s+/g, " ").trim();
const mine = (engine, world) => engine.listSessions().filter((s) => s.world === world && engine.store.ownsSession(s) && s.id !== engine.session?.id);
export const longOnes = (engine, world = engine.store.config.world) => mine(engine, world).filter((s) => s.digest && !s.digestEdited && !s.digestLong && isLong(s.digest)).map((s) => s.id);

/** {world, ids?, undo}: ids = only these. Every session by itself: one that fails keeps its text. */
export async function shortenDigests(engine, { world, ids, undo = false }) {
  const { store } = engine, want = Array.isArray(ids) ? new Set(ids) : null, out = { done: 0, failed: 0, error: "" };
  if (world !== store.config.world) return null;
  const put = (s, text, extra) => {
    try { if (engine.editDigest(s.id, { world, text, was: s.digest }, extra)) return out.done++; out.error ||= "그사이 요약이 바뀌었어요."; } catch (e) { out.error ||= e.message; }
    out.failed++;
  };
  if (undo) {
    for (const s of mine(engine, world)) if (s.digestLong && (!want || want.has(s.id))) put(s, s.digestLong, { digestLong: undefined, digestEdited: undefined });
    return out;
  }
  const long = new Set(longOnes(engine, world)), rows = mine(engine, world).filter((s) => long.has(s.id) && (!want || want.has(s.id)));
  const ai = async (messages) => { const r = await engine.chatSlot("summary", messages, { ...engine.limits(), temperature: 0.3, maxTokens: Number(store.config.director.summaryMaxTokens) || 3000, json: true }); engine.count(r, "summary", engine.session?.id ?? null); return r.text; };
  const cut = "\n\u241e\n";   // never part of a summary
  for (let i = 0; i < rows.length; i += 8) {
    const part = rows.slice(i, i + 8), r = await briefed(store, part.map((s) => s.digest.trim()).join(cut), ai, part.map((s) => s.digest.trim())), texts = r.text.split(cut);
    if (store.config.world !== world) { out.error ||= "그사이 세이브가 바뀌었어요."; out.failed += rows.length - i; break; }
    part.forEach((s, k) => {
      if (texts.length === part.length && flat(texts[k]) && flat(texts[k]).length < flat(s.digest).length) return put(s, texts[k], { digestLong: s.digest, digestEdited: undefined });
      out.failed++; out.error ||= r.failed || "요약 모델의 답이 불완전했어요.";
    });
  }
  return out;
}
