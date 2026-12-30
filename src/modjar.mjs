import fs from "node:fs";
import path from "node:path";
import { fixWater } from "../patches/playerengine-1.4.0-water/build.mjs";
import { fixSnow } from "../patches/playerengine-1.4.0-snow/build.mjs";
import { fixFood } from "../patches/playerengine-1.4.0-food/build.mjs";
import { fixGuard } from "../patches/playerengine-1.4.0-guard/build.mjs";
const kitBuilders = new Map([["playerengine-1.4.0-water", fixWater], ["playerengine-1.4.0-snow", fixSnow], ["playerengine-1.4.0-food", fixFood], ["playerengine-1.4.0-guard", fixGuard]]);
import zlib from "node:zlib";
import crypto from "node:crypto";

const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const crc32 = (buf) => (zlib.crc32 ? zlib.crc32(buf) : crcSlow(buf)) >>> 0;
let CRC_TABLE = null;
function crcSlow(buf) {
  if (!CRC_TABLE) { CRC_TABLE = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC_TABLE[n] = c >>> 0; } }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** The entries of a zip (no zip64, no encryption): [{ name, method, crc, csize, usize, time, date, raw (compressed bytes), extAttr, verMade }]. */
export function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("zip 끝 표시를 못 찾았어요 (jar가 아니거나 깨졌어요).");
  const count = buf.readUInt16LE(eocd + 10), cdOff = buf.readUInt32LE(eocd + 16);
  const out = [];
  let p = cdOff;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("zip 목차가 깨졌어요.");
    const e = {
      verMade: buf.readUInt16LE(p + 4), flags: buf.readUInt16LE(p + 8), method: buf.readUInt16LE(p + 10), time: buf.readUInt16LE(p + 12), date: buf.readUInt16LE(p + 14),
      crc: buf.readUInt32LE(p + 16), csize: buf.readUInt32LE(p + 20), usize: buf.readUInt32LE(p + 24), extAttr: buf.readUInt32LE(p + 38),
    };
    const nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), lo = buf.readUInt32LE(p + 42);
    if (e.csize === 0xffffffff || e.usize === 0xffffffff || lo === 0xffffffff) throw new Error("zip64 jar는 다룰 수 없어요.");
    e.name = buf.toString("utf8", p + 46, p + 46 + nl);
    if (buf.readUInt32LE(lo) !== 0x04034b50) throw new Error(`zip 항목이 깨졌어요: ${e.name}`);
    const start = lo + 30 + buf.readUInt16LE(lo + 26) + buf.readUInt16LE(lo + 28);
    e.raw = buf.subarray(start, start + e.csize);
    out.push(e);
    p += 46 + nl + xl + cl;
  }
  return out;
}
/** Uncompressed bytes of one entry. */
export function entryData(e) {
  if (e.method === 0) return Buffer.from(e.raw);
  if (e.method === 8) return zlib.inflateRawSync(e.raw);
  throw new Error(`모르는 압축 방식 ${e.method}: ${e.name}`);
}
/** Replace an entry's content (deflated). */
export function setEntry(e, data) {
  e.raw = zlib.deflateRawSync(data, { level: 9 });
  e.method = 8; e.crc = crc32(data); e.csize = e.raw.length; e.usize = data.length;
}
/** Write entries as a zip (each entry's compressed bytes as they are). */
export function writeZip(entries) {
  const parts = [], central = [];
  let off = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const flags = (e.flags || 0) & ~0x0008 & 0x0800;   // no data descriptor; keep the utf-8 bit
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(e.method, 8);
    lh.writeUInt16LE(e.time || 0, 10); lh.writeUInt16LE(e.date || 0x21, 12); lh.writeUInt32LE(e.crc >>> 0, 14);
    lh.writeUInt32LE(e.csize, 18); lh.writeUInt32LE(e.usize, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    parts.push(lh, name, e.raw);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(e.verMade || 20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flags, 8); ch.writeUInt16LE(e.method, 10);
    ch.writeUInt16LE(e.time || 0, 12); ch.writeUInt16LE(e.date || 0x21, 14); ch.writeUInt32LE(e.crc >>> 0, 16); ch.writeUInt32LE(e.csize, 20); ch.writeUInt32LE(e.usize, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt16LE(0, 30); ch.writeUInt16LE(0, 32); ch.writeUInt16LE(0, 34); ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(e.extAttr || 0, 38); ch.writeUInt32LE(off, 42);
    central.push(ch, name);
    off += 30 + name.length + e.raw.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}

// ---------- the mods of an instance ----------
// v0.48.0: packs the hub has special rules for (detected from their mods; the player can switch them on / off per pack)
export const PACK_PROFILES = { sunlit: { id: "sunlit", name: "선릿밸리", detect: /^society-\d[\w.+-]*\.jar$/i, protectMobs: ["^splendid_slimes:"], treeFell: true } };   // v0.51.0 treeFell: TreeChop - the hub fells trees for the bots

export const SC_TYPE = "player2npc:aicompanion";
const scFile = (dir) => path.join(dir || "", "config", "servercore", "config.yml");
/** { found, ok } - is ServerCore there, and does it leave the companions out of its activation range? */
export function servercoreStatus(dir) {
  let text = "";
  try { text = fs.readFileSync(scFile(dir), "utf8"); } catch { return { found: false, ok: true }; }
  const {on,listed,at}=activationRange(text);
  return { found: true, ok: !on || listed, active: on, listed, fixable: on && !listed && at >= 0 };
}
// Do not read "enabled" or edit an exclusion list belonging to another feature.
function activationRange(text) {
  const section=/^activation-range:[ \t]*(?:#.*)?\r?\n(?:(?:[ \t#][^\n]*)?\r?\n|[ \t#][^\n]*$)*/m.exec(text);
  const body=section?.[0] || "";
  const on=/^[ \t]+enabled:[ \t]*true[ \t]*(?:#.*)?\r?$/m.test(body);
  const list=/^([ \t]+)excluded-entity-types:[ \t]*(?:#.*)?\r?\n((?:(?:[ \t]+-[ \t]+[^\n]*|[ \t]*#[^\n]*|[ \t]*\r?)\n|[ \t]+-[ \t]+[^\n]*$)*)/m.exec(body);
  const lines=list?.[2] || "";
  const listed=/^[ \t]+-[ \t]+['"]?player2npc:aicompanion['"]?[ \t]*(?:#.*)?\r?$/m.test(lines);
  return {on,listed,at:list ? section.index+list.index+list[0].length-lines.length : -1,
    ind:/^[ \t]+(?=- )/m.exec(lines)?.[0] || (list?.[1] || "")+"  "};
}
/** Puts the companion type on the list (a .bak-hub copy of the original is kept once). Returns true when it changed the file. */
export function servercoreFix(dir) {
  const f = scFile(dir);
  let text;
  try { text = fs.readFileSync(f, "utf8"); } catch { return false; }
  if (servercoreStatus(dir).ok) return false;
  const out = servercoreAddCompanion(text);
  if (out === text) return false;
  const bak = `${f}.bak-hub`;
  if (!fs.existsSync(bak)) fs.copyFileSync(f, bak);
  fs.writeFileSync(f, out);
  return true;
}
export function servercoreAddCompanion(text) {
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const {on,listed,at,ind}=activationRange(text);
  if (!on || listed || at<0) return text;
  return text.slice(0, at) + `${ind}- '${SC_TYPE}'${nl}` + text.slice(at);
}
const MOD_RE = { p2n: /^player2npc-.*?-(\d+(?:\.\d+)+)\.jar$/i, pe: /^playerengine-.*?-(\d+(?:\.\d+)+)\.jar$/i, kubejs: /^kubejs-.*\.jar$/i, architectury: /^architectury-.*\.jar$/i };
/** Which of the mods the hub works with are in this instance (jar file names only, no game needed). */
export function instanceMods(instanceDir) {
  const out = { dir: instanceDir || "", name: instanceDir ? path.basename(instanceDir) : "", p2n: "", pe: "", peJar: "", kubejs: false, architectury: false, modsFound: false, profile: "" };
  if (!instanceDir) return out;
  let files = [];
  try { files = fs.readdirSync(path.join(instanceDir, "mods")); out.modsFound = true; } catch { return out; }
  for (const f of files) {
    let m;
    if ((m = MOD_RE.p2n.exec(f))) out.p2n = m[1];
    else if ((m = MOD_RE.pe.exec(f))) { out.pe = m[1]; out.peJar = path.join(instanceDir, "mods", f); }
    else if (MOD_RE.kubejs.test(f)) out.kubejs = true;
    else if (MOD_RE.architectury.test(f)) out.architectury = true;
    else if (/^snowrealmagic(?:[-_.+].*)?\.jar$/i.test(f)) out.snowRealMagic = true;
    else if (/^servercore(?:[-_.+].*)?\.jar$/i.test(f)) out.servercore = true;
    for (const pr of Object.values(PACK_PROFILES)) if (pr.detect.test(f)) out.profile = pr.id;
  }
  out.bodyMod = Boolean(out.p2n && out.pe);
  return out;
}

// ---------- fix kits ----------
/** Kits in <hub>/patches: [{ id, title, about, jar (regex source of the jar file name), entries: [{ name, orig, patched }], dir }]. */
export function listKits(kitRoot) {
  const out = [];
  let dirs = [];
  try { dirs = fs.readdirSync(kitRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return out; }
  for (const d of dirs) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(kitRoot, d, "manifest.json"), "utf8"));
      if (Array.isArray(m.entries) && m.entries.length && m.jar) out.push({ ...m, id: m.id || d, dir: path.join(kitRoot, d) });
    } catch {}
  }
  return out;
}
function kitFile(kit, side, name) { return path.join(kit.dir, side, ...name.split("/")); }
/** The jar of an instance a kit is for ("" = none). */
export function kitJar(kit, instanceDir) {
  let files = [];
  try { files = fs.readdirSync(path.join(instanceDir, "mods")); } catch { return ""; }
  const re = new RegExp(kit.jar, "i");
  const f = files.find((x) => re.test(x) && /\.jar$/i.test(x));
  return f ? path.join(instanceDir, "mods", f) : "";
}
/** Where a kit stands in an instance: none (no such jar) | original | patched | other (another version / changed). */
export function kitStatus(kit, instanceDir) {
  const jar = kitJar(kit, instanceDir);
  if (!jar) return { state: "none", jar: "" };
  try { return inspectKit(kit, jar, readZip(fs.readFileSync(jar))); }
  catch (e) { return { state: "other", jar, why: e.message }; }
}
function inspectKit(kit, jar, entries) {
  let orig = 0, patched = 0;
  for (const k of kit.entries) {
    const e = entries.find((x) => x.name === k.name);
    if (!e) continue;
    const h = sha(entryData(e));
    if (h === k.orig) orig++; else if (h === k.patched) patched++;
  }
  const n = kit.entries.length;
  return { state: patched === n ? "patched" : orig === n ? "original" : "other", jar };
}
// All current kits target the same PlayerEngine jar. Keep only status strings between
// menu polls. applyKit still verifies the actual bytes immediately before writing.
export function createPatchCheck() {
  const cache = new Map();
  return (dir, mods, kits) => {
    const jar = mods.peJar, matching = jar ? kits.filter(k => new RegExp(k.jar, "i").test(path.basename(jar))) : [];
    let states = {};
    if (matching.length) {
      try {
        const stat = fs.statSync(jar);
        const stamp = JSON.stringify([stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs, matching.map(k => [k.id, k.entries])]);
        const saved = cache.get(jar);
        if (saved?.stamp === stamp) states = saved.states;
        else {
          const entries = readZip(fs.readFileSync(jar));
          states = Object.fromEntries(matching.map(k => [k.id, inspectKit(k, jar, entries).state]));
          cache.set(jar, { stamp, states });
        }
      } catch { states = Object.fromEntries(matching.map(k => [k.id, "other"])); }
    }
    const servercore = servercoreStatus(dir), recommended = [], optional = [];
    if (mods.snowRealMagic && states["playerengine-1.4.0-snow"] === "original") recommended.push("playerengine-1.4.0-snow");
    if (states["playerengine-1.4.0-water"] === "original") recommended.push("playerengine-1.4.0-water");
    if (states["playerengine-1.4.0-food"] === "original") recommended.push("playerengine-1.4.0-food");
    if (states["playerengine-1.4.0-guard"] === "original") recommended.push("playerengine-1.4.0-guard");
    if (mods.bodyMod && mods.servercore && !servercore.ok && servercore.fixable) recommended.push("servercore");
    if (states["playerengine-1.4.0-bobber"] === "original") optional.push("playerengine-1.4.0-bobber");
    const statuses = Object.fromEntries(kits.map(k => [k.id, states[k.id] || "none"]));
    return { kits: statuses, servercore, recommended, optional };
  };
}
/** A game is running in this instance (its log or the game script's state file changed in the last 25 s). */
export function gameRunningIn(instanceDir) {
  const fresh = (f) => { try { return Date.now() - fs.statSync(f).mtimeMs < 25_000; } catch { return false; } };
  return fresh(path.join(instanceDir, "logs", "latest.log")) || fresh(path.join(instanceDir, "kubejs", "companion_hub_state.json"));
}
/**
 * Put a kit's fix into the instance's jar (apply) or take it out (revert). The game must be closed (Windows locks the
 * jar while it runs). A copy of the jar as it was is kept once beside it (<jar>.bak-hub-<date>; Forge only loads *.jar).
 */
export function applyKit(kit, instanceDir, { revert = false, force = false } = {}) {
  const st = kitStatus(kit, instanceDir);
  if (st.state === "none") throw new Error("이 게임에는 이 수정이 고칠 모드 파일이 없어요.");
  if (st.state === "other") throw new Error("모드 버전이 달라서(또는 이미 다르게 바뀌어서) 이 수정을 넣을 수 없어요.");
  if (st.state === (revert ? "original" : "patched")) return { ...st, changed: false };
  if (!force && gameRunningIn(instanceDir)) throw new Error("게임이 켜져 있어요. 마인크래프트를 끈 다음 눌러 주세요 (켜져 있으면 파일이 잠겨 있어요).");
  const buf = fs.readFileSync(st.jar);
  const entries = readZip(buf);
  for (const k of kit.entries) {
    const e = entries.find((x) => x.name === k.name);
    if (!revert) {   // made here from the user's own jar; the original stays beside it, for taking the fix out again
      const orig = entryData(e);
      const build = kitBuilders.get(kit.id);
      if (!build) throw new Error("지원하지 않는 패치예요.");
      for (const [side, data] of [["orig", orig], ["patched", build(orig)]]) { const f = kitFile(kit, side, k.name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); }
    }
    const data = revert ? originalClass(kit, st.jar, k) : fs.readFileSync(kitFile(kit, "patched", k.name));
    if (sha(data) !== (revert ? k.orig : k.patched)) throw new Error(`수정 파일이 깨졌어요: ${k.name}`);
    setEntry(e, data);
  }
  const out = writeZip(entries);
  // the result must read back with the wanted bytes before it replaces the jar
  const back = readZip(out);
  for (const k of kit.entries) { const e = back.find((x) => x.name === k.name); if (!e || sha(entryData(e)) !== (revert ? k.orig : k.patched)) throw new Error("만든 jar를 다시 읽어 보니 맞지 않아요 - 원래 파일은 그대로 뒀어요."); }
  const dir = path.dirname(st.jar);
  const hasBak = fs.readdirSync(dir).some((f) => f.startsWith(path.basename(st.jar) + ".bak"));
  const d = new Date(), stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  if (!hasBak) fs.copyFileSync(st.jar, `${st.jar}.bak-hub-${stamp}`);
  const tmp = `${st.jar}.hub-tmp`;
  fs.writeFileSync(tmp, out);
  try { fs.renameSync(tmp, st.jar); }
  catch (e) { try { fs.rmSync(tmp, { force: true }); } catch {} throw new Error(`jar를 바꾸지 못했어요 (${e.code || e.message}) - 게임이 켜져 있으면 끄고 다시 눌러 주세요.`); }
  return { ...kitStatus(kit, instanceDir), changed: true };
}
/** Build a kit from an original jar and a fixed jar of the same mod (used once to make the kit files). */
export function makeKit(origJar, fixedJar, outDir, manifest) {
  const a = readZip(fs.readFileSync(origJar)), b = readZip(fs.readFileSync(fixedJar));
  const entries = [];
  for (const e of b) {
    const o = a.find((x) => x.name === e.name);
    if (!o) continue;
    const od = entryData(o), pd = entryData(e);
    if (sha(od) === sha(pd)) continue;
    for (const [side, data] of [["orig", od], ["patched", pd]]) { const f = path.join(outDir, side, ...e.name.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); }
    entries.push({ name: e.name, orig: sha(od), patched: sha(pd) });
  }
  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify({ ...manifest, entries }, null, 2));
  return entries;
}

function originalClass(kit, jar, k) {
  try {
    const saved = fs.readFileSync(kitFile(kit, "orig", k.name));
    if (sha(saved) === k.orig) return saved;
  } catch {}
  const dir = path.dirname(jar);
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!f.isFile() || !f.name.startsWith(path.basename(jar) + ".bak")) continue;
    try {
      const e = readZip(fs.readFileSync(path.join(dir, f.name))).find(x => x.name === k.name);
      if (e) {
        const data = entryData(e);
        if (sha(data) === k.orig) return data;
      }
    } catch {} // a different or incomplete backup
  }
  throw new Error("원본을 확인할 수 없어 모드를 그대로 뒀어요. 처음 수정을 넣은 허브에서 빼거나, 게임을 끄고 PlayerEngine 1.4.0 원본을 다시 설치해 주세요.");
}
