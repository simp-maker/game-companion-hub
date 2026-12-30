// Minecraft adapter, level "log": follows the game's own logs/latest.log.
// Needs no mod, so it works with any version and any modpack. It only reads the file.
import fs from "node:fs";
import path from "node:path";
import { gameDirs } from "./launchers.mjs";

const utf8 = new TextDecoder("utf-8", { fatal: true });
const cp949 = new TextDecoder("euc-kr");

/** v0.45.2: game log lines passed to onRaw (the engine's guards). */
export const RAW_RE = /Command feedback|queue for UUID=|CHAIN-CHANGE controller=|EllieGPS Breakdown|CRAFT-RESOLVER-DIAG\]\]\s+(?:resolveBudget|held (?:logs|planks):|external#|COLLECT stall:)|Dismissed companion: |Failed to establish canonical companion|All dimensions are saved|\]: \S+ (?:left the game|lost connection)|\[StepExecution\]|\]: Named entity /;   // v0.61.6: leaving the world
/** Korean Windows writes the log in CP949 on older versions, UTF-8 on newer ones. */
export function decodeLine(buf) {
  try { return utf8.decode(buf); } catch { return cp949.decode(buf); }
}

const CHAT_RE = /^\[(\d\d:\d\d:\d\d)\] \[[^\]]*\]: (?:\[System\] )?\[CHAT\] (.*)$/;
const ADV_RE = /(has made the advancement|has reached the goal|has completed the challenge|발전 과제를 달성|목표를 달성|도전을 완료|도전 과제를 완료)/;
const JOIN_RE = /(joined the game|left the game|게임에 참가|게임에 참여|게임을 떠났|게임에서 나갔)/;
const DEATH_RE = /(was slain|was shot|was killed|was blown up|was fireballed|was pummeled|was impaled|was squashed|was skewered|was stung|was pricked|was roasted|was struck|was frozen|was obliterated|was poked|drowned|died|blew up|burned to death|burnt to a crisp|went up in flames|hit the ground|fell (from|off|out|into|too|while)|tried to swim in lava|starved|suffocated|withered away|froze to death|experienced kinetic energy|walked into|discovered the floor was lava|didn't want to live|left the confines|사망|죽었|죽임|살해|떨어졌|떨어져|익사|불타|불에 타|타 죽|폭발|폭사|질식|굶어|얼어|찔려|짓눌|쓰러졌|당했습니다|녹아|벼락|번개)/;

const escapeRe = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const PREFIX = "(?:\\[[^\\]]{1,24}\\]\\s*)*";   // optional [rank] / [team] tags before the name
// Separators chat mods put between the name and the message. "?" is what a Korean Windows log
// writes for characters it cannot store (e.g. "»"), as in the Society Sunlit Valley pack.
const SEP = "(?:»|›|>>|>|→|\\?|\\||:|-)";

/**
 * Player chat in any common format -> { who, text, vanilla } or null.
 *   vanilla "<Name> hi", chat mods "Name » hi" / "[VIP] Name ? hi", and "Name: hi" for the known player.
 */
export function splitChat(text, playerName, names = []) {
  const vanilla = /^<([^>]{1,40})> (.+)$/.exec(text);
  if (vanilla) return { who: vanilla[1], text: vanilla[2].trim(), vanilla: true };
  if (playerName) {
    const mine = new RegExp(`^${PREFIX}${escapeRe(playerName)}\\s*${SEP}\\s*(.+)$`, "i").exec(text);
    if (mine && mine[1].trim()) return { who: playerName, text: mine[1].trim(), vanilla: false };
  }
  for (const name of names || []) {   // in-game NPC characters (any script, e.g. Korean names)
    const npc = new RegExp(`^${PREFIX}${escapeRe(name)}\\s*${SEP}\\s*(.+)$`, "i").exec(text);
    if (npc && npc[1].trim()) return { who: name, text: npc[1].trim(), vanilla: false };
  }
  // Other players: a Minecraft-style username and a chat separator (":" left out: too many system messages use it).
  const other = new RegExp(`^${PREFIX}([A-Za-z0-9_]{3,16})\\s*(?:»|›|>>|>|→|\\?|\\|)\\s+(.+)$`).exec(text);
  if (other) return { who: other[1], text: other[2].trim(), vanilla: false };
  return null;
}

/** One log line -> event or null. */
export function parseLine(line, opts = {}) {
  const m = CHAT_RE.exec(line.replace(/\r$/, ""));
  if (!m) return null;
  const text = m[2].replace(/§[0-9a-fk-or]/gi, "").trim();
  if (!text) return null;
  // The optional rank prefix in splitChat would turn "[허브] Steve: ..." into speech.
  // The relay already reports these actions through game events.
  if (/^\[(?:AI|허브)\]\s/.test(text)) return null;
  for (const skip of opts.ignore || []) if (skip && text.includes(skip)) return null;
  const base = { time: m[1], source: "minecraft" };
  const chat = splitChat(text, opts.playerName, opts.names);
  if (chat) {
    const mine = opts.playerName ? chat.who.toLowerCase() === opts.playerName.toLowerCase() : chat.vanilla;
    return { ...base, type: mine ? "chat" : "other-chat", who: chat.who, text: chat.text };
  }
  if (ADV_RE.test(text)) return { ...base, type: "advancement", text };
  if (JOIN_RE.test(text)) return { ...base, type: "join", text };
  if (DEATH_RE.test(text) && (!opts.playerName || text.toLowerCase().startsWith(opts.playerName.toLowerCase()))) return { ...base, type: "death", text };
  return { ...base, type: "other", text };
}

/** Find latest.log files in every game folder the hub knows (CurseForge, vanilla, Prism, Modrinth, ATLauncher, GDLauncher, folders added by hand). */
export function findLogs(instancesRoot, extra = []) {
  const found = [];
  for (const g of gameDirs(instancesRoot, extra)) {
    const file = path.join(g.dir, "logs", "latest.log");
    try { const st = fs.statSync(file); found.push({ label: g.name, path: file, mtimeMs: st.mtimeMs, launcher: g.launcher }); } catch {}
  }
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** Guess the player name from the start of the log ("--username, NAME" on the first line, or "Setting user: NAME"). */
export function guessPlayer(file) {
  try {
    const fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(1 << 20);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const head = buf.subarray(0, n).toString("latin1");
    const m = /--username, ([A-Za-z0-9_]{2,16})/.exec(head) || /Setting user: ([A-Za-z0-9_]{2,16})/.exec(head);
    return m ? m[1] : "";
  } catch { return ""; }
}

export class LogTail {
  /** onEvent(event), onStatus({ok, message}) */
  constructor(file, opts, onEvent, onStatus = () => {}) {
    this.file = file; this.opts = opts; this.onEvent = onEvent; this.onStatus = onStatus;
    this.offset = -1; this.rest = Buffer.alloc(0); this.timer = null; this.lastOk = null;
  }
  start(intervalMs = 700) {
    this.tick();
    this.timer = setInterval(() => this.tick(), intervalMs);
  }
  stop() { clearInterval(this.timer); this.timer = null; }
  status(ok, message) {
    if (this.lastOk === ok) return;
    this.lastOk = ok; this.onStatus({ ok, message });
  }
  tick() {
    let st;
    try { st = fs.statSync(this.file); }
    catch { this.status(false, "로그 파일을 찾지 못했어요. 마인크래프트를 한 번 실행하면 생겨요."); return; }
    this.status(true, "게임 로그를 읽는 중");
    if (this.offset < 0) { this.offset = st.size; return; }     // first look: start from "now"
    if (st.size < this.offset) { // game restarted, new log
      this.offset = 0; this.rest = Buffer.alloc(0);
      this.onReset?.();
    }
    if (st.size === this.offset) return;
    let chunk;
    try {
      const fd = fs.openSync(this.file, "r");
      chunk = Buffer.alloc(Math.min(st.size - this.offset, 1 << 20));
      const n = fs.readSync(fd, chunk, 0, chunk.length, this.offset);
      fs.closeSync(fd);
      chunk = chunk.subarray(0, n);
    } catch { return; }
    this.offset += chunk.length;
    this.onGrow?.();
    let data = Buffer.concat([this.rest, chunk]);
    let nl;
    while ((nl = data.indexOf(10)) >= 0) {
      const line = decodeLine(data.subarray(0, nl));
      const event = parseLine(line, this.opts);
      data = data.subarray(nl + 1);
      // v0.38.1: other lines the hub wants to see (the mod's command reports, which it does not always pass on).
      // v0.45.2 (12-04 22:34-22:37 lag): only "Command feedback" lines ever got here - the deaf watch's queue lines, the
      // Unstuck Chain → dryNow line and the EllieGPS / CRAFT-RESOLVER loop guard never saw a line in a real game
      if (this.onRaw && RAW_RE.test(line)) { try { this.onRaw(line); } catch (e) { console.error(e); } }
      if (event) { try { this.onEvent(event); } catch (e) { console.error(e); } }
    }
    this.rest = data.length > 65536 ? Buffer.alloc(0) : data;
  }
}
