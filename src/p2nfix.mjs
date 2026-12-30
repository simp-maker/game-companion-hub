// v0.46.4: repair Player2NPC's saved companion state.
// 2026-12-05 03:46: Steve, Noor and Sunny could not be summoned again ("… couldn't return to you", log
// "Persisted companion state was unavailable or rejected"): their per-world state file
// (<world>/player2npc/persistentdata/owners/<owner>/<characterId>/inventory.dat, plain uncompressed NBT) held
// head_yaw = NaN, and PersistentDataManager.isFullStateForIdentity / applyInventoryStateNow reject any state whose
// head_yaw is not a finite float - forever, the summon key included. Alex's / Zuri's were fine.
// The fix sets a non-finite head_yaw to 0.0 in place (same length, nothing else touched); a copy of the file is kept
// beside it once (inventory.dat.bak-nan).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const PAT = Buffer.from([0x05, 0x00, 0x08, ...Buffer.from("head_yaw", "latin1")]);

/** Every Player2NPC state file of an instance: saves/<world>/player2npc/persistentdata/owners/<owner>/<char>/inventory.dat */
export function p2nStateFiles(instanceDir) {
  const out = [];
  const saves = path.join(instanceDir || "", "saves");
  const ls = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((x) => x.isDirectory()).map((x) => x.name); } catch { return []; } };
  for (const w of ls(saves)) {
    const owners = path.join(saves, w, "player2npc", "persistentdata", "owners");
    for (const o of ls(owners)) for (const c of ls(path.join(owners, o))) {
      const f = path.join(owners, o, c, "inventory.dat");
      if (fs.existsSync(f)) out.push({ file: f, world: w, owner: o, character: c });
    }
  }
  return out;
}

/** The head_yaw float in a state file's bytes: { at, value } or null. */
export function headYaw(buf) {
  const i = buf.indexOf(PAT);
  if (i < 0 || i + PAT.length + 4 > buf.length) return null;
  return { at: i + PAT.length, value: buf.readFloatBE(i + PAT.length) };
}

/** Fix the non-finite head_yaw values; returns [{ character, file, was }] of the files changed. */
export function repairP2nStates(instanceDir, { only = null, log = () => {} } = {}) {
  const fixed = [];
  for (const s of p2nStateFiles(instanceDir)) {
    if (only && !only.includes(s.character)) continue;
    let buf;
    try { buf = fs.readFileSync(s.file); } catch { continue; }
    const hy = headYaw(buf);
    if (!hy || Number.isFinite(hy.value)) continue;
    try {
      const bak = `${s.file}.bak-nan`;
      if (!fs.existsSync(bak)) fs.writeFileSync(bak, buf);
      const out = Buffer.from(buf);
      out.writeFloatBE(0, hy.at);
      const tmp = `${s.file}.hubtmp`;
      fs.writeFileSync(tmp, out);
      fs.renameSync(tmp, s.file);
      fixed.push({ character: s.character, file: s.file, was: String(hy.value) });
      log(`Player2NPC state of ${s.character} (${s.world}): head_yaw ${hy.value} -> 0 (the mod refused to summon it)`);
    } catch (e) { log(`Player2NPC state of ${s.character}: repair failed (${e.message})`); }
  }
  return fixed;
}

/** Every head_yaw float in raw NBT bytes that is not finite -> 0; returns the count changed (buf changed in place). */
export function fixNanHeadYaws(buf) {
  let n = 0, i = 0;
  while ((i = buf.indexOf(PAT, i)) >= 0) {
    const at = i + PAT.length;
    if (at + 4 <= buf.length && !Number.isFinite(buf.readFloatBE(at))) { buf.writeFloatBE(0, at); n++; }
    i = at;
  }
  return n;
}

/**
 * 12-05 03:49: fixing inventory.dat was not enough - Player2NPC also keeps every dismissed companion's state in the
 * player's ForgeData (despawnedCompanions/<name>/head_yaw), saved in playerdata/<uuid>.dat and level.dat (Data.Player),
 * and summons from that copy. Those files are gzip NBT and are written by the game while the world is open, so this is
 * only done while the world is closed (`worldOpen` false). A copy of each file is kept once (<file>.bak-nan).
 */
export function repairP2nPlayerData(instanceDir, { log = () => {} } = {}) {
  const fixed = [];
  const saves = path.join(instanceDir || "", "saves");
  let worlds = [];
  try { worlds = fs.readdirSync(saves, { withFileTypes: true }).filter((x) => x.isDirectory()).map((x) => x.name); } catch { return fixed; }
  for (const w of worlds) {
    const files = [path.join(saves, w, "level.dat")];
    try { for (const f of fs.readdirSync(path.join(saves, w, "playerdata"))) if (/\.dat$/.test(f)) files.push(path.join(saves, w, "playerdata", f)); } catch {}
    for (const f of files) {
      let raw, nbt;
      try { raw = fs.readFileSync(f); nbt = zlib.gunzipSync(raw); } catch { continue; }
      if (nbt.indexOf(PAT) < 0) continue;
      const n = fixNanHeadYaws(nbt);
      if (!n) continue;
      try {
        if (!fs.existsSync(`${f}.bak-nan`)) fs.writeFileSync(`${f}.bak-nan`, raw);
        const tmp = `${f}.hubtmp`;
        fs.writeFileSync(tmp, zlib.gzipSync(nbt));
        fs.renameSync(tmp, f);
        fixed.push({ file: f, world: w, count: n });
        log(`Player2NPC dismissed-companion records in ${path.relative(saves, f)}: ${n} broken head_yaw -> 0`);
      } catch (e) { log(`Player2NPC records in ${f}: repair failed (${e.message})`); }
    }
  }
  return fixed;
}

/** Minimal NBT reader (big endian, Java edition): the root compound as plain objects; number arrays and longs are left out. */
export function readNbt(b) {
  let p = 0;
  const str = () => { const n = b.readUInt16BE(p); p += 2; const v = b.toString("utf8", p, p + n); p += n; return v; };
  const int = () => { const v = b.readInt32BE(p); p += 4; return v; };
  const val = (t) => {
    let r;
    switch (t) {
      case 1: return b.readInt8(p++);
      case 2: r = b.readInt16BE(p); p += 2; return r;
      case 3: return int();
      case 4: p += 8; return null;
      case 5: r = b.readFloatBE(p); p += 4; return r;
      case 6: r = b.readDoubleBE(p); p += 8; return r;
      case 7: r = int(); p += r; return null;
      case 8: return str();
      case 9: { const k = b[p++]; let n = int(); r = []; while (n-- > 0) r.push(val(k)); return r; }
      case 10: { r = {}; for (;;) { const k = b[p++]; if (!k) return r; if (k > 12) throw new Error("bad NBT"); const n = str(); r[n] = val(k); } }
      case 11: r = int(); p += 4 * r; return null;
      case 12: r = int(); p += 8 * r; return null;
      default: throw new Error("bad NBT");
    }
  };
  const t = b[p++]; str();
  return val(t);
}
/**
 * v0.94.0: companions the player sent away on purpose (not just packed because the player left): their record in the
 * player's saved data carries lifecycle_manual_summon_required. Read only. [] when it cannot be read.
 */
export function sentAwayNames(instanceDir, world) {
  if (!instanceDir || !world || path.basename(String(world)) !== String(world)) return [];
  try {
    const root = readNbt(zlib.gunzipSync(fs.readFileSync(path.join(instanceDir, "saves", world, "level.dat"))));
    const gone = root?.Data?.Player?.ForgeData?.despawnedCompanions || {};
    return Object.keys(gone).filter((n) => gone[n]?.lifecycle_manual_summon_required);
  } catch { return []; }
}
