// LLM router. Every provider is reached through the OpenAI chat format:
//   type "openai" : any OpenAI-compatible address (AI Studio, DeepSeek, Ollama, NanoGPT, proxies)
//   type "vertex" : Google Vertex AI (OpenAI-compatible endpoint) with a service-account key file
import fs from "node:fs";
import crypto from "node:crypto";

export const REASONING_LEVELS = [
  ["", "모델 기본값"],
  ["none", "끄기 (지원하는 모델만)"],
  ["minimal", "최소"],
  ["low", "낮게"],
  ["medium", "중간"],
  ["high", "높게"],
];

export const PRESETS = [
  { key: "aistudio", label: "Google AI Studio", type: "openai", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash" },
  { key: "deepseek", label: "DeepSeek", type: "openai", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { key: "openai", label: "OpenAI", type: "openai", baseUrl: "https://api.openai.com/v1", model: "" },
  { key: "openrouter", label: "OpenRouter", type: "openai", baseUrl: "https://openrouter.ai/api/v1", model: "" },
  { key: "ollama", label: "Ollama (이 PC)", type: "openai", baseUrl: "http://127.0.0.1:11434/v1", model: "" },
  { key: "nanogpt", label: "NanoGPT", type: "openai", baseUrl: "https://nano-gpt.com/api/v1", model: "" },
  { key: "lmstudio", label: "LM Studio (이 PC)", type: "openai", baseUrl: "http://127.0.0.1:1234/v1", model: "" },
  { key: "custom", label: "OpenAI 형식 주소 직접 입력 (프록시 등)", type: "openai", baseUrl: "", model: "" },
  { key: "vertex", label: "Google Vertex AI (서비스 계정 키 파일)", type: "vertex", baseUrl: "", model: "google/gemini-2.5-flash" },
];

export class LlmError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

const tokenCache = new Map();

// One call at a time per connection, and a short wait + retry when the provider says "too many requests".
// (Several in-game companions and the hub's own characters used to ask at the same moment -> 429.)
const queues = new Map();
export const llmStats = { waited429: 0, failed429: 0, quotaRests: 0, skippedResting: 0 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function inTurn(key, job) {
  const prev = queues.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(job);
  queues.set(key, next.catch(() => {}));
  return next;
}

function b64url(input) {
  return Buffer.from(input).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function vertexToken(conn) {
  const keyFile = String(conn.keyFile || "").trim();
  if (!keyFile) throw new LlmError("Vertex 연결에 서비스 계정 키 파일 경로가 없어요.");
  const cached = tokenCache.get(keyFile);
  if (cached && cached.exp > Date.now() + 60_000) return cached;
  let sa;
  try { sa = JSON.parse(fs.readFileSync(keyFile, "utf8")); }
  catch (e) { throw new LlmError(`서비스 계정 키 파일을 읽지 못했어요: ${keyFile} (${e.code || e.message})`); }
  const now = Math.floor(Date.now() / 1000);
  const tokenUri = conn.tokenUri || sa.token_uri || "https://oauth2.googleapis.com/token";
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/cloud-platform", aud: tokenUri, iat: now, exp: now + 3600 }));
  const sig = b64url(crypto.createSign("RSA-SHA256").update(`${head}.${claim}`).sign(sa.private_key));
  const res = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${claim}.${sig}` }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new LlmError(`Google 로그인 실패 (${res.status}): ${data.error_description || data.error || "응답 없음"}`, res.status);
  const entry = { token: data.access_token, project: conn.project || sa.project_id, exp: Date.now() + (data.expires_in || 3600) * 1000 };
  tokenCache.set(keyFile, entry);
  return entry;
}

async function endpoint(conn) {
  if (conn.type === "vertex") {
    const { token, project } = await vertexToken(conn);
    const location = (conn.location || "global").trim();
    const host = location === "global" ? "aiplatform.googleapis.com" : `${location}-aiplatform.googleapis.com`;
    const base = conn.baseUrl?.trim() || `https://${host}/v1/projects/${project}/locations/${location}/endpoints/openapi`;
    const model = conn.model && !conn.model.includes("/") ? `google/${conn.model}` : conn.model;
    return { url: base.replace(/\/+$/, "") + "/chat/completions", headers: { Authorization: `Bearer ${token}` }, model };
  }
  const base = String(conn.baseUrl || "").trim().replace(/\/+$/, "");
  if (!base) throw new LlmError("연결에 주소(Base URL)가 없어요.");
  const headers = conn.apiKey ? { Authorization: `Bearer ${conn.apiKey}` } : {};
  return { url: base + "/chat/completions", headers, model: conn.model };
}

function hint(status) {
  if (status === 401 || status === 403) return " (API 키나 권한을 확인해 주세요.)";
  if (status === 404) return " (주소나 모델 이름을 확인해 주세요.)";
  if (status === 429) return " (요청 한도 초과: 잠시 뒤 다시 시도해 주세요.)";
  return "";
}

/**
 * One chat call. Returns { text, usage: {prompt, completion, cached}, raw }.
 * opts: { temperature, maxTokens, json, extraBody }
 */
export function chat(conn, messages, opts = {}) {
  if (!conn) return Promise.reject(new LlmError("LLM 연결이 선택되지 않았어요. 'AI 모델'에서 만들어 주세요."));
  const key = conn.id || conn.baseUrl || conn.keyFile || "default";
  // v0.22: a connection whose quota ran out is skipped at once (no queue, no waits) until its rest is over.
  const rest = opts.quotaRest === false ? 0 : restLeft(key);
  if (rest > 0) { llmStats.skippedResting++; return Promise.reject(restingError(key, rest)); }
  return inTurn(key, () => {
    opts.signal?.throwIfAborted();
    const left = opts.quotaRest === false ? 0 : restLeft(key);   // it may have started resting while this call waited in the queue
    if (left > 0) { llmStats.skippedResting++; throw restingError(key, left); }
    return chatNow(conn, messages, { ...opts, restKey: key });
  });
}

// 2026-11-21 run: the main connection answered "429 Resource exhausted" to all 27 calls; the hub waited 2.5 s + 6 s and
// asked again each time, so every turn lost ~30 s before the backup answered (and the other companions queued behind it).
// A quota answer ("exhausted", "quota") now goes to the backup at once and rests that connection: 2 min the first
// time (Vertex also says "exhausted" for a short burst), QUOTA_REST_MS when it is still exhausted right after a rest.
// A plain busy 429 ("too many requests") still waits and asks again.
export const QUOTA_REST_MS = Number(process.env.HUB_QUOTA_REST_MS) || 10 * 60_000;
export const QUOTA_FIRST_REST_MS = Number(process.env.HUB_QUOTA_FIRST_REST_MS) || 2 * 60_000;
const resting = new Map();          // connection key -> time the rest ends
const restEnded = new Map();        // connection key -> when its last rest ended (for the longer second rest)
export const QUOTA_RE = /exhaust|quota|billing|limit: 0|per day|daily/i;
export function restLeft(key) {
  const until = resting.get(key) || 0;
  if (until && until <= Date.now()) { resting.delete(key); restEnded.set(key, until); }
  return Math.max(0, until - Date.now());
}
export function restConnection(key, ms, why = "quota") {
  const again = Date.now() - (restEnded.get(key) || 0) < 15 * 60_000;
  const len = ms ?? (again ? QUOTA_REST_MS : QUOTA_FIRST_REST_MS);
  resting.set(key, Date.now() + len);
  restWhy.set(key, why);
  return len;
}
// v0.47.1 (12-05 17:09-17:15: the main connection answered "401 Invalid API key" to every call; each turn still tried it
// first, so every answer went main -> fail -> backup and took 6-50 s): a key / permission refusal (401 / 403) rests the
// connection 5 minutes (15 when it is refused again within 30 minutes) - the backups answer at once meanwhile.
const restWhy = new Map();
const authRestEnded = new Map();
export const AUTH_REST_STEPS = (process.env.HUB_AUTH_REST_STEPS || "300000,900000").split(",").map(Number);
function authRestMs(key) {
  const again = Date.now() - (authRestEnded.get(key) || 0) < 30 * 60_000;
  const ms = AUTH_REST_STEPS[again ? 1 : 0] ?? AUTH_REST_STEPS[0];
  authRestEnded.set(key, Date.now() + ms);
  return ms;
}
function restingError(key, left) {
  const mins = Math.ceil(left / 60_000);
  if (restWhy.get(key) === "auth") return new LlmError(`LLM 오류 401: 키가 거부돼서 쉬는 중 (${mins}분 남음)`, 401);
  return new LlmError(`LLM 오류 429: 한도 초과로 쉬는 중 (${mins}분 남음)`, 429);
}
/** v0.47.1: a saved key / connection change ends the key-refusal rests at once. */
export function clearAuthRests() { for (const [k, w] of restWhy) if (w === "auth") { resting.delete(k); restWhy.delete(k); } }
export function clearRests() { resting.clear(); restEnded.clear(); busyRestEnded.clear(); busyStreak.clear(); restWhy.clear(); authRestEnded.clear(); }
export function restingList() { return [...resting.keys()].filter((k) => restLeft(k) > 0).map((k) => ({ key: k, leftMs: restLeft(k) })); }

// v0.25: argon answered the hub "429 Resource exhausted" for two evenings. The 진단 button (2026-11-25 12:52) showed
// every request shape of the hub answering (the usual one in 11 s) and one plain shape refused at random: Vertex's
// "Resource exhausted. Please try again later" is its busy answer for a crowded model, not a used-up quota. The hub
// had taken it for "quota gone" and left argon alone for 2-10 minutes each time. Now: one quick retry (1.2 s), then
// the backup answers that turn and the connection rests only 1 minute (3 minutes if it is busy again within 10).
export const BUSY_RE = /resource exhausted[^]*try again later/i;
export const BUSY_RETRIES = Number(process.env.HUB_BUSY_RETRIES ?? 1);
export const BUSY_RETRY_MS = Number(process.env.HUB_BUSY_RETRY_MS) || 1200;
const busyRestEnded = new Map();
const busyStreak = new Map();       // v0.32: busy answers in a row (reset by any real answer)
// v0.32: 2026-11-27 00:10-01:26 argon was busy on every one of ~25 tries; each try after a 1-3 minute rest cost the
// player ~40 s (the proxy tries three locations before it gives up). Busy again and again -> the rest grows:
// 1, 3, 10, 20 minutes. One real answer starts it over.
export const BUSY_REST_STEPS = (process.env.HUB_BUSY_REST_STEPS || "60000,180000,600000,1200000").split(",").map(Number);
function busyRestMs(key) {
  const again = Date.now() - (busyRestEnded.get(key) || 0) < 10 * 60_000;
  const n = again ? (busyStreak.get(key) || 1) + 1 : 1;
  busyStreak.set(key, n);
  const ms = BUSY_REST_STEPS[Math.min(n, BUSY_REST_STEPS.length) - 1];
  busyRestEnded.set(key, Date.now() + ms);
  return ms;
}
export function busyStreakOf(key) { return busyStreak.get(key) || 0; }

async function chatNow(conn, messages, opts = {}) {
  const { url, headers, model } = await endpoint(conn);
  if (!model) throw new LlmError("연결에 모델 이름이 없어요.");
  const body = { model, messages, temperature: opts.temperature ?? 0.9, max_tokens: opts.maxTokens ?? 2000, ...(opts.extraBody || {}) };
  const effort = String(conn.reasoning || "").trim();
  let useEffort = Boolean(effort) && opts.noEffort !== true;
  const useStream = opts.stream === true;   // used by the 진단 button (SillyTavern streams)
  let effortIgnored = false;
  const send = async (withJson) => {
    opts.signal?.throwIfAborted();
    const payload = withJson ? { ...body, response_format: { type: "json_object" } } : { ...body };
    if (useEffort) payload.reasoning_effort = effort;
    if (useStream) { payload.stream = true; payload.stream_options = { include_usage: true }; }
    const ctl = new AbortController();
    const cancel = () => ctl.abort();
    opts.signal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 90_000);
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(payload), signal: ctl.signal });
      return { status: res.status, ok: res.ok, body: await res.text() };
    } catch (e) {
      throw new LlmError(e.name === "AbortError" ? "LLM 응답이 너무 오래 걸려서 중단했어요." : `LLM 서버에 연결하지 못했어요: ${e.cause?.code || e.message}`);
    } finally { clearTimeout(timer); opts.signal?.removeEventListener("abort", cancel); }
  };
  const waits = opts.busyWaits ?? (process.env.HUB_BUSY_WAITS ? process.env.HUB_BUSY_WAITS.split(",").map(Number) : [2500, 6000]);   // 429 / 503: wait and ask again
  const once = async () => {
    const wantJson = Boolean(opts.json) && conn.jsonMode !== false;
    let res = await send(wantJson);
    let readBody = null;   // body text already read (a 429 is read to see whether it is a quota answer)
    let busyTries = 0;
    for (const ms of waits) {
      if (res.status !== 429 && res.status !== 503) break;
      const t = res.body;
      const busyAnswer = BUSY_RE.test(t);
      // a real used-up quota: waiting a few seconds will not help
      if (res.status === 429 && opts.quotaRest !== false && QUOTA_RE.test(t) && !busyAnswer) { readBody = t; break; }
      // v0.25: Vertex busy ("Resource exhausted. Please try again later"): it often answers the very next try - once, quickly
      if (busyAnswer && opts.quotaRest !== false && busyTries >= BUSY_RETRIES) { readBody = t; break; }
      if (busyAnswer) busyTries++;
      llmStats.waited429++;
      await sleep(busyAnswer ? BUSY_RETRY_MS : ms);
      res = await send(wantJson);
    }
    if (res.status === 429) {
      llmStats.failed429++;
      if (readBody === null) readBody = res.body;
      if (opts.quotaRest !== false && opts.restKey) {
        if (BUSY_RE.test(readBody)) { restConnection(opts.restKey, busyRestMs(opts.restKey)); llmStats.busyRests = (llmStats.busyRests || 0) + 1; }
        else if (QUOTA_RE.test(readBody)) { restConnection(opts.restKey); llmStats.quotaRests++; }
      }
    }
    if (res.status === 400 && useEffort) { useEffort = false; effortIgnored = true; res = await send(wantJson); } // model without reasoning_effort
    if (res.status === 400 && wantJson) res = await send(false); // provider without JSON mode
    const textBody = readBody !== null ? readBody : res.body;
    let data = {};
    try { data = JSON.parse(textBody); } catch {}
    if (res.ok && useStream && !data.choices) data = fromSse(textBody);
    if (!res.ok) {
      const msg = data?.error?.message || data?.[0]?.error?.message || textBody.slice(0, 300);
      if ((res.status === 401 || res.status === 403) && opts.quotaRest !== false && opts.restKey) { restConnection(opts.restKey, authRestMs(opts.restKey), "auth"); llmStats.authRests = (llmStats.authRests || 0) + 1; }
      throw new LlmError(`LLM 오류 ${res.status}: ${msg}${hint(res.status)}`, res.status);
    }
    const choice = data?.choices?.[0] || {};
    const content = choice.message?.content;
    const text = Array.isArray(content) ? content.map((p) => p?.text || "").join("") : String(content ?? "");
    // v0.36: a proxy that answers 200 with its upstream error as the "answer" (2026-11-28 16:40-16:44: the Cloud Run /
    // worker proxy wrote "[upstream 429] tried=… { "error": { "code": 429, "message": "Resource exhausted …" } }"; the hub
    // passed it on as the reply, the group answer came out empty and three player lines got no answer at all).
    const pe = proxyError(text) || (!data.choices && proxyError(textBody));
    if (pe) {
      if (pe.status === 429 && opts.quotaRest !== false && opts.restKey) {
        if (BUSY_RE.test(pe.message)) { restConnection(opts.restKey, busyRestMs(opts.restKey)); llmStats.busyRests = (llmStats.busyRests || 0) + 1; }
        else if (QUOTA_RE.test(pe.message)) { restConnection(opts.restKey); llmStats.quotaRests++; }
      }
      llmStats.proxyErrors = (llmStats.proxyErrors || 0) + 1;
      throw new LlmError(`LLM 오류 ${pe.status}: ${pe.message}${hint(pe.status)}`, pe.status);
    }
    const u = data.usage || {};
    // v0.42.2: where the cached share comes from. OpenAI-style prompt_tokens_details.cached_tokens (Gemini's OpenAI
    // endpoint maps cachedContentTokenCount there), DeepSeek's prompt_cache_hit_tokens, or a proxy that passes Gemini's
    // own usageMetadata through. cachedField = the answer said anything about caching at all (a proxy that drops the
    // field shows 0 % although the discount may have been given).
    const um = data.usageMetadata || u.usageMetadata || {};
    // v0.42.3: 12-04 the Vertex proxy's answers carried usage fields [prompt_tokens, completion_tokens, ...,
    // extra_properties] and no prompt_tokens_details: look one or two levels into anything else for a cached count
    const deep = (o, d = 0) => { if (!o || typeof o !== "object" || d > 3) return undefined; for (const [k, v] of Object.entries(o)) { if (/^(cached_tokens|cachedContentTokenCount|cached_content_token_count|cache_read_input_tokens)$/.test(k) && Number.isFinite(Number(v))) return Number(v); const r = deep(v, d + 1); if (r !== undefined) return r; } return undefined; };
    const cachedRaw = u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens ?? u.cached_tokens ?? u.cachedContentTokenCount ?? um.cachedContentTokenCount ?? deep(u);
    return {
      text,
      raw: data,
      finishReason: choice.finish_reason || "",
      usage: {
        prompt: u.prompt_tokens || um.promptTokenCount || 0,
        completion: u.completion_tokens || um.candidatesTokenCount || 0,
        cached: Number(cachedRaw) || 0,
        cachedField: cachedRaw !== undefined && cachedRaw !== null,
        usageKeys: Object.keys(u).concat(Object.keys(u.prompt_tokens_details || {}).map((k) => `prompt_tokens_details.${k}`), ...Object.entries(u).filter(([, v]) => v && typeof v === "object" && !Array.isArray(v)).map(([k, v]) => Object.keys(v).map((x) => `${k}.${x}`))).slice(0, 30),
        reasoning: u.completion_tokens_details?.reasoning_tokens || 0,
      },
      via: { conn: String(conn.name || conn.id || "?"), model },
    };
  };
  let r = await once();
  // "Thinking" models (Gemini 2.5+, o-series, DeepSeek R1 ...) spend part of max_tokens on hidden reasoning.
  // If that used up the budget, the visible answer is empty: ask once more with a bigger budget.
  const retryMax = Math.max(0, Number(opts.retryMaxTokens ?? 8000) || 0);
  if (!r.text.trim() && opts.retryEmpty !== false && retryMax > body.max_tokens) {
    const first = r.usage;
    body.max_tokens = Math.min(retryMax, Math.max(4000, body.max_tokens * 4));
    r = await once();
    r.usage.prompt += first.prompt; r.usage.completion += first.completion; r.usage.cached += first.cached; r.usage.reasoning += first.reasoning; r.usage.cachedField = r.usage.cachedField || first.cachedField;
    r.retriedBigger = body.max_tokens;
  }
  if (!r.text.trim()) {
    const why = r.finishReason === "length" || r.usage.reasoning
      ? `모델이 답하기 전 '생각'에 토큰을 다 써서 빈 답이 왔어요 (최대 ${body.max_tokens} 토큰). 전역 설정의 '답변 길이와 재시도'에 있는 '답변 최대 길이'을 늘리거나, 'AI 모델'에서 이 연결의 '생각 정도'를 낮춰 보세요.`
      : `모델이 빈 답을 보냈어요 (종료 이유: ${r.finishReason || "알 수 없음"}). 안전 필터에 걸렸거나 모델 이름이 맞지 않을 수 있어요.`;
    throw new LlmError(why);
  }
  r.effortIgnored = effortIgnored;
  if (opts.restKey) busyStreak.delete(opts.restKey);   // a real answer: the next busy rest starts short again
  return r;
}

/**
 * v0.36: an upstream error a proxy handed back as if it were the model's answer: "[upstream 429] …", or the answer is
 * nothing but an error object ({"error":{"code":429,…}}). Returns {status, message} or null. A real answer that only
 * mentions an error somewhere in its text is not one (it must start with it).
 */
export function proxyError(text) {
  const t = String(text || "").trim();
  if (!t || t.length > 4000) return null;
  let m = /^\[upstream (\d{3})\]/i.exec(t);
  let status = m ? Number(m[1]) : 0;
  let obj = null;
  const brace = t.indexOf("{");
  if (brace >= 0 && (m || brace === 0)) { try { obj = JSON.parse(t.slice(brace)); } catch { obj = null; } }
  const err = obj && typeof obj === "object" ? (Array.isArray(obj) ? obj[0]?.error : obj.error) : null;
  if (!m && !(err && typeof err === "object" && (err.code || err.status || err.message) && Object.keys(obj).length <= 2)) return null;
  if (!status) status = Number(err?.code) || (/RESOURCE_EXHAUSTED/i.test(String(err?.status)) ? 429 : 502);
  if (!(status >= 400 && status < 600)) status = 502;
  const message = String(err?.message || t.replace(/^\[upstream \d{3}\]\s*/i, "")).slice(0, 300);
  return { status, message };
}

/** v0.25: a streamed (SSE) chat answer put back together as one ordinary answer. */
export function fromSse(text) {
  let content = "", finish = "", usage = null;
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = /^data:\s*(.*)$/.exec(line.trim());
    if (!m || m[1] === "[DONE]") continue;
    let ev;
    try { ev = JSON.parse(m[1]); } catch { continue; }
    const ch = ev.choices?.[0];
    const d = ch?.delta?.content ?? ch?.message?.content;
    if (typeof d === "string") content += d;
    else if (Array.isArray(d)) content += d.map((p) => p?.text || "").join("");
    if (ch?.finish_reason) finish = ch.finish_reason;
    if (ev.usage) usage = ev.usage;
  }
  return { choices: [{ message: { role: "assistant", content }, finish_reason: finish }], usage: usage || {} };
}

/** Pull the first JSON object out of a model reply (handles code fences and stray text). */
export function extractJson(text) {
  const s = String(text || "");
  const start = s.indexOf("{");
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      try { return JSON.parse(s.slice(start, i + 1)); } catch { return null; }
    }
  }
  return null;
}

/** Model names a connection offers (for the model picker). */
export async function listModels(conn) {
  if (!conn) throw new LlmError("연결을 찾지 못했어요.");
  let url, headers = {}, vertex = conn.type === "vertex";
  if (vertex) {
    const { token, project } = await vertexToken(conn);
    url = `https://aiplatform.googleapis.com/v1beta1/publishers/google/models?pageSize=200&listAllVersions=false`;
    headers = { Authorization: `Bearer ${token}`, "x-goog-user-project": project };
    if (conn.modelsUrl) url = conn.modelsUrl;
  } else {
    const base = String(conn.baseUrl || "").trim().replace(/\/+$/, "");
    if (!base) throw new LlmError("연결에 주소(Base URL)가 없어요.");
    url = base + "/models";
    if (conn.apiKey) headers.Authorization = `Bearer ${conn.apiKey}`;
  }
  let res;
  try { res = await fetch(url, { headers: { Accept: "application/json", ...headers } }); }
  catch (e) { throw new LlmError(`모델 목록을 가져오지 못했어요: ${e.cause?.code || e.message}`); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new LlmError(`모델 목록 오류 ${res.status}: ${data?.error?.message || ""}${hint(res.status)}`, res.status);
  const ids = [];
  for (const row of data.data || data.models || data.publisherModels || []) {
    let id = typeof row === "string" ? row : row.id || row.name || "";
    if (vertex) id = id.replace(/^publishers\/google\/models\//, "google/");
    else id = id.replace(/^models\//, "");
    if (id) ids.push(id);
  }
  return [...new Set(ids)].sort();
}

/**
 * v0.25: ask one connection in the shapes the hub uses, one after another (no waits, no rests):
 * short / real size (about 24,000 characters, like a companion's turn), with / without JSON mode and 생각 정도.
 * [{ label, ok, status, ms, text | error }]
 */
export async function diagnoseConnection(conn, limits = {}, { gapMs = 1500 } = {}) {
  const longRules = Array.from({ length: 60 }, (_, i) => `Rule ${i + 1}: you are a Minecraft companion; keep jobs going, answer the player in one or two short lines, never invent coordinates, use only the listed commands (mine, get, follow, goto, attack, give, smelt, deposit, withdraw, build, flatten, dig_stairs), and report honestly what you can see in your status. Inventory, nearby blocks and the last messages follow in the user turn.`).join("\n");
  const longUser = JSON.stringify({ userMessage: "User Message: [Ari]: 다들 뭐해? 철 좀 캐러 가자", worldStatus: "Overworld, day, plains near a river; " .repeat(120), agentStatus: "health 20, food 20, inventory: iron_pickaxe, cobblestone x40, oak_log x12, bread x5; " .repeat(40) });
  const short = [{ role: "user", content: 'Answer with JSON only: {"message":"<say hello in five words>"}' }];
  const long = [{ role: "system", content: longRules }, { role: "user", content: longUser + '\nAnswer with JSON only: {"reason":"...","command":"...","message":"..."}' }];
  const hasEffort = Boolean(String(conn.reasoning || "").trim());
  const variants = [
    { label: "짧은 질문 (JSON 모드 없이)", messages: short, json: false },
    { label: "짧은 질문 + JSON 모드", messages: short, json: true },
    { label: `실제 크기 (${(longRules.length + longUser.length).toLocaleString()}자) + JSON 모드${hasEffort ? ` + 생각 정도 ${conn.reasoning}` : ""} = 허브 평소 요청`, messages: long, json: true },
    ...(hasEffort ? [{ label: "실제 크기 + JSON 모드, 생각 정도 안 보냄", messages: long, json: true, noEffort: true }] : []),
    { label: "실제 크기, JSON 모드 없이", messages: long, json: false, noEffort: hasEffort ? false : undefined },
    { label: "실제 크기 + JSON 모드, 스트리밍으로 받기", messages: long, json: true, stream: true },
    { label: "실제 크기, JSON 모드 없이 + 스트리밍", messages: long, json: false, stream: true },
  ];
  const out = [];
  for (const [i, v] of variants.entries()) {
    if (i) await sleep(gapMs);
    const started = Date.now();
    try {
      const r = await chatNow(conn, v.messages, { ...limits, temperature: 0.4, maxTokens: 2000, json: v.json, noEffort: v.noEffort, stream: v.stream, quotaRest: false, busyWaits: [], timeoutMs: 90_000 });
      out.push({ label: v.label, ok: true, status: 200, ms: Date.now() - started, text: r.text.trim().slice(0, 120), prompt: r.usage.prompt });
    } catch (e) {
      out.push({ label: v.label, ok: false, status: e.status || 0, ms: Date.now() - started, error: String(e.message).slice(0, 240) });
    }
  }
  return out;
}

