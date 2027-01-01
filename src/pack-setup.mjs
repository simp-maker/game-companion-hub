// Explicit pack maintenance. Browser input selects actions, never files or replacement text.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { connectionScripts, readModSettings, MOD_SETTINGS, syncCommandFallback, installChat, chatStatus } from "./bridge.mjs";
import { gameRunningIn, instanceMods, servercoreStatus, servercoreAddCompanion, SC_TYPE, recommendedFixes, applyKit, servercoreFix } from "./modjar.mjs";
import { gameInfo } from "./launchers.mjs";

const presets = "pack-settings.json";
const hash = s => createHash("sha256").update(s).digest("hex");
const keyFor = g => hash(path.resolve(g.dir));
const valid = (f,v) => f.type === "bool" ? typeof v === "boolean" : Number.isFinite(v);
const display = v => typeof v === "boolean" ? (v ? "켬" : "끔") : String(v);
const read = file => {
  try { return fs.readFileSync(file, "utf8"); }
  catch (err) { if (err.code === "ENOENT") return null; throw err; }
};
const newline = s => s.includes("\r\n") ? "\r\n" : "\n";
function settings(store, g) {
  const ms = readModSettings(g.dir);
  const values = Object.fromEntries(ms.fields.filter(f=>valid(f,ms.values[f.key])).map(f=>[f.key,ms.values[f.key]]));
  const pref = store.read("command-preferences.json", {})[path.resolve(g.dir)];
  if (typeof pref === "boolean" && "ragFallbackToFullList" in values) values.ragFallbackToFullList = pref;
  return values;
}
function ready(values) {
  return ["server_player2.json","playerengine_settings.json"].every(file=>MOD_SETTINGS.some(f=>f.file===file && f.key in values));
}
export function rememberPack(store, g) {
  const mods = instanceMods(g.dir), values = settings(store,g);
  if (!mods.bodyMod || !ready(values)) throw new Error("동료 모드를 설치하고 게임을 한 번 실행한 뒤 다시 확인해 주세요.");
  const all = store.read(presets,{});
  all[keyFor(g)] = { name:g.name, pe:mods.pe, p2n:mods.p2n, at:Date.now(), values };
  store.write(presets,all);
  return keyFor(g);
}

// Accept only a single supported TOML string array. Preserve other entries and comments.
function carryEdit(text) {
  const lines = [...text.matchAll(/^([ \t]*forbiddenEntities[ \t]*=[ \t]*)\[([^\]]*)\](?=[ \t]*(?:#.*)?\r?$)/gm)];
  if (lines.length !== 1) return null;
  const [m] = lines, content=m[2];
  if (!/^\s*(?:(?:"[^"\\\r\n]*"|'[^'\r\n]*')\s*(?:,\s*(?:"[^"\\\r\n]*"|'[^'\r\n]*')\s*)*,?)?$/.test(content)) return null;
  const parts = [...content.matchAll(/"([^"]*)"|'([^']*)'/g)].map(x=>x[1] ?? x[2]);
  const has = parts.includes(SC_TYPE);
  const next = has ? parts.filter(x=>x!==SC_TYPE).map(x=>JSON.stringify(x)).join(", ")
    : content.trimEnd() + (content.trim() ? (content.trimEnd().endsWith(",") ? " " : ", ") : "") + JSON.stringify(SC_TYPE);
  return { has, text:text.slice(0,m.index)+m[1]+"["+next+"]"+text.slice(m.index+m[0].length) };
}
// Replace only known primitive fields. Never round other JSON numbers (launcher IDs, timestamps).
function jsonChange(text,changes) {
  try {
    const obj=JSON.parse(text);
    for (const [key,v] of Object.entries(changes)) {
      if (typeof obj[key]!==typeof v) return null;
      const re=new RegExp('("'+key+'"\\s*:\\s*)(?:true|false|-?\\d+(?:\\.\\d+)?(?:[Ee][+-]?\\d+)?)(?=\\s*[,}])','g');
      if ([...text.matchAll(re)].length!==1) return null;
      text=text.replace(re,(_,prefix)=>prefix+JSON.stringify(v));
      obj[key]=v;
    }
    return JSON.stringify(JSON.parse(text))===JSON.stringify(obj) ? text : null;
  } catch { return null; }
}
function lineChange(text,f,v) {
  const re=new RegExp("^[ \\t]*"+f.key+"[ \\t]+[^\\r\\n]*","gm");
  const lines=[...text.matchAll(re)];
  if (lines.length>1) return null;
  if (f.on && lines.length && lines[0][0].trim().split(/\s+/).slice(1).join(" ")!==f.on) return null;
  const value=f.on ? (v ? f.on : "") : typeof v==="number" && Number.isInteger(v) ? v.toFixed(1) : String(v);
  const line=value ? f.key+" "+value : "";
  return lines.length ? text.replace(re,()=>line) : text+(text && !text.endsWith("\n") ? newline(text) : "")+line+newline(text);
}

function plan(store,g,source) {
  const dir=g.dir, all=store.read(presets,{}), own=keyFor(g);
  const selected=source ?? (all[own] ? own : ""), saved=Object.hasOwn(all,selected) ? all[selected] : null;
  const choices=Object.entries(all).map(([id,p])=>({id,name:p.name,at:p.at,pe:p.pe})).sort((a,b)=>b.at-a.at);
  const mods=instanceMods(dir), info=gameInfo(g), current=settings(store,g);
  const running=gameRunningIn(dir), rows=[], files=new Map(), operations=new Map();
  const load=file=>{
    if (!files.has(file)) files.set(file,read(path.join(dir,file)));
    return files.get(file);
  };
  const offer=(id,title,detail,changes=null,recommended=false,extra={})=>{
    const items=Object.entries(changes||{}).filter(([f,v])=>v!=null && v!==load(f));
    if (items.length) operations.set(id,items);
    rows.push({id,title,detail,can:!!items.length,recommended:!!items.length && recommended,...extra});
  };
  const issues=info.checks.filter(c=>c.state!=="ok").map(c=>c.label+" · "+c.text);
  const bad=info.checks.some(c=>c.need!=="body" && c.state!=="ok");
  const scripts=connectionScripts();
  const upToDate=Object.entries(scripts).every(([file,text])=>load(file)===text);
  if (load("kubejs/companion_hub_out.json")===null) scripts["kubejs/companion_hub_out.json"]='{"lines":[]}';
  offer("scripts","게임 연결 스크립트",bad ? "버전과 필수 모드를 먼저 확인해 주세요." : upToDate ? "최신 버전이에요." : "동료 조작, 농사, 창고 정리와 허브 낚시에 필요해요.",bad || upToDate ? null : scripts,true);
  const base="config/servercore/config.yml", sc=servercoreStatus(dir);
  if (sc.found && mods.p2n) {
    const next=sc.ok ? null : servercoreAddCompanion(load(base));
    offer("distance","ServerCore 거리 제한",sc.ok ? "동료의 움직임을 제한하지 않아요." : next===load(base) ? "지원하지 않는 설정 형식이에요." : "플레이어와 멀어져도 동료가 정상 속도로 움직여요.",{[base]:next},true);
  }
  const carry="config/carryon-common.toml";
  if (mods.p2n && load(carry)!==null) {
    const c=carryEdit(load(carry));
    offer("carry","Carry On 동료 들기",!c ? "지원하지 않는 설정 형식이에요." : c.has ? "현재 금지됨 · 선택하면 동료 들기를 다시 허용해요." : "동료를 실수로 들어 올리지 않게 막아요.",{[carry]:c?.text},!!c && !c.has);
  }
  const watut="config/watut-client.toml";
  if (load(watut)!==null) {
    const raw=load(watut), re=/^([ \t]*screenTypingVisible[ \t]*=[ \t]*)(true|false)(?=[ \t]*(?:#.*)?\r?$)/gm;
    const matches=[...raw.matchAll(re)];
    if(matches.length===1) {
      const on=matches[0][2]==="true";
      offer("typing","WATUT 입력 표시",on?"현재 켜짐 · 선택하면 꺼요.":"현재 꺼짐 · 선택하면 켜요.",{[watut]:raw.replace(re,(_,prefix)=>prefix+String(!on))});
    }
  }
  const launcher="minecraftinstance.json";
  if (g.launcher==="curseforge" && load(launcher)) {
    const raw=load(launcher);
    let obj;
    try { obj=JSON.parse(raw); } catch {}
    if (typeof obj?.isMemoryOverride==="boolean" && Number.isInteger(obj.allocatedMemory)) {
      const now=obj.isMemoryOverride ? obj.allocatedMemory+" MB" : "런처 기본값";
      const six=obj.isMemoryOverride && obj.allocatedMemory===6144;
      const next=jsonChange(raw,{isMemoryOverride:!six,allocatedMemory:six?0:6144});
      offer("memory","CurseForge 메모리",next ? now+" → "+(six?"런처 기본값":"6 GB")+" · 런처도 종료한 뒤 적용하세요." : "지원하지 않는 설정 형식이에요.",{[launcher]:next});
    }
  }
  const canSave=!!mods.bodyMod && ready(current);
  let message=canSave ? "허브가 지원하는 동료 모드 설정 "+Object.keys(current).length+"개를 저장할 수 있어요." : "동료 모드를 설치하고 게임을 한 번 실행해야 설정을 가져올 수 있어요.";
  const diff=[], skipped=[], changed={};
  if (saved && canSave) {
    if (saved.pe!==mods.pe || saved.p2n!==mods.p2n) message="저장한 동료 모드와 버전이 달라 설정을 옮기지 않아요.";
    else {
      const actual=readModSettings(dir).values;
      const perFile={};
      for (const f of MOD_SETTINGS) {
        const value=saved.values[f.key];
        if (!valid(f,value)) continue;
        if (!valid(f,current[f.key])) { skipped.push(f.label); continue; }
        if (current[f.key]===value && actual[f.key]===value) continue;
        (perFile[f.file] ||= []).push([f,value]);
      }
      const patch={};
      for (const [file,fields] of Object.entries(perFile)) {
        const rel="playerengine/"+file, raw=load(rel);
        let out=raw;
        if (file==="settings.txt") {
          out=raw ?? "";
          for (const [f,v] of fields) {
            const next=lineChange(out,f,v);
            if(next===null) { skipped.push(f.label); continue; }
            out=next;
            changed[f.key]=v;
          }
        } else {
          const updates=Object.fromEntries(fields.map(([f,v])=>[f.key,v]));
          out=jsonChange(raw,updates);
          if (out===null) { skipped.push(...fields.map(([f])=>f.label)); continue; }
          Object.assign(changed,updates);
        }
        if (out!==raw && out!=="") patch[rel]=out;
        for (const [f,v] of fields) if (f.key in changed) diff.push(f.label+" · "+display(actual[f.key]===v?current[f.key]:actual[f.key])+" → "+display(v));
      }
      message=diff.length ? diff.length+"개 설정이 달라요." : "옮길 설정 차이가 없어요.";
      if(skipped.length) message+=" 제외한 항목 "+skipped.join(", ");
      offer("settings","저장한 동료 설정 적용",message,patch,selected===own,{diff});
      // A hub command preference can differ even if the on-disk value already matches.
      if (diff.length && !operations.has("settings") && "ragFallbackToFullList" in changed) {
        operations.set("settings",[]);rows.at(-1).can=true;
      }
    }
  }
  const token=hash(JSON.stringify([dir,selected,rows,[...files].map(([f,v])=>[f,v===null?null:hash(v)]),[...operations].map(([k,p])=>[k,p.map(([f,v])=>[f,hash(v)])])]));
  const view={name:g.name,source:selected,own,choices,canSave,message,rows,issues,running,token};
  return {view,files,operations,changed};
}

export function inspectPack(store,g,source) { return plan(store,g,source).view; }

function replace(file,text) {
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const tmp=file+".hub-"+randomUUID();
  try {
    fs.writeFileSync(tmp,text,{flag:"wx"});
    fs.renameSync(tmp,file);
  } finally { fs.rmSync(tmp,{force:true}); }
}

export function applyPack(store,g,{source,token,actions}) {
  const {view,files,operations,changed}=plan(store,g,source);
  if (view.running) throw new Error("마인크래프트를 종료한 뒤 다시 확인해 주세요.");
  if (token!==view.token) throw new Error("확인한 뒤 파일이나 설정이 바뀌었어요. 다시 점검해 주세요.");
  if (!Array.isArray(actions) || !actions.length || !actions.every(id=>operations.has(id))) throw new Error("적용할 수 있는 항목을 선택해 주세요.");
  const updates=new Map(actions.flatMap(id=>operations.get(id)));
  const backup=path.join(store.dir,"pack-backups",keyFor(g),Date.now()+"-"+randomUUID());
  const written=[];
  for (const [rel] of updates) {
    const file=path.join(g.dir,rel), dest=path.join(backup,rel);
    let part=g.dir;
    for (const name of rel.split("/")) {
      part=path.join(part,name);
      if(fs.lstatSync(part,{throwIfNoEntry:false})?.isSymbolicLink()) throw new Error("연결된 경로는 변경하지 않아요. "+rel);
    }
    if (read(file)!==files.get(rel)) throw new Error("변경된 파일이 있어요. 다시 점검해 주세요.");
    if (files.get(rel)!==null) {
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      fs.copyFileSync(file,dest,fs.constants.COPYFILE_EXCL);
    }
  }
  try {
    for (const [rel,text] of updates) {
      const file=path.join(g.dir,rel);
      replace(file,text);
      written.push(rel);
      if (read(file)!==text) throw new Error("저장 결과가 달라요. "+rel);
    }
    if (actions.includes("settings")) {
      if ("ragFallbackToFullList" in changed) syncCommandFallback(store,g.dir,changed.ragFallbackToFullList);
      const mc=store.config.game.minecraft, k=path.basename(g.dir);
      if (("enableGraphRagMemory" in changed || "enableCompanionMood" in changed) && !(mc.modMemoryDefaulted || []).includes(k)) {
        mc.modMemoryDefaulted=[...(mc.modMemoryDefaulted||[]),k];
        store.saveConfig();
      }
    }
  } catch (err) {
    const failed=[];
    for(const rel of written.reverse()) {
      const file=path.join(g.dir,rel);
      try {
        if (files.get(rel)===null) fs.unlinkSync(file);
        else replace(file,fs.readFileSync(path.join(backup,rel)));
      } catch { failed.push(rel); }
    }
    if(failed.length) throw new Error("복구를 확인해 주세요. "+failed.join(", ")+" · "+backup);
    throw err;
  }
  return {count:actions.length,backup:fs.existsSync(backup)?backup:""};
}

// Pinned Modrinth Forge releases. Neither URLs nor file paths come from the client.

const releases = [
  { id: "architectury", label: "Architectury API 9.2.14", file: "architectury-9.2.14-forge.jar",
    source: "lhGA9TYQ/versions/1MKTLiiG", size: 580602,
    hash: "cf67f2050cafa00f0bee42e6d7bef77fdb808ac4f71742f7b4d6d5c1e6ffb49561a5a252f332d2b78a9767bdb5faa284611790dba303fbdc736ae36d794f61c7" },
  { id: "playerengine", label: "PlayerEngine 1.4.0", file: "playerengine-forge-1.20.1-1.4.0.jar",
    source: "nUOXthgN/versions/wFlD9yTq", size: 4488694,
    hash: "b023be8d9b4555d2c34cf164bb2646309a3ff6db15a8bfab7e3178b4d43f0d695dbd4f1761731d7b0296ef21e4137cab8e821b0186c62279d78bfaffe99ca0c0" },
  { id: "player2npc", label: "Player2NPC 1.4.0", file: "player2npc-forge-1.20.1-1.4.0.jar",
    source: "CB68UWRl/versions/IjeXWi8p", size: 1153113,
    hash: "b7aa3e482f52433575bcbad261944ae82fd1a6b4aff6d760e5248fc454a4f12d7bc2c32c49313fe4fc7c697ca2a060a2b2d528cc9f9ca28da1861d74d659725e" },
];

function compatible(mod, file) {
  if (mod.id !== "architectury") return file === mod.file;
  const v = /^architectury-9\.(\d+)\.(\d+)-forge\.jar$/.exec(file);
  return v && (+v[1] > 2 || (+v[1] === 2 && +v[2] >= 14));
}

export function companionPlan(game, info = gameInfo(game)) {
  if (info.mc !== "1.20.1" || info.loader !== "forge" || !/^47\./.test(info.loaderVersion))
    return { reason: "Minecraft 1.20.1 · Forge 47.x가 확인된 팩에서 설치할 수 있어요. 버전이 안 보이면 게임을 한 번 실행한 뒤 종료해 주세요." };
  try {
    const dir = path.join(game.dir, "mods");
    if (!fs.lstatSync(dir).isDirectory()) return { reason: "일반 mods 폴더에서만 설치할 수 있어요." };
    const files = fs.readdirSync(dir, { withFileTypes: true });
    const missing = [];
    for (const mod of releases) {
      const found = files.filter(f => f.name.toLowerCase().startsWith(mod.id) && /\.jar(?:\.disabled|\.off)?$/i.test(f.name));
      if (!found.length) missing.push(mod.label);
      else if (found.length !== 1 || !found[0].isFile() || !compatible(mod, found[0].name.toLowerCase()))
        return { reason: mod.label + "과 충돌할 수 있는 파일이 있어요. 런처에서 버전과 중복, 비활성화 여부를 확인해 주세요. 기존 파일은 유지해요." };
    }
    if (!missing.length) return null;
    const token = hash(JSON.stringify([fs.realpathSync(dir), missing]));
    return { missing, token };
  } catch {
    return { reason: "mods 폴더를 확인할 수 없어요. 게임을 한 번 실행한 뒤 폴더와 접근 권한을 확인해 주세요." };
  }
}

async function download(mod) {
  const signal = AbortSignal.timeout(60000);
  try {
    const response = await fetch("https://cdn.modrinth.com/data/" + mod.source + "/" + mod.file, {
      redirect: "error", signal, headers: { "User-Agent": "GameCompanionHub/0.179 (Minecraft companion installer)" }
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const bytes = Buffer.alloc(mod.size);
    let offset = 0;
    for await (const chunk of response.body) {
      if (offset + chunk.length > bytes.length) throw new Error("파일 크기 불일치");
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    if (offset !== mod.size || createHash("sha512").update(bytes).digest("hex") !== mod.hash)
      throw new Error("파일 검증 실패");
    return bytes;
  } catch (err) {
    throw new Error(mod.label + " 다운로드 실패 (" + (signal.aborted ? "시간 초과" : err.message) + "). 인터넷 연결을 확인하고 다시 시도해 주세요.");
  }
}

const installing = new Set();
export async function installCompanions(game, token) {
  const dir = path.join(game.dir, "mods");
  function recheck() {
    if (gameRunningIn(game.dir)) throw new Error("게임을 완전히 끄고 25초 뒤 다시 시도해 주세요.");
    const plan = companionPlan(game);
    if (plan?.reason) throw new Error(plan.reason);
    if (!plan || !token || plan.token !== token) throw new Error("팩 또는 설치 목록이 바뀌었어요. 다시 확인해 주세요.");
    return plan;
  }
  const plan = recheck();
  if (installing.has(plan.token)) throw new Error("이 팩에 이미 설치 중이에요.");
  installing.add(plan.token);
  try {
    const pending = [];
    for (const mod of releases) if (plan.missing.includes(mod.label))
      pending.push({ file: mod.file, bytes: await download(mod) });
    recheck();
    // Stage complete files on the same volume. linkSync publishes without replacing an existing jar.
    const stage = fs.mkdtempSync(path.join(dir, ".hub-install-"));
    const added = [];
    try {
      for (const { file, bytes } of pending) fs.writeFileSync(path.join(stage, file), bytes, { flag: "wx" });
      for (const { file } of pending) {
        const target = path.join(dir, file);
        fs.linkSync(path.join(stage, file), target);
        added.push(target);
      }
    } catch (err) {
      for (const target of added.reverse()) {
        const staged = fs.statSync(path.join(stage, path.basename(target)), { bigint: true });
        const current = fs.lstatSync(target, { bigint: true, throwIfNoEntry: false });
        if (current && current.dev === staged.dev && current.ino === staged.ino) fs.unlinkSync(target);
      }
      throw new Error("동료 모드를 저장하지 못했어요. mods 폴더의 권한, 중복 파일과 하드 링크 지원을 확인해 주세요. (" + err.code + ")");
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
    return plan.missing;
  } finally {
    installing.delete(plan.token);
  }
}

// Confirm the exact work list for a single pack. Never accept arbitrary kit ids from a bulk request.
export function packInstallPlan(game, mods, chat, companions, patches) {
  const scripts = chat.hasKubeJS && !chat.current ? (chat.installed ? "업데이트" : "설치") : "";
  const states = !mods.pe && companions?.missing
    ? Object.fromEntries(Object.keys(patches.kits).map(id => [id, "original"])) : patches.kits;
  const fixes = recommendedFixes({ ...mods, bodyMod: mods.bodyMod || !!companions?.missing }, states, patches.servercore);
  const token = hash(JSON.stringify([path.resolve(game.dir), companions?.token, scripts, fixes]));
  return { scripts, fixes, token };
}

export async function applyPackInstall(game, kits, checkPatches, token, patchesOnly) {
  const { dir } = game;
  const ensureClosed = () => {
    if (gameRunningIn(dir)) throw new Error("게임을 완전히 종료하고 25초 뒤 다시 시도해 주세요.");
  };
  ensureClosed();
  const mods = instanceMods(dir), companions = companionPlan(game);
  const patches = checkPatches(dir, mods, kits);
  const plan = packInstallPlan(game, mods, chatStatus(dir), companions, patches);
  if (token !== plan.token) throw new Error("팩의 설치 상태가 바뀌었어요. 목록을 다시 확인해 주세요.");
  const done = [];
  try {
    if (!patchesOnly && companions?.missing) done.push(...await installCompanions(game, companions.token));
    ensureClosed();
    if (!patchesOnly && plan.scripts && !chatStatus(dir).current) {
      installChat(dir);
      done.push("게임 연결 스크립트");
    }
    const expected = patchesOnly ? patches.recommended : plan.fixes;
    const current = checkPatches(dir, instanceMods(dir), kits);
    for (const id of expected) {
      if (!current.recommended.includes(id)) {
        if (current.kits[id] === "patched" || (id === "servercore" && current.servercore.ok)) continue;
        throw new Error("권장 패치 대상이 바뀌었어요. 목록을 다시 확인해 주세요.");
      }
      ensureClosed();
      if (id === "servercore") {
        if (!servercoreFix(dir)) throw new Error("ServerCore 설정을 확인해 주세요.");
        done.push("ServerCore 거리 제한");
      } else {
        const kit = kits.find(k => k.id === id);
        applyKit(kit, dir);
        done.push(kit.title);
      }
    }
    return done;
  } catch (e) {
    throw new Error((done.length ? "완료한 항목은 유지했어요. " + done.join(" · ") + "\n" : "") + e.message);
  }
}
