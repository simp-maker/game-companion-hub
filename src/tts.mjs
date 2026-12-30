// TTS router. Providers:
//   "elevenlabs" : ElevenLabs directly
//   "openai"     : any OpenAI-format /audio/speech address (Vertex audio proxy, GPT-SoVITS wrappers, ...)
//   "fish"       : Fish Audio (api.fish.audio /v1/tts, model header s2.1-pro / s2-pro / drama-3 …, reference_id = voice), cloning
//   "inworld"    : Inworld (api.inworld.ai /tts/v1/voice, Basic key, inworld-tts-2 / inworld-tts-2-flash), cloning
//   "browser"    : free - the hub page reads the line with the browser's own voices (Edge: Microsoft "Natural" voices); no file

export const TTS_PRESETS = [
  { key: "elevenlabs", label: "ElevenLabs 직접", type: "elevenlabs", model: "eleven_flash_v2_5" },
  { key: "browser", label: "브라우저 음성 (무료 · 허브 화면을 연 브라우저가 읽어 줌)", type: "browser" },
  { key: "gemini", label: "Google AI Studio (Gemini TTS)", type: "gemini", model: "gemini-3.8-flash-tts" },
  { key: "fish", label: "Fish Audio (목소리 복제 · 영어 100만 자 $15)", type: "fish", model: "s2.1-pro" },
  { key: "inworld", label: "Inworld (목소리 복제 무료 · TTS-2 Flash)", type: "inworld", model: "inworld-tts-2-flash" },
  { key: "openai", label: "OpenAI 형식 음성 주소 (Vertex 음성 프록시, 로컬 TTS 등)", type: "openai", baseUrl: "", model: "" },
];

export class TtsError extends Error {}

/** v0.146.0: an error worth another try (no connection, no answer, 408 / 429 / 5xx, no sound in the answer); see voicepool.mjs. */
function again(message, res = null) {
  const e = new TtsError(message);
  if (res) {
    e.status = res.status;
    const s = Number(res.headers?.get?.("retry-after"));
    if (s > 0) e.retryAfterMs = s * 1000;
  }
  e.retry = !res || res.ok || res.status === 408 || res.status === 429 || res.status >= 500;
  return e;
}
const noAnswer = (e, what) => again(e.name === "AbortError" || e.name === "TimeoutError" ? `${what}: 응답이 너무 오래 걸려요.` : `${what}에 연결하지 못했어요: ${e.cause?.code || e.message}`);

/** Does this voice connection act on [laughs]-style cues? (ElevenLabs v3/v4 do; others read them aloud.) */
export function supportsAudioTags(provider) {
  if (!provider) return false;
  if (typeof provider.audioTags === "boolean") return provider.audioTags;
  if (provider.type === "fish") return !/^s1$/i.test(String(provider.model || "s2.1-pro"));   // S2 / Drama read [whisper], [laugh] … as directions
  if (provider.type === "inworld") return true;                                                // TTS-2 reads [laughing], [sigh] … as directions
  return provider.type === "elevenlabs" && /v3|v4/i.test(String(provider.model || ""));
}

export function stripAudioTags(text) {
  return String(text || "").replace(/\[[^\]\n]{1,30}\]/g, " ").replace(/\s+/g, " ").trim();
}

export function audioKind(buf, contentType = "") {
  const b = buf.subarray(0, 12);
  const ascii = b.toString("latin1");
  if (ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WAVE") return { ext: "wav", mime: "audio/wav" };
  if (ascii.startsWith("OggS")) return { ext: "ogg", mime: "audio/ogg" };
  if (ascii.startsWith("fLaC")) return { ext: "flac", mime: "audio/flac" };
  if (ascii.startsWith("ID3") || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return { ext: "mp3", mime: "audio/mpeg" };
  if (ascii.slice(4, 8) === "ftyp") return { ext: "m4a", mime: "audio/mp4" };
  if (/wav/.test(contentType)) return { ext: "wav", mime: "audio/wav" };
  if (/ogg|opus/.test(contentType)) return { ext: "ogg", mime: "audio/ogg" };
  return { ext: "mp3", mime: "audio/mpeg" };
}

export function basicAuth(user, pass) {
  return user || pass ? { Authorization: "Basic " + Buffer.from(`${user || ""}:${pass || ""}`).toString("base64") } : {};
}

async function post(url, headers, body, what, timeoutMs) {
  const start = Date.now(), timing = {};
  let res, buf, received;
  try {
    res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    received = Date.now();
    timing.headersMs = received - start;
    buf = Buffer.from(await res.arrayBuffer());   // the sound itself can get stuck too
  } catch (e) {
    const err = noAnswer(e, what);
    err.timedOut = e.name === "AbortError" || e.name === "TimeoutError";
    err.voiceTiming = timing;
    throw err;
  } finally { if (received != null) timing.bodyMs = Date.now() - received; }
  const type = res.headers.get("content-type") || "";
  if (!res.ok || /json|text\/html/.test(type)) {
    let msg = buf.toString("utf8").slice(0, 300);
    try { const j = JSON.parse(buf.toString("utf8")); msg = j.error?.message || j.detail?.message || j.message || j.error || msg; } catch {}
    throw Object.assign(again(`${what} 오류 ${res.status}: ${typeof msg === "string" ? msg : JSON.stringify(msg)}`, res), {voiceTiming: timing});
  }
  if (buf.length < 64) throw Object.assign(again(`${what}: 음성이 비어 있어요.`), {voiceTiming: timing});
  return { buffer: buf, ...audioKind(buf, type), ...(what==="Fish Audio" ? {voiceTiming:timing} : {}) };
}

/** req: { text, voice, timeoutMs? } -> { buffer, ext, mime } */
export async function speak(provider, req, config) {
  if (!provider) throw new TtsError("TTS 연결이 없어요. 'AI 모델'에서 만들어 주세요.");
  if (provider.type === "browser") throw new TtsError("브라우저 음성은 허브 화면에서 바로 읽어서 파일을 만들지 않아요.");
  const text = String(req.text || "").slice(0, 4000);
  const timeoutMs = Math.max(1, Math.round(Number(req.timeoutMs) || 120_000)), signal = () => AbortSignal.timeout(timeoutMs);
  if (provider.type === "elevenlabs") {
    const voice = req.voice || provider.voice;
    if (!voice) throw new TtsError("ElevenLabs 목소리 ID가 없어요 (캐릭터의 목소리 칸).");
    const base = String(provider.baseUrl || "https://api.elevenlabs.io").replace(/\/+$/, "");
    return post(`${base}/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`, { "xi-api-key": provider.apiKey || "" }, { text, model_id: provider.model || "eleven_flash_v2_5" }, "ElevenLabs", timeoutMs);
  }
  if (provider.type === "openai") {
    const base = String(provider.baseUrl || "").replace(/\/+$/, "");
    if (!base) throw new TtsError("음성 연결에 주소가 없어요.");
    const headers = provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {};
    return post(base + "/audio/speech", headers, { model: provider.model || "tts-1", input: text, voice: req.voice || provider.voice || "alloy", response_format: "mp3" }, "음성 서버", timeoutMs);
  }
  if (provider.type === "gemini") {
    if (!provider.apiKey) throw new TtsError("AI Studio API 키가 없어요.");
    const base = String(provider.baseUrl || "https://generativelanguage.googleapis.com").replace(/\/+$/, "");
    const model = String(provider.model || "gemini-3.8-flash-tts").replace(/^models\//, "");
    const style = String(provider.style || "").trim();
    const payload = {
      contents: [{ parts: [{ text: style ? `${style}: ${text}` : text }] }],
      generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: req.voice || provider.voice || "Kore" } } } },
    };
    let res;
    try { res = await fetch(`${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`, { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": provider.apiKey }, body: JSON.stringify(payload), signal: signal() }); }
    catch (e) { throw noAnswer(e, "Google AI Studio"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw again(`Google AI Studio TTS 오류 ${res.status}: ${data?.error?.message || ""}`, res);
    const part = (data.candidates?.[0]?.content?.parts || []).find((x) => x.inlineData?.data);
    if (!part) throw again(`Google AI Studio가 음성을 주지 않았어요 (${data.candidates?.[0]?.finishReason || data.promptFeedback?.blockReason || "이유 모름"}).`);
    const raw = Buffer.from(part.inlineData.data, "base64");
    const mime = String(part.inlineData.mimeType || "");
    if (!/L16|pcm/i.test(mime)) return { buffer: raw, ...audioKind(raw, mime) };
    return { buffer: pcmToWav(raw, Number(/rate=(\d+)/.exec(mime)?.[1]) || 24000), ext: "wav", mime: "audio/wav" };
  }
  if (provider.type === "fish") {
    if (!provider.apiKey) throw new TtsError("Fish Audio API 키가 없어요.");
    const base = String(provider.baseUrl || "https://api.fish.audio").replace(/\/+$/, "");
    const body = { text, format: "mp3", mp3_bitrate: 128, latency: provider.latency || "balanced" };
    const voice = req.voice || provider.voice;
    if (voice) body.reference_id = voice;
    if (Number(provider.speed) && Number(provider.speed) !== 1) body.prosody = { speed: Number(provider.speed) };
    if (provider.language) body.language = provider.language;
    return post(`${base}/v1/tts`, { Authorization: `Bearer ${provider.apiKey}`, model: provider.model || "s2.1-pro" }, body, "Fish Audio", timeoutMs);
  }
  if (provider.type === "inworld") {
    if (!provider.apiKey) throw new TtsError("Inworld API 키가 없어요 (Portal의 Base64 키).");
    const voice = req.voice || provider.voice;
    if (!voice) throw new TtsError("Inworld 목소리 ID가 없어요 (캐릭터의 목소리 칸 · 예: Ashley).");
    const base = String(provider.baseUrl || "https://api.inworld.ai").replace(/\/+$/, "");
    const audio = { audio_encoding: "MP3", sample_rate_hertz: 48000 };
    if (Number(provider.speed) && Number(provider.speed) !== 1) audio.speaking_rate = Number(provider.speed);
    let res;
    try { res = await fetch(`${base}/tts/v1/voice`, { method: "POST", headers: { "Content-Type": "application/json", ...inworldAuth(provider) }, body: JSON.stringify({ text: text.slice(0, 2000), voice_id: voice, model_id: provider.model || "inworld-tts-2-flash", audio_config: audio }), signal: signal() }); }
    catch (e) { throw noAnswer(e, "Inworld"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw again(`Inworld 오류 ${res.status}: ${data?.message || data?.error?.message || ""}`, res);
    const b64 = data.audioContent || data.result?.audioContent;
    if (!b64) throw again("Inworld가 음성을 주지 않았어요.");
    const raw = Buffer.from(b64, "base64");
    return { buffer: raw, ...audioKind(raw, "audio/mpeg") };
  }
  throw new TtsError(`알 수 없는 TTS 종류: ${provider.type}`);
}

/** Inworld keys are the Base64 credential from the Portal; a pasted "Basic …" works too. */
function inworldAuth(provider) {
  const k = String(provider.apiKey || "").trim().replace(/^Basic\s+/i, "");
  return { Authorization: `Basic ${k}` };
}


export const GEMINI_VOICES = ["Zephyr", "Puck", "Charon", "Kore", "Fenrir", "Leda", "Orus", "Aoede", "Callirrhoe", "Autonoe", "Enceladus", "Iapetus", "Umbriel", "Algieba", "Despina", "Erinome", "Algenib", "Rasalgethi", "Laomedeia", "Achernar", "Alnilam", "Schedar", "Gacrux", "Pulcherrima", "Achird", "Zubenelgenubi", "Vindemiatrix", "Sadachbia", "Sadaltager", "Sulafat"];

/** Raw 16-bit mono PCM -> WAV file bytes. */
export function pcmToWav(pcm, rate = 24000) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

async function elevenVoices(provider) {
  const base = String(provider.baseUrl || "https://api.elevenlabs.io").replace(/\/+$/, "");
  const headers = { Accept: "application/json", "xi-api-key": provider.apiKey || "" };
  let lastError = "";
  for (const url of [`${base}/v2/voices?page_size=100`, `${base}/v1/voices`]) {
    let res;
    try { res = await fetch(url, { headers }); }
    catch (e) { lastError = `연결 실패 (${e.cause?.code || e.message})`; continue; }
    const data = await res.json().catch(() => null);
    if (res.ok && data) {
      return (data.voices || []).map((v) => ({ id: String(v.voice_id || ""), name: String(v.name || v.voice_id) + (v.category ? ` · ${v.category}` : "") })).filter((v) => v.id);
    }
    const detail = data?.detail || {};
    const msg = typeof detail === "string" ? detail : detail.message || "";
    if (detail.status === "missing_permissions" || /permission/i.test(msg)) lastError = "이 API 키에 '목소리 읽기(voices_read)' 권한이 없어요. ElevenLabs 사이트의 API Keys에서 이 키의 Voices 권한을 Read로 켜거나, 목소리 ID를 직접 적어 주세요.";
    else lastError = `ElevenLabs 응답 ${res.status}: ${msg || "알 수 없는 오류"}`;
  }
  throw new TtsError("목소리 목록을 가져오지 못했어요. " + lastError);
}

/** Voices a TTS connection offers -> [{id, name}]. */
export async function listVoices(provider, config) {
  if (!provider) throw new TtsError("음성 연결을 찾지 못했어요.");
  let url, headers = {};
  if (provider.type === "browser") {
    return [];   // the browser knows its own voices (speechSynthesis.getVoices) - the page fills the list
  } else if (provider.type === "gemini") {
    return GEMINI_VOICES.map((v) => ({ id: v, name: v }));
  } else if (provider.type === "elevenlabs") {
    return elevenVoices(provider);
  } else if (provider.type === "fish") {
    if (!provider.apiKey) throw new TtsError("Fish Audio API 키가 없어요.");
    url = String(provider.baseUrl || "https://api.fish.audio").replace(/\/+$/, "") + "/model?self=true&page_size=100";
    headers.Authorization = `Bearer ${provider.apiKey}`;
  } else if (provider.type === "inworld") {
    if (!provider.apiKey) throw new TtsError("Inworld API 키가 없어요.");
    url = String(provider.baseUrl || "https://api.inworld.ai").replace(/\/+$/, "") + "/tts/v1/voices";
    headers = inworldAuth(provider);
  } else {
    const base = String(provider.baseUrl || "").replace(/\/+$/, "");
    if (!base) throw new TtsError("음성 연결에 주소가 없어요.");
    url = base + "/audio/voices";
    if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey}`;
  }
  let res;
  try { res = await fetch(url, { headers: { Accept: "application/json", ...headers } }); }
  catch (e) { throw new TtsError(`목소리 목록을 가져오지 못했어요: ${e.cause?.code || e.message}`); }
  if (res.status === 404) throw new TtsError("이 음성 서버는 목소리 목록을 알려 주지 않아요. 목소리 ID를 직접 적어 주세요.");
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new TtsError(`목소리 목록 오류 ${res.status}`);
  const rows = Array.isArray(data) ? data : data.voices || data.data || data.items || [];
  return rows.map((v) => typeof v === "string" ? { id: v, name: v } : {
    id: String(v.voice_id || v._id || v.id || v.voiceId || v.voice || v.name || ""),
    name: String(v.name || v.title || v.displayName || v.label || v.voice_id || v.voiceId || v.id || "") + (v.category ? ` · ${v.category}` : v.labels?.gender ? ` · ${v.labels.gender}` : Array.isArray(v.languages) && v.languages.length ? ` · ${v.languages.slice(0, 2).join("/")}` : ""),
  }).filter((v) => v.id);
}
