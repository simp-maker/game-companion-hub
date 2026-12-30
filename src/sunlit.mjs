// Server snapshots describe work, never authorize an interaction. The relay checks it again on arrival.
// Shared with the relay so a harvest can't bypass the normal shipping exclusions.
export const shippingKeep = /(backpack|_hat$|hat$|crown|heart_of_the_sea|lockbox|treasure|_pickaxe|_axe|_shovel|_hoe|_sword|_helmet|_chestplate|_leggings|_boots|shield|bow|crossbow|trident|arrow|torch|bucket|_bed|chest|barrel|crafting_table|furnace|shears|flint_and_steel|fishing_rod|compass|clock|map|_planks|_log|_stem|cobblestone|cobbled_deepslate|dirt|stone|deepslate|sand|gravel|_seeds|seeds?$|sapling|coin|cog|template|totem|elytra|book|ender_pearl|blaze_rod)/;
export const shippingFood = /^(bread|cooked_[a-z_]+|baked_potato|golden_carrot|pumpkin_pie|cookie)$/;
export const sunMachines = ["loom","cheese_press","mayonnaise_machine","preserves_jar","dehydrator","fish_smoker","wine_keg","aging_cask","oil_maker","espresso_machine","seed_maker","bait_maker","crystalarium","tapper","lattice"];
export const sunJobs = ["feed","pet","milk","shear","produce","collect","stock"];
const rod = /^(?:(?:minecraft:)?fishing_rod|aquaculture:(?:iron|gold|diamond|neptunium)_fishing_rod)$/;
// v0.132.0: everything one animal needs is one role. Whoever goes to the barn does all of it.
export const barnJobs=["feed","pet","milk","shear","produce"];
const roleOf = job => barnJobs.includes(job) ? "barn" : /^(harvest|plant|cane|sprinklers)$/.test(job) ? "field" :
  /^(collect|stock|cycle)$/.test(job) ? "artisan" : job;
const barnTools={shear:"society:magic_shears",milk:"society:milk_pail"};

export function sunView(brain) {
  if (brain.engine.packProfile?.()?.id!=="sunlit") return null;
  const st=brain.engine.stateRaw, v=st?.sunlit;
  if (!v || !(Date.now()-v.at<40000) || v.dim!==st.dimension || !Array.isArray(v.box) || v.box.length!==6 ||
      !v.box.every(Number.isInteger) || Math.hypot(v.x-st.x,v.y-st.y,v.z-st.z)>10) return null;
  return v;
}

// Each survey is one disjoint work area. Only the local snapshot follows the player.
export function sunAreas(brain,body) {
  const st=brain.engine.stateRaw;
  if (brain.engine.packProfile?.()?.id!=="sunlit" || !st) return [];
  const dist=v=>body?Math.hypot(body.x-v.x,body.y-v.y,body.z-v.z):0;
  const local=sunView(brain);
  const areas=(Array.isArray(st.sunFields)?st.sunFields:[]).filter(v=>{
    if (!v || v.dim!==st.dimension || !(Date.now()-v.at<60000) || !Array.isArray(v.box) ||
        v.box.length!==6 || !v.box.every(Number.isInteger) || !(dist(v)<=96)) return false;
    const base=v.areaKey==="base", r=base?12:8, end=base?12:7;
    const chunk=(v.x>>4)+","+(v.z>>4);
    return (base || ((v.areaKey===chunk || v.areaKey===chunk+"@"+v.y) && (v.x&15)===8 && (v.z&15)===8)) &&
      [v.x-r,v.y-4,v.z-r,v.x+end,v.y+3,v.z+end].every((n,i)=>n===v.box[i]);
  });
  if (local && dist(local)<=24) areas.push(local);
  return areas.sort((a,b)=>dist(a)-dist(b));
}
export function sunSummary(brain) {
  const areas=sunAreas(brain);
  if (!areas.length) return null;
  const fields=areas.filter(v=>v.areaKey && v.areaKey!=="base");
  const summary={...(sunView(brain)||areas[0]),empty:{},claims:new Set(fields.map(v=>v.areaKey.split("@")[0])).size,
    remembered:fields.filter(v=>v.remembered).length,base:areas.some(v=>v.areaKey==="base")};
  summary.tools=Object.fromEntries(Object.keys(barnTools).map(k=>[k,new Set(areas.flatMap(v=>v.tools?.[k]||[])).size]));
  summary.fish=Math.max(...areas.map(v=>v.fish||0));
  for (const k of ["harvest","dry","fruit","feed","pet","shear","milk","produce","ready","working","partial","bins"])
    summary[k]=areas.reduce((n,v)=>n+(v[k]||0),0);
  for (const v of areas) for (const [id,n] of Object.entries(v.empty||{})) summary.empty[id]=(summary.empty[id]||0)+n;
  return summary;
}
export function sunManualArea(brain,name,op) {
  if (op.box) return null;
  const fields=sunAreas(brain,brain.bodyOf(name));
  if (op.machine) return fields.find(v=>op.jobs.some(job=>(job==="stock"?v.empty:v.finished)?.[op.machine])) || null;
  if (op.jobs.includes("milk") && op.jobs.includes("shear")) {
    const ready=fields.find(v=>v.milk || v.shear);
    if (ready) return ready;
  }
  const keys={water:"dry",collect:"ready"};
  return fields.find(v=>op.jobs.some(job=>v[keys[job]||job])) || null;
}
export function sunPrompt(brain) {
  const v=sunSummary(brain);
  const state=v ? "Farm survey (counts, rechecked on arrival): "+JSON.stringify({season:v.season,rain:v.rain,night:v.night,ripe:v.harvest,dry:v.dry,fruit:v.fruit,unfed:v.feed,pet:v.pet,shear:v.shear,milk:v.milk,forage:v.produce,ready:v.ready,working:v.working,partial:v.partial,empty:v.empty,shippingBins:v.bins,bank:v.bank,possibleFish:v.fish}) : "No recent field survey.";
  return "Sunlit Valley. "+state+" One companion does everything for the same animals in one visit: farm feed pet milk shear produce. Never split petting, shearing and milking of one barn between companions. The helper can borrow an available shared tool and returns it to its source chest. Use farm feed (ordinary society:animal_feed), farm milk (society:milk_pail), farm produce (fed adults' daily special products), farm pet (once per day), farm shear (society:magic_shears, cows use milk pails instead), farm feed pet milk shear produce (whole barn), farm collect [machine] for finished goods, farm stock <machine> [item_id] for one full batch per empty machine from pockets. Pick ripe lattice and stem grapes with farm fruit or farm collect lattice. A tapper uses its attached log. Use farm cycle to fetch missing materials from shared storage within 48 blocks and return to the machines. Machines: "+sunMachines.join(", ")+". Never promise a yield, force a recipe or use generic machine inventory commands on these. Use farm cycle to collect, refill by price and store finished goods. Only ship on request. Prefer farm work over mining.";
}

// The chat shortcut accepts a single typed chore, never a raw command chain.
export function sunManual(words) {
  const [action,target,material,...extra]=words;
  if (action==="순환" && !target) return "farm cycle";
  if (action==="반납" && !target) return "farm returntools";
  const simple={수확:"harvest",과일:"fruit",물주기:"water",사료:"feed",착유:"milk",축산물:"produce",쓰다듬기:"pet",쓰담:"pet",포도:"collect lattice",마법가위:"shear",가위:"shear",목축:"feed pet milk shear produce"};
  if (Object.hasOwn(simple,action) && !target) return "farm "+simple[action];
  if (action==="용암낚시" && !material && (!target || /^[1-9]\d?$/.test(target))) return "fish "+Math.min(64,Number(target)||3)+" lava";
  if (action==="낚시" && !material && (!target || /^[1-9]\d?$/.test(target))) return "fish "+Math.min(64,Number(target)||3);
  if (!["수거","투입"].includes(action) || extra.length || (action==="수거" && material)) return "";
  const aliases={수액:"tapper",채취기:"tapper",수액채취기:"tapper",광물:"crystalarium",광물생성기:"crystalarium",결정생성기:"crystalarium",포도:"lattice",격자판:"lattice",포도격자판:"lattice",지지대:"lattice",포도지지대:"lattice",베틀:"loom",치즈:"cheese_press",마요네즈:"mayonnaise_machine",절임통:"preserves_jar",건조기:"dehydrator",훈제기:"fish_smoker",와인:"wine_keg",숙성통:"aging_cask",절임기:"preserves_jar",기름짜개:"oil_maker",에스프레소:"espresso_machine",씨앗:"seed_maker",미끼:"bait_maker"};
  const id=Object.hasOwn(aliases,target)?aliases[target]:target;
  if (id && !sunMachines.includes(id)) return "";
  if (material && !/^(?:[a-z0-9_]+:)?[a-z0-9_]+$/.test(material)) return "";
  const t=[action==="수거"?"collect":"stock",id,material].filter(Boolean).join(" ");
  return sunFarmArgs(t)?.error ? "" : "farm "+t;
}

export function sunFarmArgs(t) {
  if (t.trim().toLowerCase()==="returntools") return {jobs:["returntools"]};
  const words=t.toLowerCase().trim().split(/\s+/);
  if (t.trim().toLowerCase()==="cycle") return {jobs:["collect"],cycle:true};
  const jobs=sunJobs.filter(x=>words.includes(x));
  if (!jobs.length) return null;
  const tail=words.filter(w=>!jobs.includes(w));
  const machine=tail[0]?.replace(/^society:/,"") || "";
  if (jobs.includes("stock") || jobs.includes("collect")) {
    if (jobs.some(j=>!["stock","collect"].includes(j)) || (machine && !sunMachines.includes(machine)) || (jobs.includes("stock") && (!machine || machine==="lattice" || (machine==="tapper" && tail[1]))) ||
        tail.length>(jobs.includes("stock")?2:1) || (tail[1] && !/^(?:[a-z0-9_]+:)?[a-z0-9_]+$/.test(tail[1]))) return {error:"Specify farm collect [machine] or farm stock <machine> [item_id]"};
    return {jobs,machine,input:tail[1]?.replace(/^minecraft:/,"") || ""};
  }
  return tail.length ? {error:"Use feed, pet, milk, shear, produce together or as separate farm jobs"} : {jobs};
}

export function fishSpotFailed(brain,key) {
  const last=brain.dryFishing?.get(key), b=brain.bodyOf(key);
  return !!(last && b && b.dim===last.dim && Date.now()-last.at<180000 &&
    Math.hypot(b.x-last.x,b.y-last.y,b.z-last.z)<8);
}

const areaRole=(area,job)=>(area && !["ship","fish"].includes(job)?area+"|":"")+roleOf(job);
export function sunChoice(brain,name,selection={}) {
  const mc=brain.mc(), key=name.toLowerCase(), b=brain.bodyOf(name);
  if (mc.sunlitHelp===false || mc.freeActivities===false || brain.company(key) || brain.match?.inMatch(key) ||
      brain.isDismissed(key) || brain.steps.get(key)?.list?.length || ["job","follow","tag"].includes(brain.orders.get(key)?.kind) || brain.handBusy(key) ||
      !b || b.dim!==brain.engine.stateRaw?.dimension || b.busy!==false) return "";
  if (b.farmLoans?.some(t=>t.dim===b.dim && Math.hypot(b.x-t.x,b.y-t.y,b.z-t.z)<=112) &&
      mc.farmHand!==false && mc.sunlitPantry!==false && mc.chestHand!==false &&
      Date.now()-(brain.sunLast?.get("returntools:"+key)||0)>60000) {
    return "farm returntools";
  }
  if (b.free===0) return "";
  let best="", priority=Infinity;
  for (const v of sunAreas(brain,b)) {
    const cmd=chooseHere(brain,name,mc,key,b,v);
    if (!cmd) continue;
    const jobs=cmd.startsWith("farm ")?cmd.slice(5).split(" "):[cmd.split(" ")[0]], job=jobs[0];
    const barn=barnJobs.includes(job)?barnWork(brain,mc,b,v):null;
    const score=(["fish","ship"].includes(job)?5:barn && !barn.jobs.some(j=>j!=="feed" && v[j]>0)?4:["cycle","stock","water"].includes(job)?2:
      jobs.some(j=>barnTools[j] && b.inv?.[barnTools[j]]) ? -1:0) + (barn?.missing.length?0.5:0) +
      ((brain.sunLast?.get(areaRole(v.areaKey,job))||0)>Date.now()-90000?1:0);
    if (score<priority) { priority=score; best=cmd; selection.view=v; selection.tools=barn?.tools||[]; }
  }
  return best;
}
function toolSource(brain,mc,b,v,job,used) {
  if (!(b.free>=used.length+2) || mc.sunlitPantry===false || mc.chestHand===false) return;
  return v.tools?.[job]?.find(slot=>!used.includes(slot) && ![...brain.hands.values()].some(h=>h.tools?.includes(slot)));
}
// What this companion can do for the animals of an area in one visit. taken: chest slots promised to others.
export function barnWork(brain,mc,b,v,taken=[]) {
  const inv=b?.inv||{}, jobs=[], tools=[], missing=[];
  const feed=v.feed>0 && inv["society:animal_feed"]>0;
  for (const job of barnJobs) {
    // Fed on the spot, an animal can give its products in the same visit. The relay checks each animal.
    if (!(v[job]>0) && !(feed && (job==="produce" || inv[barnTools[job]]>0))) continue;
    if (job==="feed" && !feed) continue;
    if (barnTools[job] && !(inv[barnTools[job]]>0)) {
      const slot=toolSource(brain,mc,b||{},v,job,[...taken,...tools]);
      if (!slot) { missing.push(job); continue; }
      tools.push(slot);
    }
    jobs.push(job);
  }
  return {jobs,tools,missing};
}
// A barn often lies across a chunk border, and its animals walk over it.
function touching(a,b) {
  const [ax,az]=String(a||"").split("@")[0].split(",").map(Number), [bx,bz]=String(b||"").split("@")[0].split(",").map(Number);
  return Math.abs(ax-bx)<=1 && Math.abs(az-bz)<=1;
}
function chooseHere(brain,name,mc,key,b,v) {
  const inv=b.inv || {}, has=re=>Object.keys(inv).some(k=>re.test(k) && inv[k]>0);
  const taken=new Set();
  for (const h of brain.hands.values()) {
    if (h.kind==="farm" && ((!h.areaKey && !h.sun) || (h.areaKey||"")===(v.areaKey||""))) for (const j of h.jobs || ["harvest","fruit","feed","collect"]) taken.add(roleOf(j));
    if (h.kind==="fish") taken.add("fish");
    if (h.kind==="farm" && h.jobs?.some(j=>barnJobs.includes(j)) && touching(h.areaKey,v.areaKey)) taken.add("barn");
  }
  const last=job=>brain.sunLast?.get(areaRole(v.areaKey,job)) || 0;
  const can=job=>!taken.has(roleOf(job)) && v.at>last(job) && Date.now()-last(job)>(v.areaKey?18000:45000) &&
    !(brain.sunRest?.get(areaRole(v.areaKey,job))>Date.now());
  // One or two things that ripened since the last visit wait a while, instead of a walk for each.
  const worth=(job,n)=>n>0 && can(job) && (n>=3 || Date.now()-last(job)>180000);
  const wet=brain.engine.stateRaw.raining ?? v.rain;
  const cold=v.season==="winter";
  if (mc.farmHand!==false) {
    if (can("pet")) {
      const barn=barnWork(brain,mc,b,v);
      // In the morning the trough feeds them first. Before that they can only be petted, and need a second visit for the rest.
      const hungry=brain.barnHungry ||= new Map();
      const unfed=v.feed>0 && !barn.jobs.includes("feed");
      if (!unfed) hungry.delete(v.areaKey);
      else if (!(Date.now()-hungry.get(v.areaKey)<600000)) hungry.set(v.areaKey,Date.now());
      const trough=unfed && Date.now()-hungry.get(v.areaKey)<180000;
      // The missing tool is with someone who works elsewhere now: wait, or these animals get two visits.
      const waiting=barn.missing.some(job=>[...brain.hands.values()].some(h=>h.kind==="farm" && h.jobs?.includes(job)));
      if (!waiting && !trough && barn.jobs.some(job=>job!=="feed" && v[job]>0)) return "farm "+barn.jobs.join(" ");
    }
    if (can("collect") && v.ready) return "farm collect";
    // Give the less recently assigned job the next turn, even with one helper.
    const fruits=v.fruit-(taken.has("artisan") ? v.finished?.lattice||0 : 0);
    const small=v.harvest+fruits<=24;
    const fruit=small && can("harvest") && can("fruit") && v.harvest>0 && fruits>0 ? worth("fruit",v.harvest+fruits) : worth("fruit",fruits);
    const harvest=fruit && small ? can("harvest") && v.harvest>0 : worth("harvest",v.harvest);
    const water=can("water") && v.dry && has(/watering_can$/);
    // A small field and its trees are one round. A big one still has room for two.
    if (fruit && harvest && small) return "farm harvest fruit"+(water?" water":"");
    if (fruit && last("field") > last("fruit")) return "farm fruit";
    if (harvest) return water ? "farm harvest water" : "farm harvest";
    if (water && !wet && !cold) return "farm water";
    if (fruit) return "farm fruit";
    if (can("stock") && mc.sunlitStock!==false) {
      const kept=brain.giftIds(name), reserve=Math.max(0,Math.floor(Number(mc.sunlitReserve??1)));
      const supply=Object.entries(v.empty||{}).some(([id,n])=>n>0 && (v.stockable?.[id] || v.inputs?.[id]?.some(([item,need])=>inv[item]>need && !kept.includes(item))));
      if (supply) return "farm cycle";
      if (v.empty?.cheese_press && inv["society:milk"]>reserve && !kept.includes("society:milk")) return "farm stock cheese_press society:milk";
      if (v.empty?.mayonnaise_machine && inv.egg>reserve && !kept.includes("egg")) return "farm stock mayonnaise_machine egg";
    }
  }
  if (mc.farmHand!==false && can("feed") && v.feed && inv["society:animal_feed"]) return "farm "+barnWork(brain,mc,b,v).jobs.join(" ");
  const nearby=!v.areaKey || Math.hypot(v.x-b.x,v.y-b.y,v.z-b.z)<=16;
  if (nearby && mc.shipHand!==false && mc.sunlitShip===true && v.bins && can("ship")) {
    const batch=brain.sunBatch?.get(key);
    if (batch && batch.at<=brain.engine.stateRaw.at && Date.now()-batch.at<300000 && batch.dim===b.dim) {
      for (const [id,n] of brain.shipAllItems(name,inv)) {
        const qty=Math.min(n-2,(inv[id]||0)-2,batch.items[id]||0);
        if (qty>0 && b.sell?.[id]>0 && /^[a-z0-9_:]+$/.test(id)) return "ship "+id+" "+qty;
      }
    }
  }
  // Rain/winter favour the water over the remaining sheltered or season-independent dry tiles.
  if (nearby && can("fish") && !fishSpotFailed(brain,key) && mc.hubFishing!==false && mc.modFishing!==true && v.water>=6 && v.fish>0 && has(rod) && !brain.engine.stateRaw.thunder) return "fish "+(wet || cold ? 4 : 2);
  if (mc.farmHand!==false && can("water") && v.dry && has(/watering_can$/)) return "farm water";
  return "";
}
export function markSunWork(brain,jobs,area) {
  for (const job of jobs) (brain.sunLast ||= new Map()).set(areaRole(area,job),Date.now());
}
export function sunReceipt(brain,me,ev) {
  if (ev.kind==="fish" && /^no open (?:water|lava)/.test(ev.reason)) {
    const b=brain?.bodyOf?.(me);
    if (b) (brain.dryFishing ||= new Map()).set(me,{at:Date.now(),dim:b.dim,x:b.x,y:b.y,z:b.z});
  } else if (ev.kind==="fish" && ev.count) brain?.dryFishing?.delete(me);
  const hand=brain?.hands?.get(me);
  if (hand?.sun && hand.kind==="farm" && ev.op && hand.id===Number(ev.op))
    markSunWork(brain,hand.jobs||[],hand.areaKey);
  // Nothing done, or something out of reach: the next one would only walk there for the same.
  if (hand?.sun && ev.kind==="farm" && hand.id===Number(ev.op) && !ev.reason &&
      (ev.state==="failed" || ev.notes?.some(t=>/닿지 않음/.test(t))))
    for (const job of hand.jobs||[]) (brain.sunRest ||= new Map()).set(areaRole(hand.areaKey,job),Date.now()+180000);
  if (ev.cycle || ev.delivered || !hand?.sun || !ev.op || hand.id!==Number(ev.op) || brain.mc().sunlitShip!==true) return;
  const items=ev.caught || ev.got;
  if (!items || !Object.keys(items).length || ev.reason==="stopped") return;
  (brain.sunBatch ||= new Map()).set(me,{at:Date.now(),dim:brain.bodyOf(me)?.dim,op:ev.op,items});
}

