// Explicit pack maintenance. Browser input selects actions, never files or replacement text.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { connectionScripts, readModSettings, MOD_SETTINGS, syncCommandFallback } from "./bridge.mjs";
import { gameRunningIn, instanceMods, servercoreStatus, servercoreAddCompanion, SC_TYPE } from "./modjar.mjs";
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
