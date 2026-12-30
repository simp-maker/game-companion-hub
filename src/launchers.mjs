// v0.56.0: Minecraft game folders from every common launcher, what version each one runs, and whether the hub's
// mods fit. Only file names and small metadata files are read (no game needed; nothing is written).
//
// A "game folder" is the folder that holds mods/, logs/ and kubejs/ (CurseForge: the instance folder;
// Prism / MultiMC: <instance>/.minecraft or <instance>/minecraft; vanilla: %APPDATA%\.minecraft or a profile's own game dir).
import fs from "node:fs";
import path from "node:path";

export const LAUNCHERS = {
  curseforge: "CurseForge", vanilla: "기본 런처", prism: "Prism", modrinth: "Modrinth", atlauncher: "ATLauncher",
  gdlauncher: "GDLauncher", custom: "직접 추가",
};

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const subdirs = (p) => { try { return fs.readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; } };
const readHead = (f, n = 1 << 16) => {
  try { const fd = fs.openSync(f, "r"); const b = Buffer.alloc(n); const k = fs.readSync(fd, b, 0, n, 0); fs.closeSync(fd); return b.subarray(0, k).toString("utf8"); } catch { return ""; }
};
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const innerGame = (home) => [".minecraft", "minecraft"].map((x) => path.join(home, x)).find(isDir) || "";

/** A folder the user typed: a game folder, an instance folder (…/.minecraft inside) or a latest.log file. */
export function normalizeGameDir(raw) {
  let d = String(raw || "").trim().replace(/^"(.*)"$/, "$1");
  if (!d) return { dir: "", home: "" };
  if (/latest\.log$/i.test(d)) d = path.dirname(path.dirname(d));
  if (path.basename(d).toLowerCase() === "mods") d = path.dirname(d);
  const inner = innerGame(d);
  return inner && !isDir(path.join(d, "mods")) ? { dir: inner, home: d } : { dir: d, home: d };
}

/**
 * Every game folder the hub can find: [{ launcher, name, dir, home }]. `name` is unique; CurseForge instances keep their
 * plain folder name (as before v0.56). `home` is the launcher's instance folder (where its metadata lives).
 */
export function gameDirs(instancesRoot, extra = [], env = process.env) {
  const out = [], seen = new Set(), names = new Set();
  const add = (launcher, name, dir, home = dir) => {
    if (!dir) return;
    const key = path.resolve(dir).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    let n = name, i = 2;
    while (names.has(n)) n = `${name} (${i++})`;
    names.add(n);
    out.push({ launcher, name: n, dir, home });
  };
  if (instancesRoot) for (const n of subdirs(instancesRoot)) add("curseforge", n, path.join(instancesRoot, n));
  const appdata = env.APPDATA || "";
  if (appdata) {
    const mc = path.join(appdata, ".minecraft");
    if (isDir(mc)) add("vanilla", "기본 런처 (.minecraft)", mc);
    const profiles = readJson(path.join(mc, "launcher_profiles.json"))?.profiles || {};
    for (const p of Object.values(profiles)) if (p?.gameDir && isDir(p.gameDir)) add("vanilla", `기본 런처 · ${p.name || path.basename(p.gameDir)}`, p.gameDir);
    for (const base of [path.join(appdata, "PrismLauncher", "instances"), path.join(appdata, "PolyMC", "instances")]) {
      for (const n of subdirs(base)) { const home = path.join(base, n), g = innerGame(home); if (g) add("prism", `Prism · ${n}`, g, home); }
    }
    for (const base of [path.join(appdata, "ModrinthApp", "profiles"), path.join(appdata, "com.modrinth.theseus", "profiles")]) {
      for (const n of subdirs(base)) add("modrinth", `Modrinth · ${n}`, path.join(base, n));
    }
    const atl = path.join(appdata, "ATLauncher", "instances");
    for (const n of subdirs(atl)) add("atlauncher", `ATLauncher · ${n}`, path.join(atl, n));
    const gdl = path.join(appdata, "gdlauncher_next", "instances");
    for (const n of subdirs(gdl)) add("gdlauncher", `GDLauncher · ${n}`, path.join(gdl, n));
    const carbon = path.join(appdata, "gdlauncher_carbon", "data", "instances");
    for (const n of subdirs(carbon)) { const g = path.join(carbon, n, "instance"); if (isDir(g)) add("gdlauncher", `GDLauncher · ${n}`, g, path.join(carbon, n)); }
  }
  for (const raw of Array.isArray(extra) ? extra : []) {
    const { dir, home } = normalizeGameDir(raw);
    if (dir) add("custom", `${path.basename(home) || home} (직접 추가)`, dir, home);
  }
  return out;
}

// ---------- versions ----------
const LOADER_UID = { "net.minecraftforge": "forge", "net.neoforged": "neoforge", "net.fabricmc.fabric-loader": "fabric", "org.quiltmc.quilt-loader": "quilt" };

/** Minecraft + mod loader versions from a launch log head (Forge / NeoForge / Fabric / Quilt write them on the first lines). */
export function versionsFromLog(head) {
  const v = { mc: "", loader: "", loaderVersion: "" };
  let m;
  if ((m = /--fml\.mcVersion,\s*([\d.]+)/.exec(head))) v.mc = m[1];
  if ((m = /--fml\.neoForgeVersion,\s*([\w.-]+)/.exec(head))) { v.loader = "neoforge"; v.loaderVersion = m[1]; }
  else if ((m = /--fml\.forgeVersion,\s*([\w.-]+)/.exec(head))) { v.loader = /--fml\.forgeGroup,\s*net\.neoforged/.test(head) ? "neoforge" : "forge"; v.loaderVersion = m[1]; }
  if ((m = /Loading Minecraft ([\d.]+) with (Fabric|Quilt) Loader ([\w.+-]+)/.exec(head))) { v.mc = v.mc || m[1]; v.loader = m[2].toLowerCase(); v.loaderVersion = m[3]; }
  if (!v.mc && (m = /--version,\s*(1\.\d+(?:\.\d+)?)/.exec(head))) v.mc = m[1];
  if (!v.mc && (m = /Minecraft Version: (1\.\d+(?:\.\d+)?)/.exec(head))) v.mc = m[1];
  return v;
}

/** "1.20.1-forge-47.2.0" / "forge-47.2.0" / "1.20.1-47.2.0" style ids. */
function fromId(id, v) {
  const s = String(id || "");
  let m;
  if (!v.mc && (m = /^(1\.\d+(?:\.\d+)?)/.exec(s))) v.mc = m[1];
  if (!v.loader && (m = /(neoforge|forge|fabric-loader|fabric|quilt-loader|quilt)[-_ ]?(?:1\.\d+(?:\.\d+)?-)?([\d][\w.+-]*)/i.exec(s))) {
    v.loader = m[1].toLowerCase().replace("-loader", ""); v.loaderVersion = m[2].replace(/-1\.\d+(?:\.\d+)?$/, "");
  }
}

/** What a launcher's own metadata says (the setting, even before the first start). */
export function versionsFromMeta(g) {
  const v = { mc: "", loader: "", loaderVersion: "" };
  const cf = readJson(path.join(g.home, "minecraftinstance.json"));
  if (cf) {
    v.mc = String(cf.gameVersion || cf.baseModLoader?.minecraftVersion || "");
    fromId(cf.baseModLoader?.name, v);
    if (!v.loaderVersion && cf.baseModLoader?.forgeVersion) { v.loader = v.loader || "forge"; v.loaderVersion = String(cf.baseModLoader.forgeVersion); }
  }
  const mmc = readJson(path.join(g.home, "mmc-pack.json"));
  if (mmc && Array.isArray(mmc.components)) {
    for (const c of mmc.components) {
      if (c.uid === "net.minecraft") v.mc = v.mc || String(c.version || c.cachedVersion || "");
      else if (LOADER_UID[c.uid] && !v.loader) { v.loader = LOADER_UID[c.uid]; v.loaderVersion = String(c.version || c.cachedVersion || ""); }
    }
  }
  const mr = readJson(path.join(g.home, "profile.json"));
  if (mr?.metadata) {
    v.mc = v.mc || String(mr.metadata.game_version || "");
    if (!v.loader && mr.metadata.loader && mr.metadata.loader !== "vanilla") { const ld = String(mr.metadata.loader).toLowerCase(); fromId(`${ld}-${mr.metadata.loader_version?.id || ""}`, v); v.loader = ld; }
  }
  const atl = readJson(path.join(g.home, "instance.json"));
  if (atl) {
    const lv = atl.launcher?.loaderVersion;
    v.mc = v.mc || String(atl.id && /^1\.\d/.test(atl.id) ? atl.id : atl.minecraft || "").replace(/^(1\.\d+(?:\.\d+)?).*/, "$1");
    if (!v.loader && lv?.type) { v.loader = String(lv.type).toLowerCase(); v.loaderVersion = String(lv.version || ""); }
  }
  const gdl = readJson(path.join(g.home, "config.json"));
  if (gdl?.loader) { v.mc = v.mc || String(gdl.loader.mcVersion || ""); if (!v.loader && gdl.loader.loaderType) { v.loader = String(gdl.loader.loaderType).toLowerCase(); v.loaderVersion = String(gdl.loader.loaderVersion || "").replace(/^1\.\d+(?:\.\d+)?-/, ""); } }
  return v;
}

const MOD_RE = {
  kubejs: /^kubejs-(?:forge|neoforge|fabric)-(\d[\w.+-]*?)\.jar$/i,
  rhino: /^rhino-(?:forge|neoforge|fabric)-(\d[\w.+-]*?)\.jar$/i,
  architectury: /^architectury-(\d[\w.+]*?)(?:-(?:forge|neoforge|fabric))?\.jar$/i,
  p2n: /^player2npc-.*?-(\d+(?:\.\d+)+)\.jar$/i,
  pe: /^playerengine-.*?-(\d+(?:\.\d+)+)\.jar$/i,
};
/** Versions of the mods the hub cares about, from jar names in mods/ ("" = not there). */
export function modVersions(dir) {
  const out = { modsFound: false, count: 0, kubejs: "", rhino: "", architectury: "", p2n: "", pe: "", hints: "" };
  let files = [];
  try { files = fs.readdirSync(path.join(dir, "mods")).filter((f) => /\.jar$/i.test(f)); out.modsFound = true; } catch { return out; }
  out.count = files.length;
  for (const f of files) for (const [k, re] of Object.entries(MOD_RE)) { const m = re.exec(f); if (m && !out[k]) out[k] = m[1]; }
  // a loader hint from the jar names when nothing else says it (e.g. "-fabric.jar" everywhere)
  const fab = files.filter((f) => /fabric/i.test(f)).length, frg = files.filter((f) => /forge/i.test(f)).length;
  if (fab > frg && fab >= 3) out.hints = "fabric"; else if (frg >= 3) out.hints = "forge";
  return out;
}

// ---------- compatibility ----------
// What the hub was built and tested with. "need": base = the hub works at all · chat = the game chat link ·
// body = companions with a body in the game.
export const REQUIRED = {
  mc: "1.20.1", forge: "47.x", kubejs: "2001.6.x", pe: "1.4.0",
};

/** One game folder: versions and a checklist [{ key, label, need, state: ok|warn|bad|unknown, text }]. */
export function gameInfo(g, { script } = {}) {
  const meta = versionsFromMeta(g);
  const log = versionsFromLog(readHead(path.join(g.dir, "logs", "latest.log"), 1 << 18));
  const mods = modVersions(g.dir);
  const v = { mc: meta.mc || log.mc, loader: meta.loader || log.loader || "", loaderVersion: meta.loaderVersion || log.loaderVersion || "" };
  if (!v.loader && mods.hints) v.loader = mods.hints;
  let lastPlayed = 0;
  try { lastPlayed = fs.statSync(path.join(g.dir, "logs", "latest.log")).mtimeMs; } catch {}
  const checks = [];
  const add = (key, label, need, state, text) => checks.push({ key, label, need, state, text });
  add("mc", "마인크래프트 1.20.1", "base",
    !v.mc ? "unknown" : v.mc === "1.20.1" ? "ok" : "bad",
    !v.mc ? "버전을 못 읽었어요 · 게임을 한 번 켜면 알 수 있어요" : v.mc === "1.20.1" ? "1.20.1" : `${v.mc} · 동료 모드와 스크립트는 1.20.1용이에요`);
  const lv = v.loaderVersion ? ` ${v.loaderVersion}` : "";
  add("loader", "Forge 47.x", "base",
    !v.loader ? "unknown" : v.loader === "forge" ? (/^47\./.test(v.loaderVersion) || !v.loaderVersion ? "ok" : "warn") : v.loader === "neoforge" ? "warn" : "bad",
    !v.loader ? "모드 로더를 못 읽었어요" : v.loader === "forge" ? `Forge${lv}${/^47\./.test(v.loaderVersion) || !v.loaderVersion ? "" : " · 1.20.1은 47.x여야 해요"}` :
      v.loader === "neoforge" ? `NeoForge${lv} · 1.20.1 NeoForge(47.1)는 대부분 Forge 모드가 돌지만 확인은 안 했어요` : `${v.loader[0].toUpperCase()}${v.loader.slice(1)}${lv} · 동료 모드 · 허브 스크립트가 Forge용이라 안 맞아요`);
  add("kubejs", "KubeJS 2001.6.x", "chat",
    !mods.modsFound ? "unknown" : !mods.kubejs ? "bad" : /^2001\./.test(mods.kubejs) ? "ok" : "warn",
    !mods.modsFound ? "mods 폴더가 없어요" : !mods.kubejs ? "없음 · 게임 채팅에 대답 띄우기 · 동료 조종에 필요해요 (없으면 허브 화면 · 음성으로만)" : /^2001\./.test(mods.kubejs) ? mods.kubejs : `${mods.kubejs} · 1.20.1용은 2001.x예요`);
  add("rhino", "Rhino", "chat", !mods.modsFound ? "unknown" : mods.rhino ? "ok" : "bad", mods.rhino || "없음 · KubeJS가 쓰는 모드예요 (같이 넣어 주세요)");
  add("architectury", "Architectury API", "chat", !mods.modsFound ? "unknown" : mods.architectury ? "ok" : "bad", mods.architectury || "없음 · KubeJS · Player2NPC가 쓰는 모드예요");
  add("p2n", "Player2NPC", "body", !mods.modsFound ? "unknown" : mods.p2n ? "ok" : "warn", mods.p2n || "없음 · 없으면 캐릭터가 몸 없이 목소리로만 함께해요");
  add("pe", "PlayerEngine 1.4.0", "body", !mods.modsFound ? "unknown" : !mods.pe ? "warn" : mods.pe === REQUIRED.pe ? "ok" : "warn",
    !mods.pe ? "없음 · Player2NPC와 같이 넣어야 몸이 움직여요" : mods.pe === REQUIRED.pe ? mods.pe : `${mods.pe} · 허브는 1.4.0에 맞춰 만들었어요 (다른 버전은 명령이 안 먹을 수 있어요)`);
  if (script) {
    add("script", "허브 스크립트", "chat",
      !script.hasKubeJS ? "unknown" : !script.installed ? "warn" : !script.current ? "warn" : "ok",
      !script.hasKubeJS ? "KubeJS를 넣으면 설치할 수 있어요" : !script.installed ? "아직 안 넣었어요" : !script.current ? "예전 버전 · 업데이트가 필요해요" : "최신");
  }
  const bad = checks.some((c) => c.state === "bad" && c.need === "base");
  const level = bad ? "bad" : checks.some((c) => c.state === "bad" || c.state === "warn") ? "warn" : checks.some((c) => c.state === "unknown") ? "unknown" : "ok";
  return { launcher: g.launcher, launcherName: LAUNCHERS[g.launcher] || g.launcher, name: g.name, dir: g.dir, home: g.home, ...v, mods, lastPlayed, checks, level };
}
