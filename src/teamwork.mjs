// Use the existing conversation turn to infer intent. The model describes
// the job, never relay ops, coordinates, or arbitrary commands for the team.
import { sunAreas, barnWork } from "./sunlit.mjs";

const mining = new Set(["stairs","tunnel","widen","mine_stop","mine_report"]);
const labels = {lead:"선두",ore:"광맥",side:"옆줄",light:"조명",scout:"정찰",haul:"운반"};
const noStart = /(?:나중에|이따가|다음에|하지\s*마|하지마|지\s*말자|말고|말아|어떻게|자고\s*했|하면\s*어때|지\s*마(?:요)?[.!? ]*$)|\b(?:don't|don’t|do not|never|later|tomorrow|yesterday|if|unless|maybe later|how (?:do|can|would)|did we|used to|not now|instead of)\b/i;
export function englishMine(line) {
  const s = line.toLowerCase().replace(/’/g,"'").replace(/[.!?]+$/,"").trim();
  if (/^(?:please )?(?:stop (?:digging|mining|the dig)|cancel mining|stop the mining crew)$/.test(s)) return "광질 그만";
  if (/^(?:mining (?:status|report|progress)|how much (?:have we|have you|did we|did you) (?:mine|dig|dug|mined)|how far have we dug)$/.test(s)) return "광질 현황";
  const request = s.replace(/^(?:hey[ ,]+)?(?:(?:guys|team|everyone|everybody)[ ,]+)?(?:(?:let'?s|please|can we|could we|can you|could you|we should)\s+)?/,"").replace(/(?: together| please| now)$/,"");
  if (/^(?:go mining|start mining|head down to mine|dig down|dig (?:a |the )?stair(?:case|s)(?: down)?)$/.test(request)) return "광질하자";
  if (/^(?:dig|mine) (?:side by side|next to me|beside me)$/.test(request)) return "내 옆에서 나란히 파자";
  if (/^(?:dig|mine) (?:straight ahead|horizontally|sideways|(?:a |the )?tunnel)$/.test(request)) return "터널 파자";
  return "";
}

export function teamPrompt(brain,group) {
  if (!brain.mc().modBridge || brain.mc().aiTeamwork === false) return "";
  const recent = (brain.engine.session?.entries || []).slice(-24).filter(e=>e.kind==="user" && Date.now()-(e.t||0)<180000).slice(-4).map(e=>String(e.text).slice(0,160));
  const workers=group.map(c=>{
    const b=brain.bodyOf(c.name), h=brain.hands.get(c.name.toLowerCase());
    return [c.name,h?.kind,h?.role,h?.mode,b?.free,b?.mining,b?.inv?.torch];
  });
  return [
    "Interpret the latest request in Korean or English, including mixed language, pronouns and paraphrases. Use prior chat only as context, never as new orders. Keep reply language as configured.",
    "Optional top-level JSON field team alongside responses (or command for a single speaker), only for a clear request to act now. Omit for discussion, hypotheticals, negation, future plans, ambiguous references or regular solo requests. Never invent a task. Example: \"team\":{\"task\":\"stairs\",\"beside\":false}.",
    "For a straight passage ahead at the current height (앞으로 일자, straight ahead) choose tunnel, never stairs. During a dig, 'a bit deeper?' / '더 내려갈까?' can mean stairs, 'open this up' / '여기 좀 넓히자' means widen the current passage, 'keep it level' means tunnel. tasks: stairs, tunnel, widen, mine_report, mine_stop. Optional targetY integer for stairs, beside=true to leave center for player. No individual dig commands with team.",
    "Other shared jobs: farm (optional jobs array of harvest,plant,water,fruit,cane or in Sunlit Valley barn,collect), wood (optional log type in wood and TOTAL number of logs in count), explore (optional target biome name in target). Hub divides those jobs. For one helper or different explicit jobs per person use normal commands instead. For building or mixed work use task build or mixed AND plan normal per-person commands: one builder, gather only needed materials, deliver to builder, don't duplicate work. Keep existing work unless explicitly redirected. Do not promise results.",
    "Team context [name,job,role,mode,spare slots,pick,torches] "+JSON.stringify(workers)+" recent player lines "+JSON.stringify(recent)
  ].join("\n");
}

export function localMembers(brain,group) {
  const st=brain.engine.stateRaw;
  return group.filter(c=>{
    if (brain.isDismissed(c.name) || brain.match?.busy(c.name)) return false;
    const b=brain.bodyOf(c.name);
    if (!b) return !st?.companions || Date.now()-(st.at||0)>30000;
    const dim=st.dimension || st.dim;
    return (!dim || !b.dim || dim===b.dim) && !(Math.hypot(st.x-b.x,st.y-b.y,st.z-b.z)>32);
  });
}

export function miningParty(candidates,first,solo,beside,wide) {
  const remaining=candidates.filter(c=>c!==first);
  const roles=[];
  const add=(c,role,offset=0)=>{
    if (!c) return;
    roles.push({...c,role,offset});
    if (remaining.includes(c)) remaining.splice(remaining.indexOf(c),1);
  };
  const canDig=c=>c.rank || !c.hasInventory;
  if (beside) return [first,...remaining].filter(canDig).map(c=>({...c,role:"side"}));
  add(first,"lead");
  if (!solo) {
    const diggers=remaining.filter(canDig);
    diggers.sort((a,b)=>Number(b.rank>=3)-Number(a.rank>=3)||b.fortune-a.fortune||b.speed-a.speed||b.rank-a.rank);
    add(diggers[0],"ore",1);
    add(diggers[1],"side",-1);
    if (wide) { add(diggers[2],"side",2); add(diggers[3],"side",-2); }
    const light=[...remaining].sort((a,b)=>b.torches-a.torches)[0];
    if (light?.torches || (remaining.length>=3 && roles.some(c=>c.torches>0))) add(light,"light");
    if (remaining.length>=2) add(remaining.at(-1),"scout");
    add([...remaining].sort((a,b)=>b.free-a.free)[0],"haul");
    if (!roles.some(r=>r.role==="scout")) add(remaining[0],"scout");
  }
  const light=roles.find(c=>c.role==="light") || [...roles].sort((a,b)=>b.torches-a.torches)[0];
  for (const c of roles) c.torch=c===light && (c.role==="light" || c.torches>0);
  return roles;
}
export function roleLabel(c) {
  return c.name+"("+labels[c.role]+(c.torch && c.role!=="light"?"·조명":"")+")";
}

// One worker for each barn, with everything its animals need. A second one goes only for a job the first has no tool for.
function barnCrew(brain,workers,limit,ops) {
  const held={shear:"society:magic_shears",milk:"society:milk_pail",feed:"society:animal_feed"};
  const work=new Map(), used=[], mc=brain.mc();
  const crew=workers.map(c=>({c,b:brain.bodyOf(c.name)}));
  const near=new Map(crew.map(r=>[r.c,sunAreas(brain,r.b)]));
  const areas=[...new Set([...near.values()].flat())];
  const able=(r,view)=>{
    if (view) return near.get(r.c).includes(view) ? barnWork(brain,mc,r.b,view,used) : {jobs:[],tools:[]};
    return {jobs:["feed","pet","milk","shear","produce"].filter(j=>!held[j] || r.b?.inv?.[held[j]]>0),tools:[]};
  };
  const sites=(areas.length?areas:[null]).map(view=>({view,done:new Set()}));
  for (let round=0;round<2;round++) for (const site of sites) {
    if (work.size>=limit) break;
    const rows=crew.filter(r=>!work.has(r.c)).map(r=>{
      const w=able(r,site.view);
      return {...r,...w,left:w.jobs.filter(j=>!site.done.has(j))};
    }).filter(r=>r.left.length);
    // Own tools before borrowed ones.
    const best=rows.sort((a,b)=>b.left.length-a.left.length || a.tools.length-b.tools.length)[0];
    if (!best) continue;
    best.left.forEach(j=>site.done.add(j));
    // A second worker brings only the tool that was missing.
    const tools=round ? best.tools.filter(t=>best.left.some(j=>site.view.tools?.[j]?.includes(t))) : best.tools;
    used.push(...tools);
    work.set(best.c,{view:site.view,jobs:best.left,tools});
  }
  const labels={shear:"마법가위",milk:"착유",produce:"축산물",pet:"쓰다듬기",feed:"급여"};
  for (const [c,{view,jobs,tools}] of work) {
    const cmd=jobs.join(" "), op=brain.farmOp(c.name,"farm",cmd);
    if (op.error) continue;
    op.splitBarn=true;
    if (tools.length) op.tools=tools;
    if (view) { op.box=view.box; op.areaKey=view.areaKey; }
    ops.push([op,"farm "+cmd,jobs.map(j=>labels[j]).join("·")]);
  }
  return workers.filter(c=>!work.has(c));
}

function sharedOps(brain,task,spec,workers) {
  const inv=c=>brain.bodyOf(c.name)?.inv || brain.inventoryOf(c.name);
  const has=(c,re)=>Object.keys(inv(c)).some(k=>re.test(k) && inv(c)[k]>0);
  const ops=[];
  if (task==="farm" && brain.mc().farmHand!==false) {
    const valley=brain.engine.packProfile?.()?.id==="sunlit";
    const jobs=["harvest","plant","water","fruit","cane"].filter(j=>spec.jobs==null || (Array.isArray(spec.jobs) && spec.jobs.includes(j)));
    if (valley && Array.isArray(spec.jobs)) {
      if (spec.jobs.includes("barn")) {
        const reserve=Number(jobs.length>0)+Number(spec.jobs.includes("collect"));
        workers=barnCrew(brain,workers,Math.max(1,workers.length-reserve),ops);
      }
      if (spec.jobs.includes("collect")) jobs.push("collect");
    }
    const byName=new Map();
    for (const j of jobs) {
      const tool={collect:/^$/,plant:/seeds|carrot|potato/,water:/watering_can$/,harvest:/_hoe$/,fruit:/_axe$/,cane:/_hoe$/}[j];
      const score=c=>(has(c,tool)?(j==="water"||j==="plant"?10:1):0)-2*(byName.get(c.name)?.length||0);
      const c=workers.filter(c=>!byName.has(c.name) || (j!=="collect" && !byName.get(c.name).includes("collect")))
        .sort((a,b)=>score(b)-score(a))[0];
      if (!c) continue;
      if (!byName.has(c.name)) byName.set(c.name,[]);
      byName.get(c.name).push(j);
    }
    const ko={collect:"완성품",harvest:"수확",plant:"심기",water:"물주기",fruit:"과일",cane:"줄기"};
    for (const [name,list] of byName) {
      const tasks=list.join(" ");
      const op=brain.farmOp(name,"farm",tasks);
      if (!op.error) ops.push([op,"farm "+tasks,list.map(j=>ko[j]).join("·")]);
    }
  } else if (task==="wood" && brain.chopOn()) {
    const total=Number.isInteger(spec.count)?Math.min(128,Math.max(1,spec.count)):16;
    const kind=/^[a-z_]{1,40}$/.test(spec.wood||"")?spec.wood:"";
    const crew=[...workers].sort((a,b)=>Number(has(b,/_axe$/))-Number(has(a,/_axe$/))).slice(0,Math.min(6,Math.ceil(total/4)));
    crew.forEach((c,i)=>{
      const n=Math.floor(total/crew.length)+Number(i<total%crew.length);
      const op=brain.chopOp(c.name,kind,n);
      op.force=false;
      ops.push([op,"chop "+(kind||"wood")+" "+n,"벌목 "+n+"개"]);
    });
  } else if (task==="explore") {
    const target=/^[a-zA-Z가-힣_ ]{1,48}$/.test(spec.target||"")?spec.target:"";
    const id=brain.engine.scatterGroup=Math.max(Date.now(),(brain.engine.scatterGroup||0)+1);
    for(const c of workers.slice(0,8)) {
      const op=brain.exploreOp(c.name,target,id);
      if(op) ops.push([op,("explore "+target).trim(),"탐색 "+op.angle+"°"]);
    }
  }
  const rows=[];
  for(const [op,cmd,title] of ops) {
    const k=op.name.toLowerCase(), id=brain.engine.pushOp(op);
    if(!id) continue;
    brain.hands.set(k,{kind:op.op,id,at:Date.now(),jobs:op.jobs,areaKey:op.areaKey,tools:op.tools,group:op.group,label:op.label,role:title});
    brain.jobs.set(k,cmd); brain.lastSource.set(k,"player"); brain.jobAt.set(k,Date.now());
    rows.push(op.name+"("+title+")");
  }
  return rows;
}

// Consume only validated, typed intents. Responses for mixed jobs still go
// through the usual per-character site, material, order and command checks.
export function coordinate(brain,spec,line,group,out,guards,epoch) {
  if (!spec || typeof spec!=="object" || !line || !brain.mc().modBridge || brain.mc().aiTeamwork===false) return false;
  const task=spec.task, dig=mining.has(task);
  if (!dig && !["farm","wood","explore","mixed","build"].includes(task)) return false;
  const quiet=()=>{ for(const c of group) out[c.name.toLowerCase()]={command:"",message:"",speechOnly:true}; return true; };
  if (epoch!==brain.teamEpoch || /^[!/]/.test(line) || (task!=="mine_stop" && noStart.test(line))) return quiet();
  const talk=brain.engine.talkPlan(line);
  const members=group.filter(c=>talk.everyone || !talk.ids.size || talk.ids.has(c.id));
  const available=localMembers(brain,members).filter(c=>guards?.get(c.name.toLowerCase())?.(true)!==false);
  if (!available.length && !["mine_stop","mine_report"].includes(task)) return quiet();
  if (task==="build" || task==="mixed") {
    let builder=false;
    for (const c of group) {
      const k=c.name.toLowerCase(), a=out[k];
      if(!a) continue;
      const building=/^(?:build|build_box|construct)\b/i.test(a.command);
      if (!available.includes(c) || brain.handBusy(c.name) || (building && builder)) out[k]={command:"",message:"",speechOnly:true};
      else if (building) builder=true;
    }
    return false;
  }
  let rows=[];
  if(dig) {
    if(brain.mc().mineChat===false || brain.mc().stairsHand===false) return quiet();
    const active=members.filter(c=>brain.hands.get(c.name.toLowerCase())?.kind==="stairs");
    if(task==="mine_stop" || task==="mine_report") {
      if(task==="mine_stop") active.forEach(c=>brain.stopStairs(c.name));
      else if(active.length) brain.engine.pushOp({op:"mineReport",names:active.map(c=>c.name)});
      return quiet();
    }
    if(task==="widen" && !active.length) return quiet();
    const mode=task==="widen"?brain.hands.get(active[0].name.toLowerCase()).mode:task;
    const y=spec.targetY;
    if(y!=null && (!Number.isInteger(y)||mode!=="stairs"||y< -58||y>319)) return quiet();
    rows=brain.startMineCrew(available.map(c=>c.name),mode,"",false,y,{nearbyOnly:true,beside:spec.beside===true,wide:task==="widen"});
  } else {
    if (task==="wood" && !brain.chopOn()) return false;
    rows=sharedOps(brain,task,spec,available.filter(c=>!brain.handBusy(c.name)));
  }
  if(rows.length) brain.teamEpoch=(brain.teamEpoch||0)+1;
  brain.engine.systemChat("§7[허브] "+(rows.length?rows.join(", "):"지금 참여할 수 있는 동료가 없어요.")+"§r");
  return quiet();
}
