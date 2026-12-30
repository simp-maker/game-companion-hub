export const MAX_FACTS = 30;
const norm = (s) => String(s || "").toLowerCase().replace(/[\s.,!?~'"“”‘’…·]+/g, "");

export const FACT_RULE = (user) => `Important facts: when ${user} tells you how this game, mod or save works, or a lasting rule for playing together ("hunger never drops in this mod, no need to cook", "it is hide-and-seek, not an escape room", "이 모드에선 배고픔이 안 닳아"), keep it for good: add "facts":{"add":["<one short self-contained sentence in the language ${user} wrote it in, with what follows from it>"],"drop":[<numbers of listed important facts that this ends or replaces>]} to the JSON object. Only what ${user} states, never your own guess, a joke, a question, a plan, a passing state ("I'm hungry") or an order for right now. Not one that is already listed. Leave "facts" out when there is nothing; do not announce that you noted it.`;

/** Words that often carry a rule. Only sharpens the prompt; the model decides. */
export const soundsLikeFact = (text) => {
  const s = String(text || "");
  if (s.length < 8 || /[?？]\s*$/.test(s)) return false;
  return /(?:모드|서버|게임|맵|여기|팩|세이브|월드)(?:에선|에서는|에서|은|는|엔|에는).{2,}|안\s*(?:닳|줄어|없어지|사라지|죽|만들어도|해도|먹어도)|(?:할|만들|먹을|캘|모을)\s*필요\s*(?:가\s*)?없|(?:게임이냐면|규칙은|룰은|원래|하는\s*게임|하는\s*거야|기억해|잊지\s*마)|\b(?:in this (?:mod|game|pack|server|save|map)|no need to|don'?t (?:need|have) to|the (?:rule|goal|point) (?:is|of)|remember that|works? like)\b/i.test(s);
};

/** The "facts" part of an answer. */
export function factChange(f) {
  f = f && typeof f === "object" && !Array.isArray(f) ? f : {};
  return { add: [].concat(f.add || []).filter((t) => typeof t === "string").map((t) => t.replace(/\s+/g, " ").trim()).filter((t) => t.length > 3).map((t) => t.slice(0, 200)).slice(0, 2),
    drop: [].concat(f.drop || []).map(Number).filter((n) => Number.isInteger(n) && n > 0) };
}

export const sameFact = (a, b) => norm(a) === norm(b);

/** For a prompt: numbered, or "" when there is none. */
export const factLines = (facts, user) => facts.length
  ? `Important facts ${user || "the player"} told you about this game (true here even when the normal game works differently; they outrank old goals, notes and habits, so never suggest or do what they make pointless): ${facts.map((f, i) => `${i + 1}. ${f.text}`).join(" ")}` : "";
