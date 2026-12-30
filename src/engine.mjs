// Session engine: collects what happens (game events, what the player says), decides WHEN to call
// the LLM (importance + cooldown + hourly cap), runs the director call, and turns lines into audio.
import { sunReceipt, sunAreas, sunSummary, sunManual } from "./sunlit.mjs";
import { wornLine } from "./person.mjs";
import { BOOK_INFO } from "./books.mjs";
import fs from "node:fs";
import path from "node:path";
import { chat } from "./llm.mjs";
import { Watch, asksForScreen, asksAboutPlay } from "./watch.mjs";
import { sameFact, soundsLikeFact, MAX_FACTS } from "./facts.mjs";
import { outsideLines, entriesOf, gistOf, outsideRecall, pieceLine, PIECES, makeGists, GIST_FROM } from "./memlink.mjs";
import { Film } from "./film.mjs";
import { promptHistory, routine, noteSession, notesDue } from "./recap.mjs";
import { Zomboid } from "./zomboid.mjs";
import { Sims } from "./sims.mjs";
import { speak, supportsAudioTags, stripAudioTags } from "./tts.mjs";
import { VoicePool } from "./voicepool.mjs";
import { buildSystem, buildUserTurn, parseReply, formatEntry } from "./director.mjs";
import { LogTail, findLogs, guessPlayer } from "./minecraft-log.mjs";
import { extractJson } from "./llm.mjs";
import { chatStatus, hasChatScript, writeChatLines, readGameState, writeModInbox, writeGameCfg, readGameEvents, readModSettings, writeModSettings, syncCommandFallback, nameColors } from "./bridge.mjs";
import { isChatCommand, fixChatCommand, isHeld, unhold, angleName, CHAT_HELP } from "./modbrain.mjs";
const DIR_KO = { N: "북", NE: "북동", E: "동", SE: "남동", S: "남", SW: "남서", W: "서", NW: "북서" };
import { summarizeState, stateChanges, companionSenses, companionBusy, compass } from "./gamestate.mjs";

/** Sent to the in-game companions (through the game script) when quiet time has passed; nobody "said" it. */
export const FREE_TAG = "[hub:free-time]";
// The mod only offers the model commands whose keywords match the message, so the signal carries plain keywords.
export const FREE_TIME = `${FREE_TAG} explore look around gather collect wood logs food cook eat torch light craft tools mine ore farm plant harvest fish pick up drops chest store sign storage follow go to give`;
export const isFreeTime = (text) => String(text || "").trim().startsWith(FREE_TAG);
const LOOK_RE = /\b(look at (this|that|it)|look here|look over (here|there)|see (this|that)|check (this|that|it) out|what(['’]?s| is) (this|that)|what am i looking at|screenshot)\b|이거 ?(좀 ?)?봐|저거 ?(좀 ?)?봐|여기 ?(좀 ?)?봐|봐봐|이게 뭐|저게 뭐|스크린샷/i;
export const wantsLook = (text) => LOOK_RE.test(String(text || ""));
import { Vision } from "./vision.mjs";
import { Translator } from "./translate.mjs";
import { Eyes, asksToLook } from "./eyes.mjs";
import { Story } from "./story.mjs";
import { Tale } from "./tale.mjs";
import { shotForModel, shrinkPngForModel, pngComplete } from "./png.mjs";
import { findBark, barkDir, readyBlock } from "./barks.mjs";
import { mergeScan, chestChatLines, sortLayoutText, KIND_LABEL } from "./storage.mjs";
import { worldId, sameWorld, copiedWorld, worldsOf, worldBorn, spotsFit } from "./coords.mjs";
import { addPlace, placesNear, protectZones, isProtected, homeBase, butterflyZones } from "./life.mjs";
import { todoOf, todoBlocks, unfinishedEvent, keepUndone, pickUndone, putBack } from "./unfinished.mjs";
import { Recalled } from "./recalled.mjs";
import { Arrivals } from "./arrivals.mjs";
import { Late } from "./late.mjs";
import { rollDays, buildTodayPrompt, cleanToday, sameDay, todayLines } from "./today.mjs";
import { labelled, olderScenes, outdatedOf, transcriptText, chunks, buildScenePrompt, buildMemoryPrompt, cleanScenes, realQuotes, applyDigest, editSessionScene, coreLines, toNames, unkeyed, buildKeysPrompt, applyKeys, promptScenes, sceneLine, promiseSlots, latestSession, compareSessions, dayOf, normalizeMemory, buildArcPrompt, sessionLines, cleanArcs, cleanPeople } from "./memory.mjs";
import { newId, writeJson, DEFAULT_CONFIG } from "./store.mjs";
import { repairP2nStates, repairP2nPlayerData } from "./p2nfix.mjs";
import { PcAudio } from "./pcaudio.mjs";
import { instanceMods, gameRunningIn, PACK_PROFILES, servercoreStatus, servercoreFix } from "./modjar.mjs";

// v0.47.1: goals that are done only when the game shows the boss beaten
const BOSS_GOAL_RE = /(defeat|kill|slay|beat|처치|잡|무찌)[^]*?(ender ?dragon|엔더 ?드래곤|wither|위더)|(ender ?dragon|엔더 ?드래곤|wither|위더)[^]*?(defeat|kill|slay|beat|처치|잡|무찌)/i;
const IMPORTANCE = { chat: 3, death: 3, advancement: 2, join: 2, "other-chat": 2, other: 1, note: 2, state: 2, screenshot: 3 };
const DEBOUNCE_MS = 1200;

/** Same sentence? The game log can lose characters it cannot store ("—" becomes "?"), and long lines get split. */
export function sameSpeech(a, b) {
  const norm = (t) => String(t || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long, original] = x.length < y.length ? [x, y, b] : [y, x, a];
  if (!long.includes(short)) return false;
  // Short replies like "Hi" or "와" are also common inside unrelated words.
  return short.length >= 5 || String(original).split(/[.!?。！？…\n]+/u).some(part => norm(part) === short);
}

const EVERYONE_RE = /\b(every\s?one|every\s?body|all of (you|u)|you (guys|all|two|three)|y'?all|u guys|guys|boys|team)\b|다들|모두|전부|얘들아|애들아|너희/i;
const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Names a character answers to: its name plus the "also called" list. */
export function namesOf(c) {
  return [c.name, ...String(c.aliases || "").split(/[,，、\n]/)].map((t) => t.trim()).filter((t) => t.length >= 2 || /^[가-힣]$/.test(t));
}
/**
 * v0.37: whether a name appears in a line. A one-letter Korean nickname ("준") only as a word of its own, maybe with a
 * particle after it ("알렉스아", "알렉스가랑", "알렉스한테"); before v0.37 such names were skipped everywhere (11-28 22:18
 * "누르랑 알렉스 어딨어? 이리 와봐" reached Noor only).
 */
export function nameRe(n) {
  if (/^[가-힣]$/.test(n)) return new RegExp(`(^|[^가-힣])${n}(?=$|[^가-힣]|아|야|이|은|는|도|랑|한테|에게|가|를|을|의|씨|님|형|오빠|누나|언니)`);
  return /^[\x00-\x7f]+$/.test(n) ? new RegExp(`(^|[^a-z0-9])${escapeRe(n)}([^a-z0-9]|$)`, "i") : new RegExp(escapeRe(n), "i");
}
export const nameHit = (text, n) => nameRe(n).test(String(text || ""));

/** Which characters a line is aimed at. { ids: Set, everyone: bool }. Empty set = nobody in particular. */
// v0.28: "come up here" / "올라와" (and the opposite) while the player is up high
export const TAKE_OK_RE = /(가져\s*가|꺼내\s*가|빼\s*가|가져다\s*써|take (?:it|them|what you need|some|one|mine)\b|grab (?:it|them|some|one)\b|help yourselves?\b|from my (?:inventory|pockets)\b|내\s*(?:인벤|가방|주머니)에서)/i;
export const CLIMB_RE = /(올라\s*와|올라\s*오(?!지\s*마)|위로\s*와|come\s*up|get\s*up\s*here|climb\s*up)/i;
export const NO_CLIMB_RE = /(올라\s*오지\s*마|올라오면\s*안|stay\s*down|don'?t\s*come\s*up|do\s*not\s*come\s*up)/i;
export function addressed(text, characters) {
  const line = String(text || "");
  const ids = new Set(), direct = new Set();
  // "Direct" = called like a name ("Steve, dig here" / "dig here Steve"), not just talked about ("go help Steve").
  const words = line.trim().split(/\s+/);
  const edge = words.length <= 4 ? line : `${words.slice(0, 2).join(" ")} \n ${words.slice(-1)[0]}`;
  for (const c of characters) {
    for (const n of namesOf(c)) {
      const re = nameRe(n);
      if (re.test(line)) { ids.add(c.id); if (re.test(edge)) direct.add(c.id); break; }
    }
  }
  return { ids, direct, everyone: EVERYONE_RE.test(line) };
}

// How many characters speak after one player line: [chance, count] rows per setting.
const CHATTINESS = {
  quiet: [[0.7, 1], [1, 2]],
  normal: [[0.4, 1], [0.8, 2], [1, 3]],
  lively: [[0.3, 2], [0.75, 3], [1, 4]],
};


/** v0.60.0: how many companions the body mod (Player2NPC) keeps its own memory for inside this Minecraft world folder. */
export function modMemoryCount(worldDir) {
  const owners = path.join(worldDir, "player2npc", "persistentdata", "owners");
  let n = 0;
  try {
    for (const o of fs.readdirSync(owners)) {
      let chars = [];
      try { chars = fs.readdirSync(path.join(owners, o)); } catch { continue; }
      for (const c of chars) {
        try { if (fs.readdirSync(path.join(owners, o, c)).some((f) => /^(conversation\.jsonl|graph\.json|mood)/i.test(f))) n++; } catch {}
      }
    }
  } catch {}
  return n;
}

export class Engine {
  constructor(store, emit) {
    this.watch = new Watch(this);
    this.story = new Story(this);   // v0.96.0: before pz, which writes into it
    this.tale = new Tale(this);   // v0.103.0: story games in the streaming mode
    this.film = new Film(this);   // v0.119.0: films and series watched together
    this.late = new Late(this);   // v0.141.0: friends who join some minutes later
    this.pz = new Zomboid(this);
    this.sims = new Sims(this);   // v0.97.0
    this.store = store;
    this.emit = emit;
    // v0.47.0: voices on the PC's speakers from the hub program itself (works with the game in fullscreen)
    this.pcAudio = new PcAudio({ log: (t) => this.log("hub", t), dir: store.dir });
    this.soundMuted = false;
    this.session = null;
    this.pending = [];
    this.callTimes = [];
    this.busy = false;
    this.dirty = false;
    this.timer = null;
    this.dueAt = 0;
    this.lastCallAt = 0;
    this.vision = new Vision(this);
    this.translate = new Translator(this);   // v0.145.0: the friends' lines in Korean, for the player's eyes only
    this.eyes = new Eyes(this);   // v0.116.0
    this.lastAlive = 0;
    this.speakChain = Promise.resolve();
    this.tail = null;
    this.gameStatus = { ok: false, message: "세션을 시작하면 게임 로그를 읽어요." };
    this.stats = { calls: 0, prompt: 0, completion: 0, cached: 0, reasoning: 0, ttsChars: 0, skipped: 0 };
    this.rand = Math.random;
    this.talkPlans = new Map();
    this.senses = new Map();      // lowercase companion name -> text about its body's surroundings
    this.climb = new Map();       // v0.28: lowercase companion name -> until when it may climb up after the player
    this.autoAt = [];             // times of free-time turns (hourly cap)
    this.shotId = 0;
    this.idleTimer = setInterval(() => { try { this.planExpiry(); } catch {} this.idleCheck(); this.freeTimeCheck().catch(() => {}); }, 30_000);
    this.idleTimer.unref?.();
    // v0.36.1: the session starts by itself when the game is running (and ends after the game is gone for a while)
    this.autoTimer = setInterval(() => { try { this.autoSessionTick(); } catch (e) { this.log("hub", `auto session: ${e.message}`); } try { this.late.tick(); } catch (e) { this.log("hub", `late: ${e.message}`); } }, 3000);
    this.autoTimer.unref?.();
  }

  get cfg() { return this.store.config; }
  /** v0.97.0: the link to a game that is not Minecraft (Zomboid or The Sims 3), or null. */
  get side() { return { zomboid: this.pz, sims: this.sims }[this.cfg.game.mode] || null; }
  /** v0.107: went to bed (character ids, kept by convolink.mjs): not in the game until they wake up. */
  isAway(c) { return Boolean(this.away?.has(c.id)) || Boolean(this.late?.waiting(c)); }   // v0.141.0: nor is who comes later
  activeCharacters() { return this.store.characters.filter((c) => c.enabled !== false && !this.isAway(c)); }
  /** v0.44.1: each character's name colour in the game chat ({} when switched off: the old aqua for hub lines). */
  nameColorMap() { return this.cfg.game.minecraft?.chatNameColors === false ? {} : nameColors(this.store.characters || []); }
  /** Characters the hub itself voices. With the body mod linked, embodied ones are run by the mod. */
  directedCharacters() {
    if (this.side) return this.side.cast();
    const linked = this.cfg.game.mode === "minecraft" && this.cfg.game.minecraft.modBridge && this.bodyModHere();
    return this.activeCharacters().filter((c) => !(linked && c.embodied));
  }
  /** v0.46.4: after the world closed: the per-world state files and the player's dismissed-companion records. */
  p2nRepairClosed() {
    const dir = this.instanceDir();
    if (!dir || this.cfg.game.minecraft.p2nRepair === false) return [];
    const log = (t) => this.log("hub", t);
    const a = repairP2nStates(dir, { log }), b = repairP2nPlayerData(dir, { log });
    if (a.length || b.length) this.add({ kind: "event", type: "note", text: `월드 닫힘: 동료 저장 기록의 깨진 값 ${a.length + b.reduce((s, x) => s + x.count, 0)}개 고침 - 다시 들어가서 소환하면 돼요` });
    return [...a, ...b];
  }
  /** v0.46.4: fix Player2NPC state files it would refuse (non-finite head_yaw); `asked` = after a refused summon. */
  p2nRepair(characterId = null, asked = false) {
    const dir = this.instanceDir();
    if (!dir || this.cfg.game.minecraft.p2nRepair === false) return [];
    if (!asked && Date.now() - (this.p2nRepairAt || 0) < 120_000) return [];
    this.p2nRepairAt = Date.now();
    let fixed = [];
    try { fixed = repairP2nStates(dir, { log: (t) => this.log("hub", t) }); } catch (e) { this.log("hub", `Player2NPC state repair: ${e.message}`); }
    const who = (id) => this.store.characters.find((c) => c.id === id)?.name || id;
    if (fixed.length) {
      const names = fixed.map((f) => who(f.character)).join(", ");
      this.add({ kind: "event", type: "note", text: `${names}: 저장 상태 고침 (고개 방향 값이 깨져 있어서 소환이 거부됨) - 안 되면 월드를 저장 후 나갔다 다시 들어와서 소환` });
      this.pushGameChat?.({ who: "허브", text: `${names}: 저장 상태를 고쳤어요 - 소환 키로 다시 불러 보고, 안 되면 월드를 나갔다 다시 들어와 주세요` });
    } else if (asked && characterId) {
      const n = who(characterId);
      if (Date.now() - (this.p2nAskedAt?.[n] || 0) > 300_000) {
        (this.p2nAskedAt ||= {})[n] = Date.now();
        this.log("hub", `${n}: Player2NPC refused the summon (saved state rejected) and the hub found nothing to repair`);
        this.add({ kind: "event", type: "note", text: `${n}: 소환이 거부됨 (모드가 저장 상태를 거부) - 월드를 저장 후 나가면 허브가 기록을 고쳐요, 그다음 다시 들어와 소환` });
        this.pushGameChat?.({ who: "허브", text: `${n}: 모드가 소환을 거부했어요 - 월드를 저장 후 나갔다 다시 들어오면 허브가 고쳐 둘게요` });
      }
    }
    return fixed;
  }
  instanceDir() {
    if (this.cfg.game.mode !== "minecraft") return "";
    const file = this.gameStatus.file || String(this.cfg.game.minecraft.logPath || "").trim() || findLogs(this.cfg.game.minecraft.instancesRoot, this.cfg.game.minecraft.extraGameDirs)[0]?.path || "";
    return file ? path.dirname(path.dirname(file)) : "";
  }
  /** Show a character line in the Minecraft chat (only when the chat bridge script is installed). */
  pushGameChat(entry) {
    if (this.side) return this.side.speak(entry);
    if (this.cfg.game.mode === "general") return;
    const dir = this.instanceDir();
    if (!hasChatScript(dir)) return;
    this.chatSeq = Math.max(Date.now(), (this.chatSeq || 0) + 1);
    this.gameChat = [...(this.gameChat || []).slice(-19), { id: this.chatSeq, who: entry.who, text: entry.text.replace(/\[[^\]\n]{1,30}\]/g, "").replace(/\s+/g, " ").trim() }];
    writeChatLines(dir, this.gameChat, this.nameColorMap());
  }
  /** Connection for a slot: banter (main), summary, worker. An empty slot falls back to the main one; "<slot>Model" overrides the model name. */
  conn(slot) {
    const { connections, slots } = this.cfg.llm;
    const c = connections.find((x) => x.id === slots[slot]) || connections.find((x) => x.id === slots.banter) || connections[0] || null;
    const model = String(slots[`${slot}Model`] || "").trim();
    return c && model ? { ...c, model } : c;
  }
  /** The backup connection of a slot (v0.18): asked once more when that slot's call fails. Summary jobs use the main backup. */
  backupConn(slot) {
    const { connections, slots } = this.cfg.llm;
    return this.backupConns(slot)[0] || null;
  }
  /**
   * v0.23: every backup of a slot in order (메인 예비, then 메인 예비 2). On 2026-11-22 the main model was used up for
   * the whole evening and every answer came from the one fast backup; a second (smart) backup can now come first.
   */
  backupConns(slot) {
    const { connections, slots } = this.cfg.llm;
    const keys = slot === "worker" ? ["workerBackup"] : ["banterBackup", "banterBackup2"];
    const cur = this.conn(slot), out = [];
    for (const key of keys) {
      const b = connections.find((x) => x.id === slots[key]);
      if (!b || (cur && b.id === cur.id && b.model === cur.model) || out.some((o) => o.id === b.id)) continue;
      out.push(b);
    }
    return out;
  }
  /** One model call on a slot; when it fails and the slot has a backup, the same request goes once to the backup. */
  async chatSlot(slot, messages, opts = {}) {
    messages = await this.vision.readable(messages);   // v0.94.5
    opts.signal?.throwIfAborted();
    const conn = this.conn(slot);
    try { return await chat(conn, messages, opts); }
    catch (e) {
      const list = this.backupConns(slot);
      const label = `${slot === "worker" ? "보조" : slot === "summary" ? "요약" : "메인"} ${conn?.model || ""}`.trim();
      if (!list.length) { e.message = `[${label}] ${e.message}`; throw e; }
      let err = e, trail = `[${label}`;
      for (const b of list) {
        this.log("hub", `${trail.slice(1)} failed (${String(err.message).slice(0, 200)}) -> backup ${b.name} · ${b.model}`);
        this.backupUsed = (this.backupUsed || 0) + 1;
        try {
          const r = await chat(b, messages, { ...opts, retryEmpty: true, retryMaxTokens: Math.max(8000, (opts.maxTokens || 2000) * 2) });
          r.backup = b.model;
          return r;
        } catch (e2) { e2.message = `${trail} → 예비 ${b.model}] ${err.message} / ${e2.message}`; err = e2; trail = `[예비 ${b.model}`; }
      }
      throw err;
    }
  }
  /** True when the worker slot really points at something other than the main model. */
  workerSeparate() {
    const w = this.conn("worker"), m = this.conn("banter");
    return Boolean(w && m && (w.id !== m.id || w.model !== m.model));
  }

  status() {
    return {
      n: this.statusN = (this.statusN || 0) + 1,   // the page keeps the newest: an answer can arrive after a later live update
      active: Boolean(this.session),
      sessionId: this.session?.id || null,
      startedAt: this.session?.startedAt || null,
      game: this.gameStatus,
      workGuard: this.cfg.game.mode==="minecraft" ? { quiet: Boolean(this.workLinkQuiet), held:this.modBrain?.heldWork?.() || [] } : undefined,
      pz: this.cfg.game.mode === "zomboid" ? this.pz.view() : undefined,
      sims: this.cfg.game.mode === "sims" ? this.sims.view() : undefined,
      tale: this.cfg.game.mode === "general" ? this.tale.view() : undefined,
      film: this.film.view(),
      translate: this.translate.view(),   // v0.145.0
      late: this.late.view(),   // v0.141.0
      busy: this.busy,
      stats: this.stats,
      callsLastHour: this.callsLastHour(),
      progress: this.modBrain?.progress?.() || [],
      orders: this.modBrain?.orderList?.() || [],
      vibes: this.modBrain?.vibeMap?.() || {},
      worldAsk: this.worldAsk ? { key: this.worldAsk.key, label: this.worldAsk.label, name: this.worldAsk.name, other: this.worldAsk.other || "", owner: this.worldAsk.owner || "" } : null,   // v0.47.3
      mcWorld: this.worldLabel || "", aside: this.cfg.game.mode === "minecraft" ? this.store.asideView?.() || [] : [],   // aside: v0.139.0
      pack: (() => { try { return this.packProfile(); } catch { return null; } })(),   // v0.48.0
      packs: this.packsList(),   // v0.57.3: the backpacks the companions wear and what is in them
      quests: this.questsView(),   // v0.59.0: the open quests (FTB Quests)
    };
  }
  /** v0.59.0: the quest book as the game read it last, with who carries the items (or null). */
  questsView() {
    const qs = this.stateRaw?.quests;
    if (!qs || this.cfg.game.minecraft.quests === false || !Array.isArray(qs.open)) return null;
    const mb = this.modBrain;
    const hidden = mb ? mb.questHidden() : new Set();
    return { total: qs.total, done: qs.done, nOpen: qs.nOpen, unclaimed: qs.unclaimed || [], season: qs.season || "", coll: mb ? mb.questColls(qs) : [], hidden: (this.cfg.game.minecraft.questHide || []).map((x) => ({ id: String(x?.id ?? x), title: String(x?.title || x?.id || x) })), open: qs.open.map((q) => ({ ...q, hide: hidden.has(q.id), tasks: (q.tasks || []).map((t) => ({ ...t, who: t.item && mb ? mb.questCarriers(t.item) : "" })) })) };
  }
  /** v0.59.2: hide / show a quest for the companions ("!퀘스트 숨김 계좌" / the 📜 sheet). Returns the quests changed. */
  questHide(words, hide = true) {
    const mc = this.cfg.game.minecraft, w = String(words || "").trim().toLowerCase();
    if (!w) return [];
    const list = (mc.questHide || []).map((x) => (typeof x === "object" ? x : { id: String(x), title: String(x) }));
    let hits;
    if (hide) {
      hits = (this.stateRaw?.quests?.open || []).filter((q) => q.id.toLowerCase() === w || String(q.title).toLowerCase().includes(w));
      for (const q of hits) if (!list.some((x) => x.id === q.id)) list.push({ id: q.id, title: q.title });
    } else {
      hits = list.filter((x) => x.id.toLowerCase() === w || String(x.title).toLowerCase().includes(w) || w === "전부" || w === "all");
      for (const h of hits) list.splice(list.indexOf(h), 1);
    }
    if (hits.length) { mc.questHide = list.slice(-200); this.store.saveConfig(); this.emit("status", this.status()); }
    return hits;
  }
  /** v0.57.3: [{ name, id, used, slots, items }] from the game state (companions with a backpack on). */
  packsList() {
    return (this.stateRaw?.companions || []).filter((c) => c?.pack && typeof c.pack === "object").map((c) => ({ name: c.name, id: c.pack.id || "", used: Number(c.pack.used) || 0, slots: Number(c.pack.slots) || 0, items: c.pack.items || {} }));
  }

  /** Append one line to data/hub-log.txt (what went wrong, what the companions were told to do). */
  log(kind, text) {
    try {
      const file = path.join(this.store.dir, "hub-log.txt");
      try { if (fs.statSync(file).size > 2_000_000) fs.renameSync(file, path.join(this.store.dir, "hub-log.old.txt")); } catch {}
      const d = new Date(), pad = (n) => String(n).padStart(2, "0");
      fs.appendFileSync(file, `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} [${kind}] ${String(text).replace(/\s+/g, " ").slice(0, 600)}\n`);
    } catch {}
  }
  /** Notice in the hub window + log file. The same text is not repeated within a minute. */
  notice(level, text) {
    this.noticeAt = this.noticeAt || new Map();
    if (Date.now() - (this.noticeAt.get(text) || 0) < 60_000) return;
    this.noticeAt.set(text, Date.now());
    this.emit("notice", { level, text });
  }

  /**
   * Who talks after this player line. One plan per line, shared by the hub's own call and the body mod's call:
   * { ids: addressed character ids, everyone, voiced: max lines by hub-voiced characters, embodied: max speaking companions (Infinity = no limit) }.
   */
  talkPlan(text) {
    const key = String(text || "").trim().toLowerCase();
    const now = Date.now();
    for (const [k, v] of this.talkPlans) if (now - v.at > 90_000) this.talkPlans.delete(k);
    const have = this.talkPlans.get(key);
    if (have) return have;
    const all = this.activeCharacters();
    const mod = new Set(this.modCharacters().map((c) => c.id));
    const { ids, direct, everyone } = addressed(text, all);
    const maxLines = Math.max(1, Number(this.cfg.director.maxLinesPerTurn) || 2);
    const plan = { at: now, ids, direct, everyone, voiced: maxLines, embodied: Infinity, picked: [] };
    const many = this.cfg.director.chattiness || "normal", rows = Number(many) > 0 ? [[1, Number(many)]] : CHATTINESS[many];   // v0.128.0: or a number of friends
    if (rows && all.length) {
      const roll = this.rand();
      let n = rows.find(([p]) => roll < p)?.[1] ?? rows[rows.length - 1][1];
      if (everyone && !ids.size) n += 1;
      // Seats: whoever was called by name first, then others at random.
      const named = all.filter((c) => ids.has(c.id));
      const rest = all.filter((c) => !ids.has(c.id)).map((c) => [this.rand(), c]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
      const extra = ids.size && !everyone ? Math.max(0, n - named.length - (this.rand() < 0.5 ? 1 : 0)) : Math.max(0, n - named.length);
      const seats = [...named, ...rest.slice(0, extra)];
      plan.picked = seats.map((c) => c.name);
      plan.embodied = seats.filter((c) => mod.has(c.id)).length;
      // A hub-voiced character may take a second line now and then (a follow-up thought).
      const v = seats.filter((c) => !mod.has(c.id)).length;
      plan.voiced = v ? Math.min(Math.max(maxLines + 1, Number(many) || 0), v + (this.rand() < 0.25 ? 1 : 0)) : 0;
    }
    this.talkPlans.set(key, plan);
    return plan;
  }

  // ---------- session ----------
  /**
   * v0.36.1: user 18:19 "it used to start by itself when the game started, now I have to press 세션 시작". There was no
   * real auto start: a session began as a side effect of the mod's first TTS request (/v1/tts/speak) or a hub chat line,
   * and with TTS off and a quiet join nothing started it - while the game script's state, events and notes (senses,
   * hands, care, gifts …) are only read during a session. Now: the game script's state file is fresh (a world is
   * loaded), or the body mod asks the hub something -> the session starts ("auto"). An auto session ends after the game
   * has been gone for autoStopMin (state file stale and the log not growing); the session memory is written then as usual.
   */
  autoSessionTick() {
    const mc = this.cfg.game.minecraft;
    if (this.cfg.game.mode !== "minecraft") return;
    try { this.fixedLogCheck(); } catch {}
    if (mc.autoSession === false) return;
    if (!this.session) {
      if (!this.autoDir || Date.now() - (this.autoDirAt || 0) > 60_000) { this.autoDir = this.instanceDir(); this.autoDirAt = Date.now(); }
      const running = Boolean(this.autoDir && readGameState(this.autoDir, 20_000));
      // stopped by hand while playing: not again until that game is closed (the state file goes stale)
      if (this.autoBlocked) { if (!running) this.autoBlocked = false; return; }
      if (running) this.autoStart("the game is running (game script state)");
      return;
    }
    this.instanceWatch();
    if (!this.session.auto) return;
    const mins = Number(mc.autoStopMin ?? 15);
    if (!(mins > 0)) return;
    const dir = this.instanceDir();
    const fresh = dir && readGameState(dir, mins * 60_000);
    if (!fresh && Date.now() - (this.lastAlive || 0) > mins * 60_000 && Date.now() - this.session.startedAt > mins * 60_000) {
      this.log("hub", `the game is gone for ${mins} min -> auto session ended`);
      this.stop();
    }
  }
  /**
   * v0.47.3 (12-05 transition check): a session stayed bound to the game it started with; a different pack started
   * within autoStopMin (15 min) got no cfg, ops or chat from the hub. With "읽을 게임: 자동": another instance's log is
   * fresh while this one's game is gone -> the session moves there (memory of the old one written as usual).
   */
  fixedLogCheck() {
    const mc = this.cfg.game.minecraft;
    const fixed = String(mc.logPath || "").trim();
    if (!fixed || this.cfg.game.mode !== "minecraft" || Date.now() - (this.fixedLogAt || 0) < 600_000) return false;
    const cur = path.dirname(path.dirname(fixed));
    const top = findLogs(mc.instancesRoot, mc.extraGameDirs)[0];
    if (!top) return false;
    const next = path.dirname(path.dirname(top.path));
    if (path.resolve(next) === path.resolve(cur) || Date.now() - top.mtimeMs > 30_000 || gameRunningIn(cur) || !gameRunningIn(next)) return false;
    this.fixedLogAt = Date.now();
    this.log("hub", `"읽을 게임" is fixed to ${path.basename(cur)} but ${path.basename(next)} is the game running -> told the player`);
    this.notice("warn", `'읽을 게임'이 '${path.basename(cur)}'로 고정돼 있는데 지금 켜진 건 '${path.basename(next)}'예요. 이대로면 내 채팅이 허브에 안 뜨고 허브 도우미도 그 게임에 안 닿아요. '게임 연결 → 읽을 게임'을 자동이나 '${path.basename(next)}'로 바꿔 주세요 (세이브마다 따로 기억돼요).`);
    return true;
  }
  instanceWatch() {
    const mc = this.cfg.game.minecraft;
    if (!this.session || String(mc.logPath || "").trim() || !this.gameStatus.file || mc.followInstance === false) return false;
    if (Date.now() - (this.instCheckAt || 0) < 10_000) return false;
    this.instCheckAt = Date.now();
    const cur = path.dirname(path.dirname(this.gameStatus.file));
    const top = findLogs(mc.instancesRoot, mc.extraGameDirs)[0];
    if (!top) return false;
    const next = path.dirname(path.dirname(top.path));
    if (path.resolve(next) === path.resolve(cur) || Date.now() - top.mtimeMs > 30_000 || gameRunningIn(cur)) return false;
    this.log("hub", `another game started (${path.basename(next)}) while the session read ${path.basename(cur)} -> the session moves there`);
    this.notice("info", `다른 게임(${path.basename(next)})이 켜져서 허브도 그쪽으로 옮겼어요.`);
    const auto = this.session.auto;
    this.stop();
    this.resetWorldState({ instance: true });
    this.autoDir = null;
    const s = this.start();
    s.auto = auto;
    this.writeCfg?.();
    return true;
  }
  readGameChanged() {
    this.autoDir = null; this.bodyModAt = 0;
    if (!this.session || !this.gameStatus.file || this.cfg.game.mode === "general") return false;
    const mc = this.cfg.game.minecraft;
    const want = String(mc.logPath || "").trim() || findLogs(mc.instancesRoot, mc.extraGameDirs)[0]?.path || "";
    if (!want || path.resolve(path.dirname(path.dirname(want))) === path.resolve(path.dirname(path.dirname(this.gameStatus.file)))) return false;
    this.log("hub", `the game to read changed (${path.basename(path.dirname(path.dirname(want)))}) -> the session moves there`);
    const auto = this.session.auto;
    this.stop();
    this.resetWorldState({ instance: true });
    const s = this.start();
    s.auto = auto;
    this.writeCfg?.();
    return true;
  }
  /**
   * v0.47.3: what belongs to one save / one game and must not leak into the next: the body brain's jobs, standing
   * orders, steps, followers, dismissals … (like a hub restart) and the engine's own per-world bits.
   */
  resetWorldState({ instance = false } = {}) {
    this.workLinkQuiet = false;
    try { this.modBrain?.res?.save?.(true); } catch {}
    try { this.modBrain?.resetWorld?.(); } catch (e) { this.log("hub", `reset: ${e.message}`); }
    this.guardHits = {}; this.workZones = []; this.climb.clear(); this.bossLines = []; this.chestScanAt = null;
    this.resumeArmed = false; this.gameSeenFrom = 0; this.talkPlans.clear(); this.deathNotes = []; this.rareSeen = {};
    if (this.outboxDir && ((this.modOps || []).length || (this.modInbox || []).length)) writeModInbox(this.outboxDir, [], []);
    this.outboxDir = null; this.evLast = undefined;
    this.reportFrom = Date.now(); this.scatterGroup = null; this.modOps = []; this.opWaitAt = 0; this.modInbox = [];
    this.worldAsk = null; this.worldKey = ""; this.worldLabel = "";
    if (instance) { this.modHungerAt = 0; this.evLast = undefined; this.statePrev = null; this.stateRaw = null; this.gameState = null; this.senses = new Map(); this.gameChat = []; this.modInbox = []; this.bodyModAt = 0; }
  }
  /**
   * v0.47.3: change the save while a game may be running: the running session ends (its memory is written into the
   * save it belonged to), the save changes, a fresh session starts in the new one.
   */
  switchSaveLive(fn) {
    const was = this.session, auto = was?.auto;
    if (was) this.stop();
    { const home = worldId(this.store.saveMeta[this.cfg.world]?.mcWorld); if (home) this.store.useCoords(home); }   // v0.139.0: the save left behind shows its own world again
    this.saveHook?.before();   // v0.112 party.mjs: friends of one game go back before the save is left
    fn();
    this.saveHook?.after();
    this.autoDir = null; this.bodyModAt = 0;   // v0.60.0: the save may read another game
    this.resetWorldState();
    if (was) {
      const s = this.start();
      s.auto = auto;
      if (was.pzPid && this.cfg.game.mode==="zomboid") s.pzPid=was.pzPid;
      else if (was.simsPid && this.cfg.game.mode==="sims") s.simsPid=was.simsPid;
      else if (was.pzPid || was.simsPid) s.auto=false;
    }
    this.writeCfg?.();
    this.emit("saves", { world: this.cfg.world });
    return this.cfg.world;
  }
  /** v0.134.0: the companions standing in the open world right now. */
  bodiesNow() {
    const st = this.stateRaw;
    return this.cfg.game.mode === "minecraft" && st?.at && Date.now() - st.at < 30_000 ? (st.companions || []).map((c) => c.name).filter(Boolean) : [];
  }
  /**
   * v0.134.0 (12-26 03:17-03:25 four companions walked for 7 minutes to houses of the save before, 130 blocks up in the
   * air of a new flat world): another save forgets the jobs, but the bodies went on with them and counted as busy.
   */
  stopOldWalks(names) {
    if (this.cfg.game.mode !== "minecraft") return;
    for (const name of names) this.pushOp({ op: "cmd", name, line: "stop", started: -1 });
    if (names.length) this.log("hub", `another save: ${names.join(", ")} stop what they did for the one before`);
  }
  /** v0.47.3: a save change the player made in the hub (the world open now is then asked about, not switched back). */
  switchSaveByHand(fn) {
    const key = this.worldKey, bodies = this.bodiesNow();
    const r = this.switchSaveLive(fn);
    this.stopOldWalks(bodies);
    this.manualSave = key ? { save: this.cfg.world, key } : null;
    return r;
  }
  /** v0.47.3: the save tied to a Minecraft world ({ key: "<instance>/<world folder>", seed }), else the one it was tied to before (v0.139.0). */
  saveForWorld(w) {
    const all = Object.entries(this.store.saveMeta).filter(([name]) => this.store.isMinecraft(name));
    return (all.find(([, m]) => sameWorld(m?.mcWorld, w)) || all.find(([, m]) => worldsOf(m).some((x) => sameWorld(x, w))))?.[0] || "";
  }
  /** v0.139.0: ties a save to a Minecraft world. The world it was tied to is remembered, so its spots come back there. */
  tieWorld(save, w) {
    let old = null;
    for (const m of Object.values(this.store.saveMeta)) {
      if (m?.game && m.game !== "minecraft") continue;
      if (sameWorld(m?.mcWorld, w)) { if (m === this.store.saveMeta[save]) old = m.mcWorld; delete m.mcWorld; }
      if (m?.mcPast) { if (m === this.store.saveMeta[save]) old ||= m.mcPast.find((x) => sameWorld(x, w)); m.mcPast = m.mcPast.filter((x) => !sameWorld(x, w)); if (!m.mcPast.length) delete m.mcPast; }
    }
    const m = (this.store.saveMeta[save] ||= { game: this.cfg.game.mode, createdAt: Date.now() });
    if (m.mcWorld) m.mcPast = [m.mcWorld, ...(m.mcPast || [])];
    m.mcWorld = { key: w.key, label: w.label, name: w.name || "", dir: w.dir || "", seed: w.seed || "", at: Date.now() };
    if (old) m.mcWorld.id = worldId(old);
    this.store.writeSaveMeta();
    return m.mcWorld;
  }
  /** v0.139.0: what the bodies did in the world before. Lines already on their way (friends logging on in this one) stay. */
  forgetWorldWork() {
    try { this.modBrain?.res?.save?.(true); this.modBrain?.resetWorld?.(); } catch (e) { this.log("hub", `reset: ${e.message}`); }
    this.guardHits = {}; this.workZones = []; this.climb.clear(); this.bossLines = []; this.chestScanAt = null;
    this.talkPlans.clear(); this.deathNotes = []; this.rareSeen = {}; this.scatterGroup = null;
  }
  /** v0.139.0: when the open world was made (its folder), 0 = unknown. */
  bornAt(w) { const dir = this.instanceDir(); return dir && w?.dir ? worldBorn(path.join(dir, "saves", w.dir)) : 0; }
  /** v0.139.0: from now on only the spots of this Minecraft world count (the current save's). */
  useSpots(id, carry = false) {
    const before = this.store.otherSpots().length;
    if (!this.store.useCoords(id, { carry })) return false;
    const n = this.store.life().places.length, aside = this.store.otherSpots().length;
    this.log("hub", `spots of another Minecraft world put aside: ${aside} (before ${before}), ${n} place(s) known in this one`);
    this.emit("status", this.status());
    this.emit("life", { life: this.store.life() });
    return true;
  }
  worldWatch(cur) {
    const w = cur?.world;
    const dir = this.instanceDir();
    if (!w || !(w.dir || w.name) || !dir || this.cfg.game.mode !== "minecraft" || this.cfg.game.minecraft.worldLink === false) return null;
    const inst = path.basename(dir);
    const key = `${inst}/${w.dir || w.name}`;
    const label = `${w.name || w.dir}${w.dir && w.name && w.dir !== w.name ? ` (${w.dir})` : ""} · ${inst}`;
    const here = { key, label, name: w.name || "", dir: w.dir || "", seed: w.seed || "" };
    if (this.worldKey === key && sameWorld({ key, seed: this.worldSeed }, here)) { this.worldRemind(); return this.worldAsk ? "ask" : "ok"; }
    // v0.139.0: another world opened in the same hub run: jobs, orders and plans are of the one before
    if (this.worldKey) this.forgetWorldWork();
    this.worldKey = key; this.worldLabel = label; this.worldSeed = here.seed;
    const meta = (this.store.saveMeta[this.cfg.world] ||= { game: this.cfg.game.mode, createdAt: Date.now() });
    const owner = this.saveForWorld(here);
    const mine = worldsOf(meta).find((x) => sameWorld(x, here));
    if (mine) {
      if (mine !== meta.mcWorld) { this.log("hub", `back in the Minecraft world ${label} of the save "${this.cfg.world}"`); this.tieWorld(this.cfg.world, here); }
      this.worldAsk = null; if (this.useSpots(worldId(meta.mcWorld))) this.writeCfg?.();
      return "ok";
    }
    if (this.worldTemp === key) { this.worldAsk = null; if (this.useSpots(worldId(here))) this.writeCfg?.(); return "ok"; }
    // a save the player chose by hand while this world was open is asked about, not switched away from
    const manual = this.manualSave && this.manualSave.save === this.cfg.world && this.manualSave.key === key;
    if (owner && owner !== this.cfg.world && !manual) {
      this.log("hub", `Minecraft world ${label} belongs to the save "${owner}" -> switching from "${this.cfg.world}"`);
      this.switchSaveLive(() => this.store.useSave(owner));
      this.worldKey = key; this.worldLabel = label; this.worldSeed = here.seed;
      this.useSpots(worldId(this.tieWorld(owner, here)));
      this.notice("info", `마인크래프트 월드 '${label}'에 맞춰 허브 세이브를 '${owner}'(으)로 바꿨어요.`);
      this.systemChat?.(`§7[허브] 이 월드에 맞춰 허브 세이브를 '${owner}'(으)로 바꿨어요§r`);
      return "switched";
    }
    // v0.139.0: a save from before the link (v0.47.3) whose places are all older than this world cannot belong to it: asked too
    const fits = spotsFit(this.store.life(), this.bornAt(w));
    if (!meta.mcWorld && !owner && fits) {
      this.useSpots(worldId(this.tieWorld(this.cfg.world, here)), true);
      this.log("hub", `save "${this.cfg.world}" is now tied to the Minecraft world ${label}`);
      this.add({ kind: "event", type: "note", text: `세이브 '${this.cfg.world}' = 마크 월드 '${label}'로 연결했어요` });
      this.worldAsk = null;
      try {
        const n = modMemoryCount(path.join(dir, "saves", w.dir || w.name));
        if (n && !this.store.worlds[this.cfg.world] && !(this.store.memory().scenes || []).length) {
          this.log("hub", `Minecraft world ${label} still has the body mod's own memory for ${n} companion(s) (player2npc) - a new save on it keeps those talks`);
          this.notice("warn", `이 마크 월드('${label}')에는 몸 모드가 월드 안에 따로 저장한 대화 기억(동료 ${n}명: 대화 요약 · 기분 · 기억)이 남아 있어요. 허브 세이브를 새로 만들어도 그 얘기는 계속 나올 수 있어요. 완전히 새로 하려면 새 마크 월드에서 시작해 주세요.`);
        }
      } catch {}
      return "linked";
    }
    this.worldAsk = { ...here, name: w.name || w.dir || "", other: meta.mcWorld?.label || "", owner };
    // v0.139.0: spots of the world before are off from here on. A copy of the same world (same seed) keeps them.
    this.useSpots(worldId(here), fits && copiedWorld(meta.mcWorld, here));
    this.log("hub", `Minecraft world ${label} ${owner ? `belongs to the save "${owner}" but "${this.cfg.world}" was chosen by hand` : `is new to the hub (save "${this.cfg.world}" belongs to ${meta.mcWorld?.label || "an older world"})`} -> asking the player`);
    this.notice("warn", owner ? `이 마크 월드('${label}')는 세이브 '${owner}'와 연결돼 있어요. 지금 세이브 '${this.cfg.world}'로 계속할지 플레이 화면에서 골라 주세요.` : `처음 보는 마크 월드예요: '${label}'. 지금 세이브 '${this.cfg.world}'는 ${meta.mcWorld?.label ? `'${meta.mcWorld.label}'` : "예전에 하던 다른 월드"} 거예요. 플레이 화면에서 어떻게 할지 골라 주세요.`);
    this.worldRemindAt = 0; this.worldReminded = 0; this.worldRemind();
    this.writeCfg?.();
    this.emit("status", this.status());
    return "ask";
  }
  worldRemind() {
    const a = this.worldAsk;
    if (!a || Date.now() - (this.worldRemindAt || 0) < 3 * 60_000) return false;
    this.worldRemindAt = Date.now();
    this.worldReminded = (this.worldReminded || 0) + 1;
    const why = a.owner ? `이 월드는 세이브 '${a.owner}'의 월드인데 지금 세이브는 '${this.cfg.world}'예요` : `처음 보는 월드예요. 지금 세이브 '${this.cfg.world}'는 다른 월드의 세이브예요`;
    this.systemChat?.(`§e[허브] 세이브와 월드가 안 맞아요! ${why}. 허브의 플레이 화면에서 세이브를 골라 주세요. 그때까지 기지 보호와 하던 일은 멈춰 둬요§r`);
    if (this.worldReminded <= 2) this.pushOp({ op: "title", title: "세이브를 골라 주세요", sub: "허브의 세이브와 이 월드가 안 맞아요" });
    this.log("hub", `save and world do not match -> said in the game (${this.worldReminded})`);
    return true;
  }
  /** v0.47.3: the player's answer to worldWatch's question. action: new (name) | link | pick (name) | once. */
  answerWorld(action, name = "") {
    const a = this.worldAsk;
    if (!a) throw new Error("지금 정할 월드가 없어요.");
    const bodies = this.bodiesNow(), asked = this.cfg.world;
    const tie = (save) => {
      const was = this.store.saveMeta[save]?.mcWorld, id = worldId(this.tieWorld(save, a));
      // v0.139.0: only a save that never had a world, or a copy of its own world, brings its spots along
      const keep = spotsFit(this.store.life(), this.bornAt(a)) && (!was || copiedWorld(was, a));
      if (asked !== save) this.store.giveCoords(asked, save, id);
      this.useSpots(id, keep);
    };
    if (action === "new") {
      const nm = String(name || a.name || "새 세이브").trim().slice(0, 60);
      this.switchSaveLive(() => { this.store.createSave(nm, this.cfg.game.mode, { bondFrom: this.cfg.world }); tie(nm); });
    } else if (action === "pick") {
      if (!this.store.isMinecraft(name) || !this.store.saveNames().includes(name)) throw new Error("마인크래프트 세이브를 골라 주세요.");
      this.switchSaveLive(() => { this.store.useSave(name); tie(name); });
    } else if (action === "link") {
      tie(this.cfg.world);
    } else if (action === "once") {
      this.worldTemp = a.key;
    } else throw new Error("모르는 선택이에요.");
    this.worldKey = a.key; this.worldLabel = a.label; this.worldSeed = a.seed; this.worldAsk = null;
    this.log("hub", `world question answered: ${action} -> save "${this.cfg.world}"`);
    if (action === "new" || action === "pick") this.stopOldWalks(bodies);
    this.systemChat?.(`§a[허브] 이 월드는 세이브 '${this.cfg.world}'(으)로 할게요§r`);
    this.writeCfg?.();
    this.emit("status", this.status());
    return this.cfg.world;
  }
  autoStart(why) {
    const mc = this.cfg.game.minecraft;
    if (this.session || this.cfg.game.mode !== "minecraft" || mc.autoSession === false || this.autoBlocked) return null;
    const s = this.start();
    s.auto = true;
    this.lastAlive = Date.now();
    this.log("hub", `session started automatically: ${why}`);
    this.notice("info", "게임이 켜져 있어서 세션을 자동으로 시작했어요.");
    this.writeCfg?.();
    return s;
  }
  start() {
    if (this.session) return this.session;
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    let id = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    // v0.47.3: a save switch ends one session and starts the next in the same second - never reuse an id
    for (let n = 2; fs.existsSync(path.join(this.store.dir, "sessions", `${id}.json`)) || this.lastSessionId === id; n++) id = id.replace(/(-\d{6})(-\d+)?$/, `$1-${n}`);
    this.lastSessionId = id;
    this.session = { id, saveId:this.store.saveMeta?.[this.cfg.world]?.saveId, startedAt: Date.now(), world: this.cfg.world, entries: [], n: 0, lines:0, usage: { calls:0, models:{} } };
    fs.mkdirSync(path.join(this.store.dir, "audio", id), { recursive: true });
    if (this.cfg.game.mode === "general") this.playing(this.store.factGame(), this.film.on);
    this.saveMeta();
    this.pending = [];
    this.late.begin();
    this.startGame();
    this.eyes.start();
    this.outsideGists();
    this.emit("status", this.status());
    return this.session;
  }

  /** v0.105.4: which games were streamed in this session, for its summary and the history. */
  playing(game, film = false) {
    const s = this.session, name = String(game || "").trim();
    if (!s || !name || s.game === name) return;
    const talked = s.game && s.entries.some((e) => e.kind !== "system" && e.t >= s.gameAt);
    if (s.game && !talked) s.games = s.games.filter((g) => g !== s.game || s.gameBefore);   // only picked, never played
    s.gameBefore = (s.games || []).includes(name);
    s.games = [...new Set([...(s.games || []), name])].slice(-8);
    s.game = name; s.gameAt = Date.now();
    if (film) s.films = [...new Set([...(s.films || []), name])].slice(-8);   // v0.119.0
    if (talked) this.add({ kind: "event", type: "watch", text: (film ? "이제 볼 것 · " : "게임을 바꿈 · ") + name });
    this.saveMeta();
  }

  stop() {
    this.watch.cancel();
    this.eyes.stop();
    if (this.pz.timer) this.pz.stop();
    if (this.sims.timer) this.sims.stop();
    if (this.tale.timer) this.tale.stop();
    if (this.film.timer) this.film.stop();
    this.story.flush();
    try { this.alongFlush(); } catch {}   // v0.60.0: picks on the way not written yet
    try { this.modBrain?.res?.save(true); } catch {}   // v0.38: the resource map is written at most once a minute; now for sure
    if (!this.session) return null;
    const s = this.session;
    clearTimeout(this.timer); this.timer = null; this.dueAt = 0;
    this.tail?.stop(); this.tail = null;
    clearInterval(this.watchTimer); this.watchTimer = null; this.image = null;
    this.gameStatus = { ok: false, message: "세션이 끝났어요." };
    s.endedAt = Date.now();
    this.saveMeta();
    this.session = null;
    this.pending = [];
    this.emit("status", this.status());
    // Memories of this session, written in the background (skipped for very short sessions).
    const talk = s.entries.filter((e) => (e.kind === "line" && e.via !== "watch") || e.kind === "user").length;
    if (this.cfg.director.autoDigest !== false && (talk >= 8 || talk && s.entries.some((e) => e.film)) && this.conn("summary")) {
      const pending = this.digesting = this.digest(s.id)
        .then((r) => { if (!r?.dropped) this.notice("info", `이번 세션을 기억했어요: 장면 ${r.scenes}개, 요약 갱신.`); })
        .catch((e) => this.notice("warn", "세션 기억 만들기 실패: " + e.message))
        .finally(() => { if (this.digesting===pending) this.digesting = null; });
    }
    return s.id;
  }

  startGame() {
    this.workLinkQuiet = false;
    if (this.side) {
      this.stateRaw = null; this.gameState = null; this.gameNow = null;
      this.lastAlive = 0;
      return this.side.start();
    }
    if (this.cfg.game.mode === "general") {
      this.gameStatus = { ok: true, message: this.film.on ? "같이 보기 · " + this.film.title : "스트리밍 · 캐릭터는 관전만 해요", general: true };
      this.story.reset(); this.tale.start(); this.film.start(); this.story.retry();   // v0.103.0
      return;
    }
    this.story?.reset();   // v0.98.0
    const mc = this.cfg.game.minecraft;
    let file = String(mc.logPath || "").trim();
    if (!file) file = findLogs(mc.instancesRoot, mc.extraGameDirs)[0]?.path || "";
    if (!file) {
      this.gameStatus = { ok: false, message: "마인크래프트 로그를 찾지 못했어요. '게임 연결'에서 폴더를 확인해 주세요. (채팅은 이 화면에서 계속 할 수 있어요)" };
      return;
    }
    const playerName = mc.playerName || guessPlayer(file);
    this.gameStatus = { ok: true, message: "게임 로그 연결 중", file, playerName, seen: 0, chats: 0, last: "" };
    const opts = { playerName, ignore: mc.ignore, names: this.activeCharacters().map((c) => c.name) };
    this.tailOpts = opts;   // v0.47.3: names follow cast changes during the session
    this.tail = new LogTail(file, opts, (ev) => {
      this.gameStatus.seen++;
      if (ev.type === "chat") this.gameStatus.chats++;
      this.gameStatus.last = `${ev.time} ${ev.type === "chat" ? "내 채팅" : ev.type === "other-chat" ? ev.who : "게임"}: ${ev.text}`.slice(0, 120);
      if (ev.type === "advancement" || /dragon|wither|드래곤|위더/i.test(ev.text || "")) (this.bossLines ||= []).push(String(ev.text || "").slice(0, 200));   // v0.47.1
      try { this.modBrain?.moments?.bossGoals(); } catch {}   // v0.94.7
      if (ev.type === "advancement") { try { this.story?.advance(ev.text, opts.playerName); } catch (e) { this.log("hub", `story: ${e.message}`); } }   // v0.98.0
      if (ev.type === "advancement" && this.modCharacters().length) { try { this.modBrain?.moments?.onAdvancement(ev.text); } catch {} }   // v0.50.0
      this.gameEvent(ev);
      this.emit("status", this.status());
    }, (st) => {
      this.gameStatus = { ...this.gameStatus, ...st };
      this.emit("status", this.status());
    });
    this.tail.onReset = () => {
      if (mc.playerName) return;
      const again = guessPlayer(file);
      if (again) { opts.playerName = again; this.gameStatus.playerName = again; }
      this.emit("notice", { level: "info", text: "게임이 다시 시작된 걸 확인했어요. 새 로그를 이어서 읽어요." });
    };
    this.tail.onGrow = () => { this.lastAlive = Date.now(); };
    // v0.38.1: "queue for UUID=… name=Steve adding event=Info: Command feedback: @mine oak_log 64 FAILED …" - when two
    // events queue up the mod asks once with the newest; the report is lost unless the hub reads it here
    this.tail.onRaw = (line) => {
      // v0.98.0: an animal the player named has died (written by the game itself for everything with a name)
      if (/\]: Named entity /.test(line)) { const gone = this.story?.animalDied(line); if (gone) this.add({ kind: "event", type: "note", text: gone }); return; }
      const lp = /\]: (\S+) (?:left the game|lost connection)/.exec(line);
      if (lp && (!this.gameStatus?.playerName || lp[1].toLowerCase() === String(this.gameStatus.playerName).toLowerCase())) { try { this.playerLeft(); } catch (e) { this.log("hub", `player left: ${e.message}`); } }
      if (Date.now() - (this.leftAt || 0) < 20_000 && /Dismissed companion: |adding event=Info: Command feedback: @|\[StepExecution\]/.test(line)) return;
      const m = /name=(\S+) adding event=(Info: Command feedback: @[\s\S]*)$/.exec(line);
      if (m) this.modBrain?.logFeedback?.(m[1], m[2].trim());
      // v0.41.1: every event the mod queues for a companion (chat, notes, reports) - a companion whose events pile up
      // and is never asked is "deaf" (11-29 23:35-23:43 Steve and Alex after the nether trip)
      const q = /queue for UUID=(\S+) name=(\S+) adding event=([\s\S]*)$/.exec(line);
      if (q) this.modBrain?.queuedFor?.(q[2], q[1], q[3]);
      // v0.46.1: the player sent a companion away (Player2NPC's dismiss) - the hub must not bring it back by itself
      const dm = /Dismissed companion: (\S+) for player/.exec(line);
      if (dm) { try { this.modBrain?.markDismissed?.(dm[1], "dismissed in the game"); } catch (e) { this.log("hub", `dismiss: ${e.message}`); } }
      // v0.46.4: Player2NPC refused a summon because the saved state was "unavailable or rejected" (12-05 03:46: a
      // NaN head_yaw in Steve / Noor / Sunny's inventory.dat) -> repair the files, ask the player to summon again
      const fc = /Failed to establish canonical companion for owner=\S+ characterId=(\S+)/.exec(line);
      if (fc) this.p2nRepair(fc[1], true);
      // v0.46.4: the world is closed and saved -> the player's own copy of the dismissed companions (ForgeData in
      // level.dat / playerdata) can be repaired now (while the world is open the game keeps and rewrites it)
      if (/All dimensions are saved/.test(line)) setTimeout(() => { try { this.p2nRepairClosed(); } catch (e) { this.log("hub", `state repair: ${e.message}`); } }, 3000);
      // v0.42: PlayerEngine started its unstuck routine for a companion. In water that routine is GetOutOfWaterTask,
      // whose shore search froze the server (12-03 18:40:30 Noor): the game script takes it out of the water first
      const u = /CHAIN-CHANGE controller=(\S+) \([^)]*\): .*-> Unstuck Chain/.exec(line);
      if (u && mc.underwaterSave !== false) {
        const k = u[1].toLowerCase(), now = Date.now();
        this.unstuckAt ||= new Map();
        if (now - (this.unstuckAt.get(k) || 0) > 4_000) { this.unstuckAt.set(k, now); this.pushOp({ op: "dryNow", name: u[1] }); }
      }
      { const cc = (this.craftCtx ||= { item: "", at: 0, wood: false, ext: [], progressing: null });
        let m2;
        if ((m2 = /held logs: (.*)$/.exec(line))) { cc.wood = !/\(none\)/.test(m2[1]); cc.at = Date.now(); }
        else if ((m2 = /held planks: (.*)$/.exec(line))) { if (!/\(none\)/.test(m2[1])) cc.wood = true; cc.at = Date.now(); }
        else if ((m2 = /external#\d+ ([a-z0-9_:]+) x (\d+)/.exec(line))) { const id = m2[1].replace(/^minecraft:/, ""); const existing = cc.ext.find(e => e.id === id);
          if (existing) existing.n = Number(m2[2]) || 1;
          else cc.ext.push({ id, n: Number(m2[2]) || 1 }); cc.at = Date.now(); }
        else if ((m2 = /COLLECT stall: .*progressing=(true|false)/.exec(line))) { cc.progressing = m2[1] === "true"; cc.at = Date.now(); } }
      const rb = /resolveBudget requirements=\[([a-z0-9_:]+) x\d+/.exec(line);
      if (rb) {
        const item = rb[1].replace(/^minecraft:/, ""), now = Date.now();
        // Each budget is followed by its own evidence. Only use a completed, recent block for this item.
        const last = this.craftCtx;
        const prior = last?.item === item && now - last.at < 5000 ? last : null;
        this.craftCtx = { item, wood: false, ext: [], progressing: null, at: now };
        this.craftLines ||= new Map();
        const list = (this.craftLines.get(item) || []).filter((t) => now - t < 10_000);
        list.push(now);
        this.craftLines.set(item, list);
        if (list.length >= 30) { this.craftLines.set(item, []); try { this.modBrain?.craftLoop?.(item, prior); } catch (e) { this.log("hub", `craft loop guard: ${e.message}`); } }
      }
      // v0.41.2: the "unreachable source" loop that lags the server (≥ 60 lines in 5 s)
      if (line.includes("EllieGPS Breakdown") && line.includes("sufficiency=0")) {
        const now = Date.now();
        // v0.42.5: also a steady ~10 lines a second for 15 s (12-04 13:35-13:37 Zuri's "get fishing_rod 1": 50 lines per
        // 5 s never reached 60, while the server fell 16-17 s behind) - the server is already lagging, so fewer lines come
        this.gpsLines = (this.gpsLines || []).filter((t) => now - t < 15_000); this.gpsLines.push(now);
        const last5 = this.gpsLines.filter((t) => now - t < 5_000).length;
        if (last5 >= 60 || this.gpsLines.length >= 100) {
          const since = this.gpsLines[0], cc = this.craftCtx;
          this.gpsLines = [];
          const item = cc?.item && now - cc.at < 1500 ? cc.item : "";
          try { this.modBrain?.gpsSpam?.({ item, since, dim: /\[dim=([^\]]+)/.exec(line)?.[1] }); }
          catch (e) { this.log("hub", `gps guard: ${e.message}`); }
        }
      }
    };
    this.tail.start(200);
    this.statePrev = null; this.stateAt = {}; this.shotSeen = Date.now(); this.shotPending = ""; this.evLast = undefined; this.reportFrom = Date.now();
    this.shotsAfter = hasChatScript(path.dirname(path.dirname(file)), true) ? Infinity : 0;
    try {
      const dir=path.dirname(path.dirname(file));
      const selectedFallback=mc.modBridge && syncCommandFallback(this.store,dir);
      const ms=readModSettings(dir);
      // v0.36.3: the old "raise ragTopK to 40" advice is reversed - the hub lists the commands itself, and the mod's long
      // command help pushed the chat history out of its 24k request cap
      // v0.39: the user lowered ragTopK to 12 and still saw this ("I cut it to 12 and it still says too many commands"):
      // the count is not the problem, the fallback switch is - say so plainly
      if (mc.modBridge && ms.available && ms.values.ragFallbackToFullList === true && selectedFallback!==true && mc.compactCommands !== false) this.notice("info", `명령 설명 수(지금 ${Number(ms.values.ragTopK) || "?"}개)는 괜찮은데, '명령을 못 고르면 전체 명령 설명을 넣기'가 켜져 있어요. 이게 켜져 있으면 모드가 내 말과 맞는 명령을 못 찾을 때마다 23개 설명 전부(약 2만 3천 자)를 넣어서 동료 대화 기록이 잘려요. 게임을 끈 상태에서 '게임 연결' → 몸 모드 설정에서 그 스위치 하나만 꺼 주세요.`);
      if (false) this.notice("warn", `이 게임의 몸 모드는 명령을 ${ms.values.ragTopK}개만 보여 줘서 한국어로 시키면 '입어/줘' 같은 명령을 못 찾을 수 있어요. 게임을 끈 상태에서 '게임 연결' → 몸 모드 설정의 '모델에게 보여 줄 명령 수'를 40으로 올려 주세요.`);
    } catch {}
    this.watchTimer = setInterval(() => { try { this.watchGame(); } catch (e) { console.error(e); } }, 3000);
    this.watchTimer.unref?.();
  }

  metaFile(id) { return path.join(this.store.dir, "sessions", id + ".json"); }
  logFile(id) { return path.join(this.store.dir, "sessions", id + ".jsonl"); }
  saveMeta() {
    const s = this.session;
    if (!s) return;
    const meta = { id: s.id, saveId:s.saveId, startedAt: s.startedAt, endedAt: s.endedAt || null, world: s.world, lines: s.lines ?? s.entries.filter((e) => e.kind === "line").length, entries: s.entries.length, digest: s.digest || "", ...(s.games?.length ? { games: s.games } : {}), ...(s.films?.length ? { films: s.films } : {}), ...(s.scenes ? { scenes: s.scenes } : {}), ...(s.recap?.text ? { recap: s.recap } : {}) };
    meta.usage=s.usage;
    writeJson(this.metaFile(s.id),meta);
  }

  /**
   * v0.37: a routine note (waiting below / following again, out of the water, fence footing, summoned, pockets tidied)
   * at most once per ms for the same key. 11-28 19:57-20:44 such notes came every few seconds (20 in a row for one
   * companion) and filled the session and the companions' recent talk.
   */
  noteOnce(key, text, ms = 60_000) {
    this.noteSeen ||= new Map();
    const at = this.noteSeen.get(key) || 0;
    if (Date.now() - at < ms) return false;
    this.noteSeen.set(key, Date.now());
    this.add({ kind: "event", type: "note", text });
    return true;
  }
  add(entry) {
    const s = this.session;
    if (!s) return null;
    const full = { n: ++s.n, t: Date.now(), ...entry };
    // Where the player was (for memories that happened "here"); only when the game script reported recently.
    const st = this.stateRaw;
    if (!full.pos && st && Number.isFinite(st.x) && Date.now() - (st.at || 0) < 30_000) full.pos = { x: Math.round(st.x), y: Math.round(st.y), z: Math.round(st.z), dim: st.dimension || "" };
    s.entries.push(full);
    if (full.kind==="line" && s.lines!=null) s.lines++;
    fs.appendFileSync(this.logFile(s.id), JSON.stringify(full) + "\n");
    this.emit("entry", full);
    this.translate.seen(full);
    if (full.kind === "line" && full.via !== "mod" && full.via !== "game") { try { this.pushGameChat(full); } catch {} }
    return full;
  }
  // An accepted order and its confirmed start share a single position in the session.
  updateEvent(entry, patch) {
    const s = this.session;
    if (!s || entry.kind !== "event" || s.entries[entry.n - 1] !== entry) return null;
    fs.appendFileSync(this.logFile(s.id), JSON.stringify({ n: entry.n, patch }) + "\n");
    Object.assign(entry, patch);
    this.emit("eventUpdate", { sessionId: s.id, entry });
    return entry;
  }

  // ---------- input ----------
  userSay(text, via = "hub") {
    text = String(text || "").trim().slice(0, 1000);
    if (!text) return;
    if (!this.session) this.start();
    if (this.cfg.game.mode === "zomboid") {
      if (this.pz.shortcut(text)) return;
      if (!this.directedCharacters().length) return this.notice("warn","캐릭터에서 함께할 친구를 골라 주세요.");
      this.story.fact("talk", `${this.cfg.userName || "플레이어"}의 말 · ${text}`);
      this.pending.push(this.add({kind:"user",via,text}));
      this.schedule(3);
      return;
    }
    this.lastAlive = Date.now();
    if (this.cfg.game.mode === "sims" && !this.directedCharacters().length) return this.notice("warn",this.activeCharacters().length ? "지금 여기에는 들을 사람이 없어요. 이웃은 게임에서 같은 장소에 있을 때만 대답해요." : "캐릭터에서 함께할 친구를 켜 주세요.");
    if (this.cfg.game.mode === "general" || this.cfg.game.mode === "sims") {
      if (this.tale.on) this.story.fact("talk", `${this.cfg.userName || "플레이어"}의 말 · ${text}`);
      this.film.heard();
      this.pending.push(this.add({kind:"user",via,text}));
      this.schedule(3);
      return;
    }
    if (this.chatCommand(text)) { this.add({ kind: "event", type: "note", text: `명령: ${text}` }); return; }
    const marker = this.cfg.game.minecraft.holdMarker;
    const held = isHeld(text, marker);
    this.pending.push(this.add({ kind: "user", via, text: held ? unhold(text, marker) : text, held: held || undefined }));
    if (via === "hub") this.pushModInbox(text);   // typed in the hub: the in-game companions should hear it too
    // v0.50.0: "저기 봐" in the game chat -> everyone near turns to look where the player looks (the answer itself comes as usual)
    if (via === "game" && this.cfg.game.minecraft.pingOnLook !== false && LOOK_RE.test(String(text || "")) && this.modCharacters().length) { try { this.pushOp({ op: "ping", quiet: true }); } catch {} }
    try { this.modBrain?.playerSaid?.(text, via); } catch {}
    try { this.farHear(text); } catch {}
    try { this.climbWords(text); } catch {}
    // v0.29: "가져가" / "take what you need": for 5 minutes the companions may borrow anything from the player's pockets
    if (TAKE_OK_RE.test(String(text || "")) && !/(지\s*마|말아|don'?t|do not)/i.test(String(text || ""))) { this.takeOk = Date.now() + 5 * 60_000; this.log("hub", "the companions may take from the player's pockets for 5 minutes"); }
    if (held) return;   // more is coming: answer when the line without the marker arrives
    this.schedule(3);
  }

  /** From a game adapter: { type, text, who? } */
  gameEvent(ev) {
    if (!this.session || !ev?.text) return;
    this.lastAlive = Date.now();
    const react = this.cfg.director.reactTo;
    const type = IMPORTANCE[ev.type] ? ev.type : "other";
    if (type === "chat") {
      if (!react.chat) { try { this.modBrain?.playerSaid?.(ev.text, "game"); } catch {} return undefined; }   // v0.32: player first / prefetch still need it
      return this.userSay(ev.text, "game");
    }
    if (type === "other-chat") {
      // A line said in game chat by one of our characters (body mod). Keep one copy, as their own line.
      const character = this.activeCharacters().find((c) => c.name.toLowerCase() === String(ev.who || "").toLowerCase());
      if (character) {
        const said = String(ev.text).replace(/\[bl:[a-z_]+\]/gi, " ").replace(/\s+/g, " ").trim().slice(0, 1200);
        if (!said) return;
        const session = this.session;
        const dup = () => session.entries.slice(-48).some((e) => e.kind === "line" && e.characterId === character.id && Date.now() - e.t < 30_000 && sameSpeech(e.text, said));
        if (dup()) return;
        const put = () => {
          if (this.session !== session || dup()) return;
          const own = this.modBrain?.lastSaid?.get(character.name.toLowerCase());
          const mine = own && Date.now() - own.at < 90_000 && sameSpeech(own.text, said) ? own.text.slice(0, 1200) : "";
          const entry = this.add({ kind: "line", who: character.name, characterId: character.id, text: mine || said, via: "game" });
          this.pending.push(entry);
          if (mine && this.cfg.game.minecraft.voiceGameLines !== false) { try { this.queueSpeech(session, entry, character); } catch (e) { this.log("hub", `voice of a game line: ${e.message}`); } }
          if (this.directedCharacters().length) this.schedule(2);
        };
        // The first copy wins. modSpeech reuses this entry even while its audio is still being made.
        const wait = Number(this.cfg.game.minecraft.echoWaitMs ?? 0);
        if (character.embodied && wait > 0) { const t = setTimeout(put, Math.min(15_000, wait)); t.unref?.(); }
        else put();
        return;
      }
    }
    if (type === "other" && !react.other) return;
    const entry = this.add({ kind: "event", type, who: ev.who, text: String(ev.text).slice(0, 300) });
    this.pending.push(entry);
    if (this.pending.length > 40) this.pending.splice(0, this.pending.length - 40);
    const wanted = type === "other-chat" ? react.chat : react[type];
    if (wanted && IMPORTANCE[type] >= 2) this.schedule(IMPORTANCE[type]);
  }

  // ---------- when to call ----------
  callsLastHour() {
    const cut = Date.now() - 3600_000;
    this.callTimes = this.callTimes.filter((t) => t > cut);
    return this.callTimes.length;
  }

  schedule(importance) {
    const now = Date.now();
    const cooldown = importance >= 3 ? 0 : Math.max(0, this.lastCallAt + this.cfg.director.cooldownSec * 1000 - now);
    const due = now + Math.max(DEBOUNCE_MS, cooldown);
    if (this.timer && this.dueAt <= due) return;   // something earlier is already planned
    clearTimeout(this.timer);
    this.dueAt = due;
    this.timer = setTimeout(() => { this.timer = null; this.dueAt = 0; this.run(); }, due - now);
  }

  /** v0.92.0: temporary build_plan projects whose time is up are taken down (once the game is connected). */
  planExpiry(now = Date.now()) {
    if (!this.stateRaw?.at || Date.now() - this.stateRaw.at > 60_000) return 0;
    const life = this.store.life();
    let n = 0;
    for (const pl of life.places || []) {
      if (pl.todo && pl.cleanup?.minutes && !pl.expires && now - pl.todo.at > (pl.cleanup.minutes + 60) * 60_000) { pl.blocks = todoBlocks(pl.todo); delete pl.todo; pl.expires = now; }   // v0.171.0: a temporary one that was never finished
      if (!pl.expires || pl.expires > now || !pl.blocks?.length) continue;
      if (pl.unbuildOp && now - (pl.unbuildAt || 0) < 5 * 60_000) continue;
      const id = this.pushOp({ op: "unbuild", name: pl.owner || "", label: pl.name.replace(/^.*?'s\s+/, "").replace(/ \(-?\d+, -?\d+\)$/, ""), blocks: pl.blocks, dim: pl.dim || "", x: pl.x, y: pl.y, z: pl.z, why: "temp", noReturn: !!(pl.prop || pl.free) });
      if (id) { pl.unbuildOp = id; pl.unbuildAt = now; n++; }
    }
    if (n) this.store.saveLife();
    return n;
  }
  /**
   * v0.128.1: how long it may be quiet while the screen is shared. Whoever chose a time gets that time; only the untouched
   * default keeps the quicker pace of a stream. idlePicked / talkPicked is set by the page when the player picks the default itself.
   */
  quietShared(minutes) {
    const side = this.side, base = side ? this.cfg.game.sims?.talkMinutes : this.cfg.director.idleMinutes;
    const picked = side ? this.cfg.game.sims?.talkPicked : this.cfg.director.idlePicked, usual = side ? DEFAULT_CONFIG.game.sims.talkMinutes : DEFAULT_CONFIG.director.idleMinutes;
    return picked === true || Number(base ?? usual) !== usual ? minutes : Math.min(minutes, 1.5);
  }
  idleCheck() {
    // v0.95.3: Zomboid has its own, shorter pace; typing hardly fits that game, so the companion keeps the talk going
    const minutes = this.side ? this.side.talkMinutes() : Number(this.cfg.director.idleMinutes) || 0;
    if (!this.session || !minutes || this.busy || this.timer) return;
    const now = Date.now();
    if (this.cfg.game.mode !== "minecraft") {
      // v0.94.5: these modes have no log that shows the player is there. Zomboid never counted as alive (no idle talk
      // at all) and streaming only for a moment after a chat line.
      if (this.watch.controller || this.film.on) return;   // a film sets its own pace
      const said = this.session.entries.findLast((e) => e.kind === "user" || e.kind === "line")?.t || 0;
      const side = this.side;
      const quietSince = Math.max(this.lastCallAt, this.session.startedAt, said, side ? side.connectedAt || 0 : 0);
      const here = side ? side.calm() : now - Math.max(this.lastAlive || 0, this.session.startedAt, this.watch.seenAt || 0) < 30 * 60_000;
      const streaming = this.watch.live && ["general","sims"].includes(this.cfg.game.mode);
      if ((here || streaming) && now - quietSince >= (streaming ? this.quietShared(minutes) : minutes) * 60_000) this.run(true);
      return;
    }
    const quietFor = now - Math.max(this.lastCallAt, this.session.startedAt);
    const gameAlive = now - this.lastAlive < minutes * 2 * 60_000; // nothing happening at all = probably away
    if (quietFor >= minutes * 60_000 && gameAlive) this.run(true);
  }

  // No heartbeat can also mean a pause menu or loading screen. Do not diagnose a
  // crash, teleport, kill the game or count failures from an old snapshot.
  watchWorkLink(cur) {
    const last = this.stateRaw?.at, now = Date.now();
    const quiet = Boolean(this.cfg.game.minecraft.modBridge && last && last >= (this.session?.startedAt || 0)-5000 &&
      last > (this.leftAt || 0) && now-last >= 30000 && !(cur?.at > last) && this.store.characters.some(c=>c.enabled!==false && c.embodied));
    const held = this.modBrain?.heldWork?.().map(x=>x.name).join("\n") || "";
    if (!!this.workLinkQuiet===quiet && (this.heldNames || "")===held) return;
    this.heldNames=held;
    if (this.workLinkQuiet && !quiet) {
      this.modBrain?.jobProg?.clear();
      this.modBrain?.gotoSeen?.clear();
    }
    this.workLinkQuiet=quiet;
    this.emit("status",this.status());
  }
  setWorkHold(pause, arg = "") {
    const mb = this.modBrain;
    const all = !arg || /^(all|다|다들|모두|전부)$/i.test(arg);
    const cast = this.store.characters.filter(c=>c.enabled!==false && c.embodied);
    const targets = all ? cast : cast.filter(c=>[c.name,...String(c.aliases||"").split(/[,，、\n]/)].some(s=>s.trim().toLowerCase()===arg.toLowerCase()));
    if (!targets.length || (!all && targets.length!==1)) {
      const msg = "작업을 제어할 동료의 이름을 확인해 주세요.";
      this.systemChat("§7[허브] "+msg+"§r"); this.notice("warn",msg); return;
    }
    const cooling = c => {
      const r = mb.workHeld(c.name)?.recovery;
      return r && !r.water;
    };
    const affected = pause ? targets : targets.filter(c=>mb.workHeld(c.name) && !cooling(c));
    if (!pause && !affected.length && targets.some(cooling)) {
      this.systemChat("§7[허브] 몸 모드에서 행동을 초기화하고 있어요. 잠시 뒤 자동으로 풀려요.§r");
      return;
    }
    for (const c of affected) {
      if (pause) mb.holdWork(c.name);
      else mb.releaseWork(c.name);
    }
    if (!pause) {
      const text=affected.length ? affected.map(c=>c.name).join(", ")+" · 작업 정지 해제. 필요한 일은 다시 부탁해 주세요." : "정지한 동료가 없어요.";
      this.systemChat("§7[허브] "+text+"§r");
      this.add({kind:"event",type:"note",text});
    }
  }
  /** Every few seconds: player state from the game script, and new screenshots (F2). */
  watchGame() {
    if (!this.session) return;
    const dir = this.instanceDir();
    if (!dir) return;
    const user = this.cfg.userName || "";
    const cur = readGameState(dir);
    this.watchWorkLink(cur);
    if (!cur && this.cfg.game.minecraft.modBridge && Date.now()-(this.commandCheckAt||0)>30000) {
      this.commandCheckAt=Date.now();
      try { syncCommandFallback(this.store,dir); } catch (err) { this.log("hub","command preference: "+err.message); }
    }
    if (!cur) { this.gameSeenFrom = 0; this.resumeArmed = false; }
    if (cur && cur.at !== this.statePrev?.at) {
      if (this.shotsAfter === Infinity && cur.at > Math.max(this.reportFrom || 0, this.leftAt || 0)) {
        this.shotsAfter = Date.now() + 10000;
      }
      this.lastAlive = Date.now();
      // v0.162.0: who stands in a house the hub knows is told so, whatever its ceiling is made of
      const houseOf = (b, dim) => { const h = b && this.modBrain?.houseAt?.(Math.floor(b.x), Math.floor(b.y), Math.floor(b.z)); return h && (!h.dim || !dim || h.dim === dim) ? h.name : ""; };
      this.gameState = { at: Date.now(), text: summarizeState(cur, user, houseOf) };
      this.senses = companionSenses(cur, user, houseOf);
      this.busyNow = companionBusy(cur);
      if (cur.opsRead > (this.stateRaw?.opsRead || 0)) {
        const received = (this.modOps || []).filter((op) => op.id > (this.stateRaw?.opsRead || 0) && op.id <= cur.opsRead);
        if (received.length) this.log("hub", `game read ops through ${cur.opsRead} (${received.length} ops; last delivery ${Math.max(0, cur.opsReadAt - cur.opsRead)} ms)`);
      }
      if (this.opWaitAt && cur.opsRead >= this.opWaitAt) this.opWaitAt = this.modOps?.find((o) => !o.undelivered && o.id > cur.opsRead && /^(give|cmd|tp|build)$/.test(o.op))?.id || 0;
      this.stateRaw = cur;
      this.sensesAt = Date.now();
      // v0.57.3: the backpack chips on the play screen follow what is in the packs
      try { const pk = JSON.stringify(this.packsList()); if (pk !== this.packsSent) { this.packsSent = pk; this.emit("status", this.status()); } } catch {}
      try { const qk = JSON.stringify(cur.quests?.open || null) + (cur.quests?.done ?? ""); if (qk !== this.questsSent) { this.questsSent = qk; this.emit("status", this.status()); } } catch {}   // v0.59.0
      try { this.worldWatch(cur); } catch (e) { this.log("hub", `world link: ${e.message}`); }   // v0.47.3
      if (!this.worldAsk && this.modBrain && (!this.statePrev || this.rationWorld !== this.cfg.world || this.rationHunger !== this.modHunger())) {
        this.modBrain.pauseRations?.();
        this.rationWorld = this.cfg.world;
        this.rationHunger = this.modHunger();
      }
      // v0.31: chests at the base, from the game script's last look-over
      if (cur.baseChests && cur.baseChests.at !== this.chestScanAt && this.cfg.game.minecraft.baseChests !== false && !this.worldAsk) {
        this.chestScanAt = cur.baseChests.at;
        try {
          const life = this.store.life();
          let zones = [];
          try { zones = protectZones(life.places); } catch {}
          const r = mergeScan(life.chests, cur.baseChests, zones);
          if (r.added || r.changed || r.removed) { this.store.saveLife(); this.emit("life", { life }); this.log("hub", `base chests: ${Object.keys(life.chests).length} known (${r.added} new, ${r.changed} changed, ${r.removed} gone)`); }
        } catch (e) { this.log("hub", `base chests: ${e.message}`); }
      }
      this.gameStatus.state = true;
      if (this.cfg.director.reactTo.state !== false) {
        const gap = Math.max(30, Number(this.cfg.director.stateCooldownSec) || 180) * 1000;
        for (const ch of stateChanges(this.statePrev, cur, user, { rareSeen: (this.rareSeen ||= {}) })) {
          const kind = ch.kind.split(":")[0];
          if (Date.now() - (this.stateAt[kind] || 0) < (kind === "biome" ? gap * 2 : gap)) continue;
          this.stateAt[kind] = Date.now();
          this.gameEvent({ type: "state", text: ch.text });
        }
      }
      // v0.32: what the player handed a companion; companions that wandered off on their own job
      try { this.modBrain?.giftWatch?.(this.statePrev, cur); this.modBrain?.giftTick?.(); } catch (e) { this.log("hub", `gift watch: ${e.message}`); }
      try { this.modBrain?.leashCheck?.(cur); } catch (e) { this.log("hub", `leash: ${e.message}`); }
      try { this.modBrain?.gearCheck?.(cur); } catch (e) { this.log("hub", `gear: ${e.message}`); }
      try { this.modBrain?.jobWatch?.(cur); } catch (e) { this.log("hub", `job watch: ${e.message}`); }
      try { this.modBrain?.gotoWatch?.(cur); } catch (e) { this.log("hub", `goto watch: ${e.message}`); }
      try { this.modBrain?.planWatch?.(cur); } catch (e) { this.log("hub", `plan watch: ${e.message}`); }
      try { this.modBrain?.sortWatch?.(cur); } catch (e) { this.log("hub", `sort watch: ${e.message}`); }
      try { this.modBrain?.dismissWatch?.(cur); } catch (e) { this.log("hub", `dismiss watch: ${e.message}`); }
      try { this.modBrain?.roomSweep?.(cur); } catch (e) { this.log("hub", `room sweep: ${e.message}`); }
      try { this.modBrain?.signSweep?.(cur); } catch (e) { this.log("hub", `sign sweep: ${e.message}`); }
      try { this.p2nRepair(); } catch (e) { this.log("hub", `state repair: ${e.message}`); }
      try { this.modBrain?.strayWatch?.(cur); } catch (e) { this.log("hub", `stray watch: ${e.message}`); }
      try { this.modBrain?.orderTick?.(cur); } catch (e) { this.log("hub", `orders: ${e.message}`); }
      try { this.modBrain?.deafWatch?.(cur); } catch (e) { this.log("hub", `deaf watch: ${e.message}`); }
      try { this.modBrain?.idleWatch?.(cur); } catch (e) { this.log("hub", `idle watch: ${e.message}`); }
      // v0.49.0: tag-along moments, follow ending, the building-spot question
      if (!this.worldAsk) { try { this.modBrain?.along?.tick(this.statePrev, cur); } catch (e) { this.log("hub", `tag-along: ${e.message}`); } }
      try { this.story?.tick(this.statePrev, cur); } catch (e) { this.log("hub", `story: ${e.message}`); }   // v0.98.0
      if (!this.worldAsk) { try { this.modBrain?.moments?.tick(this.statePrev, cur); } catch (e) { this.log("hub", `moments: ${e.message}`); } }   // v0.50.0
      try { this.modBrain?.site?.tick(); this.modBrain?.siteWatch?.(); } catch (e) { this.log("hub", `site: ${e.message}`); }
      // v0.35.2: remember the jobs for a game restart (only once the game told us it put everyone back: the first
      // seconds after a join must not overwrite the jobs from before)
      try {
        // (or the hub was restarted during a game: after 2 minutes of the game running it saves anyway)
        this.gameSeenFrom ||= Date.now();
        if (Date.now() - (this.leftAt || 0) > 60_000 && (this.resumeArmed || Date.now() - this.gameSeenFrom > 120_000) && Date.now() - (this.resumeSavedAt || 0) > 20_000 && this.modBrain?.snapshotJobs) {
          this.resumeSavedAt = Date.now();
          if (!this.worldAsk) this.store.write("resume.json", { world: this.cfg.world, saveId:this.store.saveMeta?.[this.cfg.world]?.saveId, mc: this.worldKey || "", at: Date.now(), jobs: { ...this.arrivals.held(), ...this.modBrain.snapshotJobs() } });
        }
      } catch (e) { this.log("hub", `resume save: ${e.message}`); }
      try {
        this.arrivals.tick(cur);
      } catch (e) { this.log("hub", `arrivals: ${e.message}`); }   // v0.94.0
      this.statePrev = cur;
    }
    // v0.32: plan progress on the play screen
    const prog = JSON.stringify([this.modBrain?.progress?.() || [], this.modBrain?.orderList?.() || []]);
    if (prog !== this.progSeen) { this.progSeen = prog; this.emit("status", this.status()); }
    this.writeCfg();
    try { this.servercoreCheck(); } catch {}   // v0.50.2
    try { this.modMemoryDefault(); } catch {}   // v0.60.0
    this.gameReports(dir);
    // v0.133.1: the join was reported before this session began (gameReports)
    if (this.missedBack && cur && !this.worldAsk) {
      const ev = this.missedBack; this.missedBack = null;
      this.log("hub", "the game had reported the join before the session began -> taken up now");
      try { this.onReport(ev); } catch (e) { this.log("hub", `late join: ${e.message}`); }
    }
    this.checkShots(dir);
    this.watchShots(dir);
  }
  watchShots(dir) {
    const shots = path.join(dir, "screenshots");
    if (this.shotWatchDir === shots) return;
    try { this.shotWatcher?.close(); } catch {}
    this.shotWatcher = null; this.shotWatchDir = shots;
    try {
      if (!fs.existsSync(shots)) fs.mkdirSync(shots, { recursive: true });
      this.shotWatcher = fs.watch(shots, (ev, name) => {
        if (name && !/\.png$/i.test(String(name))) return;
        for (const ms of [300, 700, 1300]) { const t = setTimeout(() => { try { if (this.session) this.checkShots(dir); } catch {} }, ms); t.unref?.(); }
      });
      this.shotWatcher.unref?.();
      this.shotWatcher.on?.("error", () => { try { this.shotWatcher?.close(); } catch {} this.shotWatcher = null; this.shotWatchDir = ""; });
    } catch { this.shotWatcher = null; }
  }
  checkShots(dir) {
    if (this.cfg.director.reactTo.screenshot === false || this.shotWaiting) return;
    const shots = path.join(dir, "screenshots");
    let newest = null;
    try {
      for (const name of fs.readdirSync(shots)) {
        if (!/\.png$/i.test(name)) continue;
        const st = fs.statSync(path.join(shots, name));
        if (st.mtimeMs > this.shotSeen && (!newest || st.mtimeMs > newest.mtimeMs)) newest = { file: path.join(shots, name), mtimeMs: st.mtimeMs, size: st.size };
      }
    } catch { return; }
    if (!newest) return;
    // A PNG created during login can finish writing before we get a playable world.
    if (newest.mtimeMs <= (this.shotsAfter || 0)) {
      this.shotSeen = newest.mtimeMs; this.shotPending = "";
      this.log("hub", "Skipped screenshot during world loading");
      return;
    }
    if (this.shotPending !== newest.file + newest.size) { this.shotPending = newest.file + newest.size; return; }   // wait one round until the file is fully written
    let buf = null;
    try { buf = fs.readFileSync(newest.file); } catch {}
    if (!pngComplete(buf)) {
      if (Date.now() - newest.mtimeMs < 15_000) {
        this.shotPending = "";
        if (!this.shotRetry) { this.shotRetry = setTimeout(() => { this.shotRetry = null; try { if (this.session) this.checkShots(dir); } catch {} }, 500); this.shotRetry.unref?.(); }
        return;
      }
      this.shotSeen = newest.mtimeMs; this.shotPending = "";
      this.log("hub", `screenshot ${path.basename(newest.file)} never became a whole PNG (${buf ? buf.length : 0} bytes) -> skipped`);
      return;
    }
    this.shotSeen = newest.mtimeMs; this.shotPending = "";
    this.shareScreenshot(newest.file, buf);
  }

  shareScreenshot(file, buf = null) {
    if (!this.session) return;
    try {
      const img = shotForModel(buf || fs.readFileSync(file), Number(this.cfg.director.screenshotMaxSide) || 768);
      const entry = this.add({ kind: "event", type: "screenshot", text: `${this.cfg.userName || "The player"} shared a screenshot (${img.width}x${img.height}).` });
      // v0.58.0: kept for a few minutes - "보여?" / "얼굴 있잖아" right after it gets the same picture again
      this.playerShot = { at: Date.now(), url: img.dataUrl, zoom: img.zoom, sent: 0 };
      this.modBrain?.along?.photoTaken?.();   // v0.109.0: those who came for the picture may go again
      if (this.modCharacters().length) {   // companions with a body: attach it to their next request and prompt them
        this.modImage = { at: Date.now(), url: img.dataUrl, zoom: img.zoom, by: "player" };
        this.pushModInbox("(I just took a screenshot of what I see. Take a look and tell me what you think.)");
      }
      if (this.directedCharacters().length) { this.image = img.dataUrl; this.pending.push(entry); this.schedule(3); }
    } catch (e) {
      this.emit("notice", { level: "error", text: "스크린샷을 읽지 못했어요: " + e.message });
    }
  }

  /** v0.60.0: blocks a follower took on the way, added up into one feed note (see the "along" event). */
  alongTally(ev) {
    const key = String(ev.name || "").toLowerCase();
    const t = (this.alongPick ||= new Map());
    let a = t.get(key);
    if (!a) { a = { name: ev.name, items: {}, n: 0, first: Date.now() }; t.set(key, a); }
    for (const [id, n] of Object.entries(ev.got || {})) a.items[id] = (a.items[id] || 0) + (Number(n) || 0);
    a.n++;
    clearTimeout(a.timer);
    a.timer = setTimeout(() => this.alongFlush(key), Date.now() - a.first >= 300_000 ? 0 : 60_000);
    a.timer.unref?.();
  }
  alongFlush(key) {
    const t = this.alongPick;
    const keys = key ? [key] : [...(t?.keys() || [])];
    for (const k of keys) {
      const a = t?.get(k);
      if (!a) continue;
      t.delete(k); clearTimeout(a.timer);
      const list = Object.entries(a.items).sort((x, y) => y[1] - x[1]).map(([id, n]) => `${id} x${n}`).join(", ");
      if (!list) continue;
      if (this.session) this.add({ kind: "event", type: "note", text: `${a.name}: 따라오면서 ${a.n}번 캠 (${list})` });
      this.log("hub", `${a.name}: picked up on the way (${a.n} time(s)): ${list}`);
    }
  }

  /** Names (lowercase) of companions whose current job is following the player. */
  following() { return this.modBrain ? this.modBrain.following() : []; }
  /** Refresh the small switch file the game scripts read (leaves, senses, who is following, screenshot request). */
  /** v0.174.0: saved places and what "!철거" can take down, for the preview above the chat box (newest first). */
  chatNames() {
    if (this.worldAsk) return {};
    const list = [...(this.store.life().places || [])].reverse(), names = (l) => [...new Set(l.map((p) => String(p.name || "").replace(/\s+/g, " ").trim()).filter(Boolean))].slice(0, 40);
    return { chatUndone: names((this.store.life().undone || []).map((u) => u.place)), chatPlaces: names(list), chatWorks: names(list.filter((p) => p.blocks?.length || p.todo?.cells?.length)) };
  }
  writeCfg() {
    const dir = this.instanceDir();
    if (!dir) return false;
    const ids = {};
    // v0.47.3: only the characters taking part in this save (a character taken out was still summoned back by the
    // game script: its follow job and its id stayed)
    for (const c of this.store.characters) if (c.embodied && c.enabled !== false) ids[String(c.name).toLowerCase()] = c.id;
    let protect = [], sunStorage=[], sunDeposit=[], sunGeneral=[], packSkills=false, sunBase=null, butterfly=[];
    const base=!this.worldAsk && this.cfg.game.minecraft.baseChests!==false ? this.store.life() : null;
    const chestHomes=base?.chestHomes || {}, chestLabels={};
    for (const c of Object.values(base?.chests || {})) {
      if (c.label && !c.owner) chestLabels[`${c.dim || "minecraft:overworld"}|${c.x},${c.y},${c.z}`]=c.label;
    }
    try { packSkills=this.packProfile()?.id==="sunlit"; } catch {}
    // A signed storeroom can be outside the base's terrain protection radius.
    if (!this.worldAsk && packSkills && this.cfg.game.minecraft.baseChests!==false) {
      const bins=Object.values(base?.chests||{}).filter(c=>c.dim==="minecraft:overworld" && (c.sign || c.label) && !c.owner);
      const grouped=radius=>bins.filter(c=>{
        let n=0;
        return bins.some(b=>Math.hypot(b.x-c.x,b.y-c.y,b.z-c.z)<=radius && ++n>=3);
      })
        .map(c=>[c.x,c.y,c.z]);
      sunStorage=grouped(10);
      sunDeposit=grouped(16);
      sunGeneral=Object.values(base?.chests || {}).filter(c=>!c.owner && !c.sign && !c.label && c.dim==="minecraft:overworld" &&
        sunStorage.some(([x,y,z])=>Math.hypot(c.x-x,c.y-y,c.z-z)<=10)).map(c=>[c.x,c.y,c.z]);
    }
    // v0.47.3: while the hub does not know which of its saves this Minecraft world belongs to, no other world's places are guarded
    if (!this.worldAsk) {
      try {
        const places=this.store.life().places;
        butterfly=butterflyZones(places);
        protect=protectZones(places);
        for (const zone of butterfly) {
          if (!protect.some(p=>p.x===zone.x && p.z===zone.z && p.dim===zone.dim)) protect.push(zone);
        }
        const base=packSkills && homeBase(places,{dim:"minecraft:overworld"});
        if (base) sunBase=[base.x,base.y,base.z];
      } catch {}
    }
    // v0.37.2: work zones (a marked area being filled while a companion digs for blocks elsewhere)
    this.workZones = (this.workZones || []).filter((z) => z.until > Date.now());
    for (const z of this.workZones) protect.push(z.zone);
    const caveParty = !this.worldAsk && this.stateRaw?.dimension==="society:skull_cavern"
      ? this.modBrain?.caveParty() : [];
    return writeGameCfg(dir, this.cfg, { ...this.chatNames(), workStops: (this.modBrain?.heldWork?.() || []).map(({name,at,until})=>({name,at,until})), evRead: this.evLast, chestHomes, chestLabels, caveParty, sunGeneral, sunStorage, sunDeposit, sunBase, butterfly, following: this.following(), company: this.modBrain?.companyTargets?.() || {}, trip: this.modBrain?.trip?.cfg(), followTo: this.modBrain?.followTargets() || {}, roles: Object.fromEntries((this.modBrain?.embodied?.() || []).map(c=>[c.name.toLowerCase(),this.modBrain.modeFor(c)])), roam: this.modBrain?.roamers?.() || [], restUntil: this.modBrain?.moments?.restUntil?.() || {}, shot: this.shotId, acts: this.acts || [], modHunger: this.modHunger(), skins: this.skinMap(), protect, charIds: ids, arriving: this.arrivals.names(), vibes: this.modBrain?.vibeMap?.() || {}, progress: this.modBrain?.progressText?.() || "", jobItems: this.modBrain?.jobItems?.() || {}, swimTo: this.modBrain?.swimTargets?.() || {}, climb: Object.fromEntries([...this.climb].filter(([, t]) => t > Date.now())), ownChests: this.modBrain?.ownChestList?.() || [], freeChests: this.modBrain?.freeChestList?.() || [], nameColors: this.nameColorMap(), protectMobs: this.protectMobs(), packSkills, typing: this.modBrain?.typingList?.() || [], matchNames: this.modBrain?.present?.().map(c => c.name) || [], countKills: Boolean(this.modBrain?.moments?.contest?.it?.kills || this.modBrain?.tracksKills?.()) });
  }
  /** v0.50.2: mob ids (regexes) the companions never hurt - the user's list + the pack's livestock (Sunlit: splendid slimes). */
  protectMobs() {
    const mc = this.cfg.game.minecraft;
    const own = String(mc.protectMobs || "").split(/[\s,]+/).filter(Boolean);
    let pack = [];
    try { const pr = this.packProfile(); if (pr && mc.packLivestock !== false) pack = PACK_PROFILES[pr.id]?.protectMobs || []; } catch {}
    return [...new Set([...own, ...pack])].filter((r) => { try { new RegExp(r); return true; } catch { return false; } }).slice(0, 20);
  }
  modMemoryDefault() {
    const dir = this.instanceDir();
    const mc = this.cfg.game.minecraft;
    if (!dir || this.cfg.game.mode === "general" || mc.modMemoryDefault === false) return null;
    const key = path.basename(dir);
    const done = Array.isArray(mc.modMemoryDefaulted) ? mc.modMemoryDefaulted : [];
    if (done.includes(key)) return null;
    const ms = readModSettings(dir);
    if (!ms.available) return null;   // the mod has not run in this game yet: try again later
    const on = ["enableGraphRagMemory", "enableCompanionMood"].filter((k) => ms.values[k] !== false);
    if (on.length) {
      writeModSettings(dir, { enableGraphRagMemory: false, enableCompanionMood: false });
      this.log("hub", `${key}: the body mod's own memory / mood switched off (${on.join(", ")}) - the hub's memory is used; from the next game start`);
      this.notice("info", `'${key}'의 몸 모드 자체 기억 · 기분을 껐어요 (모델 호출이 줄고, 지난 월드 얘기가 섞이지 않아요). 게임을 다시 켜면 적용돼요. 다시 켜려면 '게임 연결 → 몸 모드 설정'에서요.`);
    }
    mc.modMemoryDefaulted = [...done, key];
    this.store.saveConfig();
    return on;
  }
  servercoreCheck() {
    const dir = this.instanceDir();
    if (!dir || this.cfg.game.minecraft.servercoreFix === false || (this.scChecked ||= new Set()).has(dir)) return null;
    this.scChecked.add(dir);
    const st = servercoreStatus(dir);
    if (!st.found || st.ok) return st;
    try {
      if (servercoreFix(dir)) {
        this.log("hub", `${path.basename(dir)}: ServerCore activation range slowed the companions far from the player -> ${"player2npc:aicompanion"} added to its excluded-entity-types (from the next game start, or /servercore reload)`);
        this.notice("warn", `'${path.basename(dir)}'의 ServerCore 설정 때문에 동료가 나한테서 16칸 넘게 떨어지면 1초에 한 번만 움직였어요(팩 업데이트가 설정을 되돌림). 허브가 고쳐 뒀어요 - 게임을 다시 켜면(또는 /servercore reload) 적용돼요.`);
      }
    } catch (e) { this.log("hub", `servercore fix: ${e.message}`); }
    return servercoreStatus(dir);
  }
  /** v0.37.2: guard a box like a protected place for a while (no digging in or right next to it). */
  addWorkZone(box, ms) {
    const b = box.map(Number);
    const x = Math.round((b[0] + b[3]) / 2), z = Math.round((b[2] + b[5]) / 2), y = Math.max(b[1], b[4]);
    const r = Math.max(4, Math.min(16, Math.ceil(Math.max(Math.abs(b[3] - b[0]), Math.abs(b[5] - b[2])) / 2) + 3));
    this.workZones = [...(this.workZones || []).filter((w) => w.until > Date.now() && !(w.zone.x === x && w.zone.z === z)), { zone: { x, y, z, r, dim: this.stateRaw?.dimension || "" }, until: Date.now() + ms }];
    this.writeCfg();
  }
  /** Is the body mod's own hunger (and with it its own healing) switched on in this game? Read at most once a minute. */
  modHunger() {
    if (this.modHungerAt && Date.now() - this.modHungerAt < 60_000) return this.modHungerOn;
    this.modHungerAt = Date.now();
    try { this.modHungerOn = readModSettings(this.instanceDir()).values.hungerEnabled === true; } catch { this.modHungerOn = false; }
    return this.modHungerOn;
  }
  /** Address the body mod downloads a character's skin from ("" = default look). */
  skinUrl(c) {
    if (!c?.skin) return "";
    return `http://127.0.0.1:${Number(this.cfg.port) || 4317}/skins/${encodeURIComponent(c.id)}.png?v=${encodeURIComponent(c.skin)}`;
  }
  /** lowercase character name -> skin address, for every embodied character (the game script puts it on the bodies). */
  skinMap() {
    const out = {};
    for (const c of this.store.characters) if (c.embodied) out[String(c.name).toLowerCase()] = this.skinUrl(c);
    return out;
  }
  /** A small gesture for a companion's body (crouch, bow); the game script plays it within a second. */
  act(name, what) {
    this.actSeq = Math.max(Date.now(), (this.actSeq || 0) + 1);
    this.acts = [...(this.acts || []).slice(-5), { id: this.actSeq, name: String(name), act: what }];
    this.writeCfg();
  }
  /** true / false when the game says whether this companion is on a real job, null when unknown. */
  /** When the player last said something in this session (0 = not yet). */
  lastUserAt() {
    const e = this.session ? [...this.session.entries].reverse().find((x) => x.kind === "user") : null;
    return e ? e.t || 0 : 0;
  }
  bodyBusy(name) {
    const v = this.sensesAt && Date.now() - this.sensesAt < 30_000 ? this.busyNow?.get(String(name || "").toLowerCase()) : undefined;
    return typeof v === "boolean" ? v : null;
  }
  /** What the game measured around one companion's body ("" when unknown or old). */
  senseOf(name) {
    return this.sensesAt && Date.now() - this.sensesAt < 30_000 ? this.senses.get(String(name || "").toLowerCase()) || "" : "";
  }

  /**
   * Ask the game (client script) for a screenshot of what the player sees and wait for the file.
   * Returns a data URL, or null when it did not arrive in time (script not installed, game paused, menu open).
   */
  async takeShot(waitMs = 5000) {
    if (Date.now() <= (this.shotsAfter || 0)) return null;
    const dir = this.instanceDir();
    // Needs the current client script in a running game; after a miss, do not make answers wait again for 10 minutes.
    if (!dir || !chatStatus(dir).current || this.shotWaiting || Date.now() - (this.shotMissAt || 0) < 600_000) return null;
    const shots = path.join(dir, "screenshots");
    const since = Date.now() - 500;
    this.shotWaiting = true;
    this.shotId = Date.now();
    this.writeCfg();
    try {
      let seen = "";
      for (const end = Date.now() + waitMs; Date.now() < end;) {
        await new Promise((r) => setTimeout(r, 250));
        let newest = null;
        try {
          for (const name of fs.readdirSync(shots)) {
            if (!/\.png$/i.test(name)) continue;
            const st = fs.statSync(path.join(shots, name));
            if (st.mtimeMs >= since && st.size > 0 && (!newest || st.mtimeMs > newest.mtimeMs)) newest = { file: path.join(shots, name), mtimeMs: st.mtimeMs, size: st.size };
          }
        } catch { continue; }
        if (!newest) continue;
        if (seen !== newest.file + newest.size) { seen = newest.file + newest.size; continue; }   // wait until fully written
        this.shotSeen = Math.max(this.shotSeen || 0, newest.mtimeMs);
        try {
          const sh = shotForModel(fs.readFileSync(newest.file), Number(this.cfg.director.screenshotMaxSide) || 768);
          try { fs.rmSync(newest.file, { force: true }); } catch {}   // made for the hub, not a keepsake: do not fill the player's screenshots folder
          this.lastShotZoom = sh.zoom;
          return sh.dataUrl;
        } catch { seen = ""; }
      }
      this.shotMissAt = Date.now();
      return null;
    } finally { this.shotWaiting = false; }
  }
  /** v0.127.0: the camera button of the play screen: one picture of the game window, then "이거 봐" as if it were typed. Returns why not. */
  async showOnce() {
    const no = (reason) => ({ ok: false, reason }), mode = this.cfg.game.mode;
    if (!this.session) this.start();
    if (!this.directedCharacters().length) return no("캐릭터에서 함께할 친구를 켜 주세요.");
    if (mode === "zomboid" && !this.vision.conn()) return no("좀보이드 화면을 보려면 'AI 모델'에서 이미지 인식 모델을 골라 주세요.");
    if (mode === "general") {
      const w = this.watch.settings();
      if (!w.game) return no("먼저 보는 게임을 골라 주세요.");
      if (w.film) return no("영화는 확장 프로그램으로 같이 보거나, 위쪽 스트리밍 버튼에서 영상 창을 공유해 주세요.");
    }
    const session = this.session;
    let url = mode === "zomboid" ? await this.pz.eyes("이거 봐").catch(() => null) : null;
    if (!url && !this.eyes.on) return no("이 PC에서는 게임 창을 찍을 수 없어요. 위쪽 스트리밍 버튼으로 창을 공유해 주세요.");
    url ||= await this.eyes.shot({ quiet: true });
    if (this.session !== session) return no("세션이 바뀌었어요. 다시 눌러 주세요.");
    if (!url) return no(this.eyes.why || "게임 화면을 찍지 못했어요.");
    this.playerShot = { at: Date.now(), url };
    this.userSay(/^(en\b|english|영어)/i.test(this.cfg.language) ? "Look at this" : "이거 봐", "hub");
    return { ok: true };
  }
  /** The player said "look at this": show the characters the screen without the player pressing F2. */
  async lookNow() {
    const ps = this.playerShot;
    if (ps && Date.now() - ps.at < 25_000) {
      if (this.modCharacters().length && !this.modImage) this.modImage = { at: Date.now(), url: ps.url, zoom: ps.zoom, by: "player", again: true };
      return true;
    }
    this.lastShotZoom = null;
    // v0.116.0: the game script did not answer -> the window itself
    const url = await this.takeShot() || await this.eyes.shot();
    if (!url) return false;
    if (this.modCharacters().length) this.modImage = { at: Date.now(), url, zoom: this.lastShotZoom || null, by: "hub" };
    if (this.directedCharacters().length) this.image = url;
    this.add({ kind: "event", type: "screenshot", text: `(The hub took a screenshot of what ${this.cfg.userName || "the player"} sees.)` });
    return true;
  }

  /**
   * Free time: every N minutes without the player giving orders, the in-game companions that are idle get one
   * shared turn to pick something to do by themselves (one model call for all of them).
   */
  async freeTimeCheck(force = false) {
    if (this.workLinkQuiet) return false;
    const mc = this.cfg.game.minecraft, now = Date.now();
    const minutes = Number(mc.modAutonomyMinutes ?? 5) || 0;
    if (!this.session || !this.modBrain || !this.modCharacters().length || (!minutes && !force) || this.freeBusy) return false;
    if (!force) {
      if (now - (this.lastFreeAt || this.session.startedAt) < minutes * 60_000) return false;
      const lastTalk = [...this.session.entries].reverse().find((e) => e.kind === "user");
      if (lastTalk && now - lastTalk.t < 45_000) return false;                      // the player is talking: not now
      if (!this.gameState || now - this.gameState.at > 30_000) return false;       // game paused or closed
      this.autoAt = this.autoAt.filter((t) => now - t < 3_600_000);
      if (this.autoAt.length >= (Number(mc.modAutonomyPerHour ?? 12) || 12)) return false;
      if (!this.modBrain.anyoneFree()) { this.lastFreeAt = now - (minutes - 1) * 60_000; return false; }   // everyone busy: look again in a minute
    }
    this.freeBusy = true;
    try {
      this.lastFreeAt = now; this.autoAt.push(now);
      if (mc.modAutonomyShot !== false) { const url = await this.takeShot(4000); if (url) this.modImage = { at: Date.now(), url, by: "auto" }; }
      const ok = this.pushModInbox(FREE_TIME);
      this.log("auto", ok ? `free time: asked the companions what they want to do (${this.modBrain.freeReport()})` : "free time: the game script is not installed, nothing sent");
      if (!ok && force) this.notice("warn", "자율 행동을 보내려면 왼쪽 메뉴의 '게임 연결'에서 스크립트를 설치/업데이트하고 게임을 다시 켜 주세요.");
      return ok;
    } finally { this.freeBusy = false; }
  }

  /** Text for "what is going on in the game right now" (player state from the script, else the body mod's senses). */
  nowText() {
    if (this.cfg.game.mode === "general") return "";
    if (this.side) return this.side.context();
    if (this.gameState && Date.now() - this.gameState.at < 60_000) return this.gameState.text;
    return this.gameNow && Date.now() - this.gameNow.at < 300_000 ? this.gameNow.text : "";
  }

  /** v0.47.1: has the game shown this boss beaten (advancement / death message / chat line of the game)? */
  bossSeen(m) {
    const dragon = /dragon|드래곤/i.test(m[0]);
    const re = dragon ? /free the end|자유로운 엔드|ender ?dragon.*(died|killed|slain)|엔더 ?드래곤.*(처치|죽)/i : /withering heights|wither.*(died|killed|slain)|위더.*(처치|죽)/i;
    return (this.bossLines || []).some((t) => re.test(t));
  }
  bossGoalMet(text) { const m = BOSS_GOAL_RE.exec(text); return Boolean(m && this.bossSeen(m)); }
  /** v0.100.0: a lasting rule the player just told the characters. shown = the numbered list the model saw. */
  applyFacts(change, { shown = this.store.facts() } = {}) {
    if (!change || (!change.add.length && !change.drop.length)) return;
    // only from the player's own words: a turn nobody asked for cannot make rules
    const said = Math.max(this.modBrain?.playerLine?.at || 0, ...(this.session?.entries || []).slice(-40).filter((e) => e.kind === "user").map((e) => e.t));
    if (!(Date.now() - said < 120_000)) return;
    let facts = this.store.facts();
    const gone = change.drop.map((n) => shown[n - 1]?.text).filter((t) => t && facts.some((f) => sameFact(f.text, t)));
    facts = facts.filter((f) => !gone.includes(f.text));
    const fresh = change.add.filter((t) => !facts.some((f) => sameFact(f.text, t)));
    if (!gone.length && !fresh.length) return;
    this.store.setFacts([...facts, ...fresh.map((text) => ({ text, at: Date.now() }))].slice(-MAX_FACTS));
    this.emit("facts", { facts: this.store.facts() });
    for (const t of fresh) this.add({ kind: "event", type: "note", text: `꼭 기억할 사실: ${t}` });
    for (const t of gone) if (!fresh.some((f) => sameFact(f, t))) this.add({ kind: "event", type: "note", text: `더는 아닌 사실: ${t}` });
  }
  applyGoals(change, { openOnly = false, shown } = {}) {
    if (!change || (!change.add.length && !change.done.length)) return;
    const goals = this.store.goals().map((g) => ({ ...g }));
    const notes = [], reached = [];
    const open = openOnly ? goals.filter((g) => !g.done) : goals;   // the body mod's prompt numbers only the open goals
    for (const n of change.done) {
      const ref=shown?.[n-1];
      const g=shown ? (ref && !ref.done && open.find(x=>x.text===ref.text)) : open[n-1];
      if (!g || g.done) continue;
      if (g.keep) { this.log("hub", `goal "${g.text}" marked done by a companion, but the player opened it again by hand -> stays open`); continue; }
      const boss = BOSS_GOAL_RE.exec(g.text);
      if (boss && !this.bossSeen(boss)) { this.log("hub", `goal "${g.text}" marked done by a companion, but the game has not shown that boss beaten -> stays open`); continue; }
      g.done = true; reached.push(g.text); notes.push(`목표 완료: ${g.text}`);
    }
    for (const text of change.add) {
      const old = goals.find((g) => g.text.toLowerCase() === text.toLowerCase());
      // Zomboid: the same need comes back (bandages again) -> open once more
      if (old && !(this.cfg.game.mode === "zomboid" && old.done)) continue;
      if (old) goals.splice(goals.indexOf(old), 1);
      goals.push({ text, done: false, ...(change.hints?.[text] || {}) }); notes.push(`새 목표: ${text}`);
    }
    while (goals.length > 30 && goals.some((g) => g.done)) goals.splice(goals.findIndex((g) => g.done), 1);   // room for new ones
    if (!notes.length) return;
    this.store.setGoals(goals);
    this.emit("goals", { goals: this.store.goals() });
    for (const text of notes) { this.add({ kind: "event", type: "note", text }); this.story?.fact("talk", text, /^목표 완료/.test(text) ? "목표를 이룸" : ""); }
    return reached;
  }

  /** Embodied characters run by the body mod (only while the mod link is on). */
  modCharacters() {
    return this.cfg.game.mode === "minecraft" && this.cfg.game.minecraft.modBridge && this.bodyModHere() ? this.activeCharacters().filter((c) => c.embodied) : [];
  }
  /**
   * v0.47.3: does the game the hub reads have the body mods (Player2NPC + PlayerEngine)? In a pack without them (e.g.
   * "Society Sunlit Cobblemon") the embodied characters would never speak: the hub waited for the mod to voice them.
   * Without them the hub voices everyone itself. Unknown (no game folder found) = yes, as before. Looked at once a minute.
   */
  packProfile() {
    const dir = this.instanceDir();
    if (!dir) return null;
    const name = path.basename(dir);
    if (this.packAt && this.packDir === dir && Date.now() - this.packAt < 60_000 && this.packRulesSeen === JSON.stringify(this.cfg.game.minecraft.packRules?.[name] ?? "auto")) return this.packOn;
    const want = String(this.cfg.game.minecraft.packRules?.[name] ?? "auto");
    const detected = instanceMods(dir).profile || "";
    const id = want === "off" ? "" : want === "auto" ? detected : (PACK_PROFILES[want] ? want : detected);
    this.packOn = id ? { id, name: PACK_PROFILES[id]?.name || id, auto: want === "auto" } : null;
    this.packDir = dir; this.packAt = Date.now(); this.packRulesSeen = JSON.stringify(want);
    return this.packOn;
  }
  bodyModHere() {
    const dir = this.instanceDir();
    if (!dir) return true;
    if (this.bodyModAt && this.bodyModDir === dir && Date.now() - this.bodyModAt < 60_000) return this.bodyModOn;
    const m = instanceMods(dir);
    const on = !m.modsFound || m.bodyMod;
    if (this.bodyModDir === dir && this.bodyModOn !== undefined && this.bodyModOn !== on) this.log("hub", `${m.name}: body mods ${on ? "found" : "gone"}`);
    if (!on && this.bodyModDir !== dir && this.cfg.game.minecraft.modBridge && this.store.characters.some((c) => c.enabled !== false && c.embodied)) {
      this.log("hub", `${m.name}: no Player2NPC / PlayerEngine in its mods -> the hub voices the embodied characters too`);
      this.notice("info", `'${m.name}'에는 동료 모드(Player2NPC · PlayerEngine)가 없어서, 몸 캐릭터도 허브 목소리로 말해요. 모드를 넣으면 다시 몸으로 움직여요 (게임 연결 → 게임팩 · 모드).`);
    }
    this.bodyModDir = dir; this.bodyModAt = Date.now(); this.bodyModOn = on;
    return on;
  }
  /** Hand a line to the in-game companions as if the player had said it in chat (needs the game script). */
  pushModInbox(text) {
    if (this.workLinkQuiet) return false;
    const dir = this.instanceDir();
    if (!dir || !this.modCharacters().length || !hasChatScript(dir, true)) return false;
    this.inSeq = Math.max(Date.now(), (this.inSeq || 0) + 1);
    this.modInbox = [...(this.modInbox || []).filter((l) => l.id > (this.stateRaw?.linesRead || 0) && Date.now() - l.id < 60_000), { id: this.inSeq, text: String(text).slice(0, 500) }];
    this.outboxDir = dir;
    return writeModInbox(dir, this.modInbox, this.pendingOps());
  }
  /** Ask the game script to do something (tp, give, fetch, info). Needs the current script. */
  pendingOps() {
    const ack = this.stateRaw?.opsRead || 0;
    return (this.modOps || []).filter((o) => !o.undelivered && o.id > ack && Date.now() - o.id < 60_000);
  }
  cancelPendingOps(name) {
    const pending = this.pendingOps().filter((op) => [op.name, op.from, op.to, op.who].some((target) => String(target || "").toLowerCase() === name.toLowerCase()));
    if (!pending.length || !this.outboxDir) return;
    for (const op of pending) op.undelivered = true;
    if (!writeModInbox(this.outboxDir, this.modInbox || [], this.pendingOps())) this.log("hub", `could not withdraw pending ops for ${name}`);
    this.opWaitAt = this.pendingOps().find((op) => /^(give|cmd|tp|build)$/.test(op.op))?.id || 0;
  }
  pushOp(op) {
    const stop = op.op==="cmd" && op.line==="stop";
    if (!stop && (this.workLinkQuiet || [op.name,op.from,op.who].some(n=>n && this.modBrain?.workHeld?.(n)))) return 0;
    const dir = this.instanceDir();
    this.inSeq = Math.max(Date.now(), (this.inSeq || 0) + 1);
    const next = { ...op, id: this.inSeq };
    this.modOps = [...(this.modOps || []).filter((o) => Date.now() - o.id < 60_000), next];
    this.log("hub", `op ${next.id} ${JSON.stringify(op).slice(0, 300)}`);
    // v0.46.6: ops that always get an answer from the game script (watched by gameReports)
    if (!dir || !hasChatScript(dir, true)) { next.undelivered = true; this.notice("warn", "게임 연결 스크립트가 없어서 순간이동·건네주기를 못 했어요. '게임 연결'에서 업데이트하고 게임을 다시 켜 주세요."); return 0; }
    this.outboxDir = dir;
    if (!writeModInbox(dir, this.modInbox || [], this.pendingOps())) {
      next.undelivered = true;
      this.notice("warn", "게임에 명령 파일을 전달하지 못했어요.");
      return 0;
    }
    if (/^(give|cmd|tp|build)$/.test(op.op) && !this.opWaitAt) this.opWaitAt = next.id;
    return next.id;
  }
  /** Wait (briefly) for one report from the game script. null when it did not come in time. */
  async waitReport(match, ms = 2500) {
    const dir = this.instanceDir();
    if (!dir) return null;
    for (const end = Date.now() + ms; Date.now() < end;) {
      const hit = readGameEvents(dir).find(match);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 150));
    }
    return null;
  }
  /**
   * The body mod only hands the player's chat to companions within 64 blocks (ConversationManager). On 2026-11-17
   * Alex went off for food/planks, was out of earshot for 24 minutes and never answered "알렉스 어디야?".
   * A line that names a far companion (or talks to everyone) reaches it as a hub note instead.
   */
  farHear(text) {
    const mc = this.cfg.game.minecraft;
    if (mc.farHearing === false || !this.modBrain) return [];
    const st = this.stateRaw;
    if (!st || !Number.isFinite(st.x) || Date.now() - (st.at || 0) > 30_000) return [];
    const said = String(text).trim();
    if (isHeld(said, mc.holdMarker)) return [];
    const direct = [...(this.modBrain.directTurns?.values() || [])].reverse().find((t) => t.fromLog && t.text === said && Date.now()-t.at < 3000 && t.valid());
    const all = /(얘들아|애들아|다들|모두|전부|너희|니네|각자|각각|다같이|다 같이|여러분|친구들|everyone|every one|everybody|guys|you all|y'all|all of you|each of you)/i.test(said);
    const nick = this.gameStatus?.playerName || mc.playerName || this.cfg.userName || "the player";
    const sent = [];
    const bodyOf = (c) => (st.companions || []).find((b) => String(b.name).toLowerCase() === String(c.name).toLowerCase());
    const farOf = (b) => (b.dim && st.dimension && b.dim !== st.dimension) || Math.hypot(b.x - st.x, b.y - st.y, b.z - st.z) >= 62;
    const bodies = this.modBrain.embodied().map(bodyOf).filter((b) => b && Number.isFinite(b.x));
    const nobodyNear = bodies.length > 0 && bodies.every(farOf);
    const notes = [];
    const partners = new Set();
    if (nobodyNear && this.session) for (const e of this.session.entries.slice(-40)) if (e.kind === "line" && e.who && Date.now() - (e.t || 0) < 180_000) partners.add(String(e.who).toLowerCase());
    for (const c of this.modBrain.embodied()) {
      const body = bodyOf(c);
      if (!body || !Number.isFinite(body.x)) continue;
      const otherDim = body.dim && st.dimension && body.dim !== st.dimension;
      const d = Math.round(Math.hypot(body.x - st.x, body.y - st.y, body.z - st.z));
      if (!otherDim && d < 62) continue;
      if (direct) {
        if (direct.name === c.name) { this.modBrain.directWake(direct); sent.push(c.name); }
        continue;
      }
      // v0.37: one-letter Korean nicknames too ("누르랑 준 어딨어?" never reached the one called 준)
      const named = namesOf(c).some((n) => (n.length === 1 ? nameHit(said, n) : said.toLowerCase().includes(n.toLowerCase())));
      const partner = nobodyNear && (!partners.size || partners.has(c.name.toLowerCase()));
      if (!named && !all && !partner) {
        if (mc.farHearAll === false) continue;
        notes.push({ name: c.name, quiet:true, text: `[hub] (far chat) ${nick}, ${otherDim ? "in another dimension" : `${d} blocks away`}, said in chat: "${said.slice(0, 300)}". It may be meant for the others near ${nick}: answer only if it concerns you or everyone; otherwise keep doing what you do (no command change, say nothing).${this.modBrain.trip?.invite?.text === said && this.modBrain.trip.inviting() ? ` They ask who comes along: if you want to go, use \`follow ${nick}\`; if not, no command.` : ""}` });
        sent.push(c.name);
        continue;
      }
      // v0.23: "levels?" made a builder drop its hut and walk off; and "on my way!" from 250 blocks never came true
      const busyWith = this.modBrain.handBusy?.(c.name) ? (this.modBrain.building?.has(c.name.toLowerCase()) ? "building" : "doing a job for the hub") : "";
      const fast = mc.allowTeleport !== false && Number(mc.followTeleport ?? 48) > 0 && mc.followBoost !== false;
      notes.push({ name: c.name, text: `[hub] ${nick} is ${otherDim ? "in another dimension" : `${d} blocks away`} (too far for normal chat) and just said: "${said.slice(0, 300)}". Answer them, and be honest about where you are (${otherDim ? "another dimension" : `${d} blocks away`}). Only when they ask you to come back or join them, stop what you are doing and use \`follow ${nick}\`${fast ? " - the hub then brings you right next to them within seconds" : ` - walking there takes about ${Math.max(1, Math.round(d / 250))} min`}. A question or news alone is not a call to come back${busyWith ? `; you are ${busyWith}: keep at it unless they call you` : ""}.` });
      sent.push(c.name);
    }
    if (notes.length) {
      const near = bodies.filter(b => !farOf(b)).map(b => b.name);
      const tag = this.modBrain.registerFar?.(said, notes, near) || "";
      for (const {name,text} of notes) this.pushOp({op:"info", name, text:tag ? text.replace(/^\[hub\] (\(far chat\) )?/, prefix => prefix + tag) : text});
    }
    if (sent.length) this.log("hub", `far away, told by the hub: ${sent.join(", ")} <- "${said.slice(0, 80)}"`);
    return sent;
  }
  /** A note from the hub to one companion (reaches it as "Info: [hub] ..."); its answer keeps the running job. */
  hubNote(name, text, ms = 45_000) {
    if (ms > 0) this.modBrain?.guard(name, ms); else this.modBrain?.guards.delete(String(name).toLowerCase());
    return this.pushOp({ op: "info", name, text: `[hub] ${text}` });
  }
  /** A grey line in the game chat from the hub itself. */
  /**
   * v0.43: one companion sorts the base's chests (by kind): the one named, else the nearest one to the player that is not
   * on a hub hand (any, when all are). Used by "!창고정리" and when the player asked in plain words and nobody started it.
   */
  sortBy(name = "", opts = {}) {
    const mb = this.modBrain;
    if (!mb) return "";
    let who = name;
    if (!who) {
      const st = this.stateRaw, list = this.modCharacters().map((ch) => ch.name);
      const pos = (n) => (st?.companions || []).find((b) => String(b.name).toLowerCase() === n.toLowerCase());
      const d = (n) => (pos(n) && st && (!pos(n).dim || !st.dimension || pos(n).dim === st.dimension) ? Math.hypot(pos(n).x - st.x, pos(n).z - st.z) : 1e9);
      list.sort((a, b) => (mb.handBusy?.(a) ? 1 : 0) - (mb.handBusy?.(b) ? 1 : 0) || d(a) - d(b));
      who = list[0] || "";
    }
    if (!who) return "";
    const id=this.pushOp(mb.sortOp ? mb.sortOp(who,opts.reclass) : { op: "sort", name: who });
    mb.sortAt = Date.now();
    mb.hands?.set(who.toLowerCase(), { kind: "sort", id, at: Date.now() });
    if (opts.auto) {
      this.add({ kind: "event", type: "note", text: `${who}: 창고 정리 맡음 (말로 부탁해서 허브가 시킴)` });
      this.hubNote?.(who, `(sort) ${this.gameStatus?.playerName || "The player"} asked for the base chests to be sorted ("${String(opts.text || "").slice(0, 80)}"), so the hub started it for you: you walk to the chests and sort them by kind. You may say so in one short line.`, 0);
    }
    return who;
  }
  systemChat(text) {
    if (this.cfg.game.mode !== "minecraft") return;
    const dir = this.instanceDir();
    if (!hasChatScript(dir)) return;
    this.chatSeq = Math.max(Date.now(), (this.chatSeq || 0) + 1);
    this.gameChat = [...(this.gameChat || []).slice(-19), { id: this.chatSeq, system: true, text }];
    writeChatLines(dir, this.gameChat, this.nameColorMap());
  }

  /** What the game script reported: deaths, hand-overs, fetches, armor. */
  gameReports(dir) {
    const evs = readGameEvents(dir);
    if (this.evLast === undefined) {
      this.evLast = (this.reportFrom || this.session?.startedAt || Date.now()) - 1;
      // v0.133.1 (12-26 02:23:33 joined, the game stood still for 28 s while loading, the session began at 02:24:17): the
      // report "everybody is back" was written before the session began and was thrown away with the old reports - no
      // hello and no old jobs. A fresh one is kept until the first game state is in (watchGame).
      const back = evs.filter((ev) => ev.kind === "spotsBack" && Number(ev.id) <= this.evLast).at(-1);
      const last = this.store.read("resume.json", null);
      const missed = back && Date.now() - Number(back.id) < 180_000 && Number(back.id) !== this.spotsSeen && Number(back.id) > Math.max(this.leftAt || 0, Number(last?.at) || 0);
      this.missedBack = missed ? back : null;
    }
    for (const ev of evs) {
      if (Number(ev.id) <= this.evLast) continue;
      this.evLast = Number(ev.id);
      if (this.recoveredEvents?.delete(ev.id)) continue;
      if (this.stateRaw?.opsRead == null && /^(give|cmd|tp|build)$/.test(ev.kind)) this.opWaitAt = 0;
      try { this.onReport(ev); } catch (e) { console.error(e); }
    }
    // v0.46.6 (12-05 04:44-04:48: a give never happened and nothing said so): the game runs (fresh state) but the script
    // has answered nothing for 45 s after an op that always gets an answer -> tell the player how to restart it
    if (this.opWaitAt && Date.now() - this.opWaitAt > 45_000 && Date.now() - (this.stateRaw?.at || 0) < 15_000) {
      this.opWaitAt = 0;
      this.log("hub", "the game script has not answered for 45 s (ops are not being done) -> asked the player to /reload");
      this.noteOnce("scriptStall", "게임 연결 스크립트가 명령을 처리 못 하고 있어요 - 게임 채팅에 /reload 를 쳐 보세요 (안 되면 게임 재시작)", 300_000);
      this.pushGameChat?.({ who: "허브", text: "게임 연결 스크립트가 멈춘 것 같아요 - 채팅에 /reload 를 쳐 주세요" });
    }
  }
  onReport(ev) {
    if (ev.kind==="warehouse") return this.warehouseReport(ev);
    if (ev.kind === "give" && !ev.name) ev = {...ev,name:ev.from};
    const brain = this.modBrain, actor = String(ev.name || "").toLowerCase();
    if (ev.kind === "bodyFault") {
      brain?.recoverBody?.(ev.name, Number(ev.faultAt), Number(ev.wait));
      return;
    }
    const hand = brain?.hands?.get(actor);
    if (ev.op && brain?.closedOps?.has(actor+"|"+ev.op) && !/^(ready|lost|stalled)$/.test(ev.state)) return;
    if (ev.kind === "dispatchFailed") {
      brain?.stopWaiting?.(ev.name || "", "게임에서 요청을 실행하지 못했어요", Number(ev.op));
      this.log("hub", "game dispatch failed #" + ev.op + ": " + ev.reason);
      return;
    }
    // Capture before report handlers clear their hand. Never let an old result end a newer operation.
    if (ev.op && hand?.id && Number(ev.op) !== Number(hand.id) &&
        /^(bucket|craft|farm|chop|borrow|come|machine|enchant|bank|trade|fish|flatten|stairs|blocks|sort|backpack|smelt)$/.test(ev.kind)) return;
    const reportNote = (name, text, ms) => {
      // confirmHand retires completed/failed work immediately, even if Player2 never
      // asks for this note. Carry its context on the guarded receipt, not as live steps.
      const old = brain?.steps?.get(actor);
      if (brain?.confirmHand?.(ev, hand, text)) return;
      if (hand?.id && Number(hand.id) === Number(ev.op) && !hand.quiet) {
        const kind = hand.kind === "fish" ? "fishing" : hand.kind;
        const prior = old?.waitHand && !brain.steps.has(actor) ? {source:old.source,current:old.current,list:old.list?.slice()} : null;
        text = text.replace(/\s*\[op \d+\]$/, "") + (brain.receipt?.(actor, kind, ev.op, prior) || "");
      }
      return this.hubNote(name, text, ms);
    };
    if (ev.kind === "peerAct") { this.modBrain?.moments?.social?.report(ev); return; }
    const user = this.cfg.userName || "the player";
    const dimOf = (d) => String(d || "").replace(/^minecraft:/, "");
    const items = (o) => Object.entries(o || {}).map(([k, n]) => `${k} x${n}`).join(", ");
    this.log("game", `${JSON.stringify(ev).slice(0, 400)}${ev.op && ev.at && (ev.kind === "cmd" || ev.state === "start") ? ` (queued to game report ${Math.max(0, ev.at - ev.op)} ms)` : ""}`);
    if (ev.kind === "unstick") { this.modBrain?.wakeReport?.(ev); return; }
    if (ev.kind === "deathKept") {
      // v0.47.2: nothing dropped at a death (keepInventory / the pack keeps the things) -> nobody was sent there
      const who = String(ev.who || "");
      const d = [...(this.deathNotes || [])].reverse().find((x) => String(x.who).toLowerCase() === who.toLowerCase() && Date.now() - x.at < 60_000);
      if (d) d.kept = true;
      this.log("hub", `${who}: died but dropped nothing (keep inventory) -> no fetch`);
      this.add({ kind: "event", type: "note", text: `${ev.player ? "내" : who} 소지품은 그대로 (인벤토리 유지) - 주우러 안 감` });
      return;
    }
    if (ev.kind === "death") {
      try { this.story?.died(ev); } catch (e) { this.log("hub", `story: ${e.message}`); }   // v0.98.0
      const name = ev.player ? user : ev.who;
      this.deathNotes = [...(this.deathNotes || []).filter((d) => Date.now() - d.at < 600_000), { ...ev, at: Date.now() }];
      const text = `${name} died at ${ev.x}, ${ev.y}, ${ev.z}${dimOf(ev.dim) && dimOf(ev.dim) !== "overworld" ? ` (${dimOf(ev.dim)})` : ""}${ev.cause ? ` — ${ev.cause}` : ""}.`;
      if (ev.player) this.add({ kind: "event", type: "note", text });   // the death itself already came from the game log
      else this.gameEvent({ type: "death", text });
      // Tell the companions with a body (the game's death message never reaches them). The one sent to fetch gets its own note.
      if (this.cfg.game.minecraft.deathNotify !== false) {
        const note = { ...ev, at: Date.now() };
        // v0.47.2: told after the game script looked for drops (1.5 s): with keep inventory nothing lies there
        setTimeout(() => {
          const d = (this.deathNotes || []).find((x) => x.id === note.id) || note;
          const after = d.kept ? " Nothing dropped: the things stayed in the pockets (keep inventory), so nobody needs to go there." : d.fetcher ? ` ${d.fetcher} is going to pick up the dropped items.` : ev.player ? " The dropped items vanish in 5 minutes." : ` ${ev.who} will go back for its things.`;
          // v0.50.0: one of them (the nearest) reacts like a friend; the others only know (no five lines at once)
          const skip = [String(d.fetcher || "").toLowerCase(), ev.player ? "" : String(ev.who || "").toLowerCase()];
          const reacting = ev.player ? (this.modBrain?.moments?.onDeath?.(ev, { name, after, skip }) || []) : [];
          const reactor = ev.player ? "" : this.modBrain?.moments?.deathReactor?.(ev, skip) || "";
          for (const c of this.modCharacters()) {
            if (skip.includes(c.name.toLowerCase()) || reacting.includes(c.name)) continue;
            const react = !reactor ? "" : c.name === reactor ? ` React like a friend in one short line - worried, relieved, or teasing if it was a silly death (a fall, lava, drowning); do not make it a lecture.` : " Someone else will say something; you need not comment unless you are right there.";
            this.hubNote(c.name, `${name} just died at x=${ev.x} y=${ev.y} z=${ev.z}${ev.cause ? ` (${ev.cause})` : ""}.${after}${react}`, 0);
          }
        }, 4000).unref?.();
      }
      return;
    }
    if (ev.kind === "build") {
      const mb = this.modBrain, me = String(ev.name).toLowerCase(), active = mb?.building?.get(me);
      if (active?.id && ev.op && active.id !== Number(ev.op)) return;
      let receipt = "";
      if (active && /^(done|failed|stopped|stalled)$/.test(ev.state)) {
        mb.building.delete(me);
        if (/^build(?:_box|_plan)?\b/i.test(mb.jobs.get(me) || "")) mb.jobs.delete(me);
        if (ev.state !== "done" && mb.steps.get(me)?.waitBuild) mb.steps.delete(me);
        if (active.spot && !ev.placed && /spot is not free/i.test(ev.reason || "")) {
          (mb.blockedSites ||= new Map()).set(me, { spot: active.spot, dim: active.dim, at: Date.now() });
        }
        receipt = mb.receipt?.(me, "build", ev.op) || "";
      }
      if (active?.change) { mb.changeEvent(ev, active, receipt); return; }   // v0.160.0: a change to what stands is no new place
      try { this.modBrain?.site?.buildEvent(ev); } catch {}   // v0.49.0
      const label = ev.label || ev.bp || "건물";
      const where = Number.isFinite(ev.x) ? `${ev.x}, ${ev.y}, ${ev.z}` : "";
      const en = { hut: "hut", cabin: "cabin", workshop:"workshop", tower:"tower", lodge:"lodge", shelter: "shelter", farm_fence: "fence ring", noteplate: "note-block prank plate" }[ev.bp] || (ev.bp === "plan" ? String(ev.label || "project") : "building");
      const placeName = active?.finish || `${ev.name}'s ${en}`;
      const site = this.store.life().places.find(p => p.name.toLowerCase() === placeName.toLowerCase());
      const sameSite = site?.house && ["x","y","z"].every(k => site.house[k] === ev[k]) &&
        (!ev.dim || !site.dim || site.dim === ev.dim);
      // v0.89.0: what a build_plan placed is kept with its place, for "!철거"
      if (ev.bp === "plan" && Array.isArray(ev.blocks) && ev.blocks.length && /^(done|failed|stopped|stalled)$/.test(ev.state) && site) {
        site.blocks = ev.blocks.slice(0, 1200).map((b) => [Number(b[0]), Number(b[1]), Number(b[2]), String(b[3] || "")]);
        if (ev.dim) site.dim = ev.dim;
        if (site.cleanup?.minutes) site.expires = Date.now() + site.cleanup.minutes * 60_000;   // v0.92.0: a temporary one
        this.store.saveLife();
      }
      if (ev.bp === "plan" && active?.finish) { unfinishedEvent(site || this.store.life().places.find((p) => p.name === active.finish), ev, { playerAt: mb?.playerLine?.at || 0 }); this.store.saveLife(); }   // v0.171.0
      if (ev.state === "resume") {
        this.add({ kind:"event", type:"note", text:`${ev.name}: ${label} 이어 짓기 (${where}, 남은 필수 블록 ${ev.total}개)` });
      } else if (ev.state === "start") {
        this.add({ kind: "event", type: "note", text: `${ev.name}: ${label} 짓기 시작 (${where})` });
        if (ev.bp === "plan") mb?.savedBuilt?.(ev.name, ev.label);
        if (ev.bp !== "noteplate") {   // a prank stays a secret; everything else becomes a place everyone knows
          const life = this.store.life();
          const house = /^(hut|cabin|workshop|lodge|tower|box)$/.test(ev.bp) && Number.isFinite(ev.x) ? { x: ev.x, y: ev.y, z: ev.z, w: ev.w || 0, d: ev.d || 0, h: ev.h || 0, facing: ev.facing || "", door: Array.isArray(ev.door) ? ev.door : null } : null;
          if (house) {
            house.bp = ev.bp;
            if (active?.style) { house.style = active.style; house.palette = active.palette; }   // v0.89.0: how it is drawn, to finish it the same way
            if (site?.house && !sameSite) site.name += " (" + [site.house.x,site.house.z].join(", ") + ")";
            if (sameSite) site.built = false;
          }
          // v0.92.0: the same project again somewhere else: the old one keeps its own place (and its blocks for !철거)
          if (ev.bp === "plan" && site?.blocks?.length) site.name += " (" + [site.x, site.z].join(", ") + ")";
          const note = addPlace(life, { name: placeName, owner: ev.name, x: ev.x + Math.floor((ev.w || 1) / 2), y: ev.y, z: ev.z + Math.floor((ev.d || 1) / 2), dim: ev.dim || "", house, ...(house ? { protect: true } : {}) }, newId);   // v0.47.1: a house is guarded from the start
          if (ev.bp === "plan") {   // v0.92.0: how long it stays
            const row = life.places.find((p) => p.name.toLowerCase() === placeName.toLowerCase());
            if (row) { if (Number.isFinite(ev.x) && ev.w > 0) row.site = { x: ev.x, z: ev.z, w: ev.w, d: ev.d, facing: ev.facing || "" };   // v0.160.0: where the next one can stand beside it
              if (active?.parts) row.parts = active.parts; else delete row.parts;
              delete row.built; delete row.todo; const todo = !active?.prop && todoOf(active?.cells, ev); if (todo) row.todo = todo;   // v0.171.0: to go on with it another day
              delete row.blocks; delete row.expires; delete row.unbuildOp; delete row.shown; row.cleanup = active?.cleanup || { minutes: 60 }; if (active?.prop) row.prop = true; else delete row.prop; if (ev.free) row.free = true; else delete row.free; }   // v0.134.0: free = creative blocks, nothing to give back
          }
          this.store.saveLife(); this.emit("life", { life }); this.add({ kind: "event", type: "note", text: note });
        }
      } else if (ev.state === "need") {
        if (site?.todo) { site.todo.placed = Number(ev.placed) || 0; this.store.saveLife(); }   // v0.171.0
        const kinds = String(ev.slots || "").replace(/=/g, "").split("|").join(" or ");
        this.add({ kind: "event", type: "note", text: `${ev.name}: ${label} 재료 부족 (${kinds} ${ev.count}개 더)` });
        const taken = this.modBrain?.buildFromChest?.(ev);
        if (taken) { this.add({ kind: "event", type: "note", text: `${ev.name}: ${label} 재료를 상자에서 꺼내 옴 (${taken})` }); return; }
        this.hubNote(ev.name, `(build need) Building your ${en} paused after ${ev.placed} of ${ev.total} blocks: ${ev.count} more blocks of ${kinds} are needed and you carry none. Get them with commands (e.g. \`get oak_planks ${ev.count}\`; planks are crafted from logs). The build goes on by itself as soon as you carry them.`, 0);
      } else if (ev.state === "done") {
        mb?.decorDone?.(active, ev);   // v0.138.0
        this.add({ kind: "event", type: "note", text: `${ev.name}: ${label} 완성 (${where}, ${ev.placed}블록)` });
        // v0.98.0: not a prank, a prop or something that is taken down again
        if (ev.bp !== "noteplate" && !site?.prop && !site?.cleanup?.minutes) { try { this.story?.house(ev.name, label, ev, /^(hut|cabin|workshop|lodge|tower|box)$/.test(ev.bp)); } catch (e) { this.log("hub", `story: ${e.message}`); } }
        // v0.36.4: a finished house is its home (needed for its own chest)
        if (site?.house && !sameSite) return;
        if (site && ev.bp !== "noteplate") {
          site.built = true; delete site.todo; delete site.finish;   // v0.171.0
          if (site.house) delete site.house.stopped;
          this.store.saveLife(); this.emit("life", { life: this.store.life() });
        }
        // v0.39: the milestone "build the hut" is ticked off by the hub (11-29 01:30 Alex's outpost hut was built,
        // the milestone stayed open and Alex kept "starting on the outpost frame")
        let ticked = "";
        if (ev.bp !== "noteplate") ticked = this.modBrain?.buildMilestone?.(ev.name,ev.bp) || "";
        const plan = mb?.steps?.get(me);
        if (active?.id && active.id === Number(ev.op) && plan?.waitBuild && !plan.list.length) {
          mb.planFinished(me,plan,plan.current);
          mb.steps.delete(me);
        }
        if (active?.id && active.id === Number(ev.op) && plan?.waitBuild && plan.list.length) {
          plan.waitBuild = false;
          plan.ready = mb.readyStep(me, "build", ev.at);
          mb.receipts?.delete(me + "|build");
          return;
        }
        const next=this.store.life().projects?.[me]?.parts?.find(part=>!part.done)?.text;
        this.hubNote(ev.name, `(build done) Your ${en} at x=${ev.x} y=${ev.y} z=${ev.z} is finished (${ev.placed} blocks${ev.skipped ? `, ${ev.skipped} left out` : ""}).${ticked ? ` Your project milestone "${ticked}" is ticked off as done.${next ? " The project is still in progress. Next: "+next+"." : ""}` : ""}${receipt}`, 0);
      } else if (ev.state === "stopped") {
        if (sameSite) { site.house.stopped = true; this.store.saveLife(); this.emit("life", {life:this.store.life()}); }
        this.add({ kind: "event", type: "note", text: `${ev.name}: ${label} 짓기 멈춤` });
      } else {
        this.add({ kind: "event", type: "note", text: `${ev.name}: ${label} 짓기 실패 (${ev.reason || ev.state})` });
        if (!ev.placed && !active?.resume && !ev.resume && !site?.built && ev.bp !== "noteplate") {
          const life = this.store.life(), n = `${ev.name}'s ${en}`.toLowerCase();
          const before = life.places.length;
          life.places = life.places.filter((pl) => !(pl.name.toLowerCase() === n && Number.isFinite(ev.x) && Math.abs(pl.x - (ev.x + Math.floor((ev.w || 1) / 2))) <= 1 && Math.abs(pl.z - (ev.z + Math.floor((ev.d || 1) / 2))) <= 1));
          if (life.places.length !== before) { this.store.saveLife(); this.emit("life", { life }); }
        }
        if (active?.finish) {   // v0.171.0
          if (!/taken down/.test(ev.reason || "")) this.hubNote(ev.name, `(build failed) Going on with your ${en} stopped: ${ev.reason || ev.state}. It is not lost; you go on with it another time.`, 0);
          return;
        }
        if (mb?.keepDesign?.(ev, active)) return;   // v0.160.0: no room: the design stays
        this.hubNote(ev.name, `(build failed) Building the ${en} stopped: ${ev.reason || ev.state}${ev.placed ? ` (${ev.placed} blocks were placed)` : ""}.${active?.spot && !ev.placed ? ` Do not retry the blocked site ${active.spot} or clear it.` : ""}${receipt}`, 0);
      }
      return;
    }
    if (ev.kind === "fetchStart") {
      const d = (this.deathNotes || []).slice().reverse().find((x) => x.x === ev.x && x.z === ev.z);
      if (d) d.fetcher = ev.name;
      // v0.38.3: in water the hub pulls the things out (nobody dives)
      const how = ev.wet ? (ev.pulled ? "The things were lying in the water; the hub already pulled them out into your pockets - do not go diving there." : "The spot is under water; you only walk to the shore next to it and the hub pulls the things out of the water - do not dive.") : "";
      if (ev.back) this.hubNote(ev.name, `${user} just died at x=${ev.x} y=${ev.y} z=${ev.z}${d?.cause ? ` (${d.cause})` : ""}. ${ev.wet ? `You were the closest. ${how} You bring them back to ${user}.` : "You were the closest, so you are already on your way there to pick up their dropped items and bring them back."}`, 240_000);
      else this.hubNote(ev.name, `You died a moment ago at x=${ev.x} y=${ev.y} z=${ev.z}${d?.cause ? ` (${d.cause})` : ""}. ${ev.wet ? how : "You are already on your way back there to pick up your things."}`, 120_000);
      this.add({ kind: "event", type: "note", text: `${ev.name}: ${ev.back ? `${user}의 아이템` : "자기 아이템"} ${ev.wet ? (ev.pulled ? "물속에서 바로 건져 옴" : "물속에 있어서 물가까지만 가서 건지는 중") : "주우러 가는 중"} (${ev.x}, ${ev.y}, ${ev.z})` });
      return;
    }
    if (ev.kind === "fetch") {
      if (!ev.ok) this.hubNote(ev.name, ev.why === "died on the way" ? `You died on the way to pick the things up; the hub fetches from your new death spot instead.` : `There was nothing left to pick up at the death spot (burnt, despawned, fell away, or someone already took it).`, 0);
      this.add({ kind: "event", type: "note", text: ev.ok ? `${ev.name} 주움: ${items(ev.got)}${ev.wet ? " (물속에서 건짐)" : ""}` : `${ev.name}: ${ev.why === "died on the way" ? "가다가 죽어서 그만둠" : ev.why === "under water, no shore near" ? "물속 깊은 곳이라 못 건짐 (근처에 물가 없음)" : "주울 아이템이 없었어요"}` });
      return;
    }
    if (ev.kind === "give") {
      if (hand?.kind === "give" && ev.op === hand.id)
        brain.confirmHand(ev,hand,ev.ok ? "(give done)" : "(give failed)");
      if (ev.tag === "snack") {
        if (ev.ok && ev.items && Object.keys(ev.items).length) {
          this.modBrain?.moments?.social?.remember([ev.from,ev.to],ev.from+" → "+ev.to+" · 간식 "+items(ev.items));
          this.modBrain?.moments?.social?.relations?.incident([ev.from,ev.to],ev.from+" → "+ev.to+" · 간식 "+items(ev.items),"kindness");
          this.modBrain?.moments?.peerReply(ev.from, ev.to, `${ev.from} shared ${items(ev.items)} with you.`, true);
        }
      } else if (ev.ok && ev.tag === "fetch") this.hubNote(ev.from, `You gave ${user} back the things you picked up: ${items(ev.items)}.`, 0);
      else if (!ev.ok) this.hubNote(ev.from, `Handing ${ev.want?.map((w) => w[0]).join(", ") || "it"} to ${ev.to} failed: ${ev.reason || "unknown"}.`, 0);
      this.add({ kind: "event", type: "note", text: ev.ok ? `${ev.from} → ${ev.to}: ${items(ev.items)}` : `${ev.from} → ${ev.to} 건네주기 실패 (${ev.reason || "?"})` });
      return;
    }
    // v0.109.0: what the player threw and a companion picked up, as the game script saw it
    if (ev.kind === "gift") { this.modBrain?.giftEvent?.(ev); return; }
    if (ev.kind === "furnaceOut") {
      this.add({ kind: "event", type: "note", text: `${ev.name}: 화로에 남아 있던 ${ev.item} ${ev.n}개를 ${ev.kept ? "챙겨 둠" : "근처 상자에 넣음"}` });
      if (ev.kept) this.hubNote(ev.name, `(furnace) ${ev.item} x${ev.kept} was still lying finished in the furnace at x=${ev.x} y=${ev.y} z=${ev.z}. It is in your pockets now so the furnace is free. It is probably ${user}'s: give it back when you meet, do not use it up.`, 60_000);
      return;
    }
    if (ev.kind === "furnace") { if (ev.ok && (ev.input || ev.fuel)) this.add({ kind: "event", type: "note", text: `${ev.name}: 화로 같이 쓰기 (${ev.input ? `${ev.item} ${ev.input}개` : ""}${ev.input && ev.fuel ? ", " : ""}${ev.fuel ? `연료 ${ev.fuel}개` : ""} 꺼내서 함께 넣음)` }); return; }
    if (ev.kind === "equip") { this.add({ kind: "event", type: "note", text: `${ev.name} 착용: ${(ev.items || []).join(", ")}` }); return; }
    // v0.57.1: chests made by the hub (Quark packs: the mod's own chest crafting loops)
    if (ev.kind === "craft" && ev.hand) {   // v0.133.0: an ordinary recipe made by the hub (handcraft.mjs)
      if (this.modBrain?.freeOps?.delete(Number(ev.op))) { if (!ev.ok) this.log("hub", `${ev.name}: free ${ev.item} not given (${ev.reason || "?"})`); return; }   // v0.160.0: handed out by the way, nobody has to talk about it
      this.add({ kind: "event", type: "note", text: ev.ok ? `${ev.name}: ${ev.item} ${ev.n}개 만듦` : `${ev.name}: ${ev.item} 제작 실패 (${ev.reason || "?"})` });
      reportNote(ev.name, ev.ok ? `(craft done) You made ${ev.n} ${ev.item}; in your pockets now.` : `(craft failed) ${ev.item}: ${ev.reason || "unknown"}. You did not make it.`, 0);
      return;
    }
    if (ev.kind === "dismount") {   // v0.133.0
      this.add({ kind: "event", type: "note", text: `${ev.name}: 할 일이 있어서 ${/boat|raft/.test(String(ev.from)) ? "보트" : "자리"}에서 내림` });
      this.log("hub", `${ev.name}: was sitting in ${ev.from} with a job to do -> got out (${ev.x} ${ev.y} ${ev.z})`);
      return;
    }
    if (ev.kind === "craft" && /_bed$/.test(String(ev.item || ""))) {   // v0.66.2: beds made by the hub
      if (ev.ok) {
        this.add({ kind: "event", type: "note", text: `${ev.name}: 침대 ${ev.n}개 만듦 (${ev.item} · 판자 ${ev.planks}${ev.logs ? ` · 원목 ${ev.logs}` : ""})` });
        reportNote(ev.name, `(craft done) You made ${ev.n} ${ev.item} from 3 wool + 3 planks each; it is in your pockets now. To put it in your house, \`furnish\` there.`, 0);
      } else {
        this.add({ kind: "event", type: "note", text: `${ev.name}: 침대 만들기 실패 (${ev.reason || "?"})` });
        reportNote(ev.name, `(craft failed) Making a bed did not work: ${ev.reason || "unknown"}. You have NO bed - do not say you made one. Get 3 wool of one colour and some wood, or ask for a bed.`, 0);
      }
      return;
    }
    if (ev.kind === "craft" && /^(smoker|crafting_table|oak_slab|birch_slab)$/.test(ev.item)) {
      this.add({kind:"event",type:"note",text:ev.name+" · "+ev.item+(ev.ok ? " "+ev.n+"개 제작" : " 제작 실패")});
      reportNote(ev.name,ev.ok ? "(craft done) Made "+ev.n+" "+ev.item+(ev.item==="smoker"?" from logs and a furnace.":" from wood.") : "(craft failed) "+ev.item+" "+ev.reason,0);
      return;
    }
    if (ev.kind === "craft") {
      if (ev.ok) {
        this.add({ kind: "event", type: "note", text: `${ev.name}: 상자 ${ev.n}개 만듦 (판자 ${ev.planks}${ev.logs ? ` · 원목 ${ev.logs}` : ""})` });
        reportNote(ev.name, `(craft done) You made ${ev.n} chest(s) from your wood (${ev.planks} planks${ev.logs ? `, ${ev.logs} logs` : ""}); they are in your pockets now.`, 0);
      } else {
        this.add({ kind: "event", type: "note", text: `${ev.name}: 상자 만들기 실패 (${ev.reason || "?"})` });
        reportNote(ev.name, `(craft failed) Making a chest did not work: ${ev.reason || "unknown"}. Get wood first (2 logs or 8 planks a chest) or ask for a chest.`, 0);
      }
      return;
    }
    // v0.29: borrowing (a crafting table, logs ...), throwing junk out of full pockets, pockets full of things it keeps
    if (ev.kind === "borrow") {
      // v0.46: wood for a craft: the friend walked off ("too far") -> the next one near (or the player) instead
      if (!ev.ok && this.modBrain?.borrowRetry?.(ev)) { this.add({ kind: "event", type: "note", text: `${ev.name}: ${ev.from}에게서 못 빌려서 (${ev.reason || "?"}) 다른 사람한테 빌리는 중` }); return; }
      if (ev.ok) {
        this.add({ kind: "event", type: "note", text: `${ev.name} ← ${ev.from}: ${items(ev.items)} (빌림)` });
        reportNote(ev.name, `(borrow done) You got ${items(ev.items)} from ${ev.from}.`, 0);
      } else {
        this.add({ kind: "event", type: "note", text: `${ev.name}: ${ev.from}에게서 빌리기 실패 (${ev.reason || "?"})` });
        reportNote(ev.name, `(borrow failed) Borrowing from ${ev.from} did not work: ${ev.reason || "unknown"}. Ask for it instead.`, 0);
      }
      return;
    }
    // v0.58.0: the player hit a companion (one event per burst of hits) / a kill during a hunting contest
    if (ev.kind === "ropeDown") { this.log("hub", `${ev.name}: came down the Skull Cavern rope shaft to the player (y ${ev.y})`); this.add({ kind: "event", type: "note", text: `${ev.name}: 해골광산 줄 타고 따라 내려옴` }); return; }   // v0.61.0
    if (ev.kind === "signText") { this.log("hub", `${ev.name}: sign at ${ev.x} ${ev.y} ${ev.z} ${ev.ok ? "written" : "NOT written"}${ev.read !== undefined ? ` (reads "${ev.read}")` : ""}${ev.why ? ` - ${ev.why}` : ""}`); return; }   // v0.61.7
    if (ev.kind === "slidecheck") { this.log("hub", `match push check: ${ev.name} moved ${ev.moved} blocks (${ev.what}; ${ev.why})`); return; }   // v0.61.4
    if (ev.kind === "matchdiag") { this.log("hub", `match hit check: ${ev.by || "(ring)"} -> ${ev.target} ${ev.amount} (${ev.type}) health ${ev.hp0} -> ${ev.hp1} via ${ev.way}${ev.out ? ", knocked out" : ""}${ev.found ? "" : ", target not found"}`); return; }   // v0.61.2
    if (ev.kind === "match") { try { this.modBrain?.match?.onEvent(ev); } catch (e) { this.log("hub", `match: ${e.message}`); } return; }   // v0.61.0
    if (ev.kind === "poke") { try { this.modBrain?.moments?.onPoke(ev); } catch (e) { this.log("hub", `poke: ${e.message}`); } return; }
    if (ev.kind === "linger") { try { this.modBrain?.moments?.onLinger(ev); } catch (e) { this.log("hub", `linger: ${e.message}`); } return; }   // v0.163.0
    if (ev.kind === "hitBackReady") { this.log("hub", "hit back: the hub counts the player's hits now (the mod's own count is off)"); return; }   // v0.94.7
    if (ev.kind === "hitBack") { this.add({ kind: "event", type: "note", text: `${ev.name}: 반격 ${ev.n}번 하고 멈춤` }); return; }
    if (ev.kind === "ownChest") { try { this.modBrain?.moments?.onOwnChest(ev); } catch (e) { this.log("hub", `ownChest: ${e.message}`); } return; }
    if (ev.kind === "kill") { try { this.modBrain?.onHuntKill?.(ev); this.modBrain?.moments?.onKill(ev); } catch (e) { this.log("hub", `kill: ${e.message}`); } return; }
    // v0.59.0: a quest task / a whole quest done (FTB Quests)
    if (ev.kind === "quest" || ev.kind === "named" || ev.kind === "built") { try { this.story?.[ev.kind](ev); } catch (e) { this.log("hub", `story: ${e.message}`); } }   // v0.98.0
    if (ev.kind === "quest") { try { this.modBrain?.moments?.onQuest(ev); } catch (e) { this.log("hub", `quest: ${e.message}`); } return; }
    if (ev.kind === "named") { try { this.modBrain?.moments?.onNamed(ev); } catch (e) { this.log("hub", `named: ${e.message}`); } return; }   // v0.95.6
    if (ev.kind === "pet") {
      // v0.31: a companion went for the player's pet - the game script blocked the hit; tell it once
      this.add({ kind: "event", type: "note", text: `${ev.name}의 공격을 막아 ${ev.pet}을 보호했어요` });
      this.hubNote(ev.name, `(pet) Your hit on the protected ${ev.pet} was blocked. Leave it alone. Never hunt livestock, pets or named animals. Use farm chores or fishing for food.`, 0);
      return;
    }
    if (ev.kind === "guard") {
      // v0.32: the game script made free / following companions fight a monster that went for the player
      if (ev.state === "start") { this.log("hub", `${ev.name}: guard -> fighting ${ev.mob} (it went for ${user})`); this.modBrain?.guardStarted?.(ev.name, ev.mob); return; }
      this.log("hub", `${ev.name}: guard ${ev.state} (${ev.mob})`);
      if (ev.state === "won") {
        this.add({ kind: "event", type: "note", text: `${ev.name}: ${ev.mob} 처치 (${user}를 지킴)` });
        const k = String(ev.name).toLowerCase();
        this.guardNoteAt = this.guardNoteAt || new Map();
        if (Date.now() - (this.guardNoteAt.get(k) || 0) > 90_000) {
          this.guardNoteAt.set(k, Date.now());
          this.pushOp({ op: "info", name: ev.name, text: `[hub] (guard) A ${ev.mob} went for ${user} and you just killed it (the hub sent you in). You are back to what you were doing. Say one short in-character line about it if it fits (or nothing).` });
        }
      }
      return;
    }
    if (ev.kind === "follow") { this.log("hub", `${ev.name}: called back to follow ${ev.to} ${ev.ok ? "" : "(failed)"} ${ev.why || ""}`); return; }
    if (ev.kind === "gate") { this.log("hub", `${ev.name}: gate closed after it at ${ev.x} ${ev.y} ${ev.z}`); return; }
    if (ev.kind === "tidy") {
      this.add({ kind: "event", type: "note", text: `${ev.name}: 주머니가 꽉 차서 정리 (버림: ${items(ev.thrown)}${ev.again ? " · 2분 동안 모은 것" : ""})` });
      this.log("hub", `${ev.name}: pockets full -> threw away ${items(ev.thrown)} (${ev.free ?? "?"} slots free now)`);
      return;
    }
    if (ev.kind === "toss") {
      // v0.168.0: thrown away by its own choice (or the player's word)
      const kept = Object.entries(ev.kept || {}).map(([k, why]) => `${k} (${why})`).join(", ");
      if (ev.ok) { this.add({ kind: "event", type: "note", text: `${ev.name}: 던져서 버림 (${items(ev.items)})` }); return; }
      this.add({ kind: "event", type: "note", text: `${ev.name}: 버리지 않음 (${kept ? `아까운 것: ${Object.keys(ev.kept).join(", ")}` : ev.reason === "not carrying it" ? "갖고 있지 않아요" : ev.reason === "nowhere to throw it here" ? "던질 곳이 없어요" : ev.reason || "?"})` });
      this.hubNote(ev.name, `(toss) Nothing was thrown away: ${kept ? `kept ${kept}` : ev.reason || "unknown"}. Do not try the same again.`, 0);
      return;
    }
    if (ev.kind === "full") {
      const top = (ev.top || []).map(([k, n]) => `${k} x${n}`).join(", ");
      this.add({ kind: "event", type: "note", text: `${ev.name}: 주머니가 꽉 찼어요 (버릴 게 없음)` });
      this.hubNote(ev.name, `(pockets full) Your pockets are full and nothing in them is junk (most: ${top}); you cannot pick anything up or take what someone hands you. Put things away in a chest (deposit ...), hand some to ${this.cfg.userName || "the player"} or a friend (give ...), throw away what you do not need (toss <item> [n]), or ask what to drop - one short line.`, 0);
      return;
    }
    // v0.23: chests and levelling ground (game-script hands), summons from far away, failed teleports
    if (ev.kind === "store") for (const [k, n] of Object.entries(ev.items || {})) this.modBrain?.pieceGone?.(ev.name, k, Number(n) || 1);   // v0.169.0
    if (ev.kind === "store" && ev.why === "gear") {
      // v0.35: old gear put away at the base by the hub - a note, no model call
      this.modBrain?.hands?.delete(String(ev.name || "").toLowerCase());
      if (ev.ok) this.add({ kind: "event", type: "note", text: `${ev.name}: 안 쓰는 옛 장비 상자에 넣음 (${items(ev.items)})` });
      return;
    }
    if (ev.kind === "come") {
      const me = String(ev.name || "").toLowerCase(), plan = this.modBrain?.steps?.get(me);
      this.modBrain?.jobs?.delete(me);
      if (ev.state === "done") {
        this.log("game", `${ev.name}: came over (${ev.dist ?? "?"} blocks${ev.teleported ? ", teleported" : ""})`);
        reportNote(ev.name, `(come done) You are next to ${this.cfg.userName || "the player"} now${ev.teleported ? " (teleported, you were far)" : ""}.${plan?.list?.length ? "" : " Nothing else was planned."}`, 0);
      } else {
        this.add({ kind: "event", type: "note", text: `${ev.name}: 오기 실패 (${ev.reason || "?"})` });
        reportNote(ev.name, `(come failed) Getting over to ${this.cfg.userName || "the player"} did not work: ${ev.reason || "unknown"}.`, 0);
      }
      return;
    }
    if (ev.kind === "store" && ev.why === "full") {
      // v0.37: pockets were full and nothing was junk: the game script put things away by itself
      if (ev.ok) {
        this.add({ kind: "event", type: "note", text: `${ev.name}: 주머니가 꽉 차서 상자에 넣음 (${items(ev.items)})` });
        this.hubNote(ev.name, `(pockets full) Your pockets were full, so the hub put ${items(ev.items)} into the chest at x=${ev.x} y=${ev.y} z=${ev.z} for you (tools, armor and food kept). Mention it in one short line only if it fits.`, 60_000);
      }
      return;
    }
    if (ev.kind === "store" || ev.kind === "take") {
      const mb = this.modBrain, me = String(ev.name).toLowerCase(), h = mb?.hands?.get(me);
      if (h && (h.kind !== ev.kind || (ev.op && h.id && h.id !== Number(ev.op)))) return;
      const receipt = h && mb.receipt?.(me, ev.kind, ev.op) || "";
      if (h?.dest && ev.kind === "store" && !ev.ok && /no chest with room/.test(ev.reason || "")) {
        (mb.failedStores ||= new Map()).set(me, { dest: h.dest, dim: h.dim, at: Date.now() });
      } else if (ev.ok && h?.dest && h.dest === mb?.failedStores?.get(me)?.dest) mb.failedStores.delete(me);
      const where = Number.isFinite(ev.x) ? ` at x=${ev.x} y=${ev.y} z=${ev.z}` : "";
      const what = (ev.want || []).map((w) => w[0]).join(", ");
      if (ev.ok) {
        const fp = Number(ev.fromPack) || 0;   // v0.58.0: some of it came out of the backpack
        this.add({ kind: "event", type: "note", text: `${ev.name} ${ev.kind === "store" ? "→ 상자" : "← 상자"}: ${items(ev.items)}${fp ? ` (배낭에서 ${fp}개)` : ""}` });
        reportNote(ev.name, `(${ev.kind} done) You ${ev.kind === "store" ? "put" : "took"} ${items(ev.items)} ${ev.kind === "store" ? "into" : "out of"} the chest${where}${fp ? ` (${fp} of it out of your backpack)` : ""}${ev.kind === "store" ? " - each thing into the chest whose sign fits it, where there is one" : ""}.${receipt}`, 0);
      } else {
        const moved = items(ev.items);
        const text = moved ? `${ev.name}: 상자에 일부만 넣음 (${moved})` : `${ev.name}: 상자 ${ev.kind === "store" ? "넣기" : "꺼내기"} 실패 (${ev.reason || "?"})`;
        this.add({ kind: "event", type: "note", text });
        reportNote(ev.name, `(${ev.kind} failed) ${ev.kind === "store" ? `Putting ${what || "your things"} away` : `Taking ${what || "it"} out of a chest`} did not work: ${ev.reason || "unknown"}.${moved ? ` Already moved ${moved}.` : ""}${h?.dest && !moved ? ` Do not retry ${h.dest} until checked.` : ""}${receipt}`, 0);
      }
      return;
    }
    // v0.27: the machine hand
    if (ev.kind === "machine") {
      const where = Number.isFinite(ev.x) ? ` (${ev.block || "machine"} at x=${ev.x} y=${ev.y} z=${ev.z})` : "";
      const put = items(ev.put), got = items(ev.got);
      if (ev.ok) {
        this.add({ kind: "event", type: "note", text: `${ev.name}: 기계 ${String(ev.block || "").split(":").pop()}${put ? ` ← ${put}` : ""}${got ? ` → ${got}` : ""}` });
        reportNote(ev.name, `(machine done) ${put ? `You put ${put} into the machine` : ""}${put && got ? " and " : ""}${got ? `${put ? "took out" : "You took"} ${got}` : ""}${where}.${ev.reason ? ` (${ev.reason})` : ""}`, 0);
      } else {
        this.add({ kind: "event", type: "note", text: `${ev.name}: 기계 쓰기 실패 (${ev.reason || "?"})` });
        reportNote(ev.name, `(machine failed) Using the machine${where} did not work: ${ev.reason || "unknown"}.${put ? ` The inputs (${put}) are in the machine now.` : ""}`, 0);
      }
      return;
    }
    if (ev.kind === "home") {
      const where = { spawn: "월드 스폰", bed: "리스폰 지점(침대)", pos: ev.label || "장소" }[ev.kind2 || ev.how] || "스폰";
      this.add({ kind: "event", type: "note", text: ev.ok ? `${this.cfg.userName || "나"}: ${where}(으)로 이동 (${ev.x}, ${ev.y}, ${ev.z})${(ev.with || []).length ? ` · 같이: ${ev.with.join(", ")}` : ""}` : `이동 실패: ${ev.reason || "?"}` });
      if (ev.ok) for (const n of ev.with || []) this.hubNote(n, `${this.cfg.userName || "The player"} took everyone to ${ev.how === "pos" ? ev.label : ev.how === "bed" ? "their bed (respawn point)" : "the world spawn"} (x=${ev.x} y=${ev.y} z=${ev.z}); you were teleported along. One short line if it fits.`, 0);
      return;
    }
    // v0.50.0: the player pointed at something; the player built something
    if (ev.kind === "ping") { const who = this.modBrain?.moments?.onPing(ev); this.log("hub", `ping at ${ev.x} ${ev.y} ${ev.z} (${ev.block}, ${ev.dist} blocks)${who ? ` -> ${who}` : ""}`); return; }
    if (ev.kind === "built") { const who = this.modBrain?.moments?.onBuilt(ev); this.log("hub", `the player built ${ev.n} blocks at ${ev.x} ${ev.y} ${ev.z}${who ? ` -> ${who} comes to look` : ""}`); return; }
    // v0.49.0: crouch signals (twice looking at a companion = it follows / stops; three times = everyone near)
    if (ev.kind === "sneak") {
      const r = this.modBrain?.along?.sneak(ev);
      this.log("hub", `crouch x${ev.n}${ev.target ? ` at ${ev.target}` : ""} -> ${r ? `${r.did}: ${r.who.join(", ") || "nobody"}` : "nothing"}`);
      return;
    }
    // v0.34: marked corners and the block hand
    if (ev.kind === "mark") {
      this.marks ||= {};
      // v0.49.0: where the player stood and looked (a building spot marked as a line extends the way they look)
      this.marks[ev.n === 2 ? 2 : 1] = { x: ev.x, y: ev.y, z: ev.z, dim: ev.dim || "", at: Date.now(), yaw: Number.isFinite(ev.yaw) ? ev.yaw : null, px: Number.isFinite(ev.px) ? ev.px : null, pz: Number.isFinite(ev.pz) ? ev.pz : null };
      if (this.modBrain?.site?.onMark(ev)) return;
      if (ev.n === 2) try { this.modBrain?.decorMarked?.(); } catch (e) { this.log("hub", `decorate: ${e.message}`); }   // v0.137.0
      if (ev.n === 1 && this.marks[2] && this.marks[2].dim === ev.dim) this.marks[2].at = Date.now();
      const ar = this.area();
      // v0.55.0: say when it took the block under the feet (looking at the sky / too far) or the same spot twice
      const other = this.marks[ev.n === 2 ? 1 : 2];
      const same = other && other.x === ev.x && other.y === ev.y && other.z === ev.z;
      const where = ev.feet ? " (발밑 - 보는 곳에 블록이 없어서)" : "";
      this.systemChat(`§7[허브] 구역 ${ev.n}번 모서리: ${ev.x}, ${ev.y}, ${ev.z}${ev.block ? ` (${ev.block})` : ""}${where}${same ? " · §e1번과 같은 자리예요 - 반대쪽 모서리를 보고 다시 !구역§7" : ar ? ` · 구역 ${ar.size}` : " · 다른 모서리를 보고 한 번 더 !구역"}§r`);
      if (ar) { this.pushOp({ op: "showBox", box: ar.box }); this.add({ kind: "event", type: "note", text: `구역 표시: ${ar.box.slice(0, 3).join(", ")} ~ ${ar.box.slice(3).join(", ")} (${ar.size})` }); }
      return;
    }
    if (ev.kind === "blocks") {
      const what = { fill: "구멍 메우기", clear: "밀기", replace: "블록 바꾸기" }[ev.mode] || "블록 작업";
      const en = { fill: "Filling the holes", clear: "Clearing the area", replace: `Replacing the blocks with ${ev.to || "the new block"}` }[ev.mode] || "The block work";
      const me = String(ev.name || "").toLowerCase();
      if (ev.state === "start") { this.add({ kind: "event", type: "note", text: ev.one ? `${ev.name}: ${ev.block || "블록"} 캐기 시작 (${(ev.box || []).slice(0, 3).join(", ")})` : `${ev.name}: ${what} 시작 (${ev.total}칸${ev.wet ? ` · 강/연못 ${ev.wet}칸은 그대로` : ""})` }); return; }
      if (ev.state === "need") {
        this.add({ kind: "event", type: "note", text: `${ev.name}: ${what} 재료 부족 (${ev.to} ${ev.count}개쯤 더)` });
        // v0.37.2: the hub gets the blocks itself (chest / friend / mining away from the area); the model is told what happens
        let how = "";
        try { how = this.modBrain?.blocksNeed?.(ev) || ""; } catch (e) { this.log("hub", `blocks need: ${e.message}`); }
        if (how) {
          this.hubNote(ev.name, `(blocks need) ${en} paused after ${ev.done} of ${ev.total}: about ${ev.count} more ${ev.to} are needed. ${how === "chest" ? "The hub is taking them out of a chest for you" : how === "friend" ? "A friend is handing you some" : "You are mining them now, away from the marked area"}; the work goes on by itself once you carry them (no command needed).`, 0);
          return;
        }
        this.hubNote(ev.name, `(blocks need) ${en} paused after ${ev.done} of ${ev.total}: about ${ev.count} more ${ev.to} are needed and you carry none. Get them (e.g. \`get ${String(ev.to).split(" ")[0]} ${Math.min(64, ev.count)}\`, or take them from a chest); the work goes on by itself as soon as you carry them.`, 0);
        return;
      }
      this.modBrain?.hands?.delete(me);
      const got = items(ev.got), used = items(ev.used);
      if (ev.one && ev.state !== "stopped") {   // v0.38.3: one block (the one the player looks at)
        const ok = ev.state === "done" && ev.done > 0;
        const who = this.cfg.userName || "the player";
        this.add({ kind: "event", type: "note", text: ok ? `${ev.name}: 블록 캐기 끝${got ? ` · 얻음 ${got}` : ""}` : `${ev.name}: 블록 캐기 못 함 (${ev.reason || (ev.skipped ? "그대로 둠" : ev.state)})` });
        this.hubNote(ev.name, ok ? `(block done) You broke the block ${who} pointed at${got ? ` and got ${got}` : ""}.` : `(block failed) You could not break the block ${who} pointed at: ${ev.reason || "it was left alone"}.`, 0);
        return;
      }
      if (ev.state === "done") {
        this.add({ kind: "event", type: "note", text: `${ev.name}: ${what} 끝 (${ev.done}칸${got ? ` · 얻음 ${got}` : ""}${used ? ` · 씀 ${used}` : ""})` });
        reportNote(ev.name, `(blocks done) ${en} is finished: ${ev.done} blocks${ev.skipped ? `, ${ev.skipped} left alone (someone built them, a protected place, chests …)` : ""}.${got ? ` You got ${got}.` : ""}${used ? ` You used ${used}.` : ""}${ev.reason ? ` (${ev.reason})` : ""}`, 0);
      } else if (ev.state !== "stopped") {
        this.add({ kind: "event", type: "note", text: `${ev.name}: ${what} 못 함 (${ev.reason || ev.state})` });
        reportNote(ev.name, `(blocks failed) ${en} stopped: ${ev.reason || ev.state} (${ev.done || 0} blocks done).`, 0);
      }
      return;
    }
    // v0.33.1: exploring / splitting up (game script)
    if (ev.kind === "explore") {
      const mb = this.modBrain, me = String(ev.name || "").toLowerCase();
      const seen = (ev.seen || []).join(", ");
      const st = this.stateRaw;
      const rel = (x, z) => (st && Number.isFinite(st.x) && Number.isFinite(x) ? `${Math.round(Math.hypot(x - st.x, z - st.z))} blocks ${compass(x - st.x, z - st.z)} of ${this.cfg.userName || "the player"}` : "");
      if (ev.state === "start") { this.add({ kind: "event", type: "note", text: `${ev.name}: 탐험 출발 (${ev.tx}, ${ev.tz} 쪽)` }); return; }
      const hand = mb?.hands?.get(me);
      if (ev.op && (!hand || hand.kind !== "explore" || hand.id !== ev.op)) return;
      if (mb && ev.state !== "start") { mb.hands?.delete(me); if (/^explore/i.test(mb.jobs.get(me) || "")) mb.jobs.delete(me); }
      let receipt = "";
      if (ev.op && mb?.turnGuard) {
        (mb.exploreReceipts ||= new Map()).set(me, { id: ev.op, valid: mb.turnGuard(me) });
        receipt = ` [op ${ev.op}]`;
      }
      if (ev.state === "resource" && ev.block && ev.resource) {
        (mb.scouted ||= new Map()).set(me, { item: ev.resource, block: ev.block, dim: ev.dim, x: ev.bx, y: ev.by, z: ev.bz, at: Date.now() });
        const next = mb.steps.get(me)?.list;
        if (next?.length && next[0].startsWith("mine " + ev.resource + " ")) next[0] = next[0].replace("mine " + ev.resource + " ", "mine " + ev.block + " ");
        if (mb.confirmHand?.(ev,hand,"(explore done)")) { mb.exploreReceipts.delete(me); return; }
        this.hubNote(ev.name, `(explore done)${receipt} Found exposed ${ev.block} at ${ev.bx} ${ev.by} ${ev.bz}. Continue the planned work here.`, 0);
        return;
      }
      if (ev.state === "found") {
        this.add({ kind: "event", type: "note", text: `${ev.name}: ${ev.biome} 찾음 (${ev.x}, ${ev.y}, ${ev.z})` });
        if (mb.confirmHand?.(ev,hand,"(explore done)")) mb.exploreReceipts.delete(me);
        else this.hubNote(ev.name, `(explore done)${receipt} You found it: you are standing in ${ev.biome} at x=${ev.x} y=${ev.y} z=${ev.z} (${rel(ev.x, ev.z)}). You stay here so ${this.cfg.userName || "the player"} can come (or teleport to you). Tell everyone in one short line.`, 0);
        for (const c of this.modCharacters()) {
          const other = mb?.hands.get(c.name.toLowerCase());
          if (!hand?.group || other?.kind !== "explore" || other.group !== hand.group || other.label !== hand.label || c.name.toLowerCase() === me) continue;
          this.pushOp({ op: "exploreStop", name: c.name, group: hand.group });
          this.hubNote(c.name, `${ev.name} found ${ev.biome} at x=${ev.x} z=${ev.z} (${rel(ev.x, ev.z)}). Your part of that search is over. One short line if it fits.`, 0);
        }
        return;
      }
      if (ev.state === "stopped" || ev.state === "stopped-stay") return;
      const far = Number.isFinite(ev.farX) ? ` The nearest ${ev.farBiome || "one"} from where you stand is about ${ev.farDist} blocks ${compass(ev.farX - ev.x, ev.farZ - ev.z)} (x=${ev.farX} z=${ev.farZ}; ${rel(ev.farX, ev.farZ)}).` : (ev.want || []).length ? " None of what you were looking for is anywhere near." : "";
      this.add({ kind: "event", type: "note", text: `${ev.name}: 탐험 끝${seen ? ` (본 곳: ${seen})` : ""}${Number.isFinite(ev.farX) ? ` · 가장 가까운 ${ev.farBiome}: ${ev.farX}, ${ev.farZ}` : ""}` });
      if (mb?.confirmHand?.(ev,hand,ev.state === "failed" ? "(explore failed)" : "(explore done)")) { mb.exploreReceipts.delete(me); return; }
      this.hubNote(ev.name, ev.state === "failed" ? `(explore failed)${receipt} Exploring did not work: ${ev.reason || "unknown"}.` : `(explore done)${receipt} ${ev.reached ? "You got to the end of your walk" : "You walked as long as you could"} (x=${ev.x} z=${ev.z}). Land you passed: ${seen || "nothing new"}.${far} ${ev.back ? `You are heading back to ${ev.back}.` : "You can choose your next activity here."} Report in one short line.`, 0);
      return;
    }
    // v0.33: experience and enchanting (game script)
    if (ev.kind === "trade") {
      // v0.41: a villager trade the game script ran for a companion
      const list = (o) => Object.entries(o || {}).map(([k, n]) => `${n} ${k}`).join(", ");
      const where = Number.isFinite(ev.x) ? ` at x=${ev.x} y=${ev.y} z=${ev.z}` : "";
      if (ev.ok && ev.done > 0) {
        this.add({ kind: "event", type: "note", text: `${ev.name}: 주민(${ev.prof || "?"})과 거래 ${ev.done}번 · 받음 ${list(ev.got) || "-"} · 냄 ${list(ev.paid) || "-"}${ev.reason ? ` (${ev.reason}에서 멈춤)` : ""}` });
        reportNote(ev.name, `(trade done) You traded ${ev.done} time${ev.done === 1 ? "" : "s"} with the ${ev.prof || "villager"}${where}: you got ${list(ev.got) || "nothing"} and paid ${list(ev.paid) || "nothing"}${ev.done < (ev.want || ev.done) ? ` (${ev.want} were planned; it stopped: ${ev.reason || "?"})` : ""}. It is in your pockets now.`, 0);
      } else {
        this.add({ kind: "event", type: "note", text: `${ev.name}: 주민 거래 못 함 (${ev.reason || "?"})` });
        reportNote(ev.name, `(trade failed) Trading with the ${ev.prof || "villager"}${where} did not work: ${ev.reason || "unknown"}.`, 0);
      }
      return;
    }
    if (ev.kind === "enchant") {
      this.modBrain?.handEnded?.(ev.name, /^enchant\b/i);   // v0.47.1
      const where = Number.isFinite(ev.x) ? ` at the enchanting table x=${ev.x} y=${ev.y} z=${ev.z}` : "";
      if (ev.ok) {
        const got = (ev.got || []).join(", ");
        this.add({ kind: "event", type: "note", text: `${ev.name}: 인챈트 ${ev.item} → ${got || "?"} (레벨 ${ev.spent} · 청금석 ${ev.spent} 씀, 이제 레벨 ${ev.level})` });
        reportNote(ev.name, `(enchant done) You enchanted your ${ev.item}${where}: ${got || "something"} (slot ${ev.slot}, needed level ${ev.cost}; you paid ${ev.spent} levels and ${ev.spent} lapis_lazuli, you are level ${ev.level} now; ${ev.power || 0} bookshelves around the table).`, 0);
      } else {
        this.add({ kind: "event", type: "note", text: `${ev.name}: 인챈트 못 함 (${ev.reason || "?"})` });
        const costs = Array.isArray(ev.costs) && ev.costs.some((c) => c > 0) ? ` Here the slots need level ${ev.costs.map((c, i) => `${i + 1}: ${c || "-"}`).join(", ")} (${ev.power || 0} bookshelves).` : "";
        reportNote(ev.name, `(enchant failed) Enchanting${ev.item ? ` your ${ev.item}` : ""} did not work: ${ev.reason || "unknown"}. You are level ${ev.level ?? 0}.${costs}`, 0);
      }
      return;
    }
    if (ev.kind === "joinDry") { this.add({ kind: "event", type: "note", text: `${ev.name}: 접속 때 물속이라 플레이어 옆으로 옮김 (모드 길찾기가 게임을 멈추지 않게)` }); return; }
    if (ev.kind === "stageRest") {
      this.add({kind:"event",type:"note",text:`동료 작업 오류 반복 · ${ev.stage} 기능만 ${ev.seconds}초 뒤에 다시 시도해요.`});
      return;
    }
    if (ev.kind === "stageDied") { this.log("hub", `game script: hands part "${ev.stage}" died without a catchable error (x${ev.count})`); return; }
    if (ev.kind === "bucket") {
      // v0.47.1: the hub's bucket filling (start / end)
      if (ev.state === "start") { this.add({ kind: "event", type: "note", text: `${ev.name}: ${ev.liquid === "lava" ? "용암" : "물"} 뜨러 감 (${(ev.liquidAt || []).join(", ")}, 기지·집 밖)` }); return; }
      this.modBrain?.handEnded?.(ev.name, /^(get|bucket)\b.*bucket/i);
      const what = ev.liquid === "lava" ? "lava_bucket" : "water_bucket";
      this.add({ kind: "event", type: "note", text: ev.ok ? `${ev.name}: ${what} ${ev.got}개 채움` : `${ev.name}: ${ev.liquid === "lava" ? "용암" : "물"} 못 뜸 (${ev.reason || "?"})` });
      if (hand?.kind === "bucket" && brain.confirmHand?.(ev,hand,ev.ok ? "(bucket done)" : "(bucket failed)")) return;
      this.hubNote(ev.name, ev.ok ? `(bucket filled) You have ${ev.got} ${what} now${ev.reason && ev.reason !== "done" ? ` (${ev.reason})` : ""}.` : `(bucket failed) ${ev.reason || "?"}. ${/no empty bucket/.test(ev.reason || "") ? "Make a bucket first (craft bucket 1 needs 3 iron_ingot)." : /within 24/.test(ev.reason || "") ? "Walk to a lake, river or the sea away from the base first, then try again." : ""}`, 0);
      return;
    }
    if (ev.kind === "fish") {
      // v0.45.1: the hub's fishing (start / end)
      const mb = this.modBrain;
      const me = String(ev.name).toLowerCase(), h = mb?.hands?.get(me), how = ev.lava ? "용암 " : "";
      if (ev.state === "start") {
        if (h?.kind === "fish" && h.id === Number(ev.op)) h.lava = ev.lava === true;   // v0.170.0: which one the game script chose
        this.add({ kind: "event", type: "note", text: `${ev.name}: ${how}낚시 시작 (${ev.n}마리 목표)` }); return;
      }
      if ((h && h.kind !== "fish") || (ev.op && h?.id !== Number(ev.op))) return;
      sunReceipt(mb,me,ev);
      if (mb && ev.lava) (mb.lavaFished ||= new Map()).set(me, Date.now());   // v0.173.0: not offered again at once
      mb?.handEnded?.(me, /^fish\b/i);
      const receipt = mb?.receipt?.(me, "fishing", ev.op) || "";
      const list = Object.entries(ev.caught || {}).map(([k, n]) => `${k} ${n}`).join(", ");
      this.add({ kind: "event", type: "note", text: ev.count ? `${ev.name}: ${how}낚시 끝 · ${ev.count}마리 (${list})${ev.reason && ev.reason !== "done" ? ` · ${ev.reason}` : ""}` : `${ev.name}: 낚시 못 함 (${ev.reason || "?"})` });
      reportNote(ev.name, ev.count ? `(fishing done) You fished ${ev.count} time(s)${ev.lava ? " in lava" : ""}${list ? `: ${list}` : ""} - in your pockets now${ev.reason && ev.reason !== "done" ? ` (ended: ${ev.reason})` : ""}. You may say what you caught in a short line.${receipt}` : `(fishing failed) ${ev.reason || "?"}.${receipt}`, 0);
      return;
    }
    if (ev.kind === "learn") {
      // v0.53.0: a skill book a companion read
      const bk = BOOK_INFO[ev.book] || { ko: ev.book, en: ev.book };
      if (ev.known) { this.add({ kind: "event", type: "note", text: `${ev.name}: ${bk.ko}은(는) 이미 읽은 책 (그대로 둠)` }); return; }
      this.add({ kind: "event", type: "note", text: `${ev.name}: 📖 ${bk.ko} 읽음${bk.ko2 ? ` · ${bk.ko2}` : ""}` });
      this.hubNote(ev.name, `(skill book) You just read "${bk.en}"${bk.effect ? ` - from now on: ${bk.effect}` : " (its skill does nothing for you yet)"}. React briefly, in character.`, 0);
      return;
    }
    if (ev.kind === "farm") {
      // v0.53.0: the farm hand
      const mb = this.modBrain, me = String(ev.name).toLowerCase();
      const current=mb?.hands?.get(me);
      if (current && (current.kind!=="farm" || (ev.op && current.id!==Number(ev.op)))) return;
      sunReceipt(mb,me,ev);
      if (current) mb.hands.delete(me);
      if (mb?.jobs?.get(me) && /^(farm|harvest|plant|water|pick_fruit|harvest_cane|place_sprinklers)/i.test(mb.jobs.get(me))) mb.jobs.delete(me);
      const n = ev.n || {};
      const ko = [["harvest", "수확"], ["plant", "심기"], ["water", "물주기"], ["fruit", "과일"], ["cane", "사탕수수·대나무"], ["sprinklers", "스프링클러"],["returntools","도구 반납"],["feed","급여"],["pet","쓰다듬기"],["gift","반려동물 선물"],["shear","마법가위"],["milk","착유"],["produce","축산물 수거"],["stock","기계 투입"],["collect","완성품 수거"],["store","창고 보관"],["ship","출하"]].filter(([k]) => n[k]).map(([k, t]) => `${t} ${n[k]}`).join(" · ");
      const en = [["harvest", "harvested"], ["plant", "planted"], ["water", "watered"], ["fruit", "fruit picked"], ["cane", "cane / bamboo columns cut"], ["sprinklers", "sprinklers set"],["returntools","tools returned"],["feed","animals fed"],["pet","animals petted"],["gift","pet gifts for player"],["shear","animals sheared"],["milk","milked"],["produce","animals yielding produce"],["stock","machines started"],["collect","machines emptied"],["store","stored"],["ship","shipped"]].filter(([k]) => n[k]).map(([k, t]) => `${t} ${n[k]}`).join(", ");
      const got = Object.entries(ev.got || {}).map(([k, c]) => `${k} ${c}`).join(", ");
      const notes = (ev.notes || []).join("; ");
      if (ev.reason === "stopped") { this.add({ kind: "event", type: "note", text: `${ev.name}: 농사 멈춤${ko ? ` · ${ko}` : ""}` }); return; }
      this.add({ kind: "event", type: "note", text: ko ? `${ev.name}: 농사 · ${ko}${got ? ` · ${got}` : ""}${notes ? ` · ${notes}` : ""}` : `${ev.name}: 농사 할 게 없음${notes ? ` (${notes})` : ev.reason ? ` (${ev.reason})` : ""}` });
      reportNote(ev.name, ko ? `(farm done) ${en}${got ? `; ${ev.cycle || ev.delivered?"harvested":"in your pockets"}: ${got}` : ""}${notes ? `. Notes: ${notes}` : ""}.` : `(farm failed) Nothing to do there${notes ? `: ${notes}` : ev.reason ? `: ${ev.reason}` : ""}.`, 0);
      return;
    }
    if (ev.kind === "backpack") {
      // v0.52.0: the backpack on a companion's back
      const list = Object.entries(ev.items || {}).map(([k, n]) => `${k} ${n}`).join(", ");
      if (ev.state === "on") { this.add({ kind: "event", type: "note", text: `${ev.name}: 배낭 멤 (${ev.pack})${ev.off ? ` · ${ev.off}는 주머니로` : ""}` }); this.hubNote(ev.name, `(backpack) You put the ${ev.pack} on your back${ev.off ? ` (the ${ev.off} went into your pockets - the backpack takes its place)` : ""}. Full pockets go into it by itself; what is in it is listed with your gear.`, 0); return; }
      if (ev.state === "stored") { this.log("hub", `${ev.name}: pockets full -> into its backpack: ${list} (${ev.free} slots free now)`); return; }
      const me = String(ev.name).toLowerCase(), mb = this.modBrain;
      if (mb?.hands?.get(me)?.kind === "backpack") mb.hands.delete(me);
      this.add({ kind: "event", type: "note", text: ev.ok ? `${ev.name}: 배낭${ev.state === "unpack" ? "에서 꺼냄" : "에 넣음"} · ${list}` : `${ev.name}: 배낭 ${ev.state === "unpack" ? "꺼내기" : "넣기"} 못 함 (${ev.reason || "?"})` });
      reportNote(ev.name, ev.ok ? `(backpack done) ${ev.state === "unpack" ? `Out of your backpack into your pockets: ${list}.` : `Into your backpack: ${list}.`}` : `(backpack failed) ${ev.reason || "?"}.`, 0);
      return;
    }
    if (ev.kind === "bank") {
      // v0.51.0: coins into the owner's bank account at a Numismatics bank terminal
      const mb = this.modBrain, me = String(ev.name).toLowerCase();
      const list = Object.entries(ev.coins || {}).map(([k, n]) => `${k.replace(/^numismatics:/, "")} ${n}`).join(", ");
      this.add({ kind: "event", type: "note", text: ev.ok ? `${ev.name}: 은행 터미널에 동전 입금 · ${list} (¤${ev.spurs}${ev.balance != null ? ` · 잔고 ¤${ev.balance}` : ""})` : `${ev.name}: 동전 입금 못 함 (${ev.reason || "?"})` });
      reportNote(ev.name, ev.ok
        ? `(bank done) You put your coins into ${this.cfg.userName || "the owner"}'s bank account at the bank terminal: ${list} (¤${ev.spurs})${ev.balance != null ? `; the account holds ¤${ev.balance} now` : ""}.`
        : `(bank failed) ${ev.reason || "?"}.`, 0);
      if (!ev.ok && mb?.hands?.get(me)?.kind === "bank") mb.hands.delete(me);
      return;
    }
    if (ev.kind === "chop") {
      // v0.51.0: the hub's tree felling (bottom log, the whole trunk comes down)
      const mb = this.modBrain, me = String(ev.name).toLowerCase();
      if (mb?.chopRetry?.(ev)) return;   // v0.133.0: on to the next known trees
      if (mb?.jobs?.get(me) && /^(get|mine|collect|gather|chop|fell|cut_tree|lumber)/i.test(mb.jobs.get(me))) mb.jobs.delete(me);
      const list = Object.entries(ev.got || {}).map(([k, n]) => `${k} ${n}`).join(", ");
      if (ev.reason === "stopped") { if (mb?.hands?.get(me)?.kind === "chop") mb.hands.delete(me); this.add({ kind: "event", type: "note", text: `${ev.name}: 나무 베기 멈춤${ev.logs ? ` · ${list}` : ""}` }); return; }
      this.add({ kind: "event", type: "note", text: ev.logs ? `${ev.name}: 나무 ${ev.trees}그루 베기 · ${list}${ev.reason ? ` · ${ev.reason}` : ""}` : `${ev.name}: 나무 못 벰 (${ev.reason || "?"})` });
      reportNote(ev.name, ev.logs
        ? `(chop done) You felled ${ev.trees} tree(s) from the bottom log: ${list} - in your pockets now${ev.reason ? ` (stopped: ${ev.reason})` : ""}.`
        : `(chop failed) ${ev.reason || "?"}. Trees are felled from where you stand (within 20 blocks): go nearer to a forest first (goto), then chop again.`, 0);
      return;
    }
    if (ev.kind === "smelt") {
      // v0.46: smelt and go (the hub loads the furnace, the companion does something else meanwhile)
      const mb = this.modBrain, me = String(ev.name).toLowerCase();
      const at = ev.x !== undefined ? ` (${ev.x}, ${ev.y}, ${ev.z})` : "";
      const fuel = items(ev.fuel), got = items(ev.got);
      if (ev.state === "walk") { this.add({ kind: "event", type: "note", text: `${ev.name}: 화로${ev.placed ? "(갖고 있던 걸 내려놓음)" : ""}에 ${ev.item} 넣으러 감${at}${ev.fuelFromChest ? ` · 근처 상자에서 연료 ${items(ev.fuelFromChest)}` : ""}` }); return; }
      if (ev.state === "fetch") { this.add({ kind: "event", type: "note", text: `${ev.name}: 화로에서 꺼내러 감${at}` }); return; }
      if (ev.state === "loaded") {
        if (ev.remaining) this.add({kind:"event",type:"note",text:ev.name+" 연료 부족 · "+ev.item+" "+ev.remaining+"개는 주머니에 남겼어요"});
        if (ev.wait) {
          this.add({kind:"event",type:"note",text:ev.name+" 화로에 "+ev.item+" "+ev.n+"개 투입 · 회수 후 다음 작업"});
          return;
        }
        if (mb?.hands?.get(me)?.kind === "smelt") mb.hands.delete(me);
        const mins = Math.max(1, Math.ceil((ev.secs || 0) / 60));
        this.add({ kind: "event", type: "note", text: `${ev.name}: 화로에 ${ev.item} ${ev.n}개 넣음${fuel ? ` · 연료 ${fuel}` : ""} · 약 ${mins}분 · 그동안 다른 일` });
        reportNote(ev.name, `(smelt done) You loaded ${ev.n} ${ev.item}${fuel ? ` and ${fuel} as fuel` : ""} into the furnace at x=${ev.x} y=${ev.y} z=${ev.z}. It smelts on its own now (about ${mins} min)${ev.short ? "; the fuel may not last for all of it" : ""} - you do not wait by it: do something else meanwhile. You get a note when it is ready; the result goes into your pockets when you pass by the furnace, or send \`smelt_collect\` to walk back for it.`, 0);
        return;
      }
      if (ev.state === "ready") {
        this.add({ kind: "event", type: "note", text: `${ev.name}: 화로 다 됨 · ${ev.out} ${ev.n}개${at}` });
        this.hubNote(ev.name, `(smelt ready) The furnace at x=${ev.x} y=${ev.y} z=${ev.z} is done: ${ev.n} ${ev.out} waiting. If you need it now, send \`smelt_collect\`; otherwise finish what you are doing - it is picked up when you pass by.`, 0);
        return;
      }
      if (ev.state === "collected") {
        if (!ev.auto && hand?.kind === "smelt") mb.hands.delete(me);
        this.add({ kind: "event", type: "note", text: ev.ok ? `${ev.name}: 화로에서 꺼냄 · ${got}${ev.left ? ` (아직 ${ev.left}개 남음)` : ""}` : `${ev.name}: 화로가 아직 덜 됨` });
        if (!ev.auto && ev.op && hand?.kind === "smelt") reportNote(ev.name,ev.ok ? "(smelt done) Collected " + got + "." : "(smelt failed) Nothing ready yet.",0);
        else if (!ev.auto) this.hubNote(ev.name, ev.ok ? `(smelt collected) You took ${got} out of the furnace - in your pockets now${ev.left ? ` (${ev.left} more still smelting)` : ""}.` : `(smelt collected) Nothing was done yet in the furnace at x=${ev.x} z=${ev.z}; come back later.`, 0);
        else this.log("hub", `${ev.name}: picked up ${got} from the furnace at ${ev.x} ${ev.y} ${ev.z} while passing by`);
        return;
      }
      if (ev.state === "stalled") {
        this.add({ kind: "event", type: "note", text: `${ev.name}: 화로 연료가 떨어짐 (${ev.item} ${ev.left}개 남음)${at}` });
        this.hubNote(ev.name, `(smelt stalled) The furnace at x=${ev.x} y=${ev.y} z=${ev.z} ran out of fuel with ${ev.left} ${ev.item} left in it. Bring coal / charcoal / planks when it suits you (or \`smelt_collect\` to take what is done).`, 0);
        return;
      }
      if (ev.state === "lost") { this.add({ kind: "event", type: "note", text: `${ev.name}: ${ev.old ? "1시간 넘은 화로는 더 안 챙겨요" : "화로가 없어짐"}${at}` }); return; }
      // failed
      if (mb?.hands?.get(me)?.kind === "smelt") mb.hands.delete(me);
      if (ev.fallback && ev.item && this.cfg.game.minecraft?.smeltFallback !== false) {
        // No free furnace or fuel. The mod can get fuel or make a furnace.
        const line = `smelt ${ev.item}${ev.n ? ` ${ev.n}` : ""}`;
        const plan = mb?.steps?.get(me);
        if (plan) { plan.waitHand = false; delete plan.handId; plan.current = line; }
        if (mb?.sendPlanned) { mb.note(me,line); mb.sendPlanned(ev.name,line,mb.jobAt.get(me)); }
        else this.pushOp({op:"cmd", name:ev.name,line});
        this.add({ kind: "event", type: "note", text: `${ev.name}: 화로에 바로 못 넣어서 (${ev.reason}) 모드 방식으로 굽기` });
        this.log("hub", `${ev.name}: smelt and go failed (${ev.reason}) -> the mod's smelt: ${line}`);
        return;
      }
      this.add({ kind: "event", type: "note", text: `${ev.name}: ${ev.collect ? "화로에서 꺼내기" : "화로에 넣기"} 실패 (${ev.reason || "?"})` });
      reportNote(ev.name, `(smelt failed) ${ev.collect ? "Taking the result out of the furnace" : "Loading the furnace"} did not work: ${ev.reason || "?"}.`, 0);
      return;
    }
    if (ev.kind === "bobber") {
      // v0.45: the mod's fishing bobber was kept out of the world (it crashes the game client)
      this.add({ kind: "event", type: "note", text: `낚시찌를 막았어요 (모드의 낚시찌가 게임을 꺼뜨려요 · ${ev.x} ${ev.y} ${ev.z})` });
      this.log("hub", `mod fishing bobber blocked at ${ev.x} ${ev.y} ${ev.z}`);
      return;
    }
    if (ev.kind === "mend") {
      // v0.45: Mending repaired something with the companion's experience (summed per minute)
      const c = this.modCharacters?.().find((x) => x.name.toLowerCase() === String(ev.name).toLowerCase());
      this.add({ kind: "event", type: "note", text: `${c?.name || ev.name}: 수선으로 내구도 +${ev.fixed} (${(ev.items || []).join(", ")})` });
      return;
    }
    if (ev.kind === "xp") {
      if (ev.level % 5 === 0 || ev.level >= 30) this.add({ kind: "event", type: "note", text: `${ev.name}: 레벨 ${ev.level}` });
      this.log("game", `${ev.name}: level ${ev.before} -> ${ev.level} (${ev.why || "?"})`);
      return;
    }
    if (ev.kind === "xpGive") {
      this.add({ kind: "event", type: "note", text: ev.ok ? `${this.cfg.userName || "나"} → ${ev.to}: 레벨 ${ev.levels} (이제 ${ev.level})` : `레벨 주기 실패: ${ev.reason || "?"}` });
      if (ev.ok) this.hubNote(ev.to, `${this.cfg.userName || "The player"} just gave you ${ev.levels} of their experience levels; you are level ${ev.level} now. Thank them in one short line if it fits.`, 0);
      return;
    }
    if (ev.kind === "flatten") {
      if (ev.state === "start") { this.add({ kind: "event", type: "note", text: `${ev.name}: 땅 고르기 시작 (${ev.x}, ${ev.y}, ${ev.z} 주변 ${ev.r}칸)` }); return; }
      const got = items(ev.got);
      this.add({ kind: "event", type: "note", text: ev.ok ? `${ev.name}: 땅 고르기 끝 (${ev.removed}블록${got ? ` · ${got}` : ""})` : `${ev.name}: 땅 고르기 ${ev.state === "stopped" ? "멈춤" : `실패 (${ev.reason || ev.state})`}` });
      if (ev.state !== "stopped") reportNote(ev.name, ev.ok
        ? `(flatten done) The ground around x=${ev.x} z=${ev.z} is level now at y=${ev.y} (${ev.removed} blocks removed${got ? `; you got ${got}` : ""}; trees, ores and anything someone built were left alone).`
        : `(flatten failed) Levelling the ground stopped: ${ev.reason || ev.state} (${ev.removed || 0} blocks removed).`, 0);
      return;
    }
    // v0.46.3: a house sign went on the front wall beside the door (a new one, or one moved out of a house)
    if (ev.kind === "unbuild") {   // v0.89.0
      const life = this.store.life();
      if (ev.why) {   // v0.92.0: the world was not loaded there: tried again later
        for (const pl of life.places) if (pl.unbuildOp && pl.owner === ev.name) { delete pl.unbuildOp; pl.unbuildAt = Date.now(); }
        return;
      }
      const byOp = ev.op ? life.places.findIndex((pl) => pl.unbuildOp === Number(ev.op)) : -1;
      const i = byOp >= 0 ? byOp : life.places.findIndex((pl) => pl.blocks && pl.unbuildOp && pl.owner === ev.name && pl.name.replace(/ \(-?\d+, -?\d+\)$/, "").endsWith(String(ev.label || "")));
      const wasProp = i >= 0 && !!life.places[i]?.prop;
      if (i >= 0) { const [gone] = life.places.splice(i, 1); if (ev.ok) keepUndone(life, gone, ev.was); this.store.saveLife(); this.emit("life", { life }); }
      this.add({ kind: "event", type: "note", text: `${ev.name}: ${ev.label || "작품"} 철거 (블록 ${ev.n}개)` });
      if (ev.n && !wasProp) this.hubNote(ev.name, ev.temp ? `(unbuild) Your temporary ${ev.label || "project"} was taken down as you planned; its ${ev.n} blocks are back in your pockets.` : `(unbuild) ${this.cfg.userName || "The player"} took your ${ev.label || "project"} down; its ${ev.n} blocks are back in your pockets.`, 0);
      return;
    }
    if (ev.kind === "rebuild") {   // v0.175.0: "!철거 취소"
      const life = this.store.life(), u = (life.undone || []).find((x) => x.op === Number(ev.op)), label = ev.label || "작품";
      if (!u) return;
      delete u.op;
      if (!ev.n) {
        this.store.saveLife();
        this.systemChat(`§7[허브] ${label}: 다시 못 세웠어요. ${ev.why === "far" ? "너무 멀어요. 가까이 가서 다시 해 주세요" : ev.why === "builder" ? `블록을 돌려받은 ${ev.name}이(가) 여기 없어요. 불러온 다음 다시 해 주세요` : Object.keys(ev.short || {}).length ? `${ev.name}에게 그 블록이 이제 없어요` : "그 자리에 다른 게 있어요"}§r`);
        return;
      }
      const pl = putBack(life, u, ev), miss = Object.entries(ev.short || {}).slice(0, 4).map(([k, n]) => `${k} ${n}`).join(", ");
      this.store.saveLife(); this.emit("life", { life });
      this.systemChat(`§7[허브] ${label}: 다시 세웠어요 (블록 ${ev.n}/${ev.total}개${miss ? ` · 모자란 것: ${miss}` : ""}${ev.blocked ? ` · 막힌 자리 ${ev.blocked}칸` : ""}${pl.todo ? " · 나머지는 나중에 이어 지어요" : ""})§r`);
      this.add({ kind: "event", type: "note", text: `${ev.name}: ${label} 철거 취소 (블록 ${ev.n}개)` });
      if (!pl.prop && ev.name) this.hubNote(ev.name, `(unbuild undone) ${this.cfg.userName || "The player"} changed their mind: your ${label} stands again where it was, and it stays.`, 0);
      return;
    }
    if (ev.kind === "signFix") {   // v0.93.1
      if (ev.ok) { const life = this.store.life(), pl = life.places.find((p) => p.name === ev.place); if (pl) { pl.signFixed = true; this.store.saveLife(); } }
      if (ev.n) this.add({ kind: "event", type: "note", text: `${ev.place}: 빈 표지판 ${ev.n}개에 이름을 다시 씀` });
      return;
    }
    if (ev.kind === "houseSign") {
      if (ev.move) {
        if (ev.place) { try { const life = this.store.life(); const pl = life.places.find((p) => p.name === ev.place); if (pl) { pl.signChecked = true; this.store.saveLife(); } } catch {} }
        if (ev.ok) { this.add({ kind: "event", type: "note", text: `${ev.place}: 안에 있던 표지판을 문 옆 벽으로 옮김 (${ev.x}, ${ev.y}, ${ev.z})${ev.text ? ` · "${ev.text}"` : ""}` }); this.log("hub", `${ev.place}: sign moved from ${JSON.stringify(ev.from)} to the wall beside the door ${ev.x} ${ev.y} ${ev.z}`); }
        else if (!/no sign inside/.test(ev.reason || "")) this.log("hub", `${ev.place}: sign not moved (${ev.reason})`);
        return;
      }
      this.modBrain?.hands?.delete?.(String(ev.name).toLowerCase());
      if (ev.ok) {
        this.add({ kind: "event", type: "note", text: `${ev.name}: 표지판을 문 옆 벽에 붙임 (${ev.x}, ${ev.y}, ${ev.z})` });
        this.hubNote(ev.name, `(sign done) Your sign${ev.text ? ` "${ev.text}"` : ""} is on the outside of the front wall, right beside the door (x=${ev.x} y=${ev.y} z=${ev.z}) - signs go there, not inside the house.`, 0);
      } else this.hubNote(ev.name, `(sign failed) Putting up the sign by the door did not work: ${ev.reason || "unknown"}.${/no sign/.test(ev.reason || "") ? " Make one first (`get oak_sign 1`)." : ""}`, 0);
      return;
    }
    // v0.46.2: the lava guard stopped a companion at a lava edge again and again (its path keeps going there)
    if (ev.kind === "lavaEdge") {
      this.noteOnce(`${ev.name}|lavaEdge`, `${ev.name}: 용암 앞에서 멈춤 (${ev.x}, ${ev.y}, ${ev.z}) · 다른 길로`, 120_000);
      this.hubNote(ev.name, `(lava) Your path led into lava at x=${ev.x} y=${ev.y} z=${ev.z}; the hub stopped you at the edge. Do not go that way again: pick another way or another spot (or ask ${user} to bridge it). One short line if it fits.`, 0);
      return;
    }
    if (ev.kind === "summon") {
      // v0.46.1: the game script did not summon it because the player had dismissed it (Player2NPC holds it as sent away)
      if (ev.dismissed) { this.modBrain?.markDismissed?.(ev.name, `summon (${ev.why || "?"}) skipped`); return; }
      if (ev.ok) this.noteOnce(`${ev.name}|summon`, `${ev.name}: 멀리 있어서 불러옴`, 90_000);
      else { this.noteOnce(`${ev.name}|summonfail`, `${ev.name}: 불러와도 안 와요${ev.wait ? ` (${Math.round(ev.wait / 60)}분 뒤 다시)` : ""}`, 600_000); this.log("hub", `${ev.name}: summon (${ev.why || "?"}) did not bring it${ev.fails ? ` (${ev.fails} time(s) in a row)` : ""}${ev.wait ? ` -> next try in ${ev.wait} s` : ""}`); }
      // v0.37: a note (and so a model call) at most every 3 minutes: 11-28 20:31-20:33 the player rowed a boat, the
      // swimmers were brought along every 25 s and Alex commented on each jump ("my game just rubberbanded")
      this.summonNoteAt ||= new Map();
      if (ev.ok && Date.now() - (this.summonNoteAt.get(ev.name) || 0) > 180_000) { this.summonNoteAt.set(ev.name, Date.now()); this.hubNote(ev.name, `You were far away, so the hub brought you right next to ${user} (like the summon key). You are with ${user} now.`, 20_000); }
      return;
    }
    if (ev.kind === "mineReport" || ev.kind === "mineRole") {
      const hand=this.modBrain?.hands.get(String(ev.name).toLowerCase());
      if(ev.role && hand?.kind==="stairs" && ev.op===hand.id) hand.role=ev.role;
      if(ev.text) this.add({ kind:"event", type:"note", text:ev.text });
      return;
    }
    if (ev.kind === "stairs") {
      const hand = this.modBrain?.hands.get(String(ev.name).toLowerCase());
      if (ev.op && hand && (hand.kind !== "stairs" || (hand.id && Number(ev.op)!==hand.id))) return;
      if (ev.mode==="cavern") {
        const start=ev.state==="start";
        this.add({kind:"event",type:"note",text:ev.name+" · 해골광산 노출 광석 "+(start?"채굴 시작":(ev.dug||0)+"개 · "+(ev.reason||ev.state))});
        if (!start && hand?.kind==="stairs") {
          this.modBrain.handEnded(ev.name,/^dig_stairs/);
          if (ev.state!=="stopped") reportNote(ev.name,"(stairs "+(ev.ok?"done":"failed")+") Skull Cavern floor, exposed ore only. Drops: "+(items(ev.got)||"none")+". "+(ev.reason||""),0);
        }
        return;
      }
      const tun = ev.mode === "tunnel", what = tun ? "옆 굴" : "계단";
      if (ev.state === "start") {
        const lane = ({scout:"정찰",haul:"운반",light:"조명"})[ev.role] || (ev.offset === 0 ? "선두" : (ev.offset > 0 ? "오른쪽 " : "왼쪽 ") + Math.abs(ev.offset)+"칸");
        this.add({kind:"event",type:"note",text:`${ev.name} · ${what} 시작 (${ev.dir}, ${lane})`}); return;
      }
      const got = items(ev.got);
      const result = ev.ok ? "완료" : ev.state === "stopped" ? "멈춤" : `중단 (${ev.reason || ev.state})`;
      this.add({kind:"event",type:"note",text:`${ev.name} · ${what} ${result} · ${ev.steps||0}칸 진행 · ${ev.dug||0}블록 채굴${ev.carried?" · 운반 "+ev.carried+"개":""}${ev.found?" · 샛길 "+ev.found+"곳":""}${ev.torches?" · 횃불 "+ev.torches+"개":""}${got?" · "+got:""}`});
      if (ev.state === "stopped" && hand?.kind === "stairs") {
        const k = ev.name.toLowerCase();
        this.modBrain.hands.delete(k);
        if (this.modBrain.jobs.get(k)==="dig_stairs") this.modBrain.jobs.delete(k);
      }
      if (/^(light|haul|scout)$/.test(ev.role)) {
        if (hand?.kind==="stairs") this.modBrain.handEnded(ev.name,/^dig_stairs/);
        return;
      }
      if (ev.ok && ev.role === "lead") {
        reportNote(ev.name, `(stairs done) You led the dig for ${ev.steps||0} steps, broke ${ev.dug||0} blocks and placed ${ev.torches||0} torches. Drops: ${got||"none"}. ${ev.reason||""}`,0);
        return;
      }
      if (ev.state !== "stopped") this.hubNote(ev.name, ev.ok
        ? (tun ? `(stairs done) You dug a ${ev.steps}-block tunnel beside ${user}'s${got ? ` and got ${got}` : ""}; ${user} went on, so you go with them now.` : `(stairs done) You dug ${ev.steps} steps down next to ${user}${got ? ` and got ${got}` : ""}; ${user} went on without the stairs, so you go with them now.`)
        : `(stairs failed) Digging your ${tun ? "tunnel beside" : "staircase next to"} ${user} stopped after ${ev.steps || 0} blocks: ${ev.reason || "unknown"}.`, 0);
      return;
    }
    if (ev.kind === "perch") {
      // v0.28: waiting below a player who is up high / climbing up after all / following again / hopping down
      const t = { wait: `${ev.name}: 내가 높은 데 있어서 밑에서 기다려요 ('올라와' 하면 올라와요)`, climb: `${ev.name}: 따라 올라와요`, follow: `${ev.name}: 다시 따라와요`, jump: `${ev.name}: 높은 데서 뛰어내렸어요 (안 다치게)` }[ev.state];
      // v0.37: wait / follow once per 2 minutes per companion (the script got calmer too); hop-downs always
      if (t) { if (ev.state === "jump" || ev.state === "climb") this.add({ kind: "event", type: "note", text: t }); else this.noteOnce(`${ev.name}|perch|${ev.state}`, t, 120_000); }
      return;
    }
    if (ev.kind === "fence") { this.noteOnce(`${ev.name}|fence|${ev.fix}`, `${ev.name}: ${ev.fix === "restored" ? `부순 울타리 다시 세움` : ev.fix === "ground" ? `울타리 밑/옆 땅 다시 메움` : `울타리 옆에 놓은 블록 치움`} · ${ev.x}, ${ev.y}, ${ev.z}`, 60_000); return; }
    if (ev.kind === "sort") {
      this.modBrain?.hands?.delete(String(ev.name).toLowerCase());
      const top = Object.entries(ev.moved || {}).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => `${k} ${n}`).join(", ");
      this.pushOp({ op: "chestScan" });
      if (ev.ok && ev.byKind) {
        // v0.43: sorted by kind
        const lay = sortLayoutText(ev.layout);
        const fold = (ev.folded || []).map((k) => KIND_LABEL[k] || k).join(", ");
        const wood = Object.entries(ev.wood || {}).map(([k, n]) => `${k} ${n}`).join(", ");
        this.add({ kind: "event", type: "note", text: `${ev.name}: 창고 종류별 정리 (상자 ${ev.chests}개 · ${ev.total}개 옮김${ev.made ? ` · 새 상자 ${ev.made}개${wood ? `(${wood} 씀)` : ""}` : ""}${lay ? ` · ${lay}` : ""}${fold ? ` · 적어서 기타로: ${fold}` : ""}${ev.lack ? ` · 상자 ${ev.lack}개 모자람` : ""})` });
        const rows = (ev.layout || []).filter((r) => r[3] && r[3] !== "empty").map((r) => `${r[3]} (${r[0]} ${r[1]} ${r[2]})${r[6] ? " new" : ""}`).join(", ");
        const retry = ev.lack ? this.modBrain?.sortShort?.(ev) : false;
        reportNote(ev.name, `(sort done) You sorted the base chests by kind: ${ev.total} items moved, ${ev.chests} chests${ev.made ? `, ${ev.made} new chest(s) made from the base's wood and set down` : ""}${rows ? `. Now: ${rows}` : ""}${fold ? `. Too little ${fold} for a chest of its own - it went into misc` : ""}.${ev.lack ? retry ? ` ${ev.lack} more chest(s) were needed and there was no wood at the base: the hub sent you to make them (get chest), and it sorts again once you carry them.` : ` ${ev.lack} more chest(s) were needed; some things share a chest for now.` : ""} Own chests and chests ${this.gameStatus?.playerName || "the player"} named for something else were left alone.`, 0);
        if (ev.made) this.systemChat(`§7[허브] '!창고'로 어느 상자에 뭐가 있는지 볼 수 있어요§r`);
        return;
      }
      this.add({ kind: "event", type: "note", text: ev.ok ? `${ev.name}: 창고 정리 (상자 ${ev.chests}개 · ${ev.total}개 옮김${top ? ` · ${top}` : ""})` : `${ev.name}: 창고 정리 못 함 (${ev.reason || "?"})` });
      reportNote(ev.name, ev.ok ? `(sort done) You sorted the base chests: every item now sits in one chest (${ev.total} items moved between ${ev.chests} chests${top ? `: ${top}` : ""}). Own and free chests were left alone.` : `(sort failed) Sorting the chests did not work: ${ev.reason || "?"}.`, 0);
      return;
    }
    if (ev.kind === "chestPlaced") {
      if (ev.why === "full" && ev.ok) this.add({ kind: "event", type: "note", text: `${ev.name}: 주머니가 꽉 차서 상자 하나 만들어 내려놓음 (${ev.x}, ${ev.y}, ${ev.z})` });
      this.modBrain?.chestPlaced?.(ev);
      return;
    }
    if (ev.kind === "care") {
      // v0.36: a companion looked after the player by itself (food when hungry, torches when they ran out)
      const list = Object.entries(ev.items || {}).map(([k, n]) => `${k} x${n}`).join(", ");
      const nick = ev.to || this.gameStatus?.playerName || "the player";
      this.add({ kind: "event", type: "note", text: `${ev.name} → ${nick}: ${list} (${ev.what === "food" ? "배고파 보여서" : "횃불이 떨어져서"} 알아서 건넴)` });
      this.hubNote(ev.name, ev.what === "food"
        ? `(care) ${nick} was hungry and had nothing to eat, so the hub handed ${nick} ${list} from your pockets for you. You may mention it in one short line if it fits (no command needed).`
        : `(care) ${nick} ran out of torches underground, so the hub handed ${nick} ${list} from your pockets for you. You may mention it in one short line if it fits (no command needed).`, 30_000);
      return;
    }
    if (ev.kind === "along") {
      // v0.36.2: a follower took an ore it spotted on the way (game script, no model call)
      const got = Object.entries(ev.got || {}).map(([k, n]) => `${k} x${n}`).join(", ");
      if (ev.state !== "done" || !got) { this.log("hub", `${ev.name}: along ${ev.block} ${ev.state} (${ev.reason || "nothing"})`); return; }
      const rare = /diamond|emerald|ancient_debris/.test(String(ev.block));
      if (rare) { this.add({ kind: "event", type: "note", text: `${ev.name}: 따라오다 ${ev.block} 캠 (${got})` }); this.log("hub", `${ev.name}: picked up on the way: ${ev.block} -> ${got}`); }
      else this.alongTally(ev);
      if (rare) this.hubNote(ev.name, `(on the way) While following you spotted ${ev.block} and mined it: ${got} is in your pockets now. You may say one short line about the find (no command needed; you keep following).`, 20_000);
      return;
    }
    if (ev.kind === "torch") { this.log("hub", `${ev.name}: ${ev.n} torch(es) put down in the dark (${ev.why === "self" ? "its own spot" : "next to the player"})`); this.torchStats = (this.torchStats || 0) + (Number(ev.n) || 0); return; }
    if (ev.kind === "dryOut") {
      const t = `${ev.name}: ${ev.why === "lava" ? "용암에 빠져서" : ev.why === "drown" ? "물속에서 숨이 차서" : ev.why === "stuck" ? "물속에서 멈춰 있어서" : ev.why === "under" ? "물속에서 못 나오고 있어서 (게임 멈춤 방지)" : ev.why === "unstuck" ? "물에서 헤매고 있어서 (게임 멈춤 방지)" : "물속에서 게임에 들어와서"} ${ev.why === "lava" ? "안전한 땅으로" : ev.dry === false ? "물 위로" : "마른 땅으로"} 옮김 (${(ev.from || []).join(", ")} → ${(ev.to || []).map((n) => Math.floor(n)).join(", ")})${ev.pause ? " · 자꾸 다시 들어가서 3분 동안은 그냥 둠" : ""}`;
      if (ev.why === "lava") { this.add({ kind: "event", type: "note", text: t }); this.hubNote(ev.name, `(lava) You were standing in lava; the hub pulled you out onto safe ground and put the fire out. Stay away from lava.`, 30_000); }
      else if (ev.why === "drown") {
        // Keep rescue unconditional. A guard on hubNote only protects the job,
        // it does not throttle speech. Group repeated rescues by save and body.
        const key = JSON.stringify([this.cfg.world, this.stateRaw?.dimension, actor]);
        const now = Date.now(), rec = (this.rescues ||= new Map()).get(key) || { times:[], spoken:0 };
        rec.times = rec.times.filter(at => now-at < 90000);
        rec.times.push(now);
        this.rescues.set(key, rec);
        this.noteOnce(key+"|drown", t, 60000);
        if (rec.times.length >= 3) {
          rec.times = [];
          brain?.recoverBody?.(ev.name, now, 20000, true);
        } else if (!rec.spoken || now-rec.spoken >= 180000) {
          rec.spoken = now;
          this.hubNote(ev.name, `(drowning) You were running out of air under water; the hub pulled you up${ev.dry === false ? " to the surface" : " onto dry land"}. Do not dive for things - the hub pulls dropped items out of the water for you.`, 30_000);
        }
      }
      else if ((ev.why === "under" || ev.why === "unstuck") && ev.again) {
        // v0.42: pulled out three times in 90 s - what it is doing keeps taking it under water (a goto to a spot in the
        // sea, clay on a river bed …): stop that job instead of letting it walk back in
        this.add({ kind: "event", type: "note", text: `${t} · 자꾸 물속으로 들어가서 하던 일 멈춤` });
        this.log("hub", `${ev.name}: under water again and again (${ev.why}) -> job stopped`);
        try { this.modBrain?.waterStop?.(ev.name); } catch (e) { this.log("hub", `water stop: ${e.message}`); }
      }
      else if (ev.why === "under" || ev.why === "unstuck") { this.noteOnce(`${ev.name}|dry`, t, 60_000); this.log("hub", `${ev.name}: out of the water (${ev.why}) at ${(ev.from || []).join(" ")}`); }
      else if (ev.pause) this.add({ kind: "event", type: "note", text: t });
      else this.noteOnce(`${ev.name}|dry`, t, 60_000);
      return;
    }
    if (ev.kind === "room") { this.modBrain?.roomResult?.(ev); return; }
    if (ev.kind === "setout") { this.modBrain?.pieceResult?.(ev); return; }
    if (ev.kind === "yard") {
      this.add({kind:"event",type:"note",text:ev.name+" · 집 앞 "+(ev.path?"디딤길":"정원")+" · "+ev.item});
      return;
    }
    if (ev.kind === "breakCheck") {
      this.noteOnce("breakCheck", `직접 채굴 후 같은 블록이 서버에 남아 있어요 · ${ev.block} (${ev.x}, ${ev.y}, ${ev.z})`, 15000);
      return;
    }
    if (ev.kind === "guardStop") {
      const result = this.modBrain?.protectedStop?.(ev);
      this.noteOnce(`${ev.name}|guardStop`, `${ev.name} 보호 블록 반복 채굴 중지 (${ev.x}, ${ev.y}, ${ev.z})${result === "rerouted" ? " · 다른 자원 위치로 이동" : ""}`, 30000);
      if (result === "stopped") this.hubNote(ev.name, `The path kept breaking a protected ${ev.block} at ${ev.x} ${ev.y} ${ev.z}. It was stopped. Choose another site away from the buildings before gathering again.`, 60000);
      return;
    }
    if (ev.kind === "builtGuard") {   // v0.38.2
      this.noteOnce(`${ev.name}|builtGuard`, `🛡 ${ev.name}: 건물에서 뜯은 ${ev.block} ${ev.n}개 되돌림 (${ev.x}, ${ev.y}, ${ev.z} 근처)`, 60_000);
      this.hubNote(ev.name, `(house) You broke ${ev.n} block(s) of a building (${ev.block} near ${ev.x} ${ev.y} ${ev.z}); the hub put them back. Never take blocks out of houses, walls or roofs - logs come from trees in the wild.`, 60_000);
      return;
    }
    if (ev.kind === "unwall") {   // v0.42.1
      this.noteOnce(`${ev.name}|unwall`, `${ev.name}: 블록 안에 끼어서 옆 빈자리로 꺼냄 (${(ev.from || []).join(", ")})`, 60_000);
      this.log("hub", `${ev.name}: stuck inside blocks at ${(ev.from || []).join(" ")} -> moved to ${(ev.to || []).map((n) => Math.floor(n)).join(" ")}`);
      return;
    }
    if (ev.kind === "groundGuard") {   // v0.42
      this.noteOnce(`${ev.name}|groundGuard`, `🛡 ${ev.name}: 마을 근처 바닥을 파서 ${ev.block} ${ev.n}개 다시 메움 (${ev.x}, ${ev.y}, ${ev.z} 근처)`, 60_000);
      this.log("hub", `${ev.name}: dug ${ev.n} block(s) of open ground near the village (${ev.block} at ${ev.x} ${ev.y} ${ev.z}) -> filled back`);
      this.hubNote(ev.name, `(village ground) You dug into the open ground near the village (${ev.block} at ${ev.x} ${ev.y} ${ev.z}); the hub filled it back. Near a village or the base never dig down into the floor: start a mine from the face of a cliff or a hillside (dig sideways into the wall), or go away from the village first.`, 60_000);
      return;
    }
    if (ev.kind === "scaffold") { this.noteOnce(`${ev.name}|scaffold`, `${ev.name}: 올라가거나 건너려고 놓은 ${ev.block} ${ev.n}개 치움 (${ev.x}, ${ev.y}, ${ev.z} 근처)`, 60_000); return; }   // v0.38.2
    if (ev.kind === "res") { if (this.worldAsk) return; try { this.modBrain?.res?.ingest(ev.scans); } catch (e) { this.log("hub", `resource map: ${e.message}`); } return; }   // v0.38
    if (ev.kind === "commandDone") {
      const me = String(ev.name).toLowerCase();
      if ((this.leftAt && (ev.started ? Number(ev.started) <= this.leftAt : Date.now() - this.leftAt < 20_000)) || this.modBrain?.isDismissed?.(me)) return;
      if (ev.started && this.modBrain?.jobAt.get(me) !== Number(ev.started)) return;
      const sent = this.modBrain?.sentCommands?.get(me);
      if (sent && ev.op && sent.id !== Number(ev.op)) return;
      if (sent && ev.op && sent.id === Number(ev.op)) {
        this.modBrain.sentCommands.delete(me);
        const p = this.modBrain.steps.get(me);
        if (ev.ok && p && ev.line === p.current && ev.line === sent.line && sent.started === ev.started)
          p.commandResult = {job:ev.line,started:ev.started,at:ev.at || Date.now()};
        if (ev.reason === "command was not accepted") {
          this.modBrain.stopWaiting(ev.name, "게임에서 명령을 시작하지 못했어요");
          return;
        }
      }
      const report = `Info: Command feedback: @${ev.line} ${ev.ok ? "finished running." : "FAILED. The error was " + (ev.reason || "command failed")}`;
      this.modBrain?.logFeedback?.(ev.name, report);
      const plan = this.modBrain?.steps.get(me);
      // Only the final report / a failure needs a conversation turn. Intermediate steps run directly.
      if (!ev.ok || !plan?.list?.length) this.pushOp({ op: "info", name: ev.name, text: report.replace(/^Info: /, "") });
      return;
    }
    if (ev.kind === "cmd") { this.log("hub", `${ev.name}: command "${ev.line}" ${ev.ok ? "sent to the mod" : "could not be sent"}`); return; }
    if (ev.kind === "tpPos") {
      this.log("hub", `${ev.name}: jump to ${ev.x} ${ev.y} ${ev.z} ${ev.ok ? "done" : "failed"} (${ev.why || ""})`);
      // The game can confirm a teleport even on the wrong floor. planWatch verifies fresh coordinates.
      if (!ev.ok) this.add({ kind: "event", type: "note", text: `${ev.name}: 목적지로 순간이동 실패` });
      return;
    }
    if (ev.kind === "arrive") { this.arrivals.done(ev.name, ev.ok === true); return; }   // v0.94.0
    if (ev.kind === "spotsBack") {
      if (ev.id) this.spotsSeen = Number(ev.id);
      this.missedBack = null;
      // v0.35.2: the game was (re)started: the script put the companions back where they were; their jobs come back too
      const back = ev.back || [], stay = ev.stay || [];
      let resumed = [];
      const saved = this.store.read("resume.json", null);
      // v0.47.3: only in the same Minecraft world (and not while the hub asks which save this world is)
      const inst = path.basename(this.instanceDir() || "");
      const mcNow = ev.world ? `${inst}/${this.stateRaw?.world?.dir || ev.world}` : "";
      const fresh = saved && saved.world === this.cfg.world && (!saved.saveId || this.store.saveMeta[saved.world]?.saveId===saved.saveId) && saved.at<=Date.now() && Date.now() - (saved.at || 0) < 6 * 3600_000 && !this.worldAsk && (!saved.mc || !mcNow || saved.mc === mcNow);
      if (fresh && this.cfg.game.minecraft.resumeJobs !== false) {
        if (saved.promises && Object.keys(saved.promises).length) {
          this.modBrain?.moments?.social?.restorePromises(saved);
          this.store.write("resume.json", { ...saved, promises:{} });
        }
        // v0.94.0: those who are still logging on get their job back when they are here
        this.arrivals.jobs = this.arrivals.names().length ? { ...saved.jobs } : {};
        resumed = this.modBrain?.resumeJobs?.(Object.fromEntries(Object.entries(saved.jobs || {}).filter(([n]) => !this.arrivals.waiting(n)))) || [];
      }
      const parts = [];
      if (back.length) parts.push(`제자리로: ${back.join(", ")}`);
      if (stay.length) parts.push(`따라오던 동료는 옆에: ${stay.join(", ")}`);
      if (ev.far?.length) parts.push(`너무 멀리 있던 동료는 옆에: ${ev.far.join(", ")}`);   // v0.108.3
      if (resumed.length) parts.push(`하던 일 이어서: ${resumed.map((r) => `${r.name} (${r.job})`).join(", ")}`);
      if (parts.length) this.add({ kind: "event", type: "note", text: `게임 다시 시작 · ${parts.join(" · ")}` });
      // v0.50.0: back after a while -> one of them says hello (only what the hub recorded; same world)
      try { if (saved && saved.world === this.cfg.world && !this.worldAsk && (!saved.mc || !mcNow || saved.mc === mcNow)) this.modBrain?.moments?.onJoin(saved); } catch (e) { this.log("hub", `greet: ${e.message}`); }
      this.resumeArmed = true;
      return;
    }
    if (ev.kind==="mineReturn") {
      this.add({kind:"event",type:"note",text:ev.name+" 광산 복귀 · 화로 "+ev.smelt+"개 · 창고 "+ev.stored+"개"});
      return;
    }
    if (ev.kind === "modAuth") { this.log("hub", `the mod's login was handed the hub's key again: ${ev.ok ? "ok" : "failed"}`); return; }
    if (ev.kind === "caveStay") {
      // v0.94.3: only caveMax companions go down; the ones who stay are named together in one line
      (this.caveStays ||= new Set()).add(ev.name);
      this.modBrain?.trip?.stays(ev.name);
      this.hubNote(ev.name, `(skull cavern) Only ${ev.max} companions go down to the Skull Cavern with ${this.gameStatus?.playerName || "the player"}, so you stay behind this time. You follow again when they are back; until then do as you like.`, 60_000);
      clearTimeout(this.caveStayTimer);
      this.caveStayTimer = setTimeout(() => {
        const names = [...this.caveStays].join(", "); this.caveStays.clear();
        this.add({ kind: "event", type: "note", text: `해골광산은 ${ev.max}명까지 같이 가요 · 남음: ${names}` });
        this.systemChat(`§7[허브] 해골광산은 ${ev.max}명까지 같이 가요. ${names}: 남아 있어요 (!불러 이름으로 부르면 와요)§r`);
      }, 3000);
      this.caveStayTimer.unref?.();
      return;
    }
    if (ev.kind === "caveHaul") {
      const list = items(ev.got);
      this.add({ kind: "event", type: "note", text: `${ev.name} 해골광산에서 캔 것 · ${list}` });
      this.hubNote(ev.name, `(skull cavern) What you dug on this trip, all put into your own pockets: ${list}. Nothing to announce; it is there if someone asks.`, 60_000);
      return;
    }
    if (ev.kind === "dimFollow") {
      const nm = (d) => ({ "society:skull_cavern": "해골광산", "minecraft:overworld": "오버월드", "minecraft:the_nether": "지옥(네더)", "minecraft:the_end": "엔드" })[d] || d;
      const went = ev.went || [], left = ev.left || [];
      const mb = this.modBrain;
      if (mb?.trip) mb.trip.crossed(ev, [...mb.jobs].filter(([n, j]) => /^follow\b/i.test(j) && !mb.isDismissed(n) && mb.embodied().some((c) => c.name.toLowerCase() === n)).map(([n]) => n));
      this.add({ kind: "event", type: "note", text: `${nm(ev.to)}(으)로 이동${went.length ? ` · 같이 옴: ${went.join(", ")}` : ""}${left.length ? ` · ${nm(ev.from)}에 남음: ${left.join(", ")}` : ""}` });
      if (left.length) this.systemChat(`§7[허브] ${left.join(", ")}: ${nm(ev.from)}에 남아 있어요 (플레이어가 없는 차원에선 멈춰 있을 수 있어요 · !불러 이름 으로 부르면 일행이 돼요)§r`);
      for (const n of went) this.hubNote(n, `(dimension) You went with ${this.gameStatus?.playerName || "the player"} through the portal into ${ev.to.replace("minecraft:", "")}. Stay close; it is dangerous there.`, 0);
      return;
    }
    if (ev.kind === "baseGuard") {
      // v0.35.1: a companion broke or swapped a block of a protected place and the script put it back. Gathered per
      // companion for a while so one dig session is one line, and the companion hears it once.
      const g = (this.guardHits ||= {});
      const k = ev.name || "?";
      const h = (g[k] ||= { n: 0, blocks: {}, first: Date.now(), timer: null });
      h.n++; h.blocks[ev.block] = (h.blocks[ev.block] || 0) + 1;
      if (!h.timer) h.timer = setTimeout(() => {
        delete g[k];
        const list = Object.entries(h.blocks).map(([b, n]) => `${b}${n > 1 ? ` ×${n}` : ""}`).join(", ");
        this.add({ kind: "event", type: "note", text: `🛡 ${k}: 기지에서 부순 블록 ${h.n}개 되돌림 (${list})` });
        this.hubNote(k, `(base guard) You broke ${h.n} block${h.n > 1 ? "s" : ""} of the protected base (${list}) and ${h.n > 1 ? "they were" : "it was"} put back. Do not dig, mine or break anything at the base; get materials away from it.`, 300_000);
      }, 15_000);
      h.timer.unref?.();
      return;
    }
    if (ev.kind === "protect") { this.add({ kind: "event", type: "note", text: `보호 구역 준비 (${ev.x}, ${ev.y}, ${ev.z} 주변 ${ev.r}칸 · ${ev.blocks}블록)` }); return; }
    if (ev.kind === "tp" && ev.ok && ev.who && ev.to &&
        (ev.by === "player" || ev.by === ev.who) && brain?.resolve?.(ev.to)?.kind === "player") {
      brain.arrivedAtPlayer(ev.who,ev.at);
    }
    if (ev.kind === "tp" && !ev.ok) {
      this.notice("warn", `순간이동 실패: ${ev.who} → ${ev.to}${ev.reason ? ` (${ev.reason})` : ""}`);
      // 2026-11-22: "teleporting over now!" twice, and nothing happened - tell the one who tried, so it does not pretend
      const by = this.modCharacters().find((c) => c.name.toLowerCase() === String(ev.by || "").toLowerCase());
      if (by) this.hubNote(by.name, `Your teleport (${ev.who} → ${ev.to}) did not work${ev.reason ? `: ${ev.reason}` : ""}. Do not say you are there. Say where you really are, and walk (follow) or ask ${user} to summon you.`, 0);
    }
  }

  /**
   * v0.28: followers wait at the bottom when the player climbs up high (game script). "올라와" / "come up" lets them
   * climb up for that one trip (10 minutes at most): the named ones, or everyone when nobody is named.
   * "올라오지 마" / "stay down" takes it back. Returns the names it was given to (or taken from).
   */
  climbWords(text) {
    const mc = this.cfg.game.minecraft;
    if (mc.perchWait === false || !this.modBrain) return [];
    const said = String(text || "");
    const no = NO_CLIMB_RE.test(said), yes = !no && CLIMB_RE.test(said);
    if (!no && !yes) return [];
    const bodies = this.modCharacters();
    const { ids } = addressed(said, bodies);
    const who = (ids.size ? bodies.filter((c) => ids.has(c.id)) : bodies).map((c) => c.name);
    this.allowClimb(who, yes);
    return who;
  }
  allowClimb(names, on = true) {
    for (const n of names) { if (on) this.climb.set(String(n).toLowerCase(), Date.now() + 10 * 60_000); else this.climb.delete(String(n).toLowerCase()); }
    if (!names.length) return;
    this.log("hub", `${on ? "may climb up now" : "stay down"}: ${names.join(", ")}`);
    this.writeCfg();
  }

  /** v0.34: the area marked with !구역 (two corners): { box:[x1 y1 z1 x2 y2 z2] (min / max), size "WxDxH", dim } or null. */
  area() {
    const a = this.marks;
    if (!a?.[1] || !a?.[2] || a[1].dim !== a[2].dim || Date.now() - Math.max(a[1].at, a[2].at) > 6 * 3600_000) return null;
    const p = a[1], q = a[2];
    const box = [Math.min(p.x, q.x), Math.min(p.y, q.y), Math.min(p.z, q.z), Math.max(p.x, q.x), Math.max(p.y, q.y), Math.max(p.z, q.z)];
    return { box, size: `${box[3] - box[0] + 1}x${box[5] - box[2] + 1}x${box[4] - box[1] + 1}`, dim: p.dim };
  }
  warehouseReport(ev) {
    const job=this.warehouseJob;
    if (!job || job.id!==Number(ev.op) || this.worldAsk || job.world!==this.cfg.world ||
        job.dim!==ev.dim || job.dim!==this.stateRaw?.dimension || Date.now()-job.at>60000) return;
    this.warehouseJob=null;
    const rows=(ev.rows || []).filter(r=>Array.isArray(r) && /^[a-z0-9_.:/-]+$/.test(r[0]) &&
      r.slice(1,4).every(Number.isInteger) && typeof r[4]==="string");
    if (!rows.length) {
      this.systemChat(job.item?"§7[허브] 그 물품이 든 상자에 가까이 서 주세요. 개인·잡동사니 상자는 지정할 수 없어요.§r":"§7[허브] 주변 24칸에서 분류와 내용이 맞는 상자를 찾지 못했어요.§r");
      return;
    }
    const issues=[];
    if (ev.conflicts?.length) issues.push("여러 상자에 분산 "+ev.conflicts.length+"종 · "+ev.conflicts.slice(0,4).join(", "));
    if (ev.skipped?.length) issues.push("분류 불일치 등 제외 "+ev.skipped.length+"종 · "+ev.skipped.slice(0,4).join(", "));
    this.warehousePreview={...job,rows,at:Date.now()};
    if (!job.item && issues.length) {
      this.systemChat("§6[허브] 창고 기억 후보 "+rows.length+"종 · "+issues.join(" / ")+"§r");
      this.systemChat("§7[허브] 5분 안에 !창고기억 저장 을 입력하면 이 배치를 기억해요.§r");
      this.add({kind:"event",type:"note",text:"창고 기억 후보 "+rows.length+"종 · 분산 "+(ev.conflicts||[]).join(", ")+" · 제외 "+(ev.skipped||[]).join(", ")});
    } else this.saveWarehouse();
  }
  saveWarehouse() {
    const p=this.warehousePreview;
    if (!p || this.worldAsk || p.world!==this.cfg.world || p.dim!==this.stateRaw?.dimension || Date.now()-p.at>300000) {
      this.systemChat("§7[허브] 이 월드에서 !창고기억 으로 배치를 다시 확인해 주세요.§r");
      return;
    }
    const life=this.store.life(), homes=(life.chestHomes ||= {}), targets=(homes[p.dim] ||= {});
    for (const [id,x,y,z,label] of p.rows) targets[id]=[x,y,z,label];
    this.store.saveLife();
    this.warehousePreview=null;
    this.writeCfg();
    this.systemChat("§7[허브] "+(p.item || p.rows.length+"종")+" 보관 위치를 기억했어요.§r");
  }
  /** "!tp Steve", "!bring all", "!where", "!fetch Alex": done right away, no model call. Returns true when it was one. */
  chatCommand(text) {
    const mc = this.cfg.game.minecraft;
    if (mc.chatCommands === false || !isChatCommand(text) || !this.modBrain) return false;
    const [cmd, ...rest] = fixChatCommand(text).slice(1).split(/\s+/);
    const arg = rest.join(" ").trim();
    if (cmd==="긴급정지" || cmd==="재개") { this.setWorkHold(cmd==="긴급정지",arg); return true; }
    const nick = this.gameStatus.playerName || mc.playerName || this.cfg.userName || "";
    const all = /^(all|every(one|body)?|다|모두|전부|다들)$/i.test(arg);
    const targets = all ? this.modCharacters().map((c) => c.name) : arg ? [this.modBrain.resolve(arg)?.name].filter(Boolean) : this.modCharacters().slice(0, 1).map((c) => c.name);
    const commandName = cmd.toLowerCase();
    const c = /^(mine|minecrew)$/.test(commandName) ? "광질" : commandName==="lead" ? "선두" : commandName;
    if (/^(일행|party)$/.test(c)) {
      // v0.172.0: who comes along to another dimension. "!일행 제로 스티브", "!일행 추가 알렉스", "!일행 빼 제로", "!일행 해제"
      const trip = this.modBrain.trip, tell = (t) => this.systemChat(`§7[허브] ${t}§r`);
      if (!trip.on() || !this.modBrain.ordersOn()) { tell("차원 이동 동행이나 맡긴 일 기억하기가 꺼져 있어요"); return true; }
      const show = () => tell(trip.party?.names.size ? `일행: ${trip.label(trip.party.names)}` : "정한 일행이 없어요. 포털에 들어갈 때 따라오던 친구만 같이 가요 · 예) !일행 이름 이름");
      if (!arg) { show(); return true; }
      if (/^(해제|취소|끝|그만|없음|clear|off|none)$/i.test(arg)) {
        if (trip.away()) { tell("다른 차원에서는 해제할 수 없어요. 돌아가면 저절로 끝나요"); return true; }
        for (const ch of this.modBrain.embodied()) if (trip.has(ch.name)) trip.drop(ch);
        trip.end(); tell("일행을 해제했어요"); return true;
      }
      const mode = /^(추가|add)$/i.test(rest[0]) ? "add" : /^(빼|빼기|제외|remove)$/i.test(rest[0]) ? "out" : "set";
      const words = mode === "set" ? rest : rest.slice(1), cast = this.modBrain.present();
      const every = words.length === 1 && /^(all|every(one|body)?|다|모두|전부|다들)$/i.test(words[0]);
      const found = every ? cast.map((ch) => ch.name) : words.map((w) => this.modBrain.resolve(w)).map((r) => (r?.kind === "companion" ? r.name : ""));
      const bad = words.filter((_, i) => !every && !found[i]), list = cast.filter((ch) => found.includes(ch.name));
      if (bad.length || !list.length) { tell(`누구인지 모르겠어요: ${bad.join(", ") || arg}`); return true; }
      if (mode === "out") { for (const ch of list) trip.drop(ch); show(); } else trip.pick(list, mode === "add");
      return true;
    }
    if (/^(철거|unbuild|teardown)$/.test(c) && /^(유지|keep|남겨|남기기)/i.test(arg)) {
      // v0.92.0: "!철거 유지 [이름]" = a temporary project stays after all
      const life = this.store.life(), st = this.stateRaw || {}, want = arg.replace(/^\S+\s*/, "").toLowerCase();
      const temp = life.places.filter((pl) => pl.expires && (!want || pl.name.toLowerCase().includes(want)));
      const pick = temp.map((pl) => ({ pl, d: Number.isFinite(st.x) ? Math.hypot(pl.x - st.x, pl.z - st.z) : 0 })).sort((a, b) => a.d - b.d)[0]?.pl;
      if (!pick) { this.systemChat("§7[허브] 시간이 되면 치울 동료 작품이 없어요§r"); return true; }
      delete pick.expires; pick.cleanup = { keep: true };
      this.store.saveLife(); this.emit("life", { life });
      this.systemChat(`§7[허브] ${pick.name}: 치우지 않고 계속 둘게요 (!철거로 언제든 치우기)§r`);
      if (pick.owner) this.hubNote(pick.owner, `(build_plan) ${this.cfg.userName || "The player"} liked your ${pick.name.replace(/^.*?'s\s+/, "")}: it stays now instead of being taken down.`, 0);
      return true;
    }
    if (/^(철거|unbuild|teardown)$/.test(c) && /^(취소|되돌리기|되돌려|undo|cancel)(\s|$)/i.test(arg)) {   // v0.175.0
      const life = this.store.life(), said = arg.replace(/^\S+\s*/, ""), u = pickUndone(life, this.stateRaw?.dimension, said);
      if (!u) { this.systemChat(`§7[허브] 되돌릴 ${said ? `'${said}' ` : ""}철거가 없어요 (최근 세 번까지 기억해요)§r`); return true; }
      if (u.op && Date.now() - u.opAt < 40_000) { this.systemChat("§7[허브] 이미 다시 세우는 중이에요§r"); return true; }
      const id = this.pushOp({ op: "rebuild", name: u.place.owner || "", label: u.place.name.replace(/^.*?'s\s+/, "").replace(/ \(-?\d+, -?\d+\)$/, ""), dim: u.place.dim || this.stateRaw?.dimension || "", blocks: u.was, free: !!(u.place.prop || u.place.free) });
      if (id) { u.op = id; u.opAt = Date.now(); this.store.saveLife(); }
      return true;
    }
    if (/^(철거|unbuild|teardown)$/.test(c)) {
      // v0.89.0: takes a companion's build_plan project down again (exactly the blocks it placed, back into its pockets)
      const life = this.store.life(), st = this.stateRaw || {};
      for (const pl of life.places) if (pl.todo && !pl.blocks?.length) pl.blocks = todoBlocks(pl.todo);   // v0.171.0: one that never got finished
      const mine = life.places.filter((pl) => Array.isArray(pl.blocks) && pl.blocks.length && (!pl.dim || !st.dimension || pl.dim === st.dimension));
      const pick = arg ? mine.find((pl) => pl.name.toLowerCase().includes(arg.toLowerCase())) :
        mine.map((pl) => ({ pl, d: Number.isFinite(st.x) ? Math.hypot(pl.x - st.x, pl.z - st.z) : 0 })).sort((a, b) => a.d - b.d).find((o) => o.d < 64)?.pl;
      if (!pick) { this.systemChat(`§7[허브] 철거할 동료 작품이 ${arg ? `'${arg}'` : "근처에"} 없어요${mine.length ? ` · 있는 것: ${mine.map((pl) => pl.name).slice(0, 5).join(", ")}` : ""}§r`); return true; }
      const label = pick.name.replace(/^.*?'s\s+/, "").replace(/ \(-?\d+, -?\d+\)$/, "");
      const id = this.pushOp({ op: "unbuild", noReturn: !!(pick.prop || pick.free), name: pick.owner || "", label, blocks: pick.blocks, dim: pick.dim || "", x: pick.x, y: pick.y, z: pick.z });
      if (id) { pick.unbuildOp = id; this.store.saveLife(); }
      return true;
    }
    if (c==="창고기억") {
      const dim=this.stateRaw?.dimension;
      if (this.worldAsk || !dim || mc.baseChests===false || mc.chestSigns===false) {
        this.systemChat("§7[허브] 월드 연결과 기지 창고·표지판 분류 설정을 확인해 주세요.§r");
      } else if (arg==="저장") this.saveWarehouse();
      else {
        const item=/^지정\s+([a-z0-9_.:/-]+)$/i.exec(arg)?.[1]?.toLowerCase().replace(/^minecraft:/,"") || "";
        if (arg && !item) { this.systemChat("§7[허브] !창고기억 또는 !창고기억 지정 raw_iron§r");return true; }
        this.warehousePreview=null;
        const id=this.pushOp({op:"warehouse",item});
        if (id) this.warehouseJob={id,world:this.cfg.world,dim,item,at:Date.now()};
      }
      return true;
    }
    if (c==="농장") {
      const mb=this.modBrain, v=sunSummary(mb);
      const say=t=>this.systemChat("§7[농장] "+t+"§r");
      if (arg && this.packProfile()?.id==="sunlit") {
        const who=mb.resolve(rest[0]), command=sunManual(rest.slice(1));
        if (who?.kind!=="companion" || !command) {
          say("!농장 이름 수확·과일·포도·물주기·사료·쓰다듬기·마법가위·착유·축산물·목축·반납·순환·수거·투입·낚시·용암낚시 중 하나를 골라 주세요. 예) !농장 Alex 착유");
          return true;
        }
        const name=who.name, key=name.toLowerCase(), b=mb.bodyOf(name);
        if (command==="farm returntools" && b && !b.farmLoans?.length) {
          say(name+"이 빌려 둔 농장 도구가 없어요."); return true;
        }
        if (command==="farm returntools" && (mc.chestHand===false || mc.sunlitPantry===false)) {
          say("도구 반납에는 공용 상자 사용과 농장 재료 가져오기가 필요해요."); return true;
        }
        const atFarm=b && !command.startsWith("fish") && sunAreas(mb,b).some(area=>area.areaKey);
        if (!b || b.dim!==this.stateRaw?.dimension || (!atFarm && Math.hypot(b.x-this.stateRaw.x,b.y-this.stateRaw.y,b.z-this.stateRaw.z)>48)) {
          say(name+"이 근처에 없어요."); return true;
        }
        if (mb.company(key) || mb.orderOf(key)?.kind==="job" || mb.handBusy(key) || mb.steps.get(key)?.list?.length ||
            mb.match?.inMatch(key) || mb.isDismissed(key) || b.busy!==false || !mb.isFree({name})) {
          say(name+"은 지금 동행하거나 다른 일을 하고 있어요."); return true;
        }
        if (command.startsWith("fish") ? mc.hubFishing===false || mc.modFishing===true : mc.farmHand===false) {
          say("이 작업에 필요한 허브 농사 또는 낚시 기능이 꺼져 있어요."); return true;
        }
        const a={command,message:"",__farmShortcut:true};
        mb.hubCommands(name,a);
        if (a.__hand) {
          mb.lastSource.set(key,"player"); mb.jobs.set(key,command); mb.jobAt.set(key,Date.now());
          mb.idlePending?.delete(key); mb.owed?.delete(key);
          say(name+"에게 "+rest.slice(1).join(" ")+" 작업을 요청했어요.");
        } else say("작업을 보내지 못했어요. 중복 요청이나 게임 연결을 확인해 주세요.");
        return true;
      }
      if (!v) {
        say(this.packProfile()?.id!=="sunlit" ? "선릿밸리에서만 사용할 수 있어요." : mc.sunlitHelp===false ? "선릿밸리 농장 돕기가 꺼져 있어요." : "최근 조사 결과가 없어요. 지상에서 잠시 기다려 주세요.");
        return true;
      }
      const season={spring:"봄",summer:"여름",autumn:"가을",winter:"겨울"}[v.season] || "계절 미확인";
      say(season+" · "+(v.rain?"비":"맑음")+" · "+(v.night?"밤":"낮")+" · 주변 12칸"+(v.claims?" 및 팀 보호 청크 "+v.claims+"개":v.base?" 및 베이스":"")+" ("+Math.max(0,Math.round((Date.now()-v.at)/1000))+"초 전)");
      say("익은 작물 "+v.harvest+" · 물 필요 "+v.dry+" · 과일 "+v.fruit+" · 사료 필요 "+v.feed+" · 쓰다듬기 "+(v.pet||0)+" · 마법가위 "+(v.shear||0)+" · 착유 가능 "+v.milk+" · 추가 생산 확인 대상 "+v.produce);
      if (v.remembered || v.shear || v.milk) say("기억한 농장 구역 "+v.remembered+"곳"+(v.shear || v.milk ? " · 작업지에서 찾은 공용 마법가위 "+v.tools.shear+"개 · 우유통 "+v.tools.milk+"개":""));
      for (const c of this.stateRaw.companions||[]) for (const t of c.farmLoans||[])
        say(c.name+" · "+(t.id==="society:milk_pail"?"우유통":"마법가위")+" 대여 중 · 반납 상자 ("+[t.x,t.y,t.z].join(", ")+")");
      say("가공 완료 "+v.ready+" · 가동 "+v.working+" · 일부 투입 "+v.partial+" · 빈 기계 "+Object.values(v.empty||{}).reduce((a,b)=>a+b,0)+" · 판매 상자 "+v.bins+" · 낚시 후보 "+v.fish+"종");
      for (const [name,h] of this.modBrain.hands) if (h.kind==="farm" || h.kind==="fish" || /^ship/.test(this.modBrain.jobs.get(name)||""))
        say(name+" · "+(this.modBrain.jobs.get(name)||h.kind));
      return true;
    }
    // v0.41: "!거래" = the locked villagers near the player and their offers
    if (/^(거래|trades?|villagers?|주민)$/.test(c)) {
      const vs = this.modBrain.villagers();
      if (!vs.length) { this.systemChat("§7[허브] 근처에 거래한 적 있는 주민이 없어요 (내가 한 번 거래한 주민만 동료가 써요)§r"); return true; }
      for (const v of vs.slice(0, 8)) this.systemChat(`§7[허브] ${v.prof} ${v.lvl}레벨 (${v.x} ${v.y} ${v.z}): ${v.offers.map((o) => this.modBrain.offerText(o)).join(" · ")}§r`);
      return true;
    }
    // v0.40: "!할일" = everyone's standing order; "!해제 [이름|다]" ends it (a job also by "그만" in plain chat)
    if (/^(할일|오더|orders?|jobs?)$/.test(c) || /^(해제|clear|release)$/.test(c)) {
      const mb = this.modBrain;
      if (/^(해제|clear|release)$/.test(c)) {
        const who = arg ? targets : this.modCharacters().map((ch) => ch.name);
        const done = who.filter((n) => mb.orderOf(n));
        // "해제" ends everything for them (also the follow or free time a job would fall back to)
        for (const n of done) {
          if (mb.company?.(n) && /^follow\b/i.test(mb.jobs.get(n.toLowerCase()) || "")) mb.along.stopFollow({name:n});
          let k = 0; while (mb.orderOf(n) && k++ < 3) mb.endOrder(n, "stopped", k > 1);
        }
        this.systemChat(done.length ? `§7[허브] ${done.join(", ")}: 명령 해제 (이제 알아서 해요)§r` : "§7[허브] 해제할 명령이 없어요§r");
        return true;
      }
      const rows = mb.orderList().map((o) => `${o.name}: ${o.text}`);
      this.systemChat(rows.length ? `§7[허브] ${rows.join(" | ")}§r` : "§7[허브] 지금 맡긴 일 없음 (다들 알아서)§r");
      return true;
    }
    if (/^(where|pos|coords|위치|좌표)$/.test(c)) {
      const st = this.stateRaw;
      const rows = (st?.companions || []).map((b) => `${b.name}: ${b.x}, ${b.y}, ${b.z}${b.dim && b.dim !== st.dimension ? ` (${String(b.dim).replace("minecraft:", "")})` : ""}${Number.isFinite(st?.x) ? ` · ${Math.round(Math.hypot(b.x - st.x, b.y - st.y, b.z - st.z))}칸` : ""}`);
      this.systemChat(rows.length ? `§7[허브] ${rows.join(" | ")}§r` : "§7[허브] 캐릭터 위치를 아직 몰라요 (게임 연결 스크립트 업데이트 필요)§r");
      return true;
    }
    if (/^(here|mark|여기)$/.test(c)) {
      const st = this.stateRaw;
      if (!arg) { this.systemChat("§7[허브] 이름을 같이 적어 주세요. 예: !여기 우리 집§r"); return true; }
      if (!st || !Number.isFinite(st.x)) { this.systemChat("§7[허브] 내 위치를 아직 몰라요 (게임 연결 스크립트 필요)§r"); return true; }
      const life = this.store.life();
      const note = addPlace(life, { name: arg, owner: this.cfg.userName || "", x: st.x, y: st.y, z: st.z, dim: st.dimension || "" }, newId);
      this.store.saveLife();
      this.emit("life", { life });
      this.add({ kind: "event", type: "note", text: note });
      this.systemChat(`§7[허브] ${note}§r`);
      return true;
    }
    if (/^(places|장소)$/.test(c)) {
      const st = this.stateRaw;
      const pos = st && Number.isFinite(st.x) ? { x: st.x, y: st.y, z: st.z, dim: st.dimension || "" } : null;
      const rows = placesNear(this.store.life().places, pos, 10).map((t) => t.replace(/ blocks ([NSEW]{1,2}) of you$/, "칸 $1").replace(/ at (-?\d+) (-?\d+) (-?\d+)/, " $1, $2, $3 ·"));
      this.systemChat(rows.length ? `§7[허브] ${rows.join(" | ")}§r` : "§7[허브] 저장한 장소가 없어요. !여기 이름 으로 저장해요§r");
      // v0.50.0: structures found on the way (with the names the companions gave them)
      const finds = (this.store.life().finds || []).filter((f) => pos && (!f.dim || !pos.dim || f.dim === pos.dim)).map((f) => ({ f, d: Math.round(Math.hypot(f.x - pos.x, f.z - pos.z)) })).sort((a, b) => a.d - b.d).slice(0, 6);
      if (finds.length) this.systemChat(`§7[허브] 찾은 곳: ${finds.map(({ f, d }) => `${f.name ? `'${f.name}' ` : ""}${f.ko || f.id} ${d}칸 ${compass(f.x - pos.x, f.z - pos.z)} (${f.x}, ${f.z})`).join(" | ")}§r`);
      return true;
    }
    if (/^(up|comeup|climb|올라와|올라)$/.test(c)) {
      // v0.28: "!올라와" = everyone may climb up to me (this trip); "!올라와 스티브"
      const who = !arg || all ? this.modCharacters().map((ch) => ch.name) : [this.modBrain.resolve(arg)?.name].filter(Boolean);
      if (!who.length) { this.systemChat(`§7[허브] 누구인지 모르겠어요: ${arg}§r`); return true; }
      this.allowClimb(who, true);
      this.systemChat(`§7[허브] ${who.join(", ")}: 올라와요§r`);
      return true;
    }
    if (/^(help|commands|도움|도움말|명령어|명령)$/.test(c)) {
      // v0.34.1: the list of chat commands in the game chat
      const hold = this.cfg.game.minecraft.holdMarker || ">";
      for (const [group, rows] of CHAT_HELP) this.systemChat(`§e[${group}]§7 ${rows.map(([cmd, , what]) => `§f${cmd.replace("끝에 >", `끝에 ${hold}`)}§7 ${what}`).join(" | ")}§r`);
      this.systemChat("§7[허브] 채팅(T)에 그대로 쳐요 (/ 말고 !로 시작). 말로 시켜도 돼요: \"구역 밀어\", \"벽 판자로 바꿔\"…§r");
      return true;
    }
    if (/^(spawn|스폰|worldspawn|월드스폰|bed|home|침대|집에|warp|이동)$/.test(c)) {
      // v0.34.1: back to the world spawn / my bed / a saved place, alone or with everyone ("다같이")
      if (mc.allowTeleport === false) { this.systemChat("§7[허브] 순간이동이 꺼져 있어요 (허브 설정)§r"); return true; }
      const withAll = /(다같이|다 같이|같이|모두|all|everyone)\s*$/i.test(arg);
      const what = arg.replace(/(다같이|다 같이|같이|모두|all|everyone)\s*$/i, "").trim();
      const others = withAll ? this.modCharacters().map((ch) => ch.name) : [];
      if (/^(warp|이동)$/.test(c)) {
        if (!what) { this.systemChat("§7[허브] 어느 장소로 갈지 적어 주세요. 예: !이동 기지 (목록은 !장소)§r"); return true; }
        const places = this.store.life().places || [];
        const k = what.toLowerCase().replace(/\s+/g, "");
        const pl = places.find((x) => String(x.name).toLowerCase().replace(/\s+/g, "") === k) || places.find((x) => String(x.name).toLowerCase().replace(/\s+/g, "").includes(k));
        if (!pl) { this.systemChat(`§7[허브] 그런 장소가 없어요: ${what} (목록은 !장소)§r`); return true; }
        this.pushOp({ op: "home", kind: "pos", x: pl.x, y: pl.y, z: pl.z, dim: pl.dim || "", label: pl.name, with: others });
        return true;
      }
      // v0.35: "!스폰" = where I respawn (the bed I slept in, like the game); "!월드스폰" = the world spawn
      this.pushOp({ op: "home", kind: /^(worldspawn|월드스폰)$/.test(c) ? "world" : /^(spawn|스폰)$/.test(c) ? "spawn" : "bed", with: others });
      return true;
    }
    if (/^(protect|보호)$/.test(c)) {
      // v0.34.1: switch the 🛡 of a place ("!보호 기지"; no name = the nearest place within 64 blocks)
      const life = this.store.life(), places = life.places || [], st = this.stateRaw;
      let pl = null;
      if (arg) { const k = arg.toLowerCase().replace(/\s+/g, ""); pl = places.find((x) => String(x.name).toLowerCase().replace(/\s+/g, "") === k) || places.find((x) => String(x.name).toLowerCase().replace(/\s+/g, "").includes(k)); }
      else if (st && Number.isFinite(st.x)) pl = places.filter((x) => (!x.dim || !st.dimension || x.dim === st.dimension) && Math.hypot(x.x - st.x, x.z - st.z) <= 64).sort((a, b) => Math.hypot(a.x - st.x, a.z - st.z) - Math.hypot(b.x - st.x, b.z - st.z))[0] || null;
      if (!pl) { this.systemChat(arg ? `§7[허브] 그런 장소가 없어요: ${arg} (먼저 !여기 이름 으로 저장)§r` : "§7[허브] 근처(64칸)에 저장한 장소가 없어요. !여기 이름 으로 먼저 저장해 주세요§r"); return true; }
      pl.protect = !isProtected(pl);
      this.store.saveLife();
      this.emit("life", { life });
      this.writeCfg();
      this.systemChat(`§7[허브] ${pl.name}: ${pl.protect ? "🛡 보호 켬 (동료들이 주변을 파거나 부수지 않아요)" : "보호 끔"}§r`);
      this.add({ kind: "event", type: "note", text: `${pl.name}: 보호 ${pl.protect ? "켬" : "끔"}` });
      return true;
    }
    if (/^(area|corner|구역|모서리|범위)$/.test(c)) {
      // v0.34: "!구역" = the block I look at becomes a corner (1st, then 2nd, then 1st again …); "!구역 1" / "!구역 2";
      // "!구역 보기" shows it; "!구역 지움" forgets it
      // v0.49.0: while a companion asks where to build: "!구역 여기" / "!구역 취소"
      if (arg && this.modBrain?.site?.oldest() && this.modBrain.site.chatArg(arg)) return true;
      if (/^(clear|forget|reset|cancel|지움|지워|삭제|취소)/i.test(arg)) { this.marks = null; this.systemChat("§7[허브] 구역을 지웠어요§r"); return true; }
      if (/^(show|view|보기|보여|확인)/i.test(arg)) {
        const ar = this.area();
        if (!ar) { this.systemChat("§7[허브] 구역이 아직 없어요. 블록을 보고 !구역 을 두 번 쳐 주세요§r"); return true; }
        this.pushOp({ op: "showBox", box: ar.box });
        this.systemChat(`§7[허브] 구역: ${ar.box.slice(0, 3).join(", ")} ~ ${ar.box.slice(3).join(", ")} (${ar.size})§r`);
        return true;
      }
      this.marks ||= {};
      // Alternate when queued, even if the first corner hasn't come back yet.
      const n = /^[12]$/.test(arg) ? Number(arg) : this.marks.next || (this.marks[1] && !this.marks[2] ? 2 : 1);
      const id = this.pushOp({ op: "mark", n, ...(this.modBrain?.site?.oldest() ? { surface:true } : {}) });
      if (id) {
        this.marks.next = n === 1 ? 2 : 1;
        const dir = this.instanceDir(), marks = this.marks;
        this.waitReport(ev => ev.kind === "mark" && ev.op === id).then(ev => {
          if (ev && this.marks === marks && this.instanceDir() === dir && !(this.evLast >= ev.id)) this.gameReports(dir);
        }).catch(e => this.log("hub", "corner report: " + e.message));
      }
      return true;
    }
    // v0.50.0: "!여기봐" - point at something (everyone near looks, one says something); "!내기 철 10" - a contest
    if (/^(여기봐|저기봐|봐|ping|look|핑)$/.test(c)) { this.pushOp({ op: "ping" }); return true; }
    // v0.61.0: "!배틀로얄 [준비 분] [반경] [참가]", "!스모 [반경] [참가]", "!경기 끝"
    if (/^(데스매치|데스메치|deathmatch|dm|배틀로얄|배로|br|battle|battleroyale|스모|sumo|경기|match)$/.test(c)) {
      const mt = this.modBrain?.match;
      if (!mt) return true;
      const kind = /^(스모|sumo)$/.test(c) ? "sumo" : /^(경기|match)$/.test(c) && !/^(stop|끝|그만|취소|end)/i.test(arg) ? "" : "br";
      if (!kind) { this.systemChat("§7[허브] !데스매치 또는 !배틀로얄 [준비 분] [반경] [참가] [이름…] · !스모 [반경] [참가] [이름…] · !경기 끝§r"); return true; }
      const out = mt.command(kind, arg);
      if (out) this.systemChat(out);
      return true;
    }
    if (/^(내기|contest|bet|시합)$/.test(c)) {
      const mo = this.modBrain?.moments;
      if (!mo) return true;
      if (/^(stop|그만|취소|끝)/i.test(arg)) { if (!mo.contestStop()) this.systemChat("§7[허브] 하는 내기가 없어요§r"); return true; }
      if (mo.contest) { this.systemChat("§7[허브] 이미 내기 중이에요 (!내기 그만)§r"); return true; }
      const mins = Number((/\b(\d+)\s*(분|m|min)?\b/.exec(arg) || [])[1]) || 0;
      // v0.58.0: "!내기 다이아 먼저" / "!내기 물고기 먼저 5" - a race; "!내기" alone - about what everyone is doing now
      const firstM = /(먼저|first)\s*(\d+)?/i.exec(arg);
      const rest = arg.replace(/(먼저|first)\s*\d*/gi, " ");
      const word = rest.replace(/\d+\s*(분|m|min)?/g, " ").trim().split(/\s+/)[0] || "";
      const err = mo.contestStart(word, firstM ? (Number((/\b(\d+)\s*(분|m|min)\b/.exec(arg) || [])[1]) || 0) : mins, firstM ? { first: Number(firstM[2]) || 1 } : {});
      if (err) this.systemChat(`§7[허브] ${err}§r`);
      return true;
    }
    if (/^(scatter|explore|scout|흩어져|탐험|정찰)$/.test(c)) {
      // v0.33.1: "!흩어져 산" = everyone walks off in its own direction looking for mountains; "!흩어져 그만"
      if (/^(stop|cancel|return|come back|그만|멈춰|끝|돌아와)/i.test(arg)) {
        if (this.scatterGroup) this.pushOp({ op: "exploreStop", name: "all", group: this.scatterGroup });
        this.systemChat("§7[허브] 단체 탐험을 중단했어요§r");
        return true;
      }
      const who = this.modCharacters().filter((ch) => !this.modBrain.isDismissed(ch.name)).map((ch) => ch.name);
      if (!who.length) { this.systemChat("§7[허브] 몸이 있는 동료가 없어요§r"); return true; }
      const rows = [];
      let first = null;
      const group = this.scatterGroup = Math.max(Date.now(), (this.scatterGroup || 0) + 1);
      for (const n of who) {
        const op = this.modBrain.exploreOp(n, arg, group);
        first ||= op;
        const id = this.pushOp(op);
        if (!id) continue;
        this.modBrain.hands.set(n.toLowerCase(), { kind: "explore", id, group, label: op.label, at: Date.now() });
        this.modBrain.jobs.set(n.toLowerCase(), `explore ${arg}`.trim()); this.modBrain.jobAt.set(n.toLowerCase(), Date.now());
        this.modBrain.lastSource.set(n.toLowerCase(), "player");
        rows.push(`${n} ${DIR_KO[angleName(op.angle)]}`);
      }
      if (!rows.length) { this.systemChat("§7[허브] 탐험 명령을 게임에 전달하지 못했어요§r"); return true; }
      this.systemChat(`§7[허브] 흩어져요${first.want.length ? ` (${first.label} 찾기)` : ""}: ${rows.join(" · ")} · 최대 ${first.dist}칸§r`);
      return true;
    }
    if (/^(level|lv|xp|레벨|경험치)$/.test(c)) {
      // v0.33: "!레벨" = everyone's level; "!레벨 스티브 5" = give Steve 5 of my levels
      const st = this.stateRaw;
      const m = /^(.*?)\s*(\d+)\s*$/.exec(arg);
      if (m && Number(m[2]) > 0) {
        const who = m[1].trim() ? this.modBrain.resolve(m[1].trim()) : null;
        if (!who || who.kind === "player") { this.systemChat(`§7[허브] 누구에게 줄지 적어 주세요. 예: !레벨 스티브 5§r`); return true; }
        if (mc.companionXp === false) { this.systemChat("§7[허브] 동료 경험치가 꺼져 있어요 (허브 설정)§r"); return true; }
        this.pushOp({ op: "xpGive", to: who.name, levels: Math.min(100, Number(m[2])) });
        return true;
      }
      const rows = (st?.companions || []).filter((b) => Number.isFinite(b.level)).map((b) => `${b.name} 레벨 ${b.level}`);
      this.systemChat(rows.length ? `§7[허브] ${rows.join(" | ")}${Number.isFinite(st?.xp) ? ` | 나 ${st.xp}` : ""}§r` : "§7[허브] 동료 레벨을 아직 몰라요 (게임 연결 스크립트 업데이트 필요)§r");
      return true;
    }
    if (/^(enchant|인챈트|인첸트|마법부여)$/.test(c)) {
      // v0.33: "!인챈트" (the first companion, its best item), "!인챈트 스티브", "!인챈트 스티브 diamond_sword 3"
      if (mc.enchantHand === false || mc.companionXp === false) { this.systemChat("§7[허브] 인챈트가 꺼져 있어요 (허브 설정)§r"); return true; }
      const words = arg.split(/\s+/).filter(Boolean);
      const first = words.length ? this.modBrain.resolve(words[0]) : null;
      const name = first && first.kind !== "player" ? first.name : this.modCharacters()[0]?.name;
      if (!name) { this.systemChat("§7[허브] 몸이 있는 동료가 없어요§r"); return true; }
      const rest = (first && first.kind !== "player" ? words.slice(1) : words).join(" ");
      const fixed = rest ? this.modBrain.fixCommand(name, `enchant ${rest}`) : "enchant";
      const op = this.modBrain.enchantOp(name, fixed.replace(/^enchant\s*/i, ""));
      this.pushOp(op);
      this.systemChat(`§7[허브] ${name}: 인챈트하러 가요${op.item ? ` (${op.item})` : ""}§r`);
      return true;
    }
    if (/^(창고정리|창고재분류|정리|sort|organize)$/.test(c) || (/^(chests?|storage|창고|상자)$/.test(c) && /^(정리|sort|organize)$/.test(arg))) {
      // v0.36.5: "!창고정리 [이름]" = a companion sorts the base chests (the one named, else the one nearest the base)
      const named = arg && !/^(정리|sort|organize)$/.test(arg) ? this.modBrain.resolve(arg) : null;
      if (!this.sortBy(named && named.kind !== "player" ? named.name : "",{reclass:c==="창고재분류"})) this.systemChat("§7[허브] 몸이 있는 동료가 없어요§r");
      return true;
    }
    if (/^(퀘스트|퀘|quests?)$/.test(c)) {
      // v0.59.0: "!퀘스트" - the open quests: what they need (how far, who has it) and what they give
      // v0.59.2: "!퀘스트 숨김 <제목 일부>" / "!퀘스트 보이기 <제목 일부|전부>"
      const hm = /^(숨김|숨기기|숨겨|hide|보이기|보여|show|unhide)\s+(.+)$/i.exec(arg);
      if (hm) {
        const hide = /^(숨김|숨기기|숨겨|hide)$/i.test(hm[1]);
        const hits = this.questHide(hm[2], hide);
        this.systemChat(hits.length ? `§7[허브] ${hide ? "동료들한테 안 알려 줄" : "다시 알려 줄"} 퀘스트: ${hits.map((q) => q.title).join(", ")}§r` : `§7[허브] "${hm[2]}"${hide ? " 이 들어간 열린 퀘스트가 없어요" : " 숨긴 퀘스트가 없어요"}§r`);
        return true;
      }
      const qv = this.questsView();
      if (!qv) { this.systemChat("§7[허브] 퀘스트북을 아직 못 읽었어요 (FTB Quests가 있는 팩에서, 게임 연결 스크립트 v0.59 이상)§r"); return true; }
      this.systemChat(`§6[허브] 퀘스트 ${qv.done}/${qv.total} 완료 · 지금 열린 것 ${qv.nOpen}개§r`);
      for (const c of qv.coll.filter((x) => x.ready.length || x.now.length)) this.systemChat(`§b📖 ${c.title} ${c.done}/${c.total}§7${c.ready.length ? ` · 지금 낼 수 있음: ${c.ready.map((r) => `${r.id} (${r.who})`).join(", ")}` : ""}${c.now.length ? ` · 이번 계절에 잡힘: ${c.now.map((f) => f.id + (f.when === "night" ? "(밤)" : "") + (f.rain ? "(비)" : "")).join(", ")}` : ""}§r`);
      const quiet = qv.coll.filter((x) => !x.ready.length && !x.now.length);
      if (quiet.length) this.systemChat(`§7📖 ${quiet.map((c) => `${c.title} ${c.done}/${c.total}`).join(" · ")}§r`);
      const shown = qv.open.filter((x) => !x.hide && !x.info);
      for (const q of shown.filter((x) => x.pin || x.recent).concat(shown.filter((x) => !x.pin && !x.recent)).slice(0, 4)) {
        this.systemChat(`§e${q.pin ? "📌 " : ""}${q.title}§7${q.chapter ? ` (${q.chapter})` : ""}§r`);
        const need = (q.tasks || []).filter((t) => !t.done).slice(0, 4).map((t) => this.modBrain?.questTaskText(t) || t.t).join(", ");
        if (need) this.systemChat(`§7  필요: ${need}§r`);
        const rw = this.modBrain?.questRewardText(q.rewards);
        if (rw) this.systemChat(`§7  보상: ${rw}§r`);
      }
      if (qv.unclaimed.length) this.systemChat(`§a[허브] 안 받은 보상: ${qv.unclaimed.slice(0, 5).join(", ")}§r`);
      return true;
    }
    if (/^(가방|배낭|backpacks?|bag|pack)$/.test(c)) {
      const named = arg ? this.modBrain?.resolve?.(arg) : null;
      const list = this.packsList().filter((p) => !named || p.name.toLowerCase() === String(named.name).toLowerCase());
      if (!list.length) { this.systemChat(`§7[허브] ${named ? `${named.name}은(는) ` : ""}배낭을 멘 동료가 없어요 (배낭은 가슴 갑옷 칸에 입혀요)§r`); return true; }
      for (const p of list) {
        const ent = Object.entries(p.items || {}).sort((a, b) => b[1] - a[1]);
        this.systemChat(`§7[허브] §f${p.name}§7 배낭 (${p.used}/${p.slots}칸)${ent.length ? ":" : " - 비어 있어요"}§r`);
        for (let i = 0; i < ent.length; i += 6) this.systemChat(`§7  ${ent.slice(i, i + 6).map(([k, n]) => `${String(k).replace(/^minecraft:/, "")} ${n}`).join(", ")}§r`);
      }
      return true;
    }
    if (/^(chests?|storage|창고|상자)$/.test(c)) {
      // v0.31: "!창고" = what is in the chests at the base (as last seen)
      const st = this.stateRaw;
      for (const line of chestChatLines(this.store.life().chests, st ? { x: st.x, z: st.z } : null)) this.systemChat(`§7[허브] ${line}§r`);
      this.pushOp({ op: "chestScan" });
      return true;
    }
    if (c === "광질" || c === "선두") {
      const mb = this.modBrain;
      if (/^(현황|보고|상황|report|status|progress)$/i.test(arg)) { this.pushOp({op:"mineReport"}); return true; }
      if (/^(그만|멈춰|끝|stop|cancel|end)$/i.test(arg)) {
        mb.teamEpoch=(mb.teamEpoch||0)+1;
        for (const {name} of this.modCharacters()) if (this.stateRaw?.dimension==="society:skull_cavern" || mb.hands.get(name.toLowerCase())?.kind === "stairs") mb.stopStairs(name);
        this.systemChat("§7[허브] 공동 채굴 멈춤§r");
        return true;
      }
      if (mc.stairsHand === false) { this.systemChat("§7[허브] 마인크래프트 설정의 '채굴 · 제작 · 건축'에서 '나란히 파기'를 켜 주세요.§r"); return true; }
      let mode = "stairs", targetY = null, leader = "";
      for (const word of rest) {
        if (/^(터널|일자|tunnel|horizontal|straight)$/i.test(word)) mode = "tunnel";
        else if (/^(계단|stairs|staircase|down)$/i.test(word)) mode = "stairs";
        else if (/^y=?-?\d+$/i.test(word)) targetY = Number(word.replace(/^y=?/i,""));
        else {
          const who = mb.resolve(word);
          if (leader || who?.kind !== "companion") { this.systemChat("§7[허브] 예시 · !광질 계단 Y-50 / !선두 이름 터널§r"); return true; }
          leader = who.name;
        }
      }
      if (targetY != null && (mode === "tunnel" || targetY < -58 || targetY > 319)) {
        this.systemChat("§7[허브] 목표 높이는 계단에서 Y-58부터 Y319까지 지정해요.§r"); return true;
      }
      if (this.stateRaw?.dimension==="society:skull_cavern") {
        mb.resumeCave(this.modCharacters().filter(ch=>!leader || leader===ch.name));
        return true;
      }
      const active = mb.startMineCrew(this.modCharacters().map(ch=>ch.name),mode,leader,c==="선두",targetY);
      this.systemChat(active.length ? `§7[허브] ${mode==="tunnel"?"공동 터널":"선두 계단"}${targetY!=null?" → Y"+targetY:""} · ${active.join(", ")}§r` : "§7[허브] 지금 채굴에 참여할 동료가 없어요.§r");
      return true;
    }
    if (/^(tunnel|strip|나란히|일자|옆굴)$/.test(c)) {
      // v0.30: "!나란히" = everyone digs a straight tunnel beside mine (3 blocks apart); "!나란히 스티브"; "!나란히 그만"
      const stop = /^(stop|그만|멈춰|끝)/i.test(arg);
      const who = stop || !arg || all ? this.modCharacters().map((ch) => ch.name) : [this.modBrain.resolve(arg)?.name].filter(Boolean);
      if (!who.length) { this.systemChat(`§7[허브] 누구인지 모르겠어요: ${arg}§r`); return true; }
      if (mc.stairsHand === false && !stop) { this.systemChat("§7[허브] 나란히 파기가 꺼져 있어요 (마인크래프트 설정의 '채굴 · 제작 · 건축')§r"); return true; }
      for (const n of who) { if (stop) this.modBrain.stopStairs(n); else this.modBrain.startStairs(n, "", "tunnel"); }
      this.systemChat(stop ? "§7[허브] 나란히 파기 멈춤§r" : `§7[허브] ${who.join(", ")}: ${mc.tunnelWide === false ? "두 칸 띄워 옆 굴을 파요" : "바로 옆에서 터널을 함께 파요"}§r`);
      return true;
    }
    if (/^(stairs|계단)$/.test(c)) {
      // v0.24: "!계단" = everyone digs a staircase next to me; "!계단 스티브"; "!계단 그만"
      const stop = /^(stop|그만|멈춰|끝)/i.test(arg);
      const who = stop || !arg || all ? this.modCharacters().map((ch) => ch.name) : [this.modBrain.resolve(arg)?.name].filter(Boolean);
      if (!who.length) { this.systemChat(`§7[허브] 누구인지 모르겠어요: ${arg}§r`); return true; }
      if (mc.stairsHand === false && !stop) { this.systemChat("§7[허브] 계단 파기가 꺼져 있어요 (마인크래프트 설정의 '채굴 · 제작 · 건축')§r"); return true; }
      for (const n of who) { if (stop) this.modBrain.stopStairs(n); else this.modBrain.startStairs(n, ""); }
      this.systemChat(stop ? "§7[허브] 계단 파기 멈춤§r" : `§7[허브] ${who.join(", ")}: ${mc.stairsWide === false ? "한 칸 띄워서" : "바로 옆에서"} 계단을 파요 · 최대 ${Math.min(6, Math.max(0, Math.floor(Number(mc.stairsLead ?? 3) || 0)))}칸 앞서요§r`);
      return true;
    }
    if (!targets.length) { this.systemChat(`§7[허브] 누구인지 모르겠어요: ${arg}§r`); return true; }
    if (/^(tp|teleport|goto|텔포|순간이동)$/.test(c)) {
      if (mc.allowTeleport === false) { this.systemChat("§7[허브] 순간이동이 꺼져 있어요§r"); return true; }
      this.pushOp({ op: "tp", who: nick, to: targets[0], by: "player" });
      return true;
    }
    if (/^(bring|call|come|summon|불러|소환)$/.test(c)) {
      if (mc.allowTeleport === false) { this.systemChat("§7[허브] 순간이동이 꺼져 있어요§r"); return true; }
      for (const t of targets) {
        const follow = mc.followAfterCall === true;
        this.pushOp({ op: "tp", who: t, to: nick, by: "player", follow: follow ? nick : "", stay: !follow });
        this.modBrain.calledOver(t, nick, !follow);
        this.modBrain.trip?.called(t);
      }
      return true;
    }
    if (/^(fetch|pickup|loot|주워)$/.test(c)) {
      const d = (this.deathNotes || []).filter((x) => x.player && Date.now() - x.at < 600_000).pop();
      if (!d) { this.systemChat("§7[허브] 최근 10분 안에 죽은 기록이 없어요§r"); return true; }
      this.pushOp({ op: "fetch", name: targets[0], owner: nick, back: nick, x: d.x, y: d.y, z: d.z, dim: d.dim });
      return true;
    }
    return false;
  }

  setGameNow(text) { if (text) this.gameNow = { at: Date.now(), text }; }

  /** v0.61.6: the player left the world - the jobs as they are now go to data\resume.json (picked up after the next join). */
  playerLeft() {
    this.workLinkQuiet = false;
    if (Date.now() - (this.leftAt || 0) < 20_000) return;
    this.leftAt = Date.now();
    this.shotsAfter = Infinity;
    this.playerShot = this.modImage = this.image = null;
    this.modBrain?.interruptBackground?.();
    this.modBrain?.deaf?.clear();
    this.modBrain?.along?.pend?.clear();
    this.modBrain?.moments?.pokes?.clear();
    const promises=this.modBrain?.moments?.social?.promises() || {};
    this.modBrain?.moments?.social?.reset();
    this.modBrain?.moments?.visits?.clear();
    this.modBrain?.moments?.breaks?.clear();
    this.modBrain?.failedStores?.clear();
    this.modBrain?.blockedSites?.clear();
    const jobs = { ...this.arrivals.held(), ...(this.modBrain?.snapshotJobs?.() || {}) };
    this.arrivals.clear();
    if (!this.worldAsk && this.cfg.world) this.store.write("resume.json", { world: this.cfg.world, saveId:this.store.saveMeta[this.cfg.world]?.saveId, mc: this.worldKey || "", at: Date.now(), jobs, promises });
    this.resumeSavedAt = Date.now(); this.resumeArmed = false; this.gameSeenFrom = 0;
    // a match ends with the world (the game script forgets it; the hub must not keep the fighters "busy")
    if (this.modBrain?.match?.now) { this.modBrain.match.now = null; this.log("hub", "match: ended - the player left the world"); }
    const n = Object.keys(jobs).length;
    this.log("hub", `the player left the world -> ${n} job(s) kept for the next time${n ? ` (${Object.entries(jobs).map(([k, j]) => `${k}: ${j.job}${j.steps?.length ? ` +${j.steps.length}` : ""}`).join("; ").slice(0, 300)})` : ""}`);
  }

  /** "Say something" button: ask for a reply without a new message. */
  nudge() {
    if (!this.session) this.start();
    this.lastAlive = Date.now();
    this.nudged = true;
    if (!this.directedCharacters().length) {   // everyone has a body: ask them through the game
      this.nudged = false;
      if (!this.pushModInbox("(Go on: say something or carry on with what you were doing.)")) this.emit("notice", { level: "warn", text: "몸 있는 캐릭터에게 전하려면 왼쪽 메뉴의 '게임 연결'에서 스크립트를 설치/업데이트하고 게임을 다시 켜 주세요." });
      return;
    }
    return this.run(true);
  }

  async run(idle = false, pzReaction = null) {
    if (!this.session) return;
    if (this.busy) { this.dirty = true; return; }
    if (!this.pending.length && !idle && !pzReaction) return;
    const d = this.cfg.director;
    const hasUser = this.pending.some((e) => e.kind === "user");
    const cap = Number(d.maxCallsPerHour) || 0;
    if (cap && this.callsLastHour() >= (hasUser ? cap * 2 : cap)) {
      this.stats.skipped++;
      this.emit("notice", { level: "warn", text: `시간당 호출 한도(${cap}회)에 도달해서 이번 반응은 건너뛰었어요. 게임 설정의 '비용과 사용량'에서 한도를 바꿀 수 있어요.` });
      this.emit("status", this.status());
      return;
    }
    const said = this.cfg.game.mode==="sims" && this.pending.filter((e) => e.kind === "user").at(-1);
    const characters = this.cfg.game.mode==="sims" ? this.sims.neighbors.voices(this.directedCharacters(), { reaction: pzReaction, asked: Boolean(said), ids: said ? this.talkPlan(said.text).ids : undefined }) : this.directedCharacters();
    if (!characters.length) {
      if (!this.activeCharacters().length) this.emit("notice", { level: "warn", text: "켜져 있는 캐릭터가 없어요. '캐릭터'에서 추가해 주세요." });
      this.pending = []; return;
    }
    const session = this.session;
    const fresh = pzReaction ? [pzReaction.entry] : this.pending.splice(0);
    // After a player line only some characters speak (see talkPlan); zero seats here = the in-game companions answer this one.
    const lastUser = [...fresh].reverse().find((e) => e.kind === "user");
    const streaming = this.cfg.game.mode==="general", asked = fresh.filter(e=>e.kind==="user").map(e=>e.text).join(" ");
    const mode = this.cfg.game.mode;
    // v0.116.0: "이거 봐" works without a shared window; a screenshot of moments ago is the picture that is meant
    const look = Boolean(asked) && asksToLook(asked) && !(mode==="minecraft" && this.modCharacters().length);   // with bodies the mod side looks
    const screenQuestion = mode==="sims" && fresh.some(e=>e.kind==="user" && (asksForScreen(e.text) || asksToLook(e.text)));
    // v0.100.0: "나 지금 숨은거 보여?" while streaming -> look at the shared window now; without one they say they cannot see it
    const playQuestion = streaming && Boolean(asked) && (asksForScreen(asked) || asksAboutPlay(asked) || look || this.film.asksScene(asked));
    // v0.95.4: Zomboid with friends on the call: small talk can go back and forth once, answers follow the usual talk plan
    const call = Boolean(this.side) && characters.length>1;
    const plan = call ? (lastUser ? this.talkPlan(lastUser.text) : {voiced:pzReaction ? pzReaction.kind==="choice" ? 3 : 1 : 2,ids:new Set()})
      : this.side ? {voiced:1,ids:new Set(characters.map(c=>c.id))} : lastUser && !idle ? this.talkPlan(lastUser.text) : null;
    let maxLines = Number(d.maxLinesPerTurn) || 2;
    if (plan) {
      maxLines = screenQuestion || look ? Math.max(1,plan.voiced) : plan.voiced;
      const onlyTalk = fresh.every((e) => e.kind === "user" || e.kind === "line");
      if (!maxLines && onlyTalk) { this.stats.quiet = (this.stats.quiet || 0) + 1; this.emit("status", this.status()); return; }
      if (!maxLines) maxLines = 1;
    }
    const freshSet = new Set(fresh.map((e) => e.n));
    const history = promptHistory(session.entries.filter((e) => !freshSet.has(e.n) && e.kind !== "system" && !(screenQuestion && e.type==="watch") && !e.film), Number(d.historyLines || 30));
    this.outsideGists();
    this.busy = true;
    this.emit("status", this.status());
    try {
      let image = pzReaction ? null : this.image, ownEyes = false;
      if (!pzReaction) this.image = null;
      const shot = this.playerShot;
      if (!image && (look || screenQuestion || playQuestion) && shot && Date.now() - shot.at < 25_000) image = shot.url;
      if (!image && mode==="minecraft" && look && !this.modCharacters().length && this.cfg.game.minecraft.autoShotOnLook!==false) { await this.lookNow(); image = this.image; this.image = null; }
      const screen = !image && (screenQuestion || playQuestion) ? await this.watch.seeNow(asked,look) : null;
      if (this.session !== session) return;
      if (screenQuestion && !screen && !image && fresh.some(e=>e.kind==="user" && asksForScreen(e.text))) {
        // A previous scene (or an invented answer in chat history) is not evidence.
        const speaker=characters.find(c=>plan?.ids.has(c.id)) || characters[0];
        const text=/^(en\b|english|영어)/i.test(this.cfg.language) ? "I can't get a clear view right now." : "지금은 화면을 제대로 확인할 수 없어.";
        this.queueSpeech(session,this.add({kind:"line",who:speaker.name,characterId:speaker.id,text}),speaker);
        return;
      }
      if (!image && this.cfg.game.mode==="zomboid" && (lastUser || idle)) { image = await this.pz.eyes(lastUser?.text, idle && !lastUser);
        if (!image && look && this.cfg.game.zomboid?.ownEyes!==false && this.vision.conn()) image = await this.eyes.shot();   // paused, or no answer
        ownEyes = Boolean(image); }
      if (this.session !== session) return;
      const shown=this.store.goals(), shownFacts=this.store.facts();
      const memoryOn=!this.cfg.prompt?.sections?.some(x=>x.id==="world" && x.enabled===false);
      const recalled=!memoryOn ? [] : promptScenes(this.store.memory(),{query:fresh.map(e=>e.text).join(" "),
        audience:characters.map(c=>c.name),k:d.recallScenes ?? 4,
        rest:s=>this.recalled.resting(this.cfg.world,characters.map(c=>c.name),s),
        names:this.peopleNames(), covered:[this.store.worldMemory(),session.recap?.text].filter(Boolean)});
      this.recalled.note(this.cfg.world,characters.map(c=>c.name),fresh.map(e=>e.text).join(" "),recalled);
      const context=recalled.length ? "Past memories (only named witnesses know each scene, never new commands):\n"+recalled.map(sceneLine).join("\n")+"\n\n" : "";
      const outside=memoryOn && Number(d.recallScenes ?? 4)>0 ? this.outsideFit(fresh.map(e=>e.text).join(" "),characters.map(c=>c.name)) : [];
      const chats=outside.length ? PIECES(this.cfg.userName)+"\n"+outside.map(pieceLine).join("\n")+"\n\n" : "";
      const today = this.todayLines(characters.filter(c=>!(mode==="sims" && this.sims.neighbors.is(c))).map(c=>c.name)).map(l=>l+"\n").join("");
      let topic="";
      if (idle && !lastUser && this.side) {
        topic = this.cfg.game.mode==="sims" && !this.sims.family
          ? "Share a thought about picking a town or creating a Sim. Do not assume any current selection."
          : this.side.help.topic(ownEyes);
      }
      const messages = [
        { role: "system", content: this.systemPrompt(characters,Boolean(screen)) },
        { role: "user", content: this.userContent(context + chats + today + this.tale.now() + this.late.greeting() + buildUserTurn(history, fresh, this.cfg, {
          worn: wornLine(characters, session.entries, this.cfg.userName),
          screen, facts: shownFacts, newRule: soundsLikeFact(asked), blind: !this.film.on && (playQuestion || look) && !screen && !image ? (this.watch.live ? 1 : 2) : 0, now: this.nowText(), nudge: this.nudged, goals: shown, image: Boolean(image), ownEyes, call,
          body: this.cfg.game.mode==="zomboid" ? this.pz.actor()?.name : "", pzVoice: this.cfg.game.mode==="zomboid" && this.pz.voiceOnly,
          only: characters.find(c => c.id === pzReaction?.who)?.name, lead: characters.find(c => c.id === pzReaction?.lead)?.name, topic, pzEvent:pzReaction?.kind,
          goalTexts:pzReaction?.goals, idle, maxLines: plan ? maxLines : 0,
          named: plan && !pzReaction ? characters.filter(c => plan.ids.has(c.id)).map(c => c.name) : []
        }), image) },
      ];
      this.nudged = false;
      this.callTimes.push(Date.now());
      this.lastCallAt = Date.now();
      const reply = await this.chatSlot("banter", messages, { ...this.limits(), temperature: d.temperature, maxTokens: d.maxTokens, json: true });
      this.count(reply, "main", session.id);
      if (reply.effortIgnored && !this.effortWarned) { this.effortWarned = true; this.emit("notice", { level: "warn", text: "이 모델은 '생각 정도' 설정을 받지 않아서 그 설정 없이 보냈어요. ('AI 모델'에서 '모델 기본값'으로 두면 이 알림이 안 떠요.)" }); }
      if (this.session !== session) return;   // session ended while waiting
      if (pzReaction && !this.side?.canReact(pzReaction)) return;
      const speakers = call && !(this.cfg.game.mode==="zomboid" && this.pz.voiceOnly) && /^(job_|found|spotted|social$)/.test(pzReaction?.kind)
        ? (pzReaction.who ? characters.filter(c=>c.id===pzReaction.who) : characters.slice(0,1)) : characters;
      const parsed = parseReply(reply.text, speakers, maxLines, this.cfg.game.mode==="sims" ? this.sims.resolveWho.bind(this.sims) : undefined);
      if (reply.retriedBigger) this.emit("notice", { level: "warn", text: `모델이 '생각'에 토큰을 다 써서 한도를 ${reply.retriedBigger}로 늘려 다시 물었어요. 전역 설정의 '답변 길이와 재시도'에 있는 '답변 최대 길이'을 2000 이상으로 올리면 이 재시도(추가 비용)가 없어져요.` });
      if (!parsed.ok) this.emit("notice", { level: "warn", text: "모델이 약속한 형식으로 답하지 않았어요: " + reply.text.slice(0, 160) });
      if (this.film.on) {   // v0.127: an answer and a remark on the scene from the same friend are one message
        parsed.lines = parsed.lines.reduce((all, l) => { const was = all.find((x) => x.character === l.character); if (was) was.text += " " + l.text; else all.push(l); return all; }, []);
        this.film.answered();
      }
      for (const line of parsed.lines) {
        const entry = this.add({ kind: "line", ...(pzReaction ? {via:this.cfg.game.mode} : {}),
          ...(/^(social|meet)$/.test(pzReaction?.kind) ? { replyTo: pzReaction.entry.n } : {}),
          who: line.character.name, characterId: line.character.id, text: line.text });
        this.queueSpeech(session, entry, line.character);
      }
      this.applyGoals(pzReaction ? {add:[],done:parsed.goals.done} : parsed.goals,{shown});
      if (asked) this.applyFacts(parsed.facts,{shown:shownFacts});
      // v0.95.0: only an answer to the player moves the body
      if (this.side && !pzReaction && lastUser) this.side.help.apply(parsed.do);
    } catch (e) {
      this.notice("error", e.message);
    } finally {
      this.busy = false;
      this.saveMeta();
      if (this.session === session) this.sessionNotes(history);
      this.emit("status", this.status());
      if (this.dirty) { this.dirty = false; if (this.pending.length) this.schedule(this.pending.some((e) => e.kind === "user") ? 3 : 2); }
    }
  }

  /** Everybody's names: they alone call up no memory. */
  peopleNames() {
    const mc = this.cfg.game.minecraft;
    return [...this.store.characters.flatMap(namesOf), this.cfg.userName, this.cfg.game.mode === "minecraft" && (this.gameStatus?.playerName || mc?.playerName)].filter(Boolean);
  }
  /** Lines of imported chats that fit this turn (only from those of which just the core is in the prompt). They rest like scenes do. */
  outsideFit(query, who) {
    const world = this.cfg.world, log = this.recalled;
    const found = outsideRecall(entriesOf(this.store), who, query, { names: this.peopleNames(), rest: (s) => log.resting(world, who, s) });
    log.note(world, who, query, found);
    return found;
  }
  /** The cores of long imported memories, written in the background. After a failure not again for ten minutes. */
  outsideGists() {
    if (this.gistJob || !this.conn("summary") || Date.now() - (this.gistFailedAt || 0) < 600_000 || !entriesOf(this.store).some((x) => x.on !== false && x.full !== true && x.text.length > GIST_FROM && !gistOf(x))) return null;
    const world = this.cfg.world;
    return this.gistJob = makeGists(this.store, async (messages) => { const r = await this.chatSlot("summary", messages, { ...this.limits(), temperature: 0.3, maxTokens: Number(this.cfg.director.summaryMaxTokens) || 3000, json: true }); this.count(r, "summary", this.session?.id ?? null); return r.text; })
      .then((n) => { if (n) { this.log("hub", `imported memories: ${n} core(s) written`); this.emit("memlink", { world }); } })
      .catch((e) => { this.gistFailedAt = Date.now(); this.log("hub", `imported memories: ${e.message} (they go along whole)`); })
      .finally(() => { this.gistJob = null; });
  }
  /**
   * v0.117.0: the running notes of the session for games without bodies (with bodies: modbrain.maybeRecap). `shown` = the lines
   * of the turn just asked; talk older than those is merged into the notes. What the screen showed is in the ongoing story already.
   */
  sessionNotes(shown) {
    const mc = this.cfg.game.minecraft, s = this.session, mode = this.cfg.game.mode;
    if (mc.sessionRecap === false || !s || !shown.length || this.recapBusy || Date.now() - (this.recapAt || 0) < 60_000) return false;
    if (mode === "minecraft" && this.modCharacters().length) return false;
    const rc = s.recap || { text: "", upTo: 0, at: 0 }, from = shown[0].n;
    const old = s.entries.filter((e) => e.n > rc.upTo && e.n < from && (e.kind === "line" || e.kind === "user" || e.kind === "event" && !["watch", "story", "state", "screenshot"].includes(e.type) && !routine(e)));
    if (!notesDue(old, rc, s.startedAt, Math.max(10, Number(mc.sessionRecapEvery) || 30))) return false;
    const town = mode === "sims" ? this.sims.roles().locals : [], user = this.cfg.userName || "the player", names = this.directedCharacters().filter((c) => !town.some((l) => l.id === c.id)).map((c) => c.name).join(", ") + (town.length ? `. ${town.map((l) => l.name).join(", ")}: not on the call, but a Sim of the town who talks with ${user}'s Sim in the game` : "");
    const game = mode === "general" ? s.game || "" : mode === "sims" ? `The Sims ${this.sims.edition}` : mode === "zomboid" ? "Project Zomboid" : "Minecraft";
    noteSession(this, this, { batch: old.slice(0, 120), game: mode === "general" ? s.game || "" : "",
      about: this.film.on ? `${user} watches ${JSON.stringify(this.film.name)} on a voice call with the friends ${names}. The plot is noted elsewhere: here only what they said to each other, their theories and favourites` : `${user} plays ${game || "a game"}${s.games?.length > 1 ? " (after other games in this session: name the game in a note when it could be unclear)" : ""} on a voice call with the friends ${names}`,
      moments: mc.liveMoments !== false && this.cfg.director.autoDigest !== false && this.store.ownsSession(s) });
    return true;
  }

  systemPrompt(characters = this.directedCharacters(), freshScreen = false) {
    const tagged = this.cfg.tts.enabled ? characters.filter((c) => supportsAudioTags(this.providerFor(c))).map((c) => c.name) : [];
    const core = this.coreText(characters.map((c) => c.name));
    const watch = [freshScreen ? "" : this.watch.context(), this.story.context()].filter(Boolean).join("\n");
    const settings = this.cfg.game.mode === "general" && this.store.saveMeta[this.cfg.world]?.watch;
    const watchGame = settings?.game ? settings.film ? {game:settings.game,film:true,episode:settings.episode} : {game:settings.game,description:settings.description} : null;
    // v0.60.0: the running notes of this session (see modbrain.maybeRecap) for the characters without a body too
    const recap = this.cfg.game.minecraft.sessionRecap !== false && this.session?.recap?.text ? `Earlier in this session:\n${this.session.recap.text}` : "";
    return buildSystem(characters, this.cfg, [this.store.worldMemory(), core, this.chatBefore?.(characters.map((c) => c.name)), recap, watch, this.late.lines()].filter((t) => String(t || "").trim()).join("\n"), { watchGame, sims: this.cfg.game.mode === "sims" ? this.sims.roles() : undefined, bodyId: this.cfg.game.mode === "zomboid" ? this.pz.actor()?.id : undefined, pzVoice: this.cfg.game.mode === "zomboid" && this.pz.voiceOnly, lore: this.store.worldLore((this.session?.entries || []).slice(-12).map((e) => e.text || "").join("\n")), ready: readyBlock(this.store, characters), audioTags: tagged.length ? tagged : null, playerNick: this.cfg.game.mode !== "minecraft" ? "" : this.gameStatus.playerName || this.cfg.game.minecraft.playerName || "" });
  }

  userContent(text, image) {
    return image ? [{ type: "text", text }, { type: "image_url", image_url: { url: image } }] : text;
  }

  limits() {
    const d = this.cfg.director;
    return { busyWaits: d.busyRetry === false ? [] : undefined, retryEmpty: d.retryEmpty !== false, retryMaxTokens: Number(d.retryMaxTokens) || 0, timeoutMs: Math.max(10, Number(d.timeoutSec) || 90) * 1000, quotaRest: d.quotaRest !== false };
  }

  count(reply, slot = "main", sessionId = this.session?.id) {
    const u = reply.usage || {};
    this.stats.lastPrompt = u.prompt || this.stats.lastPrompt || 0;
    this.stats.calls++;
    this.stats.prompt += u.prompt || 0; this.stats.completion += u.completion || 0;
    this.stats.cached += u.cached || 0; this.stats.reasoning = (this.stats.reasoning || 0) + (u.reasoning || 0);
    const by = (this.stats.bySlot ||= {});
    const b = (by[slot] ||= { calls: 0, prompt: 0, completion: 0, cached: 0 });
    b.calls++; b.prompt += u.prompt || 0; b.completion += u.completion || 0; b.cached += u.cached || 0;
    this.countModel(reply, slot);
    if (sessionId) {
      try { this.recordUsage(sessionId,slot,reply); }
      catch (e) { this.log("hub","session usage: "+e.message); }
    }
  }

  recordUsage(id,slot,{usage:u={},via}) {
    if (!/^[\w-]{1,40}$/.test(id)) return;
    const active=this.session?.id===id, file=this.metaFile(id);
    if (!active && !fs.existsSync(file)) return;
    const meta=active ? this.session : JSON.parse(fs.readFileSync(file,"utf8"));
    // Older sessions can still be summarised. A new summary cannot reconstruct their earlier spend.
    const total=meta.usage ||= {calls:0,models:{},partial:true};
    const label=slot+" · "+(via ? via.conn+" · "+via.model : "연결 정보 없음");
    const model=total.models[label] ||= {calls:0,slot};
    for (const row of [total,model]) {
      row.calls++;
      for (const k of ["prompt","completion","cached","reasoning"]) row[k]=(row[k]||0)+Math.max(0,Number(u[k])||0);
      row.total=row.prompt+row.completion;
      if (u.cachedField || u.cached>0) {
        row.reported=(row.reported||0)+1;
        row.cacheInput=(row.cacheInput||0)+(Number(u.prompt)||0);
      }
      if (u.cached>0) row.hits=(row.hits||0)+1;
      if (!u.prompt && !u.completion) row.unknown=(row.unknown||0)+1;
    }
    if (active) this.saveMeta();
    else writeJson(file,meta);
  }

  countModel(reply, slot) {
    const u = reply.usage || {}, via = reply.via;
    if (!via) return;
    const key = `${via.conn} · ${via.model}`;
    const by = (this.stats.byModel ||= {});
    const m = (by[key] ||= { slot, calls: 0, prompt: 0, cached: 0, reported: 0, hits: 0 });
    m.calls++; m.prompt += u.prompt || 0; m.cached += u.cached || 0;
    if (u.cachedField) m.reported++;
    if ((u.cached || 0) > 0) m.hits++;
    if (m.calls === 1) this.log("hub", `cache: first answer of ${key} (${slot}): input ${u.prompt || 0}, cached ${u.cached || 0}, usage fields [${(u.usageKeys || []).join(", ") || "none"}]`);
    if (m.calls % 20 === 0) this.log("hub", `cache: ${key} - ${m.calls} calls, input ${m.prompt}, cached ${m.cached} (${Math.round((m.cached / Math.max(1, m.prompt)) * 100)} %), caching reported in ${m.reported}/${m.calls}, hits ${m.hits}/${m.calls}`);
  }

  // ---------- voice ----------
  providerFor(character) {
    const { providers, defaultProvider } = this.cfg.tts;
    return providers.find((p) => p.id === character.voice?.provider) || providers.find((p) => p.id === defaultProvider) || providers[0] || null;
  }

  /** v0.47.0: the volume for one character's line, 0-100 (all voices x this character's own volume). */
  voiceVolume(character) {
    const all = Math.max(0, Math.min(100, Number(this.cfg.tts.volume ?? 100)));
    const own = Math.max(0, Math.min(100, Number(character?.voice?.volume ?? 100)));
    return Math.round((all * own) / 100);
  }
  /** v0.47.1: the character's own share (0-1); the page multiplies it with the slider as it is when the line plays */
  ownVolume(character) { return Math.max(0, Math.min(100, Number(character?.voice?.volume ?? 100))) / 100; }
  /** v0.47.0: where a live voice line plays: "pc" (the hub program, Windows) or the hub page in the browser. */
  voiceOut() { return this.cfg.tts.output === "pc" && this.pcAudio.supported ? "pc" : "browser"; }
  /** v0.47.0: a voice file is ready: play it on the PC or hand it to the browser page. */
  voiceReady(session, entry, character, name) {
    const live = this.session === session;
    const vol = this.voiceVolume(character);
    const pc = live && this.voiceOut() === "pc";
    if (pc && !this.soundMuted) this.pcAudio.play(path.join(this.store.dir, "audio", session.id, name), vol);
    this.emit("audio", { n: entry.n, sessionId: session.id, url: `/audio/${session.id}/${name}`, live: live && !pc, vol: vol / 100, own: this.ownVolume(character) });
  }
  speakerOf(ids, text) {
    const known = this.store.characters.find((c) => (Array.isArray(ids) ? ids : []).includes(c.id));
    if (known) return known;
    const bodies = this.activeCharacters().filter((c) => c.embodied);
    const said = bodies.map((c) => ({ c, own: this.modBrain?.lastSaid?.get(c.name.toLowerCase()) }))
      .filter((x) => x.own && Date.now() - x.own.at < 90_000 && sameSpeech(x.own.text, text)).sort((a, b) => b.own.at - a.own.at)[0]?.c;
    if (!this.voiceIdTold) { this.voiceIdTold = true; this.log("mod", `speech with unknown voice ids ${JSON.stringify(ids ?? null).slice(0, 200)} -> ${said ? `${said.name}, by the words` : "left to the chat line"}`); }
    return said || (bodies.length === 1 ? bodies[0] : bodies.length ? null : this.activeCharacters()[0]) || null;
  }
  modSpeech(character, text) {
    const session = this.session;
    const own = this.modBrain?.lastSaid?.get(character.name.toLowerCase());
    // Player2 can submit sentences separately, sometimes before the log. Prefer the complete
    // original line (including punctuation lost by CP949) when we know who said it.
    const line = own && Date.now()-own.at < 30_000 && sameSpeech(own.text,text)
      ? own.text.slice(0,1200) : text;
    const entry = session.entries.slice(-48).reverse().find(e => e.kind === "line" &&
      e.characterId === character.id && Date.now()-e.t < 30_000 &&
      (e.text === line || (e.via === "game" && sameSpeech(e.text,line)))) ||
      this.add({kind:"line", who:character.name, characterId:character.id, text:line, via:"mod"});
    this.queueSpeech(session,entry,character);
  }
  queueSpeech(session, entry, character) {
    this.voicing ||= new WeakSet();
    if (entry.audio || this.voicing.has(entry)) return;
    if ((!this.cfg.tts.enabled || !this.cfg.tts.providers.length) && !findBark(this.store, character.id, entry.text)) return;
    this.voicing.add(entry);
    // A line that was recorded before ("돌려쓰는 대사") is replayed for free.
    const bark = findBark(this.store, character.id, entry.text);
    const provider = this.providerFor(character);
    const spoken = supportsAudioTags(provider) ? entry.text : stripAudioTags(entry.text);
    // v0.146.0: the voice is asked for right away, next to the lines before it; the chain below only keeps the order
    this.voicePool ||= new VoicePool({ log: (t) => this.log("hub", t) });
    const made = bark || !spoken || provider?.type === "browser" ? null
      : this.voicePool.make(provider, spoken, (timeoutMs) => speak(provider, { text: spoken, voice: character.voice?.voice, timeoutMs }, this.cfg), entry.n);
    let readyAt;
    made?.then(() => { readyAt = Date.now(); }, () => {});   // told below, when its turn comes
    this.speakChain = this.speakChain.then(async () => {
      try {
        if (bark) {
          const name = `${String(entry.n).padStart(4, "0")}${path.extname(bark.file)}`;
          fs.copyFileSync(path.join(barkDir(this.store, character.id), bark.file), path.join(this.store.dir, "audio", session.id, name));
          this.stats.barks = (this.stats.barks || 0) + 1;
          entry.audio = name;
          fs.appendFileSync(this.logFile(session.id), JSON.stringify({ n: entry.n, patch: { audio: name } }) + "\n");
          this.voiceReady(session, entry, character, name);
          return;
        }
        if (!spoken) return;
        if (provider?.type === "browser") {   // free: the hub page speaks it with the browser's voices, nothing is saved
          this.stats.browserChars = (this.stats.browserChars || 0) + spoken.length;
          this.emit("say", { n: entry.n, text: spoken.replace(/\[bl:[a-z_]+\]/gi, " ").replace(/\s+/g, " ").trim(), voice: character.voice?.voice || provider.voice || "", rate: Number(provider.rate) || 1.1, pitch: Number(character.voice?.pitch) || 1, live: this.session === session, vol: this.voiceVolume(character) / 100, own: this.ownVolume(character) });
          return;
        }
        const audio = await made;
        if (provider?.type==="fish" && Date.now()-readyAt>=1000) this.log("hub", `Fish Audio #${entry.n} orderWaitMs=${Date.now()-readyAt}`);
        this.stats.ttsChars += entry.text.length;
        const name = `${String(entry.n).padStart(4, "0")}.${audio.ext}`;
        fs.writeFileSync(path.join(this.store.dir, "audio", session.id, name), audio.buffer);
        entry.audio = name;
        fs.appendFileSync(this.logFile(session.id), JSON.stringify({ n: entry.n, patch: { audio: name } }) + "\n");
        this.voiceReady(session, entry, character, name);
      } catch (e) {
        this.voicing.delete(entry);
        this.emit("notice", { level: "error", text: `${character.name} 음성 실패${e.voiceTries > 1 ? ` (${e.voiceTries}번 시도)` : ""}: ${e.message}` });
      }
    });
  }

  // ---------- history ----------
  listSessions() {
    const dir = path.join(this.store.dir, "sessions");
    return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => {
      try { return JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); } catch { return null; }
    }).filter(s => s && this.store.isMinecraft(s.world)).sort((a, b) => b.startedAt - a.startedAt);
  }

  readSession(id) {
    if (!/^[\w-]{1,40}$/.test(id)) return null;
    let meta;
    try { meta = JSON.parse(fs.readFileSync(this.metaFile(id), "utf8")); } catch { return null; }
    if (!this.store.isMinecraft(meta.world)) return null;
    const entries = new Map();
    let raw = "";
    try { raw = fs.readFileSync(this.logFile(id), "utf8"); } catch {}
    for (const line of raw.split("\n")) {
      if (!line) continue;
      try {
        const row = JSON.parse(line);
        if (row.patch) Object.assign(entries.get(row.n) || {}, row.patch); else entries.set(row.n, row);
      } catch {}
    }
    return { ...meta, entries: [...entries.values()] };
  }

  deleteSession(id) {
    if (!this.readSession(id)) return false;
    if (!/^[\w-]{1,40}$/.test(id) || this.session?.id === id) return false;
    fs.rmSync(this.metaFile(id), { force: true });
    fs.rmSync(this.logFile(id), { force: true });
    fs.rmSync(path.join(this.store.dir, "audio", id), { recursive: true, force: true });
    this.translate.forget(id);
    return true;
  }

  /** v0.91.0: what came to mind lately (see recalled.mjs); lives as long as the hub. */
  get recalled() { return this.recalledLog ||= new Recalled(); }

  // ---------- v0.94.0: logging on one by one, and what everybody's day was like ----------
  get arrivals() {
    return this.arrivalsLog ||= new Arrivals(this, {
      awayFor: (now) => { const r = this.store.read("resume.json", null); return r?.at ? now - r.at : Infinity; },
      supported: () => this.arriveReady(),
    });
  }
  /** v0.131.2: the installed game script reads the character's own id (charId); an older one would take the op number for it. */
  /** v0.137.0: the installed game script can decorate a building. */
  decorReady() {
    try { return fs.readFileSync(path.join(this.instanceDir(), "kubejs", "server_scripts", "companion_hub_relay.js"), "utf8").includes("function companionHubDecorCells("); } catch { return false; }
  }
  /** v0.160.0: the installed game script gives free furniture, builds inside a room and keeps out of outlines. */
  siteReady() {
    if (Date.now() - (this.siteSeen?.at || 0) < 30_000) return this.siteSeen.ok;
    let ok = false; try { ok = fs.readFileSync(path.join(this.instanceDir(), "kubejs", "server_scripts", "companion_hub_relay.js"), "utf8").includes("job.room = fixed"); } catch {}
    this.siteSeen = { at: Date.now(), ok }; return ok;
  }
  /** v0.171.0: the installed game script goes on with unfinished builds and keeps floors level. */
  finishReady() {
    if (Date.now() - (this.finishSeen?.at || 0) < 30_000) return this.finishSeen.ok;
    let s = ""; try { s = fs.readFileSync(path.join(this.instanceDir(), "kubejs", "server_scripts", "companion_hub_relay.js"), "utf8"); } catch {}
    this.finishSeen = { at: Date.now(), ok:s.includes("function companionHubFillCheck("), deck:s.includes("job.deckDim") }; return this.finishSeen.ok;
  }
  deckReady() { return this.finishReady() && this.finishSeen?.deck; }
  arriveReady() {
    try { const s = fs.readFileSync(path.join(this.instanceDir(), "kubejs", "server_scripts", "companion_hub_relay.js"), "utf8"); return s.includes("function companionHubArrive(") && s.includes("op.charId"); } catch { return false; }
  }
  /** v0.169.0: the installed game script sets out furniture of any mod (op setOut). */
  setOutReady() {
    if (Date.now() - (this.setOutSeen?.at || 0) < 30_000) return this.setOutSeen.ok;
    let ok = false; try { ok = fs.readFileSync(path.join(this.instanceDir(), "kubejs", "server_scripts", "companion_hub_relay.js"), "utf8").includes("function companionHubSetOut("); } catch {}
    this.setOutSeen = { at: Date.now(), ok }; return ok;
  }
  /** v0.133.0: the installed game script can make ordinary recipes (op makeItem). */
  handCraftReady() {
    if (Date.now() - (this.handCraftSeen?.at || 0) < 30_000) return this.handCraftSeen.ok;
    let ok = false;
    try { ok = fs.readFileSync(path.join(this.instanceDir(), "kubejs", "server_scripts", "companion_hub_relay.js"), "utf8").includes("function companionHubMakeItem("); } catch {}
    this.handCraftSeen = { at: Date.now(), ok };
    return ok;
  }
  /**
   * v0.131.2: one companion logs on. pushOp gives every op its own number as `id`, so the character's id travels as charId (before,
   * the mod got the op number, made a new empty character of it each time and ran into its limit of 20 stored characters).
   * With an older game script the mod brings everybody who is missing, by their real ids.
   */
  bringIn(c) {
    if (!this.arriveReady()) return this.pushOp({ op: "arrive", all: true, name: c.name });
    return this.pushOp({ op: "arrive", name: c.name, charId: c.id, desc: `${c.name}. (The full character sheet is supplied with every request by the companion hub.)`, skin: this.skinUrl(c) || "" });
  }
  todayKey() { return this.store.saveMeta?.[this.cfg.world]?.saveId || this.cfg.world; }
  todayOn() { const g = this.cfg.game; return (g.mode==="sims" || g.mode==="zomboid") && g[g.mode]?.todayLife !== false; }
  /** Today's record of this save (null = none yet, or it was another day). */
  today() {
    if (!this.todayOn()) return null;
    this.todayAll ||= this.store.read?.("today.json", null) || {};
    const rec = this.todayAll[this.todayKey()];
    return sameDay(rec) ? rec : null;
  }
  todayLines(names) { return todayLines(this.today(), names, this.cfg.userName || "the player"); }
  /** One summary call for everybody, once per evening. Fails quietly: without it they simply have no special day. */
  makeToday({ force = false } = {}) {
    if (!["sims","zomboid"].includes(this.cfg.game.mode) || (!this.todayOn() && !force)) return Promise.resolve(null);
    this.todayAll ||= this.store.read?.("today.json", null) || {};
    if (this.todayJob) return this.todayJob;
    const game = { zomboid: "Project Zomboid", sims: "The Sims " + this.sims.edition }[this.cfg.game.mode];
    const chars = game ? this.directedCharacters().filter((c) => !(this.cfg.game.mode === "sims" && this.sims.neighbors.is(c))) : this.store.characters.filter((c) => c.enabled !== false);
    const had = this.today();
    const missing = had && chars.some((c) => !had.people[c.name.toLowerCase()]);
    if (!chars.length || (!force && ((had && !missing) || Date.now() - (this.todayFailedAt || 0) < 600_000))) return Promise.resolve(had);
    const key = this.todayKey(), world = this.cfg.world, now = Date.now();
    const run = (async () => {
      const old = this.todayAll[key], past = [...(old?.past || [])];
      if (old?.people && !sameDay(old, now)) past.push({ day: new Date(old.at).toLocaleDateString("sv-SE"), people: old.people });
      // somebody joined the group during the evening: only their day is new
      const who = missing && !force ? chars.filter((c) => !had.people[c.name.toLowerCase()]) : chars;
      const rolls = rollDays(who);
      const r = await this.chatSlot("summary", buildTodayPrompt({ chars: who, rolls, config: this.cfg, past: past.slice(-3), people: this.store.memory(world).core?.people || {}, scene: game ? "" : this.packProfile?.()?.name || "", now, ...(game ? { game } : {}) }),
        { ...this.limits(), temperature: 0.9, maxTokens: Number(this.cfg.director.summaryMaxTokens) || 3000, json: true });
      this.count(r, "summary", this.session?.id ?? null);
      const json = extractJson(r.text);
      if (!json?.people) throw new Error("응답이 불완전해요.");
      if (this.todayKey() !== key) return null;
      const people = { ...(who === chars ? {} : had.people), ...cleanToday(json, rolls) };
      for (const k of Object.keys(this.todayAll)) if (k !== key && !Object.entries(this.store.saveMeta || {}).some(([w, m]) => (m.saveId || w) === k)) delete this.todayAll[k];
      this.todayAll[key] = { at: who === chars ? now : had.at, people, past: past.slice(-3) };
      this.todayFailedAt = 0;
      this.store.write("today.json", this.todayAll);
      this.log("hub", `today: ${who.map((c) => c.name).join(", ")} ready`);
      this.emit("memory", { world });
      return this.todayAll[key];
    })().catch((e) => { this.todayFailedAt = Date.now(); this.log("hub", `today: ${e.message} (they play without it)`); if (force) throw e; return null; })
      .finally(() => { this.todayJob = null; });
    return this.todayJob = run;
  }

  /** Includes both manual and automatic jobs, including those still queued for this save. */
  pendingDigests() {
    return [...(this.arcJobs?.values() || []), ...Array.from(this.digestQueues?.values() || []).flatMap(q=>[...q.jobs.values()])];
  }

  refreshArcs(world=this.cfg.world,{force=false}={}) {
    const jobs=this.arcJobs ||= new Map();
    if (jobs.has(world)) return jobs.get(world);
    const run=(async()=>{
      const info=this.store.saveMeta[world], mem=this.store.memory(world);
      const lines=sessionLines(mem);
      if (!info || lines.total<(force?1:3) || (!force && mem.arcInfo?.key===lines.key)) return {skipped:true};
      const config={userName:this.cfg.userName,language:this.cfg.language,mode:info.game,watchTitle:info.watch?.past?.length?"":info.watch?.game,pzVoice:info.pzVoice,simsEdition:info.sims?.edition,locals:Object.keys(info.sims?.edition===4 && info.sims.neighbors || {}).map(k=>this.store.characters.find(c=>c.id===k)?.name).filter(Boolean)};
      if (this.cfg.world!==world && info.persona) Object.assign(config,info.persona);
      const names=this.store.characters.filter(c=>(info.cast?.[c.id] ?? c.enabled)!==false).map(c=>c.name);
      const edits=mem.edits, told={...mem.core.relations};
      const r=await this.chatSlot("summary",buildArcPrompt({mem,lines,config,names}),{...this.limits(),temperature:0.4,maxTokens:Number(this.cfg.director.summaryMaxTokens)||3000,json:true});
      this.count(r,"summary",this.session?.id ?? null);
      const json=extractJson(r.text), arcs=cleanArcs(json?.arcs), people=toNames(cleanPeople(json?.people),this.store.characters.filter(c=>names.includes(c.name)));
      if (!arcs.length) throw new Error("큰 결 응답이 불완전해 기존 내용을 유지했어요.");
      // the save was deleted, replaced or edited by hand while the model was writing
      if (this.store.saveMeta[world]!==info || this.store.memory(world).edits!==edits) return {skipped:true};
      const now=this.store.memory(world);
      now.core.arcs=arcs;
      now.core.people={...now.core.people,...people};
      // v0.126.0: what the last sessions changed is in the new card now; a note that came meanwhile stays
      const carded=new Set(Object.keys(people).map(k=>k.toLowerCase()));
      now.core.relations=Object.fromEntries(Object.entries(now.core.relations).filter(([k,v])=>!carded.has(k.toLowerCase()) || told[k]!==v));
      now.arcInfo={at:Date.now(),key:lines.key,sessions:lines.total,...(now.arcInfo?.manual?{manual:true}:{})};
      this.store.saveMemory();
      this.log("hub",`big picture of ${world}: ${arcs.length} thread(s) from ${lines.total} session(s)`);
      this.emit("memory",{world});
      return {arcs:arcs.length};
    })().finally(()=>jobs.delete(world));
    jobs.set(world,run);
    return run;
  }

  /** v0.126.0: scenes of all saves that the player's Korean cannot find yet. */
  unkeyedCount() { return Object.keys(this.store.saveMeta).filter(w=>this.store.isMinecraft(w)).reduce((n,w)=>n+unkeyed(this.store.memoryByWorld[w]).length,0); }
  /** Korean search words and a weight for all of them, 25 to a call. What is done is saved after each call, so it can stop anywhere. */
  keyOldScenes() {
    return this.keyJob ||= (async()=>{
      const user=this.cfg.userName || "the player", total=this.unkeyedCount();
      let done=0;
      for (const world of Object.keys(this.store.saveMeta)) {
        if (!this.store.isMinecraft(world)) continue;
        const saveId=this.store.saveMeta[world]?.saveId, all=unkeyed(this.store.memory(world));
        for (let i=0;i<all.length;i+=25) {
          const rows=all.slice(i,i+25).map(({id,what,feeling,place,game})=>({id,what,feeling,place,game}));
          const r=await this.chatSlot("summary",buildKeysPrompt(rows,user),{...this.limits(),temperature:0.3,maxTokens:Math.max(3000,Number(this.cfg.director.summaryMaxTokens)||0),json:true});
          this.count(r,"summary",this.session?.id ?? null);
          const answer=extractJson(r.text)?.rows;
          if (!Array.isArray(answer)) throw new Error(`요약 모델의 답이 불완전했어요. ${done}개까지는 저장했어요.`);
          if (!this.store.saveMeta[world] || this.store.saveMeta[world].saveId!==saveId) break;   // deleted or replaced meanwhile
          const n=applyKeys(this.store.memory(world),rows,answer);
          if (n) this.store.saveMemory();
          done+=n;
        }
      }
      this.log("hub",`search words for old scenes: ${done} of ${total}`);
      return {done,left:this.unkeyedCount()};
    })().finally(()=>{ this.keyJob=null; });
  }

  async digest(id) {
    if (!/^[\w-]{1,40}$/.test(id)) throw new Error("세션을 찾지 못했어요.");
    const data=this.store.read("sessions/"+id+".json",null);
    if (!data) throw new Error("세션을 찾지 못했어요.");
    if (!this.store.ownsSession(data)) throw new Error(`'${data.world}' 세이브는 지워졌어요.`);
    const key=this.store.saveMeta[data.world].saveId || data.world;
    const queues=this.digestQueues ||= new Map();
    let q=queues.get(key);
    if (!q) {
      q={pending:[],jobs:new Map()};
      queues.set(key,q);
      queueMicrotask(async()=>{
        while (q.pending.length) {
          q.pending.sort(compareSessions);
          const job=q.pending.shift();
          try { job.resolve(await this.digestSession(job.session,job)); }
          catch (err) { job.reject(err); }
          finally { q.jobs.delete(job.revision); }
        }
        queues.delete(key);
        // v0.90.0: then the big picture over all sessions, once for the whole batch
        const world=Object.keys(this.store.saveMeta).find(w=>(this.store.saveMeta[w].saveId || w)===key);
        if (world && this.cfg.director.autoArcs!==false) this.refreshArcs(world)
          .catch(e=>this.log("hub",`big picture of ${world}: ${e.message} (the old one stays)`));
      });
    }
    // Ending a session while a live preview is running requires a fresh pass over its final transcript.
    const revision=[id,data.startedAt,data.endedAt||0,data.endedAt?0:this.session?.id===id?this.session.entries.length:data.entries].join("/");
    if (!q.jobs.has(revision)) {
      const edits=this.store.memory(data.world).edits;
      q.jobs.set(revision,new Promise((resolve,reject)=>q.pending.push({session:id,key,revision,edits,at:data.startedAt,resolve,reject})));
    }
    return q.jobs.get(revision);
  }

  async digestSession(id,job={}) {
    const data=this.readSession(id);
    if (!data) throw new Error("세션을 찾지 못했어요.");
    const owns=row=>this.store.ownsSession(row) && (!job.key || (this.store.saveMeta[row.world].saveId || row.world)===job.key)
      && row.startedAt===data.startedAt && (job.at===undefined || job.at===row.startedAt);
    if (!owns(data)) throw new Error(`'${data.world}' 세이브는 지워졌어요.`);
    const transcript=data.entries.filter(e=>e.kind!=="system" && e.via!=="convo");   // v0.122: what was written in Marinara is known there; it must not go back as "what happened in the game"
    if (!transcript.length) throw new Error("요약할 내용이 없어요.");
    const started=Number(data.startedAt);
    if (!Number.isFinite(started) || started<=0 || !Number.isFinite(new Date(started).getTime())) throw new Error("세션 시작 시각을 확인할 수 없어요.");
    const stamp={session:id,at:started};
    const info=this.store.saveMeta[data.world];
    const games=info.game==="general" && Array.isArray(data.games) ? data.games.map(String) : [], films=Array.isArray(data.films) ? data.films.map(String) : [];
    // an older session did not write down its game; the one of now is only a good guess while the save never changed games
    const config={userName:this.cfg.userName,language:this.cfg.language,mode:info.game,watchTitle:info.watch?.past?.length?"":info.watch?.game,games,films,pzVoice:info.pzVoice,simsEdition:info.sims?.edition,locals:Object.keys(info.sims?.edition===4 && info.sims.neighbors || {}).map(k=>this.store.characters.find(c=>c.id===k)?.name).filter(Boolean)};
    if (this.cfg.world!==data.world && info.persona) Object.assign(config,info.persona);
    // v0.90.0: the player types Korean while the notes are written in another language -> scenes get Korean search words
    if (!/한국|korean/i.test(config.language || "한국어") && transcript.some(e=>e.kind==="user" && /[가-힣]/.test(e.text))) config.typed="Korean";
    const names=this.store.characters.filter(c=>(info.cast?.[c.id] ?? c.enabled)!==false).map(c=>c.name);
    const opts={...this.limits(),temperature:0.4,maxTokens:Number(this.cfg.director.summaryMaxTokens)||3000,json:true};
    const parts=chunks(transcriptText(transcript,config.userName || "Player",formatEntry),18000);
    const mem=this.store.memory(data.world), notesBefore=this.store.worlds[data.world] || "";
    const before=structuredClone(mem.core), version=job.edits ?? mem.edits;
    const past=compareSessions(stamp,latestSession(mem))<0;
    const promptCore=past?{}:{...before,promises:promiseSlots(mem,stamp).shown};
    // Don't leak the future into a backfilled session.
    const older=past ? mem.scenes.filter(s=>s.kind==="session" && compareSessions(s,stamp)<0 && s.notes).at(-1) : null;
    const scenes=[], partSummaries=[];
    const ask=async(messages,part=0)=>{
      const r=await this.chatSlot("summary",messages,opts);
      this.count(r,"summary",id);
      const value=extractJson(r.text), field=part?"summary":"digest";
      if (typeof value?.[field]!=="string" || !value[field].trim() ||
          (value.scenes!==undefined && (!Array.isArray(value.scenes) || value.scenes.some(s=>typeof s?.what!=="string" || !s.what.trim()))))
        throw new Error((part?part+"번째 구간 ":"")+"요약 응답이 불완전해 기존 기억을 유지했어요.");
      return value;
    };
    if (parts.length>1) for (let i=0;i<parts.length;i++) {
      const j=await ask(buildScenePrompt(parts[i],config,names,i+1,parts.length),i+1);
      scenes.push(...cleanScenes(j.scenes,names)); partSummaries.push(j.summary.trim());
    }
    const olderAsk=past || this.cfg.director.markPast===false ? [] : olderScenes(mem,id,parts.length>1?partSummaries.join("\n"):parts[0]);
    const json=await ask(buildMemoryPrompt({text:parts.length>1?"":parts[0],partSummaries,config,older:olderAsk,
      notes:past ? older?.notes || "" : notesBefore,core:promptCore,names}));
    if (parts.length===1) scenes.push(...cleanScenes(json.scenes,names));
    const calls=parts.length===1?1:parts.length+1;
    const meta=this.store.read("sessions/"+id+".json",null);
    if (!meta || !owns(meta)) {
      this.log("hub",`session memory of ${id}: ${meta?"the save":"the session"} was deleted meanwhile -> nothing written`);
      return {digest:"",worldMemory:"",world:data.world,scenes:0,calls,dropped:true};
    }
    const live=meta.world, current=this.store.memory(live);
    const historical=compareSessions(stamp,latestSession(current))<0;
    const digest=labelled(json.digest.trim(),games);
    realQuotes(scenes,transcript,config.userName || "Player");
    for (const s of scenes) { const g=games.length===1 ? games[0] : games.includes(s.game) ? s.game : ""; if (g) s.game=g; else if (games.length) delete s.game; }
    const notes=typeof json.worldMemory==="string" ? json.worldMemory.trim() :
      Array.isArray(json.worldMemory) && json.worldMemory.every(v=>typeof v==="string") ? json.worldMemory.join("\n").trim() : "";
    const manual=current.edits!==version;
    const same=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
    const allowPromises=!manual && same(before.promises,current.core.promises);
    // notes that only went into the cards meanwhile (refreshArcs) are no edit
    const allowRelations=!manual && Object.entries(current.core.relations).every(([k,v])=>before.relations[k]===v);
    const writeNotes=!!notes && !historical && !manual && notesBefore===(this.store.worlds[live]||"");
    const dim=transcript.find(e=>e.pos?.dim)?.pos.dim || "";
    // An omitted/empty list on a rerun must not wipe all searchable detail.
    if (!scenes.length) scenes.push(...current.scenes.filter(s=>s.session===id && s.kind!=="session"));
    const next=normalizeMemory(current);
    next.promiseHistory=[...next.promiseHistory];
    applyDigest(next,{sessionId:id,day:dayOf(started),at:started,dim,scenes,digest,notes,
      relations:allowRelations?json.relations:null,promises:allowPromises?json.promises:null,
      promiseChanges:allowPromises?json.promiseChanges:null,outdated:olderAsk.length?outdatedOf(json.outdated,olderAsk):null},newId);
    const sceneCount=next.scenes.filter(s=>s.session===id && s.kind!=="session").length;
    // Prepare the three files before publishing. Store.write uses a temporary file plus atomic rename.
    const oldNotes=this.store.worlds[live];
    try {
      this.store.write("sessions/"+id+".json",{...meta,saveId:this.store.saveMeta[live].saveId,digest,digestEdited:undefined,digestLong:undefined,scenes:sceneCount});
      this.store.memoryByWorld[live]=next;
      this.store.saveMemory();
      if (writeNotes) { this.store.worlds[live]=notes; this.store.saveWorlds(); }
    } catch (err) {
      this.store.memoryByWorld[live]=current;
      if (oldNotes===undefined) delete this.store.worlds[live]; else this.store.worlds[live]=oldNotes;
      try { this.store.write("sessions/"+id+".json",meta); this.store.saveMemory(); } catch (rollback) { this.log("hub","memory rollback: "+rollback.message); }
      throw err;
    }
    if (this.session?.id===id) { this.session.digest=digest; this.session.scenes=sceneCount; }
    this.emit("memory",{world:live,id});
    return {digest,worldMemory:this.store.worlds[live]||"",historical,world:live,scenes:sceneCount,calls,writeNotes};
  }

  /** A session summary put right by hand: the session file and the memory the companions search get the same words. */
  editDigest(id,{world,text,was},extra={}) {
    const data=/^[\w-]{1,40}$/.test(id) ? this.store.read("sessions/"+id+".json",null) : null;
    if (!data) throw new Error("세션을 찾지 못했어요.");
    if (world!==this.cfg.world || data.world!==world || !this.store.ownsSession(data)) return null;
    const flat=t=>String(t || "").replace(/\r\n/g,"\n").trim(), digest=flat(text).slice(0,6000);
    if (!digest) throw new Error("요약 내용을 적어 주세요.");
    if (this.session?.id===id) throw new Error("지금 하는 세션의 요약은 세션이 끝난 뒤에 고칠 수 있어요.");
    const key=this.store.saveMeta[world].saveId || world;
    if ([...(this.digestQueues?.get(key)?.jobs.keys() || [])].some(k=>k.startsWith(id+"/"))) throw new Error("이 세션을 요약하는 중이에요. 끝난 뒤에 고쳐 주세요.");
    if (!data.digest || flat(data.digest)!==flat(was)) return null;
    const before=this.store.memory(world), next=normalizeMemory(structuredClone(before));
    editSessionScene(next,{session:id,at:Number(data.startedAt),text:digest});
    next.edits=(next.edits||0)+1;
    try {
      this.store.write("sessions/"+id+".json",{...data,digest,digestEdited:true,...extra});
      this.store.memoryByWorld[world]=next;
      this.store.saveMemory();
    } catch (err) {
      this.store.memoryByWorld[world]=before;
      try { this.store.write("sessions/"+id+".json",data); this.store.saveMemory(); } catch (e) { this.log("hub","summary rollback: "+e.message); }
      throw err;
    }
    this.emit("memory",{world,id});
    return {id,digest};
  }

  /** v0.108.1: what the prompt's memory part is made of, for the prompt page. Each imported memory by itself, also one that stays out. */
  memoryParts(characters = this.directedCharacters()) {
    const names = characters.map((c) => c.name), low = names.map((n) => n.toLowerCase());
    return { world: this.store.worldMemory(), core: coreLines(this.store.memory(), names, this.cfg.userName || "the player").join("\n"),
      outside: entriesOf(this.store).map((x) => ({ title: x.title, source: x.source, who: x.who, text: gistOf(x)?.text || x.text, brief: Boolean(gistOf(x)), state: x.on === false ? "off" : !x.who.length || !low.length || x.who.some((w) => low.includes(w.toLowerCase())) ? "in" : "away" })) };
  }

  /** Relationship cards and promises as prompt lines (stable text). */
  coreText(names) {
    return [...coreLines(this.store.memory(), names, this.cfg.userName || "the player"), ...outsideLines(entriesOf(this.store), names, this.cfg.userName)].join("\n");
  }


}
