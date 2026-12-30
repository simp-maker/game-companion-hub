// A completed deck can be one step of a larger project. Only extend a single,
// unambiguous rectangular floor drawn by its owner. No location is guessed.
import { bareName } from "./unfinished.mjs";

const platform = /(?:^|[^a-z])(?:platform|deck)(?:$|[^a-z])|발판|플랫폼|전망대|데크/i;
const rail = /(?:^|[^a-z])(?:railings?|rails?|fences?)(?:$|[^a-z])|난간|울타리/i;
const lamp = /\blanterns?\b|랜턴|등불/i;

export function platformWork(life,name,dim) {
  const key=name.toLowerCase(), project=life.projects?.[key], parts=project?.parts;
  const index=parts?.findIndex(p=>!p.done) ?? -1;
  if (index<1 || !platform.test(parts[index-1].text) || !rail.test(parts[index].text) || !dim) return null;
  const matches=(life.places || []).filter(p=>p.built && p.cleanup?.keep && !p.house && !p.prop && !p.unbuildOp && !p.gone &&
    String(p.owner).toLowerCase()===key && p.dim===dim && platform.test(bareName(p)) && p.site && p.parts?.length===1 && p.blocks?.length);
  if (matches.length!==1) return null;
  const row=matches[0], {x,z,w,d,facing}=row.site, y=row.y;
  const m=/^box ((oak|birch|spruce|jungle|acacia|dark_oak|mangrove|cherry|bamboo|warped|crimson)_(?:slab|planks)) (-?\d+) 0 (-?\d+) (-?\d+) 0 (-?\d+)$/i.exec(row.parts[0]);
  if (!m || ![x,y,z,w,d].every(Number.isInteger) || w<3 || d<3 || w>11 || d>11 ||
      !["north","south","east","west"].includes(facing)) return null;
  const dx=Math.abs(m[3]-m[5])+1, dz=Math.abs(m[4]-m[6])+1;
  if ((facing==="east" || facing==="west") ? (dx!==d || dz!==w) : (dx!==w || dz!==d)) return null;
  const floor=m[1], fence=m[2]+"_fence", recorded=new Map(row.blocks.map(b=>[b.slice(0,3).join(),b[3]]));
  const have=[], gaps=[], rails=[], lamps=[];
  function add(a,b,c,id,missing) {
    const p=[x+a,y+b,z+c], exists=recorded.get(p.join());
    (exists===id ? have : missing).push([...p,["="+id],0,0]);
  }
  const doorX=facing==="east"?w-1:facing==="west"?0:Math.floor(w/2);
  const doorZ=facing==="north"?0:facing==="south"?d-1:Math.floor(d/2);
  for(let i=0;i<w;i++) for(let k=0;k<d;k++) {
    add(i,0,k,floor,gaps);
    if ((i===0 || i===w-1 || k===0 || k===d-1) && !(i===doorX && k===doorZ)) add(i,1,k,fence,rails);
  }
  if (lamp.test(parts[index].text)) add(0,2,0,"lantern",lamps);
  if (gaps.length>w*d*.25) return null;
  return {row,project:project.text,index,step:parts[index].text,have,gaps,rails,lamps,fence,floor};
}

// Complete the floor and railing even when no lantern is available yet.
export function platformTodo(stage, inv, free) {
  const waitLight=!!stage.lamps.length && !free && !inv.lantern && (stage.gaps.length+stage.rails.length)>0;
  const cells=[...stage.have,...stage.gaps,...stage.rails,...(waitLight?[]:stage.lamps)];
  return {placed:stage.have.length,cells,waitLight};
}
export function finishPlatform(life,name,stage,ev) {
  const p=life.projects?.[name.toLowerCase()];
  if(ev.state!=="done" || ev.skipped || ev.placed!==stage.total || !Array.isArray(ev.blocks) || ev.blocks.length!==stage.total ||
      p?.text!==stage.project || p?.parts?.[stage.index]?.text!==stage.step) return false;
  const current=platformWork(life,name,ev.dim);
  if (!current || current.gaps.length || current.rails.length || current.lamps.length) return false;
  p.parts[stage.index].done=true;
  return true;
}
