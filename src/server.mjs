// HTTP server: web UI, hub API, live updates (SSE), plus two compatibility surfaces for game mods:
//   /v1/chat/completions (OpenAI format) and the small Player2-style set PlayerEngine 1.0 calls.
import { keepRanges, RANGES } from "./ranges.mjs";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { maskSecrets, restoreSecrets, withDefaults, DEFAULT_CONFIG, newId } from "./store.mjs";
import { extractJson, chat, PRESETS, REASONING_LEVELS, diagnoseConnection, clearAuthRests } from "./llm.mjs";
import { DEFAULT_ACTING, DEFAULT_CONTEXT, DEFAULT_SECTIONS, GAME_MODES, normalizeSections } from "./director.mjs";
import { spawn } from "node:child_process";
import { listModels } from "./llm.mjs";
import { listVoices } from "./tts.mjs";
import { CHAT_HELP } from "./modbrain.mjs";
import { speak, TTS_PRESETS } from "./tts.mjs";
import { archiveProject, resumeProject } from "./life.mjs";
import { recall, sceneLine, setPromises, hideScene, editScene, hashText, cleanArcs, cleanPeople } from "./memory.mjs";
import { linkView, linkAction } from "./memlink.mjs";
import { shortenDigests, longOnes } from "./shorten.mjs";
import { appView, installTavern, marinaraAction, tavernAction } from "./applink.mjs";
import { ConvoLink } from "./convolink.mjs";
import { findLogs } from "./minecraft-log.mjs";
import { gameDirs, gameInfo, REQUIRED } from "./launchers.mjs";
import { COST_LEVELS } from "./costlevels.mjs";
import { Engine } from "./engine.mjs";
import { ModBrain } from "./modbrain.mjs";
import { readModSettings, writeModSettings, syncCommandFallback } from "./bridge.mjs";
import { WATCH_PRESETS } from "./watch-presets.mjs";
import { EXTENSION_ORIGIN } from "./film.mjs";
import { inspectPack, rememberPack, applyPack, companionPlan, installCompanions, packInstallPlan, applyPackInstall } from "./pack-setup.mjs";
import { testChimeWav } from "./pcaudio.mjs";
import { Catalog } from "./catalog.mjs";
import { instanceMods, listKits, createPatchCheck, applyKit, gameRunningIn, PACK_PROFILES, servercoreFix } from "./modjar.mjs";
import { recipeNotes, addRecipeNotes, readQuests, questGoals } from "./modpack.mjs";
import { barksOf, saveBarks, setBarkAudio, suggestMessages, parseSuggestions, barkDir } from "./barks.mjs";
import { chatStatus, installChat, removeChat, modStatus, linkMod, unlinkMod, pseudoEmbedding, silentWavBase64 } from "./bridge.mjs";

const HUB_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const EXT_DIR = path.join(PUBLIC, "..", "browser-extension");
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".flac": "audio/flac", ".m4a": "audio/mp4" };

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

function readBody(req, limit = 5 << 20) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on("data", (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, "요청이 너무 커요.")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new HttpError(400, "JSON 형식이 아니에요.")); }
    });
    req.on("error", reject);
  });
}

function normalizeCharacter(c, old) {
  return {
    id: c.id || old?.id || newId("ch"),
    name: String(c.name || old?.name || "이름 없음").trim().slice(0, 60),
    aliases: String(c.aliases ?? old?.aliases ?? "").slice(0, 200),
    barksPrompt: (c.barksPrompt ?? old?.barksPrompt) !== false,              // v0.29: ready-made voice lines in the prompt
    sheet: String(c.sheet ?? old?.sheet ?? ""),
    play: String(c.play ?? old?.play ?? "").slice(0, 6000),                  // v0.90.0: how this person plays and talks, next to any sheet
    enabled: c.enabled !== false,
    embodied: Boolean(c.embodied),
    matchPlay: (c.matchPlay ?? old?.matchPlay) !== false,
    matchStyle: ["steady","bold","careful","nimble"].includes(c.matchStyle ?? old?.matchStyle) ? (c.matchStyle ?? old?.matchStyle) : "",
    voice: { provider: String(c.voice?.provider || ""), voice: String(c.voice?.voice || "") },
    mode: ["helper", "friend", "free"].includes(c.mode) ? c.mode : "",     // per-character role (v0.14; was dropped on save before v0.17)
    skin: String(old?.skin || ""),                                            // skin version; set only by the skin routes (v0.17)
    ...altsOf(c, old),
  };
}

/** Several descriptions per character (v0.18): alts [{id, name, sheet}], altId = the one in use; `sheet` is always its text. */
function altsOf(c, old) {
  const src = Array.isArray(c.alts) ? c.alts : Array.isArray(old?.alts) ? old.alts : [];
  const alts = src.slice(0, 30).map((a, i) => ({ id: String(a?.id || `alt_${i}`).slice(0, 40), name: String(a?.name || "이름 없음").slice(0, 40), sheet: String(a?.sheet || "").slice(0, 60_000) }));
  if (!alts.length) return { alts: [], altId: "" };
  const active = alts.find((a) => a.id === String(c.altId ?? old?.altId ?? "")) || alts[0];
  active.sheet = String(c.sheet ?? old?.sheet ?? active.sheet);
  return { alts, altId: active.id };
}

/** A Minecraft skin: PNG, 64x64 (or the old 64x32). Returns the checked buffer or throws. */
function checkSkin(buf) {
  if (!buf || buf.length < 60 || buf.readUInt32BE(0) !== 0x89504e47) throw new HttpError(400, "PNG 그림이 아니에요. 마인크래프트 스킨 PNG(64×64)를 골라 주세요.");
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
  if (w !== 64 || (h !== 64 && h !== 32)) throw new HttpError(400, `스킨 크기가 ${w}×${h}예요. 마인크래프트 스킨은 64×64(또는 옛 64×32) PNG예요.`);
  if (buf.length > 512 << 10) throw new HttpError(400, "스킨 파일이 너무 커요.");
  return buf;
}
async function fetchSkin(src) {
  const text = String(src || "").trim();
  const urls = /^https?:\/\//i.test(text) ? [text]
    : /^[A-Za-z0-9_]{3,16}$/.test(text) ? [`https://mc-heads.net/skin/${text}`, `https://minotar.net/skin/${text}`]
    : null;
  if (!urls) throw new HttpError(400, "PNG 주소(https://…) 또는 마인크래프트 닉네임을 적어 주세요.");
  let last = "";
  for (const url of urls) {
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15_000);
      const r = await fetch(url, { signal: ctl.signal, redirect: "follow" }).finally(() => clearTimeout(t));
      if (!r.ok) { last = `${url}: HTTP ${r.status}`; continue; }
      return checkSkin(Buffer.from(await r.arrayBuffer()));
    } catch (e) { last = e instanceof HttpError ? e.message : `${url}: ${e.message}`; }
  }
  throw new HttpError(400, "스킨을 받아오지 못했어요: " + last);
}

export function createHub(store) {
  const clients = new Set();
  let engine = null;
  const emit = (type, payload) => {
    if (type === "notice" && payload?.level !== "info" && !payload?.logged) engine?.log(payload.level || "notice", payload.text);
    const frame = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of clients) res.write(frame);
  };
  engine = new Engine(store, emit);
  const modBrain = new ModBrain(engine, store);
  engine.modBrain = modBrain;
  const convo = new ConvoLink(store, engine, emit);   // v0.106: the game card in a Marinara conversation
  // v0.47.3: the resource map follows a renamed save and goes with a deleted one
  store.onRename = (from, to) => { modBrain.res?.renameWorld?.(from, to); if (engine.session?.world === from) engine.session.world = to; };
  store.onDelete = (name) => modBrain.res?.dropWorld?.(name);
  let port = store.config.port, listening = false, linkTimer = null;
  const modStats = { requests: 0, last: "", lastAt: 0, unknown: [] };
  const applyModLink = () => {
    // v0.94.3: a hub object that never listened (a test's) has no link of its own to write or take away
    if (!listening) return modStatus(port);
    try { return store.config.game.minecraft.modBridge && store.config.game.mode === "minecraft" ? linkMod(port) : unlinkMod(port); }
    catch (e) { return { ...modStatus(port), error: e.message }; }
  };
  // v0.94.3: the port file can vanish while the game runs (12-22 21:42, a test run removed it). The mod then talks to
  // player2.game instead of the hub and every companion goes silent. Look every 3 s, put it back, free the mod's login.
  const freeModLogin = () => { try { if (engine.stateRaw && engine.instanceDir()) engine.pushOp({ op: "modAuth" }); } catch {} };
  const watchModLink = () => {
    const mc = store.config.game.minecraft;
    if (!mc.modBridge || store.config.game.mode !== "minecraft") return;
    const st = modStatus(port);
    if (!st.available || st.linked || st.other) return;
    if (!applyModLink().linked) return;
    engine.log("hub", "the mod's link file was gone -> written again");
    freeModLogin();
  };
  // Both the game mode and the Minecraft link preference can change with a save.
  store.onUseSave = applyModLink;
  const stale=b=>b.world!==undefined && b.world!==store.config.world;
  const conflict=res=>json(res,409,{error:"세이브나 기억이 바뀌었어요. 최신 내용을 확인하고 다시 시도해 주세요."});
  const coreVersion=mem=>hashText(JSON.stringify(mem.core));
  const memoryView = () => {
    const mem = store.memory();
    const sessions=mem.scenes.filter(s=>s.kind==="session");
    const scrapbook=store.config.game.mode==="sims" ? mem.scenes.filter(s=>s.kind==="simsMemory")
      .sort((a,b)=>Number(b.ticks)-Number(a.ticks) || b.at-a.at)
      .map(({id,sim,simId,family,title,description,nature})=>({id,sim,simId,family,title,description,nature})) : undefined;
    return {world:store.config.world, worldMemory:store.worldMemory(), core:mem.core, coreVersion:coreVersion(mem),
      promiseHistory:(mem.promiseHistory || []).slice(-40).reverse(), pending:modBrain.moments.social.promises(),
      scrapbook, sceneCount:mem.scenes.length-(scrapbook?.length || 0), scenes:mem.scenes.filter(s=>s.kind!=="session" && s.kind!=="simsMemory").slice(-40).reverse(),
      today:engine.today(), arcInfo:mem.arcInfo || null, unkeyed:engine.unkeyedCount(), keying:Boolean(engine.keyJob), recalled:engine.recalled.recent(store.config.world), sessionCount:sessions.length, sessions:sessions.slice(-20).reverse()};
  };
  const catalogInfo = () => { try { const c = Catalog.forInstance(engine.instanceDir()); let r = 0; for (const v of c.recipes.values()) r += v.length; return { loaded: c.loaded, items: c.items.size, recipes: r, korean: c.korean }; } catch { return { loaded: false }; } };
  // v0.47.3: game instances and the hub's mod fixes (patches/<id>)
  const kitRoot = path.join(HUB_ROOT, "patches");
  // v0.56.0: every launcher's game folders (CurseForge, vanilla, Prism, Modrinth, ATLauncher, GDLauncher, added by hand)
  const games = () => {
    const mc = store.config.game.minecraft;
    const out = gameDirs(mc.instancesRoot, mc.extraGameDirs);
    const cur = engine.instanceDir();
    if (cur && !out.some((g) => path.resolve(g.dir) === path.resolve(cur))) out.push({ launcher: "custom", name: path.basename(cur), dir: cur, home: cur });
    return out;
  };
  const instanceDirs = () => games().map((g) => g.dir);
  const instanceByName = (name) => (games().find((g) => g.name === String(name || "")) || {}).dir || "";
  const checkPatches = createPatchCheck();
  const instancesView = () => {
    const kits = listKits(kitRoot), cur = engine.instanceDir();
    return {
      kits: kits.map((k) => ({ id: k.id, title: k.title, about: k.about, mod: k.mod, version: k.version })),
      profiles: Object.values(PACK_PROFILES).map((p) => ({ id: p.id, name: p.name })),
      instances: games().map(game => {
        const { dir: d, name } = game;
        const mods = instanceMods(d), chat = chatStatus(d);
        const companionInstall = companionPlan(game), patches = checkPatches(d, mods, kits);
        const setup = packInstallPlan(game, mods, chat, companionInstall, patches);
        return { name, companionInstall, setup, current: Boolean(cur) && path.resolve(d) === path.resolve(cur), running: gameRunningIn(d), mods: { p2n: mods.p2n, pe: mods.pe, kubejs: mods.kubejs, architectury: mods.architectury, bodyMod: mods.bodyMod, snowRealMagic: !!mods.snowRealMagic, servercore: !!mods.servercore }, profile: mods.profile || "", rules: String(store.config.game.minecraft.packRules?.[path.basename(d)] ?? "auto"), script: { hasKubeJS: chat.hasKubeJS, installed: chat.installed, current: chat.current }, ...patches };
      }),
    };
  };
  const bridge = () => ({ chat: chatStatus(engine.instanceDir()), catalog: catalogInfo(), mod: { ...modStatus(port), on: Boolean(store.config.game.minecraft.modBridge), stats: modStats, brain: modBrain.stats, embodied: store.characters.filter((c) => c.enabled !== false && c.embodied).map((c) => c.name), vibes: modBrain.vibeMap?.() || {} } });

  const json = (res, status, body) => {
    const data = JSON.stringify(body);
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(data);
  };

  const state = () => ({
    config: maskSecrets(store.config),
    characters: store.characters,
    worldMemory: store.worldMemory(),
    worldLore: store.worldLore(),
    barks: store.barks,
    goals: store.goals(),
    facts: store.facts(),
    life: store.life(),
    worlds: Object.keys(store.worlds).filter(name => store.isMinecraft(name)),
    saves: store.saves(),
    worldInfo: store.worldInfoSets(),
    activeWorldInfo: store.activeWorldInfo(),
    status: engine.status(),
    current: engine.session ? { id: engine.session.id, entries: engine.session.entries.slice(-200), translated: engine.translate.lines(engine.session.id) } : null,
    presets: { llm: PRESETS, tts: TTS_PRESETS, reasoning: REASONING_LEVELS, acting: DEFAULT_ACTING, context: DEFAULT_CONTEXT, sections: DEFAULT_SECTIONS, gameModes: GAME_MODES, chatHelp: CHAT_HELP, costLevels: COST_LEVELS, ranges: RANGES },
    platform: process.platform,
    bridge: bridge(),
    logs: findLogs(store.config.game.minecraft.instancesRoot, store.config.game.minecraft.extraGameDirs).slice(0, 12),
  });

  const sendFile = (res, file, extraHeaders = {}) => {
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end("not found"); }
      res.writeHead(200, { "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream", ...extraHeaders });
      res.end(data);
    });
  };

  async function route(req, res, url) {
    const p = url.pathname;
    const m = req.method;

    // ----- pages and files -----
    if (m === "GET" && (p === "/" || p === "/index.html")) return sendFile(res, path.join(PUBLIC, "index.html"), { "Cache-Control": "no-store" });
    if (m === "GET" && /^\/(app\.js|watch\.js|story\.js|memlink\.js|convolink\.js|sims\.js|film\.js|style\.css)$/.test(p)) return sendFile(res, path.join(PUBLIC, p.slice(1)), { "Cache-Control": "no-store" });
    const audio = /^\/audio\/([\w-]{1,40})\/([\w.-]{1,40})$/.exec(p);
    if (m === "GET" && audio && !audio[2].includes("..")) return sendFile(res, path.join(store.dir, "audio", audio[1], audio[2]), { "Cache-Control": "private, max-age=86400" });

    // ----- live updates -----
    if (m === "GET" && p === "/api/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive" });
      res.write(`event: status\ndata: ${JSON.stringify(engine.status())}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
      req.on("close", () => { clearInterval(ping); clients.delete(res); });
      return;
    }

    // ----- state and settings -----
    if (m === "GET" && p === "/api/state") return json(res, 200, state());
    // v0.96.0: the Zomboid story notebook; v0.98.0: the Minecraft chronicle
    if (p === "/api/story" && (m === "GET" || m === "POST")) {
      if (!["zomboid", "minecraft", "general"].includes(store.config.game.mode)) throw new HttpError(409, "이 게임에서는 이야기 노트를 쓸 수 없어요.");
      if (m === "POST") { const b = await readBody(req, 16384); try { engine.story.edit(b); } catch (e) { throw new HttpError(400, e.message); } }
      return json(res, 200, engine.story.view());
    }
    if (p === "/api/watch/live" && m === "POST") {
      const b=await readBody(req,1024);
      engine.watch.heartbeat(b.sessionId,b.live);
      return json(res,200,{ok:true});
    }
    if (p === "/api/watch" && ["GET","PUT","POST"].includes(m)) {
      const watch = engine.watch;
      const body = m === "GET" ? null : await readBody(req, 10 << 20);
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      try {
        if (m === "PUT") { watch.configure(body); emit("facts", { facts: store.facts() }); }
        const result = m === "POST" ? await watch.analyze(body, controller.signal) : {};
        if (!res.destroyed) return json(res, 200, { ...watch.view(), ...result });
      } catch (e) {
        if (!res.destroyed) throw new HttpError(400, e.message);
      }
      return;
    }
    // v0.35.2: the menu badge polls this (is the game script installed / current / running in the game?)
    if (m === "GET" && p === "/api/bridge-status") {
      const chat = chatStatus(engine.instanceDir());
      const packs = games(), kits = listKits(kitRoot);
      const patches = [];
      for (const { dir, name } of packs) {
        const current = !!chat.instance && path.resolve(dir) === path.resolve(chat.instance);
        const { recommended, optional } = checkPatches(dir, instanceMods(dir), kits);
        if (recommended.length || optional.length) patches.push({ name, current, running: gameRunningIn(dir), recommended, optional });
      }
      const others = packs.filter(g => !chat.instance || path.resolve(g.dir) !== path.resolve(chat.instance))
        .map(g => ({name:g.name, script:chatStatus(g.dir)}))
        .filter(g => g.script.hasKubeJS && g.script.installed && !g.script.current)
        .map(g => g.name);
      return json(res, 200, { chat, others, patches });
    }
    if (m === "PUT" && p === "/api/config") {
      clearAuthRests();   // v0.47.1: a key may have been fixed
      const body = await readBody(req);
      const merged = withDefaults(restoreSecrets(body, store.config), DEFAULT_CONFIG);
      merged.port = store.config.port;
      // v0.20: the save and the game are changed only through /api/saves (a stale page must not switch them back)
      merged.world = store.config.world; merged.game.mode = store.config.game.mode; merged.lastSave = store.config.lastSave || {}; merged.translate = store.config.translate;   // v0.145.0: translate only through /api/translate, the browser's side panel changes it too
      merged.prompt.sections = normalizeSections(merged.prompt.sections, merged.director);
      keepRanges(merged);   // v0.128.0
      for (const list of [merged.llm.connections, merged.tts.providers]) for (const item of list) if (!item.id) item.id = newId("c");
      const logWas = String(store.config.game.minecraft.logPath || "").trim(), rootWas = store.config.game.minecraft.instancesRoot;
      store.config = merged;
      store.saveConfig();
      store.syncPersona();
      applyModLink();
      // v0.47.4: another game to read -> the session (and everything per game: script card, cfg, catalog) follows it
      if (String(merged.game.minecraft.logPath || "").trim() !== logWas || merged.game.minecraft.instancesRoot !== rootWas) { try { engine.readGameChanged(); } catch (e) { engine.log("hub", `read game change: ${e.message}`); } }
      engine.writeCfg();
      return json(res, 200, state());
    }
    // ----- long-term memory (scenes, relationship cards) -----
    if (m === "GET" && p === "/api/memory") return json(res, 200, memoryView());
    if (m === "PUT" && p === "/api/memory") {
      const body = await readBody(req), mem = store.memory();
      if (stale(body) || (body.coreVersion!==undefined && body.coreVersion!==coreVersion(mem))) return conflict(res);
      if (body.close) {
        const {text,status}=body.close;
        if (!["kept","cancelled"].includes(status) || !mem.core.promises.includes(text)) return conflict(res);
        setPromises(mem,mem.core.promises.filter(s=>s!==text),{source:status});
      } else if (body.core && typeof body.core === "object") {
        const c = body.core;
        if (c.relations && typeof c.relations === "object") mem.core.relations = Object.fromEntries(Object.entries(c.relations).map(([k, v]) => [String(k).trim(), String(v || "").trim().slice(0, 500)]).filter(([k, v]) => k && v));
        if (Array.isArray(c.promises)) setPromises(mem,c.promises);
        if (Array.isArray(c.arcs) || c.people) {
          if (Array.isArray(c.arcs)) mem.core.arcs = cleanArcs(c.arcs);
          if (c.people) mem.core.people = cleanPeople(c.people);
          mem.arcInfo = {...mem.arcInfo, manual:true};
        }
      }
      if (body.scene && !editScene(mem,body.scene)) return conflict(res);
      if (body.deleteScene) hideScene(mem,body.deleteScene);
      if (body.stillTrue) for (const s of mem.scenes) if (s.id===body.stillTrue) { delete s.past; delete s.pastBy; }   // v0.91.0
      mem.edits=(mem.edits||0)+1;
      store.saveMemory();
      return json(res, 200, memoryView());
    }
    if (m === "POST" && p === "/api/memory/arcs") {   // v0.90.0: write the big picture again now
      const body = await readBody(req);
      if (stale(body)) return conflict(res);
      const done = await engine.refreshArcs(store.config.world,{force:true});
      return json(res, 200, {...memoryView(), skipped:Boolean(done.skipped)});
    }
    if (m === "POST" && p === "/api/memory/keys") {   // v0.126.0: search words for the old scenes of every save
      if (stale(await readBody(req))) return conflict(res);
      return json(res, 200, await engine.keyOldScenes());
    }
    if (m === "POST" && p === "/api/memory/today") {   // v0.94.0: decide everybody's day again
      const body = await readBody(req);
      if (stale(body)) return conflict(res);
      await engine.makeToday({force:true});
      return json(res, 200, memoryView());
    }
    if (m === "POST" && p === "/api/memory/search") {
      const body = await readBody(req);
      if (stale(body)) return conflict(res);
      const found = recall(store.memory(), { query: String(body.query || ""), k: 8, minScore: 0.3, who: body.who || null });
      return json(res, 200, { scenes: found.map((x) => ({ ...x, line: sceneLine(x) })) });
    }
    if (m === "POST" && p === "/api/life/loan") {
      const {world,op,moved}=await readBody(req);
      if (world!==store.config.world || !modBrain.moments.social.confirmLoan(op,moved))
        return json(res,409,{error:"이미 처리했거나 아직 응답 대기 중이에요. 1분 후 기록을 확인해 주세요."});
      return json(res,200,{life:store.life()});
    }
    if (m==="POST" && p==="/api/memory/cancel") {
      const {world,key,until}=await readBody(req);
      const social=modBrain.moments.social, rec=social.waits.get(key);
      if (world!==store.config.world || !rec?.promise || rec.promise.until!==until) return conflict(res);
      delete rec.promise;
      if (!rec.resume) social.waits.delete(key);
      return json(res,200,memoryView());
    }
    if (m==="POST" && p==="/api/life/project") {
      const {world,key,op,index,expected}=await readBody(req), life=store.life();
      if (world!==store.config.world || !Object.hasOwn(life.projects,key)) return conflict(res);
      const current=life.projects[key];
      const same=x=>!!x && JSON.stringify(x)===JSON.stringify(expected);
      if (op==="resume") {
        if (!Number.isInteger(index) || !same(life.projectHistory?.[key]?.[index]) || !resumeProject(life,key,index)) return conflict(res);
      } else {
        if (!current?.text || !same(current)) return conflict(res);
        if (op==="step" && Number.isInteger(index) && current.parts?.[index]) current.parts[index].done=!current.parts[index].done;
        else if (op==="finished" || op==="paused") {
          archiveProject(life,key,op);
          const waits=modBrain.moments.social.waits, rec=waits.get(key);
          if (rec?.resume?.project===current.text) { delete rec.resume; if (!rec.promise) waits.delete(key); }
        } else return conflict(res);
      }
      store.saveLife(); emit("life",{life});
      return json(res,200,{life});
    }
    if (m === "PUT" && p === "/api/life") {
      const body=await readBody(req);
      if (stale(body)) return conflict(res);
      const life = store.setLife(body);
      emit("life", { life });
      return json(res, 200, { life });
    }
    // v0.31: chests at the base - a name from the player, forget one, look again now
    if (m === "POST" && p === "/api/chests/label") {
      const body = await readBody(req);
      const life = store.life(), c = life.chests[String(body.key || "")];
      if (!c) return json(res, 404, { error: "그 상자를 몰라요." });
      c.label = String(body.label || "").trim().slice(0, 40);
      store.saveLife(); emit("life", { life });
      return json(res, 200, { life });
    }
    if (m === "POST" && p === "/api/chests/forget") {
      const body = await readBody(req);
      const life = store.life();
      delete life.chests[String(body.key || "")];
      store.saveLife(); emit("life", { life });
      return json(res, 200, { life });
    }
    if (m === "POST" && p === "/api/chests/scan") {
      const id = engine.pushOp({ op: "chestScan" });
      return json(res, 200, { ok: Boolean(id) });
    }
    if (m === "PUT" && p === "/api/goals") {
      const body=await readBody(req);
      if (stale(body)) return conflict(res);
      const before = new Map(store.goals().map((g) => [g.text.toLowerCase(), g]));
      const want = [].concat(body.goals || []).map((g) => {
        const old = before.get(String(g?.text || "").trim().toLowerCase());
        return { ...g, keep: !g?.done && (g?.keep || (old?.done && !g?.done) || old?.keep) ? true : undefined };
      });
      const goals = store.setGoals(want);
      emit("goals", { goals });
      return json(res, 200, { goals });
    }
    // v0.102: the buttons of the SillyTavern extension (its page has another port, so the browser asks first)
    if (p === "/api/memlink/st") {
      if (req.headers.origin) { res.setHeader("Access-Control-Allow-Origin", req.headers.origin); res.setHeader("Vary", "Origin"); }
      if (m === "OPTIONS") { res.writeHead(204, { "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type" }); return res.end(); }
      if (m !== "POST") throw new HttpError(405, "지원하지 않는 요청이에요.");
      const body = await readBody(req);
      let done;
      try { done = tavernAction(store, body); } catch (e) { throw new HttpError(400, e.message); }
      emit("memlink", { world: store.config.world });
      engine.outsideGists();
      return json(res, 200, done);
    }
    if ((p === "/api/memlink/marinara" || p === "/api/memlink/install") && m === "POST") {
      const body = await readBody(req);
      if (stale(body)) return conflict(res);
      try {
        const done = p.endsWith("install") ? installTavern(store, HUB_ROOT, port, body.dir) : body.action === "who" ? (convo.identify(String(body.person || ""), String(body.hub || "")), {}) : await marinaraAction(store, body, {
          hubOf: (p) => convo.hubChar(p)?.name || "",
          send: (x) => convo.send(x),
          ai: async (messages) => { const r = await engine.chatSlot("summary", messages, { ...engine.limits(), temperature: 0.3, maxTokens: Number(store.config.director.summaryMaxTokens) || 3000, json: true }); engine.count(r, "summary", engine.session?.id ?? null); return r.text; },
        });
        if (body.action === "pull" && !body.alone) await convo.adopt().catch(() => {});   // v0.111: the other saves use this conversation too
        engine.outsideGists();
        return json(res, 200, { ...linkView(store), app: appView(store, HUB_ROOT, port), ...done });
      } catch (e) { if (body.action !== "chats") engine.log("hub", "memory link " + (body.action || "install") + ": " + e.message); throw new HttpError(400, e.message); }
    }
    // v0.106: a Marinara conversation and this session as one game
    if (p === "/api/convolink" && m === "GET") return json(res, 200, convo.view());
    if (p === "/api/convolink" && m === "POST") {
      const body = await readBody(req);
      try { return json(res, 200, await convo.action(body)); } catch (e) { throw new HttpError(400, e.message); }
    }
    // v0.101: memories from SillyTavern / Marinara and back, by copy and paste
    if (p === "/api/memlink" && (m === "GET" || m === "POST")) {
      if (m === "GET") return json(res, 200, { ...linkView(store), app: appView(store, HUB_ROOT, port) });
      const body = await readBody(req);
      if (stale(body)) return conflict(res);
      let done;
      try { done = linkAction(store, body); } catch (e) { throw new HttpError(400, e.message); }
      if (body.action !== "build") engine.outsideGists();
      return json(res, 200, body.action === "build" ? done : { ...done, app: appView(store, HUB_ROOT, port) });
    }
    // v0.100.0: the important facts of this save, edited by hand
    if (m === "PUT" && p === "/api/facts") {
      const body = await readBody(req);
      if (stale(body)) return conflict(res);
      const facts = store.setFacts(body.facts);
      emit("facts", { facts });
      return json(res, 200, { facts });
    }
    // v0.100.0: descriptions of streamed games: ready ones and the player's own
    if (p === "/api/watch/presets" && (m === "GET" || m === "PUT")) {
      if (m === "PUT") store.setOwnWatchPresets((await readBody(req)).own);
      return json(res, 200, { ready: WATCH_PRESETS, own: store.ownWatchPresets() });
    }
    // v0.27: modpack helpers (recipe notes as world info, quest book -> goals)
    if (m === "POST" && p === "/api/catalog/notes") {
      const { text } = await readBody(req);
      const cat = Catalog.forInstance(engine.instanceDir());
      const r = recipeNotes(cat, text, { machineHand: store.config.game.minecraft.machineHand !== false, user: store.config.userName || "the player" });
      const wi = r.entries.length ? addRecipeNotes(store, r.entries) : { worldInfo: store.worldInfoSets(), activeWorldInfo: store.activeWorldInfo() };
      return json(res, 200, { added: r.entries.map((e) => e.name.replace(/^제작법: /, "")), missing: r.missing, catalog: cat.loaded, ...wi });
    }
    if (m === "GET" && p === "/api/quests") {
      return json(res, 200, readQuests(engine.instanceDir(), Catalog.forInstance(engine.instanceDir())));
    }
    if (m === "POST" && p === "/api/quests/goals") {
      const { chapter } = await readBody(req);
      const q = readQuests(engine.instanceDir(), Catalog.forInstance(engine.instanceDir()));
      const have = new Set(store.goals().map((g) => g.text));
      const add = questGoals(q.chapters, chapter ?? "all").filter((t) => !have.has(t));
      const goals = store.setGoals([...store.goals(), ...add.map((text) => ({ text, done: false }))]);
      emit("goals", { goals });
      return json(res, 200, { goals, added: add.length, capped: store.goals().length >= 30 });
    }
    if (m === "PUT" && p === "/api/world-lore") {
      store.setWorldLore((await readBody(req)).text);
      return json(res, 200, { ok: true });
    }
    if (m === "PUT" && p === "/api/world-memory") {
      const body=await readBody(req);
      if (stale(body)) return conflict(res);
      store.setWorldMemory(body.text);
      const mem=store.memory(); mem.edits=(mem.edits||0)+1; store.saveMemory();
      return json(res, 200, { ok: true });
    }
    const skin = /^\/skins\/([\w-]{1,40})\.png$/.exec(p);
    if (m === "GET" && skin) return sendFile(res, path.join(store.dir, "skins", skin[1] + ".png"), { "Content-Type": "image/png", "Cache-Control": "no-cache" });
    const skinSet = /^\/api\/characters\/([\w-]{1,40})\/skin$/.exec(p);
    if (skinSet && (m === "POST" || m === "DELETE")) {
      const c = store.characters.find((x) => x.id === skinSet[1]);
      if (!c) throw new HttpError(404, "캐릭터를 찾지 못했어요.");
      const file = path.join(store.dir, "skins", c.id + ".png");
      if (m === "DELETE") { fs.rmSync(file, { force: true }); c.skin = ""; }
      else {
        const body = await readBody(req, 2 << 20);
        const buf = body.dataUrl ? checkSkin(Buffer.from(String(body.dataUrl).replace(/^data:[^,]*,/, ""), "base64")) : await fetchSkin(body.url);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, buf);
        c.skin = Date.now().toString(36);
      }
      store.saveCharacters();
      engine.writeCfg();
      return json(res, 200, { characters: store.characters, url: engine.skinUrl(c) });
    }
    if (m === "PUT" && p === "/api/characters") {
      const body = await readBody(req);
      const old = new Map(store.characters.map((c) => [c.id, c]));
      store.characters = (Array.isArray(body.characters) ? body.characters : []).slice(0, 30).map((c) => normalizeCharacter(c, old.get(c.id)));
      store.saveCharacters();
      // v0.47.3: a companion taken out of the cast (or its body switched off) loses its jobs / follow; the game script
      // gets the new cast at once; the log reader knows the new names
      for (const [id, was] of old) {
        const now = store.characters.find((c) => c.id === id);
        if (was.embodied && was.enabled !== false && (!now || now.enabled === false || !now.embodied) && modBrain.forgetChar(was.name)) engine.log("hub", `${was.name}: out of the cast -> its jobs / follow dropped`);
      }
      if (engine.tailOpts) engine.tailOpts.names = engine.activeCharacters().map((c) => c.name);
      try { engine.writeCfg(); } catch {}
      return json(res, 200, { characters: store.characters });
    }

    if (m === "GET" && p === "/api/prompt/preview") {
      const text = engine.systemPrompt();
      return json(res, 200, { text, chars: text.length, memory: engine.memoryParts() });
    }
    if (m === "PUT" && p === "/api/world-info") {
      const body = await readBody(req, 8 << 20);
      if (Array.isArray(body.sets)) store.setWorldInfoSets(body.sets);
      if (Array.isArray(body.active)) store.setActiveWorldInfo(body.active);
      return json(res, 200, { worldInfo: store.worldInfoSets(), activeWorldInfo: store.activeWorldInfo() });
    }
    if (m === "POST" && p === "/api/saves") {
      // v0.20: saves (each with its own goals, memory, places, lore, history); one game per save
      const { action, name, to, game, edition, kind, title, episode } = await readBody(req);
      const label = (g) => (GAME_MODES.find(([k]) => k === g) || [, g])[1].replace(/ \(.*\)$/, "");
      // v0.47.3: switching during a session is fine: the session ends (its memory is written into the save it
      // belonged to) and a new one starts in the new save (sessions start by themselves whenever the game runs)
      try {
        if (["switch", "rename", "delete"].includes(action) && (!store.isMinecraft(name) || !store.saveNames().includes(name))) throw new Error("마인크래프트 세이브를 골라 주세요.");
        if (action === "switch") { if (name !== store.config.world) engine.switchSaveByHand(() => store.useSave(name)); }
        else if (action === "create") { const nm = String(name || "").trim().slice(0, 60); if (!nm) throw new Error("세이브 이름을 적어 주세요."); if (store.saveNames().includes(nm)) throw new Error(`'${nm}' 세이브가 이미 있어요.`); engine.switchSaveByHand(() => store.createSave(nm, "minecraft", { bondFrom: store.config.world })); }
        else if (action === "kind") engine.film.turn(kind, title, episode);   // v0.148.0: streaming, a game or a film
        else if (action === "rename") store.renameSave(name, to);
        else if (action === "delete") store.deleteSave(name);
        else if (action === "game") { if (!GAME_MODES.some(([k]) => k === game)) throw new Error("모르는 게임이에요."); engine.switchSaveByHand(() => store.switchGame(game, label(game))); }
        else throw new Error("모르는 요청이에요.");
      } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, e.message); }
      engine.writeCfg?.();
      return json(res, 200, state());
    }
    // v0.47.3: which save a Minecraft world belongs to (the hub asked: status.worldAsk)
    if (m === "POST" && p === "/api/world-link") {
      const { action, name } = await readBody(req);
      try { engine.answerWorld(String(action || ""), String(name || "")); } catch (e) { throw new HttpError(400, e.message); }
      return json(res, 200, state());
    }
    // v0.47.3: every game instance: its mods (body mods, KubeJS), the hub's scripts, and the fixes the hub can put into its jars
    if (m === "GET" && p === "/api/instances") return json(res, 200, instancesView());
    if (m === "POST" && p === "/api/instances/prepare") {
      const { instance, token, scope } = await readBody(req);
      const matches = games().filter(g => g.name === instance);
      if (matches.length !== 1 || !["all", "patches"].includes(scope)) throw new HttpError(400, "대상 팩과 설치 항목을 확인해 주세요.");
      const game = matches[0];
      try {
        const done = await applyPackInstall(game, listKits(kitRoot), checkPatches, token, scope === "patches");
        if (done.includes("게임 연결 스크립트") && path.resolve(game.dir) === path.resolve(engine.instanceDir() || "")) engine.writeCfg();
        return json(res, 200, { done });
      } catch (err) { throw new HttpError(409, err.message); }
      finally { engine.bodyModAt = 0; }
    }
    if (m === "POST" && p === "/api/instances/companions") {
      const { instance, token } = await readBody(req);
      const matches = games().filter(g => g.name === instance);
      if (matches.length !== 1) throw new HttpError(404, "게임 폴더를 다시 확인해 주세요.");
      try {
        const installed = await installCompanions(matches[0], token);
        engine.bodyModAt = 0; // Recheck immediately even if this pack was just scanned.
        return json(res, 200, { installed });
      } catch (err) { throw new HttpError(409, err.message); }
    }
    if (m === "POST" && p === "/api/instances/maintenance") {
      const body = await readBody(req);
      const matches = games().filter(g => g.name === body.instance);
      if (matches.length !== 1) throw new HttpError(404, "게임 폴더를 다시 확인해 주세요.");
      const game = matches[0];
      try {
        if (body.mode === "inspect") return json(res,200,inspectPack(store,game,body.source));
        if (body.mode === "remember") {
          const key=rememberPack(store,game);
          return json(res,200,inspectPack(store,game,key));
        }
        if (body.mode === "apply") {
          const result=applyPack(store,game,body);
          engine.log("hub",game.name+" · "+body.actions.join(", ")+" · "+result.backup);
          if (body.actions.includes("scripts") && path.resolve(game.dir)===path.resolve(engine.instanceDir()||"")) engine.writeCfg();
          return json(res,200,result);
        }
      } catch (err) { throw new HttpError(409,err.message); }
      throw new HttpError(400,"지원하지 않는 작업이에요.");
    }
    // v0.56.0: the first-run guide / readiness page - every game folder with its versions and a compatibility checklist
    if (m === "GET" && p === "/api/setup") {
      const cur = engine.instanceDir();
      return json(res, 200, {
        games: games().map((g) => {
          const info = gameInfo(g, { script: chatStatus(g.dir) });
          return { ...info, companionInstall: companionPlan(g, info), log: path.join(g.dir, "logs", "latest.log"), current: Boolean(cur) && path.resolve(g.dir) === path.resolve(cur), running: gameRunningIn(g.dir) };
        })
          .sort((a, b) => Number(b.current) - Number(a.current) || b.lastPlayed - a.lastPlayed),
        required: REQUIRED, platform: process.platform, node: process.versions.node, port,
      });
    }
    if (m === "POST" && p === "/api/instances/kit") {
      const { instance, kit, revert } = await readBody(req);
      const dir = instanceByName(instance), k = listKits(kitRoot).find((x) => x.id === kit);
      if (!dir || !k) throw new HttpError(404, "그 게임이나 수정을 찾지 못했어요.");
      try { const r = applyKit(k, dir, { revert: Boolean(revert) }); engine.log("hub", `${path.basename(dir)}: fix "${k.id}" ${revert ? "taken out" : "put in"} (${r.state})`); }
      catch (e) { throw new HttpError(409, e.message); }
      return json(res, 200, instancesView());
    }
    // v0.50.2: ServerCore's activation range: leave the companions out of it
    if (m === "POST" && p === "/api/instances/servercore") {
      const { instance } = await readBody(req);
      const dir = instanceByName(instance);
      if (!dir) throw new HttpError(404, "그 게임을 찾지 못했어요.");
      try { if (servercoreFix(dir)) engine.log("hub", `${path.basename(dir)}: ServerCore - companions left out of the activation range (button)`); } catch (e) { throw new HttpError(409, e.message); }
      return json(res, 200, instancesView());
    }
    // v0.48.0: the pack rules for one pack: auto (detected) | off | a profile id
    if (m === "POST" && p === "/api/instances/rules") {
      const { instance, rules } = await readBody(req);
      const rdir = instanceByName(instance);
      if (!rdir) throw new HttpError(404, "그 게임을 찾지 못했어요.");
      const want = String(rules || "auto");
      if (want !== "auto" && want !== "off" && !PACK_PROFILES[want]) throw new HttpError(400, "모르는 팩 규칙이에요.");
      (store.config.game.minecraft.packRules ||= {})[path.basename(rdir)] = want;   // keyed by the game folder's name (what the engine reads)
      store.saveConfig();
      engine.packAt = 0;
      engine.log("hub", `${instance}: pack rules -> ${want}`);
      return json(res, 200, instancesView());
    }
    if (m === "POST" && p === "/api/instances/script") {
      const { instance } = await readBody(req);
      const dir = instanceByName(instance);
      if (!dir) throw new HttpError(404, "그 게임을 찾지 못했어요.");
      try { installChat(dir); } catch (e) { throw new HttpError(409, e.message); }
      if (path.resolve(dir) === path.resolve(engine.instanceDir() || "")) engine.writeCfg();
      return json(res, 200, instancesView());
    }
    if (m === "POST" && p === "/api/worlds/delete") {
      const { name } = await readBody(req);
      if (name === store.config.world) throw new HttpError(400, "지금 쓰는 월드는 지울 수 없어요. 다른 월드로 바꾼 뒤 지워 주세요.");
      delete store.worlds[name]; store.saveWorlds();
      if (name in store.loreByWorld) { delete store.loreByWorld[name]; store.write("world-lore.json", store.loreByWorld); }
      return json(res, 200, state());
    }
    if (m === "GET" && p === "/api/mod-settings") return json(res, 200, readModSettings(engine.instanceDir()));
    if (m === "PUT" && p === "/api/mod-settings") {
      const dir=engine.instanceDir(), values=(await readBody(req)).values || {};
      const saved=writeModSettings(dir,values);
      if (typeof values.ragFallbackToFullList==="boolean") syncCommandFallback(store,dir,values.ragFallbackToFullList);
      return json(res,200,saved);
    }
    if (m === "POST" && p === "/api/bridge/chat") {
      const { install, instance } = await readBody(req);
      const dir = engine.instanceDir();
      if (instance && instance !== dir) throw new HttpError(409, "읽을 게임이 바뀌었어요. 상태를 새로 확인해 주세요.");
      if (install) { installChat(dir); engine.writeCfg(); } else removeChat(dir);
      return json(res, 200, state());
    }
    // Open a folder in Windows Explorer (only the hub's own known folders).
    if (m === "POST" && p === "/api/open") {
      const { target, sessionId } = await readBody(req);
      const root = path.dirname(store.dir);
      const mc = store.config.game.minecraft;
      const log = String(mc.logPath || "").trim() || engine.gameStatus.file || findLogs(mc.instancesRoot, mc.extraGameDirs)[0]?.path || "";
      const targets = {
        hub: root,
        data: store.dir,
        instances: mc.instancesRoot,
        logs: log ? path.dirname(log) : "",
        game: log ? path.dirname(path.dirname(log)) : "",
        audio: sessionId && /^[\w-]{1,40}$/.test(sessionId) ? path.join(store.dir, "audio", sessionId) : path.join(store.dir, "audio"),
      };
      const dir = targets[target];
      if (!dir) throw new HttpError(400, "열 폴더를 찾지 못했어요.");
      if (!fs.existsSync(dir)) throw new HttpError(404, `폴더가 없어요: ${dir}`);
      if (process.platform !== "win32") throw new HttpError(400, `이 PC에서는 탐색기를 열 수 없어요. 경로: ${dir}`);
      spawn("explorer.exe", [dir], { detached: true, stdio: "ignore" }).unref();
      return json(res, 200, { ok: true, path: dir });
    }
    if (m === "POST" && p === "/api/llm/models") {
      const { id } = await readBody(req);
      return json(res, 200, { models: await listModels(store.config.llm.connections.find((c) => c.id === id)) });
    }
    if (m === "POST" && p === "/api/tts/voices") {
      const { providerId } = await readBody(req);
      return json(res, 200, { voices: await listVoices(store.config.tts.providers.find((x) => x.id === providerId), store.config) });
    }

    // ----- tests from the settings screens -----
    if (m === "POST" && p === "/api/llm/test") {
      const { id } = await readBody(req);
      const conn = store.config.llm.connections.find((c) => c.id === id);
      const started = Date.now();
      const r = await chat(conn, [{ role: "user", content: "Say hello in five words or fewer." }], { ...engine.limits(), quotaRest: false, maxTokens: Number(store.config.director.maxTokens) || 2000, temperature: 0.2 });
      return json(res, 200, { ok: true, text: r.text.trim().slice(0, 200), ms: Date.now() - started, usage: r.usage, retriedBigger: r.retriedBigger || 0, effortIgnored: r.effortIgnored });
    }
    // v0.25: the same connection asked in the hub's different request shapes (short / real size, JSON mode, 생각 정도),
    // to see which shape the provider refuses (argon: "429 Resource exhausted" in the hub, fine in SillyTavern).
    if (m === "POST" && p === "/api/llm/diagnose") {
      const { id } = await readBody(req);
      const conn = store.config.llm.connections.find((c) => c.id === id);
      if (!conn) return json(res, 404, { error: "연결을 찾지 못했어요." });
      return json(res, 200, { results: await diagnoseConnection(conn, engine.limits()) });
    }
    // ----- ready-made voice lines -----
    const barkFile = /^\/barks\/([\w-]{1,60})\/([\w.-]{1,80})$/.exec(p);
    if (m === "GET" && barkFile && !barkFile[2].includes("..")) return sendFile(res, path.join(barkDir(store, barkFile[1]), barkFile[2]), { "Cache-Control": "no-store" });
    const barkApi = /^\/api\/barks\/([\w-]{1,60})(?:\/(suggest|voice))?$/.exec(p);
    if (barkApi) {
      const character = store.characters.find((c) => c.id === barkApi[1]);
      if (!character) return json(res, 404, { error: "캐릭터를 찾지 못했어요." });
      const body = m === "GET" ? {} : await readBody(req);
      if (m === "PUT" && !barkApi[2]) return json(res, 200, { items: saveBarks(store, character.id, body.items) });
      if (m === "POST" && barkApi[2] === "suggest") {
        const count = Math.min(40, Math.max(5, Number(body.count) || 24));
        const have = barksOf(store, character.id).map((b) => b.text);
        const usageId=engine.session?.id ?? null;
        const r = await engine.chatSlot("digest", suggestMessages(character, store.config, have, count), { ...engine.limits(), temperature: 1, maxTokens: Math.max(4000, Number(store.config.director.maxTokens) || 0), json: true });
        engine.count(r,"summary",usageId);
        const fresh = parseSuggestions(extractJson(r.text), have);
        if (!fresh.length) return json(res, 502, { error: "모델이 대사 목록을 주지 않았어요. 다시 눌러 보세요." });
        return json(res, 200, { items: saveBarks(store, character.id, [...barksOf(store, character.id), ...fresh]), added: fresh.length });
      }
      if (m === "POST" && barkApi[2] === "voice") {
        const b = barksOf(store, character.id).find((x) => x.id === body.id);
        if (!b) return json(res, 404, { error: "그 대사를 찾지 못했어요." });
        const provider = engine.providerFor(character);
        if (!provider) return json(res, 400, { error: "먼저 '목소리 (TTS)'에서 음성 연결을 만들어 주세요." });
        const a = await speak(provider, { text: b.text, voice: character.voice?.voice }, store.config);
        engine.stats.ttsChars += b.text.length;
        setBarkAudio(store, character.id, b.id, a);
        return json(res, 200, { items: barksOf(store, character.id) });
      }
    }

    // v0.47.0: the sound button of the hub page also mutes / unmutes the PC speaker output
    if (m === "POST" && p === "/api/sound") {
      const body = await readBody(req);
      engine.soundMuted = body.on === false;
      if (engine.soundMuted) engine.pcAudio.stop();
      return json(res, 200, { ok: true, muted: engine.soundMuted, pc: engine.pcAudio.status(), out: engine.voiceOut() });
    }
    if (m === "POST" && p === "/api/sound/test") {
      const body = await readBody(req);
      const character = store.characters.find((c) => c.id === body.characterId) || null;
      const sid = engine.session?.id || "";
      const dir = sid ? path.join(store.dir, "audio", sid) : "";
      const last = dir && fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.(mp3|wav)$/i.test(f)).sort().pop() : "";
      let file = last ? path.join(dir, last) : "";
      if (!file) { try { const d = path.join(store.dir, "audio"); fs.mkdirSync(d, { recursive: true }); file = path.join(d, "test-chime.wav"); if (!fs.existsSync(file)) fs.writeFileSync(file, testChimeWav()); } catch { file = ""; } }
      const ok = file ? engine.pcAudio.play(file, engine.voiceVolume(character)) : false;
      return json(res, 200, { ok, file: last || "시험음", chime: !last, pc: engine.pcAudio.status() });
    }
    if (m === "POST" && p === "/api/tts/test") {
      const body = await readBody(req);
      const character = store.characters.find((c) => c.id === body.characterId);
      const provider = character ? engine.providerFor(character) : store.config.tts.providers.find((x) => x.id === body.providerId);
      const a = await speak(provider, { text: body.text || "안녕, 내 목소리 잘 들려?", voice: body.voice ?? character?.voice?.voice }, store.config);
      res.writeHead(200, { "Content-Type": a.mime, "Cache-Control": "no-store" });
      return res.end(a.buffer);
    }

    // ----- session -----
    if (m === "POST" && p === "/api/work-hold") {
      const body = await readBody(req);
      if (stale(body) || store.config.game.mode!=="minecraft" || body.sessionId!==(engine.session?.id || null)) return conflict(res);
      if (typeof body.pause!=="boolean") throw new HttpError(400,"작업 정지 여부를 확인해 주세요.");
      engine.setWorkHold(body.pause,String(body.name || "").trim());
      return json(res,200,engine.status());
    }
    if (m === "POST" && p === "/api/session/start") { engine.autoBlocked = false; engine.start(); engine.writeCfg(); return json(res, 200, state()); }
    if (m === "POST" && p === "/api/session/stop") { const id = engine.stop(); if (!engine.side) engine.autoBlocked = true; return json(res, 200, { ...state(), stopped: id }); }
    if (m === "POST" && p === "/api/free-time") { if (!engine.session) engine.start(); return json(res, 200, { ok: await engine.freeTimeCheck(true) }); }
    if (m === "POST" && p === "/api/look") {
      if (store.config.game.mode !== "minecraft") return json(res, 200, await engine.showOnce());
      if (!engine.session) engine.start();
      const url = await engine.takeShot(6000) || await engine.eyes.shot({ quiet: true });
      if (!url) return json(res, 200, { ok: false, reason: engine.eyes.why });
      // same as pressing F2: everyone is shown the picture and asked what they think
      if (engine.modCharacters().length) { engine.modImage = { at: Date.now(), url }; engine.pushModInbox("(Look at my screen - I am showing you what I see right now. What do you think?)"); }
      if (engine.directedCharacters().length) { engine.image = url; engine.pending.push(engine.add({ kind: "event", type: "screenshot", text: `${store.config.userName || "The player"} showed their screen.` })); engine.schedule(3); }
      return json(res, 200, { ok: true });
    }
    if (m === "POST" && p === "/api/late") { engine.late.now(String((await readBody(req)).id || "")); return json(res, 200, { status: engine.status() }); }   // v0.141.0
    if (m === "POST" && p === "/api/translate") {   // v0.145.0
      const b = await readBody(req, 4096);
      if (typeof b.auto === "boolean") { engine.translate.setAuto(b.auto); return json(res, 200, engine.translate.view()); }
      try { return json(res, 200, { text: await engine.translate.one(String(b.sessionId || ""), Number(b.n)) }); } catch (e) { throw new HttpError(400, e.message); }
    }
    if (m === "POST" && p === "/api/nudge") { engine.nudge(); return json(res, 200, { ok: true }); }
    if (m === "POST" && p === "/api/say") { engine.userSay((await readBody(req)).text, "hub"); return json(res, 200, { ok: true }); }
    if (m === "GET" && p === "/api/sessions") {
      // v0.20: the history of the current save only (?all=1 for every save)
      const all = engine.listSessions();
      return json(res, 200, { sessions: url.searchParams.get("all") ? all : all.filter(x=>x.world===store.config.world && store.ownsSession(x)), total: all.length, long: longOnes(engine) });
    }
    if (m === "POST" && p === "/api/sessions/shorten") {   // v0.110.1: the saved long summaries, and back again
      const done = await shortenDigests(engine, await readBody(req));
      return done ? json(res, 200, done) : conflict(res);
    }
    if (m==="POST" && p==="/api/sessions/digest-batch") {
      const {world,ids}=await readBody(req);
      if (world!==store.config.world || !Array.isArray(ids) || !ids.length) return conflict(res);
      const selected=[...new Set(ids)];
      const valid=new Set(engine.listSessions().filter(s=>s.world===world && store.ownsSession(s)).map(s=>s.id));
      if (!selected.every(id=>valid.has(id))) return conflict(res);
      const results=await Promise.all(selected.map(async id=>{
        try {
          const {calls,scenes,historical,dropped}=await engine.digest(id);
          return {id,calls,scenes,historical,error:dropped?"세션 삭제됨":""};
        } catch(e) { return {id,error:e.message}; }
      }));
      return json(res,200,{world,results});
    }
    const sess = /^\/api\/sessions\/([\w-]{1,40})(\/digest)?$/.exec(p);
    if (sess) {
      if (m === "GET" && !sess[2]) { const s = engine.readSession(sess[1]); return s ? json(res, 200, s) : json(res, 404, { error: "세션을 찾지 못했어요." }); }
      if (m === "POST" && sess[2]) return json(res, 200, await engine.digest(sess[1]));
      if (m === "PUT" && sess[2]) { const done = engine.editDigest(sess[1], await readBody(req)); return done ? json(res, 200, done) : conflict(res); }
      if (m === "DELETE" && !sess[2]) return json(res, 200, { ok: engine.deleteSession(sess[1]) });
    }

    // ----- game adapters (for mods; the Minecraft log reader is built in) -----
    if (m === "POST" && p === "/api/game/event") {
      const body = await readBody(req);
      engine.gameEvent({ type: body.type, text: body.text, who: body.who });
      return json(res, 200, { ok: true, session: Boolean(engine.session) });
    }

    // ----- OpenAI-compatible endpoint (point a mod's "custom endpoint" at http://127.0.0.1:<port>/v1) -----
    if (m === "GET" && p === "/v1/models") return json(res, 200, { object: "list", data: [{ id: "companion-hub", object: "model", owned_by: "hub" }] });
    if (m === "POST" && p === "/v1/chat/completions") {
      const body = await readBody(req);
      if (!Array.isArray(body.messages)) throw new HttpError(400, "messages가 필요해요.");
      if (store.config.game.mode==="sims") throw new HttpError(409,"심즈는 전용 연결 모드를 사용해요.");
      if (store.config.game.mode==="zomboid") throw new HttpError(409,"좀보이드는 Stay With Me 기본 모드의 파일 연결을 사용해요.");
      const fromMod = Boolean(store.config.game.minecraft.modBridge);
      if (fromMod && !engine.session) { try { engine.autoStart("the body mod asked the hub"); } catch {} }
      let r;
      try {
        r = await modBrain.complete(body);
        if (!r) {
          // The mod's own side jobs (memory, mood) end with an empty assistant turn; Gemini refuses that ("Requests ending with a model turn").
          while (body.messages.length > 1 && body.messages.at(-1).role === "assistant" && !String(body.messages.at(-1).content || "").trim()) body.messages.pop();
          if (body.messages.at(-1).role === "assistant") body.messages.push({ role: "user", content: "Continue." });
          // v0.60.0: with the mod's own memory kept out (modMemoryStrip) its summaries / memory notes are answered at once
          // without a model - they held the mod's single LLM thread (12-11: ~30 s each, every companion waiting)
          if (fromMod && store.config.game.minecraft.modMemoryStrip) {
            modStats.sideSkipped = (modStats.sideSkipped || 0) + 1;
            r = { text: body.response_format?.type === "json_object" ? "{}" : "Earlier events are kept by the companion hub.", usage: { prompt: 0, completion: 0 } };
          } else {
          // Side jobs of the mod (its own memory / mood notes) are routine: the worker model does them.
          const usageId=engine.session?.id ?? null;
          r = await engine.chatSlot(fromMod ? "worker" : "banter", body.messages, { ...engine.limits(), temperature: body.temperature, maxTokens: Math.max(Number(store.config.director.maxTokens) || 2000, body.max_tokens || body.max_completion_tokens || 0), json: body.response_format?.type === "json_object" });
          engine.count(r, fromMod ? "worker" : "main",usageId);
          }
        }
      } catch (e) {
        // The mod prints any HTTP error in red in the game chat. Answer "nothing to do" instead and report it in the hub.
        if (!fromMod) throw e;
        modStats.failed = (modStats.failed || 0) + 1;
        modStats.lastError = e.message;
        try { modBrain.turnFailed?.(e); } catch {}
        engine.notice(e.status === 429 ? "warn" : "error", e.status === 429
          ? "모델 요청 한도(429)에 걸려서 게임 속 캐릭터의 이번 반응 하나를 건너뛰었어요. 잠시 뒤엔 다시 돼요. 자주 뜨면 '몸 모드 설정'에서 모드 자체 기억/기분을 끄면 호출이 줄어요."
          : "게임 속 캐릭터 요청 실패(이번 반응만 건너뜀): " + e.message);
        r = { text: JSON.stringify({ reason: "The companion hub could not reach the model for this turn.", command: "", message: "" }), usage: { prompt: 0, completion: 0 } };
      }
      const id = "chatcmpl-" + newId("hub");
      const usage = { prompt_tokens: r.usage.prompt, completion_tokens: r.usage.completion, total_tokens: r.usage.prompt + r.usage.completion };
      if (body.stream) {
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store" });
        res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", model: "companion-hub", choices: [{ index: 0, delta: { role: "assistant", content: r.text }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", model: "companion-hub", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage })}\n\n`);
        return res.end("data: [DONE]\n\n");
      }
      return json(res, 200, { id, object: "chat.completion", created: Math.floor(Date.now() / 1000), model: "companion-hub", choices: [{ index: 0, message: { role: "assistant", content: r.text }, finish_reason: "stop" }], usage });
    }

    // ----- Player2-style endpoints (what PlayerEngine 1.0's public source calls) -----
    if (m === "GET" && p === "/v1/health") return json(res, 200, { client_version: "companion-hub" });
    if (m === "POST" && p.startsWith("/v1/login/web/")) return json(res, 200, { p2Key: "companion-hub-local" });
    if (m === "GET" && p === "/v1/selected_characters") {
      if (engine.side) return json(res,200,{characters:[]});
      const list = engine.arrivals.list(store.characters.filter((c) => c.enabled !== false && c.embodied && !engine.away?.has(c.id)));   // v0.94.0: one by one; v0.141.0: list() keeps back who comes later
      return json(res, 200, { characters: list.map((c) => ({ id: c.id, name: c.name, short_name: c.name, greeting: "", description: `${c.name}. (The full character sheet is supplied with every request by the companion hub.)`, voice_ids: [c.id], meta: { skin_url: engine.skinUrl(c) } })) });
    }
    if (m === "POST" && p === "/v1/tts/speak") {
      const body = await readBody(req);
      if (engine.side) return json(res,200,{data:silentWavBase64()});
      const text = String(body.text || "").replace(/\[bl:[a-z_]+\]/gi, " ").replace(/\s+/g, " ").trim().slice(0, 400);
      const character = engine.speakerOf(body.voice_ids, text);
      if (character && text) {
        if (!engine.session) engine.start();
        engine.modSpeech(character,text);
      }
      return json(res, 200, { data: silentWavBase64() });   // the real voice plays from the hub
    }
    if (m === "GET" && p === "/v1/joules") return json(res, 200, { joules: 100000000, patron_tier: "hub", user_id: "companion-hub" });
    if (m === "POST" && p === "/v1/embeddings") {
      const body = await readBody(req);
      const inputs = Array.isArray(body.input) ? body.input : [body.input ?? ""];
      const b64 = body.encoding_format === "base64";
      const data = inputs.map((text, index) => {
        const e = pseudoEmbedding(text);
        return { object: "embedding", index, embedding: b64 ? e : Array.from(new Float32Array(Buffer.from(e, "base64").buffer.slice(0), 0, 1536)) };
      });
      return json(res, 200, { object: "list", model: body.model || "companion-hub-local", data, usage: { prompt_tokens: 0, total_tokens: 0 } });
    }
    if (p === "/v1/ai_profiles") return json(res, 200, []);
    if (m === "POST" && p === "/v1/stt/start") return json(res, 200, {});
    if (m === "POST" && p === "/v1/stt/stop") return json(res, 200, { text: "" });
    if (p.startsWith("/v1/")) {   // anything else the mod asks for: answer "nothing here" and remember it for debugging
      if (!modStats.unknown.includes(`${m} ${p}`) && modStats.unknown.length < 20) modStats.unknown.push(`${m} ${p}`);
      if (m !== "GET") await readBody(req).catch(() => ({}));
      return json(res, 200, {});
    }

    throw new HttpError(404, "없는 주소예요: " + p);
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    // Only this PC may talk to the hub, and web pages from other sites may not call it.
    const host = String(req.headers.host || "").replace(/:\d+$/, "");
    const origin = req.headers.origin;
    const sameOrigin = !origin || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin) || origin === EXTENSION_ORIGIN && url.pathname === "/api/film/ext";
    if (!["127.0.0.1", "localhost"].includes(host) || !sameOrigin) { res.writeHead(403); return res.end("forbidden"); }
    if (url.pathname.startsWith("/v1/")) { modStats.requests++; modStats.last = `${req.method} ${url.pathname}`; modStats.lastAt = Date.now(); }
    route(req, res, url).catch((e) => {
      if (res.headersSent) return res.end();
      const status = e.status && e.status >= 400 && e.status < 600 ? (e instanceof HttpError ? e.status : 502) : 500;
      json(res, status, { error: e.message || "알 수 없는 오류" });
    });
  });

  return { server, engine, modBrain, emit, convo, setPort: (n) => {
    port = n; listening = true; convo.start();
    const was = modStatus(port).linked, st = applyModLink();
    if (!linkTimer) { linkTimer = setInterval(watchModLink, 3000); linkTimer.unref?.(); }
    // the hub was off while the game ran: the mod may be waiting for a web login already
    if (!was && st.linked) { const t = setTimeout(freeModLogin, 8000); t.unref?.(); }
    return st;
  }, close: () => { convo.stop(); clearInterval(linkTimer); engine.pz.unmonitor(); engine.sims.unmonitor(); clearInterval(engine.autoTimer); engine.stop(); if (listening) try { unlinkMod(port); } catch {} clearInterval(engine.idleTimer); for (const c of clients) c.end(); server.close(); } };
}
