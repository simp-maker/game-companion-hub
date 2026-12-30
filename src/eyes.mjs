import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { findPreset } from "./watch-presets.mjs";
import { simsFolder, registry } from "./simslink.mjs";
import { sims4Folder } from "./sims4link.mjs";
import { shotForModel, pngComplete } from "./png.mjs";

const SIDE = 1920, MAX = 1_700_000, GAP = 15_000;
const LOOK = [/(이거|저거|요거|이것|저것|그거|여기|저기|이쪽|저쪽|얘|쟤|이 ?심|저 ?심|이 ?화면|내 ?화면)\s*(좀|도|한 ?번)?\s*(봐(?!도|야|서)|보라|볼래)/, /봐 ?봐|봐바|보여 ?줄게|이게 뭐|저게 뭐|얘 뭐/,
  /\b(?:look at (?:this|that|it|him|her|them)|look here|check (?:this|that|it) out|see this|what(?:['’]?s| is) (?:this|that))\b/i];
/** The player wants the friends to look at the game now. */
export const asksToLook = (text) => {
  const s = String(text || "");
  return !/보지\s*마|봐\s*봤|(?:don't|do not)\s+(?:look|check)/i.test(s) && LOOK.some((r) => r.test(s));
};

const EXES = { sims3: /^TS3(W|(EP|SP)\d+)?\.exe$/i, sims4: /^TS4(_DX9)?(_x64)?(_fpb)?\.exe$/i, zomboid: /^ProjectZomboid(64|32)?\.exe$/i, minecraft: /^javaw?\.exe$/i };
// Titles of these can hold a game's name (a wiki, a video, a chat about it) without being the game.
const NOT_GAMES = /^(brave|chrome|msedge|firefox|whale|opera|vivaldi|arc|iexplore|explorer|discord|slack|kakaotalk|telegram|steam|steamwebhelper|epicgameslauncher|riotclient.*|leagueclientux.*|battle\.net|obs(64|32)|claude|code|cursor|notepad(\+\+)?|cmd|powershell|pwsh|windowsterminal|conhost|applicationframehost|vlc|potplayer.*|spotify|wallpaper(32|64)|webwallpaper32|ui32)\.exe$/i;
const BROWSERS = /[\\/](chrome|msedge|brave)\.exe$/i;
const GAME_DIR = /[\\/](steamapps[\\/]common|epic games|riot games|xboxgames|gog galaxy[\\/]games|gog games)[\\/]/i;
const flat = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** The game's window among all windows, or null. rows: [{ id, path, title, front, min }] */
export function pickWindow(rows, { mode, edition = 3, game = "" }) {
  const all = rows.map((w) => ({ ...w, exe: String(w.path).split(/[\\/]/).pop() }));
  const best = (list) => list.find((w) => w.front) || list.find((w) => !w.min) || list[0] || null;
  if (mode === "sims") return best(all.filter((w) => EXES["sims" + edition].test(w.exe)));
  if (mode === "zomboid") return best(all.filter((w) => EXES.zomboid.test(w.exe) || /^javaw?\.exe$/i.test(w.exe) && /^Project Zomboid/i.test(w.title)));
  if (mode === "minecraft") return best(all.filter((w) => EXES.minecraft.test(w.exe) && /^Minecraft/i.test(w.title)));
  const open = all.filter((w) => w.exe && !NOT_GAMES.test(w.exe)), preset = findPreset(game);
  const names = [...new Set([game, preset?.name, ...(preset?.also || [])].map(flat).filter(Boolean))];
  const named = open.filter((w) => { const t = flat(w.title), x = flat(w.exe.replace(/\.exe$/i, "")); return names.some((n) => n === t || n === x || n.length >= 4 && (t.startsWith(n) || x.startsWith(n) || GAME_DIR.test(w.path) && t.includes(n))); });
  if (named.length) return best(named);
  // Another name than expected: the one game that is open. Two of them, and nobody knows which.
  const games = open.filter((w) => GAME_DIR.test(w.path));
  return new Set(games.map((w) => w.path)).size === 1 ? best(games) : null;
}

/** The PowerShell process that sees windows. Runs only during a session. */
class Helper {
  constructor(onClip, log) { this.onClip = onClip; this.log = log; this.wait = new Map(); this.n = 0; }
  start() {
    if (this.child) return;
    const child = this.child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(path.dirname(fileURLToPath(import.meta.url)), "eyes.ps1")], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    let rest = "";
    child.stdout.setEncoding("latin1");
    child.stdout.on("data", (d) => {
      const rows = (rest + d).split(/\r?\n/); rest = rows.pop();
      for (const r of rows) {
        const [id, what, ...a] = r.split("\t");
        if (id === "0") { if (what === "clip") this.onClip(a); continue; }
        const done = this.wait.get(id); this.wait.delete(id); done?.(what === "ok" ? { data: a[0] || "" } : { error: a[0] || "unknown" });
      }
    });
    const gone = () => { if (this.child === child) this.child = null; for (const f of this.wait.values()) f({ error: "helper" }); this.wait.clear(); };
    child.on("error", (e) => { this.log("eyes helper: " + e.message); gone(); }); child.on("exit", gone); child.stdin.on("error", () => {});
    child.unref?.();
  }
  stop() { try { this.child?.stdin.end(); } catch {} this.child = null; }
  ask(...a) {
    this.start();
    const id = String(++this.n);
    return new Promise((resolve) => {
      const t = setTimeout(() => { this.wait.delete(id); resolve({ error: "slow" }); }, 12_000);
      this.wait.set(id, (r) => { clearTimeout(t); resolve(r); });
      try { this.child.stdin.write([id, ...a].join("\t") + "\n"); } catch { /* the exit handler answers */ }
    });
  }
  async windows() {
    const r = await this.ask("list");
    return r.error ? [] : Buffer.from(r.data, "base64").toString("utf8").split("\u001e").filter(Boolean).map((x) => { const [id, p, title, front, min] = x.split("\u001f"); return { id, path: p, title, front: front === "1", min: min === "1" }; });
  }
  shot(id) { return this.ask("shot", id, SIDE, MAX); }
  file(f) { return this.ask("file", Buffer.from(f, "utf8").toString("base64"), SIDE, MAX); }
}

const WHY = { none: "게임 창을 찾지 못했어요. 게임이 켜져 있는지, 고른 게임 이름이 맞는지 확인해 주세요.", minimized: "게임 창이 최소화되어 있어서 볼 수 없었어요. 테두리 없는 창 모드로 하면 허브로 넘어와도 보여요.",
  blank: "게임이 전체 화면이라 사진이 검게 나왔어요. 테두리 없는 창 모드로 바꾸거나 게임의 스크린샷 키를 눌러 주세요." };

export class Eyes {
  constructor(engine) { this.e = engine; this.on = false; this.helper = new Helper((a) => this.clip(a).catch((err) => this.e.log("hub", "eyes: " + err.message)), (t) => this.e.log("hub", t)); }
  /** Only the desktop launcher turns this on. Test hubs never look at the real screen. */
  monitor() { this.on = process.platform === "win32"; if (this.e.session) this.start(); }
  get mode() { return this.e.cfg.game.mode; }
  get wanted() { return this.on && this.mode !== "minecraft" && this.e.cfg.director.reactTo?.screenshot !== false; }   // Minecraft's F2 has its own way in
  start() {
    this.stop();
    if (!this.on) return;
    this.since = Date.now() - 50; this.dirs = null; this.pending = {}; this.tries = {}; this.lastShared = 0; this.next = null;
    if (this.mode !== "minecraft") { this.e.playerShot = null; if (this.wanted) this.helper.start(); }
    const tick = () => { if (!this.checking) { this.checking = true; this.check().catch((err) => this.e.log("hub", "eyes: " + err.message)).finally(() => { this.checking = false; }); } };
    this.timer = setInterval(tick, 1000); this.timer.unref?.();
  }
  stop() { clearInterval(this.timer); this.timer = null; this.next = null; this.helper.stop(); }

  // ---------- the player asks ----------
  async window() {
    const e = this.e;
    return pickWindow(await this.helper.windows(), { mode: this.mode, edition: this.mode === "sims" ? e.sims.edition : 3, game: this.mode === "general" ? e.watch.settings().game : "" });
  }
  /** One picture of the game window as a data URL, or null (the player is told why). */
  async shot({ quiet = false } = {}) {
    const e = this.e;
    if (!this.on || e.cfg.director.lookOnAsk === false && !quiet) return null;
    this.why = "";   // v0.127.0: the camera button of the play screen says it itself
    const w = await this.window(), r = w ? w.min ? { error: "minimized" } : await this.helper.shot(w.id) : { error: "none" };
    e.log("hub", `look at the game window: ${r.error || "ok"}${w ? " · " + w.exe : ""}`);
    if (r.error) { this.why = WHY[r.error] || "게임 화면을 찍지 못했어요. 잠시 뒤 다시 해 주세요."; if (!quiet) e.notice("warn", WHY[r.error] || "게임 화면을 찍지 못했어요. 잠시 뒤 다시 말해 주세요."); return null; }
    return "data:image/jpeg;base64," + r.data;
  }

  // ---------- the player takes a screenshot ----------
  async folders() {
    const out = [], mode = this.mode;
    if (mode === "sims") { const d = this.e.sims.edition === 4 ? await sims4Folder() : await simsFolder(); if (d) out.push(path.join(d, "Screenshots")); }
    if (mode === "zomboid") out.push(path.join(this.e.pz.root, "Screenshots"));
    const app = { zomboid: ["108600"], sims: this.e.sims.edition === 4 ? ["1222670"] : ["47890"] }[mode];
    this.steam ??= await registry("HKCU\\Software\\Valve\\Steam", "SteamPath").catch(() => "") || "";
    const ls = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
    if (this.steam) for (const u of ls(path.join(this.steam, "userdata"))) { const r = path.join(this.steam, "userdata", u, "760", "remote"); for (const id of app || ls(r)) out.push(path.join(r, id, "screenshots")); }
    return out;
  }
  async check(now = Date.now()) {
    const e = this.e, session = e.session;
    if (!session || !this.wanted) return;
    if (!this.dirs || now - this.dirsAt > 30_000) { this.dirs = await this.folders(); this.dirsAt = now; }
    let newest = null;
    for (const d of this.dirs) {
      let names = []; try { names = fs.readdirSync(d); } catch { continue; }
      for (const n of names) {
        if (!/\.(png|jpe?g)$/i.test(n) || /^companion-hub-eye/i.test(n)) continue;
        const f = path.join(d, n), st = fs.statSync(f, { throwIfNoEntry: false });
        if (st?.size && st.mtimeMs > this.since && !(st.mtimeMs <= newest?.at)) newest = { file: f, at: st.mtimeMs, size: st.size };
      }
    }
    if (newest) {
      if (this.pending.key !== newest.file + newest.size) this.pending = { key: newest.file + newest.size, n: 0 };   // still being written
      else {
        const url = await this.read(newest.file);
        if (e.session !== session) return;
        if (url || ++this.pending.n > 8) { this.since = newest.at; this.pending = {}; if (url) this.next = url; e.log("hub", `screenshot ${path.basename(newest.file)}: ${url ? "read" : "unreadable"}`); }
      }
    }
    // Several in a row: the first one at once, then the last one of the rest.
    if (this.next && now - this.lastShared >= GAP) { const url = this.next; this.next = null; this.lastShared = now; this.share(url); }
  }
  async read(file) {
    const r = await this.helper.file(file);
    if (!r.error) return "data:image/jpeg;base64," + r.data;
    try { const b = fs.readFileSync(file); return pngComplete(b) ? shotForModel(b, 1280).dataUrl : null; } catch { return null; }
  }
  /** A Windows capture. ids: the window in front when the picture arrived, and a second later (the snipping bar is gone by then). */
  async clip(ids) {
    const e = this.e, session = e.session;
    if (!session || !this.wanted || Date.now() - this.lastShared < GAP) return;
    if (e.film.on) {   // v0.121.0: a film is in the browser: its extension takes the picture, when that tab is in front
      if (!e.film.linked || !BROWSERS.test((await this.helper.windows()).find((x) => ids.includes(x.id))?.path || "")) return;
      this.lastShared = Date.now();
      return void await e.film.showNow().catch((err) => e.notice("warn", err.message));
    }
    const w = await this.window();
    if (!w || !ids.includes(w.id)) return;
    const url = await this.shot({ quiet: true });
    if (!url || e.session !== session || Date.now() - this.lastShared < GAP) return;
    this.lastShared = Date.now(); this.share(url);
  }
  share(url) {
    const e = this.e;
    e.lastAlive = Date.now();
    e.playerShot = { at: Date.now(), url, zoom: null, sent: 0 };
    if (!e.directedCharacters().length) return;
    e.image = url;
    e.pending.push(e.add({ kind: "event", type: "screenshot", text: `${e.cfg.userName || "The player"} shared a screenshot.` }));
    e.schedule(3);
  }
}
