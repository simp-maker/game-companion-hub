"use strict";
// Game Companion Hub - web UI (plain JavaScript, no build step).
const $ = (sel, root = document) => root.querySelector(sel);
const main = $("#main");
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const rid = (p) => p + "_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

let S = null;            // server state
let tab = "play";
let soundOn = localStorage.getItem("hub-sound") !== "off";
let notices = [];
let logView = null;      // { list, open }
let selSec = "acting";   // selected prompt section
const lists = {};        // fetched model / voice lists

async function api(method, url, body, signal) {
  const res = await fetch(url, { method, signal, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const type = res.headers.get("content-type") || "";
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  return type.includes("json") ? res.json() : res.blob();
}

function toast(text, kind = "") {
  const el = document.createElement("div");
  el.className = "toast " + kind;
  el.textContent = text;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), kind === "error" ? 8000 : 3500);
}

// ---------- questions (v0.94.4: our own dialogs instead of the browser's prompt / confirm) ----------
function askDialog({ title, text = "", input = null, placeholder = "", ok = "확인", danger = false }) {
  return new Promise((resolve) => {
    const d = document.createElement("dialog");
    d.className = "ask";
    d.setAttribute("aria-label", title);
    d.innerHTML = `<form><h2>${esc(title)}</h2>${text ? `<p>${esc(text)}</p>` : ""}${input !== null ? `<input type="text" id="askInput" value="${esc(input)}" placeholder="${esc(placeholder)}" autocomplete="off" aria-label="${esc(title)}">` : ""}
      <div class="row"><button type="button" class="btn" id="askCancel">취소</button><button class="btn primary${danger ? " danger" : ""}" id="askOk">${esc(ok)}</button></div></form>`;
    let answer = null;
    $("form", d).onsubmit = (e) => { e.preventDefault(); answer = input !== null ? $("#askInput", d).value.trim() : true; d.close(); };
    $("#askCancel", d).onclick = () => d.close();
    d.onclick = (e) => { if (e.target === d) d.close(); };
    d.onclose = () => { d.remove(); resolve(answer); };
    document.body.append(d);
    d.showModal();
    const box = $("#askInput", d);
    if (box) { box.focus(); box.select(); } else $(danger ? "#askCancel" : "#askOk", d).focus();
  });
}
/** A yes / no question. The first sentence is the title, the rest goes under it. */
async function askOk(message) {
  const k = message.indexOf("?"), rest = k < 0 ? "" : message.slice(k + 1).trim().replace(/^\(([\s\S]*)\)$/, "$1");
  const title = k < 0 ? message : message.slice(0, k + 1);
  const danger = /지울까요|버리고/.test(title);
  const ok = /지울까요/.test(title) ? "지우기" : /버리고/.test(title) ? "버리기" : /적용할까요/.test(title) ? "적용" : /녹음할까요/.test(title) ? "녹음" : "확인";
  return Boolean(await askDialog({ title, text: rest, ok, danger }));
}
/** Asks for one line of text; "" when cancelled. "이름 (예: …)" becomes a title with an example in the box. */
async function askText(message, value = "") {
  const m = /^(.*?)\s*\((예: .*)\)$/.exec(message), [head, ...more] = (m ? m[1] : message).split("\n");
  return (await askDialog({ title: head, text: more.join("\n"), input: value, placeholder: m ? m[2] : "", ok: "완료" })) || "";
}

// ---------- saving (automatic, shortly after a change) ----------
const dirty = new Set();
const newer = (st) => S.status?.n > st?.n ? S.status : st;   // v0.97.0: an answer can arrive after a later live update
let saveTimer = null;
function markDirty(root) {
  dirty.add(root);
  $("#saveState").textContent = "저장 중…";
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 600);
}
async function save() {
  const roots = [...dirty], notes={world:S.config.world,text:S.worldMemory}; dirty.clear();
  if (roots.includes("worldMemory")) { savingNotes++; memoryRequest++; }
  try {
    if (roots.includes("config")) {
      const r = await api("PUT", "/api/config", S.config);
      const was = JSON.stringify(S.bridge?.mod?.linked), instWas = S.bridge?.chat?.instance || "";
      S.bridge = r.bridge;
      if (r.status) S.status = newer(r.status);
      // v0.47.4: another game to read -> the script card, the packs card and the catalog show that game
      const instNow = r.bridge?.chat?.instance || "";
      if (instNow !== instWas) {
        lists.instances = null; lists.modSettings = null; lists.patchUpdates = []; lists.scriptUpdates = [];
        S.logs = r.logs || S.logs; renderNav();
        if (tab === "game") render();
        if ($("#scriptAlert")) $("#scriptAlert").innerHTML = stripHtml();
        refreshScripts().catch(() => {});
      }
      else if (tab === "game" && was !== JSON.stringify(r.bridge?.mod?.linked) && !/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || "") ) render();
      else if (tab === "game" && document.activeElement?.type === "checkbox") render();
    }
    if (roots.includes("characters")) await api("PUT", "/api/characters", { characters: S.characters });
    if (roots.includes("worldMemory")) await api("PUT", "/api/world-memory", notes);
    if (roots.includes("worldInfo")) { const r = await api("PUT", "/api/world-info", { sets: S.worldInfo }); S.activeWorldInfo = r.activeWorldInfo; }
    $("#saveState").textContent = "저장됨";
  } catch (e) {
    $("#saveState").textContent = "저장 실패";
    toast("저장하지 못했어요: " + e.message, "error");
  } finally { if (roots.includes("worldMemory")) savingNotes--; }
}
const getPath = (path) => path.split(".").reduce((o, k) => (o == null ? o : o[k]), S);
function setPath(path, value) {
  const keys = path.split(".");
  const last = keys.pop();
  const target = keys.reduce((o, k) => o[k], S);
  target[last] = value;
}
document.addEventListener("input", (e) => {
  if (e.target.id === "volume") {
    S.config.tts.volume = Number(e.target.value);
    const out = $("#volumeOut"); if (out) out.textContent = `${S.config.tts.volume}%`;
    player.volume = Math.max(0, Math.min(1, (S.config.tts.volume / 100) * playingOwn));
    markDirty("config");
    return;
  }
  if (e.target.dataset.listq) { const k = e.target.dataset.listq; listPref.q[k] = e.target.value; const box = $(k === "conn" ? "#connList" : "#ttsList"); if (box) box.innerHTML = listInner(k); return; }
  if (e.target.id === "wizCharName") wiz.char.name = e.target.value;
  if (e.target.id === "wizCharSheet") wiz.char.sheet = e.target.value;
  if (e.target.id === "wizCharBody") wiz.char.body = e.target.checked;
  const el = e.target.closest("[data-bind]");
  if (!el) return;
  let v = el.type === "checkbox" ? el.checked : el.value;
  if (el.dataset.kind === "num") v = el.value === "" ? 0 : Number(el.value);
  if (el.dataset.kind === "lines") v = el.value.split("\n").map((s) => s.trim()).filter(Boolean);
  setPath(el.dataset.bind, v);
  if (/\.(idle|talk)Minutes$/.test(el.dataset.bind)) {   // v0.128.1: chosen, so it also holds while the screen is shared (engine.quietShared)
    const flag = el.dataset.bind.replace(/Minutes$/, "Picked");
    if (!getPath(flag)) { setPath(flag, true); if (el.matches("select")) el.dataset.rerender = "1"; }
  }
  markDirty(el.dataset.bind.split(".")[0]);
  if (el.dataset.count) $(el.dataset.count).textContent = countLabel(el.value);
  if (/^characters\.\d+\.name$/.test(el.dataset.bind)) {
    const c = S.characters[Number(el.dataset.bind.split(".")[1])];
    const card = c && document.querySelector(`[data-charopen="${CSS.escape(c.id)}"] .ccard-name`);
    if (card) card.textContent = el.value;
  }
  if (/^characters\.\d+\.sheet$/.test(el.dataset.bind)) {
    const c = S.characters[Number(el.dataset.bind.split(".")[1])];
    const prev = c && document.querySelector(`[data-charopen="${CSS.escape(c.id)}"] .ccard-sheet`);
    if (prev) prev.textContent = plain(el.value, 260);
  }
  if (/^config\.(userName|persona|language)$/.test(el.dataset.bind) && S.config.personaPreset && S.config.personas?.[S.config.personaPreset]) {
    // the persona in use keeps its saved copy up to date
    S.config.personas[S.config.personaPreset] = { userName: S.config.userName, persona: S.config.persona, language: S.config.language };
  }
  if (el.dataset.rerender) render();
});

const field = (label, path, opts = {}) => {
  const v = getPath(path);
  const attrs = `data-bind="${path}" ${opts.kind ? `data-kind="${opts.kind}"` : ""} ${opts.rerender ? 'data-rerender="1"' : ""} placeholder="${esc(opts.placeholder || "")}"`;
  let input;
  if (opts.own) input = `<select ${attrs} ${ownAttr(opts.own)}>${ownOptions(opts.own, opts.options, v ?? "")}</select>`;
  else if (opts.options) input = `<select ${attrs}>${opts.options.map(([val, text]) => `<option value="${esc(val)}" ${String(v ?? "") === String(val) ? "selected" : ""}>${esc(text)}</option>`).join("")}</select>`;
  else if (opts.area) input = `<textarea ${attrs} rows="${opts.rows || 4}">${esc(opts.kind === "lines" ? (v || []).join("\n") : v)}</textarea>`;
  else input = `<input type="${opts.type || (opts.kind === "num" ? "number" : "text")}" ${attrs} value="${esc(v)}" ${opts.min != null ? `min="${opts.min}"` : ""} ${opts.max != null ? `max="${opts.max}"` : ""} ${opts.kind === "num" ? 'step="any"' : ""} autocomplete="off">`;
  return `<label class="f"><span>${esc(label)}</span>${input}${opts.note ? `<small class="help">${esc(opts.note)}</small>` : ""}</label>`;
};
// ---------- v0.128.0: a number of the player's own next to the usual choices ----------
// A <select data-own="key of S.presets.ranges"> gets one more line, "직접 입력…". It turns the list into a small field; the number then
// stands in the list like any other choice, so whoever listens to that list needs to know nothing about it.
const OWN = "__own";
const rangeOf = (key) => S?.presets?.ranges?.[key];   // a hub that still runs the version before has none: the lists stay as they were
const ownAttr = (key) => rangeOf(key) ? `data-own="${key}"` : "";
const ownLine = (key) => rangeOf(key) ? `<option value="${OWN}">직접 입력…</option>` : "";
/** The options of such a list; a number that is none of the usual ones gets a line of its own. */
function ownOptions(key, list, now) {
  const has = list.some(([v]) => String(v) === String(now)), r = rangeOf(key), all = has || now == null || now === "" ? list : [...list, [now, `${now}${r?.unit || ""} (직접 입력)`]];
  return all.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(now) ? "selected" : ""}>${esc(t)}</option>`).join("") + ownLine(key);
}
const ownBusy = (root) => Boolean(root?.querySelector(".own"));   // somebody is typing there: not the moment to draw it again
const ownCosts = (r, n) => Boolean(r.cost) && n > 0 && (n < r.cost.below || n > r.cost.above);
function openOwn(sel) {
  const r = rangeOf(sel.dataset.own), was = sel._was ?? ([...sel.options].find((o) => o.defaultSelected) || sel.options[0]).value;
  sel.value = was; sel.hidden = true;
  const box = document.createElement("span"), label = sel.getAttribute("aria-label") || sel.closest("label")?.querySelector("b, span")?.textContent.trim() || "";
  box.className = "own";
  box.innerHTML = `<span class="own-in"><input type="number" step="any" inputmode="decimal" aria-label="${esc(label)} 직접 입력"><i>${r.unit}</i></span><small></small>`;
  sel.after(box);
  const input = $("input", box), note = $("small", box), span = `${r.min}~${r.max}${r.unit}`, range = span + (r.zero ? ", 0도 돼요" : "");
  if (was !== "" && Number.isFinite(Number(was))) input.value = was;
  const hint = () => { const dear = input.value !== "" && ownCosts(r, Number(input.value)); note.textContent = dear ? `${range} · 비용이 크게 늘 수 있어요` : range; note.classList.toggle("dear", dear); };
  let done = false;   // taking the focused field away makes it send "change" and "blur" once more
  const close = () => { if (done) return; done = true; box.remove(); sel.hidden = false; };
  const keep = (back = false) => {
    if (done) return;
    const typed = Number(input.value), empty = input.value.trim() === "" || !Number.isFinite(typed);
    close(); if (back) sel.focus();   // before anybody hears of the number: some lists let go of the focus to be drawn again
    if (empty) return;
    const v = r.zero && typed <= 0 ? 0 : Math.max(r.min, Math.min(r.max, typed)), n = r.whole ? Math.round(v) : Math.round(v * 100) / 100, val = String(n);
    if (n !== typed) toast(`${span} 사이에서 가장 가까운 ${n}${r.unit}로 맞췄어요.`);
    if (![...sel.options].some((o) => o.value === val)) sel.querySelector(`option[value="${OWN}"]`).before(new Option(`${n}${r.unit} (직접 입력)`, val));
    sel.value = val;
    for (const type of ["input", "change"]) sel.dispatchEvent(new Event(type, { bubbles: true }));
  };
  input.addEventListener("input", (e) => { e.stopPropagation(); hint(); });
  input.addEventListener("change", (e) => { e.stopPropagation(); keep(); });
  input.addEventListener("blur", () => setTimeout(close));
  input.addEventListener("keydown", (e) => { if (e.isComposing) return; if (e.key === "Enter") { e.preventDefault(); keep(true); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); input.value = ""; close(); sel.focus(); } });
  hint(); input.focus(); input.select();
}
for (const type of ["input", "change"]) document.addEventListener(type, (e) => {
  const sel = e.target;
  if (!sel.matches?.("select[data-own]")) return;
  if (sel.value !== OWN) { sel._was = sel.value; return; }
  e.stopImmediatePropagation();   // not a value: nobody else hears of it
  if (type === "change") openOwn(sel);
}, true);
/** Character sheets are written in markdown: previews show the words only. */
const plain = (text, max = 220) => String(text || "").replace(/^\s*(?:#{1,6}|[-*+>])\s+/gm, "").replace(/[*_`#]{1,3}/g, "").replace(/\s+/g, " ").trim().slice(0, max);
// v0.54.0: a switch line reads like a settings row - a short title, the details in grey under it
function splitLabel(label) {
  // every install brings the newest game script (the menu flags an old one), so "needs a script update" notes go
  const t = String(label || "").replace(/\s*\((?:위 )?(?:게임 연결 )?스크립트 업데이트(?: 필요| 후 게임 재시작)\)/g, "").replace(/\s*·\s*(?:게임 연결 )?스크립트 업데이트(?: 필요| 후 게임 재시작)/g, "").trim();
  const colon = t.search(/[:：] /);
  if (colon > 0 && colon <= 26 && !/[(（]/.test(t.slice(0, colon))) return [t.slice(0, colon), t.slice(colon + 2)];
  if (/\)$/.test(t)) {
    let depth = 0;
    for (let k = t.length - 1; k >= 0; k--) {
      if (t[k] === ")") depth++;
      else if (t[k] === "(" && --depth === 0) { const head = t.slice(0, k).trim(); if (head.length >= 4) return [head, t.slice(k + 1, -1).trim()]; break; }
    }
  }
  return [t, ""];
}
const check = (label, path) => { const [t, sub] = splitLabel(label); return `<label class="check"><input type="checkbox" data-bind="${path}" ${getPath(path) ? "checked" : ""}> <span class="ck-t">${esc(t)}${sub ? `<small>${esc(sub)}</small>` : ""}</span></label>`; };
/** "Title · detail" as two lines. For labels written that way; others go through check() as they are. */
const checkT = (label, path) => { const k = label.indexOf(" · "); return k < 0 ? check(label, path) : `<label class="check"><input type="checkbox" data-bind="${path}" ${getPath(path) ? "checked" : ""}> <span class="ck-t">${esc(label.slice(0, k))}<small>${esc(label.slice(k + 3))}</small></span></label>`; };
// Rough token count without a tokenizer: Korean/Chinese/Japanese ~1 token per character, other text ~4 characters per token.
function tok(text) {
  const s = String(text || "");
  const cjk = (s.match(/[\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u3400-\u9fff\uac00-\ud7af]/g) || []).length;
  return Math.round(cjk + (s.length - cjk) / 4);
}
const tokLabel = (n) => `약 ${n.toLocaleString()} 토큰`;
const countLabel = (text) => tokLabel(tok(text));

// ---------- audio ----------
const player = new Audio();
const queue = [];
let playing = false;
function enqueue(item) { queue.push(item); if (!playing) nextAudio(); }
// Free voices: the browser reads the line itself (Edge has Microsoft's "Natural" voices, Chrome Google's).
const synth = typeof window !== "undefined" ? window.speechSynthesis : null;
function browserVoices() {
  const list = synth ? synth.getVoices() : [];
  const rank = (v) => (/natural|neural|online/i.test(v.name) ? 0 : 1);
  return [...list].sort((a, b) => rank(a) - rank(b) || a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name)).map((v) => ({ id: v.name, name: `${v.name} · ${v.lang}` }));
}
if (synth) synth.onvoiceschanged = () => { if (typeof lists === "undefined") return; for (const pid of Object.keys(lists)) if (lists[pid]?.browser) lists[pid] = Object.assign(browserVoices(), { browser: true }); };
function sayNow(text, voice, rate = 1.1, pitch = 1, done = () => {}, vol = 1) {
  if (!synth) { toast("이 브라우저는 음성 읽기를 지원하지 않아요.", "error"); done(); return; }
  const u = new SpeechSynthesisUtterance(String(text || ""));
  const v = synth.getVoices().find((x) => x.name === voice) || synth.getVoices().find((x) => /^en/i.test(x.lang) && /natural|online/i.test(x.name)) || null;
  if (v) { u.voice = v; u.lang = v.lang; }
  u.rate = rate; u.pitch = pitch; u.volume = Math.max(0, Math.min(1, Number(vol ?? 1)));
  u.onend = done; u.onerror = done;
  synth.speak(u);
}
let playingOwn = 1;
function lineVolume(item) {
  const all = Math.max(0, Math.min(100, Number(S.config?.tts?.volume ?? 100))) / 100;
  const own = item && typeof item === "object" && Number.isFinite(Number(item.own)) ? Number(item.own) : item && typeof item === "object" && Number.isFinite(Number(item.vol)) && all > 0 ? Math.min(1, Number(item.vol) / all) : 1;
  return { all, own, vol: Math.max(0, Math.min(1, all * own)) };
}
function nextAudio() {
  const item = queue.shift();
  if (!item) { playing = false; return; }
  playing = true;
  const lv = lineVolume(item); playingOwn = lv.own;
  if (typeof item === "object" && item.text !== undefined) { sayNow(item.text, item.voice, item.rate, item.pitch, nextAudio, lv.vol); return; }
  // v0.47.0: each line at its own volume (all voices x the character's)
  player.volume = lv.vol;
  player.src = typeof item === "object" ? item.src : item;
  player.play().catch(() => { playing = false; queue.length = 0; toast("소리를 재생하려면 이 화면을 한 번 클릭해 주세요.", "error"); });
}
const providerById = (id) => S.config.tts.providers.find((x) => x.id === id);
player.addEventListener("ended", nextAudio);
player.addEventListener("error", nextAudio);

// ---------- play tab ----------
const KIND_LABEL = { zomboid:"좀보이드", sims:"심즈", state: "상황", watch: "화면", screenshot: "스크린샷", death: "사망", advancement: "달성", join: "접속", other: "게임", "other-chat": "다른 플레이어", note: "메모" };
function hue(name) { let h = 0; for (const ch of String(name)) h = (h * 31 + ch.codePointAt(0)) % 360; return h; }
/** A round-cornered face: the character's skin when there is one, else the first letter. */
function avatar(name, size = 34) { return charFace(S.characters.find((c) => c.name === name) || { name }, size); }
const isSimOrder = (e) => e.simEvent?.origin === "ai" && e.simEvent.orderText;
function entryHtml(e, sessionId, cont = false) {
  const time = new Date(e.t).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  if (isSimOrder(e)) {
    const x = e.simEvent, started = x.phase === "started";
    const hint = started ? "게임에서 시작을 확인했어요" : "게임이 지시를 받았어요. 시작은 아직 확인되지 않았어요.";
    return `<div class="e event sim-order" data-n="${e.n}">${simsPanel.badge(x)}<span class="order-action">${esc(x.orderText)}</span><span class="order-phase" title="${hint}">${started ? "시작 확인" : "지시"}</span><span class="time">${time}</span></div>`;
  }
  if (e.simLine) {
    const x = e.simLine;
    return `<div class="e event sim-line" data-n="${e.n}"><span class="who">${esc(x.who)}${x.to ? ` → ${esc(x.to)}` : ""}</span><span class="txt">${x.thought ? `<i>${esc(x.say)}</i>` : `“${esc(x.say)}”`}${trSim(e, sessionId)}</span><span class="time">${time}</span></div>`;
  }
  if (e.simMood) {   // v0.125.0: a moodlet the AI wrote, readable in the feed
    const x = e.simMood;
    return `<div class="e event sim-line sim-mood" data-n="${e.n}"><span class="who">${esc(x.who)}</span><span class="txt"><b>${x.feeling ? "새 감정" : "새 무들렛"} · ${esc(x.title)}</b> ${esc(x.text)}${trSim(e, sessionId)}</span><span class="time">${time}</span></div>`;
  }
  const tr = e.kind === "line" && sessionId && sessionId === S.current?.id ? trOf(e) : null;
  const btn = e.audio ? `<button class="play-btn" data-play="/audio/${sessionId}/${esc(e.audio)}" title="다시 듣기" aria-label="다시 듣기">▶</button>` : "";
  if (e.kind === "line" || e.kind === "user") {
    const who = e.kind === "user" ? (S.config.userName || "나") : e.who;
    const via = e.via==="watch" ? `<span class="via">화면 반응</span>` : e.via === "film" ? `<span class="via">${e.kind === "user" ? "영상 위에서" : "보면서"}</span>` : ["zomboid","sims","story"].includes(e.via) ? `<span class="via">상황 반응</span>` : e.kind === "user" && e.via === "game" ? `<span class="via">게임 채팅</span>` : "";
    return `<div class="e ${e.kind}${cont ? " cont" : ""}" data-n="${e.n}" ${cont ? `title="${time}"` : ""}>${e.kind === "line" ? avatar(who) : ""}<div class="body">
      <div class="meta"><span class="who" ${e.kind === "line" ? `style="--h:${hue(who)}"` : ""}>${esc(who)}</span>${via}<span class="time">${time}</span></div>
      <div class="bubble"><span class="txt">${esc(e.text)}${tr?.show ? trKo(tr.show) : ""}</span>${btn}</div>${tr && !tr.show ? trBtn(e.n, tr) : ""}</div></div>`;
  }
  const who = e.type === "other-chat" ? e.who : KIND_LABEL[e.type] || "게임";
  return `<div class="e event ev-${esc(e.type || "other")}" data-n="${e.n}"><span class="who">${esc(who)}</span><span class="txt">${esc(e.text)}</span><span class="time">${time}</span></div>`;
}
// ---------- translations (v0.145.0, src/translate.mjs). They never get into the entries themselves. ----------
const trBusy = new Set();   // lines being translated
/** The same rule as foreign() in src/translate.mjs. */
function trNeed(text) {
  const all = String(text || "").replace(/https?:\/\/\S+/g, "").match(/\p{L}/gu) || [], ko = all.filter((c) => /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/.test(c)).length;
  return all.length - ko >= 2 && ko < all.length * 0.3;
}
/** The same as wordsOf() there. */
const trText = (e) => e.kind === "line" ? e.text : e.simLine ? e.simLine.typed ? "" : e.simLine.say : e.simMood?.text || "";
function trOf(e) {
  const ko = S.current.translated?.[e.n], key = S.current.id + " " + e.n;
  return !ko && !trNeed(trText(e)) ? null : { show: ko || "", busy: trBusy.has(key) };
}
const trBtn = (n, t) => `<button type="button" class="tr-btn" data-act="translate" data-n="${n}" ${t.busy ? "disabled" : ""}>${t.busy ? "번역 중…" : "번역"}</button>`;
const trKo = (text) => `<span class="tr-ko">${esc(text)}</span>`;
function trSim(e, sessionId) {
  const t = sessionId && sessionId === S.current?.id && S.status.translate?.sims ? trOf(e) : null;
  return !t ? "" : t.show ? trKo(t.show) : " " + trBtn(e.n, t);
}
function trDraw(n) {
  const e = S.current?.entries.find((x) => x.n === n), feed = tab === "play" && $("#feed"), row = e && feed && $(`.e[data-n="${n}"]`, feed), t = row && trOf(e);
  if (!t) return;
  const near = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
  if (e.kind !== "line") { row.outerHTML = entryHtml(e, S.current.id); if (near) feed.scrollTop = feed.scrollHeight; return; }
  const old = $(".tr-btn", row), held = old === document.activeElement;
  $(".txt", row).innerHTML = esc(e.text) + (t.show ? trKo(t.show) : "");
  old?.remove(); if (!t.show) { $(".bubble", row).insertAdjacentHTML("afterend", trBtn(n, t)); if (held) $(".tr-btn", row).focus(); }
  if (near) feed.scrollTop = feed.scrollHeight;
}
function trGot(sessionId, lines) {
  if (S.current?.id !== sessionId) return;
  for (const { n, text } of lines) { (S.current.translated ||= {})[n] = text; trBusy.delete(sessionId + " " + n); trDraw(n); }
}
const trAuto = () => S.status.translate?.auto === true;
async function trSetAuto(on) { S.status.translate = await api("POST", "/api/translate", { auto: on }); }
document.addEventListener("change", async (e) => {
  if (e.target.dataset?.trauto === undefined) return;
  try { await trSetAuto(e.target.checked); toast(trAuto() ? "다른 언어로 한 말을 저절로 번역해요." : "자동 번역을 껐어요.", "ok"); } catch (err) { e.target.checked = !e.target.checked; toast(err.message, "error"); }
});
// v0.94.4: the game's small notes (status, notes, joins) used to bury the talk. Three or more in a row fold into one line,
// and lines the same one says in a row sit together under one name.
const isQuiet = (e) => e.kind !== "line" && e.kind !== "user" && !isSimOrder(e) && !e.simLine && !e.simMood && !["death", "advancement", "other-chat"].includes(e.type);
const follows = (a, b) => Boolean(a) && a.kind === b.kind && (b.kind === "user" || (b.kind === "line" && a.who === b.who)) && b.t - a.t < 180_000;
const runHead = (n, last) => `<b>활동 ${n}건</b><span>${esc(last)}</span>`;
const runHtml = (items, sid) => `<details class="run"><summary>${runHead(items.length, items.at(-1).text)}</summary><div class="run-b">${items.map((x) => entryHtml(x, sid)).join("")}</div></details>`;
function feedHtml(entries, sid) {
  let out = "", run = [], prev = null;
  const flush = () => { out += run.length > 2 ? runHtml(run, sid) : run.map((x) => entryHtml(x, sid)).join(""); run = []; };
  for (const e of entries) {
    if (isQuiet(e)) { run.push(e); prev = null; continue; }
    if (run.length) flush();
    out += entryHtml(e, sid, follows(prev, e));
    prev = e;
  }
  flush();
  return out;
}
/** Calls and input tokens per model slot (main / worker / summary), with the cached share. */
function slotChip(by) {
  if (!by || (!by.worker && !by.watch && !by.vision && !by.translate)) return "";
  const part = (label, b) => b ? `${label} ${b.calls}회 · 입력 ${b.prompt.toLocaleString()}${b.cached ? ` (캐시 ${Math.round((b.cached / Math.max(1, b.prompt)) * 100)}%)` : ""}` : "";
  return `<span class="chip" title="메인 = 대화·계획, 보조 = 짧은 반응·단계 이어가기·실패 고치기·모드 자체 작업. 캐시 = 공급처가 싸게 계산한 입력의 비율.">${[part("메인", by.main), part("보조", by.worker), part("화면", by.watch), part("이미지", by.vision), part("번역", by.translate)].filter(Boolean).join(" · ")}</span>`;
}
/** v0.42.2: cache share per connection · model ("응답에 캐시 정보 없음" = the answer never said anything about caching, e.g. a proxy dropped it). */
function modelCacheChip(by) {
  const rows = Object.entries(by || {}).filter(([, m]) => m.calls);
  if (!rows.length) return "";
  const pct = (m) => Math.round((m.cached / Math.max(1, m.prompt)) * 100);
  const line = ([k, m]) => `${k} · 총 ${m.calls}회 · ${m.reported ? `입력 중 캐시 ${pct(m)}% · 정보가 있는 ${m.reported}회 중 ${m.hits}회 적중 (${Math.round(100*m.hits/m.reported)}%)${m.hits ? " · 적중당 평균 "+Math.round(m.cached/m.hits).toLocaleString()+"토큰" : ""}` : "응답에 캐시 정보 없음"}`;
  const short = rows.map(([k, m]) => `${k.split(" · ").pop()} ${m.reported ? `${pct(m)}%` : "?"}`).join(" · ");
  return `<span class="chip" title="${esc("모델·연결별 캐시 비율 (공급처가 답에 적어 보낸 값)\n" + rows.map(line).join("\n") + "\n'?' = 답에 캐시 칸이 아예 없음: 프록시가 빼먹었을 수 있어요")}">캐시 ${esc(short)}</span>`;
}
function playState() {
  const st = S.status, g = st.game || {}, mode = S.config.game.mode;
  if (!st.active) return "세션이 꺼져 있어요";
  if (mode === "zomboid") return `세션 진행 중 · ${st.pz?.message || "게임 대기"}`;
  if (mode === "sims") return `세션 진행 중 · ${st.sims?.message || "게임 대기"}`;
  if (mode === "general") return `세션 진행 중 · ${st.film?.on ? `${st.film.title} 같이 보는 중` : st.tale?.link ? st.tale.live ? "게임에서 대사를 바로 받는 중" : "게임에서 오는 대사를 기다리는 중" : "함께 보는 중"}`;
  return `세션 진행 중 · ${g.ok ? `게임 연결됨${g.playerName ? ` · ${g.playerName}` : " · 닉네임 모름"}` : g.message || "게임 로그 없음"}`;
}
function playStateHtml() {
  const st = S.status, g = st.game || {};
  return `${st.active ? '<span class="live"></span>' : ""}<span title="${esc([g.file, g.last && `마지막으로 읽은 메시지: ${g.last}`].filter(Boolean).join("\n"))}">${esc(playState())}</span>`;
}
function statusHtml() {
  const st = S.status, s = st.stats;
  const cachedPct = s.prompt ? Math.round((s.cached / s.prompt) * 100) : 0;
  return `<button type="button" class="chip chip-btn" data-act="statsToggle" aria-expanded="${statsOpen()}" title="호출 = 모델을 부른 횟수. 최근 입력 = 바로 앞 호출 한 번에 보낸 토큰. 누적 = 허브를 켠 뒤 모든 호출의 합계(몸 모드가 부른 것도 포함). 누르면 메인/보조·캐시 자세히">호출 ${s.calls} (1시간 ${st.callsLastHour}) · 최근 입력 ${(s.lastPrompt || 0).toLocaleString()} · 누적 입력 ${s.prompt.toLocaleString()}${statsOpen() ? ` / 출력 ${s.completion.toLocaleString()}${s.reasoning ? ` / 생각 ${s.reasoning.toLocaleString()}` : ""}` : ""}${s.cached ? ` · 캐시 ${cachedPct}%` : ""} <span class="caret">${statsOpen() ? "접기" : "자세히"}</span></button>${statsOpen() ? `${slotChip(s.bySlot)}${modelCacheChip(s.byModel)}` : ""}`;
}
/** Redraws the live parts of the play screen, and only what changed (a click on an unchanged button is never lost). */
function drawPlayLive() {
  for (const [id, html] of [["playState", playStateHtml()], ["convoLine", window.convoPanel?.line() || ""], ["convoMenu", window.convoPanel?.menu() || ""], ["workMenu", workMenuHtml()], ["worldAsk", worldAskHtml()], ["workGuard", workGuardHtml()], ["mates", matesHtml()], ["quick", quickHtml()], ["opens", opensHtml()], ["statusRow", statusHtml()], ["sayAs", simsPanel.sayAs()], ["castBtn", castHtml()]]) {
    const el = document.getElementById(id);
    if (el && el._html !== html) { el._html = html; el.innerHTML = html; if (id === "quick") updateZomboid(); }
  }
  window.filmPanel?.draw();   // v0.119.0
  menuFits();   // the buttons beside it change their width, and a page drawn again has the menu open
  if (filmShown !== filmOn()) { filmShown = filmOn(); if ((setOf(tab) || tab === "play") && !ownBusy(main)) render(); else renderNav(); }   // v0.147.0: a film has a settings page of its own
}
// v0.44: the stats chip opens the per-slot / per-model chips (they took a whole row each)
const statsOpen = () => localStorage.getItem("hub-stats-open") === "1";

const IC_PACK = '<path d="M7 9a5 5 0 0 1 10 0v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2z"/><path d="M10 4.5V3h4v1.5M7 14h10M10.5 14v2h3v-2"/>';
function questSheet() {
  const q = S.status.quests;
  if (!q) return toast("퀘스트북을 아직 못 읽었어요 (게임 연결 스크립트 업데이트 뒤 게임 재시작)", "error");
  const task = (t) => `<div class="lrow flat"><span class="l-t">${t.done ? "✓ " : ""}<b>${esc(t.item ? itemName(t.item) : t.t || t.type || "?")}</b>${t.who ? `<small>${esc(t.who)}</small>` : ""}</span><span class="l-v">${t.n > 1 || t.have ? `${t.have}/${t.n}` : t.done ? "완료" : ""}</span></div>`;
  const rw = (r) => (r.item ? `${itemName(r.item)} ${r.n || 1}` : r.t);
  const coll = (q.coll || []).length ? `<p class="group-f" style="margin:10px 4px 4px"><b>도감 (아무 순서로 하나씩)</b>${q.season ? ` · 지금 ${esc({ spring: "봄", summer: "여름", autumn: "가을", winter: "겨울" }[q.season] || q.season)}` : ""}</p><div class="group">${q.coll.map((c) => `<div class="lrow flat"><span class="l-t"><b>${esc(c.title)}</b>${c.ready.length ? `<small>지금 낼 수 있음: ${esc(c.ready.map((r) => `${itemName(r.id)} (${r.who})`).join(", "))}</small>` : ""}${c.now.length ? `<small>이번 계절에 잡힘: ${esc(c.now.map((f) => itemName(f.id) + (f.when === "night" ? " (밤)" : "") + (f.rain ? " (비)" : "")).join(", "))}</small>` : c.fishy ? "<small>이번 계절 물고기는 다 채웠어요</small>" : ""}</span><span class="l-v">${c.done}/${c.total}</span></div>`).join("")}</div>` : "";
  sheet(`퀘스트 (${q.done}/${q.total} 완료 · 열린 것 ${q.nOpen})`, `${q.unclaimed?.length ? `<p class="group-f" style="margin:0 4px">안 받은 보상: ${esc(q.unclaimed.join(", "))}</p>` : ""}${coll}
    ${(q.open || []).filter((x) => !x.hide && !x.info).map((x) => `<p class="group-f" style="margin:10px 4px 4px"><b>${esc(x.title)}</b> · ${esc(x.chapter || "")}${x.pin ? ' <span class="tag ok">고정</span>' : x.recent ? ' <span class="tag ok">최근</span>' : x.started ? ' <span class="tag">진행 중</span>' : ""} <button type="button" class="btn small ghost" data-act="questHide" data-id="${esc(x.id)}" data-title="${esc(x.title)}" title="안 할 퀘스트 - 동료들한테 안 알려 줘요">숨기기</button></p>
    <div class="group">${(x.tasks || []).map(task).join("")}${(x.rewards || []).length ? `<div class="lrow flat"><span class="l-t"><small>보상: ${esc(x.rewards.map(rw).join(", "))}</small></span></div>` : ""}</div>`).join("") || `<p class="group-f">지금 열린 퀘스트가 없어요</p>`}
    ${(q.open || []).some((x) => x.info && !x.hide) ? `<p class="group-f" style="margin:12px 4px 4px">안내 퀘스트 (읽고 체크만 하면 끝 · 동료들이 다음 할 일로 꺼내지 않아요)</p><div class="group">${q.open.filter((x) => x.info && !x.hide).map((x) => `<div class="lrow flat"><span class="l-t">${esc(x.title)}<small>${esc(x.chapter || "")}</small></span><button type="button" class="btn small ghost" data-act="questHide" data-id="${esc(x.id)}" data-title="${esc(x.title)}">숨기기</button></div>`).join("")}</div>` : ""}
    ${(q.hidden || []).length ? `<p class="group-f" style="margin:12px 4px 4px">숨긴 퀘스트 (동료들이 몰라요)</p><div class="group">${q.hidden.map((x) => `<div class="lrow flat"><span class="l-t">${esc(x.title)}</span><button type="button" class="btn small ghost" data-act="questShow1" data-id="${esc(x.id)}">다시 보이기</button></div>`).join("")}</div>` : ""}`);
}
function packSheet(name) {
  const p = (S.status.packs || []).find((x) => x.name === name);
  if (!p) return toast("배낭 정보가 아직 없어요 (게임에서 몇 초 뒤 다시)", "error");
  const ent = Object.entries(p.items || {}).sort((a, b) => b[1] - a[1]);
  sheet(`${name}의 배낭`, `<p class="group-f" style="margin:0 4px">${esc(String(p.id).replace(/^.*:/, "").replace(/_/g, " "))} · ${p.used}/${p.slots}칸 사용 · 몇 초마다 새로 읽어요</p>
    <div class="group">${ent.length ? ent.map(([k, n]) => `<div class="lrow flat"><span class="l-t"><b>${esc(itemName(k))}</b>${itemName(k) !== String(k).replace(/^minecraft:/, "") ? `<small>${esc(String(k).replace(/^minecraft:/, ""))}</small>` : ""}</span><span class="l-v">${n}</span></div>`).join("") : `<div class="lrow flat"><span class="l-t"><small>비어 있어요</small></span></div>`}</div>`);
}
const itemName = (id) => (lists.itemNames || {})[String(id).replace(/^minecraft:/, "")] || String(id).replace(/^minecraft:/, "");
/** v0.94.4: one row per companion in the side panel: face, mood, what they are doing now, the standing order, backpack. */
function matesHtml() {
  const mc = S.config.game.mode === "minecraft", st = S.status, vibes = st.vibes || S.bridge?.mod?.vibes || {};
  const rows = playCast().map((c) => ({ name: c.name, body: mc ? c.embodied : c.id === st.pz?.id, sim: st.sims?.bodies[c.id], town: st.sims?.neighbors?.[c.id] }));
  if (mc) for (const x of [...(st.progress || []), ...(st.orders || [])]) if (!rows.some((r) => r.name === x.name)) rows.push({ name: x.name, body: true });
  if (!rows.length) return `<p class="hint">아직 함께하는 캐릭터가 없어요.</p><button type="button" class="btn small" data-act="goTab" data-tab="chars">캐릭터 고르기</button>`;
  return rows.map(({ name, body, sim, town }) => {
    const p = mc && (st.progress || []).find((x) => x.name === name), o = mc && (st.orders || []).find((x) => x.name === name), pack = mc && (st.packs || []).find((x) => x.name === name);
    const mood = VIBE_KO[vibes[name.toLowerCase()]] || "";
    const id = S.characters.find((c) => c.name === name)?.id, late = (st.late || []).find((x) => x.id === id);   // v0.141.0: joins some minutes later
    const sub = window.convoPanel?.asleep?.(name) ? "자러 갔어요" : late ? `${new Date(late.at).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" })}쯤 와요` : !mc ? (sim ? `${sim.name} · ${sim.doing}` : town ? "지금 여기 없음" : S.config.game.mode === "general" ? "함께 보는 중" : body ? "생존자 동료" : "목소리로 함께") : !body ? "채팅으로 함께" : mood ? `기분 · ${mood}` : "몸으로 함께";
    const doing = p ? [p.done ? "끝냄" : "", p.fixing ? "막힌 단계를 고치는 중" : "", p.cmd, p.status].filter(Boolean).join(" · ") : "";
    return `<div class="mate">${avatar(name, 40)}<div class="mate-n">${id ? `<button type="button" class="mate-open" data-act="mateOpen" data-id="${esc(id)}" title="${esc(name)} · 참여 방식 바꾸기">${esc(name)}</button>` : `<b>${esc(name)}</b>`}<small>${sim?.actions?.length ? simsPanel.badge(sim.actions[0]) + " " : ""}${esc(sub)}</small></div>${pack ? `<button type="button" class="mate-pack" data-act="packShow" data-name="${esc(name)}" title="${esc(name)}의 배낭 열어 보기 (게임에서는 !가방)" aria-label="${esc(name)}의 배낭 ${pack.used}/${pack.slots}">${ic(IC_PACK)}${pack.used}/${pack.slots}</button>` : late ? `<button type="button" class="mate-pack" data-act="lateNow" data-id="${esc(id)}">지금 부르기</button>` : "<span></span>"}
      ${doing || o ? `<div class="mate-do ${p?.fixing || o?.phase === "asked" ? "warn" : ""}">${doing ? `<span>${esc(doing)}</span>` : ""}${p?.total && !p.done ? `<div class="bar" title="${p.step}/${p.total} 단계"><i style="width:${Math.round((Math.max(0, p.step - 1) / p.total) * 100)}%"></i></div>` : ""}${o ? `<small title="끝나거나 내가 바꿀 때까지 유지해요 (채팅 !해제로 풀기)">맡긴 일 · ${esc(o.text)}</small>` : ""}</div>` : ""}</div>`;
  }).join("");
}
function goalsHtml() {
  const g = S.goals || [];
  const open = g.filter((x) => !x.done).length;
  return `<summary>${S.config.game.mode==="general"?"내 플레이 목표":"함께하는 목표"} ${g.length ? `<span class="count">${open}개 진행 중${g.length - open ? ` · ${g.length - open}개 완료` : ""}</span>` : ""}</summary>
    <div class="goal-list">${g.map((x, i) => `<div class="goal ${x.done ? "done" : ""}"><label class="check"><input type="checkbox" class="tick" data-goal="${i}" ${x.done ? "checked" : ""}> <span>${esc(x.text)}</span></label><button class="mv" data-act="goalDel" data-i="${i}" aria-label="목표 삭제" title="삭제">✕</button></div>`).join("")}
      <form class="row nowrap" id="goalForm"><input type="text" id="goalText" placeholder="${S.config.game.mode==="general"?"이번 플레이의 목표":"새 목표"}" autocomplete="off" aria-label="새 목표"><button class="btn small">추가</button></form></div>`;
}
// v0.100.0: lasting rules of the game I told the characters (kept by them, edited here)
function factsHtml() {
  const f = S.facts || [];
  return `<summary>꼭 기억할 사실 ${f.length ? `<span class="count">${f.length}개</span>` : ""}</summary>
    <div class="goal-list">${f.map((x, i) => `<div class="goal"><span class="grow">${esc(x.text)}</span><button class="mv" data-act="factDel" data-i="${i}" aria-label="사실 삭제" title="삭제">✕</button></div>`).join("") || '<p class="hint" style="margin:0 0 6px">채팅으로 게임 규칙을 알려 주면 여기에 저장하고 늘 기억해요. 예: 이 모드에선 배고픔이 안 닳아</p>'}
      <form class="row nowrap" id="factForm"><input type="text" id="factText" maxlength="200" placeholder="새 사실" autocomplete="off" aria-label="새 사실"><button class="btn small">추가</button></form></div>`;
}
async function saveFacts(facts) {
  const world = S.config.world, r = await api("PUT", "/api/facts", { world, facts });
  if (world !== S.config.world) return;
  S.facts = r.facts;
  const box = $("#factsBox"); if (box) box.innerHTML = factsHtml();
}
const MODE_LABEL = { helper: "도우미", friend: "친구", free: "자유" };
/** Show the "each one's own life" panel when there are bodies, or something was recorded already. */
// v0.34.1: the game chat commands (the same list "!명령어" prints in the game)
function helpHtml() {
  const hold = S.config.game.minecraft?.holdMarker || ">";
  return `<summary>게임 채팅 명령어</summary>
    <div class="goal-list"><p class="hint" style="margin:0 0 6px">게임 채팅(T)에 그대로 쳐요. <b>/가 아니라 !로 시작</b>해요 (/는 마인크래프트 자체 명령이라 /help에는 안 나와요). 말로 시켜도 돼요: "구역 밀어", "벽 판자로 바꿔", "흩어져서 산 찾아봐".</p>
    ${S.presets.chatHelp.map(([g, rows]) => `<h4 class="life-h">${esc(g)}</h4>${rows.map(([cmd, , what]) => `<div class="cmd"><code>${esc(cmd.replace("끝에 >", `끝에 ${hold}`))}</code><span>${esc(what)}</span></div>`).join("")}`).join("")}</div>`;
}
function lifeShown() {
  if (S.config.game.mode!=="minecraft") return false;
  const l = S.life || {};
  return S.characters.some((c) => c.enabled !== false && c.embodied) || Object.keys(l.projects || {}).length || (l.places || []).length;
}
function lifeHtml() {
  const l = S.life || { projects: {}, places: [], pranks: [] };
  const mc = S.config.game.minecraft;
  const bodies = S.characters.filter((c) => c.enabled !== false && c.embodied);
  const modeOf = (c) => MODE_LABEL[c.mode] || MODE_LABEL[mc.companionMode] || "도우미";
  const projRows = bodies.map((c) => {
    const p = (l.projects || {})[c.name.toLowerCase()];
    const parts = p?.parts || [];
    const done = parts.filter((x) => x.done).length;
    const k=c.name.toLowerCase(), r=l.routines?.[k], events=l.encounters?.[k] || [];
    const habits = r && modeOf(c)!=="도우미" ? [r.hobby,({early:"아침형",day:"낮 활동",night:"야행성"})[r.rhythm],r.favorite && "좋아하는 아이템 "+r.favorite,r.wish && "관심 있는 것 "+r.wish].filter(Boolean) : [];
    const debts=(l.loans||[]).filter(x=>x.borrower===c.name||x.lender===c.name).map(x=>x.borrower+" → "+x.lender+" · "+x.item+" ×"+x.n+" 반납 예정");
    if (l.loanPending?.names.includes(c.name)) debts.push("게임 확인 대기 · "+l.loanPending.desc+" · 중복 전송 방지 중");
    const issues=mc.peerConflict===false ? [] : Object.values(l.tensions||{}).filter(x=>x.names.includes(c.name) && ["hurt","offer"].includes(x.stage))
      .map(x=>x.names.join(" · ")+(x.stage==="hurt"?" · 서운함":" · 화해 제안 중")+" · "+x.event);
    const details = [...debts,...issues,habits.join(" · "), ...events.slice(-2).map(x=>x.text)].filter(Boolean).map(s=>`<div class="count" style="overflow-wrap:anywhere">${esc(s)}</div>`).join("");
    const action=(op,label,i=-1)=>`<button class="btn small" data-act="project" data-k="${esc(k)}" data-op="${op}" data-i="${i}" ${op==="step"?`aria-pressed="${!!parts[i]?.done}"`:""}>${esc(label)}</button>`;
    const history=l.projectHistory?.[k] || [];
    const paused=history.map((x,i)=>x.status==="paused" ? `<div class="row" data-project="${esc(JSON.stringify(x))}">보류 · ${esc(x.text)} (${x.parts.filter(t=>t.done).length}/${x.parts.length}) ${p?.text?"":action("resume","이어가기",i)}</div>` : "").join("");
    const active=p?.text ? `<div data-project="${esc(JSON.stringify(p))}"><b>${esc(p.text)}</b> ${parts.length ? done+"/"+parts.length : ""}
      <div class="row">${parts.map((x,i)=>action("step",(x.done?"✓ ":"○ ")+x.text,i)).join("")}</div>
      <div class="row">${action("paused","보류")}${action("finished","완료")}</div></div>` :
      `<span class="count">${modeOf(c)==="도우미"?"도우미라 개인 프로젝트 없음":"아직 정하지 않음"}</span>`;
    return `<div class="life-row"><span class="who">${esc(c.name)}</span><span class="tag">${esc(modeOf(c))}</span><div class="grow" style="overflow-wrap:anywhere">${active}${paused}
      ${p?.finished?.length ? `<details><summary>완성 · ${p.finished.length}개</summary>${p.finished.map(esc).join(" · ")}</details>` : ""}${details}</div></div>`;
  }).join("");
  const guarded = (pl) => typeof pl.protect === "boolean" ? pl.protect : /\b(base|home|hq|headquarters|camp|house|hut|cabin|workshop|lodge|tower|shelter)\b|기지|베이스|본부|캠프|우리\s*집|집$|오두막|통나무집|공방|산장|망루|대피소/i.test(pl.name || "");
  const places = (l.places || []).map((pl, i) => `<div class="life-row"><span class="grow">${esc(pl.name)} <span class="count">${pl.x}, ${pl.y}, ${pl.z}${pl.owner ? ` · ${esc(pl.owner)}` : ""}</span></span><button class="mv${guarded(pl) ? " on" : ""}" data-act="placeGuard" data-i="${i}" title="${guarded(pl) ? "보호 중: 주변을 파거나 부수지 않아요 (누르면 끔)" : "보호 꺼짐 (누르면 켬)"}" aria-label="${esc(pl.name)} 보호 ${guarded(pl) ? "끄기" : "켜기"}" aria-pressed="${guarded(pl)}">${ic(`<path d="M12 3l7 3v5c0 5-3.5 8.5-7 10-3.5-1.5-7-5-7-10V6z" ${guarded(pl) ? 'fill="currentColor" fill-opacity=".25"' : ""}/>`, 'style="width:17px;height:17px"')}</button><button class="mv" data-act="placeDel" data-i="${i}" title="장소 지우기" aria-label="${esc(pl.name)} 지우기">✕</button></div>`).join("");
  // v0.59.3: bonds (friend / free roles) - each one's own view, kept until something happens; ✕ forgets one
  const bondRows = bodies.flatMap((c) => Object.entries((l.bonds || {})[c.name.toLowerCase()] || {}).map(([n, b]) => `<div class="life-row"><span class="who">${esc(c.name)}</span><span class="grow">→ ${esc(n)}: ${esc(b.text)}</span><button class="mv" data-act="bondDel" data-k="${esc(c.name.toLowerCase())}" data-n="${esc(n)}" title="이 관계 잊기" aria-label="${esc(c.name)}의 ${esc(n)} 관계 지우기">✕</button></div>`)).join("");
  const anyFree = bodies.some((c) => (c.mode || mc.companionMode) === "free" || (c.mode || mc.companionMode) === "friend");
  const secret = (l.pranks || []).filter((x) => !x.found);
  const nProj = bodies.filter((c) => (l.projects || {})[c.name.toLowerCase()]?.text).length;
  const pending=l.loanPending;
  return `<summary>각자 하는 일 · 장소 <span class="count">${[nProj ? `프로젝트 ${nProj}` : "", (l.places || []).length ? `장소 ${l.places.length}` : ""].filter(Boolean).join(" · ")}</span></summary>
    <div class="goal-list">${projRows || `<p class="hint">몸으로 등장하는 캐릭터가 없어요.</p>`}
      ${pending ? `<div class="notice warn">대여 결과 대기 · ${esc(pending.names[1])} → ${esc(pending.names[0])} · ${esc(pending.desc)}
        <p>1분이 지나도 응답이 없으면 두 사람의 소지품을 확인하고 결과를 기록할 수 있어요.</p>
        <button class="btn small" data-act="loanResult" data-moved="yes">이동 확인</button>
        <button class="btn small" data-act="loanResult" data-moved="no">이동하지 않음</button></div>` : ""}
      ${bondRows || anyFree ? `<h4 class="life-h">관계</h4>${bondRows || `<p class="hint" style="margin:0">아직 없어요. 친구 · 자유 역할 동료는 캐릭터 설정과 겪은 일로 서로(그리고 나)에 대한 마음을 정해 두고 그대로 행동해요 (좋아함 · 라이벌 · 서운함…).</p>`}` : ""}
      <h4 class="life-h">장소</h4>${places || `<p class="hint" style="margin:0">아직 없어요. 게임 채팅에 <code>!여기 이름</code>을 치면 내 자리가 저장돼요. 이름에 기지 · 집 · base가 들어가면 보호가 켜져요. 방패 버튼이나 게임 채팅 <code>!보호 [장소]</code>로 켜고 꺼요.</p>`}
      ${(S.status?.aside || []).length ? `<p class="hint" data-testid="coords-aside" style="margin:4px 0 0">다른 월드 것은 따로 보관 중이에요. 그 월드로 들어가면 다시 써요: ${S.status.aside.map((x) => `${esc(x.label || "예전 월드")} (장소 ${x.places} · 상자 ${x.chests})`).join(", ")}</p>` : ""}
      ${secret.length ? `<details class="spoiler"><summary>숨은 장난 ${secret.length}개 보기 (스포일러)</summary>${secret.map((x) => `<div class="count">${esc(x.who)}: ${esc(x.what)}</div>`).join("")}</details>` : ""}</div>`;
}
async function saveLife(field) {
  const world=S.config.world;
  const r=await api("PUT","/api/life",{world,[field]:S.life[field]});
  if (world!==S.config.world) return;
  S.life=r.life;
  const box = $("#lifeBox"); if (box) box.innerHTML = lifeHtml();
}
async function saveGoals() {
  const world=S.config.world;
  const r=await api("PUT","/api/goals",{world,goals:S.goals});
  if (world!==S.config.world) return;
  S.goals=r.goals;
  const box = $("#goalsBox"); if (box) box.innerHTML = goalsHtml();
}
// v0.47.3: the hub met a Minecraft world it does not know (or one tied to another save while this one was chosen by hand)
function worldAskHtml() {
  const a = S.config.game.mode === "minecraft" && S.status?.worldAsk;
  if (!a) return "";
  const current = S.config.world, saves = S.saves || [];
  const others = saves.filter(s => s.game === "minecraft" && s.name !== current && s.name !== a.owner);
  const pack = a.key?.split("/")[0] || "";
  const world = a.name || a.label;
  const finalSound = name => /[가-힣]$/.test(name) ? (name.charCodeAt(name.length - 1) - 0xac00) % 28 : 0;
  const copula = name => finalSound(name) ? "이에요" : "예요";
  const ownerEnding = [0, 8].includes(finalSound(a.owner || "")) ? "로" : "으로";
  const base = (world.trim() || "새 세이브").slice(0, 60);
  let suggested = base;
  for (let n = 2; saves.some(s => s.name === suggested); n++) {
    const suffix = " " + n;
    suggested = base.slice(0, 60 - suffix.length) + suffix;
  }
  const newName = `<label class="world-name">새 세이브 이름<input id="worldNewName" type="text" maxlength="60" value="${esc(suggested)}"></label>`;
  const create = `<button class="btn${a.owner ? "" : " primary"}" data-act="worldAnswer" data-a="new">새 세이브 만들기</button>`;
  return `<section class="world-ask" data-testid="world-ask" aria-labelledby="worldQuestion">
    <div class="world-heading">
      <div><b>세이브 선택</b>${pack ? " · " + esc(pack) : ""}</div>
      <h2 id="worldQuestion">‘${esc(world)}’에서 ${a.owner ? "하던 이야기를 이어갈까요?" : "새 이야기를 시작할까요?"}</h2>
      <p>${a.owner ? `이 월드에 연결된 세이브는 <b>${esc(a.owner)}</b>${copula(a.owner)}. 지금 선택한 세이브는 <b>${esc(current)}</b>${copula(current)}.`
        : `처음 여는 월드예요. 새 세이브를 만들면 <b>${esc(current)}</b>의 기억과 관계는 따로 보관돼요.`}</p>
    </div>
    <div class="world-options">
      ${a.owner ? "" : newName}
      <div class="world-actions">
        ${a.owner ? `<button class="btn primary" data-act="worldAnswer" data-a="pick" data-name="${esc(a.owner)}">‘${esc(a.owner)}’${ownerEnding} 이어하기</button>` : create}
        <button class="btn" data-act="worldAnswer" data-a="once">이번만 ‘${esc(current)}’ 사용</button>
        <button class="btn ghost world-more" data-act="worldMore" aria-controls="worldChoices" aria-expanded="false">다른 선택 보기<span class="l-fold"></span></button>
      </div>
      <p class="hint">‘이번만’을 고르면 월드와 세이브의 연결은 바뀌지 않아요.</p>
      <div id="worldChoices" hidden>
        <div class="world-choice">
          <span class="l-t"><b>지금 세이브의 기억과 관계 이어가기</b><small>이 월드를 ‘${esc(current)}’에 연결해요. 이전 월드의 장소와 상자 위치는 따로 보관해요.</small></span>
          <button class="btn small" data-act="worldAnswer" data-a="link">‘${esc(current)}’에 연결</button>
        </div>
        ${others.length ? `<div class="world-choice">
          <label class="l-t">다른 세이브에 연결<select id="worldPick">${others.map(s => `<option>${esc(s.name)}</option>`).join("")}</select></label>
          <button class="btn small" data-act="worldAnswer" data-a="pickSel">고른 세이브에 연결</button>
        </div>` : ""}
        ${a.owner ? `<div class="world-choice"><div class="l-t"><b>별도의 이야기 시작하기</b><small>기존 세이브를 남겨 두고 새 세이브에 이 월드를 연결해요.</small>${newName}</div>${create}</div>` : ""}
      </div>
    </div>
  </section>`;
}
// v0.135.0: the same question on every other page and in the browser tab's name, until it is answered
function drawWorldBar() {
  const a = S.config.game.mode === "minecraft" && S.status?.worldAsk, bar = $("#worldBar");
  document.title = `${a ? "⚠ 세이브 확인 · " : ""}${pageNames()[tab] || "플레이"} · 컴패니언 허브`;
  if (!bar) return;
  const html = a && tab !== "play" ? `<span><b>세이브와 월드가 안 맞아요</b> 지금 연 월드: ${esc(a.label)} · 지금 세이브: ${esc(S.config.world)}</span><button class="btn small primary" data-act="worldGo">세이브 고르기</button>` : "";
  if (bar._html !== html) { bar._html = html; bar.innerHTML = html; }
  bar.hidden = !html;
}
const PZ_SKILLS=[["Strength","근력"],["Fitness","체력"],["Axe","도끼"],["Blunt","긴 둔기"],["SmallBlunt","짧은 둔기"],["LongBlade","긴 날붙이"],["SmallBlade","짧은 날붙이"],["Spear","창"],["Maintenance","정비"],["Aiming","조준"],["Reloading","재장전"],["Doctor","응급 처치"],["Agriculture","농사"],["Husbandry","축산"]];
// body = strength and fitness, rest = everything else
const PZ_PRESETS={start:["보통 사람",5,1],used:["살아남은 사람",6,3],good:["베테랑",8,6]};
function zomboidPanel() {
  const voice=S.status.pz?.voice;   // v0.113.0: voice = nobody has a body
  const buttons=[["call","동료 부르기"],["follow","따라와"],["wait","대기"],["guard","호위"],["backup","후방 지원"],["heal","치료"],["items","소지품"],["give","짐 맡기기"]];
  return `<section id="pzPanel" aria-label="Stay With Me 동료">
    <div class="rail-t">바로 하기</div>
    <div id="pzState"></div>
    <div id="pzOrders" class="quick" hidden>${voice ? `<button type="button" class="btn small" data-act="pzOrder" data-pz="bye" disabled>동료 돌려보내기</button><span class="watchNote">게임에 Stay With Me 동료가 있어요. 허브와는 상관없이 움직여요.</span>` : buttons.map(([key,label])=>`<button type="button" class="btn small" data-act="pzOrder" data-pz="${key}" disabled>${label}</button>`).join("")}</div>
    <button type="button" class="btn small ghost" id="pzHow" data-act="pzHelp">연결 안내</button>
  </section>`;
}
let pzSkillsSeen="";
function updateZomboid() {
  const el=$("#pzState"), z=S.status.pz;
  if(!z) return;
  if (el) {
  const mode=({follow:"동행",wait:"대기",home:"집",rest:"휴식"})[z.mode] || "";
  el.textContent=z.voice ? (!S.characters.some(c=>c.enabled!==false) ? "캐릭터에서 함께할 친구를 골라 주세요" : !S.status.active ? "싱글플레이 · 세션을 시작하세요" :
    !z.online ? z.message : ["내 게임과 연결됨",z.hp?"내 체력 "+z.hp:"",z.details?"부상 · 아이템 전달 중":"보조 모드 응답 없음"].filter(Boolean).join(" · ")) :
    !S.characters.some(c=>c.id===z.id && c.enabled!==false) ? "캐릭터에서 몸으로 참여할 동료를 골라 주세요" : !S.status.active ? "싱글플레이 · 세션을 시작하세요" :
    !z.online ? z.message : [z.gameName, z.alive?mode || "동행 중":"동료 없음",z.hp?"내 체력 "+z.hp:"",z.alive && z.dist?z.dist+"칸":"",z.details?"부상 · 아이템 전달 중":"보조 모드 응답 없음"].filter(Boolean).join(" · ");
  $("#pzOrders").hidden=!z.online || z.voice && !z.alive;
  $("#pzHow").hidden=z.online;
  }
  for(const b of document.querySelectorAll("[data-pz]")) b.disabled=!z.online || (b.dataset.pz!=="call" && !z.alive);
  for(const b of document.querySelectorAll("[data-pzhelp]")) b.disabled=!z.helper || !z.alive && !z.voice;
  const home=$("#pzHomeState");
  if(home) home.textContent=!z.helper ? "보조 모드 1.3의 응답이 있어야 쓸 수 있어요" : z.home==="none" ? "아직 집이 없어요. 집으로 쓸 건물 안에서 눌러 주세요" : z.auto ? "집에서 스스로 일하는 중" : z.home==="in" ? "집에 있어요" : "집이 정해져 있어요";
  // what the game says, unless a number is being changed
  const skills=JSON.stringify(z.skills||null);
  if(z.skills && skills!==pzSkillsSeen) { pzSkillsSeen=skills; for(const i of document.querySelectorAll("[data-pzskill]")) i.value=z.skills[i.dataset.pzskill] ?? 0; }
}
async function pzRequest(action,extra={}) {
  return api("POST","/api/zomboid",{world:S.config.world,sessionId:S.status.sessionId,action,...extra});
}
// Zomboid: the one with the body first, then the friends on the call
const playCast = () => {
  const on = S.characters.filter((c) => c.enabled !== false);
  if (S.config.game.mode !== "zomboid") return on;
  if (S.status.pz?.voice) return on;
  const body = on.find((c) => c.id === S.status.pz?.id);
  return body ? [body, ...on.filter((c) => c !== body)] : [];
};
const SVG_SOUND = '<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/>';
function emptyFeedHtml() {
  const on = S.status.active, mode = S.config.game.mode, cast = playCast().slice(0, 6);
  return `<div class="empty">${cast.length ? `<div class="party">${cast.map((c) => charFace(c, 58)).join("")}</div>` : ""}<b>${on ? "대화를 시작해 보세요" : "오늘도 같이 놀까요?"}</b>
    <span>${!on ? "세션을 시작하면 캐릭터들이 " + (filmOn() ? "영화를" : "게임을") + " 보면서 함께 이야기해요." : mode === "zomboid" ? "게임에서 T를 누르거나 아래 칸에서 말을 걸어 보세요." : mode === "sims" ? "아래 칸에서 말을 걸거나, 게임 명령 창에 hub 다음에 할 말을 적어 보세요." : S.status.film?.on ? "친구들이 영화를 같이 봐요. 아래 칸이나 영상 위에서 말을 걸어 보세요." : mode === "general" ? "캐릭터들은 내 플레이를 관전해요. 화면을 공유하기 전에도 채팅할 수 있어요." : "마인크래프트 채팅(T)이나 아래 칸에서 말을 걸어 보세요."}</span>
    ${on || !playReady() ? "" : `<button type="button" class="btn primary" data-act="sessionToggle">세션 시작하기</button>`}</div>`;
}
const playReady = () => S.config.llm.connections.length && S.characters.some((c) => c.enabled !== false);
/** v0.127.0: what the streaming button shows while a window is shared or a film runs. */
function castHtml() {
  const w = watchPanel.state(), film = S.status.film?.on && S.status.active;   // v0.140.0: nobody watches while the session is off
  return `${ic('<rect x="3" y="4.5" width="18" height="12.5" rx="3"/><path d="M10.2 8v5.4l4.6-2.7z" fill="currentColor" stroke="none"/><path d="M8.5 20.5h7"/>')}${w.live ? "<span>공유 중</span>" : w.on ? "<span>공유 준비</span>" : film ? "<span>같이 보는 중</span>" : ""}`;
}
let playMenu = "";   // the menu that is open stays open when the page is drawn again
function workMenuHtml() {
  if (!S.status.workGuard || !S.config.game.minecraft.modBridge) return "";
  return '<button type="button" data-act="workPause">동료 작업 모두 긴급정지</button>';
}
function workGuardHtml() {
  const g = S.status.workGuard;
  if (!g) return "";
  const quiet = g.quiet ? '<div class="strip need"><span class="grow">게임 상태가 30초 넘게 오지 않아 새 작업을 보류했어요.<small>일시정지나 로딩 중이면 기다려 주세요. 게임이 응답하면 자동으로 다시 확인해요.</small></span><button type="button" class="btn small" data-act="workPause">모두 긴급정지</button></div>' : "";
  return quiet + g.held.map(h => `<div class="strip need"><span class="grow"><b>${esc(h.name)}</b> · ${esc(h.why)}<small>${h.recovery ? new Date(h.until).toLocaleTimeString("ko-KR")+"에 자동 해제 · 실패한 작업은 잠시 건너뛰어요." : (h.manual ? "직접 재개할 때까지 정지" : new Date(h.until).toLocaleTimeString("ko-KR",{hour:"2-digit",minute:"2-digit"})+"까지 정지")+" · 중단한 일은 다시 부탁해 주세요."}</small></span>${h.recovery && !h.recovery.water ? "" : `<button type="button" class="btn small" data-act="workResume" data-name="${esc(h.name)}">재개</button>`}</div>`).join("");
}
async function workControl(pause, name = "") {
  try {
    const status = await api("POST", "/api/work-hold", {pause,name,world:S.config.world,sessionId:S.status.sessionId});
    if (status.n >= S.status.n) S.status = status;
    drawPlayLive();
  } catch (e) { toast(e.message,"error"); }
}
function renderPlay() {
  const cur = S.current, mode = S.config.game.mode, hidden = topHidden(), vol = Number(S.config.tts.volume ?? 100), talk = feedFilter() === "talk";
  const say = $("#sayText")?.value || "";   // what is being typed survives a redraw (the session starting, a save switch …)
  const menu = (key, label, inner, body, cls = "") => `<details class="menu play-menu" data-pm="${key}" ${playMenu === key ? "open" : ""}><summary class="icon-btn ${cls}" title="${label}" aria-label="${label}">${inner}</summary><div class="menu-b pm-${key}">${body}</div></details>`;
  main.innerHTML = `<div class="play${hidden ? " rail-off" : ""}">
    <section class="talk" aria-label="대화">
    <header class="play-head">
      <div class="grow"><h1>${esc(S.config.world)}</h1><div class="sub-line" id="playState"></div></div>
      ${mode === "general" ? `<div class="kind-row"><div class="seg small kind" role="radiogroup" aria-label="무엇을 같이 하나요">${[["game", "게임"], ["film", "영화 · 드라마"]].map(([k, t]) => `<button type="button" role="radio" data-act="kind" data-k="${k}" class="${(k === "film") === filmOn() ? "on" : ""}" aria-checked="${(k === "film") === filmOn()}">${t}</button>`).join("")}</div></div>` : ""}
      <div class="play-tools">
        ${menu("cast", "스트리밍", '<span id="castBtn" class="cast"></span>', `<section id="watchPanel" aria-label="화면 계속 공유하기"></section>${mode === "general" ? '<section id="filmPanel" aria-label="영화 · 드라마 같이 보기"></section>' : ""}`)}
        ${menu("sound", `소리 ${soundOn ? "켜짐" : "꺼짐"}`, ic(SVG_SOUND + (soundOn ? '<path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/>' : '<path d="M16 9.5l5 5M21 9.5l-5 5"/>')), `<div class="pm-row"><span class="l-t"><b>친구들 목소리</b><small>${S.config.tts.output === "pc" ? "PC 스피커로 나와요" : "이 브라우저에서 나와요"}</small></span><button type="button" class="btn small ${soundOn ? "on" : ""}" id="sound" aria-pressed="${soundOn}">${soundOn ? "켜짐" : "꺼짐"}</button></div>
          <div class="pm-row vol"><input type="range" id="volume" min="0" max="100" step="5" value="${vol}" aria-label="목소리 크기" title="목소리 크기 (모든 캐릭터)"><output id="volumeOut">${vol}%</output></div>`)}
        ${menu("more", "더 보기", ic(IC_MORE), `<button type="button" data-act="feedFilter" data-k="${talk ? "all" : "talk"}" aria-pressed="${talk}" title="활동 알림과 메모를 숨겨요 (사망 · 달성은 보여요)">${talk ? "활동 알림도 보기" : "대화만 보기"}</button><button type="button" data-act="trAuto" aria-pressed="${trAuto()}" title="친구들 말을 한국어로. 번역할 모델은 AI 모델에서 골라요">${trAuto() ? "자동 번역 끄기" : "자동 번역 켜기"}</button><div id="workMenu"></div><div id="convoMenu"></div><button type="button" data-act="goTab" data-tab="often">게임 설정 열기</button>`)}
        <button type="button" class="icon-btn ${hidden ? "" : "on"}" data-act="topToggle" aria-pressed="${!hidden}" title="${hidden ? "친구들 · 목표 보기" : "옆 패널 접기"}" aria-label="옆 패널">${ic('<rect x="3.5" y="5" width="17" height="14" rx="3"/><path d="M14.5 5v14"/>')}</button>
        <button type="button" class="btn ${S.status.active ? "" : "primary"}" id="toggle">${S.status.active ? "세션 종료" : "세션 시작"}</button>
      </div>
    </header>
    <div id="convoLine"></div>
    <div id="workGuard" aria-live="polite"></div>
    ${mode === "minecraft" ? `<div id="scriptAlert" style="display:contents">${stripHtml()}</div>` : stripHtml()}
    <div id="worldAsk"></div>
    ${playReady() ? "" : `<div class="notice warn row nowrap"><span class="grow">처음이라면: 대화 모델 하나와 캐릭터 하나만 있으면 시작할 수 있어요.</span><button class="btn small primary" data-act="wizOpen">시작 안내</button></div>`}
    <div class="feed${talk ? " talk-only" : ""}" id="feed" aria-live="polite">${cur?.entries?.length ? feedHtml(cur.entries, cur.id) : emptyFeedHtml()}</div>
    <div class="typing" id="typing" ${S.status.busy ? "" : "hidden"}><span></span><span></span><span></span> 캐릭터들이 생각하는 중</div>
    <div id="notices">${notices.map((n) => `<div class="notice ${n.level}">${esc(n.text)}</div>`).join("")}</div>
    <form class="composer" id="sayForm"><button type="button" class="icon-btn shot" id="shotBtn" data-act="shotOnce" title="지금 화면 한 번 보여 주기" aria-label="지금 화면 한 번 보여 주기">${ic('<path d="M4 8.5a2 2 0 0 1 2-2h2l1.4-2h5.2L16 6.5h2a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><circle cx="12" cy="12.5" r="3.3"/>')}</button><span id="sayAs"></span><input type="text" id="sayText" value="${esc(say)}" placeholder="말을 걸어 보세요. 비워 두고 보내면 캐릭터들이 먼저 말해요." autocomplete="off" aria-label="캐릭터들에게 말하기"><button class="send" title="보내기 (비어 있으면 캐릭터들이 먼저 말해요)" aria-label="보내기"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button></form>
    </section>
    <aside class="top rail" aria-label="친구들" ${hidden ? "hidden" : ""}>
      <div class="rail-h"><h2>친구들</h2>${railWide() ? "" : `<button type="button" class="icon-x" data-act="topToggle" aria-label="옆 패널 닫기">${ic('<path d="M6 6l12 12M18 6L6 18"/>')}</button>`}</div>
      <div class="mates" id="mates"></div>
      <div id="quick">${quickHtml()}</div>
      <details class="goals" id="goalsBox" ${localStorage.getItem("hub-goals-open") !== "0" ? "open" : ""}>${goalsHtml()}</details>
      <div class="opens" id="opens"></div>
    </aside>
  </div>`;
  drawPlayLive();
  simsPanel.sayHint();
  updateZomboid();
  const feed = $("#feed");
  feed.scrollTop = feed.scrollHeight;
  // a strip that comes a moment later takes height from the talk: whoever was at its end stays there
  feedSize?.disconnect(); let tall = feed.clientHeight, end = true;
  feed.addEventListener("scroll", () => { if (feed.clientHeight === tall) end = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80; }, { passive: true });
  feedSize = new ResizeObserver(() => { tall = feed.clientHeight; if (end) feed.scrollTop = feed.scrollHeight; }); feedSize.observe(feed);
}
let feedSize = null;
document.addEventListener("toggle", (e) => { const k = e.target.dataset?.pm; if (k) playMenu = e.target.open ? k : playMenu === k ? "" : playMenu; if (k && e.target.open) menuFits(e.target); }, true);
/** v0.147.0: with the friends beside it the play screen is narrow, and a wide menu went under the bar on the left. */
function menuFits(menu = document.querySelector(".play-menu[open]")) { const b = menu && $(".menu-b", menu); if (!b) return; b.style.translate = ""; const over = main.getBoundingClientRect().left + 8 - b.getBoundingClientRect().left; if (over > 0) b.style.translate = `${Math.round(over)}px 0`; }

// v0.44: room for the chat box: the side panel can be folded, and the box can show talk only.
// v0.94.4: in a narrow window the panel lies over the chat, so it starts closed there and is not remembered.
const railWide = () => window.innerWidth > 1080;
let railOver = false;
const topHidden = () => railWide() ? localStorage.getItem("hub-top-hidden") === "1" : !railOver;
const feedFilter = () => localStorage.getItem("hub-feed") === "talk" ? "talk" : "all";
function appendEntry(e) {
  if (!S.current || S.current.id !== S.status.sessionId) S.current = { id: S.status.sessionId, entries: [] };
  const list = S.current.entries, prev = list.at(-1);
  list.push(e);
  const feed = $("#feed");
  if (tab !== "play" || !feed) return;
  if ($(".empty", feed)) feed.innerHTML = "";
  const near = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
  const last = feed.lastElementChild;
  if (!isQuiet(e)) feed.insertAdjacentHTML("beforeend", entryHtml(e, S.current.id, follows(prev, e)));
  else if (last?.matches(".run")) {
    const box = $(".run-b", last);
    box.insertAdjacentHTML("beforeend", entryHtml(e, S.current.id));
    $("summary", last).innerHTML = runHead(box.children.length, e.text);
  } else {
    const tail = [];
    for (let k = list.length - 1; k >= 0 && isQuiet(list[k]) && tail.length < 3; k--) tail.unshift(list[k]);
    if (tail.length === 3) { feed.lastElementChild.remove(); feed.lastElementChild.remove(); feed.insertAdjacentHTML("beforeend", runHtml(tail, S.current.id)); }
    else feed.insertAdjacentHTML("beforeend", entryHtml(e, S.current.id));
  }
  if (near) feed.scrollTop = feed.scrollHeight;
}

// ---------- characters tab ----------
function providerOptions() {
  return [["", "기본 음성 연결 사용"], ...S.config.tts.providers.map((p) => [p.id, p.name || p.type])];
}
function effProvider(c) { return c.voice?.provider || S.config.tts.defaultProvider || S.config.tts.providers[0]?.id || ""; }
function voiceName(c) { const v = (lists["v_" + effProvider(c)] || []).find((x) => x.id === c.voice?.voice); return v ? `<span class="count">${esc(v.name)}</span>` : ""; }
// ---------- characters: card list + detail (v0.20) ----------
let openChar = "";                 // id of the character whose details are open
const openGrp = new Set(["main"]); // detail groups the user opened (kept across re-renders)
const charCols = () => Math.min(3, Math.max(1, Number(localStorage.getItem("hub-char-cols")) || 2));
const charOpenMode = () => ["inline", "side", "modal"].includes(localStorage.getItem("hub-char-open")) ? localStorage.getItem("hub-char-open") : "side";
const MODE_SHORT = { helper: "도우미", friend: "친구", free: "자유" };
/** Avatar: the skin's face when the character has one, else the first letter. */
function charFace(c, size = 40) {
  if (c.skin) {
    const url = `/skins/${encodeURIComponent(c.id)}.png?v=${encodeURIComponent(c.skin)}`;
    return `<div class="av face" style="width:${size}px;height:${size}px;background-image:url('${url}'),url('${url}');background-size:${size * 8}px auto,${size * 8}px auto;background-position:-${size * 5}px -${size}px,-${size}px -${size}px" aria-hidden="true"></div>`;
  }
  return `<div class="av" style="--h:${hue(c.name)};width:${size}px;height:${size}px;font-size:${Math.round(size * 0.4)}px" aria-hidden="true">${esc([...String(c.name || "?")][0])}</div>`;
}

function bodyCast() {
  return S.characters.filter(c => c.enabled !== false && c.embodied);
}
function bodyNames() {
  return esc(bodyCast().map(c => c.name).join(", ")) || "없음";
}
function summonGuide() {
  if (S.config.game.mode !== "minecraft") return "";
  const mc = S.config.game.minecraft;
  if (!mc.modBridge) return '<p class="notice warn">몸으로 등장하려면 게임 연결에서 ‘모드를 허브에 연결’을 켜세요.</p>';
  const count = bodyCast().length;
  const limit = Number(lists.modSettings?.values?.maxSpawnedCompanionsPerPlayer);
  const over = limit > 0 && count > limit;
  return `<div class="cast-guide${over ? " over" : ""}">
    <div class="grow"><b>소환 대상 ${count}명${limit > 0 ? ` · 동시 소환 한도 ${limit}명` : ""}</b><br>
    ${over ? "한도보다 많아요. 다른 동료를 먼저 돌려보내거나, 게임을 끈 뒤 게임 연결의 ‘몸 모드 설정’에서 한도를 늘려 주세요." : "참여와 ‘게임 안에 몸으로 등장’을 켠 캐릭터를 게임에서 부를 수 있어요."}
    <details class="more"><summary>부르는 방법</summary>게임에서 H를 누르고 Refresh, 캐릭터 선택, Summon 순서로 눌러 주세요.</details></div>
  </div>`;
}
function pzRolePicker(c) {
  const body = c.id === S.status.pz?.id;
  const role = c.enabled === false ? "off" : body ? "body" : "voice";
  const options = [["off", "쉬기"], ["voice", "목소리만"], ["body", "몸으로"]];
  return `<div class="seg pz-roles" data-nopen role="group" aria-label="${esc(c.name)} 참여 방식">
    ${options.map(([value, label]) => {
      const selected = role === value;
      const why = value === "body" && !body && S.status.active ? "세션을 종료한 뒤 몸을 바꿀 수 있어요."
        : body && value === "voice" && S.status.active ? "세션을 종료한 뒤 바꿀 수 있어요."
        : body && value === "off" ? "먼저 ‘목소리만’으로 바꾸거나 다른 캐릭터를 ‘몸으로’ 선택하세요." : "";
      return `<button type="button" data-act="pzRole" data-id="${esc(c.id)}" data-role="${value}" aria-pressed="${selected}" class="${selected ? "on" : ""}" ${why && !selected ? `disabled title="${why}"` : ""}>${label}</button>`;
    }).join("")}
  </div>`;
}
function renderChars() {
  const inPlay = S.characters.filter((c) => c.enabled !== false);
  const total = inPlay.reduce((n, c) => n + tok(c.sheet) + tok(c.play || ""), 0);
  const cols = charCols(), mode = charOpenMode();
  if (openChar && !S.characters.some((c) => c.id === openChar)) openChar = "";
  const list = (title, rest, want) => {
    const rows = S.characters.map((c, i) => [c, i]).filter(([c]) => (c.enabled !== false) === want);
    return rows.length ? `<div class="group-h">${title} <span class="count">${rows.length}명${rest}</span></div><div class="char-grid cols-${cols}">${rows.map(([c, i]) => mode === "inline" && openChar === c.id
      ? `<section class="card cdetail inline" id="charDetail">${charDetail(c, i)}</section>`
      : charCard(c, i)).join("")}</div>` : "";
  };
  const intro = S.config.game.mode === "zomboid"
    ? `<b>${esc(S.config.world)}</b>에서 ${S.status.pz?.voice ? "지금은 모두 목소리만으로 함께해요. 한 명을 ‘몸으로’ 바꿀 수도 있어요." : "몸으로 함께할 동료는 한 명, 목소리로는 여러 명이 참여할 수 있어요. 모두 ‘목소리만’으로 두어도 돼요."} ${S.status.active ? "몸을 바꾸려면 세션을 종료하세요." : S.status.pz?.voice ? "" : "다른 캐릭터에게 몸을 주면 이전 동료는 쉬어요."}`
    : `누구와 놀지 스위치로 골라요. 참여 여부는 세이브(<b>${esc(S.config.world)}</b>)마다 따로 기억돼요.`;
  main.innerHTML = pageHead("캐릭터", intro, `
      <details class="menu" id="charView"><summary class="btn">보기</summary><div class="menu-b">
        <div class="menu-f">한 줄에<div class="seg small" role="radiogroup" aria-label="한 줄에 몇 개">${[1, 2, 3].map((n) => `<button data-charcols="${n}" class="${cols === n ? "on" : ""}" role="radio" aria-checked="${cols === n}" title="한 줄에 ${n}개">${n}명</button>`).join("")}</div></div>
        <div class="menu-f">눌렀을 때<div class="seg small" role="radiogroup" aria-label="자세히 여는 방식">${[["side", "옆 패널"], ["inline", "펼치기"], ["modal", "창"]].map(([k, t]) => `<button data-charmode="${k}" class="${mode === k ? "on" : ""}" role="radio" aria-checked="${mode === k}">${t}</button>`).join("")}</div></div></div></details>
      <button class="btn primary" data-act="addChar">새 캐릭터</button>`) + charTabs() + `
    <div id="summonGuide">${summonGuide()}</div>
    ${S.characters.length ? "" : `<div class="card empty">아직 캐릭터가 없어요. 오른쪽 위 '새 캐릭터'로 첫 친구를 만들어 주세요.</div>`}
    ${list("함께하는 중", ` · 설정 합계 ${tokLabel(total)}`, true)}${list("쉬는 중", "", false)}`;
  if (S.config.game.mode === "minecraft" && !lists.modSettings) loadModSettings();
  renderCharPanel();
}
function charRole(c) {
  const mode = S.config.game.mode;
  if (mode === "zomboid") return c.enabled === false ? "쉬는 중" : S.status.pz?.id === c.id ? "생존자 동료" : "목소리로 함께";
  if (mode !== "minecraft") return mode === "general" ? "함께 보는 관전자" : S.status.sims?.neighbors?.[c.id] ? `게임 속 이웃${S.status.sims.neighbors[c.id].name ? " · " + S.status.sims.neighbors[c.id].name : ""}` : S.status.sims?.bodies[c.id] ? `${S.status.sims.bodies[c.id].name}을(를) 맡음` : "목소리로 함께";
  if (!c.embodied) return "채팅으로 함께";
  return `몸으로 함께 · ${MODE_SHORT[c.mode] || MODE_SHORT[S.config.game.minecraft.companionMode] || "도우미"}`;
}
function charCard(c, i) {
  const on = c.enabled !== false, empty = !String(c.sheet || "").trim();   // v0.127.0: the description shows after a click
  return `<article class="ccard ${on ? "" : "off"} ${openChar === c.id ? "sel" : ""}" data-charopen="${esc(c.id)}" tabindex="0" aria-label="${esc(c.name)} 자세히">
    <div class="ccard-top">${charFace(c, 56)}
      <div class="grow"><div class="ccard-name">${esc(c.name)}</div><div class="ccard-sub">${empty ? "설명이 비어 있어요" : charRole(c)}</div></div>
      ${S.config.game.mode === "zomboid" ? "" : `<label class="switch" title="대화에 참여" data-nopen><input type="checkbox" data-bind="characters.${i}.enabled" data-rerender="1" ${on ? "checked" : ""} aria-label="${esc(c.name)} 참여"><span></span></label>`}</div>
    ${S.config.game.mode === "zomboid" ? pzRolePicker(c) : ""}
  </article>`;
}
const grp = (key, title, sub, body, extra = "") => `<details class="grp ${extra}" data-grp="${key}" ${openGrp.has(key) ? "open" : ""}><summary><span class="grp-t">${title}</span>${sub ? `<span class="count">${sub}</span>` : ""}</summary><div class="grp-b">${body}</div></details>`;
function charDetail(c, i) {
  const prov = providerById(effProvider(c));
  const voiceSub = c.voice?.voice ? esc(c.voice.voice) : `기본 목소리${prov ? ` · ${esc(prov.name || prov.type)}` : ""}`;
  const barks = (S.barks || {})[c.id] || [];
  return `<div class="cd-head">${charFace(c, 64)}
      <div class="grow char-id"><input type="text" class="name" data-bind="characters.${i}.name" value="${esc(c.name)}" aria-label="이름">
        <div class="count">${charRole(c)} · 설정 <span id="cnt${i}">${countLabel(c.sheet)}</span></div></div>
      ${S.config.game.mode === "zomboid" ? "" : `<label class="switch" title="이 캐릭터를 대화에 참여시키기"><input type="checkbox" data-bind="characters.${i}.enabled" data-rerender="1" ${c.enabled !== false ? "checked" : ""}><span></span> 참여</label>`}
      <button class="icon-x" data-act="charClose" title="닫기" aria-label="닫기"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
    <div class="cd-main">
      ${S.config.game.mode === "zomboid" ? `<div class="cd-block"><div class="cd-block-h"><h3>좀보이드 참여 방식</h3></div>
        ${pzRolePicker(c)}
        <p class="hint">${S.status.active ? "몸을 바꾸려면 세션을 종료하세요." : S.status.pz?.voice ? "지금은 모두 목소리만으로 함께해요." : "다른 캐릭터를 ‘몸으로’ 선택하면 이전 동료는 쉬어요. 몸이 있는 동료를 ‘목소리만’으로 바꾸면 모두 목소리로만 함께해요."} 목소리만 참여하는 친구는 게임 밖에서 함께 대화해요.</p></div>` : ""}
      <div class="cd-block"><div class="cd-block-h"><h3>캐릭터 설정</h3><span class="count">성격, 말투, 나와의 관계</span></div>
        ${altBar(c, i)}
        <textarea rows="11" data-bind="characters.${i}.sheet" data-count="#cnt${i}" placeholder="성격, 말투, 플레이어와의 관계 등">${esc(c.sheet)}</textarea></div>
      <div class="cd-block"><div class="cd-block-h"><h3>게임하는 사람으로서</h3><span class="count">플레이 버릇과 친해지는 방식. 버전을 바꿔도 그대로 남아요</span></div>
        <textarea rows="8" data-bind="characters.${i}.play" placeholder="예: Plays from Los Angeles. 말이 짧고 자주 딴 길로 샘. 미안하면 말 대신 재료를 갖다 줌.">${esc(c.play || "")}</textarea></div>
      ${S.config.game.mode==="minecraft" ? `<div class="cd-block"><div class="cd-block-h"><h3>게임 속 역할</h3></div>
        <div class="grid">
          <div class="f"><span>몸</span><label class="switch" title="몸을 움직이는 모드가 연결됐을 때만 쓰여요"><input type="checkbox" data-bind="characters.${i}.embodied" data-rerender="1" ${c.embodied ? "checked" : ""}><span></span> 게임 안에 몸으로 등장</label></div>
          ${c.embodied ? field("역할", `characters.${i}.mode`, { options: [["", `게임 설정 따르기 (${MODE_LABEL[S.config.game.minecraft.companionMode] || "도우미"})`], ["helper", "도우미 · 시키는 일 먼저"], ["friend", "친구 · 자기 프로젝트도 함"], ["free", "자유 · 자기 캐릭터대로 (관계에 따라 행동)"]], rerender: true }) : `<p class="hint" style="margin:auto 0 8px">몸을 끄면 채팅으로 참여해요. 두 경우 모두 내가 공유한 화면을 볼 수 있어요. 몸으로 등장하면 역할(도우미 · 친구 · 자유)을 고를 수 있어요.</p>`}
        </div>
        ${c.embodied && c.enabled !== false && S.config.game.minecraft.modBridge ? `<p class="hint">저장 후 게임에서 H → Refresh → Summon으로 직접 소환하세요.${S.bridge?.chat?.installed && S.config.game.minecraft.chatCommands !== false && S.config.game.minecraft.allowTeleport !== false ? ` 채팅에 <code>!불러 ${esc(c.name)}</code>를 입력해도 돼요. 하던 일을 멈추고 내 옆으로 옵니다.` : ""}</p>` : ""}
        </div>` : S.config.game.mode === "zomboid" ? "" : `<div class="cd-block"><div class="cd-block-h"><h3>${S.config.game.mode==="general"?"관전자":"심즈에서"}</h3></div>
          <p class="hint">${S.config.game.mode==="general"?"내가 플레이하는 게임을 지켜보며 대화해요. 게임 이름과 설명은 스트리밍 설정의 화면 인식에서 정해요.":"가족의 심 하나를 맡아 함께 놀아요. 누가 어떤 심을 맡을지는 플레이 화면에서 친구 이름을 눌러 정하고, 심을 맡지 않은 친구는 목소리로 함께해요."}</p></div>`}
    </div>
    <div class="cd-more"><div class="cd-more-h">더 꾸미기</div>
      ${grp("voice", "목소리", voiceSub, `
        <div class="grid">
          <label class="f"><span>음성 연결</span><select data-bind="characters.${i}.voice.provider">${providerOptions().map(([v, t]) => `<option value="${esc(v)}" ${c.voice?.provider === v ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>
          <label class="f"><span>목소리</span><div class="row nowrap"><input type="text" class="grow" style="width:auto" list="vl_${i}" data-bind="characters.${i}.voice.voice" value="${esc(c.voice?.voice)}" autocomplete="off"><button class="btn small" data-act="fetchVoices" data-i="${i}" title="이 음성 연결의 목소리 목록 불러오기">목록</button></div>${datalist("vl_" + i, lists["v_" + effProvider(c)])}${voiceName(c)}<small class="help">목록에서 고르거나 ID를 입력해요. 비우면 기본 목소리예요.</small></label>
          ${field("이 캐릭터 목소리 크기 (%)", `characters.${i}.voice.volume`, { kind: "num", options: [100, 90, 80, 70, 60, 50, 40, 30].map((v) => [String(v), `${v}%${v === 100 ? " (기본)" : ""}`]) })}
          <div class="f end"><button class="btn" data-act="voiceTest" data-i="${i}">▶ 들어보기</button></div>
        </div>
        <p class="hint" style="margin:10px 0 0">목소리 복제는 Fish Audio · Inworld 웹사이트에서 하고, 만든 목소리를 '목록'에서 골라요.</p>`)}
      ${grp("alias", "부르는 이름", c.aliases ? esc(c.aliases) : "없음", field("부르는 이름 (별명)", `characters.${i}.aliases`, { placeholder: "예: Steve, 스티브", note: "쉼표로 구분 · 채팅에서 이 이름으로 부르면 해당 캐릭터가 대답해요" }))}
      ${grp("barks", "돌려쓰는 대사 · TTS", `${barks.length}개 (녹음 ${barks.filter((b) => b.file).length}개)${c.barksPrompt === false ? " · 프롬프트에 안 넣음" : ""}`, barksHtml(c, true, i))}
      ${S.config.game.mode==="minecraft" && c.embodied ? grp("skin", "스킨", c.skin ? "입힘" : "기본 모습", skinHtml(c, i)) : ""}
      ${grp("danger", "삭제", "", `<div class="row"><span class="hint grow" style="margin:0">캐릭터와 설정이 허브에서 지워져요.</span><button class="btn small danger" data-act="delChar" data-i="${i}">이 캐릭터 삭제</button></div>`, "danger")}
    </div>`;
}
/** The side panel / window for the open character (the inline view is part of the list). */
function renderCharPanel() {
  let drawer = $("#drawer");
  const mode = charOpenMode();
  const i = S.characters.findIndex((c) => c.id === openChar);
  const show = tab === "chars" && i >= 0;
  if (!drawer) { drawer = document.createElement("div"); drawer.id = "drawer"; drawer.className = "drawer-wrap"; drawer.hidden = true; document.body.append(drawer); }
  const modal = $("#modal");
  if (show && mode === "side") {
    const keep = drawer.querySelector(".drawer")?.scrollTop || 0;
    drawer.innerHTML = `<div class="drawer-back" data-act="charClose"></div><aside class="drawer" role="dialog" aria-label="${esc(S.characters[i].name)} 설정" id="charDetail">${charDetail(S.characters[i], i)}</aside>`;
    drawer.hidden = false; drawer.querySelector(".drawer").scrollTop = keep;
  } else { drawer.hidden = true; drawer.innerHTML = ""; }
  if (show && mode === "modal") {
    const keep = modal.querySelector(".box")?.scrollTop || 0;
    modal.innerHTML = `<div class="box wide cdetail" role="dialog" aria-label="${esc(S.characters[i].name)} 설정" id="charDetail">${charDetail(S.characters[i], i)}</div>`;
    modal.hidden = false; modal.dataset.char = "1"; modal.querySelector(".box").scrollTop = keep;
  } else if (modal.dataset.char) { modal.hidden = true; modal.innerHTML = ""; delete modal.dataset.char; }
}
function openCharacter(id) {
  openChar = charOpenMode() === "inline" && openChar === id ? "" : id;
  render();
  if (openChar && charOpenMode() === "inline") $("#charDetail")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}
// ---------- several descriptions per character (alt, v0.18) ----------
function altBar(c, i) {
  const alts = Array.isArray(c.alts) ? c.alts : [];
  const cur = alts.find((a) => a.id === c.altId) || alts[0];
  const opts = alts.length ? alts.map((a) => `<option value="${esc(a.id)}" ${a === cur ? "selected" : ""}>${esc(a.name || "이름 없음")}</option>`).join("") : `<option>기본</option>`;
  return `<div class="preset-bar" style="margin:6px 0 8px"><span class="count">버전</span>
    <select data-altpick="${i}" aria-label="설명 버전" ${alts.length ? "" : "disabled"}>${opts}</select>
    <button class="btn small" data-act="altSaveAs" data-i="${i}" title="지금 설명을 새 이름의 버전으로 저장하고 그 버전으로 바꿔요">새 버전</button>
    <button class="btn small" data-act="altRename" data-i="${i}" ${alts.length ? "" : "disabled"}>이름 변경</button>
    <button class="btn small danger" data-act="altDelete" data-i="${i}" ${alts.length > 1 ? "" : "disabled"}>삭제</button></div>`;
}
/** Keep the shown text in the active version before switching / saving. */
function altSync(c) {
  if (!Array.isArray(c.alts) || !c.alts.length) return;
  const cur = c.alts.find((a) => a.id === c.altId) || c.alts[0];
  cur.sheet = c.sheet || "";
  c.altId = cur.id;
}
function altPick(i, id) {
  const c = S.characters[i];
  altSync(c);
  const next = (c.alts || []).find((a) => a.id === id);
  if (!next) return;
  c.altId = next.id; c.sheet = next.sheet || "";
  markDirty("characters"); render();
  toast(`${c.name}: '${next.name}' 설명으로 바꿨어요. 다음 대답부터 적용돼요.`, "ok");
}

// ---------- skins (v0.17) ----------
function skinHtml(c, i) {
  const src = c.skin ? `/skins/${encodeURIComponent(c.id)}.png?v=${encodeURIComponent(c.skin)}` : "";
  return `<div class="f" style="margin-top:10px"><span>스킨 <small>· 마인크래프트 스킨 PNG(64×64) · 몸이 있는 캐릭터에 입혀져요 (게임 연결 스크립트 업데이트 필요)</small></span>
    <div class="row nowrap" style="gap:8px;align-items:center">
      ${src ? `<img src="${src}" alt="" width="64" height="64" style="image-rendering:pixelated;border:1px solid var(--line,#ccc);border-radius:6px;background:#0001">` : `<span class="tag">기본 모습</span>`}
      <input type="file" accept="image/png" id="skin_${i}" style="width:auto" class="grow">
      <button class="btn small" data-act="skinUpload" data-i="${i}">파일로 입히기</button>
    </div>
    <div class="row nowrap" style="gap:8px;margin-top:6px">
      <input type="text" id="skinUrl_${i}" class="grow" style="width:auto" placeholder="PNG 주소(https://…) 또는 마인크래프트 닉네임">
      <button class="btn small" data-act="skinFetch" data-i="${i}">가져와서 입히기</button>
      ${src ? `<button class="btn small danger" data-act="skinClear" data-i="${i}">지우기</button>` : ""}
    </div></div>`;
}
// ---------- ready-made voice lines (돌려쓰는 대사) ----------
const openBarks = new Set();
const openAdv = new Set();      // character cards whose "advanced" fold is open (kept across re-renders)
const BARK_TAGS = { ack: "알겠어", done: "다 했어", no: "거절", greet: "인사", bye: "작별", thanks: "고마워", sorry: "미안", laugh: "웃음", surprise: "놀람", hurt: "아야", danger: "경고", wait: "기다려", come: "이리 와", praise: "칭찬", tease: "놀리기", bored: "심심", tired: "피곤", think: "생각 중", cheer: "환호", found: "발견" };
function barksHtml(c, bare = false, i = -1) {
  const list = (S.barks || {})[c.id] || [];
  const done = list.filter((b) => b.file).length;
  return `${bare ? "<div class=\"barks\">" : `<details class="barks" data-barks="${esc(c.id)}" ${openBarks.has(c.id) ? "open" : ""}><summary>돌려쓰는 대사 · ${list.length}개 (녹음 ${done}개)</summary>`}
    <p class="hint" style="margin:6px 0 10px">짧은 대사를 한 번만 녹음해 두고, 캐릭터가 그 대사를 그대로 말하면 TTS 없이 이 녹음을 틀어요 (무료 · 즉시). AI에게는 녹음된 대사 목록을 알려 주고, 간단한 반응은 여기서 골라 쓰라고 해요. 글을 고치면 그 줄의 녹음은 지워져요.</p>
    ${i >= 0 ? `<div class="checks" style="margin-bottom:10px"><label class="check"><input type="checkbox" data-bind="characters.${i}.barksPrompt" ${c.barksPrompt !== false ? "checked" : ""}> 대사 목록을 AI 프롬프트에 넣기 (끄면 AI는 목록을 모르고 매번 새로 말해요 · 풀 TTS를 쓸 땐 끄는 게 나아요 · 목록과 똑같은 말이 나오면 녹음은 그대로 틀어요)</label></div>` : ""}
    <div class="row" style="margin-bottom:10px;flex-wrap:wrap">
      <button class="btn small primary" data-act="barkSuggest" data-id="${esc(c.id)}">AI로 대사 24개 뽑기</button>
      <button class="btn small" data-act="barkAdd" data-id="${esc(c.id)}">직접 추가</button>
      <button class="btn small" data-act="barkVoiceAll" data-id="${esc(c.id)}" ${list.some((b) => !b.file) ? "" : "disabled"}>녹음 안 된 줄 모두 녹음 (${list.length - done})</button>
    </div>
    ${list.length ? "" : `<p class="hint" style="margin:0">아직 없어요. 'AI로 대사 뽑기'를 누르면 이 캐릭터 말투에 맞춰 목록을 만들어요. 마음에 안 드는 줄은 고치거나 지우고, 괜찮은 줄만 녹음하면 돼요.</p>`}
    ${list.map((b) => `<div class="row nowrap bark-row" style="gap:6px;margin-bottom:6px">
      <select data-bark="${esc(c.id)}|${esc(b.id)}|tag" style="width:96px" aria-label="상황">${[["", "기타"], ...Object.entries(BARK_TAGS)].map(([v, t]) => `<option value="${v}" ${b.tag === v ? "selected" : ""}>${t}</option>`).join("")}</select>
      <input type="text" class="grow" style="width:auto" data-bark="${esc(c.id)}|${esc(b.id)}|text" value="${esc(b.text)}" aria-label="대사">
      ${b.file ? `<button class="play-btn" data-play="/barks/${esc(c.id)}/${esc(b.file)}" title="듣기" aria-label="듣기">▶</button>` : `<span class="count" style="min-width:28px;text-align:center" title="아직 녹음 안 됨">–</span>`}
      <button class="btn small" data-act="barkVoice" data-id="${esc(c.id)}" data-bark-id="${esc(b.id)}">${b.file ? "다시 녹음" : "녹음"}</button>
      <button class="btn small danger" data-act="barkDel" data-id="${esc(c.id)}" data-bark-id="${esc(b.id)}" aria-label="삭제">✕</button>
    </div>`).join("")}
  ${bare ? "</div>" : "</details>"}`;
}
async function barkSave(id) { const r = await api("PUT", `/api/barks/${id}`, { items: (S.barks || {})[id] || [] }); (S.barks = S.barks || {})[id] = r.items; }
document.addEventListener("toggle", (e) => { const id = e.target.dataset?.barks; if (id) { if (e.target.open) openBarks.add(id); else openBarks.delete(id); } const adv = e.target.dataset?.adv; if (adv) { if (e.target.open) openAdv.add(adv); else openAdv.delete(adv); } }, true);
document.addEventListener("change", async (e) => {
  const key = e.target.dataset?.bark;
  if (!key) return;
  const [id, bid, field] = key.split("|");
  const b = ((S.barks || {})[id] || []).find((x) => x.id === bid);
  if (!b) return;
  b[field] = e.target.value;
  try { await barkSave(id); if (field === "text") render(); } catch (err) { toast(err.message, "error"); }
});


// ---------- connections tab (v0.54.0: Apple-style lists + editor sheets) ----------
// Provider look: colour + short mark + one line, for the picker and the list rows.
const LLM_LOOK = {
  aistudio: ["#4285f4", "G", "Gemini · 무료 한도 있음"], deepseek: ["#4d6bfe", "D", "싸고 빠른 대화 모델"], openai: ["#10a37f", "AI", "GPT 모델"],
  openrouter: ["#6467f2", "OR", "여러 회사 모델을 키 하나로"], nanogpt: ["#7c3aed", "N", "여러 모델을 키 하나로"], ollama: ["#3a3a3c", "O", "이 PC에서 돌리는 로컬 모델"],
  lmstudio: ["#4338ca", "LM", "이 PC의 LM Studio"], vertex: ["#34a853", "V", "구글 클라우드 · 서비스 계정 키 파일"], custom: ["#8e8e93", "‹›", "프록시 · 그 밖의 서비스 (주소를 직접 넣어요)"],
};
const TTS_LOOK = {
  browser: ["#ff9500", "B", "무료 · 허브 화면을 연 브라우저가 읽어요"], fish: ["#0a84ff", "F", "목소리 복제 · 자연스러운 감정"], inworld: ["#5e5ce6", "IW", "목소리 복제 무료 · 빠름"],
  elevenlabs: ["#1d1d1f", "11", "가장 자연스러운 편 · 비싼 편"], gemini: ["#4285f4", "G", "Gemini TTS"], openai: ["#8e8e93", "‹›", "OpenAI 형식 음성 주소 (로컬 TTS 등)"],
};
const host = (u) => { try { return new URL(u).host; } catch { return ""; } };
function llmKey(c) {
  if (c.type === "vertex") return "vertex";
  const h = host(c.baseUrl);
  const p = h && S.presets.llm.find((x) => x.baseUrl && host(x.baseUrl) === h);
  return p ? p.key : "custom";
}
function llmIcon(c) {
  const k = llmKey(c);
  if (k === "custom") { const n = [...String(c.name || "?")][0].toUpperCase(); return `<span class="l-ic" style="background:hsl(${hue(c.name || "?")} 55% 48%)">${esc(n)}</span>`; }
  const [col, mark] = LLM_LOOK[k] || LLM_LOOK.custom;
  return `<span class="l-ic" style="background:${col}">${esc(mark)}</span>`;
}
function ttsIcon(p) { const [col, mark] = TTS_LOOK[p.type] || TTS_LOOK.openai; return `<span class="l-ic" style="background:${col}">${esc(mark)}</span>`; }
const presetLabel = (p) => p.label.replace(/ \(.*/, "");
const presetSub = (p, look) => (look[p.key] || look[p.type] || [])[2] || (/\((.*)\)/.exec(p.label) || [])[1] || "";
const SLOT_NAMES = { banter: "메인", banterBackup: "메인 예비", banterBackup2: "메인 예비 2", worker: "보조", workerBackup: "보조 예비", summary: "요약", vision: "이미지", translate: "번역", builder: "건축" };
let connSel = "";   // the connection whose sheet is open (UI only)
const connTest = {};   // id -> "ok" | "bad" after a test on this page
function connUse(id) {
  const sl = S.config.llm.slots, out = [];
  if (sl.banter === id || (!sl.banter && S.config.llm.connections[0]?.id === id)) out.push("메인"); if (sl.banterBackup === id) out.push("메인 예비"); if (sl.banterBackup2 === id) out.push("메인 예비 2");
  if (sl.worker === id) out.push("보조"); if (sl.workerBackup === id) out.push("보조 예비");
  if (sl.summary === id) out.push("요약"); if (sl.vision === id) out.push("이미지"); if (sl.translate === id) out.push("번역"); if (sl.builder === id) out.push("건축");
  return out;
}
const roleTag = (r) => `<span class="role ${r === "메인" ? "main" : r === "보조" ? "worker" : ""}">${esc(r)}</span>`;
const lrowSel = (icon, title, sub, path, options, extra = "") => `<label class="lrow">${icon}<span class="l-t"><b>${title}</b>${sub ? `<small>${sub}</small>` : ""}</span><select data-bind="${path}" ${extra} aria-label="${esc(title)}">${options.map(([val, text]) => `<option value="${esc(val)}" ${String(getPath(path) ?? "") === String(val) ? "selected" : ""}>${esc(text)}</option>`).join("")}</select></label>`;
const lrowIn = (title, path, opts = {}) => `<label class="lrow flat"><span class="l-t"><b>${esc(title)}</b>${opts.sub ? `<small>${esc(opts.sub)}</small>` : ""}</span><input type="${opts.type || "text"}" data-bind="${path}" value="${esc(getPath(path))}" placeholder="${esc(opts.placeholder || "")}" autocomplete="off"></label>`;
const symIc = (d) => `<span class="l-ic sym">${ic(d, 'stroke-width="2"')}</span>`;
const IC_MAIN = '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>';
const IC_WORK = '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>';
const IC_SUM = '<path d="M5 4h14v16H5z"/><path d="M9 9h6M9 13h6M9 17h3"/>';
const IC_EYE = '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>';
const IC_TR = '<path d="M4 5h9M8.5 3v2M11 5c-.7 3.6-3 6.4-6.5 8M6 8c1 2.2 2.9 4 5.2 5"/><path d="M12 21l4.5-10L21 21M13.5 18h6"/>';
const IC_BACK = '<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v4h4"/>';
const IC_VOICE = '<path d="M12 4v16M8 8v8M16 8v8M4 11v2M20 11v2"/>';
const IC_MORE = '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>';
const IC_PLUS = '<path d="M12 5v14M5 12h14"/>';
function chainHtml(label, ids, fallback) {
  const conns = S.config.llm.connections;
  const name = (id) => { const c = conns.find((x) => x.id === id); return c ? `${c.name || "이름 없음"} · ${c.model || "?"}` : ""; };
  const parts = ids.map(name).filter(Boolean);
  return `<div class="chain"><span>${esc(label)}</span>${parts.map((p, k) => `${k ? '<span class="ar">→</span>' : ""}<span class="lk">${esc(p)}</span>`).join("")}${fallback ? `<span class="ar">→</span><span class="lk none">${esc(fallback)}</span>` : ""}</div>`;
}
// v0.57.0: long connection lists - grouped by provider (folding groups), sorted by name, a search box from 7 rows on
const natCmp = (a, b) => String(a ?? "").localeCompare(String(b ?? ""), "ko", { numeric: true, sensitivity: "base" });
const listPref = { sort: (() => { try { return localStorage.getItem("hub-list-sort") || "name"; } catch { return "name"; } })(), open: new Set((() => { try { return JSON.parse(localStorage.getItem("hub-list-open") || "[]"); } catch { return []; } })()), q: { conn: "", tts: "" } };
function listPrefSave() { try { localStorage.setItem("hub-list-sort", listPref.sort); localStorage.setItem("hub-list-open", JSON.stringify([...listPref.open])); } catch {} }
const connGroupKey = (c) => c.type === "vertex" ? "llm:vertex" : `llm:${c.name || ""}|${host(c.baseUrl)}`;
const connGroupName = (c) => c.type === "vertex" ? (c.name || "Google Vertex AI") : (c.name || host(c.baseUrl) || "이름 없음");
const connGroupSub = (c) => c.type === "vertex" ? `Vertex AI${c.location ? ` · ${c.location}` : ""}` : host(c.baseUrl);
const ttsGroupKey = (p) => `tts:${p.type || ""}`;
const ttsGroupName = (p) => ({ browser: "브라우저 음성", fish: "Fish Audio", inworld: "Inworld", elevenlabs: "ElevenLabs", gemini: "Gemini TTS", openai: "OpenAI 형식" })[p.type] || p.type || "음성";
/** [{ key, name, sub, items }] in the chosen order ("name": groups and rows by name · "added": as added). */
function groupItems(items, keyOf, nameOf, subOf, rowName) {
  const map = new Map();
  for (const it of items) { const k = keyOf(it); if (!map.has(k)) map.set(k, { key: k, name: nameOf(it), sub: subOf(it), items: [] }); map.get(k).items.push(it); }
  const groups = [...map.values()];
  if (listPref.sort === "name") { groups.sort((a, b) => natCmp(a.name, b.name) || natCmp(a.sub, b.sub)); for (const g of groups) g.items.sort((a, b) => natCmp(rowName(a), rowName(b))); }
  return groups;
}
const ROLE_ORDER = ["메인", "메인 예비", "메인 예비 2", "보조", "보조 예비", "요약", "기본"];
const connMatch = (c, q) => !q || [c.name, c.model, host(c.baseUrl), c.type === "vertex" ? "vertex" : ""].join(" ").toLowerCase().includes(q);
const ttsMatch = (p, q) => !q || [p.name, p.type, p.model, p.voice, ttsGroupName(p)].join(" ").toLowerCase().includes(q);
function connRow(c, inGroup) {
  const use = connUse(c.id);
  const sub = inGroup ? (c.model ? "" : "모델을 골라 주세요") : `${c.model || "모델을 골라 주세요"}${c.type === "vertex" ? " · Vertex AI" : host(c.baseUrl) ? ` · ${host(c.baseUrl)}` : ""}`;
  const title = inGroup ? (c.model || "모델 없음") : (c.name || "이름 없음");
  return `<button class="lrow${inGroup ? " in" : ""}" data-act="connOpen" data-id="${esc(c.id)}">${inGroup ? '<span class="l-dot"></span>' : llmIcon(c)}<span class="l-t"><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</span>${use.map(roleTag).join("")}${connTest[c.id] ? `<span class="st ${connTest[c.id]}"></span>` : ""}<span class="l-chev"></span></button>`;
}
function ttsRow(p, inGroup) {
  const def = (S.config.tts.defaultProvider || S.config.tts.providers[0]?.id) === p.id;
  const sub = p.model || p.voice || (inGroup ? "" : (TTS_LOOK[p.type] || [])[2] || "");
  return `<button class="lrow${inGroup ? " in" : ""}" data-act="ttsOpen" data-id="${esc(p.id)}">${inGroup ? '<span class="l-dot"></span>' : ttsIcon(p)}<span class="l-t"><b>${esc(p.name || p.type)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</span>${def ? roleTag("기본") : ""}<span class="l-chev"></span></button>`;
}
/** The rows of a grouped list (kind "conn" | "tts"). Few rows or one provider -> a plain sorted list. */
function groupedRows(kind) {
  const isConn = kind === "conn";
  const all = isConn ? S.config.llm.connections : S.config.tts.providers;
  const q = listPref.q[kind].trim().toLowerCase();
  const items = all.filter((it) => isConn ? connMatch(it, q) : ttsMatch(it, q));
  const rowName = isConn ? (c) => `${c.model || ""} ${c.name || ""}` : (p) => p.name || p.type;
  const groups = isConn ? groupItems(items, connGroupKey, connGroupName, connGroupSub, rowName) : groupItems(items, ttsGroupKey, ttsGroupName, (p) => (TTS_LOOK[p.type] || [])[2] || "", rowName);
  const row = isConn ? connRow : ttsRow;
  if (!items.length) return `<div class="lrow flat empty-row"><span class="l-t"><small>${q ? "찾는 연결이 없어요" : ""}</small></span></div>`;
  if (all.length <= 4 || groups.length === 1 && !q) {
    const flat = listPref.sort === "name" ? [...items].sort((a, b) => natCmp(isConn ? connGroupName(a) : ttsGroupName(a), isConn ? connGroupName(b) : ttsGroupName(b)) || natCmp(rowName(a), rowName(b))) : items;
    return flat.map((it) => row(it, false)).join("");
  }
  return groups.map((g) => {
    const open = !!q || listPref.open.has(g.key);
    const roles = isConn ? [...new Set(g.items.flatMap((c) => connUse(c.id)))].sort((a, b) => ROLE_ORDER.indexOf(a) - ROLE_ORDER.indexOf(b))
      : g.items.some((p) => (S.config.tts.defaultProvider || S.config.tts.providers[0]?.id) === p.id) ? ["기본"] : [];
    const icon = isConn ? llmIcon(g.items[0]) : ttsIcon(g.items[0]);
    return `<div class="lgroup${open ? " open" : ""}" data-gkey="${esc(g.key)}">
      <button class="lrow lgroup-h" data-act="listGroup" data-gkey="${esc(g.key)}" aria-expanded="${open}">${icon}<span class="l-t"><b>${esc(g.name)}</b><small>${esc([g.sub, `${g.items.length}개`].filter(Boolean).join(" · "))}</small></span>${open ? "" : roles.slice(0, 2).map(roleTag).join("") + (roles.length > 2 ? `<span class="role" title="${esc(roles.slice(2).join(", "))}">+${roles.length - 2}</span>` : "")}<span class="l-fold"></span></button>
      <div class="lgroup-b">${g.items.map((it) => row(it, true)).join("")}</div></div>`;
  }).join("");
}
const listInner = (kind) => groupedRows(kind) + (kind === "conn" ? `<button class="lrow add" data-act="addConnPick">${symIc( IC_PLUS)}<span class="l-t"><b>연결 추가</b></span></button>` : `<button class="lrow add" data-act="addTtsPick">${symIc( IC_PLUS)}<span class="l-t"><b>음성 연결 추가</b></span></button>`);
function listTools(kind, total) {
  if (total < 7) return "";
  return `<div class="list-tools"><label class="search"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg><input type="search" data-listq="${kind}" value="${esc(listPref.q[kind])}" placeholder="${kind === "conn" ? "모델 · 연결 이름 찾기" : "음성 연결 찾기"}" aria-label="찾기"></label>
    <div class="seg small" role="radiogroup" aria-label="정렬">${[["name", "이름순"], ["added", "추가순"]].map(([k, t]) => `<button data-act="listSort" data-sort="${k}" class="${listPref.sort === k ? "on" : ""}" role="radio" aria-checked="${listPref.sort === k}">${t}</button>`).join("")}</div>
    <button class="btn small plain" data-act="listFoldAll" data-kind="${kind}">${kind === "conn" ? "모두 펼치기/접기" : "모두 펼치기/접기"}</button></div>`;
}
/** A role row (메인 · 보조 …): the chosen connection on the right; a tap opens a picker sheet grouped like the list. */
function slotLabel(id) { const c = S.config.llm.connections.find((x) => x.id === id); return c ? [c.model || "모델 없음", connGroupName(c)] : null; }
const lrowSlot = (icon, title, sub, slot, emptyText) => {
  const v = S.config.llm.slots[slot] || "";
  const cur = slotLabel(v);
  return `<button class="lrow" data-act="slotPick" data-slot="${slot}" data-empty="${esc(emptyText)}" data-title="${esc(title)}">${icon}<span class="l-t"><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</span><span class="l-val">${cur ? `<b>${esc(cur[0])}</b><small>${esc(cur[1])}</small>` : `<b class="none">${esc(emptyText)}</b>`}</span><span class="l-chev"></span></button>`;
};
function slotSheet(slot, title, emptyText) {
  const conns = S.config.llm.connections, cur = S.config.llm.slots[slot] || "";
  const groups = groupItems([...conns], connGroupKey, connGroupName, connGroupSub, (c) => `${c.model || ""}`);
  const opt = (id, b, small) => `<button class="lrow flat${id === cur ? " picked" : ""}" data-act="slotSet" data-slot="${slot}" data-id="${esc(id)}"><span class="l-t"><b>${esc(b)}</b>${small ? `<small>${esc(small)}</small>` : ""}</span>${connUse(id).filter((r) => id).map(roleTag).join("")}<span class="l-check">${id === cur ? "✓" : ""}</span></button>`;
  sheet(title, `<div class="group">${opt("", emptyText, "")}</div>
    ${groups.map((g) => `<div class="group-h">${esc(g.name)} <span class="count">${esc(g.sub)}</span></div><div class="group">${g.items.map((c) => opt(c.id, c.model || "모델 없음", "")).join("")}</div>`).join("")}`);
}
function renderConn(root=main) {
  const conns = S.config.llm.connections, tts = S.config.tts;
  root.innerHTML = pageHead("AI 모델", "친구들의 머리가 될 대화 모델과 목소리(음성)를 연결하고 골라요. 모든 세이브가 함께 써요.") + `
    ${conns.length ? modelRoles() : ""}
    <div class="group-h">대화 모델 연결 <span class="count">${conns.length}개</span></div>
    ${listTools("conn", conns.length)}
    <div class="group" id="connList">
      ${listInner("conn")}
    </div>
    <p class="group-f">${conns.length ? "" : "AI Studio(구글) 키가 있으면 가장 쉬워요. 프록시나 다른 서비스는 'OpenAI 형식 주소'로 넣어요. "}API 키는 이 PC의 허브 폴더에만 저장돼요.</p>
    ${voiceRows()}
    <div class="group-h">음성 연결 <span class="count">${tts.providers.length}개</span></div>
    ${listTools("tts", tts.providers.length)}
    <div class="group" id="ttsList">
      ${listInner("tts")}
    </div>`;
}
// --- sheets ---
function sheet(title, body, foot = "", wide = false, done = "완료") {
  const modal = $("#modal");
  modal.hidden = false;
  winKey = "";
  modal.innerHTML = `<div class="box sheet${wide ? " wide" : ""}" role="dialog" aria-label="${esc(title)}"><div class="sheet-h"><h2>${esc(title)}</h2><button class="btn plain" data-act="sheetDone"><b>${esc(done)}</b></button></div><div class="sheet-b">${body}</div>${foot ? `<div class="sheet-f">${foot}</div>` : ""}</div>`;
}
function connSheet(id) {
  const i = S.config.llm.connections.findIndex((x) => x.id === id);
  const c = S.config.llm.connections[i];
  if (!c) return;
  connSel = c.id;
  const base = `config.llm.connections.${i}`, vertex = c.type === "vertex";
  const use = connUse(c.id);
  sheet(c.name || "연결", `
    <div class="row nowrap" style="gap:12px">${llmIcon(c).replace('class="l-ic"', 'class="l-ic big"')}<div class="grow"><b style="font-size:15px">${esc((S.presets.llm.find((p) => p.key === llmKey(c)) || {}).label?.replace(/ \(.*/, "") || "OpenAI 형식 주소")}</b><div class="count">${use.length ? `지금 ${use.join(" · ")}에 쓰는 중` : "아직 아무 역할에도 안 씀"}</div></div></div>
    <div class="grid">
      ${field("이름", `${base}.name`)}
      ${vertex ? field("지역", `${base}.location`, { placeholder: "global" }) : field("API 키", `${base}.apiKey`, { type: "password", note: "없으면 비움" })}
    </div>
    ${vertex ? field("서비스 계정 키 파일 경로", `${base}.keyFile`, { placeholder: "C:\\keys\\my-project.json" }) : field("주소 (Base URL)", `${base}.baseUrl`, { placeholder: "https://…/v1" })}
    <div class="grid">
      <label class="f"><span>모델 <small>· 목록에서 고르거나 직접 입력</small></span><div class="row nowrap"><input type="text" class="grow" style="width:auto" list="ml_${esc(c.id)}" data-bind="${base}.model" value="${esc(c.model)}" placeholder="${vertex ? "google/gemini-2.5-flash" : "모델 이름"}" autocomplete="off"><button class="btn small" data-act="fetchModels" data-id="${esc(c.id)}" title="이 연결에서 쓸 수 있는 모델 목록 불러오기">목록</button></div>${datalist("ml_" + c.id, lists["m_" + c.id])}</label>
      ${field("생각(추론) 정도", `${base}.reasoning`, { options: S.presets.reasoning, note: "낮을수록 빠르고 쌈" })}
    </div>
    <div class="row"><button class="btn" data-act="llmTest" data-id="${esc(c.id)}">연결 테스트</button><button class="btn" data-act="llmDiagnose" data-id="${esc(c.id)}" title="허브가 실제로 보내는 요청 모양(긴 프롬프트, JSON 모드, 생각 정도)별로 하나씩 보내서 어느 모양에서 막히는지 봐요">진단</button><span class="test-out grow" id="t_${esc(c.id)}"></span></div>
    <div id="d_${esc(c.id)}"></div>`,
    `<button class="btn danger" data-act="delConn" data-i="${i}">연결 삭제</button><span class="grow"></span><button class="btn" data-act="connSaveAs" title="지금 내용으로 새 연결을 만들어요 (원래 것은 그대로)">복제</button>`);
}
function ttsSheet(id) {
  const i = S.config.tts.providers.findIndex((x) => x.id === id);
  const p = S.config.tts.providers[i];
  if (!p) return;
  const base = `config.tts.providers.${i}`;
  let fields = field("이름", `${base}.name`);
  if (p.type === "elevenlabs") fields += field("API 키", `${base}.apiKey`, { type: "password" }) + field("모델", `${base}.model`, { placeholder: "eleven_flash_v2_5" }) + field("기본 목소리 ID", `${base}.voice`);
  if (p.type === "gemini") fields += field("AI Studio API 키", `${base}.apiKey`, { type: "password" }) + field("모델", `${base}.model`, { placeholder: "gemini-2.5-flash-preview-tts" }) + field("기본 목소리", `${base}.voice`, { placeholder: "Kore" }) + field("말투 지시", `${base}.style`, { note: "선택", placeholder: "예: Say casually, like chatting with friends" });
  if (p.type === "browser") fields += field("기본 목소리", `${base}.voice`, { note: "비우면 영어 Natural 목소리", placeholder: "Microsoft Andrew Online (Natural) - English (United States)" }) + field("빠르기", `${base}.rate`, { type: "number", placeholder: "1.1" });
  if (p.type === "fish") fields += field("API 키", `${base}.apiKey`, { type: "password" }) + field("모델", `${base}.model`, { placeholder: "s2.1-pro", note: "s2.1-pro · s2-pro · drama-3 · s2.1-pro-free(무료, 보장 없음)" }) + field("기본 목소리 ID", `${base}.voice`, { note: "비우면 Fish 기본 목소리" }) + field("빠르기", `${base}.speed`, { type: "number", placeholder: "1" });
  if (p.type === "inworld") fields += field("API 키 (Portal의 Base64 키)", `${base}.apiKey`, { type: "password" }) + field("모델", `${base}.model`, { placeholder: "inworld-tts-2-flash", note: "inworld-tts-2-flash · inworld-tts-2" }) + field("기본 목소리", `${base}.voice`, { placeholder: "Ashley" }) + field("빠르기", `${base}.speed`, { type: "number", placeholder: "1" });
  if (p.type === "openai") fields += field("주소 (Base URL)", `${base}.baseUrl`, { placeholder: "https://…/v1" }) + field("API 키", `${base}.apiKey`, { type: "password", note: "없으면 비움" }) + field("모델", `${base}.model`) + field("기본 목소리", `${base}.voice`);
  const tags = typeof p.audioTags === "boolean" ? p.audioTags : p.type === "inworld" || (p.type === "fish" && !/^s1$/i.test(p.model || "")) || (p.type === "elevenlabs" && /v3|v4/i.test(p.model || ""));
  const hint = p.type === "fish" || p.type === "inworld" ? "목소리 복제는 그 서비스 웹사이트에서 하고, 만든 목소리를 캐릭터의 목소리 목록에서 골라요." : p.type === "browser" ? "무료예요. 허브 화면을 열어 둔 브라우저가 바로 읽어서 파일은 안 남아요(다시 듣기 없음). Edge로 열면 자연스러운 목소리가 많아요." : "";
  sheet(p.name || "음성 연결", `
    <div class="row nowrap" style="gap:12px">${ttsIcon(p).replace('class="l-ic"', 'class="l-ic big"')}<div class="grow"><b style="font-size:15px">${esc(presetLabel(S.presets.tts.find((x) => x.type === p.type) || { label: p.type }))}</b><div class="count">${esc((TTS_LOOK[p.type] || [])[2] || "")}</div></div></div>
    <div class="grid">${fields}</div>
    <div class="checks" style="margin:0"><label class="check"><input type="checkbox" data-bind="${base}.audioTags" ${tags ? "checked" : ""}> <span class="ck-t">감정 태그 사용<small>[laughs], [sighs] 같은 연기 지시 · ElevenLabs v3/v4 · Fish S2 · Inworld · 지원 안 하는 목소리는 그 글자를 읽어요</small></span></label></div>
    <div class="row"><button class="btn" data-act="ttsTest" data-id="${esc(p.id)}">▶ 들어보기</button><span class="hint grow" style="margin:0">${esc(hint)}</span></div>`,
    `<button class="btn danger" data-act="delTts" data-i="${i}">연결 삭제</button>`);
}
function pickSheet(kind) {
  const llm = kind === "llm", list = llm ? S.presets.llm : S.presets.tts, look = llm ? LLM_LOOK : TTS_LOOK;
  sheet(llm ? "대화 모델 연결 추가" : "음성 연결 추가", `
    <p class="hint" style="margin:0">${llm ? "쓰는 서비스를 골라 주세요. 다음 화면에서 키와 모델을 넣어요." : "목소리를 만들 서비스를 골라 주세요."}</p>
    <div class="pgrid">${list.map((p) => { const [col, mark] = look[p.key] || look[p.type] || ["#8e8e93", "?"]; return `<button class="pcard" data-act="${llm ? "addConn" : "addTts"}" data-pkey="${esc(p.key)}"><span class="l-ic" style="background:${col}">${esc(mark)}</span><span><b>${esc(presetLabel(p))}</b><small>${esc(presetSub(p, look))}</small></span></button>`; }).join("")}</div>`, "", false, "취소");
}

// ---------- v0.56.0: cost levels · readiness page · first-run guide ----------
function costLevel() {
  let best = null;
  for (const l of S.presets.costLevels || []) {
    const diff = Object.entries(l.values).filter(([p, v]) => getPath("config." + p) !== v).map(([p]) => p);
    if (!best || diff.length < best.diff.length) best = { id: l.id, diff };
  }
  if (!best) return { id: "custom", near: "", diff: [] };
  return best.diff.length ? { id: "custom", near: best.id, diff: best.diff } : { id: best.id, near: best.id, diff: [] };
}
const costName = (id) => ((S.presets.costLevels || []).find((l) => l.id === id) || {}).name || "직접 조정";
function autoCalls() {
  const mc = S.config.game.minecraft, n = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const auto = n(mc.modAutonomyMinutes, 3) > 0 ? Math.min(n(mc.modAutonomyPerHour, 12), Math.floor(60 / Math.max(1, n(mc.modAutonomyMinutes, 3)))) : 0;
  const along = mc.followLively === false ? 0 : Math.min(n(mc.alongPerHour, 12), Math.floor(3600 / Math.max(10, n(mc.alongGapSec, 75))));
  const moments = n(mc.momentsPerHour, 20);
  const count = S.characters.filter(c => c.enabled !== false && c.embodied).length;
  const each = Math.max(1, Number(mc.selfCheckPerHour) || 20);
  const checks = mc.selfCheck === false ? "자기 점검은 꺼져 있어요." :
    `자기 점검은 별도로 한 명당 시간당 최대 ${each}회예요.${count > 1 ? ` 선택한 ${count}명 기준 최대 ${count * each}회예요.` : ""}`;
  return `자유 시간 ${auto}회 · 동행 ${along}회 · 친구 같은 순간 ${moments}회로, 세 항목은 시간당 약 <b>${auto + along + moments}회</b>까지예요.<br>${checks} 실제 횟수는 활동에 따라 달라지며 대화와 실패 복구 등은 별도예요.<br>`;
}
function costCard() {
  const cur = costLevel(), all = S.presets.costLevels || [], bars = (k) => [0, 1, 2].map((n) => `<i class="${n <= k ? "on" : ""}"></i>`).join("");
  return `<div class="cost-pick" role="radiogroup" aria-label="비용 수준" data-testid="cost-pick">${all.map((l, k) => `<button type="button" class="cost-opt ${cur.id === l.id ? "on" : ""}" role="radio" aria-checked="${cur.id === l.id}" data-act="costSet" data-level="${esc(l.id)}"><span class="cost-ic" aria-hidden="true">${bars(k)}</span><b>${esc(l.name)}</b><span>${esc(l.about)}</span></button>`).join("")}</div>
    <p class="hint" style="margin:14px 0 0" data-testid="cost-note">${cur.id === "custom" ? `<b>직접 조정한 설정</b>이에요 (${esc(costName(cur.near))}과 ${cur.diff.length}개 다름). 하나를 누르면 그 수준으로 다시 맞춰요. ` : ""}${S.config.game.mode === "minecraft" ? autoCalls() : ""}내 말에 대한 대답은 수준과 상관없이 항상 해요. 하나하나는 각 메뉴에서 바꿀 수 있어요.</p>`;
}

// the readiness checklist: [{ key, state: ok|warn|bad|off, title, sub, go }]
function readyRows() {
  const conns = S.config.llm.connections, main = conns.find((c) => c.id === S.config.llm.slots.banter) || conns[0];
  const cast = S.characters.filter((c) => c.enabled !== false), tts = S.config.tts;
  const rows = [];
  rows.push(!main ? { key: "model", state: "bad", title: "대화 모델", sub: "아직 없어요 · 하나는 꼭 필요해요", go: "conn" }
    : !String(main.model || "").trim() ? { key: "model", state: "warn", title: "대화 모델", sub: `${main.name} · 모델 이름이 비어 있어요`, go: "conn" }
    : { key: "model", state: "ok", title: "대화 모델", sub: `${main.name} · ${main.model}${conns.length > 1 ? ` 외 ${conns.length - 1}개` : ""}`, go: "conn" });
  rows.push(cast.length ? { key: "chars", state: "ok", title: "캐릭터", sub: cast.map((c) => c.name).join(", "), go: "chars" } : { key: "chars", state: "bad", title: "캐릭터", sub: "함께할 캐릭터가 없어요", go: "chars" });
  rows.push(!tts.enabled ? { key: "voice", state: "off", title: "목소리", sub: "꺼짐 · 글로만 대화해요 (선택)", go: "conn" }
    : tts.providers.length ? { key: "voice", state: "ok", title: "목소리", sub: tts.providers.map((p) => p.name || p.type).join(", "), go: "conn" }
    : { key: "voice", state: "warn", title: "목소리", sub: "켜져 있는데 연결이 없어요 (브라우저 음성으로 읽어요)", go: "conn" });
  if (S.config.game.mode === "minecraft") {
    const v = lists.setup, g = v?.games?.find((x) => x.current);
    if (!v) rows.push({ key: "game", state: "off", title: "마인크래프트", sub: "확인 중…", go: "game" });
    else if (!g) rows.push({ key: "game", state: v.games.length ? "warn" : "bad", title: "마인크래프트", sub: v.games.length ? "읽을 게임을 아직 못 정했어요 (한 번 켠 게임이 있으면 자동으로 골라요)" : "게임 폴더를 못 찾았어요 · 아래 '다른 런처에서 쓰기'를 봐 주세요", go: "game" });
    else {
      const bad = g.checks.filter((c) => c.state === "bad"), warn = g.checks.filter((c) => c.state === "warn");
      rows.push({ key: "game", state: g.level === "unknown" ? "warn" : g.level, title: "마인크래프트", sub: `${g.name} · ${[g.mc, g.loader && `${g.loader === "neoforge" ? "NeoForge" : g.loader[0].toUpperCase() + g.loader.slice(1)} ${g.loaderVersion}`.trim()].filter(Boolean).join(" · ") || "버전 모름"}${bad.length ? ` · ${bad.map((c) => c.label).join(", ")} 문제` : warn.length ? ` · 확인할 것 ${warn.length}개` : ""}`, go: "setup" });
    }
  }
  if (S.config.game.mode!=="minecraft") {
    rows.push({ key:"watch",state:"off",title:"개인 스트리밍",sub:"플레이 위쪽의 스트리밍 버튼에서 게임 창을 골라요. 화면 분석 횟수는 따로 조절할 수 있어요.",go:"play" });
    return rows;
  }
  const cl = costLevel();
  rows.push({ key: "cost", state: "ok", title: "비용 수준", sub: cl.id === "custom" ? `직접 조정 (${costName(cl.near)}에 가까움)` : costName(cl.id), go: "cost" });
  return rows;
}
const STATE_IC = { ok: '<path d="M5 12.5l4.5 4.5L19 7.5"/>', warn: '<path d="M12 7v6M12 17v.5"/>', bad: '<path d="M7 7l10 10M17 7L7 17"/>', off: '<path d="M7 12h10"/>', unknown: '<path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7M12 17v.5"/>' };
const stateIc = (st) => { const k = STATE_IC[st] ? st : "off"; return `<span class="l-ic st-ic st-${k}">${ic(STATE_IC[k], 'style="width:16px;height:16px" stroke-width="2.4"')}</span>`; };   // v0.57.0: soft tinted, not a solid colour block
function setupNeed() {
  if (!S.config.llm.connections.length || !S.characters.some((c) => c.enabled !== false)) return { text: "준비", title: "대화 모델이나 캐릭터가 아직 없어요" };
  return null;
}
function loadSetup(after) {
  if (lists.setupLoading) return;
  lists.setupLoading = true;
  api("GET", "/api/setup").then((r) => { lists.setup = r; }).catch(() => { lists.setup = { games: [], error: true }; }).finally(() => { lists.setupLoading = false; after(); });
}
const NEED_LABEL = { base: "기본", chat: "채팅 연결", body: "몸" };
const installingCompanions = new Set();
const preparingPacks = new Set();
function companionInstallButton(game, off = "") {
  const plan = game.companionInstall;
  const busy = installingCompanions.has(plan.token);
  return `<button class="btn small primary" data-act="installCompanions" data-inst="${esc(game.name)}" data-token="${esc(plan.token)}" data-names="${esc(plan.missing.join(" · "))}" ${busy ? "disabled" : off}>${busy ? "설치 중…" : "동료 모드 설치"}</button>`;
}
function companionInstallRow(game, off = "") {
  const {pe, p2n} = game.mods, plan = game.companionInstall;
  const installed = [pe && "PlayerEngine " + pe, p2n && "Player2NPC " + p2n].filter(Boolean);
  const label = installed.length === 2 ? "설치됨" : installed.length ? "일부 설치됨" : "없음";
  const detail = [installed.join(" · "), plan?.reason || (plan?.missing ? "설치할 항목 · " + plan.missing.join(" · ") : "")].filter(Boolean).join(" — ");
  return `<div class="lrow" data-testid="companion-mods">
    <span class="l-t"><b>동료 모드 <span class="tag ${plan ? "" : "ok"}">${label}</span></b>
      <small>${plan?.missing ? "캐릭터가 월드에 등장해 움직여요.<br>" : ""}${esc(detail)}</small></span>
    ${plan?.missing ? companionInstallButton(game, off) : ""}</div>`;
}
function compatHtml(g, { script = true } = {}) {
  if (!g) return "";
  const checks = g.checks.filter(c => c.need !== "body" && (script || c.key !== "script"));
  return `<div class="group" data-testid="compat">${checks.map((c) => `<div class="lrow flat-ic">${stateIc(c.state)}<span class="l-t"><b>${esc(c.label)} <span class="need-tag">${NEED_LABEL[c.need] || ""}</span></b><small>${esc(c.text)}</small></span></div>`).join("")}
    ${companionInstallRow(g)}
    ${script && g.checks.some((c) => c.key === "script" && c.state === "warn") ? `<div class="lrow"><span class="l-t"><b>허브 스크립트 넣기</b><small>게임을 끄고 누른 뒤 다시 켜 주세요</small></span><button class="btn small primary" data-act="setupScript" data-inst="${esc(g.name)}">${g.checks.find((c) => c.key === "script").text.startsWith("예전") ? "업데이트" : "넣기"}</button></div>` : ""}</div>`;
}
const verLine = (g) => [g.launcherName, g.mc || "버전 모름", g.loader ? `${g.loader === "neoforge" ? "NeoForge" : g.loader[0].toUpperCase() + g.loader.slice(1)} ${g.loaderVersion}`.trim() : "", g.mods.modsFound ? `모드 ${g.mods.count}개` : "mods 폴더 없음"].filter(Boolean).join(" · ");
const LEVEL_WORD = { ok: "준비됨", warn: "확인 필요", bad: "안 맞음", unknown: "버전 모름" };

// v0.56.0: how to use the hub with launchers other than CurseForge, and which versions fit
function launcherGuide(open = false) {
  return `<details class="fold guide" ${open ? "open" : ""}><summary>다른 런처에서 쓰기 · 맞는 버전</summary>
    <div class="guide-body">
      <p><b>맞는 버전</b> — 허브는 아래 조합에서 만들고 시험했어요. 모드는 모두 <b>1.20.1 Forge</b>용을 받아 주세요.</p>
      <table class="vtable"><tbody>
        <tr><th>마인크래프트</th><td>1.20.1</td><td>필수</td></tr>
        <tr><th>Forge</th><td>47.x (47.2 이상 권장)</td><td>필수 · NeoForge 47.1은 확인 안 됨 · Fabric/Quilt는 안 돼요</td></tr>
        <tr><th>KubeJS</th><td>2001.6.x</td><td>게임 채팅에 대답 띄우기 · 동료 조종</td></tr>
        <tr><th>Rhino · Architectury API</th><td>1.20.1용 (KubeJS가 요구하는 버전)</td><td>KubeJS · Player2NPC가 씀</td></tr>
        <tr><th>Player2NPC + PlayerEngine</th><td>PlayerEngine 1.4.0</td><td>캐릭터가 몸으로 함께할 때</td></tr>
        <tr><th>자바</th><td>17</td><td>런처가 대부분 알아서 맞춰요</td></tr>
      </tbody></table>
      <p class="hint">모드가 하나도 없어도 게임 로그를 읽고 허브 화면 · 음성으로 대화는 돼요. KubeJS가 있으면 게임 채팅창에 대답이 뜨고, Player2NPC까지 있으면 캐릭터가 몸으로 같이 움직여요. 싱글 월드(혼자 하는 세계) 기준이에요.</p>
      <p><b>런처별로</b> — 허브는 '게임 폴더'(mods · logs가 들어 있는 폴더)만 알면 돼요.</p>
      <ul class="guide-list">
        <li><b>CurseForge</b> — 1.20.1 Forge 프로필을 만들면 자동으로 찾아요 (인스턴스 폴더는 '게임 연결'에서 바꿀 수 있어요).</li>
        <li><b>기본 런처 (바닐라)</b> — Forge 사이트에서 1.20.1 설치 프로그램을 받아 "Install client" → 런처에 생긴 forge 설치로 실행해요. 모드는 <code>%APPDATA%\\.minecraft\\mods</code>에 넣어요. 설치마다 '게임 디렉터리'를 따로 정했다면 그 폴더도 자동으로 찾아요.</li>
        <li><b>Prism Launcher</b> — 인스턴스 추가 → 1.20.1 → 모드 로더 Forge. 모드는 인스턴스 '폴더 열기' 안의 <code>mods</code>. 기본 위치에 설치했다면 자동, 휴대용(portable)이면 아래에 그 인스턴스 폴더를 직접 추가해요.</li>
        <li><b>MultiMC</b> — Prism과 같아요. 휴대용이라 위치가 제각각이니 <code>instances\\이름</code> 폴더를 직접 추가해 주세요.</li>
        <li><b>Modrinth App</b> — 1.20.1 Forge 프로필을 만들면 자동으로 찾아요.</li>
        <li><b>ATLauncher · GDLauncher</b> — 기본 위치면 자동, 다른 곳에 설치했다면 인스턴스 폴더를 직접 추가해요.</li>
      </ul>
      <p class="hint">허브 스크립트는 게임 폴더의 <code>kubejs</code> 안에 들어가요. 런처가 모드팩을 업데이트하면서 kubejs 폴더를 지우면 '게임 연결'에서 다시 넣어 주세요.</p>
    </div></details>`;
}
function extraDirsHtml() {
  return `<label class="f" style="margin-top:12px"><span>게임 폴더 직접 추가 <small>· 한 줄에 하나 · 인스턴스 폴더, 그 안의 .minecraft, logs\\latest.log 어느 것이든 돼요</small></span>
    <textarea rows="2" data-bind="config.game.minecraft.extraGameDirs" data-kind="lines" placeholder="D:\\MultiMC\\instances\\내 팩">${esc((S.config.game.minecraft.extraGameDirs || []).join("\n"))}</textarea></label>
    <div class="row" style="margin-top:8px"><button class="btn small" data-act="setupRefresh">다시 찾기</button></div>`;
}

function renderSetup() {
  const mc = S.config.game.mode === "minecraft";
  if (mc && !lists.setup) loadSetup(() => { if (tab === "setup") render(); });
  const v = lists.setup || { games: [] };
  const cur = v.games.find((g) => g.current);
  const others = v.games.filter((g) => !g.current);
  main.innerHTML = pageHead("설치 · 연결 점검", "필요한 것이 설치되고 연결됐는지 한눈에 봐요. 누르면 고치는 화면으로 가요.", `<button class="btn primary" data-act="wizOpen">처음 안내 다시 보기</button>`) +
    `<div class="group" data-testid="ready-list">${readyRows().map((r) => `<button class="lrow" data-act="goTab" data-tab="${r.go}">${stateIc(r.state)}<span class="l-t"><b>${esc(r.title)}</b><small>${esc(r.sub)}</small></span><span class="l-chev"></span></button>`).join("")}</div>` +
    (mc ? `<div class="group-h">읽고 있는 게임${cur ? ` <span class="count">${esc(cur.name)}</span>` : ""}</div>
      ${cur ? `<p class="group-f" style="margin-bottom:8px">${esc(verLine(cur))}</p>${compatHtml(cur)}` : `<div class="group"><div class="lrow">${stateIc("warn")}<span class="l-t"><b>아직 정해지지 않았어요</b><small>게임을 한 번 켜면 가장 최근에 켠 게임을 자동으로 읽어요. 직접 고르려면 '게임 연결'에서요.</small></span></div></div>`}
      ${others.length ? `<div class="group-h">다른 마인크래프트 설치 폴더 <span class="count">${others.length}개</span></div>
        <div class="group">${[...others].sort((x, y) => natCmp(x.name, y.name)).map((g) => `<details class="lrow-fold"><summary class="lrow">${stateIc(g.level)}<span class="l-t"><b>${esc(g.name)}</b><small>${esc(verLine(g))}</small></span><span class="tag ${g.level === "ok" ? "ok" : g.level === "bad" ? "bad" : "warn"}">${LEVEL_WORD[g.level]}</span><span class="l-fold"></span></summary><div style="padding:0 12px 12px">${compatHtml(g)}</div></details>`).join("")}</div>` : ""}
      <section class="card" style="margin-top:22px">${launcherGuide()}</section><div class="group">${goRow("게임 폴더 직접 추가", "찾는 게임이 목록에 없을 때", "game")}</div>` : "") +
    `<div class="group-h">이 PC</div>
     <div class="group"><div class="lrow"><span class="l-t"><b>허브 주소</b><small>http://127.0.0.1:${esc(v.port || location.port)} · 이 PC에서만 열려요. 다른 프로그램이 이 포트를 쓰면 data\\config.json의 "port"를 바꿔요</small></span></div>
       <div class="lrow"><span class="l-t"><b>Node.js</b><small>${esc(v.node || "")}${v.node ? " · " : ""}18 이상이면 돼요</small></span></div>
       ${(v.platform || S.platform) !== "win32" ? `<div class="lrow">${stateIc("warn")}<span class="l-t"><b>Windows가 아니에요</b><small>'PC 스피커로 재생' · '폴더 열기' 버튼 · start.bat은 Windows 전용이에요. 나머지는 돼요.</small></span></div>` : ""}</div>`;
}

// ---------- the first-run guide ----------
const wiz = { open: false, step: 0, char: { name: "", sheet: "", body: true } };
function wizSteps() {
  return ["hello", ...(S.config.game.mode === "minecraft" ? ["game"] : []), "model", "voice", "me", ...(S.config.game.mode==="minecraft"?["cost"]:[]), "done"];
}
function wizOpen(step = 0) { wiz.open = true; wiz.step = step; if (S.config.game.mode === "minecraft" && !lists.setup) loadSetup(() => wiz.open && $("#modal .wizard") && wizShow()); wizShow(); }
function wizClose(goPlay = false) {
  wiz.open = false;
  $("#modal").hidden = true; $("#modal").innerHTML = "";
  if (!S.config.setup?.done) { S.config.setup = { ...(S.config.setup || {}), done: true }; markDirty("config"); }
  if (goPlay) tab = "play";
  render();
}
function wizBody(id) {
  const mc = S.config.game.mode === "minecraft";
  if (id === "hello") return `
    <div class="wiz-hero"><span class="logo big" aria-hidden="true">${LOGO}</span><h3>컴패니언 허브에 오신 걸 환영해요</h3>
      <p>AI 캐릭터들이 마인크래프트에 몸을 가지고 들어와 같이 놀고 이야기해요. 몇 가지만 고르면 바로 시작할 수 있어요.</p></div>
`;
  if (id === "game") {
    const v = lists.setup;
    if (!v) return `<p class="hint">게임 폴더를 찾는 중…</p>`;
    const want = String(S.config.game.minecraft.logPath || "").trim();
    const sel = want ? v.games.find((g) => g.log === want) : v.games.find((g) => g.current);
    return `<p class="hint" style="margin-top:0">CurseForge · 기본 런처 · Prism · Modrinth · ATLauncher · GDLauncher에서 찾은 게임이에요. 같이 놀 게임을 골라 주세요.</p>
      <div class="group" data-testid="wiz-games">
        <button class="lrow" data-act="wizGame" data-log="">${stateIc(want ? "off" : "ok")}<span class="l-t"><b>자동</b><small>가장 최근에 켠 게임을 읽어요${!want && sel ? ` · 지금: ${esc(sel.name)}` : ""}</small></span>${want ? "" : `<span class="tag ok">선택됨</span>`}</button>
        ${v.games.map((g) => `<button class="lrow" data-act="wizGame" data-log="${esc(g.log)}">${stateIc(g.level)}<span class="l-t"><b>${esc(g.name)}</b><small>${esc(verLine(g))}</small></span>${want === g.log ? `<span class="tag ok">선택됨</span>` : `<span class="tag ${g.level === "ok" ? "ok" : g.level === "bad" ? "bad" : "warn"}">${LEVEL_WORD[g.level]}</span>`}</button>`).join("")}
      </div>
      ${v.games.length ? "" : `<p class="group-f warn-text">게임 폴더를 하나도 못 찾았어요. 아래 안내를 보고 폴더를 직접 추가해 주세요.</p>`}
      ${sel ? `<div class="group-h">${esc(sel.name)} 확인</div>${compatHtml(sel)}` : ""}
      <div style="margin-top:14px">${launcherGuide(!v.games.length)}${extraDirsHtml()}</div>`;
  }
  if (id === "model") {
    const conns = S.config.llm.connections;
    return `<p class="hint" style="margin-top:0">캐릭터의 머리가 될 대화 모델을 하나 연결해요. 키와 모델을 넣고 '연결 테스트'까지 해 보면 확실해요.</p>
      <div class="group">${conns.map((c) => `<button class="lrow" data-act="connOpen" data-id="${esc(c.id)}">${llmIcon(c)}<span class="l-t"><b>${esc(c.name || "이름 없음")}</b><small>${esc(c.model || "모델을 골라 주세요")}</small></span>${connTest[c.id] ? `<span class="st ${connTest[c.id]}"></span>` : ""}<span class="l-chev"></span></button>`).join("")}
        <button class="lrow add" data-act="addConnPick">${symIc( IC_PLUS)}<span class="l-t"><b>연결 추가</b></span></button></div>
      <p class="group-f">${conns.length ? "싼 보조 모델 · 실패했을 때의 예비 모델은 나중에 'AI 모델'에서 정할 수 있어요." : "하나는 꼭 있어야 캐릭터가 말을 해요."}</p>`;
  }
  if (id === "voice") {
    const tts = S.config.tts;
    return `<p class="hint" style="margin-top:0">캐릭터 목소리예요. 건너뛰어도 돼요 — 그럼 글로만 대화해요.</p>
      <div class="checks">${check("목소리 켜기", "config.tts.enabled")}</div>
      <div class="group" style="margin-top:10px">${tts.providers.map((t) => `<button class="lrow" data-act="ttsOpen" data-id="${esc(t.id)}">${symIc( IC_VOICE)}<span class="l-t"><b>${esc(t.name || t.type)}</b><small>${esc(t.voice || t.model || "")}</small></span><span class="l-chev"></span></button>`).join("")}
        <button class="lrow add" data-act="addTtsPick">${symIc( IC_PLUS)}<span class="l-t"><b>음성 연결 추가</b></span></button></div>
      <p class="group-f">캐릭터마다 다른 목소리는 '캐릭터'에서 골라요.</p>`;
  }
  if (id === "me") {
    const cast = S.characters;
    return `<div class="grid">${field("캐릭터들이 나를 부르는 이름", "config.userName", { placeholder: "비워 두면 이름 없이 대해요" })}${mc ? field("내 마인크래프트 닉네임", "config.game.minecraft.playerName", { note: "비우면 자동" }) : field("대화 언어", "config.language", { note: "예: 한국어" })}</div>
      <div class="group-h">함께할 캐릭터 <span class="count">${cast.length}명</span></div>
      ${cast.length ? `<div class="group">${cast.map((c) => `<div class="lrow">${avatar(c.name)}<span class="l-t"><b>${esc(c.name)}</b><small>${esc(plain(c.sheet, 70) || "설정 없음")}</small></span>${c.enabled === false ? `<span class="tag">빠짐</span>` : ""}</div>`).join("")}</div>` : ""}
      <section class="card" style="margin-top:12px">
        <div class="grid"><label class="f"><span>이름</span><input type="text" id="wizCharName" value="${esc(wiz.char.name)}" placeholder="예: 스티브" autocomplete="off"></label></div>
        <label class="f" style="margin-top:10px"><span>설정 <small>· 성격 · 말투 · 나와의 관계. 자세할수록 그 캐릭터다워져요</small></span><textarea id="wizCharSheet" rows="4" placeholder="밝고 장난기 많은 건축가. 반말을 쓰고…">${esc(wiz.char.sheet)}</textarea></label>
        ${mc ? `<label class="check" style="margin-top:8px"><input type="checkbox" id="wizCharBody" ${wiz.char.body ? "checked" : ""}> <span class="ck-t">게임 안에서 몸으로 함께<small>Player2NPC · PlayerEngine이 있을 때</small></span></label>` : ""}
        <div class="row" style="margin-top:10px"><button class="btn ${cast.length ? "" : "primary"}" data-act="wizCharMake">캐릭터 ${cast.length ? "하나 더 " : ""}만들기</button></div>
      </section>
      <p class="group-f">목소리 · 별명 · 자세한 설정은 나중에 '캐릭터'에서 고쳐요.</p>`;
  }
  if (id === "cost") return `<p class="hint" style="margin-top:0">캐릭터가 스스로 얼마나 자주 모델을 부를지예요. 요금은 대부분 여기서 갈려요.</p>${costCard()}`;
  // done
  const rows = readyRows();
  const missing = rows.filter((r) => r.state === "bad");
  return `<div class="wiz-hero"><h3>${missing.length ? "거의 다 됐어요" : "준비됐어요"}</h3><p>${missing.length ? `${missing.map((r) => r.title).join(" · ")}만 채우면 시작할 수 있어요.` : mc ? "게임을 켜고 '플레이'에서 세션 시작을 누른 뒤, 게임 채팅(T)으로 말을 걸어 보세요." : "'플레이'에서 세션 시작을 누르고 말을 걸어 보세요."}</p></div>
    <div class="group" data-testid="wiz-ready">${rows.map((r) => `<div class="lrow">${stateIc(r.state)}<span class="l-t"><b>${esc(r.title)}</b><small>${esc(r.sub)}</small></span></div>`).join("")}</div>
    <p class="group-f">이 안내는 전역 설정의 '설치 · 연결 점검'에서 언제든 다시 열 수 있어요.</p>`;
}
const WIZ_TITLE = { hello: "시작하기", game: "게임 찾기", model: "대화 모델", voice: "목소리", me: "나와 캐릭터", cost: "비용 수준", done: "다 됐어요" };
function wizShow() {
  const steps = wizSteps();
  wiz.step = Math.max(0, Math.min(wiz.step, steps.length - 1));
  const id = steps[wiz.step], last = wiz.step === steps.length - 1;
  const dots = `<div class="wiz-dots" aria-hidden="true">${steps.map((_, i) => `<span class="${i === wiz.step ? "on" : i < wiz.step ? "past" : ""}"></span>`).join("")}</div>`;
  const body = `<div class="wizard" data-step="${id}">${dots}${wizBody(id)}</div>`;
  const foot = `<div class="row wiz-foot"><button class="btn plain" data-act="wizSkip">${last ? "" : "나중에 하기"}</button><span class="grow"></span>
      ${wiz.step ? `<button class="btn" data-act="wizPrev">이전</button>` : ""}
      ${last ? `<button class="btn primary" data-act="wizFinish">플레이로 가기</button>` : `<button class="btn primary" data-act="wizNext">${id === "voice" && !S.config.tts.providers.length ? "건너뛰기" : "다음"}</button>`}</div>`;
  // already on screen: swap the contents only (no fade-in again on every step)
  const box = !$("#modal").hidden && $("#modal .wizard") && $("#modal .sheet");
  if (box) {
    $(".sheet-h h2", box).textContent = WIZ_TITLE[id];
    box.setAttribute("aria-label", WIZ_TITLE[id]);
    const b = $(".sheet-b", box), keep = b.dataset.step === id ? b.scrollTop : 0;
    b.innerHTML = body; b.dataset.step = id; b.scrollTop = keep;
    $(".sheet-f", box).innerHTML = foot;
    return;
  }
  sheet(WIZ_TITLE[id], body, foot, true, "닫기");
  $("#modal .sheet-b").dataset.step = id;
}
function closeSheet() {
  if (wiz.open && !$("#modal .wizard")) return wizShow();   // a sheet opened from the guide goes back to the guide
  if (wiz.open) return wizClose();
  $("#modal").hidden = true; render();
}

// ---------- game tab ----------
/** v0.94.4: a long explanation shows its first sentence; the rest is one click away. */
function brief(desc) {
  const m = desc.length > 90 && /^([\s\S]{12,}?(?:요|다)(?: \([^)]*\))?\.)\s+([\s\S]+)$/.exec(desc);
  return m ? `${m[1]} <details class="more"><summary>더 보기</summary>${m[2]}</details>` : desc;
}
const sec = (title, desc, body, extra = "") => `<section class="card"><div class="sec-head"><div class="grow"><h2>${title}</h2>${desc ? `<div class="hint">${brief(desc)}</div>` : ""}</div>${extra}</div>${body}</section>`;
const pageHead = (title, sub, extra = "") => `${setSearch()}<div class="page-head"><div class="grow"><h1>${title}</h1>${sub ? `<div class="sub">${brief(sub)}</div>` : ""}</div>${extra}</div>`;
const clone = (v) => JSON.parse(JSON.stringify(v));
const presetBar = (label, names, current, kind) => `<div class="preset-bar"><span class="count">${label}</span>
  <select data-preset="${kind}" aria-label="${label}"><option value="">${current ? "" : "(저장 안 된 현재 설정)"}</option>${names.map((n) => `<option ${n === current ? "selected" : ""}>${esc(n)}</option>`).join("")}</select>
  <button class="btn small" data-act="presetSave" data-kind="${kind}" ${current ? "" : "disabled"} title="지금 내용을 이 프리셋에 덮어쓰기">저장</button>
  <button class="btn small" data-act="presetSaveAs" data-kind="${kind}">새 이름으로 저장</button>
  <button class="btn small danger" data-act="presetDelete" data-kind="${kind}" ${current ? "" : "disabled"}>삭제</button></div>`;
const openBtn = (target, label = "폴더 열기", extra = "") => `<button class="btn small" data-act="openFolder" data-target="${target}" ${extra}>${label}</button>`;
const datalist = (id, items) => `<datalist id="${id}">${(items || []).map((v) => typeof v === "string" ? `<option value="${esc(v)}">` : `<option value="${esc(v.id)}" label="${esc(v.name)}">${esc(v.name)}</option>`).join("")}</datalist>`;

// ---------- persona (v0.20) ----------
function personaUse(name) {
  if (!name || name === S.config.personaPreset) return;
  presetLoad("persona", name);
  toast(`'${name}' 페르소나로 바꿨어요.`, "ok");
}
function renderPersona(root=main) {
  const map = S.config.personas || {};
  const cur = S.config.personaPreset || "";
  const names = Object.keys(map);
  const card = (name, p, active) => `<article class="ccard ${active ? "sel" : ""}" ${active ? "" : `data-personause="${esc(name)}" tabindex="0"`} aria-label="${esc(name)}">
      <div class="ccard-top">${charFace({ name: p.userName || name }, 48)}
        <div class="grow" style="min-width:0"><div class="ccard-name">${esc(name)}</div><div class="ccard-sub">${p.userName ? `불리는 이름 · ${esc(p.userName)}` : "이름 없이 불러요"}${p.language ? ` · ${esc(p.language)}` : ""}</div></div>
        ${active ? `<span class="tag ok">사용 중</span>` : `<button class="btn small" data-act="personaUseBtn" data-name="${esc(name)}">사용</button>`}</div>
      <p class="ccard-sheet">${p.persona ? esc(plain(p.persona)) : `<span class="count">소개가 비어 있어요</span>`}</p>
    </article>`;
  const unsaved = !cur || !map[cur];
  root.innerHTML = pageHead("캐릭터", `캐릭터들이 아는 '나'예요. 여러 개 만들어 두고 카드를 눌러 바꿔 써요. 고른 페르소나는 세이브(<b>${esc(S.config.world)}</b>)마다 기억돼요. {{user}}는 내 이름으로 바뀌어요.`, `<button class="btn primary" data-act="personaNew">새 페르소나</button>`) + charTabs() + `
    <div class="char-grid cols-${Math.min(3, Math.max(2, names.length + (unsaved ? 1 : 0)))}">
      ${unsaved ? card("(저장 안 된 페르소나)", { userName: S.config.userName, persona: S.config.persona, language: S.config.language }, true) : ""}
      ${names.map((n) => card(n, n === cur ? { userName: S.config.userName, persona: S.config.persona, language: S.config.language } : map[n], n === cur)).join("")}
    </div>
    <section class="card cdetail" style="margin-top:16px">
      <div class="cd-head">${charFace({ name: S.config.userName || "나" }, 48)}
        <div class="grow"><h2 style="margin:0">${unsaved ? "지금 페르소나" : esc(cur)}</h2><div class="count">사용 중 · 고치면 자동으로 저장돼요 · <span id="cntP">${countLabel(S.config.persona)}</span></div></div>
        <button class="btn small" data-act="personaRename" ${unsaved ? "disabled" : ""}>이름 바꾸기</button>
        <button class="btn small" data-act="personaSaveAs">${unsaved ? "이름 붙여 저장" : "복제"}</button>
        <button class="btn small danger" data-act="personaDelete" ${unsaved ? "disabled" : ""}>삭제</button></div>
      <div class="grid">${field("캐릭터들이 나를 부르는 이름", "config.userName", { placeholder: "비워 두면 이름 없이 대해요" })}${field("대화 언어", "config.language", { note: "예: 한국어" })}</div>
      ${S.config.game.mode==="minecraft" ? `<div class="grid" style="margin-top:12px">${field("다른 호칭 (선택)", "config.game.minecraft.userAliases", { placeholder: "예: 리더, 대장", note: "쉼표로 · 이 호칭도 매 줄마다 부르지 않게 줄여요" })}</div>
      <p class="hint">캐릭터들은 내 이름을 가끔만 불러요 (여섯 줄에 한 번 정도). 친구끼리 얼굴 보고 말할 땐 이름을 잘 안 부르니까요. 끄려면 마인크래프트 설정의 '말투와 기분'에서 "대사에서 내 이름 줄이기"를 끄세요.</p>` : ""}
      <label class="f" style="margin-top:12px"><span>내 소개</span>
        <textarea rows="8" data-bind="config.persona" data-count="#cntP" placeholder="예: {{user}}는 건축은 잘하지만 길치다. 캐릭터들과는 오래된 친구 사이.">${esc(S.config.persona)}</textarea></label>
    </section>`;
}

// ---------- memory of the current save (v0.21: its own page under 플레이) ----------
const MEM_TABS = [["story", "이야기"], ["people", "사람들"], ["scenes", "약속 · 장면"], ["log", "지난 대화"], ["link", "가져오기 · 보내기"], ["set", "기억 설정"]];
let memTab = "story";
/** v0.127.0: past conversations are a page of their own behind the same tabs. */
const memTabs = () => `<div class="page-tabs" role="tablist" aria-label="기억과 기록">${MEM_TABS.map(([k, t]) => { const on = k === (tab === "log" ? "log" : memTab); return `<button type="button" role="tab" ${k === "log" ? 'data-act="goTab" data-tab="log"' : `data-act="${tab === "log" ? "memGo" : "memTab"}"`} data-k="${k}" class="${on ? "on" : ""}" aria-selected="${on}">${t}</button>`; }).join("")}</div>`;
const memEdit = new Set();   // cards switched from reading to editing
function renderMemory() {
  main.innerHTML = pageHead("기억과 기록", `<b>${esc(S.config.world)}</b>에서 함께 겪은 일이에요. 세이브마다 따로 쌓여요.`) + memorySection();
  if (!lists.memory || lists.memory.world !== S.config.world) loadMemory();
}
/** A card that reads like a page, with its text box behind "고치기". The box stays in the page either way, so an
 *  edit in progress is always found by editingCards(). */
const memCard = (key, title, desc, read, edit, foot = "") => `<section class="card editable${memEdit.has(key) ? " editing" : ""}" data-memcard="${key}">
    <div class="sec-head"><div class="grow"><h2>${title}</h2>${desc ? `<div class="hint">${desc}</div>` : ""}</div><button type="button" class="btn small read-box" data-act="memEdit" data-k="${key}">고치기</button></div>
    <div class="read-box">${read}</div>
    <div class="edit-box">${edit}<div class="edit-foot">${foot || `<button type="button" class="btn small primary" data-act="memSave">저장</button><button type="button" class="btn small" data-act="memCancel" data-k="${key}">취소</button>`}</div></div></section>`;

// ---------- world info: sets of entries (v0.21, like SillyTavern); a save remembers which sets are on ----------
let wiSel = "";
const openEntries = new Set();
function wiStats(set) {
  const on = set.entries.filter((e) => e.enabled !== false);
  return `엔트리 ${set.entries.length}개 · 항상 ${on.filter((e) => e.constant).length} · 키워드 ${on.filter((e) => !e.constant).length}`;
}
function renderWorld() {
  const sets = S.worldInfo || [];
  const active = new Set(S.activeWorldInfo || []);
  if (!sets.some((x) => x.id === wiSel)) wiSel = (sets.find((x) => active.has(x.id)) || sets[0])?.id || "";
  const si = sets.findIndex((x) => x.id === wiSel);
  const set = sets[si];
  const card = (x) => {
    const first = x.entries.find((e) => String(e.content || "").trim());
    return `<article class="ccard ${x.id === wiSel ? "sel" : ""}" data-wipick="${esc(x.id)}" tabindex="0" aria-label="${esc(x.name)}">
      <div class="ccard-top"><div class="av wi-ic" aria-hidden="true">${ICON.world}</div>
        <div class="grow" style="min-width:0"><div class="ccard-name">${esc(x.name)}</div><div class="ccard-sub">${wiStats(x)}</div></div>
        <label class="switch" title="이 세이브에서 켜기" data-nopen><input type="checkbox" data-wion="${esc(x.id)}" ${active.has(x.id) ? "checked" : ""}><span></span></label></div>
      <p class="ccard-sheet">${first ? esc(plain(first.content)) : `<span class="count">엔트리가 비어 있어요</span>`}</p>
      <div class="ccard-tags">${active.has(x.id) ? `<span class="tag ok">이 세이브에서 켜짐</span>` : `<span class="tag">꺼짐</span>`}</div></article>`;
  };
  main.innerHTML = pageHead("캐릭터", `월드 정보(로어)를 세트로 만들어 두고, 세이브마다 켤 세트를 골라요. 지금 세이브 <b>${esc(S.config.world)}</b>에서 켜진 세트: ${active.size}개.`, `<button class="btn primary" data-act="wiNew">새 월드</button>`) + charTabs() +
    (sets.length ? `<div class="char-grid cols-${Math.min(3, Math.max(2, sets.length))}">${sets.map(card).join("")}</div>` : `<div class="card empty">아직 월드가 없어요. 오른쪽 위에서 새 월드를 만들어요.</div>`) +
    (set ? `<section class="card cdetail" style="margin-top:16px">
      <div class="cd-head"><div class="av wi-ic big" aria-hidden="true">${ICON.world}</div>
        <div class="grow char-id"><input type="text" class="name" data-bind="worldInfo.${si}.name" value="${esc(set.name)}" aria-label="월드 이름"><div class="count">${wiStats(set)}</div></div>
        <label class="switch"><input type="checkbox" data-wion="${esc(set.id)}" ${active.has(set.id) ? "checked" : ""}><span></span> 이 세이브에서 켜기</label>
        <button class="btn small" data-act="wiCopy">복제</button><button class="btn small danger" data-act="wiDelete">삭제</button></div>
      <p class="hint" style="margin:-6px 0 14px"><b>항상</b> 엔트리는 매번 캐릭터들에게 전해져요. <b>키워드</b> 엔트리는 그 단어가 최근 대화에 나올 때만 들어가요 (토큰 절약). {{user}}는 내 이름으로 바뀌어요.</p>
      <div class="we-list">${set.entries.map((e, ei) => wiEntry(si, e, ei)).join("") || `<p class="hint" style="margin:0 0 10px">엔트리가 없어요.</p>`}</div>
      <div class="row" style="margin-top:10px"><button class="btn small" data-act="weAdd">엔트리 추가</button></div>
    </section>` : "");
}
function wiEntry(si, e, ei) {
  const open = openEntries.has(e.id);
  const base = `worldInfo.${si}.entries.${ei}`;
  return `<div class="we ${e.enabled === false ? "off" : ""} ${open ? "open" : ""}">
    <div class="we-head">
      <label class="switch small" title="이 엔트리 쓰기"><input type="checkbox" data-bind="${base}.enabled" data-rerender="1" ${e.enabled !== false ? "checked" : ""}><span></span></label>
      <button class="we-title" data-act="weToggle" data-id="${esc(e.id)}" aria-expanded="${open}"><b>${esc(e.name || "이름 없는 엔트리")}</b><span class="count">${e.constant ? "" : esc(e.keys || "키워드 없음")}</span></button>
      ${e.constant ? `<span class="tag ok">항상</span>` : `<span class="tag">키워드</span>`}
      <span class="count">${countLabel(e.content)}</span>
      <button class="mv" data-act="weDel" data-i="${ei}" title="엔트리 지우기" aria-label="엔트리 지우기">✕</button></div>
    ${open ? `<div class="we-body"><div class="grid">
        ${field("이름 (메모)", `${base}.name`, { placeholder: "예: 마을, 엔더 드래곤" })}
        ${field("키워드", `${base}.keys`, { placeholder: "쉼표로 구분 · 예: 엔더, ender, 드래곤", note: "'항상'이면 안 씀" })}
        <div class="f end"><label class="check"><input type="checkbox" data-bind="${base}.constant" data-rerender="1" ${e.constant ? "checked" : ""}> 항상 넣기</label></div></div>
      <label class="f" style="margin-top:10px"><span>내용</span><textarea rows="6" data-bind="${base}.content" placeholder="캐릭터들이 아는 설정을 적어요.">${esc(e.content || "")}</textarea></label></div>` : ""}
  </div>`;
}
async function wiActive(id, on) {
  const ids = new Set(S.activeWorldInfo || []);
  if (on) ids.add(id); else ids.delete(id);
  const r = await api("PUT", "/api/world-info", { active: [...ids] });
  S.activeWorldInfo = r.activeWorldInfo;
  render();
}

// ---------- long-term memory (기억) ----------
let memoryRequest=0, savingNotes=0;
/** Summaries and scenes put right where they stand: the text, with its box behind "고치기". */
const fixBtn = '<button type="button" class="btn small read-box" data-act="textEdit">고치기</button>';
const fixBox = (kind, id, text) => `<div class="edit-box"><textarea rows="${kind === "session" ? 8 : 4}" maxlength="${kind === "session" ? 6000 : 1000}" data-text-edit="${kind}" data-id="${esc(id)}" aria-label="${kind === "session" ? "세션 요약" : "장면"} 고치기">${esc(text)}</textarea>
  <div class="edit-foot"><button type="button" class="btn small primary" data-act="textSave">저장</button><button type="button" class="btn small" data-act="textCancel">취소</button></div></div>`;
const textDirty = (but) => [...document.querySelectorAll("[data-text-edit]")].some((t) => t !== but && t.value !== t.defaultValue);
function editingCards(but) {
  return textDirty(but) || ["#memRel","#memProm","#memArcs","#memPeople"].some(id=>$(id) && $(id).value!==$(id).defaultValue) || storyPanel.editing();
}
async function loadMemory() {
  const world=S.config.world, seq=++memoryRequest;
  let m;
  try { m=await api("GET","/api/memory"); }
  catch(e) { m={world,error:e.message}; }
  if (world!==S.config.world || m.world!==world || seq!==memoryRequest) return;
  if (tab==="memory" && (editingCards() || document.activeElement?.matches("#memProm,#memRel,#memArcs,#memPeople,#memQuery,#linkBox *,[data-bind=worldMemory],[data-mempane=set] input[type=number]"))) {
    if ($("#memUpdate")) $("#memUpdate").hidden=false;
    return;
  }
  lists.memory=m;
  if (!m.error && !savingNotes && !dirty.has("worldMemory")) S.worldMemory=m.worldMemory;
  if (tab==="memory") render();
}
async function changeMemory(body,method="PUT",path="/api/memory") {
  const world=lists.memory.world;
  const seq=++memoryRequest;
  const result=await api(method,path,{world,coreVersion:lists.memory.coreVersion,...body});
  if (world!==S.config.world || tab!=="memory") return;
  if (seq!==memoryRequest) { lists.memory=null; render(); return; }
  lists.memory=result;
  render();
}
function promisesView(m) {
  const labels = { kept: "지킴", cancelled: "취소", manual: "직접 정리", archived: "이전 목록" };
  return `${m.core.promises.length ? m.core.promises.map((t, i) => `<div class="life-row"><span class="grow">${esc(t)}</span>
      <button type="button" class="btn small" data-act="promiseClose" data-i="${i}" data-status="kept">지킴</button>
      <button type="button" class="btn small plain" data-act="promiseClose" data-i="${i}" data-status="cancelled">취소</button></div>`).join("") : '<p class="hint">지금은 남은 약속이 없어요.</p>'}
    ${m.promiseHistory?.length ? `<details><summary>정리한 약속 ${m.promiseHistory.length}개</summary>
      ${m.promiseHistory.map((h) => `<div class="life-row"><span class="tag">${esc(labels[h.status] || "기록")}</span><span class="grow">${esc(h.text)}</span><small>${new Date(h.at).toLocaleDateString("ko-KR")}</small></div>`).join("")}</details>` : ""}`;
}
function pendingView(m) {
  if (S.config.game.mode !== "minecraft") return "";
  const pending = Object.entries(m.pending || {}).filter(([, r]) => r.until > Date.now());
  if (!pending.length) return "";
  return sec(`실행 대기 중인 일 <span class="count">${pending.length}개</span>`, "시간이 지나기 전에 여유가 생기면 동료가 직접 실행해요. 약속은 대화로만 기억해요.", pending.map(([k, r]) => `<div class="life-row"><b>${esc(k)}</b><span class="grow">${esc(r.lines.join(" → "))}</span><small>${new Date(r.until).toLocaleString("ko-KR")}까지</small><button type="button" class="btn small" data-act="waitCancel" data-k="${esc(k)}">대기 취소</button></div>`).join(""));
}
function sessionsView(m) {
  if (!m.sessions.length) return "";
  return `<div class="memory-archive">${sec(`세션 요약 <span class="count">${m.sessionCount}개 중 최근 ${m.sessions.length}개</span>`, "더 오래된 요약은 '지난 대화'나 기억 찾기에서 볼 수 있어요.", m.sessions.map((s) => `<details class="text-row"><summary>${new Date(s.at).toLocaleDateString("ko-KR")} · ${esc(s.what.slice(0, 40))}…</summary><p class="read-box" style="white-space:pre-wrap">${esc(s.what)}</p>${fixBtn}${fixBox("session", s.session, s.what)}
      ${s.notes ? `<div class="hint" style="white-space:pre-wrap">이 세션에서 생성한 월드 메모\n${esc(s.notes)}</div>` : ""}</details>`).join(""))}</div>`;
}
const arcText = (arcs) => (arcs || []).map((a) => `${a.title ? a.title + ": " : ""}${a.text}`.replace(/\s*\n\s*/g, " ")).join("\n\n");
/** Text back to threads; one whose title stayed keeps who lived it. */
function arcsFrom(text, old = []) {
  return String(text || "").split(/\n\s*\n/).map((t) => t.trim()).filter(Boolean).map((t) => {
    const m = /^([^:：\n]{1,80})[:：]\s*([\s\S]+)$/.exec(t), title = m ? m[1].trim() : "";
    return { title, text: m ? m[2].trim() : t, who: old.find((a) => a.title === title)?.who || [] };
  });
}
function linesToMap(text) {
  const out = {};
  for (const line of String(text || "").split("\n")) { const i = line.indexOf(":"); if (i > 0 && line.slice(i + 1).trim()) out[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  return out;
}
/** v0.91.0: which memories went along with the last lines, and what brought them up. */
function recalledView(m) {
  const rows = m.recalled || [];
  return sec("방금 떠올린 기억", "누가 어떤 말에 무엇을 떠올렸는지 보여 줘요. 한 번 떠올린 장면은 1시간 반쯤 쉬어서 같은 이야기를 되풀이하지 않아요. 직접 \"기억나?\"라고 물으면 쉬는 장면도 떠올려요. 큰 이야기와 알게 된 것, 약속은 늘 기억해요.",
    rows.map((r) => `<div class="life-row"><span class="grow"><b>${esc(r.who.join(", "))}</b> <small>${new Date(r.at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}${r.query ? ` · "${esc(r.query)}"` : ""}</small>${r.scenes.map((s) => `<br>${esc(s.what)}${s.kind === "session" ? " <small>(세션 요약)</small>" : ""}`).join("")}</span></div>`).join("") || '<p class="hint">허브를 켠 뒤로는 아직 없어요.</p>');
}
/** v0.94.0: what everybody's day was like. Closed by default: finding out by talking is the point. */
function todayView(m) {
  if (S.config.game.mode === "minecraft") return "";
  const t = m.today, energy = ["", "지쳤음", "낮음", "보통", "좋음", "아주 좋음"];
  const row = (label, v) => v ? `<p><b>${label}</b>${esc(v)}</p>` : "";
  return sec("오늘의 사정", "각자 자기 사정만 알고, 말로 꺼내야 다른 동료도 알게 돼요. 말수와 텐션, 혼자 있을 때 하려는 일에만 배어 나오고, 대답이 늦어지거나 부탁을 거절하는 이유가 되지는 않아요.",
    t ? `<details><summary>열어 보기 (스포일러)</summary>${Object.values(t.people).map((p) => `<div class="person">${avatar(p.name, 44)}<div><h3>${esc(p.name)} <span class="count">컨디션 ${energy[p.energy] || "보통"} · ${new Date(t.at + p.sleepyIn * 3600_000).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" })}쯤 졸림</span></h3>${row("들어오기 전", p.before)}${row("마음에 걸린 일", p.mind)}${row("하고 싶은 것", p.wants)}</div></div>`).join("")}</details>` : '<p class="hint">아직 없어요. 게임에 들어가면 하루에 한 번 정해요.</p>',
    `<button type="button" class="btn small" data-act="todayNow" title="요약 모델을 한 번 호출해요">${t ? "다시 정하기" : "지금 정하기"}</button>`);
}
const relText = (rel) => Object.entries(rel || {}).map(([k, v]) => `${k}: ${v}`).join("\n");
function peopleView(m) {
  const people = m.core?.people || {}, rel = m.core?.relations || {}, names = [...new Set([...Object.keys(people), ...Object.keys(rel)])];
  if (!names.length) return '<p class="hint">아직 없어요. 세션을 몇 번 하면 서로에 대해 알게 된 것이 쌓여요.</p>';
  return names.map((n) => `<div class="person">${avatar(n, 44)}<div><h3>${esc(n)}</h3>${people[n] ? `<p>${esc(people[n])}</p>` : ""}${rel[n] ? `<p><b>요즘</b>${esc(rel[n])}</p>` : ""}</div></div>`).join("");
}
function scenesView(m) {
  const scenes = m.scenes || [];
  return sec(`장면 <span class="count">${m.sceneCount - m.sessionCount}개</span>`, "자잘한 사건은 장면으로 따로 두었다가, 지금 하는 말이나 위치와 관련 있을 때만 떠올려요. 그 자리에 없던 캐릭터는 그 장면을 몰라요.", `
      <form class="row nowrap" id="memSearchForm"><input type="text" id="memQuery" placeholder="기억 찾기 (예: 다이아, 용암, 스티브)" autocomplete="off" aria-label="기억 찾아보기"><button class="btn">찾기</button></form>
      <div id="memFound"></div>
      <div style="margin-top:12px">${scenes.slice(0, 15).map((x) => `<div class="scene text-row"><div class="grow"><p class="read-box">${x.live ? '<span class="tag ok">이번 세션</span> ' : ""}${x.past ? '<span class="tag">예전 일</span> ' : ""}${esc(x.what)}</p>
        <span class="count">${[x.day, x.place, x.who?.join(", ")].filter(Boolean).map(esc).join(" · ")}</span>${x.past ? `<div class="row" style="margin-top:6px"><span class="count">지금은 ${esc(x.past)}</span><button type="button" class="btn small" data-act="sceneStill" data-id="${esc(x.id)}">아직 그대로예요</button></div>` : ""}${fixBox("scene", x.id, x.what)}</div>
        ${fixBtn}
        <button type="button" class="mv" data-act="sceneDel" data-id="${esc(x.id)}" title="이 장면 지우기" aria-label="장면 지우기">✕</button></div>`).join("") || `<p class="hint">아직 없어요. 세션을 하고 끝내면 생겨요. '지난 대화'에서 요약을 만들어도 돼요.</p>`}</div>`);
}
function memorySection() {
  const m = lists.memory;
  if (!m || m.world !== S.config.world) return '<div class="card empty">기억을 불러오는 중이에요.</div>';
  if (m.error) return sec("기억을 불러오지 못했어요", esc(m.error), '<button class="btn" data-act="memRefresh">다시 불러오기</button>');
  const arcs = m.core?.arcs || [], notes = String(S.worldMemory || "").split("\n").map((t) => t.replace(/^\s*[-*•]\s*/, "").trim()).filter(Boolean);
  const album = S.config.game.mode==="sims" && S.status.sims?.edition!==4;   // The Sims 4 keeps no scrapbook
  if (!MEM_TABS.some(([k]) => k === memTab) || memTab === "log") memTab = "story";
  const pane = (k, html) => `<div data-mempane="${k}" ${memTab === k ? "" : "hidden"}>${html}</div>`;
  return `${memTabs()}
    <div class="notice warn row" hidden id="memUpdate"><span class="grow">기억이 갱신됐어요. 편집 중인 내용을 확인하고 새로고침해 주세요.</span><button type="button" class="btn small" data-act="memRefresh">새로고침</button></div>` +
    pane("story", memCard("arcs", "우리 이야기", `여러 세션을 관통하는 큰 흐름이에요. 캐릭터들이 늘 기억해요.${m.arcInfo?.at ? ` ${new Date(m.arcInfo.at).toLocaleDateString("ko-KR")}에 세션 ${m.arcInfo.sessions}개로 정리했어요.` : ""}`,
      arcs.length ? `<div class="story">${arcs.map((a) => `<div>${a.title ? `<h3>${esc(a.title)}</h3>` : ""}<p>${esc(a.text)}</p></div>`).join("")}</div>` : '<p class="hint">아직 없어요. 세션 요약이 3개 이상이면 다음 세션이 끝날 때 저절로 생겨요.</p>',
      `<label class="f"><span>한 이야기씩 "제목: 내용"으로 쓰고, 사이에 빈 줄을 하나 넣어요.</span><textarea rows="14" id="memArcs">${esc(arcText(arcs))}</textarea></label>`) +
      memCard("world", "월드 메모", "장소와 진행 상황이에요. 세션 요약을 만들면 저절로 갱신되고, 매번 캐릭터들에게 전해져요.",
      notes.length ? `<ul class="facts">${notes.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : '<p class="hint">아직 비어 있어요.</p>',
      `<textarea rows="12" data-bind="worldMemory" aria-label="월드 메모" placeholder="예: 기지는 강 옆 벚꽃 언덕. 첫날 밤 크리퍼에게 집이 날아감.">${esc(S.worldMemory)}</textarea>`,
      `<button type="button" class="btn small primary" data-act="memDone" data-k="world">완료</button><span class="count">쓰는 대로 저장돼요</span>`) +
      (S.config.game.mode==="minecraft" ? storyPanel.page() : "") + (album ? simsPanel.memories(m.scrapbook || []) : "")) +
    pane("people", memCard("people", "사람들", "함께 지내며 서로 알게 된 것과 지금 사이예요. 최근 세션에서 달라진 마음은 '요즘'으로 붙었다가, 우리 이야기를 정리할 때 하나로 합쳐져요.", peopleView(m),
      `<label class="f"><span>알게 된 것</span><textarea rows="9" id="memPeople">${esc(relText(m.core?.people))}</textarea><small class="help">한 줄에 한 명 · 내 이름 줄은 모두가, 캐릭터 줄은 그 캐릭터가 기억해요</small></label>
       <label class="f"><span>요즘 달라진 것</span><textarea rows="7" id="memRel" placeholder="Steve: 나를 놀리지만 아끼는 사이. Alex와는 라이벌.">${esc(relText(m.core?.relations))}</textarea><small class="help">한 줄에 한 명 · "이름: 지금 사이가 어떤지" · 다음에 이야기를 정리할 때 위 칸에 합쳐지고 비워져요</small></label>`) + todayView(m)) +
    pane("scenes", memCard("prom", `약속과 계획 <span class="count">${(m.core?.promises || []).length}개</span>`, "", promisesView(m),
      `<label class="f"><span>지키지 않은 약속 · 계획</span><textarea rows="6" id="memProm">${esc((m.core?.promises || []).join("\n"))}</textarea><small class="help">한 줄에 하나</small></label>`) + pendingView(m) + scenesView(m) + recalledView(m) + sessionsView(m)) +
    pane("link", linkPanel.page()) + pane("set", memorySettings(m));
}

const SEC_INFO = {
  game: "마인크래프트에서 친구들이 참고할 상황 설명이에요.",
  format: "답변을 JSON으로 받기 위한 규칙이라 항상 보내요. 최대 대사 수, 언어, 감정 태그 안내가 자동으로 들어가요.",
  characters: "참여 중인 캐릭터의 설정이 들어가요. '캐릭터' 메뉴에서 고쳐요.",
  player: "내 소개(페르소나)가 들어가요. 비어 있으면 빠져요. '캐릭터'의 '나'에서 고쳐요.",
  world: "지금 세이브의 기억이 아래 순서대로 들어가요. 비어 있으면 빠져요. '기억과 기록'에서 고쳐요.",
  lore: "이 세이브에서 켠 월드 정보가 들어가요 ('항상' 엔트리 + 최근 대화에 키워드가 나온 엔트리). '캐릭터'의 '월드'에서 고쳐요.",
};
const SEC_GO = { characters: "chars", player: "persona", world: "memory", lore: "world" };
let promptMem = null, promptMemAsk = 0;   // {world: save, parts}
const OUT_FROM = { st: "실리태번", marinara: "마리나라 엔진", other: "그 밖의 앱" };
const memRows = ({ parts: p }) => [{ name: "월드 메모", text: p.world, go: "story" }, { name: "우리 이야기 · 사람들 · 약속", text: p.core, go: "people" },
  ...p.outside.map((x) => ({ name: x.title || OUT_FROM[x.source] || "가져온 기억", tag: "가져온 기억", go: "link", text: x.text, out: x.state !== "in",
    note: x.state === "off" ? "꺼 둬서 빠졌어요" : x.state === "away" ? `${x.who.join(", ")}: 지금 참여하지 않아서 빠졌어요` : (x.who.length ? `${x.who.join(", ")}만 알아요` : "모두 알아요") + (x.brief ? ", 핵심만 늘 들어가요" : "") }))];
const memPartsHtml = () => promptMem?.world !== S.config.world ? '<p class="hint">불러오는 중이에요.</p>' : memRows(promptMem).filter((r) => r.tag || r.text.trim()).map((r) => `<div class="life-row"><span class="grow"><b>${esc(r.name)}</b> ${r.tag ? `<span class="tag">${r.tag}</span>` : ""} <small>${[r.note, r.out ? "" : tokLabel(tok(r.text))].filter(Boolean).map(esc).join(" · ")}</small>
  <details><summary>내용 보기</summary><p style="white-space:pre-wrap">${esc(r.text)}</p></details></span><button type="button" class="btn small" data-act="memGo" data-k="${r.go}">고치기</button></div>`).join("") || '<p class="hint">아직 기억이 없어요.</p>';
/** Asked again whenever the page is drawn: the cast and the memories change elsewhere. */
async function loadPromptMem() {
  const seq = ++promptMemAsk, world = S.config.world;
  let r; try { r = await api("GET", "/api/prompt/preview"); } catch { return; }
  if (seq !== promptMemAsk || world !== S.config.world) return;
  promptMem = { world, parts: r.memory };
  const box = $("#pmMem"), count = $("#pmMemCount"), n = secSize({ id: "world" });
  if (box) box.innerHTML = memPartsHtml();
  if (count) count.textContent = n ? tokLabel(n) : "비어 있음";
}
function secSize(x) {
  if (x.id === "acting") return tok(x.content || S.presets.acting);
  if (x.id === "game") return tok(S.config.game.context[S.config.game.mode] || S.presets.context[S.config.game.mode] || "");
  if (x.id === "characters") return S.characters.filter((c) => c.enabled !== false).reduce((n, c) => n + tok(c.sheet) + tok(c.play || ""), 0);
  if (x.id === "player") return tok(S.config.persona);
  if (x.id === "world") { const m = promptMem?.world === S.config.world && promptMem; return m ? memRows(m).reduce((n, r) => n + (r.out ? 0 : tok(r.text)), 0) : tok(S.worldMemory); }
  if (x.id === "lore") return (S.worldInfo || []).filter((w) => (S.activeWorldInfo || []).includes(w.id)).reduce((n, w) => n + w.entries.filter((e) => e.enabled !== false && e.constant).reduce((m, e) => m + tok(e.content), 0), 0);
  return tok(x.content);
}
function renderPrompt(root=main) {
  const secs = S.config.prompt.sections;
  if (!secs.some((x) => x.id === selSec)) selSec = secs[0]?.id;
  const i = secs.findIndex((x) => x.id === selSec);
  const x = secs[i];
  const mode = S.config.game.mode;
  let editor = "";
  if (x.id === "acting") editor = `<textarea rows="22" data-bind="config.prompt.sections.${i}.content" aria-label="연기 지침">${esc(x.content || S.presets.acting)}</textarea>
      <div class="row" style="margin-top:8px"><span class="count grow">${x.content ? "직접 고친 내용" : "기본값"}</span><button class="btn small" data-act="secReset" ${x.content ? "" : "disabled"}>기본값으로</button></div>`;
  else if (x.id === "game") editor = `<p class="hint" style="margin:0 0 8px">지금 게임 종류: <b>${esc((S.presets.gameModes.find((g) => g[0] === mode) || [])[1] || mode)}</b></p>
      <textarea rows="8" data-bind="config.game.context.${mode}">${esc(S.config.game.context[mode] || S.presets.context[mode])}</textarea>
      <div class="row" style="margin-top:8px"><span class="count grow">${S.config.game.context[mode] ? "직접 고친 내용" : "기본값"}</span><button class="btn small" data-act="contextReset" ${S.config.game.context[mode] ? "" : "disabled"}>기본값으로</button></div>`;
  else if (SEC_INFO[x.id]) editor = `<p class="hint" style="margin:0">${SEC_INFO[x.id]}</p>${SEC_GO[x.id] ? `<button class="btn small" style="margin-top:10px" data-act="goTab" data-tab="${SEC_GO[x.id]}">고치러 가기</button>` : ""}${x.id === "world" ? `<div id="pmMem" style="margin-top:12px">${memPartsHtml()}</div>
      <p class="hint" style="margin:10px 0 0">대화 중에는 이 뒤에 이번 세션의 짧은 정리도 붙어요. 떠올린 장면은 여기가 아니라 최근 대화 앞에 따로 들어가요.${mode === "minecraft" ? " 마인크래프트에서 몸이 있는 캐릭터도 같은 기억을 받아요." : ""}</p>` : ""}`;
  else editor = `${x.id === "extra" ? "" : `<div class="grid" style="margin-bottom:10px">${field("항목 이름", `config.prompt.sections.${i}.name`)}</div>`}
      <textarea rows="10" data-bind="config.prompt.sections.${i}.content" placeholder="${x.id === "extra" ? "예: 스포일러 금지. 내가 죽으면 놀리기." : "모델에게 보낼 내용. {{user}}는 내 이름으로 바뀌어요."}">${esc(x.content)}</textarea>
      ${["acting", "extra"].includes(x.id) ? "" : `<div class="row" style="justify-content:flex-end;margin-top:8px"><button class="btn small danger" data-act="secDelete">이 항목 삭제</button></div>`}`;
  root.innerHTML = pageHead("AI 지시문 (프롬프트)", "AI에게 매번 보내는 내용이에요. 위에서부터 이 순서대로 보내요. 항목을 눌러 내용을 고쳐요.",
      `<button class="btn" data-act="promptPreview">전체 미리보기</button>`) +
    `<div class="split"><section class="card">${presetBar("프리셋", Object.keys(S.config.promptPresets || {}), S.config.prompt.preset || "", "prompt")}
      <div class="pm">
        <ol class="pm-list" aria-label="프롬프트 항목">${secs.map((y, k) => `<li class="pm-row ${y.id === selSec ? "on" : ""} ${y.enabled ? "" : "off"}" data-sec="${esc(y.id)}">
          <span class="pm-move"><button class="mv" data-act="secMove" data-k="${k}" data-d="-1" ${k ? "" : "disabled"} aria-label="위로">▲</button><button class="mv" data-act="secMove" data-k="${k}" data-d="1" ${k < secs.length - 1 ? "" : "disabled"} aria-label="아래로">▼</button></span>
          <label class="switch small" title="${y.locked ? "항상 보내요" : "보내기 켜기/끄기"}"><input type="checkbox" data-bind="config.prompt.sections.${k}.enabled" data-rerender="1" ${y.enabled ? "checked" : ""} ${y.locked ? "disabled" : ""}><span></span></label>
          <button class="pm-name" data-act="secSelect" data-id="${esc(y.id)}">${esc(y.name)}${y.builtin ? ` <span class="tag">자동</span>` : ""}</button>
          <span class="count" ${y.id === "world" ? 'id="pmMemCount"' : ""}>${y.id === "format" ? "항상 보냄" : secSize(y) ? tokLabel(secSize(y)) : "비어 있음"}</span></li>`).join("")}</ol>
        <button class="btn small" data-act="secAdd" style="margin-top:8px">새 항목</button>
      </div></section>
    <section class="card"><div class="sec-head"><div class="grow"><h2>${esc(x.name)}</h2></div>${x.builtin ? `<span class="tag">허브가 자동으로 채움</span>` : ""}</div>${editor}</section></div>`;
  loadPromptMem();
}

function bridgeCards() {
  const b = S.bridge || { chat: {}, mod: {} };
  const c = b.chat, m = b.mod, st = m.stats || {}, br = m.brain || {};
  const mcfg = "config.game.minecraft";
  const chatState = !c.instance ? `<span class="tag">게임 폴더를 못 찾음</span>` : !c.hasKubeJS ? `<span class="tag">이 게임에는 KubeJS 없음</span>` : !c.installed ? `<span class="tag">설치 안 됨</span>` : !c.current ? `<span class="tag warn">업데이트 필요</span>` : c.running && c.stamp && c.running !== c.stamp ? `<span class="tag warn" title="게임이 아직 예전 스크립트로 돌고 있어요">설치됨 · 게임 재시작 필요</span>` : `<span class="tag ok">설치됨</span>`;
  const last = st.lastAt ? `마지막 요청 ${new Date(st.lastAt).toLocaleTimeString("ko-KR")} · ${esc(st.last)}` : "아직 모드에서 온 요청 없음";
  return sec("게임 연결 스크립트", "현재 팩의 KubeJS 파일 4개를 관리해요. 채팅 표시와 정리, 동료 조작, 게임 상태 전달, 방어구 내구도를 담당해요. 아래 ‘게임팩 · 모드’에 표시되는 스크립트도 포함돼요. 동료 모드 자체와 선택 패치는 별도예요. 동료가 블록을 캐거나 놓을 수 있으니 중요한 월드는 먼저 백업해 주세요. 게임을 끄고 변경한 뒤 다시 켜 주세요.", `
      <div class="row" id="connectionScripts">${chatState}<span class="count grow">${esc(c.instance || "")}</span>
        ${c.installed && c.current ? "" : `<button class="btn small primary" data-act="chatBridge" data-instance="${esc(c.instance)}" data-install="1" ${c.hasKubeJS ? "" : "disabled"}>${c.installed ? "업데이트" : "설치"}</button>`}
        ${c.installed ? `<button class="btn small danger" data-act="chatBridge" data-instance="${esc(c.instance)}" data-install="">제거</button>` : ""}</div>`) +
    sec(`캐릭터 몸 붙이기 <span class="tag">실험</span>`, "PlayerEngine + Player2NPC 모드(1.4.0)가 AI 요청을 허브로 보내게 해요. 켜면 '게임 안에 몸으로 등장'을 체크한 캐릭터는 모드가 움직이고 말하며, 목소리는 허브에서 나와요. 게임 안에서 H 키(조작 설정의 Player2NPC → Open character screen)를 누르면 캐릭터를 소환하는 화면이 열려요.", `
      <div class="toggles">
        <label class="switch"><input type="checkbox" data-bind="${mcfg}.modBridge" data-rerender="1" ${S.config.game.minecraft.modBridge ? "checked" : ""}><span></span> 모드를 허브에 연결</label>
        ${row("내 곁에서 지내라고 일러두기", "일이 끝나면 돌아오고, 가까운 곳에서 일해요", `${mcfg}.modStayClose`)}
      </div>
      <p class="hint" style="margin:0">소환 대상 · ${bodyNames()}<br>
      연결 파일: ${m.available === false ? "이 PC에서는 위치를 찾지 못함" : m.linked ? "허브로 연결됨" : m.other ? `Player2 앱이 쓰는 중 (포트 ${esc(m.other)})` : "연결 안 됨"} · 모드 요청 ${st.requests || 0}회 · ${last}</p>
      <details class="settings-extra"><summary>모델 호출과 아이템 목록 상태</summary><p class="hint">메인 모델 호출: 따로 ${br.single || 0} · 묶어서 ${br.grouped || 0} (묶음 덕에 아낀 호출 ${br.fromCache || 0}) · 보조가 넘긴 일 ${br.escalated || 0}<br>
      보조 모델 호출: 단계 이어가기·고치기 ${br.worker || 0} · 모드 자체 작업(기억 등) ${br.side || 0}<br>
      모델 없이 처리: 계획한 단계 ${br.fromSteps || 0} · 끝난 일 ${br.planDone || 0} · 지난 명령 보고 ${br.stale || 0} · 알림 ${br.quietInfo || 0} · 캐릭터끼리 잡담 ${br.skippedAi || 0} · 단계 한도로 멈춤 ${br.stopped || 0} · 이름 고침 ${br.fixedCmds || 0} · 제작 준비 ${br.craftPrep || 0}<br>
      게임 아이템 목록: ${b.catalog?.loaded ? `${(b.catalog.items || 0).toLocaleString("ko-KR")}개 · 제작법 ${(b.catalog.recipes || 0).toLocaleString("ko-KR")}개${b.catalog.korean ? " · 한글 이름" : ""}` : "아직 없음 (스크립트 업데이트 후 게임에 들어가면 만들어져요 · 그 전엔 기본 바닐라 목록)"}${st.unknown?.length ? `<br>허브가 모르는 요청: ${esc(st.unknown.join(", "))}` : ""}</p>
      </details><div class="row" style="margin-top:10px"><button class="btn small" data-act="bridgeRefresh">상태 새로 보기</button></div>`) + "";
}

const VIBE_KO = { hyper: "신남", playful: "장난기", curious: "호기심", calm: "차분", proud: "뿌듯", bored: "심심", shy: "쑥스러움", sad: "시무룩", sleepy: "졸림", grumpy: "뾰로통" };
// v0.31: chests at the base (what the game script last saw in them), with the player's own names
const CHEST_KIND = { ores: "광물", blocks: "블록", wood: "나무", food: "음식", farm: "농사", mob: "몹 전리품", gear: "장비", misc: "기타", empty: "비어 있음" };
function chestAuto(c) {
  const k = c.auto?.kind || "";
  if (k === "empty") return "빈 상자";
  if (k === "mixed") return `섞임 (${String(c.auto?.second || "").split("+").map((x) => CHEST_KIND[x] || x).join(" · ")})`;
  return `${CHEST_KIND[k] || k} 창고`;
}
function chestCard(mcfg) {
  const chests = Object.entries((S.life || {}).chests || {}).sort((a, b) => a[1].x - b[1].x || a[1].z - b[1].z);
  const ago = (at) => { const m = Math.round((Date.now() - (at || 0)) / 60000); return m < 2 ? "방금" : m < 90 ? `${m}분 전` : `${Math.round(m / 60)}시간 전`; };
  const rows = chests.map(([key, c]) => {
    const top = Object.entries(c.items || {}).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, n]) => `${esc(k)} ${n}`).join(", ");
    return `<div class="row nowrap" style="gap:8px;margin-bottom:8px;align-items:flex-start">
      <div style="min-width:120px"><b>${esc(chestAuto(c))}</b><div class="hint" style="margin:0">${c.x}, ${c.y}, ${c.z}${c.double ? " · 큰 상자" : ""}</div></div>
      <div class="grow"><input type="text" data-chest-label="${esc(key)}" value="${esc(c.label || "")}" placeholder="${c.sign ? `표지판: ${esc(c.sign)} · 여기 적으면 이 이름이 우선` : "이름 (예: 광물 창고) · 상자에 표지판을 붙여도 돼요 · 비우면 자동"}" aria-label="상자 이름"><div class="hint" style="margin:4px 0 0">${top || "비어 있음"}${Object.keys(c.items || {}).length > 6 ? " …" : ""} · 빈칸 ${c.free} · ${ago(c.at)}</div></div>
      <button class="btn small danger" data-act="chestForget" data-key="${esc(key)}" aria-label="잊기">✕</button></div>`;
  }).join("");
  return `<button class="btn small" data-act="chestScan">지금 다시 보기</button>
      <p class="hint" style="margin:0 0 8px">동료는 기지의 일반 상자에서 작업에 필요한 재료를 꺼내요. 개인·보호 상자는 제외해요. <b>!창고기억</b>으로 지금 배치를 확인하고, 분산되거나 제외된 품목이 나오면 5분 안에 <b>!창고기억 저장</b>으로 확정하세요. <b>!창고정리</b>는 기억한 위치부터 채우고 <b>!창고재분류</b>는 이번에만 표지판을 기준으로 정리해요.</p>
      <div class="checks" style="margin-bottom:10px">${row("기지 상자 기억하기", "상자를 읽어 두고 친구들에게 알려 줘요", `${mcfg}.baseChests`)}
        ${row("종류별로 정리하기", "광물, 블록, 나무, 음식, 농사, 몹, 장비, 기타로 나눠요. 표지판이나 이름이 종류면 그 상자에 넣고, 다른 이름이면 그대로 둬요", `${mcfg}.sortByKind`)}
        ${row("같은 물건이 있는 상자부터 넣기", "분류가 맞는 상자 가운데서 찾아요. 여러 곳이면 구체적인 표지판, 같은 품목의 수량 순으로 골라요", `${mcfg}.preferStocked`)}
        ${row("표지판 보고 분류하기", "철 원석은 철 → 원석 → 광물 → 광질(Mining) 순서로 찾아요. 갈 곳이 없으면 잡동사니에 넣어요. 표지판 없는 상자는 !창고기억 지정 raw_iron 처럼 직접 지정할 수 있어요", `${mcfg}.chestSigns`)}
        ${row("상자가 모자라면 새로 만들기", "기지에 있는 나무로 만들고, 나무도 없으면 구해 와서 다시 정리해요", `${mcfg}.sortMakeChests`)}
        ${row("말로 부탁한 창고 정리 챙기기", "\"창고 정리해줘\"라고 했는데 아무도 안 하면 허브가 한 명에게 맡겨요", `${mcfg}.sortAuto`)}</div>
      ${rows || `<p class="hint" style="margin:0 0 12px">아직 본 상자가 없어요.</p>`}`;
}
document.addEventListener("change", async (e) => {
  const key = e.target.dataset?.chestLabel;
  if (key === undefined) return;
  try { S.life = (await api("POST", "/api/chests/label", { key, label: e.target.value })).life; render(); } catch (err) { toast(err.message, "error"); }
});

// ---------- companions (behaviour of the embodied characters) ----------

// ---------- the settings pages of a game: what is changed often on top, the rest in topics (one level, never two) ----------
/** A switch with a short name and a line about it. */
const row = (title, sub, path) => `<label class="check"><input type="checkbox" data-bind="${path}" ${getPath(path) ? "checked" : ""}> <span class="ck-t">${esc(title)}${sub ? `<small>${esc(sub)}</small>` : ""}</span></label>`;
/** [[title, what is in it, html]] */
const topicList = (list) => `<section class="card topics">${list.map(([title, sub, content]) => `<details class="crew-topic" data-fold="${esc(title)}"><summary><span class="fold-t"><b>${esc(title)}</b><span class="fold-sub">${esc(sub)}</span></span></summary>${content}</details>`).join("")}</section>`;
const foldBar = (list) => list.length < 3 ? "" : `<div class="fold-bar"><b class="grow">더 자세히</b><button type="button" class="btn small ghost" data-foldall="1">모두 펼치기</button><button type="button" class="btn small ghost" data-foldall="0">모두 접기</button></div>`;
const topics = (list) => foldBar(list) + topicList(list);
/** Remembers which topics are open, and counts what is on in each. */
function wireFolds(root) {
  let open;
  try { open = new Set(JSON.parse(localStorage.getItem("hub-fold-crew") || "[]")); } catch { open = new Set(); }
  for (const fold of root.querySelectorAll("[data-fold]")) {
    fold.open = open.has(fold.dataset.fold);
    fold.addEventListener("toggle", () => {
      if (!fold.isConnected) return;
      if (fold.open) open.add(fold.dataset.fold); else open.delete(fold.dataset.fold);
      try { localStorage.setItem("hub-fold-crew", JSON.stringify([...open])); } catch {}
    });
    const boxes = [...fold.querySelectorAll('input[type=checkbox][data-bind]')];
    if (boxes.length) {
      const count = document.createElement("span");
      count.className = "fold-n";
      const update = () => { count.textContent = boxes.filter(b=>b.checked).length + "/" + boxes.length + " 켜짐"; };
      fold.querySelector("summary").append(count);
      fold.addEventListener("input", update);
      update();
    }
  }
  const bar = root.querySelector(".fold-bar");
  if (bar) bar.onclick = e => {
    const button = e.target.closest("[data-foldall]");
    if (button) for (const fold of root.querySelectorAll("[data-fold], .crew-help")) fold.open = button.dataset.foldall === "1";
  };
}
/** A Minecraft page about the companions with a body. */
function bodyPage(root, title, sub, rows, list) {
  root.innerHTML = pageHead(title, `${sub} 세이브 <b>${esc(S.config.world)}</b>에만 적용돼요.`) +
    (S.config.game.minecraft.modBridge ? "" : `<div class="notice warn">게임 연결에서 ‘모드를 허브에 연결’을 켜야 여기 설정이 적용돼요.</div>`) +
    `<div class="group">${rows.join("")}</div>` + topics(list);
  wireFolds(root);
}
const MCFG = "config.game.minecraft";
const mcRow = (title, sub, key) => swRow(title, sub, `${MCFG}.${key}`);

/** Minecraft: 역할과 자유 시간 · Zomboid: 친구들의 행동 · The Sims: 심들의 행동 */
function renderCrew(root = main) {
  const mode = S.config.game.mode;
  if (mode !== "minecraft") { root.innerHTML = mode === "sims" ? simsPanel.crew() : pzCrew(); return; }
  const mcfg = MCFG;
  bodyPage(root, "역할과 자율행동", "친구들이 어떤 사이로 지내고, 시키지 않을 때 무엇을 할지 정해요.", [
    `<label class="lrow flat">${rowText("기본 역할", "도우미는 부탁을 먼저 챙기고, 친구는 함께 놀 일을 찾고, 자유는 자기 생활을 해요")}<select data-bind="${mcfg}.companionMode" data-rerender="1" aria-label="기본 역할">${[["helper", "도우미"], ["friend", "친구"], ["free", "자유"]].map(([k, t]) => `<option value="${k}" ${(getPath(`${mcfg}.companionMode`) || "helper") === k ? "selected" : ""}>${t}</option>`).join("")}</select></label>`,
    pickRow("할 일이 없으면 스스로 움직이기", "맡긴 일이 없을 때 이만큼마다 직접 할 일을 골라요", `${mcfg}.modAutonomyMinutes`, [[0, "안 함"], [3, "3분마다"], [5, "5분마다"], [10, "10분마다"]], "분마다"),
    mcRow("가까이 가면 쳐다보기", "일하는 중이어도 다가가면 한 번 돌아봐요", "lookAtPlayer"),
  ], [
      ["부탁한 일과 보고", "부탁을 언제까지 지키고 어떻게 알릴지", `        <div class="grid">
        </div>
        <p class="hint" style="margin:0 0 8px"><b>도우미</b>는 부탁과 공동 목표를 먼저 챙겨요. <b>친구</b>는 같이 놀자고 제안하고 수락한 동행을 우선해요. <b>자유</b>는 자기 집과 작업장을 중심으로 살며 부탁을 거절하거나 거래를 제안할 수 있어요. 친구와 자유 모두 각자의 취미와 생활 시간대가 있고 서로 찾아가거나 함께 놀 수 있어요. 캐릭터별 역할은 캐릭터 탭의 ‘게임 속 역할’에서 정해요.</p>
        <div class="checks">
          ${row("먼저 제안하고 돕기", "친구는 함께할 일을 찾고, 자유는 자기 사정과 관계에 따라 결정해요", `${mcfg}.initiative`)}
          ${row("시킨 일 끝까지 하기", "끝나거나 내가 바꿀 때까지 유지해요. 따라와 = 계속 따라옴 · 나무 많이 = 몇 세트 캐고 와서 보고 · 나무 캐 = 적당히 캐고 더 할지 물어봄 · 계속 캐 = 그만할 때까지. 채팅 !할일, !해제", `${mcfg}.standingOrders`)}
          ${row("다 하면 알려 주기", "내가 시킨 일이 다 끝나면 짧게 말해요", `${mcfg}.reportDone`)}
        </div>
      `],
      ["자유 시간에 할 일 정하기", "횟수 한도, 돌아다니기, 자기 점검", `        <p class="hint" style="margin:0 0 8px">내가 한동안 아무것도 안 시키면, 한가한 캐릭터들이 한 번의 호출로 각자 할 일을 정해서 움직여요 (목표, 식량·나무·횃불 같은 잡일, 근처 구경). 바쁜 캐릭터와 내가 따라오라고 한 캐릭터는 하던 걸 계속해요. 시키지 않았는데 그냥 따라다니는 캐릭터는 한가한 걸로 쳐요.</p>
        <div class="grid">
          ${field("시간당 최대 횟수", `${mcfg}.modAutonomyPerHour`, { kind: "num", min: 1, note: "다 쓰면 그 시간엔 안 물어봐요 · 간격 3분이면 20" })}
          ${field("가만히 서 있다가 할 일을 정하기까지 (초)", `${mcfg}.idleNudgeSec`, { kind: "num", min: 0, note: "친구·자유 역할만 · 시키지 않았는데 따라만 다니면 그 두 배 · 캐릭터마다 호출 1번 (스스로 다음 단계 시간당 한도를 같이 써요) · 0 = 끄기" })}
        </div>
        <div class="checks">
          ${row("근처 돌아다니기", "할 일이 없을 때 모델을 부르지 않고 돌아다녀요. 내가 멀어지면 내 쪽으로 와요", `${mcfg}.wander`)}
          ${row("할 일을 정할 때 내 화면도 보기", "스크린샷을 함께 보내서 이미지 토큰이 들어요", `${mcfg}.modAutonomyShot`)}
          ${row("스스로 돌아보고 다음 할 일 정하기", "자유 시간과 개인 프로젝트 일이 끝나면, 뭘 얻었고 뭐가 더 필요한지 생각해서 이어 가요. 내가 시킨 일은 끝나면 알려 주고 기다려요", `${mcfg}.selfCheck`)}
        </div>
        <div class="grid">
          ${field("친구마다 스스로 할 일 정하기 (한 시간에 최대)", `${mcfg}.selfCheckPerHour`, { kind: "num", min: 1, note: "끝날 때마다 '이제 뭐 하지?'를 한 번 생각해요 (모델 호출 1번)" })}
          ${field("대화가 없으면 할 일 정하기를 멈추기까지 (분)", `${mcfg}.selfCheckAfkMin`, { kind: "num", min: 0, note: "자리 비운 동안 호출이 쌓이지 않게 · 0 = 계속" })}
        </div>
        <div class="row" style="margin-bottom:12px"><button class="btn small" data-act="freeTimeNow">지금 한 번 시키기</button></div>
      `],
      ["하던 일 이어 하기와 멈추기", "미뤄 둔 일, 오래 걸리는 일, 막힌 일", `        <div class="checks">
          ${check("말한 일 이어 하기: 내가 말하는 동안 미뤄진 다음 일, \"집에 가서 지을게\"처럼 말만 하고 시작 안 한 일을 내가 잠깐 쉬면 바로 시작해요", `${mcfg}.owedWork`)}
          ${row("몸짓 때문에 일이 끊기지 않게 하기", "상자 넣기, 굽기, 이동 중에는 허브가 고개 끄덕이기 같은 몸짓을 대신 처리해요", `${mcfg}.protectJobs`)}
        </div>
        <div class="grid">
          ${field("실패한 곳에 다시 안 가는 시간 (분)", `${mcfg}.resBadMin`, { kind: "num", min: 1, note: "못 닿음 · 시간 초과 · 아무것도 못 얻음" })}
          ${field("아무것도 못 얻는 일을 멈추기까지 (분)", `${mcfg}.jobStallMin`, { kind: "num", min: 0, note: "못 닿는 걸 찾느라 게임이 버벅이기도 해요 · 0 = 안 봐요 (긴 일 한도는 그대로)" })}
          ${field("너무 오래 걸리는 일 멈추기 (분)", `${mcfg}.jobWatchMin`, { kind: "num", min: 0, note: "캐기 · 모으기 · 굽기 같은 일이 이만큼 넘게 안 끝나면 멈추고 따라오게 해요 · 내가 시킨 일은 3배 · 0 = 안 멈춤" })}
        </div>
      `],
      ["친구들끼리 지내기", "방문, 물물교환, 빌리기, 다툼과 화해, 장난", `        <div class="checks">
          ${row("함께 놀러 다니기", "방문, 간식, 공동 탐험과 낚시, 집 구경, 휴식. 친구와 자유 역할만 해요", `${mcfg}.freeActivities`)}
          ${row("물물교환", "서로 동의하면 재료를 부탁하고 바꿔요. 친구와 자유 역할만, 주머니에 바로 넣기와 함께 놀러 다니기가 켜져 있을 때 해요", `${mcfg}.peerDeals`)}
          ${row("빌려주고 갚기", "5분 뒤부터 가까이 만나면 여분으로 갚아요. 물물교환이 켜져 있을 때 해요", `${mcfg}.peerLoans`)}
          ${row("다툼과 화해", "실제로 있었던 일, 성격과 관계에 따라 생겨요. 끄면 진행 중인 갈등도 쉬어요", `${mcfg}.peerConflict`)}
          ${row("가벼운 장난", "상자에 흙 넣기, 표지판 남기기. 부수거나 훔치지는 않아요. 친구와 자유 역할만 해요", `${mcfg}.pranks`)}
        </div>
      `],
      ["심심할 때 하는 몸짓", "할 일이 없을 때 나오는 몸짓과 빈도", `
      <p class="hint" style="margin:0 0 8px">서 있을 때는 나를 쳐다보고, 일하는 중이어도 내가 다가가면 한 번 돌아봐요. 할 일이 없으면 기분에 따라 버릇이 나와요 (팔딱팔딱 웅크리기, 깡총 뛰어다니기, 빙글 돌기, 두리번거리기, 꾸벅꾸벅 졸기 …). 기분은 AI가 캐릭터와 상황을 보고 정하고 바꿔요 (모델 호출을 따로 하지 않고 평소 답에 같이 붙여요).</p>
      <div class="checks" style="margin-bottom:8px">
        ${row("버릇 보이기", "할 일이 없을 때 기분에 맞는 몸짓이 나와요", `${mcfg}.idleQuirks`)}
      </div>
      <div class="grid" style="margin-bottom:8px">
        ${field("버릇 빈도", `${mcfg}.quirkRate`, { kind: "num", own: "game.minecraft.quirkRate", options: [["0.5", "가끔"], ["1", "보통"], ["1.6", "자주"]] })}
      </div>
      <p class="hint">지금 기분은 플레이 화면의 친구 이름 아래에 표시돼요.</p>
      `]
  ]);
}
function renderMove(root = main) {
  const mcfg = MCFG;
  bodyPage(root, "이동과 전투", "따라다니고, 싸우고, 위험을 피하는 방식이에요.", [
    mcRow("부르면 순간이동", "부탁하면 나한테 오거나 나를 자기 옆으로 데려가요. 채팅 !텔포 이름, !불러 이름", "allowTeleport"),
    mcRow("싸울 때 지켜 주기", "몬스터와 싸우면 근처에서 따라오던 친구와 쉬던 친구가 바로 같이 싸워요. 일하는 중이면 하던 일을 해요", "guard"),
    mcRow("죽으면 아이템 찾아 주기", "죽은 자리를 채팅에 알리고, 가장 가까운 친구가 아이템을 주워 와서 돌려줘요. 친구가 죽으면 자기 것을 주우러 가요", "deathFetch"),
  ], [
      ["따라오기와 순간이동", "거리, 대기 시간, 잠깐 따라오기, 포털", `        <div class="checks">
          ${row("불러온 뒤 따라오기", "끄면 순간이동으로 온 친구가 하던 일을 멈추고 내 옆에 있어요", `${mcfg}.followAfterCall`)}
          ${row("웅크려서 부르기", "친구를 보면서 두 번 웅크리면 따라오기와 자기 일을 바꿔요. 세 번이면 근처 모두에게 해요", `${mcfg}.sneakFollow`)}
          ${row("포털도 같이 넘어가기", "정한 일행이, 없으면 따라오던 친구가 함께 이동해요. 돌아올 때는 모두 같이 와요", `${mcfg}.dimFollow`)}
          ${row("뒤처지면 잠깐 빨리 뛰기", "", `${mcfg}.followBoost`)}
        </div>
        <div class="grid">
          ${field("따라올 때 나와 띄우는 거리 (블록)", `${mcfg}.followDistance`, { kind: "num", min: 0, note: "3~6 추천 · 0 = 모드 기본 2칸" })}
          ${field("멀어지면 순간이동하는 거리 (블록)", `${mcfg}.followTeleport`, { kind: "num", min: 0, note: "0 = 순간이동 안 함 · 90 이하로" })}
          ${field("순간이동 대기 시간 (초)", `${mcfg}.teleportCooldownSec`, { kind: "num", min: 0 })}
          ${field("잠시 동행하는 시간 (분)", `${mcfg}.tagAlongMin`, { kind:"num", min:1, max:120, note:"‘잠깐 따라와’는 시간이 지나면 끝나요. ‘같이 여행 가자’, ‘따라와’와 웅크리기 신호는 직접 바꿀 때까지 유지해요." })}
          ${field("잠시 동행을 일찍 끝내거나 쉬는 때", `${mcfg}.followEnd`, { options: [["both", "둘 다 (기본)"], ["home", "기지에 오면"], ["settle", "한자리에 오래 있으면"], ["off", "동행 시간만 적용"]], note: "자발적으로 따라온 동료에게 적용해요. 직접 동행을 부탁하면 멈춰 있을 때도 주변에서 기다려요." })}
          ${field("한자리에 머물면 자기 일을 하기까지 (분)", `${mcfg}.followSettleMin`, { kind: "num", min: 1 })}
          ${field("일시 정지 뒤 동행을 끝내기까지 (분)", `${mcfg}.followPauseMax`, { kind: "num", min: 1 })}
        </div>
      `],
      ["함께 다니며 하는 말", "길에서 하는 말, 구조물과 바이옴 알려 주기", `        <p class="hint" style="margin:0 0 8px">따라오는 동료가 말없이 뒤만 따라오지 않게 해요. 바이옴이 바뀌거나, 마을 · 사원 · 전초기지 같은 구조물이 보이거나, 밤이 되면 한 명이 한마디 하고, 가끔 내 화면을 보고 반응하고, 길에서 쓸 만한 걸 알아서 주워요 (그때마다 동료 1명 · 모델 호출 1번). 웅크리기(Shift)를 빠르게 <b>두 번</b> 하면서 동료를 보면 그 동료가 따라오기 ↔ 자기 일, <b>세 번</b>이면 근처 모두예요.</p>
        <div class="checks">
          ${row("다니면서 이야기하고 줍기", "여행 중에는 1.5칸 안의 주인 없는 아이템만 주워요", `${mcfg}.followLively`)}
          ${row("구조물 알려 주기", "마을, 사원, 전초기지, 요새, 난파선 같은 곳이에요. 찾은 곳은 기억해요", `${mcfg}.alongStructures`)}
          ${row("새 바이옴에 들어가면 한마디", "", `${mcfg}.alongBiome`)}
          ${row("다니면서 내 화면도 보기", "스크린샷을 함께 보내서 이미지 토큰이 들어요", `${mcfg}.alongShots`)}
        </div>
        <div class="grid">
          ${field("가끔 내 화면 보고 반응 (분)", `${mcfg}.alongLookMin`, { kind: "num", min: 0, note: "40칸 넘게 움직였을 때만 · 0 = 안 함" })}
          ${field("길에서 주울 걸 정하는 간격 (분)", `${mcfg}.alongGatherMin`, { kind: "num", min: 0, note: "0이면 여행 중 가까운 아이템 줍기도 꺼져요. 직접 동행을 부탁하면 따로 채집할 것을 고르지 않아요." })}
          ${field("한마디 사이 최소 간격 (초)", `${mcfg}.alongGapSec`, { kind: "num", min: 20 })}
          ${field("시간당 최대", `${mcfg}.alongPerHour`, { kind: "num", min: 1 })}
          ${field("동행 중 판단에 쓰는 모델", `${mcfg}.alongModel`, { options: [["main", "메인 (캐릭터 말투가 더 좋아요)"], ["worker", "작업용 (싸요)"]] })}
        </div>
      `],
      ["횃불과 음식 챙기기", "횃불, 음식 나누기, 길에서 줍고 캐기", `        <div class="checks">
          ${row("내 옆에 횃불 놓기", "어두운 지하에서 도우미와 여유 있는 친구가 놓아요. 횃불이 없으면 석탄이나 숯, 막대기로 만들어요. 혼자 어둠 속에서 일하는 친구는 자기 자리를 밝히고, 기지 안에는 놓지 않아요", `${mcfg}.autoTorch`)}
          ${row("횃불은 지하와 동굴에서만", "땅 밑 3칸보다 깊을 때만 놓아요. 밤 숲속이나 바위 그늘 같은 야외에는 안 놓아요", `${mcfg}.torchUnderOnly`)}
          ${row("먹을 게 없으면 나눠 주기", "친구는 여유분만, 자유는 위급할 때만 줘요", `${mcfg}.feedPlayer`)}
          ${row("횃불이 떨어지면 나눠 주기", "지하에서 도우미와 친구가 여유분을 줘요", `${mcfg}.supplyTorch`)}
          ${row("따라오면서 줍기", "나무, 사탕수수, 버섯, 꽃, 광석을 모아요. 가축과 이름표가 붙은 동물은 사냥하지 않아요", `${mcfg}.grabHand`)}
          ${row("지나가다 보이는 광석 캐기", "직접 부탁한 동행 중에는 쉬어요", `${mcfg}.grabAlong`)}
        </div>
        <div class="grid">
          ${field("줍다가 나와 멀어져도 되는 거리 (블록)", `${mcfg}.grabLeash`, { kind: "num", min: 12, note: "이 거리의 절반 안에 있을 때 줍기 시작 · 더 멀어지면 그만두고 따라와요 · 12~96" })}
        </div>
      `],
      ["싸움과 체력", "지켜 주는 범위, 회복, 음식, 반격", `        <div class="checks">
          ${row("체력 저절로 채우기", "다치지 않는 동안 천천히 채워요", `${mcfg}.companionRegen`)}
          ${row("체력이 낮으면 먹기", "갖고 있는 음식을 먹어요. \"먹을게\"라고 해도 진짜 먹고 체력이 차요. 황금사과와 썩은 고기는 안 먹어요", `${mcfg}.companionAutoEat`)}
          ${row("떨어져도 안 다치기", "", `${mcfg}.softLanding`)}
        </div>
        <div class="grid">
          ${field("친구들의 화염 저항", `${mcfg}.fireResist`, { options: [["off", "끔 (기본)"], ["danger", "불붙었거나 용암 근처일 때만"], ["nether", "네더에서는 항상 + 다른 곳은 위험할 때"], ["always", "항상"]] })}
          ${field("내가 몇 대 때리면 반격할까요", `${mcfg}.hitBackHits`, { kind: "num", min: 1, note: "6초 안에 이어서 때린 것만 세요 · 근처에 몬스터가 있으면 실수로 보고 안 세요" })}
          ${field("반격 횟수", `${mcfg}.hitBackStrikes`, { kind: "num", min: 0, note: "이만큼 때리고 멈춰요 · 내 체력을 하트 3칸 밑으로는 안 깎아요 · 0 = 반격 안 함" })}
          ${field("지켜 주는 범위 (블록)", `${mcfg}.guardRange`, { kind: "num", min: 4, note: "내 주변 이 거리 안의 동료가 같이 싸워요 · 4~48" })}
          ${field("체력 1 채우는 간격 (초)", `${mcfg}.regenSec`, { kind: "num", min: 1, note: "4 = 배부른 플레이어와 비슷" })}
          ${field("이 체력 이하면 먹기", `${mcfg}.autoEatHp`, { kind: "num", min: 1, note: "최대 20 · 8 = 하트 4칸" })}
        </div>
        <details class="crew-help"><summary>체력 회복 방식</summary><p class="hint" style="margin:0 0 8px">몸 모드의 '동료 배고픔'이 꺼져 있으면(이 팩 기본값) 배고픔이 안 닳는 대신 모드가 체력을 전혀 채우지 않아요. 그래서 "먹을게" 하고 eat_food를 해도 "배불러서 못 먹음"으로 실패했어요. 아래를 켜 두면 게임 스크립트가 대신 채워요. 모드의 배고픔을 켜면('게임 연결' 맨 아래 몸 모드 설정) 이건 저절로 꺼지고 모드가 진짜 플레이어처럼 처리해요.</p></details>
      `],
      ["죽었을 때", "누가 알고 몇 명이 반응할지", `        <div class="checks">
          ${row("친구들에게 알리기", "누가 죽으면 몸 있는 친구마다 짧은 모델 호출 1번이 들어요", `${mcfg}.deathNotify`)}
        </div>
        <div class="grid">
          ${field("내가 죽으면 반응하는 친구 수", `${mcfg}.deathReactMax`, { kind: "num", min: 0, note: "0~5 · 0 = 반응 없이 알기만" })}
          ${field("두 번째 친구부터 쓸 모델", `${mcfg}.deathReactModel`, { options: [["worker", "작업용 (빠르고 싸요)"], ["main", "메인"]] })}
        </div>
      `],
      ["길찾기와 돌아오기", "막힌 길, 용암, 멀리 간 친구 부르기", `        <div class="checks">
          ${row("주변 지형 알기", "지하인지 지상인지, 뚫린 방향, 낭떠러지와 용암, 넓은 지형을 재요. 모델을 부르지 않아요", `${mcfg}.senses`)}
          ${row("길 찾을 때 건물과 가구 피하기", "위험한 블록도 피해요. 베틀 앞이나 포도 격자판 위에서 막히면 주변 길을 다시 찾아요", `${mcfg}.pathGuard`)}
          ${row("걸어 다닐 때 블록 안 부수기", "산책하거나 일터로 갈 때예요. 야외에서 필요한 임시 발판은 놓을 수 있어요", `${mcfg}.softWalk`)}
          ${row("용암 조심하기", "용암 앞에서 멈추고, 용암을 막는 블록은 캐지 않아요. 네더와 용암 근처에서는 점프로 틈을 건너지 않고, 용암 위 다리도 치우지 않아요", `${mcfg}.lavaGuard`)}
          ${row("내가 기둥에 올라가면 밑에서 기다리기", "수직으로 쌓고 올라가거나 1칸짜리 기둥 꼭대기에 있을 때예요. 계단이나 비탈은 그냥 따라와요. \"올라와\"나 !올라와라고 하면 그때만 올라와요. 높은 데 갇히면 알아서 뛰어내려요", `${mcfg}.perchWait`)}
          ${row("같은 걸 캘 때 떨어져서 시작하기", "한 블록에 줄 서지 않아요", `${mcfg}.spreadOut`)}
          ${row("멀리 놀러 가면 다시 부르기", "혼자 정한 일로 멀리 가서 할 일 없이 서 있거나 한참 막혔을 때예요. 일을 제대로 하는 중이거나 내가 시킨 일이면 그대로 둬요", `${mcfg}.freeLeash`)}
          ${row("돌려보낸 친구는 다시 안 부르기", "내가 부를 때까지 허브가 불러오지 않아요", `${mcfg}.dismissRespect`)}
          ${row("혼자 다른 차원에 가면 데려오기", "하던 일을 멈추고 내 옆으로 와요", `${mcfg}.portalStrayReturn`)}
          ${row("길이 막히면 목적지로 순간이동", "멀리 가는 길이 몇 분째 막혔을 때예요. 순간이동이 꺼져 있으면 멈추고 알려 줘요", `${mcfg}.gotoUnstick`)}
          ${row("찾다가 렉이 나면 멈추기", "갈 수 없는 곳의 물건을 찾을 때예요. 나무, 흙, 모래, 자갈은 바로 캐기로 바꿔요", `${mcfg}.gpsGuard`)}
          ${row("나뭇잎에 끼면 치우기", "게임 연결 스크립트 업데이트가 필요해요", `${mcfg}.clearLeaves`)}
        </div>
        <div class="grid">
          ${field("혼자 일하는 범위에 더할 여유 (블록)", `${mcfg}.leashSlack`, { kind: "num", min: 0, note: "도우미 40 · 친구 96 · 자유 160에 더해요" })}
          ${field("일하는 중에도 불러오는 거리 (블록)", `${mcfg}.leashHard`, { kind: "num", min: 0, note: "0 = 거리로는 안 불러옴 (몸 모드가 동료 주변 청크를 스스로 로드해서 멀리서도 움직여요)" })}
          ${field("막혔다고 보는 시간 (초)", `${mcfg}.leashStallSec`, { kind: "num", min: 30, note: "움직이지도 줍지도 않은 채" })}
          ${field("먼 길이 막혔다고 보는 시간 (분)", `${mcfg}.gotoStallMin`, { kind: "num", min: 0, note: "0 = 안 봐요. 한자리에 멈춰 있으면 이 시간과 상관없이 30초쯤 뒤에 풀어요" })}
        </div>
      `],
      ["물속", "헤엄치기, 물에서 꺼내 주기", `        <div class="checks">
          ${row("물 건너서 길 찾기", "수영해서 가요. 모드 기본은 꺼짐이에요", `${mcfg}.swim`)}
          ${row("빨리 헤엄치기", "돌고래의 은총 효과를 받아요. 따라올 때 내가 위에 있으면 물 위로 떠올라요", `${mcfg}.swimBoost`)}
          ${row("허브가 직접 헤엄치게 하기", "따라가는 사람이나 목적지 쪽으로 가요. 몸 모드만 쓰면 제자리에서 헤엄칠 때가 많아요", `${mcfg}.swimAssist`)}
          ${row("들어올 때 물속이면 땅으로 옮기기", "물속에서 시작하면 게임이 멈출 수 있어서 미리 옮겨요", `${mcfg}.dryOut`)}
          ${row("물속에 갇히면 땅으로 옮기기", "헤엄쳐 오는 중이거나 나와 같이 물이나 보트에 있으면 그대로 둬요. 용암에서는 바로 꺼내요", `${mcfg}.waterOut`)}
          ${row("숨이 모자라면 바로 꺼내기", "무엇을 하던 중이든 꺼내요. 근처에 땅이 없으면 물 위로 올려요", `${mcfg}.drownSave`)}
          ${row("물 위에 멈춰 있으면 땅으로 옮기기", "3초 넘게 제자리일 때예요. 90초에 세 번이면 하던 일을 멈춰요", `${mcfg}.underwaterSave`)}
          ${row("물에 빠진 아이템은 잠수하지 않고 줍기", "죽은 자리가 물속이면 근처 아이템이 바로 주머니로 들어와요. 안 보이면 물가까지만 가요", `${mcfg}.wetFetch`)}
        </div>
        <div class="grid">
          ${field("물속에서 꺼내 주기까지 (초)", `${mcfg}.waterStuckSec`, { kind: "num", min: 3, note: "1.5칸 안에서 안 움직일 때만 · 3~120" })}
        </div>
      `],
      ["때리면 안 되는 동물", "길들인 동물, 가축, 직접 정한 몹", `        <div class="checks">
          ${row("길들인 동물은 공격하지 않기", "늑대, 고양이, 말 같은 동물이에요", `${mcfg}.protectPets`)}
          ${row("가축은 때리지 않기", "선릿밸리의 스플렌디드 슬라임처럼 몬스터로 잡혀도 쫓아가지 않아요. 아래에 적은 몹도 똑같아요", `${mcfg}.packLivestock`)}
        </div>
        <div class="grid">
          ${field("절대 안 때릴 몹 (id, 띄어쓰기로 구분)", `${mcfg}.protectMobs`, { note: "예: minecraft:fox ^alexsmobs:" })}
        </div>
      `]
  ]);
}
function renderWork(root = main) {
  const mcfg = MCFG;
  bodyPage(root, "채굴 · 제작 · 건축", "캐고, 만들고, 짓고, 정리하는 방식이에요.", [
    pickRow("해골광산에 같이 가는 친구", "많을수록 게임이 무거워져요. 따라오던 친구부터 데려가요", `${mcfg}.caveMax`, [[0, "모두"], [1, "1명"], [2, "2명"], [3, "3명"], [4, "4명"], [6, "6명"]], "명"),
    mcRow("집과 울타리 짓기", "끄면 집, 울타리, 장난 발판을 짓지 않아요", "allowBuild"),
  ], [
      ["함께 채굴하기", "역할 나누기, 계단과 터널", `        <div class="checks">
          ${row("일 나눠 맡기", "최근 대화와 장비를 보고 채굴, 농사, 벌목, 탐험을 분담해요. 한국어와 영어로 부탁할 수 있어요", `${mcfg}.aiTeamwork`)}
          ${row("말로 채굴 부탁하기", "‘같이 광질하자’, ‘Let’s go mining’처럼 말해요. 끄면 !광질, !선두로 팀을 정해요", `${mcfg}.mineChat`)}
          ${row("나란히 파기", "계단(!계단)과 일자 굴(!나란히)에서 광맥을 캐요. 선릿밸리 해골광산은 2층부터 따라오며 저절로 캐요", `${mcfg}.stairsHand`)}
          ${row("넓은 계단", "바로 옆줄부터 붙여서 파요. 끄면 한 칸씩 띄워요", `${mcfg}.stairsWide`)}
          ${row("넓은 터널", "!나란히로 바로 옆줄을 파요. 끄면 두 칸씩 벽을 남겨요", `${mcfg}.tunnelWide`)}
        </div>
        <div class="grid">
          ${field("선두 광부가 먼저 파는 거리 (칸)", `${mcfg}.miningLead`, {kind:"num", min:1, max:6, note:"!선두는 한 명이, !광질은 여럿이 앞장서요. !광질 현황으로 실적을 확인해요."})}
          ${field("계단을 먼저 파는 거리 (칸)", `${mcfg}.stairsLead`, {kind:"num", min:0, max:6, note:"0이면 내 깊이까지 파요. 곡괭이 재질과 효율에 따라 속도가 달라요."})}
        </div>
      `],
      ["제작과 주머니", "빌리기, 버릴 것, 장비와 배낭", `        <div class="checks">
          ${row("제작대나 나무가 없으면 부탁하기", "근처 친구나 나에게 빌려요. 땅속에서는 나무를 찾으러 올라가지 않아요. 다이아처럼 바로 못 구하는 재료는 가진 사람에게 부탁해요", `${mcfg}.tableHelp`)}
          ${row("내 주머니에서 빌려 가기", "제작대, 원목, 판자, 막대기, 조약돌, 횃불, 석탄만 가져가요. 다른 건 내가 \"가져가\"라고 할 때만 돼요", `${mcfg}.borrowFromPlayer`)}
          ${row("주머니가 꽉 차면 흔한 것 버리기", "사람 없는 쪽으로 던져 버려요. 필요 없는 건 동료가 알아서 고르기도 해요. 버릴 게 없으면 상자에 넣거나 부탁해요", `${mcfg}.pocketTidy`)}
          ${row("장비를 바꾸면 옛 장비 정리하기", "기지에서는 상자에 넣고, 밖에서는 주머니가 차면 먼저 버려요. 마법이 붙은 건 남겨요", `${mcfg}.gearTidy`)}
          ${row("배낭 메고 쓰기", "Sophisticated Backpacks 배낭을 흉갑 자리에 메요. 주머니가 차면 배낭에 넣고, 건네주거나 팔거나 지을 때 꺼내 써요", `${mcfg}.backpacks`)}
          ${row("더 좋은 갑옷으로 갈아입기", "갖고 있는 것 중에서 골라요. 모델을 부르지 않아요", `${mcfg}.autoEquip`)}
        </div>
        <div class="grid">
          ${field("버려도 되는 것", `${mcfg}.junkItems`, { note: "띄어쓰기로 구분 · 지금 캐거나 모으는 중인 건 안 버려요" })}
          ${field("쌓기용 블록 남겨 두기 (개)", `${mcfg}.keepBuildBlocks`, { kind: "num", min: 0, note: "조약돌 · 심층암 조약돌 · 흙 중에서" })}
        </div>
      `],
      ["작업대, 화로, 상자 쓰기", "같이 쓰기, 굽는 동안 다른 일 하기", `        <div class="checks">
          ${row("가까운 작업대 같이 쓰기", "16칸 안에 있으면 새로 만들지 않아요. 내가 만들어 달라고 하면 만들어요", `${mcfg}.tableGuard`)}
          ${row("허브가 상자 일 처리하기", "판자 8개로 상자를 만들고, 가까운 상자까지 걸어가서 넣거나 꺼내요", `${mcfg}.chestHand`)}
          ${row("굽는 동안 다른 일 하기", "화로에 넣고 떠났다가 다 되면 알리고 지나갈 때 꺼내요. 바로 필요한 거면 기다려요", `${mcfg}.smeltGo`)}
          ${row("화로 같이 쓰기", "연료만 있거나 같은 재료가 들어 있으면 합쳐서 구워요. 다른 재료를 굽는 중이면 그대로 둬요", `${mcfg}.shareFurnace`)}
          ${row("화로가 없으면 놓고 굽기", "근처에 빈 화로가 없고 주머니에 화로가 있을 때예요", `${mcfg}.placeFurnace`)}
          ${row("꽉 차면 상자에 넣기", "자기 상자, 기지 상자, 내 옆 상자 순서로 가고, 없으면 만들어요. 도구, 갑옷, 음식, 하던 일 재료는 남겨요", `${mcfg}.fullFix`)}
          ${row("모자란 주괴부터 구하기", "\"철 곡괭이 만들어 줘\"라고 하면 철광석을 캐서 구운 다음 만들어요", `${mcfg}.craftPrep`)}
          ${row("만든 것 확인하기", "\"다 만들었다\"고 하면 주머니를 확인하고, 없으면 실패로 봐서 다음 단계를 멈춰요", `${mcfg}.verifyGets`)}
        </div>
      `],
      ["건네주기와 재료 구하기", "건네는 거리, 재료를 찾으러 가는 거리", `        <div class="checks">
          ${row("주머니에 바로 넣어 주기", "던지지 않아서 도로 줍는 일이 없어요. 친구끼리도 돼요", `${mcfg}.pocketGive`)}
          ${row("던진 물건 주인에게 넘겨주기", "\"알렉스한테 던질게\" 하고 던진 걸 다른 친구가 주우면 알렉스에게 줘요", `${mcfg}.giftForward`)}
          ${row("자원 위치 기억하기", "다니면서 본 나무, 모래, 점토, 흙, 돌, 광석, 물, 마을을 기억해요", `${mcfg}.resMap`)}
          ${row("가까운 데부터 재료 구하기", "주머니, 상자, 옆 친구를 먼저 보고, 없으면 기억한 곳으로 캐러 가요. 바다 건너, 기지, 마을, 작업 구역은 빼요", `${mcfg}.resPlanner`)}
        </div>
        <div class="grid">
          ${field("바로 건네주는 거리 (블록)", `${mcfg}.giveRange`, { kind: "num", min: 2 })}
          ${field("건네주러 순간이동하는 거리 (블록)", `${mcfg}.giveTeleport`, { kind: "num", min: 0, note: "0 = 걸어서만" })}
          ${field("재료를 구하러 가도 되는 거리 (블록)", `${mcfg}.resMaxDist`, { kind: "num", min: 32, note: "자원 지도에서 고를 때" })}
          ${field("흩어져서 찾을 때 가는 거리 (블록)", `${mcfg}.exploreMax`, { kind: "num", min: 32, note: "채팅 !흩어져 산 · \"흩어져서 사막 찾아봐\" · 너무 멀면 게임이 동료를 멈춰요" })}
        </div>
      `],
      ["기지 창고", "종류별 정리, 표지판, 상자 이름", chestCard(mcfg)],
      ["블록 작업과 나무 베기", "땅 고르기, 메우기, 나무 쓰러뜨리기", `        <div class="checks">
          ${row("블록 작업 하기", "구멍 메우기, 밀기, 블록 바꾸기, 네모난 건물 짓기예요", `${mcfg}.blockHand`)}
          ${row("땅 고르기", "\"여기 평평하게\"라고 하면 발 높이 위의 흙과 돌을 걷어 내요. 나무, 광석, 지은 건 그대로 둬요", `${mcfg}.flattenHand`)}
          ${row("땅을 고르다 주머니가 차면 상자에 넣기", "가까운 상자가 없으면 만들고, 그것도 안 되면 발밑에 두고 이어서 해요", `${mcfg}.clearStore`)}
          ${row("캐는 모습과 소리", "팔을 휘두르고, 그 블록이 깨지는 소리와 부스러기가 나와요", `${mcfg}.blockFx`)}
        </div>
        <div class="grid">
          ${field("나무를 통째로 베기", `${mcfg}.hubChop`, { options: [["pack", "나무 베기 모드가 있는 팩에서만 (선릿밸리 TreeChop)"], ["on", "모든 팩에서"], ["off", "끄기 (모드 방식으로 한 칸씩)"]] })}
        </div>
        <div class="checks">
          ${row("나무가 넘어가는 모습 보이기", "Falling Trees 모드가 있는 팩에서 돼요. 가진 도끼를 들고, 도끼가 좋을수록 빨라요", `${mcfg}.fallingTrees`)}
        </div>
        <details class="crew-help"><summary>구역 지정과 작업 예시</summary><p class="hint" style="margin:0 0 8px">말로 시키면 돼요: "여기 구멍 메꿔", "이 근처 싹 밀어", "내가 보는 벽 참나무 판자로 바꿔", "9x7 높이 4로 집 지어 (벽은 가문비 판자)". 블록은 동료 주머니에서 나가고 캔 건 주머니로 들어와요 (모자라면 얼마나 더 필요한지 알려 주고 구해 와요). 정확히 하려면 게임 채팅 <b>!구역</b>: 한 모서리 블록을 보고 !구역, 반대쪽 모서리를 보고 한 번 더 !구역 → 그다음 "구역 메꿔 · 구역 밀어 · 구역에 집 지어 · 구역 벽 바꿔". <b>!구역 보기</b>는 테두리를 보여 주고 <b>!구역 지움</b>은 지워요. 내가 놓은 블록은 '전부 밀어'라고 할 때만, 기지(🛡)는 내가 시켰을 때만 건드려요.</p><p class="hint" style="margin:0 0 12px">!구역으로 두 모서리를 찍고 "밀어"라고 하면, 찍은 칸(바닥 포함)과 그 위에 선 나무 · 풀(12칸)까지 다 치워요. 더 깊이 파려면 "3칸 더 파"처럼 말해요. !구역은 96칸 떨어진 블록까지 찍혀요.</p></details>
      `],
      ["집 짓기", "자리, 재료, 방 꾸미기, 정원", `        <div class="checks">
          ${row("작품은 따로 설계하기", "부탁한 작품, 큰 작품, 자유 시간에 혼자 짓는 작은 작품은 설계만 따로 하고, 미리보기를 보고 한 번 고친 다음 지어요. 1분쯤 걸리고 모델을 두 번쯤 더 불러요", `${mcfg}.designStep`)}
          ${row("모자란 블록부터 구하기", "짓기 전에 통나무를 판자로 만들고, 나무를 베고, 돌을 캐요", `${mcfg}.buildPrep`)}
          ${row("집 지을 때 자리 물어보기", "재료를 확인하고 \"어디 지을까?\" 하고 물어요. 채팅 !구역을 두 번 쳐서 시작 모서리와 방향을 정하거나, \"알아서\"라고 하면 친구가 골라요. 취소는 !구역 취소예요", `${mcfg}.buildAskSite`)}
          ${row("건물 재료를 상자에서 꺼내 오기", "자기 상자, 공용 상자, 기지 상자 순서로 봐요. 다른 친구 상자는 건드리지 않아요", `${mcfg}.buildFromChest`)}
          ${check("자유 시간에 자기 방 꾸미기 · 가구 배치와 상자 마련 (최대 2개)", `${mcfg}.roomSetup`)}
          ${row("집 앞 정원 가꾸기", "갖고 있는 꽃과 랜턴을 문 양옆에 놓아요", `${mcfg}.ownGarden`)}
          ${row("집 앞 디딤길 만들기", "이끼나 양털 카펫을 최대 4칸 깔아요. 땅은 파지 않아요", `${mcfg}.ownPath`)}
        </div>
        <div class="grid">
          ${field("기지 보호 구역과 집 사이 거리 (블록)", `${mcfg}.houseYard`, { kind: "num", own: "game.minecraft.houseYard", options: [["8", "가깝게 (8칸)"], ["14", "보통 (14칸)"], ["24", "멀리 (24칸)"]] })}
          ${field("짓는 속도 (초당 블록 수)", `${mcfg}.buildSpeed`, { kind: "num", min: 1, note: "1~8 · 높을수록 빨리 지어요" })}
        </div>
        <details class="crew-help"><summary>집 종류와 장소 등록</summary><p class="hint" style="margin:0 0 8px">모드에는 블록을 원하는 자리에 놓는 명령이 없어서, 게임 스크립트가 대신 지어요. 캐릭터가 <b>자기 주머니의 블록</b>으로 아래에서부터 한 칸씩 놓고, 짓는 동안 집 주위를 걸어 다녀요. 빈칸만 채우고 이미 있는 블록은 절대 부수지 않아요. 블록이 모자라면 멈추고, 보조 모델이 재료를 구해 오면 이어서 지어요. 지은 집은 '장소'에 자동으로 저장돼요.<br><b>오두막</b> 7×7 · <b>통나무집</b> 9×9 · <b>공방</b> 9×7 (긴 창과 굴뚝) · <b>산장</b> 9×9 (박공지붕) · <b>망루</b> 7×7 (높은 창과 흉벽) · 임시 대피소 3×3 · 울타리 11×11 · 장난 발판<br>친구·자유 역할은 완성한 자기 집에서 쉬고, 가진 재료로 제작대·화로·침대를 마련해요. 책장·랜턴·카펫·화분도 가지고 있으면 놓을 수 있어요.</p><p class="hint" style="margin:0 0 12px">채팅에서 <code>!여기 우리 집</code>으로 지금 내 자리를 장소로 저장하고, <code>!장소</code>로 저장한 장소를 볼 수 있어요. 캐릭터도 자기 장소에 이름을 붙여요.</p></details>
      `],
      ["기지와 건물 지키기", "부수지 않을 곳, 농지, 울타리, 문", `        <div class="checks">
          ${row("기지와 집 보호하기", "보호를 켠 장소 주변은 파거나 부수지 않아요", `${mcfg}.protectPlaces`)}
          ${row("부순 블록 되돌리기", "친구가 보호 구역의 블록을 부수면 바로 되돌려요. 내가 근처에서 바꾼 것과 허브 블록 작업은 그대로 둬요", `${mcfg}.baseGuard`)}
          ${row("집과 마을 건물 뜯지 않기", "어디서든 뜯으면 다시 붙여요. 내가 바로 옆에서 부순 건 그대로 둬요", `${mcfg}.builtGuard`)}
          ${row("마을 근처 땅 파지 않기", "보호 장소도 같아요. 하늘이 보이는 땅은 위쪽 세 겹을 지키고, 파면 다시 메워요. 내가 바로 옆에서 판 건 그대로 둬요", `${mcfg}.villageGround`)}
          ${row("울타리 되돌리기", "친구가 부순 울타리와 그 밑의 땅을 복구해요", `${mcfg}.fenceGuard`)}
          ${row("문 닫고 다니기", "나무문과 울타리 문이에요. 나비장 주변은 저절로 열지 않아요", `${mcfg}.gateHand`)}
          ${row("농지 보호하기", "친구가 농지와 작물을 밟거나 부수지 않아요", `${mcfg}.farmGuard`)}
          ${row("임시 발판 치우기", "친구가 놓은 발판을 15초 뒤 주변이 비면 치워요. 다시 접속해도 하루 동안 확인해요", `${mcfg}.scaffoldCleanup`)}
          ${row("집 바닥을 땅에 맞추기", "직접 표시한 구역은 물 표면과 판자, 돌 같은 바닥 블록도 바꿔요", `${mcfg}.houseSunk`)}
          ${row("표지판은 문 옆 바깥벽에 붙이기", "이미 집 안에 있는 것도 한 번 옮겨요", `${mcfg}.houseSignFix`)}
        </div>
      `]
  ]);
}
function renderFarm(root = main) {
  const mcfg = MCFG;
const q = S.quests;
  const quests = !q ? "" : !q.found ? `<p class="hint">이 게임에는 FTB 퀘스트북이 없어요 (config/ftbquests).</p>` : !q.chapters.length ? `<p class="hint">퀘스트북에 아이템 과제가 없어요.</p>` :
    `<div class="list" style="margin-top:8px">${q.chapters.map((c, i) => `<div class="row"><span class="grow">${esc(c.title)} <span class="count">퀘스트 ${c.quests.length}개</span></span><button class="btn small" data-act="questGoals" data-chapter="${i}">목표로 넣기</button></div>`).join("")}
      <div class="row"><span class="grow"></span><button class="btn small" data-act="questGoals" data-chapter="all">전부 목표로</button></div></div>`;
  bodyPage(root, "농사와 모드 기능", "농사와 낚시, 모드팩에만 있는 일이에요.", [
    mcRow("농사 돕기", "수확과 제철 씨앗 심기, 물 주기, 과일 따기, 사탕수수와 대나무 베기, 스프링클러 설치까지 해요", "farmHand"),
    mcRow("낚시하기", "물가로 가서 팩의 낚시 보상을 받아요. 낚시찌 패치는 필요 없어요", "hubFishing"),
  ], [
      ["농사, 낚시와 거래", "다시 심기, 주민 거래, 판매 상자, 입금", `        <div class="checks">
          ${check("수확한 자리에 다시 심기", `${mcfg}.farmReplant`)}
          ${row("모드의 낚시 쓰기", "지금은 모드 버그로 게임이 꺼질 수 있어요. 모드가 고쳐지면 켜세요", `${mcfg}.modFishing`)}
          ${row("주민과 거래하기", "내가 거래한 적 있는 주민하고만 해요. 값이 모자라면 기지 상자에서 꺼내요. 채팅 !거래로 목록을 봐요", `${mcfg}.tradeHand`)}
          ${row("판매 상자에 넣기", "\"이거 팔아\"라고 하면 가까운 판매 상자에 넣어요. 도구, 갑옷, 블록, 씨앗은 남겨요", `${mcfg}.shipHand`)}
          ${row("은행에 동전 넣기", "\"동전 넣고 와\"라고 하면 32칸 안의 은행 터미널에서 내 계좌에 넣어요. Create: Numismatics 동전만 돼요", `${mcfg}.bankHand`)}
        </div>
      `],
      ["선릿밸리 농장과 가공", "가축, 양조통과 숙성통, 출하, 보관", `        <div class="checks">
          ${row("농장 돕기", "불러온 FTB 팀 보호 청크에서 농장 위치와 층을 기억해요. 마법가위와 착유를 먼저 나눠 맡고, 사료는 주머니에 있을 때만 써요", `${mcfg}.sunlitHelp`)}
          ${row("공용 상자에서 도구 빌리기", "마법가위와 우유통을 쓰고 원래 상자에 돌려놔요. 가공 재료는 48칸 안에서 가져와요. 선물과 태그가 있는 재료는 빼요", `${mcfg}.sunlitPantry`)}
          ${row("저절로 가공하기", "완성품을 거두고 비싼 재료부터 양조통 → 숙성통 → 절임기 순서로 넣어요", `${mcfg}.sunlitStock`)}
          ${row("수확한 것 보관하기", "이번에 얻은 작물, 씨앗, 과일과 기계에서 꺼낸 완성품을 공용 상자에 나눠 담아요. 자동 출하 때는 남은 물품을 보관해요", `${mcfg}.sunlitStore`)}
          ${row("저절로 출하하기", "친구가 직접 수확하거나 낚시하거나 꺼낸 여분만 팔아요. 종류별로 2개를 남기고 창고 물품과 선물은 빼요", `${mcfg}.sunlitShip`)}
          ${row("광산에서 돌아오면 정리하기", "광물과 광산 전리품을 기지 공용 상자에 넣어요", `${mcfg}.sunlitReturn`)}
          ${row("정리할 때 원석 먼저 굽기", "빈 화로와 연료가 있으면 철, 금, 구리 원석을 구워요", `${mcfg}.sunlitSmelt`)}
          ${row("기술책 읽기", "선릿밸리에서 건넨 기술책을 친구가 읽어요 (책 소모). 바나나 카레니나·농낙원·폭풍의 통나무·앨리어스 모스는 친구가 일할 때도 효과가 있어요", `${mcfg}.botSkills`)}
        </div>
        <div class="grid">
          ${field("자동 가공 후 종류별로 남길 재료 수", `${mcfg}.sunlitReserve`, {kind:"num",min:0,max:9999,note:"주머니와 사용 가능한 공용 상자의 합계예요. 0으로 설정하면 마지막 재료도 써요. 자동 출하 여유분 2개는 별도예요."})}
        </div>
      `],
      ["경험치와 마법부여", "레벨, 수선, 갑옷 내구도", `        <div class="checks">
          ${row("경험치와 레벨", "월드마다 따로 저장해요", `${mcfg}.companionXp`)}
          ${row("수선으로 장비 고치기", "친구가 얻은 경험치로 든 것과 입은 것 가운데 수선이 붙은 것부터 고쳐요. 플레이어와 같아요", `${mcfg}.companionMending`)}
          ${row("갑옷도 닳기", "플레이어처럼 맞으면 내구도가 줄어요. 스크립트를 업데이트하고 게임을 다시 켜야 해요", `${mcfg}.companionArmorWear`)}
          ${row("마법부여대 쓰기", "자기 레벨과 청금석을 써요", `${mcfg}.enchantHand`)}
        </div>
        <details class="crew-help"><summary>경험치 계산과 명령</summary><p class="hint" style="margin:0 0 8px">몸 모드의 동료는 원래 경험치가 없어요 (구슬은 플레이어한테만 가고, 동료가 잡은 몹 · 캔 광석은 경험치를 안 떨궈요). 그래서 게임 스크립트가 대신 세요: 동료가 잡은 몹, 주머니에 새로 들어온 광석(석탄 · 다이아 · 에메랄드 · 청금석 · 레드스톤 · 석영, 건네받은 건 빼고), 근처에 내가 없는 경험치 구슬. 채팅 <b>!레벨</b> = 모두의 레벨, <b>!레벨 스티브 5</b> = 내 레벨 5를 스티브에게. <b>!인챈트 [이름] [아이템] [1-3]</b> 또는 "검 인챈트해 줘"라고 하면 근처 마법부여대로 가서 자기 레벨 · 청금석으로 인챈트해요 (책장 수 · 비용은 바닐라대로).</p></details>
      `],
      ["퀘스트와 모드 기계", "퀘스트북, 기계 쓰기, 제작 메모", `
      <div class="checks">
        ${row("퀘스트북 읽기", "FTB Quests의 열린 퀘스트, 필요한 것, 보상, 안 받은 보상을 알고 도와줘요. 플레이 화면 옆이나 게임의 !퀘스트에서 볼 수 있어요", `${mcfg}.quests`)}
        ${row("퀘스트를 끝내면 한마디", "보상이나 다음 퀘스트에 필요한 것을 말해요. 퀘스트 목표 하나를 끝낼 때도 가끔 말해요", `${mcfg}.questReact`)}
      </div>
      <p class="hint" style="margin:0 0 8px"><b>기계 쓰기</b>: 내가 지어 둔 모드 기계(Create 바구니 · 분쇄기, Mekanism · Thermal 기계 …) 옆에서 "황동 주괴 만들어 줘"라고 하면, 동료가 재료를 챙겨 기계에 넣고 결과를 꺼내 와요. 기계에 필요한 동력 · 회전 · 열 · 액체는 내가 연결해 둬야 해요.</p>
      <div class="checks" style="margin-bottom:8px">${row("모드 기계 쓰기", "기계에 재료를 넣고 결과를 꺼내요", `${mcfg}.machineHand`)}</div>
      <div class="grid" style="margin-bottom:8px">${field("기계 결과 기다리는 시간 (초)", `${mcfg}.machineWaitSec`, { type: "number", min: 10, max: 300 })}</div>
      <p class="hint" style="margin:0 0 6px"><b>제작 메모</b>: 자주 만드는 모드 아이템 이름을 적으면(쉼표로 여러 개), 만드는 법을 단계별로 정리해서 월드 정보 '모드팩 제작법'에 넣어요. 채팅에 그 이름이 나오면 동료가 그 메모를 봐요.</p>
      <textarea id="recipeNoteText" rows="2" placeholder="예: 황동 주괴, 안산암 합금, create:shaft"></textarea>
      <div class="row" style="margin:6px 0 12px"><button class="btn small primary" data-act="recipeNotes">제작 메모 만들기</button><span class="count grow" id="recipeNoteResult"></span></div>
      <p class="hint" style="margin:0 0 6px"><b>퀘스트북</b>: FTB 퀘스트의 아이템 과제를 그룹 목표로 가져와요 (목표는 30개까지).</p>
      <div class="row"><button class="btn small" data-act="questLoad">퀘스트북 읽기</button></div>${quests}
      `]
  ]);
}
function renderMatch(root = main) {
  const mcfg = MCFG;
  bodyPage(root, "내기와 경기", "누가 더 많이 모으나 겨루거나, 편을 갈라 싸워요.", [
    mcRow("친구가 먼저 내기 제안하기", "같이 광질하거나 같은 걸 모은 지 몇 분 지나면 물어봐요. \"좋아\", \"콜\"이라고 하면 시작해요", "contestPropose"),
  ], [
      ["내기", "말로 시작하기, 시간, 친구가 먼저 제안하기", `        <div class="checks">
          ${row("말로 내기 시작하기", "\"누가 더 많이 캐나 내기하자\"처럼 말해요. \"철 5분\", \"다이아 먼저\"도 알아듣고, 안 정하면 지금 하는 일로 해요", `${mcfg}.contestWords`)}
        </div>
        <div class="grid">
          ${field("내기 기본 시간 (분)", `${mcfg}.contestMin`, { kind: "num", min: 2 })}
          ${field("친구가 내기를 제안하는 간격 (분)", `${mcfg}.contestGapMin`, { kind: "num", min: 10 })}
        </div>
        <p class="hint" style="margin:0 0 8px">채팅: <b>!내기 [광석|철|다이아|나무…] [분]</b> = 누가 더 많이 모으나 내기 (중간 점수 · 끝나면 우승자) · <b>!내기 그만</b></p>
      `],
      ["데스매치, 배틀로얄, 스모", "경기장 크기와 시간, 참가 동료", `        <div class="checks">
          ${row("나도 경기에 참가하기", "'관전'이라고 하면 빠져요", `${mcfg}.matchJoin`)}
        </div>
        <div class="grid">
          ${field("배틀로얄 경기장 반경 (칸)", `${mcfg}.matchRadius`, { kind: "num", min: 16, note: "기본 150 (바이옴 하나 정도)" })}
          ${field("최종 경기장 반경 (칸)", `${mcfg}.matchEndRadius`, { kind: "num", min: 3 })}
          ${field("경기 준비 시간 (분)", `${mcfg}.matchPrepMin`, { kind: "num", min: 0 })}
          ${field("경기장이 줄어드는 시간 (분)", `${mcfg}.matchShrinkMin`, { kind: "num", min: 1 })}
          ${field("스모 링 반경 (칸)", `${mcfg}.sumoRadius`, { kind: "num", min: 3 })}
        </div>
        <h3>참가 동료와 경기 성향</h3>
        <p class="hint">기본은 전원이에요. 이번 판만 고르려면 <code>!스모 8 Sunny Alex</code> 또는 <code>!데스매치 2 30 Sunny Steve</code>처럼 이름을 붙이세요. <code>전원</code>은 체크와 관계없이 해산하지 않은 동료를 모두 불러요.</p>
        <div class="grid">${S.characters.map((c,i) => c.enabled !== false && c.embodied ? `<div><label class="check"><input type="checkbox" data-bind="characters.${i}.matchPlay" ${c.matchPlay !== false ? "checked" : ""}>${esc(c.name)} 참가</label>
        ${field("경기 성향", `characters.${i}.matchStyle`, {options:[["","성격표에서 자동 선택"],["steady","균형 · 덜 붐비는 쪽"],["bold","과감 · 라이벌 우선"],["careful","신중 · 중앙 유지와 후퇴"],["nimble","민첩 · 옆으로 돌아가기"]]})}</div>` : "").join("")}</div>
        <details class="crew-help"><summary>경기 시작과 종료</summary><p class="hint" style="margin:0 0 8px">⚔ 경기: <b>!데스매치 [준비 분] [반경] [참가]</b> 또는 <b>!배틀로얄</b> = 준비 시간 동안 각자 장비를 챙기고, 그다음 허브가 대신 싸워요 (빨간 벽이 줄어들고, 아무도 진짜로 죽지 않아요 · 쓰러지면 탈락) · <b>!스모 [반경] [참가]</b> = 내 주변 작은 링, 맞으면 밀려나고 링 밖으로 나가면 탈락 · <b>!경기 끝</b></p></details>
      `]
  ]);
}
function renderShow(root = main) {
  const mcfg = MCFG;
  bodyPage(root, "채팅과 화면 표시", "게임 채팅으로 부르는 방법과 게임 화면에 보이는 것이에요.", [
    mcRow("채팅 명령 쓰기", "!텔포, !불러, !위치, !주워, !광질처럼 써요. 모델을 부르지 않아요", "chatCommands"),
    mcRow("하는 일 보여 주기", "친구가 일하는 동안 핫바 위에 \"Steve 2/4 smelt …\"처럼 나와요", "progressBar"),
    mcRow("'입력 중' 보여 주기", "대화 모델이 답을 쓰는 동안 나와요", "typingBubble"),
  ], [
      ["채팅 명령과 들리는 거리", "멀리 있는 친구, 이어서 보낼 줄, 명령 예시", `        <div class="checks">
          ${row("멀리 있어도 부르면 듣기", "62칸 넘게 떨어진 친구예요. 모드는 64칸 밖의 채팅을 아예 안 전해 줘요", `${mcfg}.farHearing`)}
          ${row("멀리 있어도 다 듣기", "이름을 안 불러도 내 채팅을 들어요. 자기 얘기가 아니면 조용히 하던 일을 해요", `${mcfg}.farHearAll`)}
        </div>
        <div class="grid">
          ${field("이어서 보낼 줄 표시", `${mcfg}.holdMarker`, { note: "줄 끝에 붙이면 다음 줄까지 기다렸다 한 번에 답해요 · 비우면 끔", placeholder: "+" })}
        </div>
        <details class="crew-help"><summary>채팅 명령 예시</summary><p class="hint" style="margin:0 0 12px">채팅 명령: <b>!텔포 스티브</b> (내가 스티브에게) · <b>!불러 스티브</b> / <b>!불러 다</b> (스티브·모두를 내 옆으로) · <b>!위치</b> (모두의 좌표) · <b>!주워 알렉스</b> (방금 죽은 자리 아이템을 알렉스가 주워 옴) · <b>!광질 터널</b> (자동 분담) · <b>!선두 스티브 계단 Y-50</b> (한 명이 앞장서요) · <b>!광질 현황</b> / <b>!광질 그만</b> · <b>!계단</b> / <b>!계단 스티브</b> (내가 바라보는 방향으로, 기본으로 내 바로 옆에서 계단을 파며 내려가요 · <b>!계단 그만</b>) · <b>!나란히</b> / <b>!나란히 스티브</b> / <b>!나란히 그만</b> (기본으로 내 바로 옆에서 일자 굴을 같이 파요 · "내 옆에서 일자로 파자"라고 말해도 돼요) · <b>!창고</b> (기지 상자에 뭐가 들었는지) · <b>!올라와</b> / <b>!올라와 스티브</b> (높은 데 있을 때 따라 올라오기 · 그냥 "올라와"라고 말해도 돼요). 영어로도 돼요: <b>!tp</b>/!teleport/!goto · <b>!bring</b>/!call/!come/!summon (<b>!bring all</b>) · <b>!where</b>/!pos/!coords · <b>!fetch</b>/!pickup/!loot · <b>!stairs</b> (<b>!stairs stop</b>) · <b>!tunnel</b> · <b>!up</b>.<br>연달아 보내기: <b>철 좀 캐자 +</b> 처럼 끝에 + 를 붙이면 답을 기다리지 않고, + 없는 줄을 보낼 때 앞의 줄과 함께 한 번에 답해요.</p></details>
      `],
      ["채팅창 정리", "상태와 오류 줄, 이름 색", `
        <div class="checks">
          ${row("채팅창 정리하기", "상태와 오류 줄은 짧은 회색으로 바꾸고 반복은 빼요. 대화는 그대로예요. 스크립트를 업데이트하고 게임을 다시 켜야 해요", `${mcfg}.chatTidy`)}
          ${row("진행 줄도 채팅창에 보이기", "'캐는 중', '줍는 중' 같은 줄이 회색으로 나와요. 끄면 핫바 위 줄에서만 봐요", `${mcfg}.chatShowProgress`)}
          ${row("친구마다 다른 이름 색", "", `${mcfg}.chatNameColors`)}
          ${row("오류는 핫바 위에 보이기", "'못 캠', '작업 멈춤' 같은 줄이 채팅 대신 8초 동안 빨간 ⚠로 나와요", `${mcfg}.chatErrorsToBar`)}
        </div>
      `],
      ["하는 일 표시와 알림", "한 단계짜리 일, 대답을 못 받았을 때, 입력 중 표시 위치", `
        <div class="checks">
          ${row("한 단계짜리 일도 보이기", "계단 파기, 굽기, 상자 정리 같은 일이 1/1로 나와요", `${mcfg}.progressAll`)}
          ${row("대답을 못 하면 알려 주기", "AI 모델이 붐벼서 대답을 못 받으면 게임 채팅에 나와요. 무시당한 것처럼 조용하지 않아요", `${mcfg}.failNotice`)}
        </div>
        <div class="grid">
          ${field("'입력 중' 표시 위치", `${mcfg}.typingWhere`, { options: [["chat", "채팅창 위 (\"스티브 입력 중...\", 모드처럼)"], ["head", "동료 머리 위 말풍선"]], note: "채팅창 위는 게임 재시작 후 보여요" })}
        </div>
      `]
  ]);
}

// ---------- 말하기: the same two pages for every game ----------
const numRow = (title, sub, path, min = 0) => `<label class="lrow flat">${rowText(title, sub)}<input type="number" min="${min}" data-bind="${path}" data-kind="num" value="${esc(getPath(path) ?? "")}" aria-label="${esc(title)}"></label>`;
const shotRow = () => swRow("스크린샷을 찍으면 한마디", S.config.game.mode === "minecraft" ? "게임에서 F2를 누르면 보고 말해요" : filmOn() ? "윈도우 캡처로 찍은 장면을 보고 말해요" : "게임에서 찍은 스크린샷을 보고 말해요", "config.director.reactTo.screenshot");
function renderReact(root = main) {
  const mode = S.config.game.mode, mc = mode === "minecraft", g = `config.game.${mode}`, mcfg = MCFG, d = "config.director.reactTo";
  if (mode === "general") {
    root.innerHTML = pageHead("화면 인식", `친구들이 게임 창을 얼마나 자주 어떻게 볼지 정해요. 세이브 <b>${esc(S.config.world)}</b>에만 적용돼요.`) +
      `<div class="group watch-rows" data-watch-rows="all">${watchPanel.rows("all")}</div><p class="group-f">게임 소리는 듣지 않아요. 화면은 허브에 저장하지 않아요.</p>
       <div class="group-h">공유하지 않을 때</div><div class="group">${lookRow()}${shotRow()}</div>`;
    return;
  }
  root.innerHTML = pageHead("반응과 화면 인식", `무슨 일에 먼저 말하고, 내 화면을 언제 볼지 정해요. 세이브 <b>${esc(S.config.world)}</b>에만 적용돼요.`) +
    `<div class="group">${mc ? swRow("일어난 일에 먼저 반응", "체력 낮음, 밤, 새 바이옴과 차원, 귀한 아이템", `${d}.state`) + swRow("\"이거 봐\"라고 하면 화면 보기", "F2를 누르지 않아도 게임 화면을 찍어서 보여 줘요", `${g}.autoShotOnLook`)
      : swRow("일어난 일에 먼저 반응", mode === "sims" ? "승진, 관계 변화, 큰 기분 변화, 새 가족" : "부상, 좀비, 아이템, 부탁한 일. 일부는 보조 모드가 필요해요", `${g}.reactToEvents`) + lookRow()}
      ${mode === "zomboid" ? swRow("말 걸 때 화면도 보기", "봐 달라고 할 때와 먼저 말 걸 때 (최대 6분에 한 번) 게임 스크린샷을 이미지 인식 모델에 보내요", `${g}.ownEyes`) : ""}${shotRow()}</div>
    <div class="group-h">게임 창 계속 공유하기</div><div class="group watch-rows" data-watch-rows="all">${watchPanel.rows("all")}</div><p class="group-f">공유는 플레이 화면 위쪽의 화면 버튼에서 시작해요.</p>` +
    (mc ? topics([
      ["인사와 축하", "오랜만에 만났을 때, 업적, 자랑, 모닥불, 선물", `        <p class="hint" style="margin:0 0 8px">그때마다 동료 한 명 · 모델 호출 한 번이에요 (모닥불은 두세 명). 지어낸 얘기는 안 하고 허브가 기록한 것만 말해요.</p>
        <div class="checks">
          ${row("한 명씩 들어오기", "오랜만에 만나면 한 명은 먼저 와 있고 나머지는 몇 초씩 띄워 들어와요. 아래 '오랜만으로 보는 시간'이 지났을 때만이에요", `${mcfg}.staggerJoin`)}
          ${row("오랜만에 만나면 인사하기", "지난번에 어디서 끝났는지와 남은 목표를 알고 인사해요", `${mcfg}.joinGreet`)}
          ${row("밤에 모여 앉아 이야기하기", "기지나 모닥불 옆에서 30초 넘게 조용히 있고 몹이 없을 때예요. 하룻밤에 한 번 하고, 침대에 눕거나 떠나면 끝나요", `${mcfg}.campfire`)}
          ${row("귀한 걸 얻으면 자랑", "다이아, 고대 잔해, 토템 같은 거예요. 상자에서 꺼낸 것과 내가 준 건 빼요", `${mcfg}.showOff`)}
          ${row("업적과 죽음에 반응하기", "업적을 따면 한 명이 축하하거나 놀려요. 죽었을 때의 인원과 모델은 '이동과 전투'의 '죽었을 때'에서 정해요", `${mcfg}.cheer`)}
          ${row("함께하는 목표를 이루면 한마디", "“우리 철 10개 구해야 해”처럼 말해 두면 돼요", `${mcfg}.goalReact`)}
          ${row("내가 지은 것 구경 오기", "블록을 40개 넘게 놓고 1분 쉬면 한 명이 와서 한마디 해요", `${mcfg}.buildVisit`)}
          ${row("싸운 뒤 다친 사람 챙기기", "한 명이 말을 걸고, 배고프면 음식을 줘요", `${mcfg}.afterFight`)}
          ${row("찾은 구조물에 이름 붙이기", "!장소에 같이 나와요", `${mcfg}.placeNames`)}
          ${row("동물 이름에 반응", "내가 이름표로 이름을 지어 주면 한 명이 말해요", `${mcfg}.nameReact`)}
          ${row("앞에서 알짱거리면 알아채기", "얼마나 가까이, 얼마나 오래 있었는지에 따라 쳐다보거나 말해요. 지나가거나 옆에서 일할 때는 반응하지 않아요", `${mcfg}.lingerReact`)}
          ${row("때리면 반응", "돌아보고, 보조 모델이 성격과 상황에 맞게 반응해요", `${mcfg}.pokeReact`)}
          ${row("자기 상자를 건드리면 알아차리기", "개인 상자에서 꺼내거나 넣었을 때예요. 근처면 바로, 멀리 있으면 상자에 돌아왔을 때 성격대로 반응해요", `${mcfg}.ownNotice`)}
          ${row("내가 준 물건 알아채기", "던져 준 것과 넣어 준 것을 받았다고 말해요", `${mcfg}.giftNotice`)}
        </div>
        <div class="grid">
          ${field("오랜만으로 보는 시간 (분)", `${mcfg}.joinGreetMin`, { kind: "num", min: 5 })}
          ${field("모닥불 최소 간격 (분)", `${mcfg}.campfireGapMin`, { kind: "num", min: 5 })}
          ${field("이런 순간들 시간당 최대", `${mcfg}.momentsPerHour`, { kind: "num", min: 1 })}
        </div>
      `],
      ["스크린샷과 한곳 가리키기", "사진 크기, 가운데 확대, 한곳을 같이 보기", `        <div class="checks">
          ${row("화면 가운데 확대해서 같이 보내기", "조준점 주변의 작은 것도 보여요. 사진 한 장만큼 비용이 더 들어요", `${mcfg}.shotZoom`)}
          ${row("!여기봐로 한곳 가리키기", "내가 보는 곳을 다들 보고 한 명이 한마디 해요", `${mcfg}.pingTalk`)}
          ${row("\"저기 봐\"라고 하면 다들 보기", "", `${mcfg}.pingOnLook`)}
        </div>
        <div class="grid">
          ${field("스크린샷 줄일 크기(긴 쪽 픽셀)", "config.director.screenshotMaxSide", { kind: "num", min: 256, note: "작을수록 쌈" })}
        </div>
        <div class="row" style="margin-bottom:12px"><button class="btn small" data-act="lookNow">지금 내 화면 보여주기</button></div>
      `],
      ["그 밖에 반응할 일", "사망, 발전 과제, 접속, 반응 간격, 무시할 메시지", `
        <div class="checks">${check("내 채팅에 대답", `${d}.chat`)}${check("사망", `${d}.death`)}${check("발전 과제", `${d}.advancement`)}${check("접속/퇴장", `${d}.join`)}${check("그 밖의 게임 메시지도 참고", `${d}.other`)}</div>
        <div class="grid">
          ${field("게임 이벤트 반응 간격(초)", "config.director.cooldownSec", { kind: "num", min: 0, note: "내 채팅은 바로" })}
          ${field("같은 종류 상황 변화 반응 간격(초)", "config.director.stateCooldownSec", { kind: "num", min: 30 })}
        </div>
        <label class="f" style="margin-bottom:18px"><span>무시할 메시지</span><textarea rows="3" data-bind="${mcfg}.ignore" data-kind="lines">${esc(S.config.game.minecraft.ignore.join("\n"))}</textarea><small class="help">한 줄에 하나. 이 글자가 들어간 게임 메시지는 건너뛰어요.</small></label>
      `]
    ]) : '<p class="group-f">게임 창만 찍어요. 다른 창이나 바탕화면은 보내지 않고, 찍은 사진은 허브에 저장하지 않아요.</p>');
  wireFolds(root);
}
const filmOn = () => S.config.game.mode === "general" && Boolean(S.status.film?.on);
let filmShown = false;   // what the menu was drawn for
function renderFilm(root = main) {
  root.innerHTML = pageHead("영화 · 드라마", `같이 보는 동안 친구들이 얼마나 자주 말하고 보는지 정해요. 세이브 <b>${esc(S.config.world)}</b>에만 적용돼요.`) + `<section id="filmSettings">${filmPanel.settings()}</section>` +
    // v0.147.0: while a film is what this save is for, everything that counts for it stands here; the pages for games would only say things that do not hold
    (!filmOn() ? "" : `<div class="group-h">내가 말했을 때</div><div class="group">${answerRows()}</div>
      <div class="group-h">확장 프로그램 없이 창만 공유할 때</div><div class="group watch-rows" data-watch-rows="pace">${watchPanel.rows("pace")}</div><p class="group-f">자막을 못 읽을 때만 이 빈도로 화면을 봐요. 친구들이 말하는 빈도는 맨 위 설정을 따라요.</p>
      <div class="group-h">화면</div><div class="group watch-rows" data-watch-rows="more">${watchPanel.rows("more")}</div><p class="group-f">화면은 허브에 저장하지 않아요.</p>
      <div class="group-h">공유하지 않을 때</div><div class="group">${lookRow()}${shotRow()}</div>`);
}
const answerRows = () => { const d = "config.director", mc = S.config.game.mode === "minecraft"; return `<label class="lrow flat">${rowText("내 말에 반응하는 인원", "이름을 부르면 그 친구는 꼭 대답해요. 직접 입력하면 늘 그 인원이에요")}<select data-bind="${d}.chattiness" ${ownAttr("director.chattiness")} aria-label="내 말에 반응하는 인원">${ownOptions("director.chattiness", [["quiet", "조용히 (보통 1명)"], ["normal", "보통 (1~3명)"], ["lively", "수다스럽게 (2~4명)"], ["all", "전원"]], getPath(`${d}.chattiness`))}</select></label>
      ${numRow("한 번에 말하는 대사 수", mc ? "목소리로만 함께하는 친구 기준이에요. 이보다 많이 말하지 않아요" : "이보다 많이 말하지 않아요. 화면 반응은 두 줄까지예요", `${d}.maxLinesPerTurn`, 1)}`; };
const saveNote = (text) => `${text} 세이브 <b>${esc(S.config.world)}</b>에만 적용돼요.`;
function renderRules(root = main) {
  const d = "config.director", mode = S.config.game.mode, mc = mode === "minecraft", mcfg = MCFG;
  root.innerHTML = pageHead("대화 빈도", saveNote("친구들이 얼마나 자주, 몇 명이, 얼마나 말할지 정해요.")) +
    `<div class="group">${quietRow()}
      ${mode === "zomboid" ? "" : answerRows()}</div>` +
    (mc ? '<div class="gap"></div>' + topics([
      ["대답하는 순서와 속도", "내 말 먼저, 미리 묻기, 고개 끄덕이기", `        <div class="checks">
          ${row("내 말에 먼저 답하기", "내가 말하면 허브 알림이나 친구끼리 하던 잡담에 대한 답은 건너뛰어요", `${mcfg}.playerFirst`)}
          ${row("말하는 순서 지키기", "한 번에 만든 답은 쓰인 순서대로 말해서 앞뒤가 바뀌지 않아요", `${mcfg}.speakInOrder`)}
          ${row("답 미리 준비하기", "내 채팅을 보자마자 모델에 물어서 답이 빨라져요. 호출 수는 그대로예요", `${mcfg}.prefetch`)}
          ${row("답이 늦으면 먼저 고개 끄덕이기", "내가 말을 건 친구가 끄덕이고, 상대가 없으면 제일 가까운 친구가 해요", `${mcfg}.ackNod`)}
        </div>
        <div class="grid">
          ${field("고개 끄덕이기까지 기다리는 시간 (초)", `${mcfg}.ackSec`, { kind: "num", min: 0, note: "0 = 끄덕이지 않음" })}
        </div>
      `]
      ]) : "") +
    `<div class="group-h">다른 화면에서 정하는 빈도</div><div class="group">${goRow("화면 보는 빈도", "게임 창을 공유할 때", "react")}${mc ? goRow("스스로 움직이는 간격", "맡긴 일이 없을 때", "crew") + goRow("함께 다니며 말하는 간격", "따라오는 동안", "move") : ""}${mode === "sims" ? goRow("심들끼리 말하는 간격", "게임 안에서 심들이 얘기할 때", "story") : ""}${mode === "general" ? goRow("영화 볼 때 말하는 정도", "자막을 따라가며 같이 볼 때", "film") : ""}${goRow("1시간 AI 호출 한도", "많이 써도 여기까지만", "cost")}</div>`;
  wireFolds(root);
}
/** Minecraft and Zomboid (The Sims have their one row under 심들의 말과 이야기). */
function renderTalk(root = main) {
  const mc = S.config.game.mode === "minecraft", g = `config.game.${S.config.game.mode}`;
  root.innerHTML = pageHead("말투와 기분", saveNote("친구들이 어떤 느낌으로 말할지 정해요. 성격은 캐릭터에서 고쳐요.")) +
    `<div class="group">${swRow("진짜 사람처럼 말하기", "하는 일 중계와 억지 농담을 줄이고, 내 기분을 살펴요", `${g}.personTalk`)}${mc ? "" : todayRow()}${mc ? swRow("대사에서 내 이름 줄이기", "최근 여섯 줄 중 한 번만 불러요", `${g}.nameTrim`) : ""}</div>`;
}
const todayRow = () => swRow("오늘의 사정", "친구마다 기분, 컨디션, 하고 싶은 것을 하루 한 번 정해요 (요약 모델 1번)", `config.game.${S.config.game.mode}.todayLife`);
function renderCost(root = main) {
  const mc = S.config.game.mode === "minecraft", mcfg = MCFG;
  root.innerHTML = pageHead("비용과 사용량", saveNote("AI를 얼마나 쓸지 정하고, 지금까지 쓴 양을 봐요.")) +
    (mc ? sec("비용 수준", "하나만 고르면 여러 화면의 빈도 설정을 한꺼번에 맞춰요. 화면 인식은 따로 정해요.", costCard()) : "") +
    `<div class="group">${numRow("1시간 AI 호출 한도", "AI 모델을 부르는 횟수예요. 0이면 제한이 없어요", "config.director.maxCallsPerHour")}${goRow("화면 보는 횟수의 한도", "게임 창을 공유할 때 따로 세요", "react")}</div><div class="gap"></div>
    <section class="card usage-card"><h2>지금까지 쓴 양</h2><div class="chips" id="statusRow"></div></section>` +
    (mc ? '<div class="gap"></div>' + topics([
      ["간단한 일은 싼 모델에 맡기기", "메인 모델과 보조 모델이 일을 나누는 방식", `        <p class="hint" style="margin:0 0 8px">메인 모델이 일을 맡을 때 필요한 명령을 순서대로 미리 정해 두면, 허브가 하나 끝날 때마다 다음 명령을 모델 없이 넣어요. 명령이 실패하면 보조 모델이 고치고, 계속 실패하면 메인 모델이 정해요.</p>
        <div class="checks">
          ${row("정해 둔 단계는 모델 없이 이어 하기", "", `${mcfg}.modSteps`)}
          ${row("간단한 일은 보조가 먼저 정하기", "할 일 찾기, 간단한 실패 복구, 동행 채집, 경기 준비, 짧은 보고예요", `${mcfg}.workerRoutine`)}
          ${row("보조 모델도 말하기", "작업을 처리하면서 말해요. 피격이나 축하 같은 짧은 반응은 따로예요", `${mcfg}.workerTalk`)}
        </div>
        <div class="grid">
          ${field("보조 모델이 실패를 고쳐 보는 횟수", `${mcfg}.workerMaxFails`, { kind: "num", min: 0, note: "넘으면 메인 모델이 정해요" })}
          ${field("보조 모델이 스스로 이어서 하는 최대 횟수", `${mcfg}.modMaxAutoSteps`, { kind: "num", min: 0, note: "넘으면 멈추고 메인이 보고 · 0 = 제한 없음 · 미리 계획한 단계는 안 셈" })}
        </div>
      `],
      ["AI에 보내는 양 줄이기", "묶어서 부르기, 아이템 목록, 짧은 명령 설명", `        <div class="checks">
          ${row("아이템 이름 바로잡기", "오타, 한글 이름, 모드 아이템 이름을 진짜 id로 고치고 제작법을 알려 줘요. 모델을 부르지 않아요", `${mcfg}.itemNames`)}
          ${row("아이템과 제작법 목록 만들기", "월드에 들어가고 15초 뒤 한 번 해요. 모드팩이 크면 몇 초 걸려요", `${mcfg}.itemCatalog`)}
          ${row("명령 설명을 이름만 남기기", "몸 모드의 긴 설명 대신 허브 명령 목록을 써서, 한 번에 약 6천 토큰을 아껴요", `${mcfg}.compactCommands`)}
          ${row("공통 규칙을 맨 앞에 보내기", "여러 친구가 캐시를 같이 쓸 수 있어요", `${mcfg}.cacheLayout`)}
          ${row("여럿이 들은 말은 한 번에 처리", "멀리 있는 친구도 포함해서 모델을 한 번만 불러요", `${mcfg}.modGroupReply`)}
          ${row("친구들끼리 서로의 말에 따로 반응", "추천하지 않아요. 한 명이 말할 때마다 나머지가 각자 모델을 불러요", `${mcfg}.modAiChatter`)}
        </div>
      `]
      ]) : "");
  wireFolds(root);
  if (root === main) $("#statusRow").innerHTML = statusHtml();
}
/** What holds for every game and every save (GLOBAL_DIRECTOR in store.mjs). */
function renderAnswer(root = main) {
  const d = "config.director";
  root.innerHTML = pageHead("답변 길이와 재시도", "AI의 답이 잘리거나 늦거나 오지 않을 때 고쳐요. 모든 세이브에 적용돼요.") +
    `<div class="group">${numRow("답변 최대 길이 (토큰)", "토큰은 글자 조각이에요. 생각하는 모델은 2000 이상이 좋고, 크면 비용도 커질 수 있어요", `${d}.maxTokens`, 100)}
      ${numRow("기억 정리 최대 길이 (토큰)", "세션이 끝나고 요약을 쓸 때예요", `${d}.summaryMaxTokens`, 300)}
      ${numRow("답을 기다리는 시간 (초)", "이만큼 지나면 실패로 봐요", `${d}.timeoutSec`, 10)}
      ${goRow("모델이 생각하는 정도", "AI 모델에서 연결을 누르면 바꿀 수 있어요", "conn")}</div><div class="gap"></div>` +
    topics([
      ["답을 못 받았을 때", "다시 묻기, 예비 모델 부르기", `
        <div class="checks">${check("모델이 빈 답을 주면 한도를 늘려 한 번 더 묻기", `${d}.retryEmpty`)}${row("한도가 찬 연결은 잠시 건너뛰기", "그동안 예비 연결로 답해요. 쉬는 시간은 1분에서 20분까지 점점 길어져요", `${d}.quotaRest`)}</div>
        <div class="grid">
          ${field("다시 물을 때 최대 길이 (토큰)", `${d}.retryMaxTokens`, { kind: "num", min: 0 })}
          ${field("메인이 늦으면 예비도 부르기 (초)", `${d}.hedgeSec`, { kind: "num", min: 0, note: "이 시간 안에 답이 없으면 예비에게도 물어서 먼저 온 답을 씀 · 0 = 끔" })}
        </div>`],
      ["말의 다양함", "답이 뻔하거나 너무 엉뚱할 때", `<div class="grid">${field("창의성 (temperature)", `${d}.temperature`, { kind: "num", min: 0, note: "0~2 · 높을수록 엉뚱하고 다양해요" })}</div>`]]);
  wireFolds(root);
}

// ---------- 기억 설정 (a tab of 기억) ----------
function memorySettings(m) {
  const d = "config.director", mcfg = MCFG, mc = S.config.game.mode === "minecraft";
  return `<div class="group">${swRow("세션이 끝나면 저절로 기억 만들기", "요약 모델 1번, 긴 세션은 몇 번", `${d}.autoDigest`)}${swRow("우리 이야기도 다시 정리", "요약한 뒤에 요약 모델 1번 더", `${d}.autoArcs`)}
      ${S.config.game.mode === "zomboid" ? swRow("이야기 노트 쓰기", "큰일을 생존자별로 적고 친구들이 기억해요 (챕터가 끝날 때 요약 모델 1번)", "config.game.zomboid.story") : ""}
      ${numRow("한 번에 떠올리는 장면 수", "평소에는 관련 장면만 짧게 떠올려요. 0은 끄기, 최대 12개", `${d}.recallScenes`)}${numRow("기억하는 최근 대화 줄 수", "많을수록 한 번에 보내는 양이 늘어요", `${d}.historyLines`, 4)}</div><div class="gap"></div>` +
    (mc ? sec("몸이 있는 친구의 기억", "", `
        <div class="checks">
          ${row("오래된 대화는 메모로 요약하기", "최근 대화에서 빠진 줄을 보조 모델이 합쳐요. 약 30줄마다 한 번 불러요", `${mcfg}.sessionRecap`)}
          ${row("플레이하는 동안에도 순간 적어 두기", "오래 남을 일을 위 메모를 쓸 때 함께 적어서 추가 호출이 없어요", `${mcfg}.liveMoments`)}
        </div>
        <div class="grid">
          ${field("친구가 기억하는 최근 대화 (줄)", `${mcfg}.recentLines`, { kind: "num", min: 4, note: "몸 모드는 자기 대화 기록을 대부분 잘라서 보내요 (요청 크기 제한) · 그래서 허브가 최근 대화와 일어난 일을 매번 같이 줘요 · 4~100 (많을수록 호출마다 입력이 늘어요)" })}
          ${field("최근 대화 보관 시간 (분)", `${mcfg}.recentMinutes`, { kind: "num", min: 1, note: "빠진 줄은 위의 요약 메모로 이어져요 · 1~180" })}
        </div>
        <div class="checks">${row("허브의 기억만 쓰기", "몸 모드가 따로 만든 대화 요약, 기억, 기분은 빼고 보내요. 새 세이브에서는 이전 세이브 대화도 빼요", `${mcfg}.modMemoryStrip`)}</div>`) : "") +
    sec("지금 정리하기", `<b>${esc(S.config.world)}</b>의 우리 이야기를 지금까지의 세션 요약으로 다시 써요. 요약 모델을 한 번 호출해요.`, `<div class="row"><button type="button" class="btn" data-act="arcsNow" ${m?.sessionCount ? "" : "disabled"}>이야기 다시 정리</button><button type="button" class="btn" data-act="memRefresh">기억 새로고침</button></div>`) +
    (m && (m.unkeyed || m.keying) ? sec(`옛 장면 찾기 쉽게 <span class="count">${m.unkeyed}개</span>`, `한국어로 말하면 잘 떠오르지 않는 옛 장면이 모든 세이브에 ${m.unkeyed}개 있어요. 한국어 검색어와 중요도를 붙여요. 장면 내용은 바뀌지 않아요. 요약 모델을 ${Math.ceil(m.unkeyed / 25)}번쯤 호출해요(약 ${(Math.ceil(m.unkeyed * 0.13) * 1000).toLocaleString("ko-KR")}토큰).`,
      `<div class="row"><button type="button" class="btn" data-act="keysNow" ${m.keying ? "disabled" : ""}>${m.keying ? "붙이는 중…" : "검색어 붙이기"}</button></div>`) : "");
}

async function loadModSettings() {
  const instance = S.bridge?.chat?.instance;
  if (lists.loadingModSettings && lists.loadingModSettings.instance === instance) return lists.loadingModSettings.promise;
  const request = lists.loadingModSettings = { instance, promise: api("GET", "/api/mod-settings").catch(() => null) };
  try {
    const settings = await request.promise;
    if (!settings || request !== lists.loadingModSettings || instance !== S.bridge?.chat?.instance) return;
    lists.modSettings = settings;
    if (tab === "game") render();
    if (tab === "chars" && $("#summonGuide")) $("#summonGuide").innerHTML = summonGuide();
  } finally { if (lists.loadingModSettings === request) lists.loadingModSettings = null; }
}
function modSettingsCard() {
  const ms = lists.modSettings;
  if (!ms) { loadModSettings(); return ""; }
  if (!ms.available || !ms.fields.length) return "";
  const row = (f) => f.type === "bool"
    ? `<label class="check"><input type="checkbox" data-modset="${f.key}" ${ms.values[f.key] ? "checked" : ""}> <span class="ck-t">${esc(f.label)}${f.note ? `<small>${esc(f.note)}</small>` : ""}</span></label>`
    : `<label class="f"><span>${f.key === "maxSpawnedCompanionsPerPlayer" ? "동시 소환 한도" : esc(f.label)}</span><input type="number" data-modset="${f.key}" value="${esc(ms.values[f.key])}">${f.key === "maxSpawnedCompanionsPerPlayer" || f.note ? `<small class="help">${esc([f.key === "maxSpawnedCompanionsPerPlayer" ? "한 번에 소환할 수 있는 캐릭터 수" : "", f.note].filter(Boolean).join(" · "))}</small>` : ""}</label>`;
  const fields = keys => ms.fields.filter(f => keys.includes(f.key));
  const common = fields(["maxSpawnedCompanionsPerPlayer", "callByNameChat", "showTaskChains"]);
  const movement = ms.fields.filter(f => f.file === "settings.txt");
  const survival = fields(["mobDefense", "autoEat", "hungerEnabled", "enableLookAtOwnerIdle", "collectPickaxeFirst", "mineBlockRadius", "mineBlockTimeoutSeconds", "resourceMineRange"]);
  const model = ms.fields.filter(f => !common.includes(f) && !movement.includes(f) && !survival.includes(f));
  const rows = group => ["num", "bool"].map(type => {
    const content = group.filter(f => f.type === type).map(row).join("");
    return content ? `<div class="${type === "num" ? "grid" : "modset-bools"}" style="margin-bottom:12px">${content}</div>` : "";
  }).join("");
  const extra = (title, group) => group.length ? `<details class="settings-extra"><summary>${title}</summary>${rows(group)}</details>` : "";
  return sec("몸 모드 설정", "PlayerEngine / Player2NPC 모드의 설정 파일을 여기서 고쳐요. 게임을 끈 상태에서 저장해 주세요 (게임이 켜져 있으면 모드가 자기 값으로 다시 덮어쓸 수 있어요). 바꾸기 전 파일은 같은 폴더에 .bak으로 남겨요.", `
      ${rows(common)}
      ${extra("생존과 채굴", survival)}
      ${extra("길찾기와 블록 보호", movement)}
      ${extra("모드 기억과 명령 처리", model)}
      <div class="row" style="margin-top:12px"><button class="btn primary small" data-act="modSetSave">모드 설정 저장</button><button class="btn small" data-act="modSetReload">다시 읽기</button>${S.platform === "win32" ? openBtn("game", "게임 폴더 열기") : ""}</div>`);
}

function renderGame(root=main) {
  const gameNow = S.config.game.mode;
  if (gameNow !== "minecraft") { root.innerHTML = gameNow === "sims" ? simsPanel.link() : gameNow === "zomboid" ? pzLink() : generalLink(); return; }
  const mc = "config.game.minecraft";
  const d = "config.director";
  const isMc = S.config.game.mode === "minecraft";
  const expanded = new Set([...root.querySelectorAll(".settings-extra[open] > summary")].map(s => s.textContent));
  const logOpts = [["", "자동 (가장 최근에 실행한 것)"], ...S.logs.map((l) => [l.path, l.label])];
  const cur = S.config.game.minecraft.logPath;
  if (cur && !S.logs.some((l) => l.path === cur)) logOpts.push([cur, cur]);
  root.innerHTML = pageHead("게임 연결", `허브가 게임을 읽고, 캐릭터 몸이 허브를 두뇌로 쓰게 이어 주는 곳이에요. 읽을 게임 · 설정은 세이브 <b>${esc(S.config.world)}</b>에 따로 기억돼요 (게임 폴더 위치만 모든 세이브 공통).`) +
    (root === main && isMc ? otherScriptNotice() + patchNotice() : "") +
    `<div class="group">${mcRow("게임을 켜면 세션 자동 시작", "월드에 들어가거나 친구가 허브에 물어보면 시작해요. 직접 세션 종료를 누르면 그 게임을 끌 때까지는 다시 안 켜요", "autoSession")}
      ${numRow("게임을 끄면 세션 끝내기 (분)", "이만큼 지나면 끝내고 기억을 정리해요. 0이면 저절로 끝내지 않아요", `${mc}.autoStopMin`)}
      ${mcRow("다시 켜면 원래 있던 자리로", "끄면 모두 내 옆에 나타나요. 따라오던 친구는 그대로 옆에 있어요", "keepSpots")}
      ${mcRow("다시 켜면 하던 일 이어서 하기", "6시간 안에 같은 세이브로 돌아왔을 때", "resumeJobs")}</div><div class="gap"></div>` +
    (isMc ? sec("마인크래프트", "모드 없이 게임 로그만 읽어요.", `
      <div class="grid">${field("읽을 게임", `${mc}.logPath`, { options: logOpts })}${field("내 마인크래프트 닉네임", `${mc}.playerName`, { note: "비우면 자동" })}</div>
      <label class="f" style="margin-top:12px"><span>CurseForge 인스턴스 폴더</span><div class="row"><input type="text" class="grow" data-bind="${mc}.instancesRoot" value="${esc(S.config.game.minecraft.instancesRoot)}" style="width:auto">${openBtn("instances")}</div></label>
      <div class="row" style="margin-top:10px">${openBtn("game", "게임 폴더 열기")}${openBtn("logs", "로그 폴더 열기")}</div>
      ${extraDirsHtml()}
      <p class="hint" style="margin:8px 0 0">다른 런처 안내 · 맞는 버전은 <a href="#" data-act="goTab" data-tab="setup">설치 · 연결 점검</a>에서 볼 수 있어요.</p>
`) : "") +
    (isMc ? bridgeCards() + (root!==main && !lists.modSettings ? "" : modSettingsCard()) + (root===main ? instancesCard() : "") : "");
  for (const summary of root.querySelectorAll(".settings-extra > summary")) {
    if (expanded.has(summary.textContent)) summary.parentElement.open = true;
  }
}

// v0.47.3: every game pack (instance): companion mods, KubeJS, the hub's scripts, and one-click mod fixes
let packReview=null;
const packRequest=(instance,mode,options={})=>api("POST","/api/instances/maintenance",{instance,mode,...options});
function showPackReview(v,notice="") {
  packReview=v;
  const item=r=>`<div class="pack-item"><label class="check">
    <input type="checkbox" data-pack-action="${esc(r.id)}" ${r.recommended?"checked":""} ${v.running||!r.can?"disabled":""}>
    <span class="ck-t">${esc(r.title)}<small>${esc(r.detail)}</small></span></label>
    ${r.diff?.length?`<details><summary>변경값 ${r.diff.length}개 보기</summary><ul>${r.diff.map(d=>`<li>${esc(d)}</li>`).join("")}</ul></details>`:""}</div>`;
  const settings=v.rows.find(r=>r.id==="settings");
  const chosen=v.choices.find(c=>c.id===v.source);
  sheet("설치 점검 및 복원",`
    <div class="pack-target"><b>${esc(v.name)}</b><p class="hint">${v.running?"게임이 실행 중이에요. 종료한 뒤 다시 점검하세요.":"체크한 항목만 이 게임에 적용하고 변경 전 파일은 허브에 백업해요."}</p></div>
    ${notice?`<div class="pack-notice">${esc(notice)}</div>`:""}
    ${v.issues.length?`<div class="hint">확인할 것<ul>${v.issues.map(x=>`<li>${esc(x)}</li>`).join("")}</ul></div>`:""}
    <div><div class="group-h">연결과 팩 설정</div><div class="group pack-options">${v.rows.filter(r=>r!==settings).map(item).join("")}</div></div>
    <div><div class="group-h">동료 설정 옮기기</div>
    <div class="group pack-options">
      <div class="pack-item"><label class="f"><span>허브에 저장한 설정</span><select id="packSource">
        <option value="">선택 안 함</option>${v.choices.map(c=>`<option value="${esc(c.id)}" ${v.source===c.id?"selected":""}>${esc(c.name)} · ${esc(c.pe)} · ${esc(new Date(c.at).toLocaleString("ko-KR"))}</option>`).join("")}
      </select></label>
      ${!settings?`<p class="hint">${esc(v.message)}</p>`:""}
      ${chosen && chosen.id!==v.own?`<p class="hint">다른 팩에서 가져와요. 적용 전에 변경값을 확인하세요.</p>`:""}</div>
      ${settings?item(settings):""}
      <div class="pack-item"><button class="btn small" data-act="packRemember" ${v.canSave?"":"disabled"}>이 팩의 현재 설정 저장</button>
      <p class="hint">재설치 전에 저장하세요. 길찾기, 채굴 범위, 기억, 명령 등 몸 모드 설정만 저장해요. 계정 정보와 월드 데이터는 제외해요.</p></div>
    </div></div>
    <p class="hint">모드 파일과 세이브는 이 작업에서 변경하지 않아요. 메모리를 바꿀 때는 CurseForge도 종료하세요.</p>`,
    `<button class="btn small" data-act="packInspect" data-inst="${esc(v.name)}">다시 점검</button><div class="grow"></div>
    <button class="btn primary" data-act="packApply" ${v.running?"disabled":""}>선택 적용</button>`, true, "닫기");
  updatePackCount();
}
function updatePackCount() {
  const apply=$("#modal [data-act=packApply]");
  if (!apply) return;
  const n=document.querySelectorAll("#modal [data-pack-action]:checked:not(:disabled)").length;
  apply.disabled=!n;
  apply.textContent=n?n+"개 적용":"선택 적용";
}
const openPackFixes = new Set();
function setPatchDetails(button, open) {
  if (open) openPackFixes.add(button.dataset.inst);
  else openPackFixes.delete(button.dataset.inst);
  button.setAttribute("aria-expanded", String(open));
  button.closest(".pack-fixes").classList.toggle("open", open);
}
function instancesCard() {
  const v = lists.instances;
  if (!v) { api("GET", "/api/instances").then((r) => { lists.instances = r; if (tab === "game") render(); }).catch(() => {}); return sec("게임팩 · 모드", "불러오는 중…", ""); }
  const KIT = { patched: ["ok", "넣음"], original: ["", "안 넣음"], other: ["warn", "버전 다름"], none: ["", "해당 모드 없음"] };
  // v0.57.0: one inset list per game - the name with its state, then one row per thing to do (buttons on the right)
  const pending = i => i.recommended.length || (i.script.installed && !i.script.current);
  const insts = [...v.instances].sort((x, y) => Number(y.current) - Number(x.current) || Number(!!pending(y)) - Number(!!pending(x)) || natCmp(x.name, y.name));
  const rows = insts.map((i) => {
    const m = i.mods, sc = i.current ? S.bridge.chat : i.script, plan = i.setup;
    const busy = preparingPacks.has(i.name);
    const off = busy || i.running ? 'disabled title="설치가 끝나거나 게임을 끈 뒤 다시 확인해 주세요"' : "";
    const inst = esc(i.name);
    const missing = i.companionInstall?.missing;
    const waiting = sc.running && sc.running !== sc.stamp;
    const scriptWord = !sc.hasKubeJS ? "KubeJS 없음" : !sc.installed ? "미설치" : !sc.current ? "업데이트 필요" : waiting ? "게임 재시작 필요" : "최신";
    const scriptAction = sc.hasKubeJS && !sc.current;
    const bulk = (scope, label) => `<button class="btn small primary" data-act="preparePack" data-inst="${inst}" data-scope="${scope}" ${off}>${busy ? "적용 중…" : label}</button>`;
    const steps = [missing && "동료 모드", plan.scripts && "게임 연결 스크립트 " + plan.scripts, plan.fixes.length && "서버 패치 " + plan.fixes.length + "개"].filter(Boolean);
    const status = (word, ok) => `<span class="tag ${ok ? "ok" : "warn"}">${word}</span>`;
    const applicable = v.kits.filter(k => i.kits[k.id] && i.kits[k.id] !== "none" &&
      (k.id !== "playerengine-1.4.0-snow" || m.snowRealMagic || i.kits[k.id] === "patched"));
    const kits = applicable.map((k) => {
      const st = i.kits[k.id] || "none", [cls, word] = KIT[st] || KIT.none;
      const recommended = i.recommended?.includes(k.id);
      const btn = st === "original" ? `<button class="btn small${recommended ? " primary" : ""}" data-act="kitToggle" data-inst="${esc(i.name)}" data-kit="${esc(k.id)}" ${off}>넣기</button>` : st === "patched" ? `<button class="btn small" data-act="kitToggle" data-inst="${esc(i.name)}" data-kit="${esc(k.id)}" data-revert="1" ${off}>빼기</button>` : "";
      const hint = k.id === "playerengine-1.4.0-water" ? "상자 열기와 저장 후 종료가 멈추는 문제를 예방해요. 팩 재설치 후 다시 확인하세요."
        : k.id === "playerengine-1.4.0-snow" ? "Snow! Real Magic! 사용 팩 권장 · 동료가 눈 덮인 블록의 도구를 고를 때 강제 종료되는 문제를 막아요."
        : k.id === "playerengine-1.4.0-food" ? "동료가 오렌지 등 먹을 수 있는 블록을 우클릭할 때 강제 종료를 막아요. 몸 모드가 이 아이템을 직접 놓는 동작도 건너뛰어요."
        : k.id === "playerengine-1.4.0-guard" ? k.about
        : k.id === "playerengine-1.4.0-bobber" ? "선택 · 허브 낚시에는 필요 없어요" : "선택 · 모드 수정";
      return `<div class="lrow flat"><span class="l-t"><b title="${esc(k.about || "")}">${esc(k.title)}</b><small>${esc(hint)}</small></span><span class="tag ${recommended ? "warn" : cls}">${recommended ? "권장" : esc(word)}</span>${btn}</div>`;
    }).join("");
    const server = m.servercore && m.bodyMod && i.servercore?.found ? i.servercore : null;
    const needed = i.recommended.length;
    const incompatible = applicable.some(k => i.kits[k.id] === "other") || (server && !server.ok && !server.fixable);
    const expanded = openPackFixes.has(i.name);
    const fixLabel = needed ? status(needed + "개 미적용", false) : incompatible ? '<span class="tag">일부 호환되지 않음</span>' : status("필요한 패치 적용됨", true);
    const fixes = !kits && !server ? "" : `<div class="lgroup pack-fixes${expanded ? " open" : ""}">
      <div class="lrow lgroup-h">
        <button class="pack-fix-toggle" data-act="togglePackFixes" data-inst="${inst}" aria-expanded="${expanded}">
          <span class="l-fold" aria-hidden="true"></span>
          <span class="l-t"><b>서버 패치 ${fixLabel}</b><small>이 팩에 맞는 패치만 적용해요. 펼쳐서 항목별로 관리할 수 있어요.</small></span>
        </button>
        ${needed ? bulk("patches", "서버 패치 적용") : ""}
      </div>
      <div class="lgroup-b">
        ${kits}
        ${server ? `<div class="lrow flat"><span class="l-t"><b>ServerCore 거리 제한</b><small>${server.ok ? "동료는 거리 제한을 받지 않아요." : server.fixable ? "멀리 떨어진 동료가 느려지는 문제를 고쳐요." : "설정 파일의 형식을 확인해 주세요."}</small></span>${server.ok ? status("적용됨",true) : server.fixable ? `<button class="btn small primary" data-act="instServercore" data-inst="${inst}" ${off}>고치기</button>` : ""}</div>` : ""}
      </div>
    </div>`;
    const prof = (id) => (v.profiles.find((p) => p.id === id) || {}).name || id;
    return `<div class="group-h inst-h">${esc(i.name)}${i.current ? ` <span class="role main">허브가 읽는 게임</span>` : ""}${i.running ? ` <span class="tag warn">게임 종료 25초 후 다시 확인하세요</span><button class="btn small" data-act="instRefresh">다시 확인</button>` : ""}</div>
    <div class="group inst" data-testid="inst-${inst}">
      ${steps.length > 1 ? `<div class="lrow inst-bundle"><span class="l-t"><b>설치할 항목</b><small>${esc(steps.join(" · "))}</small></span>${bulk("all","필요한 항목 한 번에 설치")}</div>` : ""}
      ${companionInstallRow(i, off)}
      <div class="lrow" data-script-pack="${inst}"><span class="l-t"><b>게임 연결 스크립트 ${sc.hasKubeJS ? status(scriptWord, sc.current && !waiting) : `<span class="tag">${scriptWord}</span>`}</b>
        <small>${!sc.hasKubeJS ? "KubeJS가 있는 팩에서 사용할 수 있어요." : "게임 채팅과 동료 행동, 월드 상태를 허브에 전달해요."}</small></span>
        ${scriptAction ? i.current ? `<button class="btn small primary" data-act="showScripts">스크립트 ${sc.installed ? "업데이트" : "설치"}로 이동</button>` : `<button class="btn small primary" data-act="instScript" data-inst="${inst}" ${off}>스크립트 ${sc.installed ? "업데이트" : "설치"}</button>` : ""}</div>
      ${fixes}
      ${(v.profiles || []).length ? `<label class="lrow flat"><span class="l-t"><b>팩 맞춤 규칙</b><small>${i.profile ? `감지: ${esc(prof(i.profile))}` : "감지된 팩 없음"}</small></span>
        <select data-packrules="${esc(i.name)}" aria-label="팩 맞춤 규칙">${[["auto", `자동${i.profile ? ` (${prof(i.profile)})` : " (없음)"}`], ...v.profiles.map((p) => [p.id, p.name]), ["off", "끔"]].map(([k, t]) => `<option value="${esc(k)}" ${i.rules === k ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>` : ""}
      <div class="lrow"><span class="l-t"><b>설치 점검 및 복원</b><small>팩을 다시 설치했거나 업데이트했다면 저장한 설정과 비교해 보세요.</small></span>
        <button class="btn small pack-review" data-act="packInspect" data-inst="${inst}">점검 및 복원</button></div>
    </div>`;
  }).join("");
  return sec("게임팩 · 모드", "게임을 완전히 종료한 뒤 사용할 팩에서 설치하세요. 한 번에 설치할 때는 적용할 항목을 먼저 보여드려요.", `${rows || `<p class="hint">인스턴스를 찾지 못했어요 (위의 'CurseForge 인스턴스 폴더' 확인).</p>`}
    <div class="row" style="margin-top:14px"><button class="btn small" data-act="instRefresh">다시 보기</button></div>
    <details><summary>허브 자동 관리 설정</summary>
      ${row("팩 업데이트 뒤 친구가 느려지는 것 막기", "ServerCore의 거리 제한을 저절로 고쳐요", "config.game.minecraft.servercoreFix")}
      ${check("처음 연결한 팩에서 모드 자체 기억과 기분 끄기 (허브가 관리해요)", "config.game.minecraft.modMemoryDefault")}
      ${row("소환을 막는 저장 오류 고치기", "잘못된 고개 방향 값만 백업한 뒤 고쳐요. 정상인 월드는 건드리지 않아요", "config.game.minecraft.p2nRepair")}
    </details>`);
}

// ---------- history tab ----------
function sessionUsage(u) {
  if (!u) return '<p class="count">AI 사용량 · 당시 기록 없음</p>';
  const n=x=>Number(x||0).toLocaleString("ko-KR");
  const cache=r=>!r.reported ? "캐시 미보고" : "캐시 "+n(r.cached)+" 토큰"+(r.cacheInput?" ("+(100*(r.cached||0)/r.cacheInput).toFixed(1)+"%)":"");
  const detail=r=>[n(r.calls)+"회","입력 "+n(r.prompt),"출력 "+n(r.completion),r.reasoning?"추론 "+n(r.reasoning):"",cache(r),
    r.reported?"캐시 적중 "+n(r.hits)+"/"+n(r.reported)+"회":"",r.calls> (r.reported||0)?"캐시 미보고 "+n(r.calls-(r.reported||0))+"회":"",
    r.unknown?"토큰 미보고 "+n(r.unknown)+"회":""].filter(Boolean).join(" · ");
  const rows=Object.entries(u.models||{}).map(([name,r])=>{
    const label=name.replace(/^(main|worker|summary|translate|design) /,(_,k)=>({main:"메인",worker:"보조",summary:"요약",translate:"번역",design:"건축"})[k]+" ");
    return '<div style="margin-top:8px"><b>'+esc(label)+'</b> · '+n(r.total)+' 토큰<div class="count">'+detail(r)+'</div></div>';
  });
  if (!u.calls) return '<p class="count">AI 사용량 · 집계된 응답 없음</p>';
  return '<details class="usage"><summary>AI 사용량 · '+(u.partial||u.unknown?"확인된 ":"총 ")+n(u.total)+' 토큰 · '+cache(u)+'</summary>'+
    (u.partial?'<p>이전 세션이라 기록 기능 추가 이후의 사용량만 있어요.</p>':'')+'<div>'+detail(u)+'</div>'+rows.join("")+
    '<p class="hint">응답에 보고된 입력과 출력의 합계예요. 캐시 비율은 캐시 정보를 보낸 응답의 입력 기준이에요. 캐시와 추론을 총량에 다시 더하지 않아요.</p></details>';
}

/** What the search was asked for. A page that loads something is drawn twice: the mark is put back on the new row. */
let hitRow=null;
const HIT_FIELDS="[data-bind],[data-modset],[data-act=slotPick],[data-watch=settings],[data-watchset],[data-film],[data-trauto]";
const hitId=el=>el.dataset.bind || el.dataset.modset || el.dataset.slot || el.dataset.watchset && "watch."+el.dataset.watchset || el.dataset.film && "film."+el.dataset.film || el.dataset.trauto!==undefined && "translate.auto" || el.dataset.watch;
function showHit() {
  if (!hitRow || hitRow.page!==tab || Date.now()>hitRow.until) return void (hitRow=null);
  let row;
  if (hitRow.script) {
    row = [...main.querySelectorAll("[data-script-pack]")].find(el => el.dataset.scriptPack === hitRow.pack);
  } else if (hitRow.patch) {
    const el = [...main.querySelectorAll("[data-act=kitToggle],[data-act=instServercore]")].find(x =>
      x.dataset.inst === hitRow.pack && (x.dataset.kit || "servercore") === hitRow.patch);
    const toggle = el?.closest(".pack-fixes")?.querySelector("[data-act=togglePackFixes]");
    if (toggle) setPatchDetails(toggle, true);
    row = el?.closest(".lrow");
  } else if (hitRow.key) {
    const el=[...main.querySelectorAll(HIT_FIELDS)].find(x=>hitId(x)===hitRow.key);
    if (el) { row=el.closest("label,button")||el; el.focus({preventScroll:true}); }
  } else {
    const name=x=>x.firstChild?.textContent.trim();
    const el=[...main.querySelectorAll("h2, summary, .lrow b, .lk-text span")].find(x=>name(x) && (name(x)===hitRow.at || hitRow.page==="looks" && hitRow.at.endsWith(name(x))));
    row=el?.closest(".lrow, section") || el;
    if (el?.tagName==="SUMMARY") el.parentElement.open=true;
  }
  if (!row) return;
  for (let p=row.parentElement;p;p=p.parentElement) if (p.tagName==="DETAILS") p.open=true;
  row.classList.add("setting-hit");
  row.scrollIntoView({block:"center"});
  setTimeout(()=>row.classList.remove("setting-hit"),3500);
}
// Render settings into detached elements only when opening search. Index captions, never control values.
async function openSettingsSearch() {
  if (!$("#modal").hidden || !S.config) return;
  if (S.config.game.mode === "minecraft" && !lists.modSettings) {
    await loadModSettings();
    if (!$("#modal").hidden) return;
  }
  const pages={...setRenders(),game:renderGame,looks:renderLooks,apps:renderApps,conn:renderConn,persona:renderPersona,prompt:renderPrompt,memory:root=>{root.innerHTML=memorySettings(null);}};
  await watchPanel.ready(); if (!$("#modal").hidden) return;
  const index=[], norm=s=>s.toLowerCase().replace(/[\s·_-]+/g,"");
  const seen=new Set(), WORDS={conn:"AI 연결 API 키 음성 TTS 모델 추가",game:"스크립트 업데이트 모드 설치 연결",prompt:"지시문",apps:"마리나라 실리태번 주소 비밀번호 확장 받을 범위 최근 대화 게임 중 표시 잘 시간",setup:"문제 확인 준비 상태 버전 런처 폴더 포트",looks:"테마",rules:"대화와 비용 말 거는 횟수",cost:"대화와 비용 한도 토큰 돈 아끼기",answer:"고급 토큰 실패 오류 잘림 느림",talk:"성격 이름 사람처럼",memory:"기억 관리 요약",persona:"페르소나"};
  // the look page has no fields: its parts are listed by name
  const LOOKS=[["밝기","라이트 다크 시스템 밤 어두운"],["강조색","색 색깔 직접 고르기 원하는 색"],["배경","배경색 톤"],["글자 크기","폰트 크게 작게"],["글자 대비","선명하게"]];
  for (const [page,title] of [...setGroups(),["캐릭터",[["persona","나"]]],...navGroups()].flatMap(x=>x[1])) {
    if (!pages[page]) continue;
    const root=document.createElement("div");
    if (index.some(x=>x.page===page)) continue;
    pages[page](root);
    if (page==="looks") for (const [caption,more] of LOOKS) index.push({page,title,at:caption,caption,match:norm(title+caption+more)});
    for (const el of root.querySelectorAll(HIT_FIELDS)) {
      const container=el.closest("label,button");
      const label=el.dataset.watch || container?.matches("label.switch") ? container : container?.querySelector(".ck-t,.l-t") || container?.querySelector(":scope > span");
      const key=hitId(el);
      if (!label || !key) continue;
      const section=[el.closest(".card")?.querySelector("h2")?.firstChild?.textContent.trim(),
        el.closest(".crew-topic, .settings-extra")?.querySelector("summary b, summary")?.firstChild?.textContent.trim()].filter(Boolean).join(" › ");
      const words=n=>n.map(x=>x.textContent).join(" ").trim().replace(/\s+/g," ");
      const small=label.querySelector("small"), copy=label.cloneNode(true); copy.querySelector("small")?.remove();
      const caption=words([...copy.childNodes]), sub=small ? words([small]) : "";
      if (!caption || seen.has(key)) continue;   // what is often used stands on two pages: found once
      seen.add(key);
      const note=container?.querySelector(":scope > .help")?.textContent || "";
      index.push({page,title,key,section,caption,sub,match:norm(title+section+caption+sub+note+key.split(".").pop())});
    }
    if (page!=="memory") index.push({page,title,caption:title+" 열기",match:norm(title+(WORDS[page]||""))});
  }
  // what is no field but is looked for: places, and buttons on the settings pages
  const mode=S.config.game.mode, go=(page,caption,more,at)=>index.push({page,title:pageNames()[page] || caption,caption,at,match:norm((pageNames()[page]||"")+caption+more)});
  go("chars","캐릭터 열기","친구 추가 성격 설명 별명 스킨 참여 목소리");
  go("world","월드 열기","월드 정보 로어 세계관 키워드");
  go("memory","기억과 기록 열기","우리 이야기 월드 메모 사람들 관계 약속 장면 가져오기 보내기");
  go("log","지난 대화 열기","기록 세션 요약 다시 만들기 삭제");
  go("setup","설치 · 연결 점검 열기","문제 확인 준비 상태 버전 런처 폴더 포트 허브 주소 처음 안내");
  if (mode==="zomboid") { if (!S.status.pz?.voice) go("crew","동료 스킬","근력 체력 레벨","동료 스킬"); go("crew","우리 집","집 정하기 건물","우리 집"); go("game","게임 속 이름 맞추기","이름 적용","게임 속 이름 맞추기"); }
  if (mode==="sims") go("game","심즈 3 / 심즈 4 바꾸기","버전 에디션","어떤 심즈");
  if (mode==="general") { go("game","같이 보기 확장 프로그램","영화 드라마 자막 넷플릭스 크롬","같이 보기 확장 프로그램"); go("game","발더스 게이트 3 연결","모드 설치","발더스 게이트 3"); go("game","디스코 엘리시움 연결","모드 설치","디스코 엘리시움"); }
  sheet("설정 찾기",'<input type="search" id="settingsQuery" aria-label="설정 검색" autocomplete="off" placeholder="예) 두 번 클릭, 비용, 보조 모델"><div id="settingsHits"></div>',"",false,"닫기");
  const input=$("#settingsQuery"), hits=$("#settingsHits");
  const jump=r=>{
    $("#modal").hidden=true;
    if (r.page==="memory" && r.key) memTab="set";
    hitRow=r.key || r.at ? {page:r.page,key:r.key,at:r.at,until:Date.now()+2500} : null;
    openPage(r.page);
  };
  const draw=()=>{
    const q=input.value.trim(), terms=q.split(/\s+/).map(norm);
    const needle=norm(q);
    const rank=r=>norm(r.caption).startsWith(needle)?(r.page==="conn"?0:1):norm(r.caption).includes(needle)?2:3;
    const rows=q ? index.filter(r=>terms.every(t=>r.match.includes(t))).sort((a,b)=>rank(a)-rank(b)) : index.filter(x=>!x.key);
    hits.innerHTML=rows.length ? rows.map((r,i)=>'<button data-hit="'+i+'"><small>'+esc([r.title,r.section].filter(Boolean).join(" › "))+'</small>'+esc(r.caption)+(r.sub?'<small>'+esc(r.sub)+'</small>':'')+'</button>').join("") : '<p class="hint">일치하는 설정이 없어요. 다른 단어로 검색해 보세요.</p>';
    hits.onclick=e=>{const b=e.target.closest("[data-hit]"); if (b) jump(rows[Number(b.dataset.hit)]);};
  };
  input.oninput=draw;
  input.onkeydown=e=>{ if (!e.isComposing && e.key==="Enter") { e.preventDefault(); hits.querySelector("button")?.click(); } };
  draw(); input.focus();
}
document.addEventListener("keydown",e=>{
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==="k" && !e.isComposing) {
    e.preventDefault(); openSettingsSearch();
  }
});
let digestBatch=null, digestSelection=null, logRequest=0;
document.addEventListener("change",async e=>{
  const el=e.target;
  if (el.dataset.modset!=="ragFallbackToFullList") return;
  el.disabled=true;
  try {
    const ms=await api("PUT","/api/mod-settings",{values:{ragFallbackToFullList:el.checked}});
    if (ms.values.ragFallbackToFullList!==el.checked) throw Error("명령 설정 저장 실패");
    if (lists.modSettings) lists.modSettings.values.ragFallbackToFullList=el.checked;
    toast("전체 명령 옵션을 기억했어요. 게임 재시작 후 적용돼요.","ok");
  } catch (err) { el.checked=!el.checked; toast(err.message,"err"); }
  finally { el.disabled=false; }
});
document.addEventListener("change",e=>{
  const id=e.target.dataset.digestId;
  if (!id || !logView) return;
  if (e.target.checked) logView.selected.add(id); else logView.selected.delete(id);
  const btn=$("#batchBtn"), n=logView.selected.size;
  btn.textContent="선택한 "+n+"개 요약";
  btn.disabled=!n;
  $("#batchBar").hidden=!n;
});
async function renderLog() {
  const world=S.config.world;
  if (!logView) {
    const seq=++logRequest;
    if (!$("#logPage")) main.innerHTML=pageHead("기억과 기록", "")+memTabs()+'<div class="card empty" id="logPage">기록을 불러오는 중이에요.</div>';
    const got=await api("GET","/api/sessions"), list=got.sessions;
    if (world!==S.config.world || seq!==logRequest || tab!=="log") return;
    logView={list,long:got.long || [],open:null,selected:new Set(list.filter(s=>digestSelection?.has(s.id)).map(s=>s.id))};
    digestSelection=null;
  }
  const busy=!!digestBatch;
  if (tab!=="log") return;
  const day = (t) => new Date(t).toLocaleDateString("ko-KR", { year: new Date(t).getFullYear() === new Date().getFullYear() ? undefined : "numeric", month: "long", day: "numeric", weekday: "long" });
  const clock = (t) => new Date(t).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
  const span = (s) => { const n = Math.max(1, Math.round((s.endedAt - s.startedAt) / 60000)); return n < 60 ? `${n}분` : `${Math.floor(n / 60)}시간${n % 60 ? ` ${n % 60}분` : ""}`; };
  const o = logView.open;
  let last = "";
  const row = (s) => {
    const open = o?.id === s.id, d = day(s.startedAt), head = d !== last ? `<div class="day-h">${d}</div>` : "";
    last = d;
    return `${head}<article class="card sess text-row${open ? " open" : ""}"><div class="sess-top">
        <input type="checkbox" class="tick" data-digest-id="${esc(s.id)}" aria-label="${d} ${clock(s.startedAt)} 요약 선택" title="여러 세션을 한꺼번에 요약하려면 선택해요" ${busy?"disabled":""} ${logView.selected.has(s.id)?"checked":""}>
        <div class="grow"><h2>${clock(s.startedAt)} <span class="count">${s.endedAt ? span(s) : "진행 중"} · 대사 ${s.lines}줄${s.scenes ? ` · 장면 ${s.scenes}개 기억함` : ""}${s.games?.length ? ` · ${esc(s.games.join(", "))}` : ""}</span></h2></div>
        ${s.digest ? fixBtn : `<button class="btn small" data-act="digest" data-id="${s.id}" ${busy?"disabled":""}>요약 만들기</button>`}
        <button class="btn small" data-act="openSess" data-id="${s.id}" aria-expanded="${open}">${open ? "접기" : "열기"}</button>
        <details class="menu"><summary class="icon-btn" title="더 보기" aria-label="이 세션 더 보기">${ic(IC_MORE)}</summary><div class="menu-b">
          ${s.digest ? `<button data-act="digest" data-id="${s.id}" ${busy?"disabled":""}>다시 요약</button>${s.digestLong ? `<button data-act="shorten" data-undo="1" data-id="${s.id}">원래 요약으로</button>` : logView.long.includes(s.id) ? `<button data-act="shorten" data-id="${s.id}">짧게 줄이기</button>` : ""}<button data-act="copy" data-id="${s.id}">요약 복사</button>` : ""}
          ${S.platform === "win32" ? `<button data-act="openFolder" data-target="audio" data-session="${s.id}">음성 폴더 열기</button>` : ""}
          <button class="danger" data-act="delSess" data-id="${s.id}">세션 삭제</button></div></details></div>
      ${s.digest ? `<p class="sess-sum read-box" id="dg_${s.id}">${esc(s.digest)}</p>${fixBox("session", s.id, s.digest)}` : ""}
      ${open ? `<div class="sess-body">${sessionUsage(s.usage)}<div class="feed" style="margin-top:14px">${o.entries.length ? feedHtml(o.entries, s.id) : `<div class="empty">내용이 없어요</div>`}</div></div>` : ""}
    </article>`;
  };
  main.innerHTML = `${pageHead("기억과 기록", `<b>${esc(S.config.world)}</b>에서 나눈 대화예요. 세션을 선택하면 한꺼번에 요약할 수 있어요.`, (S.platform === "win32" ? openBtn("data", "기록 폴더 열기") : ""))}${memTabs()}
    ${logView.list.length ? `<div class="card batch" id="batchBar" ${busy || logView.selected.size ? "" : "hidden"}><span class="grow">오래된 순서로 요약해요. 세션마다 모델을 한 번 이상 호출해요.</span><button class="btn primary" id="batchBtn" data-act="digest" ${busy || !logView.selected.size?"disabled":""}>${busy?"요약 중…":"선택한 "+logView.selected.size+"개 요약"}</button></div>` : `<div class="card empty">아직 세션 기록이 없어요. 플레이에서 세션을 시작하면 여기에 남아요.</div>`}
    ${logView.long.length || logView.list.some(s=>s.digestLong) ? `<div class="card"><div class="row"><span class="grow">${logView.long.length ? `긴 요약 <b>${logView.long.length}개</b>를 2~5문장 정도로 줄일 수 있어요. 중요한 일이 많으면 조금 더 길어요. 원래 글은 남겨 두니 언제든 되돌릴 수 있어요.` : "줄인 요약을 쓰고 있어요. 원래 글도 남아 있어요."}</span>
      ${logView.long.length ? `<button class="btn" data-act="shorten" ${busy?"disabled":""}>긴 요약 줄이기</button>` : ""}${logView.list.some(s=>s.digestLong) ? `<button class="btn plain" data-act="shorten" data-undo="1" ${busy?"disabled":""}>모두 원래대로</button>` : ""}</div></div>` : ""}
    <span id="logPage" hidden></span>${logView.list.map(row).join("")}`;
}

// ---------- presets ----------
const presetMap = (kind) => kind === "prompt" ? (S.config.promptPresets ||= {}) : (S.config.personas ||= {});
const presetCurrent = (kind) => kind === "prompt" ? S.config.prompt.preset || "" : S.config.personaPreset || "";
function setPresetCurrent(kind, name) { if (kind === "prompt") S.config.prompt.preset = name; else S.config.personaPreset = name; }
function presetStore(kind, name) {
  presetMap(kind)[name] = kind === "prompt"
    ? { sections: clone(S.config.prompt.sections), context: clone(S.config.game.context) }
    : { userName: S.config.userName, persona: S.config.persona, language: S.config.language };
  setPresetCurrent(kind, name); markDirty("config"); render();
}
function presetLoad(kind, name) {
  const p = presetMap(kind)[name];
  if (p && kind === "prompt") { S.config.prompt.sections = clone(p.sections); if (p.context) S.config.game.context = clone(p.context); }
  if (p && kind === "persona") Object.assign(S.config, { userName: p.userName || "", persona: p.persona || "", language: p.language || S.config.language });
  setPresetCurrent(kind, name); markDirty("config"); render();
}
/** Save / game changes go through the server (v0.20); everything that belongs to a save is reloaded. */
async function saveAct(body) {
  clearTimeout(saveTimer);
  if (dirty.size) await save();
  try {
    const st = await api("POST", "/api/saves", body);
    Object.assign(S, { config: st.config, characters: st.characters, saves: st.saves, worlds: st.worlds, worldMemory: st.worldMemory, worldLore: st.worldLore, goals: st.goals, facts: st.facts, life: st.life, worldInfo: st.worldInfo, activeWorldInfo: st.activeWorldInfo, ...(st.status ? { status: st.status, current: st.current } : {}) });
    lists.memory = null; logView = null; lists.modSettings = null; lists.instances = null;
    refreshScripts().catch(() => {});
    render();
    return true;
  } catch (e) { toast(e.message, "error"); render(); return false; }
}

// ---------- actions ----------
const actions = {
  async pzRole(el) {
    const {id, role} = el.dataset;
    const c = S.characters.find(x => x.id === id);
    if (!c || S.config.game.mode !== "zomboid" || el.getAttribute("aria-pressed") === "true") return;
    const allVoice = role === "voice" && S.status.pz?.id === id;   // v0.113.0: the last body goes too
    if (role !== "body" && !allVoice) {
      c.enabled = role !== "off";
      markDirty("characters");
      render();
      return;
    }
    const world = S.config.world;
    for (const button of document.querySelectorAll(".pz-roles button")) button.disabled = true;
    try {
      clearTimeout(saveTimer);
      await save();
      if (S.config.world !== world) return;
      const st = await pzRequest(allVoice ? "voice" : "select", {id});
      if (S.config.world === world) Object.assign(S, {characters: st.characters, status: newer(st.status)});
    } finally { render(); }
  },
  pzHelp() {
    sheet("좀보이드 연결", `<h3>싱글플레이에서 시작하기</h3>
      <ol><li>해당 월드에서 <b>Stay With Me</b> 기본 모드를 켜세요. 같은 파일을 사용하는 <b>LLM Support</b>는 꺼 두세요. 이 연결에는 ZombieBuddy나 별도 API 키가 필요 없어요.</li>
      <li>ZombieBuddy 설치 경고가 뜨면 다른 모드에서 필요하지 않은지 확인하세요. 이 연결만 쓸 때는 선택 모드 <b>Sleep Scan Fix</b>와 <b>ZombieBuddy</b>를 꺼도 돼요.</li>
      <li>허브가 대기 중이면 좀보이드 실행 시 마지막 좀보이드 세이브에서 자동으로 시작해요. 진행 중인 다른 세션은 유지돼요. 싱글플레이에 들어가 일시정지를 풀면 연결돼요. 게임 월드를 바꾸려면 세션을 종료하고 해당 세이브에서 직접 시작하세요.</li>
      <li><b>캐릭터</b> 탭에서 한 명을 <b>몸으로</b> 선택하세요. 다른 친구들은 <b>목소리만</b>으로 함께할 수 있어요. 몸 없이 모두 함께하려면 몸으로 있던 친구도 <b>목소리만</b>으로 바꾸세요. 그러면 동료를 부르지 않아도 내 부상, 소지품, 좀비 접근에 반응해요.</li>
      <li>연결되면 플레이 화면의 <b>동료 부르기</b>로 불러요. 게임 이름은 <b>게임 연결</b>에서 허브 이름으로 바꿀 수 있어요. 외형은 게임에서 설정하세요.</li></ol>
      <h3>상황에 먼저 반응</h3><p>동료를 부르면 화면 공유 없이도 좀비가 물러간 뒤나 부상에 반응해요. 해당 월드에서 <b>Companion Hub Loot</b>를 함께 켜면 부상 부위와 종류, 얻거나 잃은 물건, 든 무기, 몸 상태까지 알아요. 켜져 있으면 연결 상태에 <b>부상 · 아이템 전달 중</b>이라고 나와요. "망치 찾아야 해"처럼 말해 두면 <b>함께하는 목표</b>에 적어 두고, 이루면 반응해요. 아무 일이 없을 때는 <b>조용할 때 먼저 말 걸기</b> 시간이 지나면 먼저 말해요. 화면 분석 비용과 별도로 일반 대화와 음성 비용이 들 수 있어요.</p>
      <h3>게임 T 채팅 또는 허브에서</h3><p>일반 대화는 게임 상황을 참고해서 대답해요. 행동은 버튼이나 아래 명령으로 요청하세요. 명령은 모델을 호출하지 않아요.</p>
      <p>‘따라와’, ‘기다려’, ‘호위해 줘’, ‘치료해 줘’도 한 문장으로 단독 입력하면 바로 실행돼요.</p>
      <p><code>!불러 · !따라와 · !대기 · !호위 · !지원 · !치료 · !소지품</code></p>
      <p><code>!짐 Base.Bandage 2</code>를 보내면 메인 인벤토리의 붕대 두 개를 동료에게 건네도록 요청해요. 장착한 물건은 제외해요. 전달이 끝났는지 소지품에서 확인하세요.</p>
      <p class="hint">연결이 안 되면 월드에 기본 모드가 켜졌는지 확인하고 일시정지를 푼 채 15초 정도 기다리세요. 화면 공유는 선택 사항이에요.</p>`);
  },
  async pzOrder(el) {
    const action=el.dataset.pz;
    const extra={};
    if(action==="give") {
      const text=(await askText("맡길 아이템 ID와 수량 (예: Base.Bandage 2)"));
      if(!text?.trim()) return;
      const parts=text.trim().split(/\s+/);
      extra.item=parts[0]; extra.count=parts.length>2 ? 0 : Number(parts[1] || 1);
    }
    await pzRequest(action,extra);
    toast("게임에 요청했어요. 결과는 대화창에서 확인하세요.");
  },
  async pzHome() { await pzRequest("home"); toast("게임에 요청했어요. 결과는 대화창에서 확인하세요."); },
  pzPreset(el) {
    const [,body,rest]=PZ_PRESETS[el.dataset.k];
    for(const i of document.querySelectorAll("[data-pzskill]")) i.value=/^(Strength|Fitness)$/.test(i.dataset.pzskill) ? body : rest;
  },
  async pzSkills() {
    const levels={};
    for(const i of document.querySelectorAll("[data-pzskill]")) if(i.value!=="") levels[i.dataset.pzskill]=Number(i.value);
    await pzRequest("skills",{levels});
    toast("게임에 요청했어요. 결과는 대화창에서 확인하세요.");
  },
  settingsSearch() { openSettingsSearch(); },
  async loanResult(el) {
    const p=S.life.loanPending, moved=el.dataset.moved==="yes";
    if (!p || Date.now()-p.at<60000) return toast("게임 응답을 기다리고 있어요. 1분 후에 확인해 주세요.");
    if (!(await askOk(p.desc+" · "+(moved?"물건이 이동했다고 기록할까요?":"물건이 이동하지 않았다고 기록할까요? 반납 건은 나중에 다시 시도해요.")))) return;
    S.life=(await api("POST","/api/life/loan",{op:p.op,world:S.config.world,moved})).life;
    const box=$("#lifeBox"); if (box) box.innerHTML=lifeHtml();
  },
  // v0.57.0: grouped lists + role picker sheet
  packShow: (b) => packSheet(b.dataset.name),
  questShow: () => questSheet(),
  // v0.59.2: quests the player will never do (multiplayer accounts, chunk guides …): hidden from the companions
  questHide: (b) => { const mc = S.config.game.minecraft; mc.questHide = (mc.questHide || []).filter((x) => String(x?.id ?? x) !== b.dataset.id).concat([{ id: b.dataset.id, title: b.dataset.title }]); if (S.status.quests) { S.status.quests.hidden = mc.questHide.map((x) => ({ id: String(x?.id ?? x), title: String(x?.title || x?.id || x) })); for (const q of S.status.quests.open || []) if (q.id === b.dataset.id) q.hide = true; } markDirty("config"); questSheet(); },
  questShow1: (b) => { const mc = S.config.game.minecraft; mc.questHide = (mc.questHide || []).filter((x) => String(x?.id ?? x) !== b.dataset.id); if (S.status.quests) { S.status.quests.hidden = mc.questHide.map((x) => ({ id: String(x?.id ?? x), title: String(x?.title || x?.id || x) })); for (const q of S.status.quests.open || []) if (q.id === b.dataset.id) q.hide = false; } markDirty("config"); questSheet(); },
  listGroup: (b) => { const k = b.dataset.gkey; if (listPref.open.has(k)) listPref.open.delete(k); else listPref.open.add(k); listPrefSave(); const g = b.closest(".lgroup"); const open = listPref.open.has(k); if (g && !listPref.q.conn && !listPref.q.tts) { g.classList.toggle("open", open); b.setAttribute("aria-expanded", open); render(); } },
  listSort: (b) => { listPref.sort = b.dataset.sort; listPrefSave(); render(); },
  listFoldAll: (b) => {
    const isConn = b.dataset.kind === "conn";
    const keys = [...new Set((isConn ? S.config.llm.connections.map(connGroupKey) : S.config.tts.providers.map(ttsGroupKey)))];
    const allOpen = keys.every((k) => listPref.open.has(k));
    for (const k of keys) allOpen ? listPref.open.delete(k) : listPref.open.add(k);
    listPrefSave(); render();
  },
  slotPick: (b) => slotSheet(b.dataset.slot, b.dataset.title, b.dataset.empty),
  slotSet: (b) => { S.config.llm.slots[b.dataset.slot] = b.dataset.id; markDirty("config"); $("#modal").hidden = true; render(); },
  worldGo() { openPage("play"); $("#worldAsk")?.scrollIntoView({ block: "nearest" }); },
  worldMore(el) {
    const choices = $("#worldChoices");
    choices.hidden = !choices.hidden;
    el.setAttribute("aria-expanded", String(!choices.hidden));
    el.firstChild.textContent = choices.hidden ? "다른 선택 보기" : "다른 선택 접기";
    const box = $("#worldAsk");
    box.scrollTop = choices.hidden ? 0 : Math.max(0, el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 8);
  },
  async worldAnswer(el) {
    let a = el.dataset.a, name = el.dataset.name || "";
    if (a === "new") {
      name = $("#worldNewName").value.trim();
      if (!name) { $("#worldNewName").focus(); return toast("새 세이브 이름을 적어 주세요.", "error"); }
    }
    if (a === "pickSel") { a = "pick"; name = $("#worldPick")?.value || ""; }
    try {
      const st = await api("POST", "/api/world-link", { action: a, name });
      Object.assign(S, st); lists.memory = null; logView = null; render(); renderNav();
      toast(a === "once" ? "이번 세션은 지금 세이브로 해요." : `세이브 '${S.config.world}'(으)로 할게요.`, "ok");
    } catch (e) { toast(e.message, "error"); }
  },
  togglePackFixes(el) {
    hitRow = null;
    setPatchDetails(el, el.getAttribute("aria-expanded") !== "true");
  },
  async preparePack(el) {
    const { inst: instance, scope } = el.dataset;
    const pack = lists.instances?.instances.find(i => i.name === instance);
    if (!pack || preparingPacks.has(instance)) return;
    const all = scope === "all", plan = pack.setup;
    const items = [];
    if (all && pack.companionInstall?.missing) items.push("동료 모드 설치 · " + pack.companionInstall.missing.join(", ") + " (Modrinth)");
    if (all && plan.scripts) items.push("게임 연결 스크립트 " + plan.scripts);
    for (const key of all ? plan.fixes : pack.recommended) items.push(patchNames[key] || key);
    if (!items.length || !await askDialog({title: "‘" + instance + "’에 적용할까요?", ok: "선택한 팩에 적용",
      text:items.map(t => "• " + t).join("\n") + "\n\n게임을 완전히 끄고 진행해 주세요. 완료한 항목은 도중에 오류가 생겨도 유지돼요."})) return;
    hitRow = null;
    preparingPacks.add(instance);
    el.closest(".inst").querySelectorAll("button").forEach(b => b.disabled = true);
    el.textContent = "적용 중…";
    try {
      const result = await api("POST", "/api/instances/prepare", { instance, scope, token:plan.token });
      toast(instance + "에 " + result.done.length + "개 항목을 적용했어요. 게임을 다시 켜 주세요.", "ok");
    } catch (err) { toast(err.message, "error"); }
    finally {
      preparingPacks.delete(instance);
      lists.modSettings = null;
      lists.instances = null;
      try { await refreshScripts(true); } finally { if (tab === "game" || tab === "setup") render(); }
    }
  },
  async installCompanions(el) {
    const { inst: instance, token, names } = el.dataset;
    if (installingCompanions.has(token)) return;
    if (!await askDialog({ title: "‘" + instance + "’에 동료 모드를 설치할까요?", ok: "설치",
      text: names + "\n\n마인크래프트를 완전히 종료해 주세요. Modrinth에서 파일을 받아 검증한 뒤 이 팩의 mods 폴더에 추가해요. 게임 연결 스크립트와 서버 패치는 따로 설치해 주세요." })) return;
    installingCompanions.add(token);
    el.disabled = true;
    el.textContent = "설치 중…";
    try {
      const result = await api("POST", "/api/instances/companions", { instance, token });
      toast(instance + "에 " + result.installed.join(" · ") + " 설치 완료. 게임 연결 스크립트와 서버 패치도 확인해 주세요.", "ok");
    } catch (e) { toast(e.message, "error"); }
    finally {
      installingCompanions.delete(token);
      el.disabled = false;
      el.textContent = "동료 모드 설치";
      lists.instances = null;
      lists.modSettings = null;
      await refreshScripts(true);
      lists.setup = null;
      if (wiz.open && $("#modal .wizard") && wizSteps()[wiz.step] === "game") loadSetup(() => wiz.open && $("#modal .wizard") && wizSteps()[wiz.step] === "game" && wizShow());
      else if (tab === "game" || tab === "setup") render();
    }
  },
  async packInspect(el) {
    const instance=el.dataset.inst;
    const source=el.closest("#modal")?packReview?.source:undefined;
    showPackReview(await packRequest(instance,"inspect",{source}));
  },
  async packRemember() {
    const v=packReview;
    if (v.choices.some(c=>c.id===v.own) && !(await askOk(`‘${v.name}’에서 전에 저장한 동료 설정을 현재 값으로 교체할까요?`))) return;
    showPackReview(await packRequest(v.name,"remember"),"현재 동료 설정을 허브에 저장했어요.");
  },
  async packApply(el) {
    const v=packReview;
    const actions=[...document.querySelectorAll("#modal [data-pack-action]:checked:not(:disabled)")].map(c=>c.dataset.packAction);
    if (!actions.length || !(await askOk("‘"+v.name+"’에 다음 변경을 적용할까요?\n\n"+v.rows.filter(r=>actions.includes(r.id)).map(r=>r.title+" · "+r.detail).join("\n")))) return;
    el.disabled=true;
    try {
      const result=await packRequest(v.name,"apply",{source:v.source,token:v.token,actions});
      lists.instances=await api("GET","/api/instances");
      lists.modSettings=await api("GET","/api/mod-settings");
      S.bridge=(await api("GET","/api/state")).bridge;
      await refreshScripts(true);
      render();
      showPackReview(await packRequest(v.name,"inspect",{source:v.source}),result.count+"개 적용 완료. 게임을 다시 켜면 반영돼요."+(result.backup?" 백업 위치 "+result.backup:""));
    } finally { updatePackCount(); }
  },
  async kitToggle(el) {
    hitRow = null;
    const revert = el.dataset.revert === "1";
    if (!(await askOk(revert ? `'${el.dataset.inst}'에서 이 수정을 빼고 모드 파일을 원래대로 돌릴까요? (마인크래프트를 끈 상태여야 해요)` : `'${el.dataset.inst}'의 모드 파일에 이 수정을 넣을까요? (마인크래프트를 끈 상태여야 해요 · 원래 파일은 옆에 백업해 둬요)`))) return;
    try { lists.instances = await api("POST", "/api/instances/kit", { instance: el.dataset.inst, kit: el.dataset.kit, revert }); await refreshScripts(true); render(); toast(revert ? "원래대로 돌렸어요. 게임을 켜면 적용돼요." : "수정을 넣었어요. 게임을 켜면 적용돼요.", "ok"); }
    catch (e) { toast(e.message, "error"); }
  },
  async instServercore(el) {
    hitRow = null;
    try { lists.instances = await api("POST", "/api/instances/servercore", { instance: el.dataset.inst }); await refreshScripts(true); render(); toast("고쳤어요. 게임을 다시 켜면(또는 /servercore reload) 적용돼요.", "ok"); } catch (e) { toast(e.message, "error"); }
  },
  showPatch(el) {
    hitRow = { page:"game", pack:el.dataset.pack, patch:el.dataset.patch, until:Date.now()+5000 };
    openPage("game");
  },
  showPackScript(el) {
    hitRow = { page:"game", pack:el.dataset.pack, script:true, until:Date.now()+5000 };
    openPage("game");
  },
  showScripts() {
    const row = $("#connectionScripts");
    row?.scrollIntoView({block:"center"});
    row?.querySelector('[data-install="1"]')?.focus({preventScroll:true});
  },
  async instScript(el) {
    hitRow = null;
    try { lists.instances = await api("POST", "/api/instances/script", { instance: el.dataset.inst }); await refreshScripts(true); render(); toast("게임 연결 스크립트를 넣었어요. 그 게임을 켜면 적용돼요.", "ok"); }
    catch (e) { toast(e.message, "error"); }
  },
  async instRefresh() { lists.instances = await api("GET", "/api/instances"); await refreshScripts(true); render(); },
  async addChar() { const c = { id: rid("ch"), name: "새 캐릭터", sheet: "", enabled: true, embodied: false, voice: { provider: "", voice: "" }, aliases: "" }; S.characters.push(c); openChar = c.id; markDirty("characters"); render(); },
  async delChar(el) { const c = S.characters[el.dataset.i]; if ((await askOk(`'${c.name}' 캐릭터를 허브에서 지울까요? `))) { S.characters = S.characters.filter((x) => x.id !== c.id); openChar = ""; markDirty("characters"); render(); } },
  charClose() { openChar = ""; render(); },
  personaUseBtn(el) { personaUse(el.dataset.name); },
  async wiNew() {
    const name = ((await askText("새 월드 이름 (예: 들꽃 농장, 판타지 AU)")) || "").trim().slice(0, 60);
    if (!name) return;
    const set = { id: rid("wi"), name, entries: [{ id: rid("we"), name: "배경", keys: "", content: "", constant: true, enabled: true }] };
    (S.worldInfo ||= []).push(set); wiSel = set.id; openEntries.add(set.entries[0].id);
    markDirty("worldInfo"); render();
  },
  async wiCopy() {
    const cur = (S.worldInfo || []).find((x) => x.id === wiSel);
    if (!cur) return;
    const name = ((await askText("복제한 월드 이름", `${cur.name} (복사)`)) || "").trim().slice(0, 60);
    if (!name) return;
    const set = { ...clone(cur), id: rid("wi"), name };
    set.entries = set.entries.map((e) => ({ ...e, id: rid("we") }));
    S.worldInfo.push(set); wiSel = set.id; markDirty("worldInfo"); render();
  },
  async wiDelete() {
    const cur = (S.worldInfo || []).find((x) => x.id === wiSel);
    if (!cur || !(await askOk(`'${cur.name}' 월드를 지울까요? 이 월드를 켜 둔 모든 세이브에서 빠져요.`))) return;
    S.worldInfo = S.worldInfo.filter((x) => x !== cur); wiSel = ""; markDirty("worldInfo"); render();
  },
  weAdd() {
    const cur = (S.worldInfo || []).find((x) => x.id === wiSel);
    if (!cur) return;
    const e = { id: rid("we"), name: "", keys: "", content: "", constant: false, enabled: true };
    cur.entries.push(e); openEntries.add(e.id); markDirty("worldInfo"); render();
  },
  weToggle(el) { if (openEntries.has(el.dataset.id)) openEntries.delete(el.dataset.id); else openEntries.add(el.dataset.id); render(); },
  async weDel(el) {
    const cur = (S.worldInfo || []).find((x) => x.id === wiSel);
    const e = cur?.entries[Number(el.dataset.i)];
    if (!e || ((e.content || "").trim() && !(await askOk(`'${e.name || "이름 없는 엔트리"}' 엔트리를 지울까요?`)))) return;
    cur.entries.splice(Number(el.dataset.i), 1); markDirty("worldInfo"); render();
  },
  async personaNew() {
    const name = ((await askText("새 페르소나 이름 (예: 마크용 아리, 판타지 AU)")) || "").trim().slice(0, 60);
    if (!name) return;
    if ((S.config.personas || {})[name]) return toast("같은 이름이 이미 있어요.", "error");
    (S.config.personas ||= {})[name] = { userName: S.config.userName, persona: "", language: S.config.language };
    presetLoad("persona", name);
    toast(`'${name}'을(를) 만들었어요. 아래에 소개를 써 주세요.`, "ok");
  },
  async personaSaveAs() {
    const name = ((await askText("이 페르소나를 저장할 이름")) || "").trim().slice(0, 60);
    if (!name) return;
    if ((S.config.personas || {})[name]) return toast("같은 이름이 이미 있어요.", "error");
    presetStore("persona", name);
  },
  async personaRename() {
    const cur = S.config.personaPreset, map = S.config.personas || {};
    const name = ((await askText("페르소나 새 이름", cur)) || "").trim().slice(0, 60);
    if (!name || name === cur || !map[cur]) return;
    if (map[name]) return toast("같은 이름이 이미 있어요.", "error");
    map[name] = map[cur]; delete map[cur]; S.config.personaPreset = name; markDirty("config"); render();
  },
  async personaDelete() {
    const cur = S.config.personaPreset, map = S.config.personas || {};
    if (!map[cur] || !(await askOk(`'${cur}' 페르소나를 지울까요? (지금 쓰는 내용은 '저장 안 된 페르소나'로 남아요)`))) return;
    delete map[cur]; S.config.personaPreset = ""; markDirty("config"); render();
  },
  /** v0.148.0: films and games have saves of their own; this goes to the last one of that kind. */
  async kind(el) {
    const k = el.dataset.k; if ((k === "film") === filmOn()) return;
    if (k === "film" && !S.status.film?.kept) return filmPanel.change();
    if (S.status.active && !(await askOk(k === "film" ? "지금 세션을 마치고 영화 · 드라마로 바꿀까요?" : "지금 세션을 마치고 게임으로 바꿀까요?"))) return;
    if (!(await saveAct({ action: "kind", kind: k }))) return;
    toast(`'${S.config.world}' 세이브로 바꿨어요.`, "ok");
  },
  async saveNew() {
    const name = ((await askText("새 세이브 이름\n지금 참여 중인 캐릭터와 페르소나, 켜 둔 월드, 다른 앱에서 가져온 기억이 복사돼요. 게임에서 쌓은 기억은 새로 시작해요.")) || "").trim().slice(0, 60);
    if (name) saveAct({ action: "create", name, game: S.config.game.mode });
  },
  async saveRename() {
    const old = S.config.world, to = ((await askText("세이브 새 이름", old)) || "").trim().slice(0, 60);
    if (to && to !== old) saveAct({ action: "rename", name: old, to });
  },
  async saveDelete() {
    const name = S.config.world;
    const others = (S.saves || []).filter((x) => x.game === S.config.game.mode && x.name !== name);
    if (!others.length) return toast("이 게임의 마지막 세이브라 지울 수 없어요. 새 세이브를 먼저 만들어 주세요.", "error");
    if (!(await askOk(`'${name}' 세이브를 지울까요?\n목표, 각자 하는 일, 장소, 기억과 이 세이브의 참여·페르소나·월드 선택이 함께 지워져요. (월드 세트 자체와 세션 기록 파일은 남아요)`))) return;
    if (await saveAct({ action: "switch", name: others[0].name })) await saveAct({ action: "delete", name });
  },
  modalClose() { $("#modal").hidden = true; },

  async voiceTest(el) {
    const c = S.characters[el.dataset.i], prov = providerById(effProvider(c));
    const vol = Math.max(0, Math.min(1, ((S.config.tts.volume ?? 100) / 100) * ((c.voice?.volume ?? 100) / 100)));
    if (prov?.type === "browser") return sayNow("Hey, can you hear me okay?", c.voice?.voice || prov.voice, Number(prov.rate) || 1.1, 1, () => {}, vol);
    await save(); const blob = await api("POST", "/api/tts/test", { characterId: c.id }); const a = new Audio(URL.createObjectURL(blob)); a.volume = vol; a.play();
  },
  // v0.47.0: plays the newest voice line of this session through the hub program (PC speakers)
  async pcSoundTest() {
    await save();
    const r = await api("POST", "/api/sound/test", {});
    if (!r.pc?.supported) return toast("PC 스피커 재생은 윈도우에서만 돼요.", "error");
    toast(r.ok ? (r.chime ? `PC 스피커로 시험음 재생 중 (${S.config.tts.volume ?? 100}%) · 세션 중엔 마지막 대사로 시험해요` : `PC 스피커로 ${r.file} 재생 중 (${S.config.tts.volume ?? 100}%)`) : "PC 스피커로 틀지 못했어요.", r.ok ? "ok" : "error");
    setTimeout(async () => { const s2 = await api("POST", "/api/sound", { on: soundOn }).catch(() => null); if (s2?.pc?.lastError) toast(`PC 스피커: ${s2.pc.lastError}`, "error"); }, 4000);
  },
  async ttsTest(el) {
    const prov = providerById(el.dataset.id);
    if (prov?.type === "browser") return sayNow("Hey, can you hear me okay?", prov.voice, Number(prov.rate) || 1.1);
    await save(); const blob = await api("POST", "/api/tts/test", { providerId: el.dataset.id }); new Audio(URL.createObjectURL(blob)).play();
  },
  addConnPick() { pickSheet("llm"); },
  addTtsPick() { pickSheet("tts"); },
  connOpen(el) { connSheet(el.dataset.id); },
  ttsOpen(el) { ttsSheet(el.dataset.id); },
  sheetDone() { closeSheet(); },
  // v0.56.0: cost levels and the first-run guide
  costSet(el) {
    const l = (S.presets.costLevels || []).find((x) => x.id === el.dataset.level);
    if (!l) return;
    for (const [p, v] of Object.entries(l.values)) setPath("config." + p, v);
    markDirty("config");
    if (wiz.open && $("#modal .wizard")) wizShow(); else render();
    toast(`비용 수준: ${l.name}`, "ok");
  },
  wizOpen() { wizOpen(0); },
  wizNext() { wiz.step++; wizShow(); },
  wizPrev() { wiz.step--; wizShow(); },
  wizSkip() { wizClose(); },
  wizFinish() { wizClose(true); },
  async wizMode(el) { await setGame(el.dataset.game); if (S.config.game.mode === "minecraft" && !lists.setup) loadSetup(() => wiz.open && $("#modal .wizard") && wizShow()); wizShow(); },
  wizGame(el) {
    S.config.game.minecraft.logPath = el.dataset.log || "";
    markDirty("config");
    clearTimeout(saveTimer); save().then(() => { lists.setup = null; loadSetup(() => wiz.open && $("#modal .wizard") && wizShow()); });
    wizShow();
  },
  wizCharMake() {
    const name = String($("#wizCharName")?.value || "").trim().slice(0, 40);
    if (!name) { toast("캐릭터 이름을 적어 주세요.", "error"); $("#wizCharName")?.focus(); return; }
    if (S.characters.some((c) => c.name === name)) { toast(`'${name}'은(는) 이미 있어요.`, "error"); return; }
    const body = S.config.game.mode === "minecraft" && Boolean($("#wizCharBody")?.checked);
    S.characters.push({ id: rid("ch"), name, sheet: String($("#wizCharSheet")?.value || "").trim(), enabled: true, embodied: body, voice: { provider: "", voice: "" }, aliases: "" });
    wiz.char = { name: "", sheet: "", body: true };
    markDirty("characters"); wizShow();
    toast(`'${name}' 캐릭터를 만들었어요.`, "ok");
  },
  async setupRefresh() { clearTimeout(saveTimer); await save(); try { S.logs = (await api("GET", "/api/state")).logs || S.logs; } catch {} lists.setup = null; lists.instances = null; loadSetup(() => { if (wiz.open && $("#modal .wizard")) wizShow(); else render(); }); },
  async setupScript(el) {
    try { await api("POST", "/api/instances/script", { instance: el.dataset.inst }); toast("허브 스크립트를 넣었어요. 그 게임을 (다시) 켜면 적용돼요.", "ok"); }
    catch (e) { return toast(e.message, "error"); }
    lists.instances = null; lists.setup = null;
    await refreshScripts(true);
    loadSetup(() => { if (wiz.open && $("#modal .wizard")) wizShow(); else render(); });
  },
  addConn(el) {
    const p = S.presets.llm.find((x) => x.key === (el?.dataset?.pkey || $("#llmPreset")?.value)) || S.presets.llm[0];
    const c = { id: rid("c"), name: p.label.replace(/ \(.*/, ""), type: p.type, baseUrl: p.baseUrl, apiKey: "", model: p.model };
    if (p.type === "vertex") Object.assign(c, { keyFile: "", location: "global" });
    const same = S.config.llm.connections.filter((x) => x.name === c.name || String(x.name).startsWith(c.name + " ")).length;
    if (same) c.name = `${c.name} ${same + 1}`;
    S.config.llm.connections.push(c);
    if (!S.config.llm.slots.banter) S.config.llm.slots.banter = c.id;
    markDirty("config"); render(); connSheet(c.id);
  },
  async connSave() { clearTimeout(saveTimer); dirty.add("config"); await save(); toast("연결 프로필을 저장했어요.", "ok"); },
  async connSaveAs() {
    const cur = S.config.llm.connections.find((x) => x.id === connSel);
    if (!cur) return;
    const name = ((await askText("새 연결 이름", `${cur.name} (복사)`)) || "").trim().slice(0, 60);
    if (!name) return;
    const c = { ...JSON.parse(JSON.stringify(cur)), id: rid("c"), name };
    S.config.llm.connections.push(c);
    markDirty("config"); render(); connSheet(c.id);
    toast(`'${name}'(으)로 복제했어요. 원래 연결은 그대로예요.`, "ok");
  },
  async delConn(el) {
    const c = S.config.llm.connections[el.dataset.i];
    if (!c) return;
    const use = connUse(c.id);
    if (!(await askOk(`'${c.name}' 연결을 지울까요?${use.length ? `\n지금 ${use.join(", ")}에 쓰고 있어요. 지우면 그 자리는 메인/없음으로 돌아가요.` : ""}`))) return;
    const [gone] = S.config.llm.connections.splice(el.dataset.i, 1);
    for (const k of ["banter", "summary", "worker", "banterBackup", "banterBackup2", "workerBackup", "vision", "translate", "builder"]) if (S.config.llm.slots[k] === gone.id) S.config.llm.slots[k] = "";
    connSel = ""; $("#modal").hidden = true; markDirty("config"); render(); if (wiz.open) wizShow();
  },
  async llmTest(el) {
    const out = $("#t_" + el.dataset.id); out.textContent = "테스트 중…";
    await save();
    try {
      const r = await api("POST", "/api/llm/test", { id: el.dataset.id });
      const extra = [r.usage?.reasoning ? `생각에 ${r.usage.reasoning.toLocaleString()} 토큰` : "", r.retriedBigger ? `빈 답이라 한도 ${r.retriedBigger}로 다시 물음` : "", r.effortIgnored ? "이 모델은 '생각 정도' 설정을 무시함" : ""].filter(Boolean).join(" · ");
      out.textContent = `성공 (${(r.ms / 1000).toFixed(1)}초): ${r.text}${extra ? `  [${extra}]` : ""}`;
      out.className = "test-out grow ok"; connTest[el.dataset.id] = "ok";
    }
    catch (e) { out.textContent = "실패: " + e.message; out.className = "test-out grow bad"; connTest[el.dataset.id] = "bad"; }
  },
  async llmDiagnose(el) {
    const out = $("#d_" + el.dataset.id);
    out.innerHTML = `<p class="hint" style="margin:8px 0 0">진단 중… 요청 모양별로 하나씩 보내요 (최대 1~2분)</p>`;
    await save();
    try {
      const r = await api("POST", "/api/llm/diagnose", { id: el.dataset.id });
      const rows = r.results.map((x) => `<div class="life-row"><span class="grow">${x.ok ? "✅" : "❌"} ${esc(x.label)} <span class="count">${(x.ms / 1000).toFixed(1)}초${x.prompt ? ` · 입력 ${x.prompt.toLocaleString()} 토큰` : ""}</span>${x.ok ? "" : `<br><span class="count">${esc(x.error)}</span>`}</span></div>`).join("");
      const okAll = r.results.every((x) => x.ok), noneOk = r.results.every((x) => !x.ok);
      const tip = okAll ? "모든 모양이 통과했어요. 지금은 이 연결에 문제가 없어요 (전에 막혔다면 그때 구글 쪽이 붐볐던 거예요)."
        : noneOk ? "짧은 질문까지 다 막혔어요. 요청 모양 문제가 아니라 지금 이 모델/프로젝트 쪽이 막혀 있어요 (한도 또는 구글 쪽 혼잡)."
        : "일부만 막혔어요. 'Resource exhausted'가 한두 줄에만 나왔다면 그 순간 구글 쪽이 붐볐던 거예요 (무작위). 다시 눌러도 같은 줄만 계속 ❌라면 그 요청 모양이 원인이에요.";
      out.innerHTML = `<div style="margin-top:8px">${rows}<p class="hint" style="margin:6px 0 0">${esc(tip)}</p></div>`;
    } catch (e) { out.innerHTML = `<p class="hint" style="margin:8px 0 0">진단 실패: ${esc(e.message)}</p>`; }
  },
  addTts(el) {
    const p = S.presets.tts.find((x) => x.key === (el?.dataset?.pkey || $("#ttsPreset")?.value)) || S.presets.tts[0];
    const names = { elevenlabs: "ElevenLabs", gemini: "Google AI Studio", openai: "음성 서버", browser: "브라우저 음성", fish: "Fish Audio", inworld: "Inworld" };
    const t = { id: rid("t"), name: names[p.type], type: p.type, baseUrl: p.baseUrl || "", apiKey: "", model: p.model || "", voice: "" };
    S.config.tts.providers.push(t);
    markDirty("config"); render(); ttsSheet(t.id);
  },
  async chatBridge(el) {
    await save();
    Object.assign(S, await api("POST", "/api/bridge/chat", { install: Boolean(el.dataset.install), instance: el.dataset.instance }));
    lists.instances = null;
    await refreshScripts(true);
    render(); toast(el.dataset.install ? "설치했어요. 게임을 다시 켜면 적용돼요." : "제거했어요. 게임을 다시 켜면 적용돼요.", "ok");
  },
  async modSetSave() {
    const values = {};
    document.querySelectorAll("[data-modset]").forEach((el) => { values[el.dataset.modset] = el.type === "checkbox" ? el.checked : Number(el.value); });
    lists.modSettings = await api("PUT", "/api/mod-settings", { values });
    render(); toast("모드 설정을 저장했어요. 게임을 다시 켜면 적용돼요.", "ok");
  },
  async modSetReload() { lists.modSettings = await api("GET", "/api/mod-settings"); render(); },
  async bridgeRefresh() { await save(); S.bridge = (await api("GET", "/api/state")).bridge; lists.instances = null; await refreshScripts(true); render(); },
  memTab(el) { memTab = el.dataset.k; for (const p of main.querySelectorAll("[data-mempane]")) p.hidden = p.dataset.mempane !== memTab; for (const b of main.querySelectorAll("[data-act=memTab]")) { const on = b.dataset.k === memTab; b.classList.toggle("on", on); b.setAttribute("aria-selected", on); } },
  memEdit(el) { memEdit.add(el.dataset.k); const card = el.closest(".editable"); card.classList.add("editing"); $("textarea", card)?.focus(); },
  memCancel(el) { memEdit.delete(el.dataset.k); const card = el.closest(".editable"); for (const t of card.querySelectorAll("textarea")) t.value = t.defaultValue; card.classList.remove("editing"); },
  memDone(el) { memEdit.delete(el.dataset.k); if (editingCards()) el.closest(".editable").classList.remove("editing"); else render(); },
  textEdit(el) { const row = el.closest(".text-row"); row.classList.add("editing"); $("[data-text-edit]", row).focus(); },
  textCancel(el) { const row = el.closest(".text-row"), t = $("[data-text-edit]", row); t.value = t.defaultValue; row.classList.remove("editing"); },
  async textSave(el) {
    const row = el.closest(".text-row"), t = $("[data-text-edit]", row), text = t.value.trim(), was = t.defaultValue, id = t.dataset.id, world = S.config.world;
    if (!text) return toast("내용을 적어 주세요.", "error");
    if (t.value === was) return row.classList.remove("editing");
    if (editingCards(t)) return toast("다른 곳에서 고치던 내용을 먼저 저장하거나 취소해 주세요.");
    el.disabled = true;
    try {
      if (t.dataset.textEdit === "scene") await changeMemory({ scene: { id, text, was } });
      else {
        const r = await api("PUT", `/api/sessions/${id}/digest`, { world, text, was });
        if (world !== S.config.world) return;
        t.defaultValue = t.value;   // saved: a reload may replace the box now
        const s = logView?.list.find((x) => x.id === id);
        if (s) Object.assign(s, { digest: r.digest, digestEdited: true });
        if (tab === "log") render(); else await loadMemory();
      }
      toast("고친 내용을 저장했어요.", "ok");
    } finally { el.disabled = false; }
  },
  async memSave() {
    if (textDirty()) return toast("고치던 장면이나 요약을 먼저 저장하거나 취소해 주세요.");
    const rel = linesToMap($("#memRel").value);
    const changed = (id) => $(id) && $(id).value !== $(id).defaultValue;
    const lines = (id) => ($(id).value || "").split("\n").map((t) => t.trim()).filter(Boolean);
    // only what was edited: a hand-made correction is marked and later rewrites follow it
    memEdit.clear();
    await changeMemory({core:{relations:rel,promises:lines("#memProm"),
      ...(changed("#memArcs") ? {arcs:arcsFrom($("#memArcs").value,lists.memory.core.arcs)} : {}),
      ...(changed("#memPeople") ? {people:linesToMap($("#memPeople").value)} : {})}});
    toast("기억을 저장했어요.", "ok");
  },
  async todayNow(el) {
    if (editingCards()) return toast("먼저 편집한 내용을 저장해 주세요.");
    el.disabled = true; el.textContent = "정하는 중…";
    try { await api("POST", "/api/memory/today", { world: lists.memory.world }); toast("오늘의 사정을 정했어요.", "ok"); }
    finally { lists.memory = null; if (tab === "memory") render(); }
  },
  async keysNow(el) {
    if (editingCards()) return toast("먼저 편집한 내용을 저장해 주세요.");
    el.disabled = true; el.textContent = "붙이는 중…";
    try {
      const r = await api("POST", "/api/memory/keys", { world: lists.memory.world });
      toast(`옛 장면 ${r.done}개에 검색어를 붙였어요.${r.left ? ` ${r.left}개는 남았어요. 다시 눌러 주세요.` : ""}`, r.left ? undefined : "ok");
    } finally { lists.memory = null; if (tab === "memory") render(); }
  },
  async arcsNow(el) {
    if (editingCards()) return toast("먼저 편집한 내용을 저장해 주세요.");
    el.disabled=true; el.textContent="정리하는 중…";
    try {
      const r=await api("POST","/api/memory/arcs",{world:lists.memory.world});
      if (r.skipped) toast("정리하는 동안 기억이 바뀌어서 저장하지 않았어요. 다시 눌러 주세요.");
      else toast("큰 결을 새로 정리했어요.","ok");
    } finally { lists.memory=null; if (tab==="memory") render(); }
  },
  async memRefresh() {
    if (editingCards() && !(await askOk("저장하지 않은 편집을 버리고 다시 불러올까요?"))) return;
    memEdit.clear(); lists.memory=null; render();
  },
  async promiseClose(el) {
    if (editingCards()) return toast("먼저 편집한 관계와 약속을 저장해 주세요.");
    await changeMemory({close:{text:lists.memory.core.promises[Number(el.dataset.i)],status:el.dataset.status}});
  },
  async waitCancel(el) {
    if (editingCards()) return toast("먼저 편집한 관계와 약속을 저장해 주세요.");
    const key=el.dataset.k;
    await changeMemory({key,until:lists.memory.pending[key].until},"POST","/api/memory/cancel");
  },
  async sceneStill(el) {
    if (editingCards()) return toast("먼저 편집한 관계와 약속을 저장해 주세요.");
    await changeMemory({stillTrue:el.dataset.id});
  },
  async sceneDel(el) {
    if (editingCards()) return toast("먼저 편집한 관계와 약속을 저장해 주세요.");
    await changeMemory({deleteScene:el.dataset.id});
  },
  async goalDel(el) { S.goals.splice(el.dataset.i, 1); await saveGoals(); },
  async factDel(el) { await saveFacts(S.facts.filter((_, i) => i !== Number(el.dataset.i))); },
  statsToggle() { localStorage.setItem("hub-stats-open", statsOpen() ? "0" : "1"); drawPlayLive(); },
  topToggle() { if (railWide()) localStorage.setItem("hub-top-hidden", topHidden() ? "0" : "1"); else railOver = !railOver; render(); },
  sessionToggle() { return toggleSession(); },
  workPause() { return workControl(true); },
  workResume(el) { return workControl(false,el.dataset.name); },
  feedFilter(el) { playMenu = ""; localStorage.setItem("hub-feed", el.dataset.k === "talk" ? "talk" : "all"); render(); },
  async placeDel(el) { S.life.places.splice(el.dataset.i, 1); await saveLife("places"); },
  async placeGuard(el) {
    const pl = S.life.places[el.dataset.i];
    if (!pl) return;
    const on = typeof pl.protect === "boolean" ? pl.protect : el.getAttribute("aria-pressed") === "true";
    pl.protect = !on;
    await saveLife("places");
    toast(pl.protect ? `${pl.name}: 보호 켬 · 동료들이 주변을 파지 않아요` : `${pl.name}: 보호 끔`, "ok");
  },
  async lateNow(el) { el.disabled = true; try { await api("POST", "/api/late", { id: el.dataset.id }); } finally { el.disabled = false; } },
  async translate(el) {
    const n = Number(el.dataset.n), sessionId = S.current?.id, key = sessionId + " " + n;
    if (S.current?.translated?.[n]) return trDraw(n);
    trBusy.add(key); trDraw(n);
    try { trGot(sessionId, [{ n, text: (await api("POST", "/api/translate", { sessionId, n })).text }]); }
    finally { if (trBusy.delete(key) && S.current?.id === sessionId) trDraw(n); }
  },
  async trAuto() { await trSetAuto(!trAuto()); playMenu = ""; render(); toast(trAuto() ? "다른 언어로 한 말을 저절로 번역해요." : "자동 번역을 껐어요. 말마다 있는 '번역'을 누르면 그 말만 번역해요.", "ok"); },
  async bondDel(el) { const row = S.life.bonds?.[el.dataset.k]; if (row) { delete row[el.dataset.n]; await saveLife("bonds"); } },
  async project(el) {
    const {k:key,op,i}=el.dataset, index=Number(i), world=S.config.world;
    const expected=JSON.parse(el.closest("[data-project]").dataset.project);
    if (op==="finished" && expected.parts?.some(p=>!p.done) && !(await askOk("남은 단계가 있어요. 이 프로젝트를 완료로 기록할까요?"))) return;
    const r=await api("POST","/api/life/project",{world,key,op,index,expected});
    if (world!==S.config.world) return;
    S.life=r.life;
    const box=$("#lifeBox"); if (box) box.innerHTML=lifeHtml();
  },
  secSelect(el) { selSec = el.dataset.id; render(); },
  secMove(el) {
    const k = Number(el.dataset.k), t = k + Number(el.dataset.d), a = S.config.prompt.sections;
    if (t < 0 || t >= a.length) return;
    [a[k], a[t]] = [a[t], a[k]]; markDirty("config"); render();
  },
  secAdd() { const id = rid("sec"); S.config.prompt.sections.push({ id, name: "새 항목", enabled: true, content: "" }); selSec = id; markDirty("config"); render(); },
  async secDelete() { if (!(await askOk("이 항목을 지울까요?"))) return; S.config.prompt.sections = S.config.prompt.sections.filter((x) => x.id !== selSec); selSec = "acting"; markDirty("config"); render(); },
  secReset() { const x = S.config.prompt.sections.find((y) => y.id === selSec); x.content = ""; markDirty("config"); render(); },
  contextReset() { S.config.game.context[S.config.game.mode] = ""; markDirty("config"); render(); },
  memGo(el) { memTab = el.dataset.k; openPage("memory"); },
  goTab(el) { if (!$("#modal").hidden && $("#modal .sheet")) $("#modal").hidden = true; openPage(el.dataset.tab); },
  // v0.127.0: the play screen's windows, the camera button, the look page
  openWin: (el) => openWindow(el.dataset.k),
  mateOpen: (el) => mateSheet(el.dataset.id),
  mateMore(el) { $("#modal").hidden = true; openChar = el.dataset.id; openPage("chars"); },
  async shotOnce(el) {
    if (el.disabled) return;
    el.disabled = true;
    try {
      if (watchPanel.state().live) return void await watchPanel.now();
      if (S.status.film?.linked && !S.status.film.old) { S.status.film = await api("POST", "/api/film", { action: "shot" }); toast("장면을 보냈어요.", "ok"); return; }
      const r = await api("POST", "/api/look");
      toast(r.ok ? "지금 화면을 보여 줬어요." : r.reason || "게임 화면을 찍지 못했어요. 게임이 켜져 있는지 확인해 주세요.", r.ok ? "ok" : "error");
    } finally { el.disabled = false; }
  },
  lookReset() { try { for (const k of ["theme", ...Object.keys(LOOK_DEF)]) localStorage.removeItem("hub-" + k); } catch {} applyTheme(); render(); },
  async promptPreview() {
    await save();
    const r = await api("GET", "/api/prompt/preview");
    const modal = $("#modal"); modal.hidden = false;
    modal.innerHTML = `<div class="box wide" role="dialog" aria-label="프롬프트 미리보기"><div class="row"><h2 class="grow">전체 미리보기</h2><span class="count">${tokLabel(tok(r.text))}</span></div>
      <p class="hint">모델에게 시스템 프롬프트로 보내는 내용이에요. 이 뒤에 최근 대화와 새 일들이 붙어요.</p><pre class="preview">${esc(r.text)}</pre>
      <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn" data-act="modalClose">닫기</button></div></div>`;
  },
  async presetSave(el) { presetStore(el.dataset.kind, presetCurrent(el.dataset.kind)); toast("저장했어요.", "ok"); },
  async presetSaveAs(el) {
    const name = ((await askText("프리셋 이름")) || "").trim().slice(0, 60);
    if (!name) return;
    presetStore(el.dataset.kind, name); toast(`'${name}'(으)로 저장했어요.`, "ok");
  },
  async presetDelete(el) {
    const kind = el.dataset.kind, name = presetCurrent(kind);
    if (!name || !(await askOk(`'${name}' 프리셋을 지울까요? (지금 화면의 내용은 그대로예요)`))) return;
    delete presetMap(kind)[name]; setPresetCurrent(kind, ""); markDirty("config"); render();
  },
  async chestScan() { try { const r = await api("POST", "/api/chests/scan", {}); toast(r.ok ? "게임에 상자를 다시 보라고 했어요. 몇 초 뒤에 바뀌어요." : "게임 연결 스크립트가 없어요.", r.ok ? "" : "error"); } catch (err) { toast(err.message, "error"); } },
  async chestForget(el) { try { S.life = (await api("POST", "/api/chests/forget", { key: el.dataset.key })).life; render(); } catch (err) { toast(err.message, "error"); } },
  async barkSuggest(el) {
    await save(); el.disabled = true; el.textContent = "뽑는 중…";
    try { const r = await api("POST", `/api/barks/${el.dataset.id}/suggest`, { count: 24 }); (S.barks = S.barks || {})[el.dataset.id] = r.items; openBarks.add(el.dataset.id); toast(`대사 ${r.added}개를 추가했어요. 읽어 보고 고치거나 지운 뒤 녹음해 주세요.`); }
    finally { render(); }
  },
  async barkAdd(el) {
    const id = el.dataset.id; (S.barks = S.barks || {})[id] = [...(S.barks[id] || []), { id: "", tag: "", text: "새 대사" }];
    await barkSave(id); openBarks.add(id); render();
  },
  async barkDel(el) {
    const id = el.dataset.id; S.barks[id] = (S.barks[id] || []).filter((b) => b.id !== el.dataset.barkId);
    await barkSave(id); render();
  },
  async barkVoice(el) {
    await save(); el.disabled = true; el.textContent = "녹음 중…";
    try { const r = await api("POST", `/api/barks/${el.dataset.id}/voice`, { id: el.dataset.barkId }); S.barks[el.dataset.id] = r.items; const b = r.items.find((x) => x.id === el.dataset.barkId); if (b?.file) new Audio(`/barks/${el.dataset.id}/${b.file}`).play().catch(() => {}); }
    finally { render(); }
  },
  async barkVoiceAll(el) {
    await save();
    const id = el.dataset.id, todo = (S.barks[id] || []).filter((b) => !b.file);
    if (!todo.length || !(await askOk(`${todo.length}줄을 녹음할까요? (TTS를 ${todo.length}번 써요. 먼저 목록을 읽어 보고 필요 없는 줄은 지워 두세요)`))) return;
    el.disabled = true; let n = 0;
    try { for (const b of todo) { el.textContent = `녹음 중… ${++n}/${todo.length}`; const r = await api("POST", `/api/barks/${id}/voice`, { id: b.id }); S.barks[id] = r.items; } toast("녹음을 마쳤어요. ▶로 들어 보고 이상한 줄은 '다시 녹음' 해 주세요."); }
    finally { render(); }
  },
  async freeTimeNow() { await save(); const r = await api("POST", "/api/free-time"); toast(r.ok ? "캐릭터들에게 자율 행동 차례를 보냈어요." : "보내지 못했어요. 게임 연결 스크립트와 게임 실행 상태를 확인해 주세요.", r.ok ? undefined : "error"); },
  async recipeNotes() {
    await save();
    const text = document.getElementById("recipeNoteText")?.value || "";
    if (!text.trim()) return toast("아이템 이름을 먼저 적어 주세요.", "error");
    const r = await api("POST", "/api/catalog/notes", { text });
    S.worldInfo = r.worldInfo; S.activeWorldInfo = r.activeWorldInfo;
    const msg = `${r.added.length ? `메모 ${r.added.length}개: ${r.added.join(", ")}` : "만든 메모 없음"}${r.missing.length ? ` · 못 찾음: ${r.missing.join(", ")}` : ""}${r.catalog ? "" : " (게임 아이템 목록이 아직 없어서 기본 목록으로 찾았어요)"}`;
    const el = document.getElementById("recipeNoteResult"); if (el) el.textContent = msg;
    toast(r.added.length ? "월드 정보 '모드팩 제작법'에 넣었어요." : "찾은 아이템이 없어요.", r.added.length ? undefined : "error");
  },
  async questLoad() { await save(); S.quests = await api("GET", "/api/quests"); render(); },
  async questGoals(el) {
    const r = await api("POST", "/api/quests/goals", { chapter: el.dataset.chapter });
    S.goals = r.goals;
    toast(r.added ? `목표 ${r.added}개를 넣었어요.${r.capped ? " (목표가 30개로 가득 찼어요)" : ""}` : "새로 넣을 목표가 없어요.");
    render();
  },
  async lookNow() { await save(); toast("화면을 찍는 중…"); const r = await api("POST", "/api/look"); toast(r.ok ? "내 화면을 캐릭터들에게 보여줬어요." : "스크린샷이 오지 않았어요. 게임 연결 스크립트를 업데이트하고 게임을 다시 켰는지, 게임 창이 떠 있는지 확인해 주세요.", r.ok ? undefined : "error"); },
  async openFolder(el) { await save(); const r = await api("POST", "/api/open", { target: el.dataset.target, sessionId: el.dataset.session }); toast("탐색기로 열었어요: " + r.path); },
  async fetchModels(el) {
    await save(); el.disabled = true; el.textContent = "…";
    try { const r = await api("POST", "/api/llm/models", { id: el.dataset.id }); lists["m_" + el.dataset.id] = r.models; toast(`모델 ${r.models.length}개를 불러왔어요. 모델 칸을 눌러 고르세요.`, "ok"); }
    finally { render(); }
  },
  async altSaveAs(el) {
    const c = S.characters[Number(el.dataset.i)];
    const name = ((await askText("새 설명 버전 이름 (예: 판타지 AU, 학교 AU)")) || "").trim().slice(0, 40);
    if (!name) return;
    if (!Array.isArray(c.alts) || !c.alts.length) { c.alts = [{ id: rid("alt"), name: "기본", sheet: c.sheet || "" }]; c.altId = c.alts[0].id; }
    altSync(c);
    const a = { id: rid("alt"), name, sheet: c.sheet || "" };
    c.alts.push(a); c.altId = a.id;
    markDirty("characters"); render();
    toast(`'${name}' 버전을 만들었어요. 지금 내용을 고치면 이 버전에 저장돼요.`, "ok");
  },
  async altRename(el) {
    const c = S.characters[Number(el.dataset.i)];
    const cur = (c.alts || []).find((a) => a.id === c.altId) || c.alts?.[0];
    if (!cur) return;
    const name = ((await askText("버전 이름", cur.name)) || "").trim().slice(0, 40);
    if (!name) return;
    cur.name = name; markDirty("characters"); render();
  },
  async altDelete(el) {
    const c = S.characters[Number(el.dataset.i)];
    if (!Array.isArray(c.alts) || c.alts.length < 2) return;
    const cur = c.alts.find((a) => a.id === c.altId) || c.alts[0];
    if (!(await askOk(`'${cur.name}' 설명 버전을 지울까요?`))) return;
    c.alts = c.alts.filter((a) => a !== cur);
    c.altId = c.alts[0].id; c.sheet = c.alts[0].sheet || "";
    markDirty("characters"); render();
  },
  async skinUpload(el) {
    const i = Number(el.dataset.i), c = S.characters[i];
    const file = $(`#skin_${i}`)?.files?.[0];
    if (!file) return toast("스킨 PNG 파일을 먼저 골라 주세요.", "error");
    await save(); el.disabled = true;
    try {
      const dataUrl = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = no; r.readAsDataURL(file); });
      const r = await api("POST", `/api/characters/${encodeURIComponent(c.id)}/skin`, { dataUrl });
      S.characters = r.characters;
      toast(`${c.name}에게 스킨을 입혔어요. 게임 안에서는 몇 초 안에 바뀌어요 (안 바뀌면 월드를 다시 들어가 보세요).`, "ok");
      render();
    } catch (e) { toast(e.message, "error"); el.disabled = false; }
  },
  async skinFetch(el) {
    const i = Number(el.dataset.i), c = S.characters[i];
    const url = String($(`#skinUrl_${i}`)?.value || "").trim();
    if (!url) return toast("PNG 주소나 마인크래프트 닉네임을 적어 주세요.", "error");
    await save(); el.disabled = true; el.textContent = "가져오는 중…";
    try {
      const r = await api("POST", `/api/characters/${encodeURIComponent(c.id)}/skin`, { url });
      S.characters = r.characters;
      toast(`${c.name}에게 스킨을 입혔어요.`, "ok");
      render();
    } catch (e) { toast(e.message, "error"); el.disabled = false; el.textContent = "가져와서 입히기"; }
  },
  async skinClear(el) {
    const c = S.characters[Number(el.dataset.i)];
    await save();
    const r = await api("DELETE", `/api/characters/${encodeURIComponent(c.id)}/skin`);
    S.characters = r.characters;
    toast(`${c.name}의 스킨을 지웠어요 (기본 모습).`, "ok");
    render();
  },
  async fetchVoices(el) {
    const c = S.characters[el.dataset.i], pid = effProvider(c);
    if (!pid) return toast("먼저 'AI 모델'에서 음성 연결을 만들어 주세요.", "error");
    if (providerById(pid)?.type === "browser") {
      lists["v_" + pid] = Object.assign(browserVoices(), { browser: true });
      toast(lists["v_" + pid].length ? `이 브라우저의 목소리 ${lists["v_" + pid].length}개예요. 'Natural'이 붙은 게 자연스러워요 (Edge 브라우저에 많아요).` : "목소리를 아직 못 받았어요. 잠시 뒤 다시 눌러 주세요.", "ok");
      return render();
    }
    await save(); el.disabled = true; el.textContent = "…";
    try { const r = await api("POST", "/api/tts/voices", { providerId: pid }); lists["v_" + pid] = r.voices; toast(`목소리 ${r.voices.length}개를 불러왔어요. 목소리 칸을 눌러 고르세요.`, "ok"); }
    finally { render(); }
  },
  async delTts(el) { const p = S.config.tts.providers[el.dataset.i]; if (!p || !(await askOk(`'${p.name || p.type}' 음성 연결을 지울까요?`))) return; S.config.tts.providers.splice(el.dataset.i, 1); $("#modal").hidden = true; markDirty("config"); render(); if (wiz.open) wizShow(); },
  async openSess(el) { if (textDirty()) return toast("고치던 요약을 먼저 저장하거나 취소해 주세요."); logView.open = logView.open?.id === el.dataset.id ? null : await api("GET", "/api/sessions/" + el.dataset.id); render(); },
  async digest(el) {
    const world=S.config.world;
    const ids=el.dataset.id ? [el.dataset.id] : [...logView.selected];
    if (!ids.length || digestBatch) return;
    if (textDirty()) return toast("고치던 요약을 먼저 저장하거나 취소해 주세요.");
    const fixed=ids.filter(id=>logView?.list.find(s=>s.id===id)?.digestEdited).length;
    if (fixed && !(await askOk(`직접 고친 요약이 있는데 다시 요약할까요? (고친 요약 ${fixed}개는 새 요약으로 바뀌어요. 직접 고친 장면은 그대로 남아요.)`))) return;
    if (digestBatch || world!==S.config.world) return;
    digestBatch={world,ids:new Set(ids)};
    render();
    try {
      const {results}=await api("POST","/api/sessions/digest-batch",{world,ids});
      const fail=results.filter(x=>x.error), past=results.filter(x=>x.historical);
      if (world!==S.config.world) return;
      for (const r of results) if (!r.error) logView?.selected.delete(r.id);
      toast(`요약 ${ids.length-fail.length}/${ids.length}개 저장`+(past.length ? ` · 과거 ${past.length}개는 최근 기억 유지` : "")+
        (fail.length ? " · "+fail[0].error : ""),fail.length?"error":"ok");
      await loadMemory();
    } finally {
      digestBatch=null;
      if (world===S.config.world) {
        digestSelection=logView?.selected;
        logView=null;
      }
      if (tab==="log") render();
    }
  },
  async shorten(el) {
    if (textDirty()) return toast("고치던 요약을 먼저 저장하거나 취소해 주세요.");
    const world=S.config.world, undo=!!el.dataset.undo, id=el.dataset.id;
    const fixed=undo && logView.list.filter(s=>s.digestLong && s.digestEdited && (!id || s.id===id)).length;
    if (fixed && !(await askOk(`줄인 뒤에 직접 고친 요약이 ${fixed}개 있어요. 원래 글로 되돌리면 고친 내용은 사라져요. 되돌릴까요?`))) return;
    const label=el.textContent; el.disabled=true; if (!undo) el.textContent="줄이는 중…";
    try {
      const r=await api("POST","/api/sessions/shorten",{world,undo,...(id?{ids:[id]}:{})});
      if (world!==S.config.world) return;
      toast(r.failed ? `요약 ${r.done}개를 ${undo?"되돌렸고":"줄였고"} ${r.failed}개는 그대로 뒀어요. ${r.error}` : `요약 ${r.done}개를 ${undo?"원래대로 되돌렸어요":"짧게 줄였어요"}.`,r.failed?"error":"ok");
      logView=null; await loadMemory(); if (tab==="log") render();
    } finally { el.disabled=false; el.textContent=label; }
  },
  async delSess(el) { if (!(await askOk("이 세션의 대화와 음성을 모두 지울까요?"))) return; await api("DELETE", "/api/sessions/" + el.dataset.id); logView = null; render(); },
  async copy(el) { await navigator.clipboard.writeText($("#dg_" + el.dataset.id).textContent); toast("복사했어요.", "ok"); },
};

async function toggleSession() {
  try {
    if (S.status.active) watchPanel.stop();
    await save();
    const r = await api("POST", S.status.active ? "/api/session/stop" : "/api/session/start");
    const stopped = r.stopped;
    r.status = newer(r.status); Object.assign(S, r); notices = []; render();
    if (stopped) toast("세션을 끝냈어요. 기억의 '지난 대화'에서 요약을 만들 수 있어요.");
  } catch (err) { toast(err.message, "error"); }
}
document.addEventListener("click", (e) => {   // a menu closes on a click elsewhere, and after a choice
  for (const m of document.querySelectorAll("details.menu[open]")) if (!e.composedPath().includes(m) || e.target.closest(".menu-b > button, #convoMenu > button")) m.open = false;
});
document.addEventListener("click", async (e) => {
  const tabBtn = e.target.closest(".tab");
  if (tabBtn) return openPage(tabBtn.dataset.tab);
  const colsBtn = e.target.closest("[data-charcols]");
  if (colsBtn) { localStorage.setItem("hub-char-cols", colsBtn.dataset.charcols); return render(); }
  const modeBtn = e.target.closest("[data-charmode]");
  if (modeBtn) { localStorage.setItem("hub-char-open", modeBtn.dataset.charmode); return render(); }
  const cardEl = e.target.closest("[data-charopen]");
  if (cardEl && !e.target.closest("[data-nopen], input, button, select, a")) return openCharacter(cardEl.dataset.charopen);
  const wiCard = e.target.closest("[data-wipick]");
  if (wiCard && !e.target.closest("[data-nopen], input, button")) { wiSel = wiCard.dataset.wipick; return render(); }
  const personaCard = e.target.closest("[data-personause]");
  if (personaCard && !e.target.closest("button, input")) return personaUse(personaCard.dataset.personause);
  const gameBtn = e.target.closest("[data-game]");
  if (gameBtn) return setGame(gameBtn.dataset.game);
  const lookBtn = e.target.closest("[data-look]");
  if (lookBtn) { try { localStorage.setItem(`hub-${lookBtn.dataset.look}`, lookBtn.dataset.val); } catch {} applyTheme(); return tab === "looks" ? render() : renderNav(); }
  const themeBtn = e.target.closest("[data-theme-set]");
  if (themeBtn) { try { localStorage.setItem("hub-theme", themeBtn.dataset.themeSet); } catch {} applyTheme(); return tab === "looks" ? render() : renderNav(); }
  const play = e.target.closest("[data-play]");
  if (play) { queue.length = 0; playing = true; player.volume = Math.max(0, Math.min(1, (S.config.tts.volume ?? 100) / 100)); player.src = play.dataset.play; return player.play().catch(() => { playing = false; }); }
  if (e.target.closest("#sound")) {
    soundOn = !soundOn; localStorage.setItem("hub-sound", soundOn ? "on" : "off");
    if (!soundOn) { queue.length = 0; player.pause(); try { synth?.cancel(); } catch {} playing = false; }
    api("POST", "/api/sound", { on: soundOn }).catch(() => {});
    return render();
  }
  if (e.target.id === "toggle") return toggleSession();
  const note = e.target.closest(".e.event .txt");
  if (note && !e.target.closest(".tr-btn")) return note.classList.toggle("open");
  if (e.target.id === "modal" && $("#modal .sheet")) return closeSheet();   // v0.54.0: a tap beside a sheet closes it
  const act = e.target.closest("[data-act]");
  if (act && actions[act.dataset.act]) {
    try { await actions[act.dataset.act](act); } catch (err) { toast(err.message, "error"); }
  }
});
document.addEventListener("change", (e) => {
  if (e.target.hasAttribute("data-pack-action")) return updatePackCount();
  if (e.target.id==="packSource") {
    const source=e.target.value, old=packReview;
    const selected=new Map([...document.querySelectorAll("#modal [data-pack-action]:not(:disabled)")].map(c=>[c.dataset.packAction,c.checked]));
    e.target.disabled=true;
    $("#modal [data-act=packApply]").disabled=true;
    packRequest(old.name,"inspect",{source}).then(v=>{
      if(packReview!==old || $("#modal").hidden || !e.target.isConnected) return;
      for(const row of v.rows) {
        if (row.id!=="settings" && row.can && selected.has(row.id) && old.rows.find(r=>r.id===row.id)?.detail===row.detail)
          row.recommended=selected.get(row.id);
      }
      showPackReview(v);
    }).catch(err=>{e.target.disabled=false;e.target.value=old.source;updatePackCount();toast(err.message,"error");});
    return;
  }
});
document.addEventListener("change", (e) => {
  if (e.target.dataset.preset) presetLoad(e.target.dataset.preset, e.target.value);
  if (e.target.dataset.altpick !== undefined) altPick(Number(e.target.dataset.altpick), e.target.value);
  if (e.target.dataset.connpick !== undefined) { connSel = e.target.value; render(); }
  if (e.target.id === "savePick") {
    // v0.47.3: allowed during a session - it ends (memory written) and a new one starts in the chosen save
    const name = e.target.value;
    (async () => {
      if (S.status?.active && !(await askOk(`'${name}' 세이브로 바꿀까요? 지금 세션은 마무리하고(기억 저장) 그 세이브로 다시 시작해요.`))) return renderNav();
      await saveAct({ action: "switch", name });
    })();
  }
  if (e.target.dataset.packrules !== undefined) api("POST", "/api/instances/rules", { instance: e.target.dataset.packrules, rules: e.target.value }).then((r) => { lists.instances = r; toast(e.target.value === "off" ? "이 팩에서는 맞춤 규칙을 껐어요." : "팩 맞춤 규칙을 바꿨어요.", "ok"); render(); }).catch((err) => toast(err.message, "error"));
  if (e.target.dataset.wion !== undefined) wiActive(e.target.dataset.wion, e.target.checked).catch((err) => toast(err.message, "error"));
});
document.addEventListener("toggle", (e) => { const g = e.target.dataset?.grp; if (g) { if (e.target.open) openGrp.add(g); else openGrp.delete(g); } }, true);
document.addEventListener("toggle", (e) => { if (e.target.id === "goalsBox") localStorage.setItem("hub-goals-open", e.target.open ? "1" : "0"); }, true);
document.addEventListener("change", (e) => {
  if (e.target.dataset.goal === undefined) return;
  S.goals[e.target.dataset.goal].done = e.target.checked;
  saveGoals().catch((err) => toast(err.message, "error"));
});
document.addEventListener("submit", async (e) => {
  if (e.target.id === "goalForm") {
    e.preventDefault();
    const text = $("#goalText").value.trim();
    if (!text) return;
    S.goals = [...(S.goals || []), { text, done: false }];
    try { await saveGoals(); $("#goalText")?.focus(); } catch (err) { toast(err.message, "error"); }
    return;
  }
  if (e.target.id === "factForm") {
    e.preventDefault();
    const text = $("#factText").value.trim();
    if (!text) return;
    try { await saveFacts([...(S.facts || []), { text }]); $("#factText")?.focus(); } catch (err) { toast(err.message, "error"); }
    return;
  }
  if (e.target.id === "memSearchForm") {
    e.preventDefault();
    const q = $("#memQuery").value.trim();
    const box = $("#memFound");
    if (!q || !box) return;
    if (textDirty()) return toast("고치던 내용을 먼저 저장하거나 취소해 주세요.");
    try {
      const r = await api("POST", "/api/memory/search", { world:S.config.world,query: q });
      box.innerHTML = r.scenes.length ? r.scenes.map((x) => `<div class="life-row text-row"><div class="grow"><span class="read-box">${esc(x.line)}</span>${x.kind === "simsMemory" ? "" : fixBox(x.kind === "session" ? "session" : "scene", x.kind === "session" ? x.session : x.id, x.what)}</div>${x.kind === "simsMemory" ? "" : fixBtn}</div>`).join("") : `<p class="hint">찾은 장면이 없어요.</p>`;
    } catch (err) { toast(err.message, "error"); }
  }
});
document.addEventListener("submit", async (e) => {
  if (e.target.id !== "sayForm") return;
  e.preventDefault();
  const input = $("#sayText");
  const text = input.value.trim();
  input.value = "";
  const sim = simsPanel.speaker();
  if (sim) { if (text) await api("POST", "/api/sims", { world: S.config.world, action: "speak", sim: sim.id, text }).catch((err) => { input.value ||= text; toast(err.message, "error"); }); return; }
  try { await (text ? api("POST", "/api/say", { text }) : api("POST", "/api/nudge")); } catch (err) { toast(err.message, "error"); }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && document.querySelector("dialog[open]")) return;   // the question or the window on top closes first
  if (e.key === "Escape") { const menu = document.querySelector("details.menu[open]"); if (menu) { menu.open = false; return $("summary", menu).focus(); } if (tab === "play" && railOver && !railWide()) { railOver = false; return render(); } if (openChar && tab === "chars") { openChar = ""; return render(); } const wasSheet = !$("#modal").hidden && $("#modal .sheet"); if (wasSheet) return closeSheet(); $("#modal").hidden = true; }
  if (e.key === "Enter" && e.target.matches?.("[data-charopen]")) openCharacter(e.target.dataset.charopen);
});

// ---------- navigation, game picker, theme (v0.19) ----------
const ic = (d, extra = "") => `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;
const ICON = {
  setup: ic('<path d="M9 11.5l2 2 4-4.5"/><rect x="4" y="4" width="16" height="16" rx="4"/>'),
  memory: ic('<path d="M12 6.5C10.3 5 7.8 4.4 4 4.5v13.6c3.8-.1 6.3.5 8 1.9 1.7-1.4 4.2-2 8-1.9V4.5c-3.800-.1-6.300.5-8 2z"/><path d="M12 6.5V20"/>'),
  world: ic('<path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>'),
  persona: ic('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>'),
  play: ic('<circle cx="12" cy="12" r="9"/><path d="M10 8.5v7l5.5-3.5z" fill="currentColor" stroke="none"/>'),
  log: ic('<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v4h4"/><path d="M12 7.5V12l3 2"/>'),
  chars: ic('<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="9" r="2.5"/><path d="M15.5 14.2A4.5 4.5 0 0 1 21 18.5"/>'),
  me: ic('<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18"/>'),
  game: ic('<path d="M9 7V3M15 7V3"/><rect x="6" y="7" width="12" height="6" rx="2"/><path d="M12 13v3a4 4 0 0 1-4 4H7"/>'),
  crew: ic('<rect x="5" y="8" width="14" height="11" rx="3"/><path d="M12 4v4"/><circle cx="12" cy="3.5" r="1"/><circle cx="9.5" cy="13" r="1.2" fill="currentColor" stroke="none"/><circle cx="14.5" cy="13" r="1.2" fill="currentColor" stroke="none"/><path d="M9.5 16.5h5"/>'),
  apps: ic('<path d="M7 7h11l-3.5-3.5M17 17H6l3.5 3.5"/>'),
  hub: ic('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18"/>'),
  set: ic('<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>'),
  prompt: ic('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>'),
  conn: ic('<rect x="7" y="7" width="10" height="10" rx="2"/><path d="M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4"/>'),
  sun: ic('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  moon: ic('<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>'),
  auto: ic('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>'),
};
// Game buttons: one per game the hub knows (S.presets.gameModes); a new game only needs an entry there and an icon here.
const GAME_ICON = {
  sims: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2 17 8.5 12 15 7 8.5z"/><path d="M5 22c.6-3.2 3.4-4.5 7-4.5s6.4 1.3 7 4.5"/></svg>',
  zomboid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 2 9 4v6c0 5-6 9-9 10-3-1-9-5-9-10V6zM9 8h6l-6 7h6"/></svg>',
  minecraft: `<svg viewBox="0 0 32 32" width="26" height="26" aria-hidden="true" shape-rendering="crispEdges">
    <path d="M16 3 29 10 16 17 3 10z" fill="#6cc24a"/><path d="M3 10l13 7v13L3 23z" fill="#8b5a33"/><path d="M16 17l13-7v13l-13 7z" fill="#6a4325"/>
    <path d="M3 10l13 7v3l-3-1.5-2 1.5-3-2.5-2 1-3-2z" fill="#58a83a"/><path d="M16 17l13-7v4.5l-2.5 1-2-1-3 2.5-2.5-1-3 3.5z" fill="#478f2f"/>
    <path d="M9 4.8l2 1-2 1-2-1zM20 6.2l2 1-2 1-2-1zM15 9.6l2 1-2 1-2-1z" fill="#86d65e"/>
    <path d="M6 21h2v2H6zM11 24h2v2h-2zM8 16.5h1.5v1.5H8zM20 24h2v2h-2zM24 20h2v2h-2zM26 15.5h1.5v1.5H26z" fill="#000" opacity=".18"/></svg>`,
  general: `<svg viewBox="0 0 32 32" width="26" height="26" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="3" y="5" width="26" height="19" rx="4"/><path d="M11 28h10M16 24v4"/>
    <path d="M13 10v9l8-4.5z" fill="currentColor" stroke="none"/></svg>`,
};
const LOGO = '<svg viewBox="0 0 34 34" aria-hidden="true"><path d="M3 3h28v23H18l-7 6v-6H3z" fill="currentColor" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/><path d="M9 11h5v7H9zM20 11h5v7h-5z" fill="#1d1303"/></svg>';
const GAME_SHORT = { zomboid:"좀보이드", sims:"심즈", minecraft: "마인크래프트", general: "스트리밍" };
// v0.35.2: what the game script needs, for the badge next to "게임 연결" (null = nothing)
function scriptNeed() {
  const c = (S.bridge || {}).chat || {};
  if (S.config.game.mode !== "minecraft") return null;
  const other = lists.scriptUpdates?.length ? {text:"다른 팩", title:"다른 팩의 연결 스크립트 업데이트 필요 · 게임팩 목록에서 업데이트해 주세요 ("+lists.scriptUpdates.join(", ")+")"} : null;
  if (!c.instance || !c.hasKubeJS) return other;
  if (!c.installed) return { text: "설치", title: "게임 연결 스크립트가 아직 없어요 · 게임 연결에서 설치하고 게임을 다시 켜 주세요" };
  if (!c.current) return { text: "업데이트", title: "게임 연결 스크립트가 예전 버전이에요 · 게임을 끄고 게임 연결에서 업데이트한 뒤 게임을 다시 켜 주세요" };
  if (c.running && c.stamp && c.running !== c.stamp) return { text: "게임 재시작", title: "스크립트는 새 버전인데 게임은 아직 예전 스크립트로 돌고 있어요 · 게임을 다시 켜 주세요" };
  return other;
}
// ==================== v0.127.0: the settings in one place (list on the left, one page each), the look page with its preview,
// and the windows of the play screen. (Part of app.js: a hub that still runs the version before serves no new file.)

// ---------- which page belongs where ----------
/** Pages without an entry of their own in the menu: they light up their parent. */
const PAGE_PARENT = { persona: "chars", world: "chars", log: "memory" };
/** v0.131.0: the settings of the game that is played, and what holds for every game, are two entries of the menu. Each has a list of its own. */
const GAME_PAGES = new Set(["rules", "talk", "react", "film", "crew", "story", "move", "work", "farm", "match", "show", "cost"]), HUB_PAGES = new Set(["looks", "answer", "setup"]);
const setOf = (id) => GAME_PAGES.has(id) ? "set" : HUB_PAGES.has(id) ? "hub" : "";
const OLD_PAGES = { models: "conn", often: "rules", deep: "answer" };
const lastSet = { set: "rules", hub: "answer" };   // where each of the two opens
const gameTitle = () => filmOn() ? "영화" : S.config.game.mode === "sims" ? `심즈 ${S.status.sims?.edition === 4 ? 4 : 3}` : GAME_SHORT[S.config.game.mode] || "게임";
const setTitle = (which) => which === "hub" ? "전역 설정" : `${gameTitle()} 설정`;
function setGroups(which) {
  if (which === "hub") return [["모든 세이브에 적용", [["answer", "답변 길이와 재시도"], ["setup", "설치 · 연결 점검"], ["looks", "테마"]]]];
  if (!which) return [...setGroups("set"), ...setGroups("hub")];
  const mode = S.config.game.mode, mc = mode === "minecraft";
  if (filmOn()) return [["같이 보기", [["film", "영화 · 드라마"]]], ["비용", [["cost", "비용과 사용량"]]]];   // v0.147.0
  return [
    ["대화", [["rules", "대화 빈도"], ...(mc || mode === "zomboid" ? [["talk", "말투와 기분"]] : []), ...(mode === "sims" ? [["story", "심들의 말과 이야기"]] : [])]],
    ...(mode === "general" ? [["같이 보기", [["react", "화면 인식"], ["film", "영화 · 드라마"]]]] :
      [["행동", [["react", "반응과 화면 인식"], ...({ minecraft: [["crew", "역할과 자율행동"], ["move", "이동과 전투"], ["work", "채굴 · 제작 · 건축"], ["farm", "농사와 모드 기능"], ["match", "내기와 경기"]], zomboid: [["crew", "친구들의 행동과 스킬"]], sims: [["crew", "심들의 행동"]] }[mode] || [])]]]),
    [mc ? "표시와 비용" : "비용", [...(mc ? [["show", "채팅과 화면 표시"]] : []), ["cost", "비용과 사용량"]]],
  ];
}
const setIds = () => setGroups().flatMap((g) => g[1].map((x) => x[0]));
const pageNames = () => Object.fromEntries([...navGroups().flatMap((g) => g[1]), ["persona", "나"], ["world", "월드"], ["log", "지난 대화"], ...setGroups().flatMap((g) => g[1])]);
const patchNames = {
  "playerengine-1.4.0-snow": "눈 블록 충돌 방지",
  "playerengine-1.4.0-water": "동료 물 탈출 멈춤 방지",
  "playerengine-1.4.0-food": "음식 블록 우클릭 충돌 방지",
  "playerengine-1.4.0-guard": "동료 행동 오류 자동 복구",
  "playerengine-1.4.0-bobber": "낚시찌 등록 패치",
  servercore: "ServerCore 거리 제한 해제",
};
function pendingPatches() {
  return S.config.game.mode === "minecraft" ? (lists.patchUpdates || []).filter(p => p.recommended.length).sort((a,b) => Number(b.current)-Number(a.current)) : [];
}
function connectionNeed() {
  const script = scriptNeed(), packs = pendingPatches();
  if (!packs.length) return script;
  const title = packs.map(p => p.name + " · " + p.recommended.map(id => patchNames[id]).join(", ")).join("\n");
  return { text:script ? "업데이트" : "패치", title:[script?.title, title].filter(Boolean).join("\n") };
}
function otherScriptNotice() {
  const packs = lists.scriptUpdates || [];
  if (!packs.length) return "";
  return `<div class="strip need" role="status" data-testid="other-script-alert"><span class="grow"><b>다른 팩 · 게임 연결 스크립트 업데이트</b>
    <small>해당 팩을 사용할 때 업데이트하세요. 지금 읽는 게임은 그대로예요.</small></span>
    ${packs.map(name => `<button class="btn small primary" data-act="showPackScript" data-pack="${esc(name)}">${esc(name)}에서 보기</button>`).join("")}</div>`;
}
function patchNotice() {
  const packs = pendingPatches(), pack = packs[0];
  if (!pack) return "";
  const ids = pack.recommended;
  const label = pack.current ? "서버 패치" : "다른 팩 서버 패치";
  const more = packs.length > 1 ? " 외 " + (packs.length - 1) + "개 팩" : "";
  const hint = pack.running ? "게임을 완전히 종료한 뒤 적용해 주세요." : "게임을 켜기 전에 확인해 주세요.";
  return `<div class="strip need" role="status" data-testid="patch-alert"><span class="grow"><b>${label} · ${esc(pack.name)}${more}</b><small>${esc(ids.map(id => patchNames[id]).join(" · "))} — ${hint}</small></span><button type="button" class="btn small primary" data-act="showPatch" data-pack="${esc(pack.name)}" data-patch="${esc(ids[0])}">패치 보기</button></div>`;
}
const pageNeed = (id) => id === "game" ? connectionNeed() : id === "setup" || id === "hub" && setOf(tab) !== "hub" ? setupNeed() : null;
/** Every change of page goes through here. */
function openPage(id) {
  id = lastSet[id] || OLD_PAGES[id] || id;
  railOver = false; playMenu = ""; tab = id;
  if (id === "memory") lists.memory = null;
  if (id === "log") logView = null;
  main.scrollTop = 0; render();
}
const setRenders = () => ({ rules: renderRules, talk: renderTalk, cost: renderCost, answer: renderAnswer, react: renderReact, film: renderFilm, crew: renderCrew, story: (root = main) => { root.innerHTML = simsPanel.story(); }, move: renderMove, work: renderWork, farm: renderFarm, match: renderMatch, show: renderShow });
function renderSetNav() {
  const box = $("#setnav");
  if (!box) return;
  const which = setOf(tab); box.hidden = !which;
  if (box.hidden) { box.innerHTML = ""; return; }
  const html = `<div class="setnav-t">${esc(setTitle(which))}</div>${setGroups(which).map(([label, items]) => `<div class="setnav-g" role="group" aria-label="${esc(label)}"><div class="setnav-l">${esc(label)}</div>${items.map(([id, name]) => {
    const need = pageNeed(id);
    return `<button type="button" class="set-tab ${id === tab ? "on" : ""}" data-act="goTab" data-tab="${id}" ${id === tab ? 'aria-current="page"' : ""} ${need ? `title="${esc(need.title)}"` : ""}><span>${esc(name)}</span>${need ? `<span class="nav-badge">${esc(need.text)}</span>` : ""}</button>`;
  }).join("")}</div>`).join("")}`;
  box.setAttribute("aria-label", setTitle(which)); const at = box.scrollLeft; box.innerHTML = html; box.scrollLeft = at;
  const on = $(".set-tab.on", box);   // a narrow window shows the list as one line
  if (on && box.scrollWidth > box.clientWidth && (on.offsetLeft < box.scrollLeft || on.offsetLeft + on.offsetWidth > box.scrollLeft + box.clientWidth)) box.scrollLeft = on.offsetLeft - 16;
}
const setSearch = () => setOf(tab) ? `<button type="button" class="set-search" data-act="settingsSearch">${ic('<circle cx="10.5" cy="10.5" r="6.5"/><path d="M16 16l5 5"/>')}<span>설정 찾기 (예: ${S.config.game.mode === "sims" ? "두 번 클릭, 무들렛, 비용" : S.config.game.mode === "zomboid" ? "집에서 일하기, 스킬, 비용" : S.config.game.mode === "minecraft" ? "순간이동, 해골광산, 비용" : "화면 보는 빈도, 자막, 비용"})</span></button>` : "";
const pageTabs = (items, label) => `<div class="page-tabs" role="tablist" aria-label="${label}">${items.map(([id, name]) => `<button type="button" role="tab" data-act="goTab" data-tab="${id}" class="${id === tab ? "on" : ""}" aria-selected="${id === tab}">${name}</button>`).join("")}</div>`;
const charTabs = () => pageTabs([["chars", "친구들"], ["persona", "나"], ["world", "월드"]], "캐릭터");

// ---------- rows ----------
const rowText = (title, sub) => `<span class="l-t"><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</span>`;
const swRow = (title, sub, path) => `<label class="lrow flat">${rowText(title, sub)}<input type="checkbox" data-bind="${path}" data-rerender="1" ${getPath(path) ? "checked" : ""}></label>`;
/** A number picked from a few usual ones; what is set now is always among them. */
function pickRow(title, sub, path, choices, unit = "") {
  const now = Number(getPath(path) ?? choices[0][0]), key = path.replace(/^config\./, "");
  return `<label class="lrow flat">${rowText(title, sub)}<select data-bind="${path}" data-kind="num" ${ownAttr(key)} aria-label="${esc(title)}">${ownOptions(key, choices.some(([v]) => v === now) || rangeOf(key) ? choices : [...choices, [now, `${now}${unit}`]], now)}</select></label>`;
}
const goRow = (title, sub, page, extra = "") => `<button type="button" class="lrow" data-act="goTab" data-tab="${page}">${rowText(title, sub)}${extra}<span class="l-chev"></span></button>`;
const btnRow = (title, sub, button) => `<div class="lrow flat">${rowText(title, sub)}${button}</div>`;
const TALK_GAPS = [[0, "안 함"], [3, "3분쯤"], [5, "5분쯤"], [10, "10분쯤"], [20, "20분쯤"]];
/** Nobody chose a time yet: while the screen is shared the friends talk sooner. */
const quietQuick = () => { const c = S.config; return c.game.mode === "sims" ? !c.game.sims.talkPicked && Number(c.game.sims.talkMinutes ?? 3) === 3 : c.game.mode === "general" && !c.director.idlePicked && Number(c.director.idleMinutes) === 5; };
const quietRow = () => pickRow("조용할 때 먼저 말 걸기", `대화가 끊기고 이만큼 지나면 친구가 말을 꺼내요${quietQuick() ? ". 화면을 공유하는 동안에는 1분 30초쯤이고, 시간을 고르면 그 시간을 지켜요" : ""}`, ["zomboid", "sims"].includes(S.config.game.mode) ? `config.game.${S.config.game.mode}.talkMinutes` : "config.director.idleMinutes", TALK_GAPS, "분쯤");
const lookRow = () => swRow("\"이거 봐\"라고 하면 화면 보기", filmOn() ? "화면을 공유하지 않아도 영상 장면을 한 번 봐요" : "화면을 공유하지 않아도 게임 창을 한 번 찍어서 봐요", "config.director.lookOnAsk");

// ---------- 게임 연결 · 친구들의 행동 (Zomboid, streaming; the others are in sims.js and app.js) ----------
function pzLink() {
  const z = S.status.pz || {}, body = S.characters.find((c) => c.id === z.id && c.enabled !== false);
  return pageHead("게임 연결", "Stay With Me 모드로 게임 속 동료와 이어져요. 따로 설치할 파일은 없어요.") + `<div class="group">
      ${btnRow("Stay With Me와 보조 모드", !z.online ? "아직 게임과 연결되지 않았어요" : z.helper ? "연결됨 · 보조 모드도 응답해요" : "연결됨 · 보조 모드의 응답은 없어요", '<button type="button" class="btn small" data-act="pzHelp">연결 안내</button>')}
      ${goRow("몸으로 함께할 친구", z.voice ? "지금은 모두 목소리로만 함께해요" : body ? `${body.name} · 다른 친구들은 목소리로 함께해요` : "아직 고르지 않았어요", "chars")}
      ${z.voice ? "" : btnRow("게임 속 이름 맞추기", "게임의 동료 이름을 허브 이름으로 바꿔요", '<button type="button" class="btn small" data-act="pzOrder" data-pz="name" disabled>이름 적용</button>')}
      ${swRow("게임을 켜면 세션 자동 시작", "", "config.game.zomboid.autoSession")}</div>`;
}
function pzCrew() {
  const g = "config.game.zomboid", z = S.status.pz || {}, voice = z.voice;
  return pageHead("친구들의 행동과 스킬", `세이브 <b>${esc(S.config.world)}</b>에만 적용돼요.`) +
    (voice ? "" : `<div class="group">${swRow("부탁하면 직접 하기", "물건 가져오기, 뒤지기, 청소, 창문, 불, 창고 정리", `${g}.canWork`)}
        ${swRow("집에서 스스로 일하기", "집에 몇 분 있으면 집안일과 창고 정리를 하고, 나가면 따라와요", `${g}.homeWork`)}
        ${swRow("말 안 해도 같이 뒤지기", "집이 아닌 건물에서 아직 안 연 상자를 뒤지고 찾은 것을 말해요 (집을 정했을 때만)", `${g}.helpSelf`)}</div><div class="gap"></div>`) +
    `<div class="group">${btnRow("우리 집", "", '<button type="button" class="btn small" data-act="pzHome" data-pzhelp disabled>지금 있는 건물을 집으로</button>').replace("</b></span>", '</b><small id="pzHomeState"></small></span>')}</div><div class="gap"></div>` +
    (voice ? "" : `<section class="card"><h2>동료 스킬</h2><div class="row" id="pzSkills" style="margin-top:12px">${PZ_SKILLS.map(([k, t]) => `<label class="f" style="width:92px"><span>${t}</span><input type="number" min="0" max="10" step="1" data-pzskill="${k}" value="${z.skills?.[k] ?? ""}" aria-label="${t} 레벨"></label>`).join("")}</div>
      <div class="row" style="margin-top:12px">${Object.entries(PZ_PRESETS).map(([k, [t]]) => `<button type="button" class="btn small ghost" data-act="pzPreset" data-k="${k}">${t}</button>`).join("")}
        <button type="button" class="btn small primary" data-act="pzSkills" data-pzhelp disabled>스킬을 게임에 적용</button></div>
      <p class="hint" style="margin:10px 0 0">0~10 · 지금 세계의 동료에게 바로 적용되고 낮출 수도 있어요.</p></section>`);
}
function generalLink() { return ""; }
// ---------- what each model does, and the voices (parts of "AI 모델") ----------
function modelRoles() {
  const conns = S.config.llm.connections, sl = S.config.llm.slots, mc = S.config.game.mode === "minecraft";
  const mainId = sl.banter || conns[0]?.id || "", workId = sl.worker || mainId, noWorker = !sl.worker && !String(sl.workerModel || "").trim();
  return `
    <div class="group-h">어떤 모델이 무엇을 할지</div>
    <div class="group">
      ${lrowSlot(symIc(IC_MAIN), "대화 (메인)", mc ? "대화 · 계획 · 판단" : "대화 · 화면 분석 기본값", "banter", "첫 번째 연결")}
      ${lrowSlot(symIc(IC_WORK), "간단한 일 (보조)", mc ? "짧은 반응 · 작업 이어가기 · 실패 복구" : "화면 분석용으로 선택 가능", "worker", "메인과 같은 연결")}
      ${lrowIn("보조 모델 이름 (선택)", "config.llm.slots.workerModel", { sub: "같은 연결에서 더 싼 모델만 바꿔 쓸 때", placeholder: "연결의 모델 그대로" })}
      ${lrowSlot(symIc(IC_SUM), "기억 정리 (요약)", "세션이 끝날 때 요약 쓰기 (세션당 1번)", "summary", "메인과 같은 연결")}
      ${lrowSlot(symIc(IC_EYE), "화면 읽기 (이미지 인식)", "공유 화면과 스크린샷을 글로 읽어 메인에 전달", "vision", "따로 두지 않음")}
      ${mc ? lrowSlot(symIc(IC_WORK), "건축 설계", "부탁한 작품과 큰 작품을 설계해요. 그림을 볼 수 있는 똑똑한 모델이 좋아요", "builder", "메인과 같은 연결") : ""}
    </div>
    ${!mc ? `<p class="group-f">${sl.vision ? "이미지 인식 모델이 화면을 읽고, 대사는 메인 모델이 말해요. 말할 때만 메인을 한 번 더 불러요." : "화면 분석은 화면 분석 설정에서 고른 모델로만 요청해요. 이미지 입력을 지원하는 모델을 골라 주세요."}</p>` : noWorker ? `<p class="group-f warn-text">지금은 보조 일도 메인 모델이 해요. 보조에 싼 모델을 두면 비용이 크게 줄어요.</p>` : `<p class="group-f">내 채팅에는 메인과 메인 예비만 답해요. 피격이나 경기 소감은 보조가 캐릭터 설정을 읽고 말해요.</p>`}
    <div class="group-h">채팅 번역</div>
    <div class="group">
      ${lrowSlot(symIc(IC_TR), "번역할 모델", "친구들과 심들의 말을 한국어로 옮겨요. 싸고 빠른 모델이면 충분해요", "translate", "보조와 같은 연결")}
      <label class="lrow flat">${rowText("자동 번역", "끄면 말마다 있는 '번역'을 눌러 원하는 말만 번역해요")}<input type="checkbox" data-trauto ${trAuto() ? "checked" : ""}></label>
    </div>
    <p class="group-f">번역은 내 화면에만 보여요. 친구들의 대화와 기억에는 원문만 남아요.</p>
    <div class="group-h">실패하면 다시 물어볼 곳</div>
    <div class="group">
      ${lrowSlot(symIc(IC_BACK), "메인 예비", "시간 초과 · 빈 답 · 서버 오류 · 한도 초과 때", "banterBackup", "없음")}
      ${lrowSlot(symIc(IC_BACK), "메인 예비 2", "예비도 실패하면", "banterBackup2", "없음")}
      ${mc ? lrowSlot(symIc(IC_BACK), "보조 예비", "", "workerBackup", "없음 (메인 모델로 한 번 더)") : ""}
    </div>
    <div class="group-f" style="display:flex;flex-direction:column;gap:6px">
      ${chainHtml("메인", [mainId, sl.banterBackup, sl.banterBackup2], "")}
      ${mc ? chainHtml("보조", [workId, sl.workerBackup], sl.workerBackup ? "" : "메인") : ""}
      <span>한도가 찬 연결은 기다리지 않고 건너뛰어요. 다른 서비스나 다른 모델을 예비로 두면 좋아요.</span>
    </div>`;
}
function voiceRows() {
  const tts = S.config.tts, flat = (html) => html.replace('class="lrow"', 'class="lrow flat"');
  return `
    <div class="group-h">목소리</div>
    <div class="group">
      ${swRow("목소리 사용", "끄면 글자로만 대화해요", "config.tts.enabled")}
      ${flat(lrowSel("", "기본 음성 연결", "", "config.tts.defaultProvider", [["", "첫 번째 연결"], ...[...tts.providers].sort((a, b) => natCmp(a.name || a.type, b.name || b.type)).map((p) => [p.id, p.name || p.type])]))}
      ${flat(lrowSel("", "소리 나는 곳", tts.output === "pc" ? "게임이 전체화면이어도 들려요" : "", "config.tts.output", [["browser", "허브 화면 (브라우저)"], ["pc", "PC 스피커 (허브 프로그램)"]], 'data-rerender="1"'))}
      ${flat(lrowSel("", "크기 (모든 캐릭터)", "", "config.tts.volume", [100, 90, 80, 70, 60, 50, 40, 30, 20, 10].map((v) => [String(v), `${v}%`]), 'data-kind="num"'))}
    </div>
    ${tts.output === "pc" ? `<p class="group-f">${S.platform === "win32" ? "허브 프로그램이 윈도우 미디어 플레이어로 직접 틀어요. '브라우저 음성' 연결만은 계속 허브 화면에서 나와요." : "PC 스피커 재생은 윈도우에서만 돼요 - 여기서는 브라우저로 나와요."} <button class="btn small plain" data-act="pcSoundTest">▶ PC 스피커 시험</button></p>` : ""}`;
}

// ---------- 마리나라 · 실리태번 ----------
function renderApps(root = main) {
  root.innerHTML = pageHead("채팅 앱 연결", "마리나라, 실리태번과 기억을 주고받는 방식이에요. 받기와 보내기 버튼은 기억과 기록에 있어요.", '<button type="button" class="btn" data-act="memGo" data-k="link">기억 주고받기</button>') + '<div id="linkBox" data-part="set"></div>';
}

// ---------- 테마 ----------
const LOOK_KEYS = ["theme", "accent", "tone", "size", "contrast"];
const lookNow = () => ({ theme: themePref(), accent: lookPref("accent"), tone: lookPref("tone"), size: lookPref("size"), contrast: lookPref("contrast") });
const shownTheme = (t) => t === "system" ? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark") : t;
/** The colours of every look are rules on <html>. The same rules, once more for a box inside the page: the preview is always true to them. */
function lookRules() {
  if ($("#lookRules")) return;
  const out = [];
  for (const sheet of document.styleSheets) {
    let rules = []; try { rules = sheet.cssRules; } catch { continue; }
    for (const r of rules) {
      if (!r.selectorText || !/^(:root|html)/.test(r.selectorText) || !r.style?.cssText.includes("--")) continue;
      const own = r.selectorText.split(",").map((s) => s.trim()).filter((s) => /^html(\[[^\]]*\])*$/.test(s)).map((s) => s.replace(/^html/, ".lookbox"));
      if (own.length) out.push(`${own.join(",")}{${r.style.cssText}}`);
    }
  }
  const el = document.createElement("style"); el.id = "lookRules"; el.textContent = out.join("\n"); document.head.append(el);
}
const lookData = (l) => `data-theme="${shownTheme(l.theme)}" data-accent="${l.accent}" data-tone="${l.tone}" data-contrast="${l.contrast}" style="${accentStyle(l.accent, shownTheme(l.theme))}"`;
/** A small hub. */
function lookMini(small = false) {
  const names = S.characters.filter((c) => c.enabled !== false).slice(0, 2), a = names[0], b = names[1] || names[0];
  const face = (c, n) => c ? charFace(c, n) : `<div class="av" style="width:${n}px;height:${n}px"></div>`;
  if (small) return '<span class="lk-side"><i class="on"></i><i></i><i></i></span><span class="lk-main"><i class="a"></i><i class="b"></i><i class="c"></i></span>';
  return `<div class="lk-side"><b>Companion Hub</b><i class="on">${ICON.play}플레이</i><i>${ICON.chars}캐릭터</i><i>${ICON.memory}기억과 기록</i><i>${ICON.set}게임 설정</i></div>
    <div class="lk-main"><div class="lk-head"><strong>${esc(S.config.world)}</strong><span class="lk-btn">세션 시작</span></div>
      <div class="lk-line">${face(a, 30)}<p><small>${esc(a?.name || "친구")}</small>오늘은 어디부터 가 볼까? 나 준비 다 했어.</p></div>
      <div class="lk-line me"><p>잠깐만, 물 좀 떠 올게</p></div>
      <div class="lk-line">${face(b, 30)}<p><small>${esc(b?.name || "친구")}</small>천천히 와. 기다릴게.</p></div>
      <div class="lk-set"><span>조용할 때 먼저 말 걸기<small>대화가 끊기면 친구가 말을 꺼내요</small></span><em></em></div></div>`;
}
const lookWord = (k, v) => k === "accent" ? v === "own" ? "직접 고른 색" : ACCENTS.find((x) => x[0] === v)?.[2] : "";
function renderLooks(root = main) {
  lookRules();
  const now = lookNow(), changed = LOOK_KEYS.some((k) => now[k] !== (k === "theme" ? "system" : LOOK_DEF[k]));
  const pick = (k, v, cls, body, title) => `<button type="button" class="${cls} ${now[k] === v ? "on" : ""}" ${k === "theme" ? `data-theme-set="${v}"` : `data-look="${k}" data-val="${v}"`} role="radio" aria-checked="${now[k] === v}" ${title ? `title="${title}" aria-label="${title}"` : ""}>${body}</button>`;
  const mini = (l) => `<span class="lookbox lk-mini" ${lookData({ ...now, ...l })}>${lookMini(true)}</span>`;
  root.innerHTML = pageHead("테마", "고르면 바로 바뀌어요. 이 브라우저에만 적용돼요.", `<button type="button" class="btn" data-act="lookReset" ${changed ? "" : "disabled"}>기본으로 되돌리기</button>`) + `
    <div class="look-page">
      <section class="look-view" aria-label="미리보기"><div class="look-cap"><b>미리보기</b><span>지금 모습이에요</span></div><div class="lookbox lk-big" id="lookPreview" aria-hidden="true"><div class="lk-in">${lookMini()}</div></div></section>
      <div class="look-opts">
        <section class="card"><h2>밝기</h2><div class="lk-themes" role="radiogroup" aria-label="밝기">
          ${pick("theme", "light", "lk-card", `${mini({ theme: "light" })}<b>라이트</b>`)}${pick("theme", "dark", "lk-card", `${mini({ theme: "dark" })}<b>다크</b>`)}
          ${pick("theme", "system", "lk-card", `<span class="lk-half">${mini({ theme: "light" })}${mini({ theme: "dark" })}</span><b>시스템 따라가기</b>`)}</div></section>
        <section class="card"><h2>강조색 <span class="count">${esc(lookWord("accent", now.accent) || "")}</span></h2><div class="lk-dots" role="radiogroup" aria-label="강조색">${ACCENTS.map(([k, c, t]) => pick("accent", k, "lk-dot", `<i style="background:${c}"></i>`, t)).join("")}${ownColor() ? pick("accent", "own", "lk-dot", `<i style="background:${ownColor()}"></i>`, "직접 고른 색") : ""}</div>
          <div class="lk-own"><label><input type="color" id="ownColor" value="${ownColor() || ACCENTS.find((x) => x[0] === now.accent)?.[1] || ACCENTS[0][1]}"><span>원하는 색 고르기</span></label><input type="text" id="ownHex" maxlength="7" spellcheck="false" autocomplete="off" placeholder="#ff6b9f" aria-label="색 코드" value="${ownColor()}"></div>
          <p class="hint">너무 밝거나 어두운 색은 글자가 읽히도록 허브가 조금 맞춰요.</p></section>
        <section class="card"><h2>배경</h2><div class="lk-tones" role="radiogroup" aria-label="배경">${TONES.map(([k, , , t]) => pick("tone", k, "lk-card", `${mini({ tone: k })}<b>${t}</b>`)).join("")}</div></section>
        <section class="card"><h2>글자</h2><div class="lk-text">
          <div><span>크기</span><div class="seg" role="radiogroup" aria-label="글자 크기">${pick("size", "small", "", "작게")}${pick("size", "normal", "", "보통")}${pick("size", "large", "", "크게")}</div></div>
          <div><span>대비</span><div class="seg" role="radiogroup" aria-label="글자 대비">${pick("contrast", "normal", "", "기본")}${pick("contrast", "high", "", "선명하게")}</div></div></div></section>
      </div>
    </div>`;
  if (root === main) drawLook();
}
function drawLook() {
  const box = $("#lookPreview");
  if (!box) return;
  const l = lookNow();
  Object.assign(box.dataset, { theme: shownTheme(l.theme), accent: l.accent, tone: l.tone, contrast: l.contrast });
  box.style.cssText = accentStyle(l.accent, shownTheme(l.theme));
}
/** The own colour: the whole hub follows while the player still moves through the colours. */
function setOwnColor(hex) { try { localStorage.setItem("hub-color", hex.toLowerCase()); localStorage.setItem("hub-accent", "own"); } catch {} applyTheme(); drawLook(); }
document.addEventListener("input", (e) => {
  if (e.target.id === "ownColor") { setOwnColor(e.target.value); $("#ownHex").value = e.target.value; }
  else if (e.target.id === "ownHex") { const m = /^#?([0-9a-f]{6})$/i.exec(e.target.value.trim()); if (m) { setOwnColor("#" + m[1]); $("#ownColor").value = "#" + m[1].toLowerCase(); } }
});
document.addEventListener("change", (e) => {
  if (e.target.id === "ownHex" && e.target.value.trim() && !/^#?[0-9a-f]{6}$/i.test(e.target.value.trim())) toast("색 코드는 #ff6b9f처럼 여섯 자리로 적어 주세요.", "error");
  if (["ownColor", "ownHex"].includes(e.target.id) && tab === "looks") render();
});
matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => { if (tab === "looks") render(); });

// ---------- windows of the play screen ----------
let winKey = "";   // the window that is open; its inner boxes keep their ids, so live updates reach them
const WINDOWS = {
  people: { title: "누가 어떤 심을 맡을지", body: () => '<div id="simsPeople"></div>' },
  simStory: { title: "친구들의 이야기", body: () => '<div id="simsStoryRows"></div>' },
  bet: { title: "내기", body: () => '<div id="simsBetRows"></div>' },
  notebook: { title: "이야기 노트", body: () => storyPanel.html() },
  life: { title: "각자 하는 일과 장소", body: () => `<details class="goals in-win" id="lifeBox" open>${lifeHtml()}</details>` },
  help: { title: "게임 채팅 명령어", body: () => `<details class="goals in-win" id="helpBox" open>${helpHtml()}</details>` },
  facts: { title: "꼭 기억할 사실", body: () => `<details class="goals in-win" id="factsBox" open>${factsHtml()}</details>` },
};
function openWindow(key) {
  const w = WINDOWS[key];
  if (!w) return;
  sheet(w.title, w.body(), "", true, "닫기"); winKey = key;
  simsPanel.draw(); if (key === "notebook") storyPanel.sync();
}
/** One friend: how they take part in this game. */
function mateSheet(id) {
  const i = S.characters.findIndex((c) => c.id === id), c = S.characters[i], mode = S.config.game.mode;
  if (!c) return;
  const more = mode === "sims" ? `<div id="simsPeople" data-only="${esc(id)}"></div>`
    : mode === "zomboid" ? `<div class="f"><span>참여 방식</span>${pzRolePicker(c)}<small class="help">${S.status.active ? "몸을 바꾸려면 세션을 종료하세요." : "몸은 한 명만 가질 수 있어요. 목소리로는 여러 명이 함께해요."}</small></div>`
    : mode === "minecraft" ? `<div class="group">${swRow("게임 안에 몸으로 등장", "끄면 채팅으로 함께해요", `characters.${i}.embodied`)}</div>${c.embodied ? field("역할", `characters.${i}.mode`, { options: [["", `게임 설정 따르기 (${MODE_LABEL[S.config.game.minecraft.companionMode] || "도우미"})`], ["helper", "도우미 · 시키는 일 먼저"], ["friend", "친구 · 자기 프로젝트도 함"], ["free", "자유 · 자기 캐릭터대로"]] }) : ""}` : "";
  sheet(c.name, `<div class="row nowrap" style="gap:14px">${charFace(c, 56)}<div class="grow count">${charRole(c)}</div></div>${more}
    ${mode === "zomboid" ? "" : `<div class="group">${swRow("대화에 참여", "끄면 이 세이브에서 쉬어요", `characters.${i}.enabled`)}</div>`}`,
    `<button type="button" class="btn" data-act="mateMore" data-id="${esc(id)}">캐릭터 설정 열기</button>`, false, "닫기");
  winKey = "mate:" + id;
  simsPanel.draw();
}
/** A redraw of the page also redraws the open window, never under the user's hand. */
function redrawWindow() {
  const modal = $("#modal");
  if (!winKey) return;
  if (modal.hidden || !$(".sheet", modal)) { winKey = ""; return; }
  if (!winKey.startsWith("mate:")) return;
  if (!modal.contains(document.activeElement) || !/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName) || document.activeElement.type === "checkbox") mateSheet(winKey.slice(5));
}
/** What opens in a window: one line each, with a word on what is inside. */
function opensHtml() {
  const mode = S.config.game.mode, st = S.status, sims = st.sims, l = S.life || {}, q = st.quests, rows = [];
  const add = (key, title, sub = "", act = "openWin") => rows.push(`<button type="button" data-act="${act}" data-k="${key}"><span>${title}</span>${sub ? `<small>${sub}</small>` : ""}<i class="l-chev"></i></button>`);
  if (mode === "sims" && st.active && sims?.online && sims.story) { const n = S.characters.filter((c) => sims.bodies[c.id] && !sims.neighbors?.[c.id]).length; if (n) add("simStory", "친구들의 이야기", `${n}명`); }
  if (mode === "zomboid" || mode === "general" && st.tale?.on) add("notebook", "이야기 노트");
  if (mode === "minecraft" && q?.total > 0) add("quest", "퀘스트", `${q.done}/${q.total} 완료${q.unclaimed?.length ? ` · 안 받은 보상 ${q.unclaimed.length}` : ""}`, "questShow");
  if (lifeShown()) add("life", "각자 하는 일과 장소", (l.places || []).length ? `장소 ${l.places.length}곳` : "");
  if (mode === "minecraft" && S.presets.chatHelp) add("help", "게임 채팅 명령어");
  add("facts", "꼭 기억할 사실", S.facts?.length ? `${S.facts.length}개` : "");
  return rows.join("");
}
/** One press each, right under the friends. */
function quickHtml() {
  const mode = S.config.game.mode, sims = S.status.sims;
  const b = (text, attrs) => `<button type="button" class="btn small" ${attrs}>${text}</button>`;
  if (mode === "zomboid") return zomboidPanel();
  if (mode === "sims") return S.status.active && sims?.online ? `<div class="rail-t">바로 하기</div><div class="quick">${b("심 바꿔 맡기", 'data-act="openWin" data-k="people"')}${sims.bet ? b(sims.bet.now ? "내기 보기" : "내기 시작", 'data-act="openWin" data-k="bet"') : ""}</div>` : "";
  if (mode === "general") return `<div class="rail-t">바로 하기</div><div class="quick">${S.status.film?.on ? b("보는 영화 바꾸기", 'data-film-act="change"') : b("보는 게임 바꾸기", 'data-watch="settings"')}</div>`;
  return "";
}
/** Only when something has to be done before the game can be played together. */
function stripHtml() {
  const mode = S.config.game.mode, need = scriptNeed();
  if (mode === "minecraft") return patchNotice() + (need ? `<div class="strip need"><span class="grow"><b>게임 연결 스크립트 · ${esc(need.text)}</b><small>${esc(need.title.split(" · ").slice(1).join(" · "))}</small></span><button type="button" class="btn small primary" data-act="goTab" data-tab="game">게임 연결 열기</button></div>` : "");
  if (mode === "general" && S.status.tale?.link) return `<div class="strip need" id="taleStrip" hidden><span class="grow"><b>${esc(S.status.tale.link === "bg3" ? "발더스 게이트 3" : "디스코 엘리시움")} 연결 모드</b><small>넣으면 대사와 선택지를 게임에서 바로 받아요. 게임을 끈 상태에서 누르세요.</small></span><span class="tale-mod" data-link="${esc(S.status.tale.link)}" data-need="1"></span></div>`;
  if (mode === "sims") return '<div class="strip need row" id="simsMod" hidden></div>';
  return "";
}

// ==================== the menu
function navGroups() {
  return [
    ["", [["play", "플레이"], ["chars", "캐릭터"], ["memory", "기억과 기록"]]],
    ["연결 관리", [["game", "게임 연결"], ["conn", "AI 모델"], ["apps", "채팅 앱 연결"]]],
    ["설정", [["set", setTitle("set")], ["hub", setTitle("hub")], ["prompt", "AI 지시문 (프롬프트)"]]],
  ];
}
function themePref() { try { return localStorage.getItem("hub-theme") || "system"; } catch { return "system"; } }
// v0.57.0: accent colour, background tone, text size and contrast (this browser only)
const LOOK_DEF = { accent: "leaf", tone: "plain", size: "normal", contrast: "normal", color: "" };
function lookPref(k) { try { return localStorage.getItem(`hub-${k}`) || LOOK_DEF[k]; } catch { return LOOK_DEF[k]; } }
// ---------- v0.128.0: accent colours. One colour gives three: for fills, for the words on a fill, and for words on the page ----------
const hexLin = (h) => [1, 3, 5].map((i) => { const v = parseInt(h.slice(i, i + 2), 16) / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; });
const linHex = (l) => "#" + l.map((v) => { v = Math.max(0, Math.min(1, v)); return Math.round((v <= .0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - .055) * 255).toString(16).padStart(2, "0"); }).join("");
const lumOf = (h) => { const [r, g, b] = hexLin(h); return .2126 * r + .7152 * g + .0722 * b; };
const contrastOf = (a, b) => { const [x, y] = [lumOf(a), lumOf(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
function toLch(hex) {   // OKLCH: the same hue stays the same hue when it gets lighter or darker
  const [r, g, b] = hexLin(hex), c = Math.cbrt, l = c(.4122214708 * r + .5363325363 * g + .0514459929 * b), m = c(.2119034982 * r + .6806995451 * g + .1073969566 * b), s = c(.0883024619 * r + .2817188376 * g + .6299787005 * b);
  const A = 1.9779984951 * l - 2.428592205 * m + .4505937099 * s, B = .0259040371 * l + .7827717662 * m - .808675766 * s;
  return [.2104542553 * l + .793617785 * m - .0040720468 * s, Math.hypot(A, B), Math.atan2(B, A)];
}
function fromLch(L, C, h) {
  for (; ; C -= .004) {   // less colourful until a screen can show it
    const A = Math.max(0, C) * Math.cos(h), B = Math.max(0, C) * Math.sin(h), l = (L + .3963377774 * A + .2158037573 * B) ** 3, m = (L - .1055613458 * A - .0638541728 * B) ** 3, s = (L - .0894841775 * A - 1.291485548 * B) ** 3;
    const rgb = [4.0767416621 * l - 3.3077115913 * m + .2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s, -.0041960863 * l - .7034186147 * m + 1.707614701 * s];
    if (C <= 0 || rgb.every((v) => v > -.002 && v < 1.002)) return linHex(rgb);
  }
}
const INK_DARK = "#0b120e";
/** {accent: words and lines, fill: buttons, ink: words on a button, mix: towards what a button moves under the pointer} */
function accentVars(hex, theme) {
  const light = theme === "light", page = light ? "#ffffff" : "#212a25", [L, C, h] = toLch(hex);
  const turn = light && h > .7 && h < 2 ? 1.2 : 0;   // yellow and orange go towards red when they get darker: only darker, they would be brown
  const move = (need) => { let l = L, out = hex; while (contrastOf(out, page) < need && (light ? l > 0 : l < 1)) { l += light ? -.01 : .01; out = fromLch(l, C, h - Math.max(0, L - l) * turn); } return out; };
  const fill = move(1.8), white = contrastOf(fill, "#ffffff") >= 4.5;
  return { accent: move(light ? 5.2 : 5.6), fill, ink: white ? "#ffffff" : contrastOf(fill, INK_DARK) >= 4.5 ? INK_DARK : "#000000", mix: white ? "#000000" : "#ffffff" };
}
const ACCENTS = [["leaf", "#0f8656", "나뭇잎 (기본)"], ["blue", "#1f6df5", "파랑"], ["indigo", "#5a4ff3", "남색"], ["purple", "#9a35ee", "보라"], ["pink", "#e01e6c", "분홍"], ["red", "#dc2a2f", "빨강"], ["orange", "#ff8a1f", "주황"], ["green", "#5cc83c", "초록"], ["teal", "#14bfd2", "청록"], ["graphite", "#55565c", "흑연"]];
/** The player's own colour ("#rrggbb"), or "" */
const ownColor = () => /^#[0-9a-f]{6}$/.test(lookPref("color")) ? lookPref("color") : "";
const ACCENT_VARS = { accent: "--accent", fill: "--accent-fill", ink: "--accent-ink", mix: "--accent-mix" };
const accentStyle = (accent, theme) => accent === "own" && ownColor() ? Object.entries(accentVars(ownColor(), theme)).map(([k, v]) => `${ACCENT_VARS[k]}:${v}`).join(";") : "";
const TONES = [["plain", "#f3f5f3", "#19201c", "기본"], ["warm", "#f4f0e8", "#1f1b17", "따뜻한"], ["cool", "#edf1f6", "#151c2a", "푸른"], ["mint", "#e8f2ed", "#13201a", "민트"]];
function applyTheme() {
  const t = themePref(), d = document.documentElement;
  d.dataset.theme = t === "system" ? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark") : t;
  for (const k of ["accent", "tone", "size", "contrast"]) d.dataset[k] = lookPref(k);
  d.style.cssText = accentStyle(lookPref("accent"), d.dataset.theme);   // index.html sets the same before the first picture
  try { if (ownColor()) localStorage.setItem("hub-ownvars", JSON.stringify({ light: accentStyle("own", "light"), dark: accentStyle("own", "dark") })); else localStorage.removeItem("hub-ownvars"); } catch {}
}
function renderNav() {
  const side = $("#side");
  if (!side) return;
  const saveText = $("#saveState")?.textContent || "";
  const mode = S.config.game.mode, pref = themePref();
  const live = S.status?.active;
  side.innerHTML = `
    <div class="brand"><span class="logo" aria-hidden="true">${LOGO}</span><div class="brand-txt"><b>Companion Hub</b><small>${live ? `<span class="live"></span>세션 진행 중` : "컴패니언 허브"}</small></div></div>
    <div class="place">
      <div class="save-pick">
        <select id="savePick" aria-label="세이브 고르기" title="세이브${live ? " · 바꾸면 지금 세션을 마무리하고(기억 저장) 새 세이브로 다시 시작해요" : ""}">${(S.saves || []).filter((x) => x.game === mode).map((x) => `<option ${x.name === S.config.world ? "selected" : ""}>${esc(x.name)}</option>`).join("") || `<option>${esc(S.config.world)}</option>`}</select>
        <details class="menu"><summary class="ib" id="saveMenu" title="세이브 관리" aria-label="세이브 관리">${ic(IC_MORE)}</summary><div class="menu-b">
          <button data-act="saveNew">새 세이브 만들기</button><button data-act="saveRename">이름 바꾸기</button><button class="danger" data-act="saveDelete">이 세이브 삭제</button></div></details>
      </div>
    </div>
    <button class="search-btn" data-act="settingsSearch" aria-label="설정 검색" title="설정 검색 (Ctrl K)">${ic('<circle cx="10.5" cy="10.5" r="6.5"/><path d="M16 16l5 5"/>')}<span>설정 검색 <small>Ctrl K</small></span></button>
    ${navGroups().map(([label, items]) => `<div class="nav-group">${label ? `<div class="nav-label">${esc(label)}</div>` : ""}${items.map(([id, name]) => { const need = pageNeed(id), on = id === (setOf(tab) || PAGE_PARENT[tab] || tab); return `<button class="tab ${on ? "on" : ""}" data-tab="${id}" ${on ? 'aria-current="page"' : ""} title="${esc(need ? `${name} · ${need.title}` : name)}" aria-label="${esc(name)}">${ICON[id] || ""}<span>${esc(name)}</span>${need ? `<span class="nav-badge" data-testid="script-badge">${esc(need.text)}</span>` : ""}</button>`; }).join("")}</div>`).join("")}
    <div class="side-foot">
      <div class="theme-switch" role="radiogroup" aria-label="화면 테마">
        ${[["light", "sun", "라이트"], ["dark", "moon", "다크"], ["system", "auto", "시스템 따라가기"]].map(([k, i, t]) => `<button data-theme-set="${k}" class="${pref === k ? "on" : ""}" role="radio" aria-checked="${pref === k}" title="${t}">${ICON[i]}</button>`).join("")}
      </div>
      <div class="save-state" id="saveState">${esc(saveText)}</div>
    </div>`;
  renderSetNav();
}
async function setGame(mode) {
  if (!mode || S.config.game.mode === mode) return;
  if (await saveAct({ action: "game", game: mode })) toast(`${GAME_SHORT[mode] || mode} · '${S.config.world}' 세이브로 바꿨어요.`, "ok");
}
try { matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => { if (themePref() === "system") applyTheme(); }); } catch {}

/** Where the keyboard is, so a redraw can put it back (a switch flipped with the keyboard used to lose its place). */
function focusSpot() {
  const el = document.activeElement;
  if (!el || el === document.body || el.closest("dialog")) return null;
  const d = el.dataset, attrs = Object.keys(d).slice(0, 5).map((k) => `[data-${k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())}="${CSS.escape(d[k])}"]`).join("");
  const sel = el.id ? "#" + CSS.escape(el.id) : attrs ? el.tagName.toLowerCase() + attrs : "";
  let caret = null; try { caret = el.selectionStart; } catch {}
  return sel && { sel, caret };
}
function refocus(spot) {
  if (!spot || (document.activeElement && document.activeElement !== document.body)) return;
  const el = document.querySelector(spot.sel);
  if (!el) return;
  el.focus({ preventScroll: true });
  if (spot.caret != null) try { el.setSelectionRange(spot.caret, spot.caret); } catch {}
}
let lastTab = "";
function render() {
  if (tab === "me") tab = "persona";
  if (setOf(tab)) { if (!setIds().includes(tab)) tab = filmOn() ? "film" : "rules"; lastSet[setOf(tab)] = tab; }   // another game has other pages
  const spot = focusSpot();
  filmShown = filmOn(); renderNav();
  if (tab !== "chars") renderCharPanel();
  main.className = tab === "play" ? "is-play" : `is-page${tab !== lastTab ? " enter" : ""}`;
  lastTab = tab;
  drawWorldBar();
  ({ play: renderPlay, chars: renderChars, persona: renderPersona, world: renderWorld, memory: renderMemory, prompt: renderPrompt, conn: renderConn, setup: renderSetup, looks: renderLooks, apps: renderApps, game: renderGame, ...setRenders(), log: () => renderLog().catch((e) => toast(e.message, "error")) })[tab]();
  watchPanel.sync();
  storyPanel.sync();
  linkPanel.sync();
  simsPanel.sync();
  filmPanel.draw(); updateZomboid(); redrawWindow();
  refocus(spot);
  showHit();
}
matchMedia("(max-width: 1080px)").addEventListener("change", () => { railOver = false; if (S && tab === "play") render(); });

// ---------- live updates ----------
let scriptCheck = 0;
async function refreshScripts(afterAction = false) {
  if (S.config.game.mode !== "minecraft") return;
  const request = ++scriptCheck, instance = S.bridge?.chat?.instance;
  const r = await api("GET", "/api/bridge-status");
  if (request !== scriptCheck || instance !== S.bridge?.chat?.instance || S.config.game.mode !== "minecraft") return;
  const before = JSON.stringify([scriptNeed(), lists.scriptUpdates || [], lists.patchUpdates || [], instance]);
  S.bridge = { ...S.bridge, chat:r.chat };
  lists.scriptUpdates = r.others || [];
  lists.patchUpdates = r.patches || [];
  const changed = before !== JSON.stringify([scriptNeed(), lists.scriptUpdates, lists.patchUpdates, r.chat.instance]);
  if (!changed && !afterAction) return;
  lists.setup = null;
  if (changed && !afterAction) lists.instances = null;
  renderNav();
  if ($("#scriptAlert")) $("#scriptAlert").innerHTML = stripHtml();
  if (!afterAction && tab === "game" && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "")) render();
}
function connect() {
  const pollScripts = () => refreshScripts().catch(() => {});
  pollScripts();
  setInterval(pollScripts, 15000);
  const es = new EventSource("/api/events");
  api("POST", "/api/sound", { on: soundOn }).catch(() => {});   // v0.47.0: the PC speaker output follows this page's sound button
  es.addEventListener("status", (e) => {
    const was = S.status.active;
    S.status = JSON.parse(e.data);
    drawWorldBar();
    watchPanel.checkSession();
    updateZomboid();
    simsPanel.changed();
    if (was !== S.status.active && tab === "chars" && S.config.game.mode === "zomboid") return render();
    if (was !== S.status.active) renderNav();   // the save picker is locked while a session runs
    if (tab === "cost" && $("#statusRow")) $("#statusRow").innerHTML = statusHtml();
    if (tab !== "play") return;
    if (was !== S.status.active) return render();
    drawPlayLive();
    const typing = $("#typing"); if (typing) typing.hidden = !S.status.busy;
  });
  es.addEventListener("entry", (e) => appendEntry(JSON.parse(e.data)));
  es.addEventListener("translation", (e) => { const t = JSON.parse(e.data); trGot(t.sessionId, t.lines); });   // v0.145.0
  es.addEventListener("eventUpdate", (e) => {
    const { sessionId, entry } = JSON.parse(e.data);
    if (sessionId !== S.current?.id) return;
    const index = S.current.entries.findIndex(x => x.n === entry.n);
    if (index < 0) return;
    S.current.entries[index] = entry;
    const feed = tab === "play" && $("#feed");
    const row = feed && $(`.e.event[data-n="${entry.n}"]`, feed);
    if (!row) return;
    const near = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
    row.outerHTML = entryHtml(entry, sessionId);
    if (near) feed.scrollTop = feed.scrollHeight;
  });
  // v0.47.3: the hub changed the save (the Minecraft world belongs to another save, or a question was answered)
  es.addEventListener("saves", async () => {
    try { const st = await api("GET", "/api/state"); const status = S.status; S = st; S.status = st.status || status; lists.memory = null; logView = null; lists.instances = null; lists.modSettings = null; refreshScripts().catch(() => {}); renderNav(); if (!main.contains(document.activeElement) || tab === "play") render(); } catch {}
  });
  es.addEventListener("audio", (e) => {
    const a = JSON.parse(e.data);
    const entry = S.current?.entries.find((x) => x.n === a.n);
    if (entry) entry.audio = a.url.split("/").pop();
    const rowEl = tab === "play" && $(`#feed .e[data-n="${a.n}"]`);
    if (rowEl && !$(".play-btn", rowEl)) $(".txt", rowEl).insertAdjacentHTML("afterend", `<button class="play-btn" data-play="${esc(a.url)}" title="다시 듣기" aria-label="다시 듣기">▶</button>`);
    if (a.live && soundOn) enqueue({ src: a.url, vol: a.vol, own: a.own });
  });
  es.addEventListener("say", (e) => {
    const a = JSON.parse(e.data);
    if (a.live && soundOn) enqueue({ text: a.text, voice: a.voice, rate: a.rate, pitch: a.pitch, vol: a.vol, own: a.own });
  });
  es.addEventListener("memory", (e) => {
    const {world,id}=JSON.parse(e.data);
    if (world && world!==S.config.world) return;
    if (digestBatch?.world===world && digestBatch.ids.delete(id)) {
      const btn=$("#batchBtn");
      if (btn) btn.textContent="요약 중 · 남은 세션 "+digestBatch.ids.size+"개";
      return;
    }
    loadMemory();
    if (tab==="log" && logView && !digestBatch && !logView.selected.size && !textDirty()) { logView=null; render(); }
  });
  es.addEventListener("watchLook", () => watchPanel.look());
  es.addEventListener("watchQuestion", e => watchPanel.question(JSON.parse(e.data)));
  es.addEventListener("story", () => storyPanel.changed());
  es.addEventListener("memlink", () => linkPanel.changed());
  es.addEventListener("cast", (e) => {   // v0.112: the friends of one game were put on or off
    const now = JSON.parse(e.data); for (const c of S.characters) if (c.id in now) c.enabled = now[c.id];
    if (tab === "play" || tab === "chars" && !main.contains(document.activeElement)) render();
  });
  es.addEventListener("convo", (e) => window.convoPanel?.changed(JSON.parse(e.data)));   // v0.106
  es.addEventListener("life", (e) => { S.life = JSON.parse(e.data).life; const box = $("#lifeBox"); if (box && !box.contains(document.activeElement)) box.innerHTML = lifeHtml(); if (tab === "play") drawPlayLive(); });
  es.addEventListener("facts", (e) => { S.facts = JSON.parse(e.data).facts; const box = $("#factsBox"); if (box && !box.contains(document.activeElement)) box.innerHTML = factsHtml(); if (tab === "play") drawPlayLive(); });
  es.addEventListener("goals", (e) => { S.goals = JSON.parse(e.data).goals; const box = $("#goalsBox"); if (box && !box.contains(document.activeElement)) box.innerHTML = goalsHtml(); });
  es.addEventListener("notice", (e) => {
    const n = JSON.parse(e.data);
    notices = [...notices.filter((x) => x.text !== n.text).slice(-1), n];
    const draw = () => { const box = $("#notices"); if (tab === "play" && box) box.innerHTML = notices.map((x) => `<div class="notice ${x.level}">${esc(x.text)}</div>`).join(""); };
    const box = $("#notices");
    if (tab === "play" && box) draw();
    else toast(n.text, n.level === "error" ? "error" : "");
    // v0.44: a warning / info leaves by itself after 20 s (it took a row of the chat box for good)
    if (n.level !== "error") setTimeout(() => { if (notices.includes(n)) { notices = notices.filter((x) => x !== n); draw(); } }, 20_000);
  });
}

(async () => {
  try { S = await api("GET", "/api/state"); }
  catch (e) { main.innerHTML = `<div class="card">허브에 연결하지 못했어요: ${esc(e.message)}</div>`; return; }
  render();
  connect();
  if (!S.config.setup?.done) wizOpen(0);   // v0.56.0: the first-run guide (a hub already set up before v0.56 counts as done)
})();
