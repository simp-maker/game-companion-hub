// Short-lived proposals belong to this loaded world. Only real encounters go into world-life.
import { Relationships } from "./relationships.mjs";
const lower = s => String(s || "").trim().toLowerCase();
const simple = /^(?:[a-z_]+_(?:planks|log|wool)|stone|cobblestone|stone_bricks|dirt|sand|glass|iron_ingot|copper_ingot|coal|torch|bread|carrot|potato|wheat|apple|cookie|stick|string|leather|paper|clay_ball|brick|flint|sugar_cane|bamboo)$/;
/** v0.170.0: what two companions can fish in together with the rods they carry ("" = nothing); lava first in the nether. */
export const lavaRod = (inv) => Object.keys(inv || {}).some((k) => /(?:^|:)lava_fishing_rod$/.test(k) && inv[k] > 0);
export const fishTogether = (invs, dim = "") => {
  const water = invs.every((v) => v?.fishing_rod), lava = invs.every(lavaRod);
  return lava && (!water || /the_nether$/.test(dim)) ? "lava" : water ? "water" : "";
};
const task = /^(?:(?:get|mine|collect|smelt|craft) (?:minecraft:)?[a-z0-9_]+ (?:[1-9]|[1-5]\d|6[0-4])|fish (?:[1-9]|10)(?: lava)?|harvest|plant|water|furnish|pickup_drops|come)$/;
const near = (p, q) => Math.hypot(p.x-q.x,p.z-q.z);
const reserve = id => id === "torch" ? 4 : /^(bread|apple|cookie|carrot|potato)$/.test(id) ? 3 : 1;

export class SocialLife {
  constructor(moments) {
    this.m = moments;
    this.relations = new Relationships(this);
    this.waits = new Map();
    this.visits = new Map();
    this.baselines = new Map();
    this.cool = new Map();
    this.active = null;
  }
  get b() { return this.m.b; }
  get e() { return this.m.e; }
  get life() { return this.b.store.life(); }
  note(text) { this.e.add({ kind: "event", type: "note", text }); }
  save() { this.b.store.saveLife(); this.e.emit("life", { life: this.life }); }
  remember(names, text, relationship=false) {
    const records = this.life.encounters ||= {};
    for (const name of names) {
      const k = lower(name);
      records[k] = [...(records[k] || []), { text: text.slice(0,150), at: Date.now(), ...(relationship ? {relationship} : {}) }].slice(-6);
    }
    this.save();
    this.note(text);
  }
  independent(k) {
    const c = this.b.present().find(c => lower(c.name) === k);
    return c && this.b.modeFor(c) !== "helper";
  }
  reset(k) {
    if (k && this.shared?.k===k) this.shared=null;
    if (!k || this.question?.k===k) this.question=null;
    if (!k) { this.cool.clear(); this.shared=null; }
    if (!k || this.paired(k)) this.active = null;
    for (const map of [this.waits, this.visits, this.baselines]) k ? map.delete(k) : map.clear();
  }
  paired(k) { return this.active?.keys.includes(k) || false; }
  live(k) { return this.b.bodyOf(k); }
  identity(name) { return this.b.present().find(c=>lower(c.name)===lower(name))?.id; }
  idle(k) {
    const b = this.b, o = b.orderOf(k), job = b.jobs.get(k);
    return this.live(k)?.busy === false && (!o || o.kind === "free") && !b.handBusy(k) &&
      !b.steps.get(k)?.list?.length && !this.m.resting(k) && !b.fixingNow?.has(k) &&
      (!job || b.jobEnded?.get(k) === job || (Date.now() - (b.jobAt.get(k) || 0) > 15_000 && !/^follow\b/.test(job)));
  }
  spare(k, id, kept = this.b.jobItems()[k], repayment=false) {
    if (!simple.test(id) || kept?.includes(id)) return 0;
    const p = this.life.projects?.[k];
    if (p?.text && [p.text, ...(p.parts || []).filter(x => !x.done).map(x => x.text)].some(t => lower(t).includes(id))) return 0;
    const owed=repayment ? 0 : (this.life.loans||[]).reduce((n,l)=>n+(lower(l.borrower)===k && l.item===id ? l.n : 0),0);
    return Math.max(0, Math.min(16, Number(this.live(k)?.inv?.[id] || 0) - reserve(id) - owed));
  }
  supplies(k) {
    if (!this.e.stateRaw?.peerDeals || !this.m.on("peerDeals") || !this.m.on("pocketGive")) return "";
    const kept=this.b.jobItems()[k] || [];
    return Object.keys(this.live(k)?.inv || {}).filter(id => simple.test(id)).slice(0,30)
      .map(id => [id,this.spare(k,id,kept)]).filter(x => x[1]).slice(0,6).map(([id,n]) => id+" x"+n).join(", ");
  }
  line(c) {
    const k = lower(c.name);
    if (this.b.modeFor(c) === "helper") return "";
    const life = this.life, r = life.routines?.[k], body = this.live(k), time = this.e.stateRaw?.time;
    const phase = time == null ? "" : time < 3000 || time > 23000 ? "early" : time < 12500 ? "day" : "night";
    const home = this.home(k), fav = Object.values(life.haunts?.[k] || {}).sort((a,b) => b.count-a.count)[0];
    const q=this.question, activity=this.m.playerActivity(this.m.user());
    const food=Object.entries(body?.inv || {}).reduce((n,[id,count])=>n+(/^(bread|apple|carrot|cooked_\w+|baked_potato)$/.test(id)?count:0),0);
    const cues = [phase, r ? (this.e.modHunger?.()===false && /ration|cooking|비축|식량/i.test(r.hobby) ? "likes "+r.favorite+", active "+r.rhythm : "hobby "+r.hobby+", likes "+r.favorite+", active "+r.rhythm+", wants "+r.wish) : "choose a routine",
      this.e.modHunger?.() !== false && body?.inv && food<3 ? "low on food" : "", body?.toolLeft!=null && body.toolLeft<=12 ? "held tool almost worn out" : "",
      this.b.modeFor(c)==="friend" && activity ? "If available offer a joint activity matching "+activity : "",
      q?.k===k ? "Your recent question to the player: "+q.topic+". Respect a refusal and move on. Never take their items." : "",
      this.shared?.k===k && this.shared.until>Date.now() ? "Agreed outing with the player: "+this.shared.topic : "",
      r && phase === r.rhythm ? "good time for your hobby" : r && phase === "night" ? "consider home or rest" : "",
      body?.health <= 10 ? "recover first" : body?.free === 0 ? "make room" : "",
      home ? "home "+home.name+" at "+home.x+" "+home.z : "",
      fav && fav.count >= 2 ? "frequent place "+fav.name : "",
      this.waits.has(k) ? "pending "+JSON.stringify(this.waits.get(k).promise?.lines || this.waits.get(k).resume?.lines) : "",
      this.paired(k) ? this.active.desc+" ("+this.active.state+")" : "",
      this.relations.line(k),
      ...(this.life.loans||[]).filter(l=>[l.borrower,l.lender].map(lower).includes(k)).map(l=>l.borrower+" owes "+l.lender+" "+l.item+" x"+l.n+" (repayment automatic; replenish spare stock, do not give manually)"),
      ...(life.encounters?.[k] || []).filter(x=>!x.relationship || this.relations.enabled()).slice(-2).map(x => x.text)];
    return c.name+" — "+cues.filter(Boolean).join("; ");
  }
  askPlayer(name,action,target) {
    const k=lower(name), p=this.live(k), now=Date.now(), cur=this.e.stateRaw;
    if (this.question || !this.idle(k) || this.cool.get("player")>now || p.dim!==cur.dimension || !(near(p,cur)<=32)) return null;
    const invite=action==="invite_player";
    const m=invite ? /^(fish|farm|explore|mine|build)$/.exec(target) : /^([a-z_]+) ([1-9]|1[0-6])$/.exec(target);
    if (!m || (!invite && !simple.test(m[1]))) return null;
    this.question={k,topic:target,invite,item:m[1],n:Number(m[2]||0),dim:p.dim,until:now+35_000,at:now};
    this.cool.set("player",now+180_000);
    this.note(name+" · "+(invite?"같이 하자고 제안":"플레이어에게 부탁")+" · "+target);
    return "";
  }
  playerSaid(text) {
    const q=this.question;
    if (!q || Date.now()>q.until) return;
    const s=lower(text).replace(/[.?!~]+$/,"");
    if (/^(아니|싫어|없어|없다|다음에|나중에|안돼|안 돼|no|nope|later)$/.test(s)) q.until=Date.now();
    else if (/^(응|ㅇㅇ|그래|좋아|콜|가자|하자|알겠어|줄게|yes|ok|sure)$/.test(s)) {
      if (q.invite) {
        this.shared={...q,until:Date.now()+600_000};
        this.question=null;
      } else q.until=q.at+90_000;
    }
  }
  playerTick() {
    const q=this.question, now=Date.now();
    if (q && (now>=q.until || !this.m.freeBody(q.k) || this.live(q.k)?.dim!==q.dim || !this.idle(q.k))) {
      this.question=null;
      if (!q.invite && this.m.freeBody(q.k) && this.idle(q.k) && this.live(q.k)?.dim===q.dim && !this.waits.has(q.k)) {
        const n=q.n-(Number(this.live(q.k)?.inv?.[q.item])||0);
        if (n>0) {
          const lines=q.item==="glass" ? ["get sand "+n,"smelt sand "+n] : ["get "+q.item+" "+n];
          const home=this.home(q.k);
          if (home && near(home,this.live(q.k))<=96 && Math.abs(home.y-this.live(q.k).y)<=10) lines.push("goto "+Math.floor(home.x)+" "+Math.floor(home.z));
          this.waits.set(q.k,{resume:{lines,dim:q.dim,project:this.life.projects?.[q.k]?.text,until:now+300_000}});
        }
      }
    }
    const outing=this.shared;
    if (!outing) return;
    const p=this.live(outing.k), cur=this.e.stateRaw;
    if (!p || now>outing.until || p.dim!==cur.dimension || !this.independent(outing.k)) { this.shared=null; return; }
    if (near(p,cur)>10 || Math.abs(p.y-cur.y)>6 || now-outing.at<15_000) return;
    const job=this.b.jobs.get(outing.k)||this.b.hands.get(outing.k)?.kind||"";
    const match={mine:/mine|stairs|dig/,explore:/follow|goto|explore/,fish:/fish/,build:/build|blocks|furnish/,farm:/farm|plant|harvest/};
    if (match[outing.topic]?.test(job) && !outing.recorded) {
      outing.recorded=true;
      const place=this.life.places.find(x=>x.dim===p.dim && near(x,p)<16);
      this.remember([outing.k],this.m.user()+"와 함께한 활동 · "+outing.topic+" · "+(place?.name||[p.x,p.z].join(", ")));
    }
  }
  home(k) { return this.life.places?.filter(p => p.built && lower(p.owner) === k && p.dim === this.live(k)?.dim).sort((a,b) => b.at-a.at)[0]; }
  visit(k, place) {
    const p = this.m.freeBody(k);
    if (!p || !place || p.dim !== place.dim || ![place.x,place.y,place.z].every(Number.isFinite) || Math.abs(place.y-p.y)>10 || near(p,place)>96 || near(p,place)<5) return null;
    const command = "goto "+Math.floor(place.x)+" "+Math.floor(place.z);
    this.visits.set(k,{ place, command, until: Date.now()+180_000 });
    return command;
  }
  // Save only bounded, repeatable work. Item moves and construction are never replayed.
  start(k, command) {
    if (/^stop\b/.test(command)) this.reset(k);
    const m = /^(get|collect|mine) (?:minecraft:)?(\w+) (\d+)$/.exec(command);
    if (m) this.baselines.set(k,{ command, id:m[2], total:Number(this.live(k)?.inv?.[m[2]] || 0)+Number(m[3]) });
    else this.baselines.delete(k);
  }
  defer(k, answer) {
    const lines = [].concat(answer.promise || []).map(x => String(x).trim());
    if (!lines.length || lines.length > 4 || !lines.every(x => task.test(x)) || !this.independent(k) || !this.live(k)?.dim || this.waits.get(k)?.promise) return false;
    const rec = this.waits.get(k) || {};
    rec.promise = { lines, dim:this.live(k).dim, until:Date.now()+600_000, who:this.b.embodied().find(c=>lower(c.name)===k)?.id };
    this.waits.set(k,rec);
    this.note(k+" · 나중에 하기로 한 일 등록 · "+lines.join(" → "));
    return true;
  }
  // Only unstarted, bounded promises can cross a clean logout. Never restore an offer or inventory operation.
  promises() {
    return Object.fromEntries([...this.waits].filter(([,r])=>r.promise?.until>Date.now()).map(([k,r])=>[k,r.promise]));
  }
  restorePromises(saved) {
    if (!Number.isFinite(saved.at) || saved.at>Date.now()) return;
    for (const [k,t] of Object.entries(saved.promises || {})) {
      const c=this.b.embodied().find(c=>lower(c.name)===k && c.id===t?.who);
      if (!c || !t?.who || this.b.modeFor(c)==="helper" || this.b.isDismissed?.(k) || this.waits.has(k) || (this.b.jobAt.get(k)||0)>saved.at ||
          !t.dim || !(t.until>Date.now() && t.until<=saved.at+600_000) || !Array.isArray(t.lines) ||
          !t.lines.length || t.lines.length>4 || !t.lines.every(s=>typeof s==="string" && task.test(s))) continue;
      this.waits.set(k,{promise:t});
    }
  }
  interrupt(k, cmd) {
    if (this.question?.k===k) this.question=null;
    if (/^(stop|idle)\b/i.test(cmd)) { this.reset(k); return; }
    if (this.paired(k) && this.active.state !== "sent") this.active = null;
    const b=this.b, old=b.jobs.get(k), plan=b.steps.get(k), rec=this.waits.get(k) || {};
    delete rec.promise;
    if (!rec.resume) this.waits.delete(k);
    if (!this.independent(k) || rec.resume || !old || old===cmd || b.jobEnded?.get(k)===old || b.handBusy(k) ||
        (plan?.source || b.lastSource.get(k)) !== "free" || !this.live(k)?.dim) return;
    const lines = [old,...(plan?.list || [])];
    if (!task.test(old) || lines.length>12 || !lines.every(s=>task.test(s) || /^goto -?\d+ (?:-?\d+ )?-?\d+$/.test(s))) return;
    const base=this.baselines.get(k);
    rec.resume = { lines, base:base?.command===old ? base : null, dim:this.live(k).dim, until:Date.now()+1200_000, project:this.life.projects?.[k]?.text };
    this.waits.set(k,rec);
  }
  runWaits() {
    const b=this.b, now=Date.now();
    for (const [k,rec] of this.waits) {
      const c=b.present().find(x => lower(x.name)===k);
      const type=rec.promise ? "promise" : "resume", t=rec[type];
      if (!t || now>=t.until || (type==="resume" && t.project!==this.life.projects?.[k]?.text)) {
        delete rec[type]; if (!rec.resume) this.waits.delete(k); continue;
      }
      // A saved companion may spawn several ticks after the world has loaded.
      if (!c && t.who && !b.isDismissed?.(k)) continue;
      if (!c || !this.independent(k) || (t.who && c.id!==t.who)) { this.reset(k); continue; }
      if (this.paired(k) || !this.idle(k) || this.live(k)?.dim!==t.dim || now-(b.playerLine?.at||0)<5000 || b.match?.now || b.resumeFor?.has(k) || b.typingTurns.has(k)) continue;
      delete rec[type]; if (!rec.resume) this.waits.delete(k);
      const lines=t.lines.slice();
      if (t.base && this.live(k)?.inv) {
        const left=t.base.total-Number(this.live(k).inv[t.base.id]||0);
        if (left<=0) lines.shift();
        else lines[0]=lines[0].replace(/\d+$/,String(Math.min(Number(lines[0].split(" ").pop()),left)));
      }
      if (!lines.length) continue;
      const source=type==="promise" ? "player" : "free";
      const valid=b.turnGuard(k), stamp=b.jobVersions?.get(k);
      const opts={source,scheduled:true,beforeNote:()=>valid() && stamp===b.jobVersions?.get(k)};
      const command=lines.shift();
      const result=b.serve(c.name,{command,steps:lines,message:""}, {},null,opts);
      Promise.resolve(result).then(r=>{
        const cmd=JSON.parse(r.text).command;
        if (!valid() || b.jobVersions?.get(k)!==opts.notedVersion) return;
        if (cmd) this.e.pushOp({op:"cmd",name:c.name,line:cmd,started:b.jobAt.get(k)});
        if (cmd || b.handBusy(k)) this.note(c.name+(type==="promise" ? " · 약속 실행" : " · 중단했던 일 재개")+" · "+command);
      }).catch(e=>this.m.log("scheduled job: "+e.message));
    }
  }

  propose(name, action, args) {
    const [target, item, n, give, count, ...junk] = args.split(/\s+/);
    const me=lower(name), peer=this.m.peers(me).find(p=>p.name===this.b.resolve(target)?.name);
    const now=Date.now(), mc=this.m.mc();
    if (!peer || this.active || this.e.stateRaw?.hostile || this.b.playerWaiting() || !this.m.can("proposal",60) || this.b.along.pend.has(peer.other) ||
        !this.idle(me) || this.waits.has(me) || this.waits.has(peer.other) || this.m.resting(peer.other) || !this.e.stateRaw?.peerDeals) return null;
    const names=[name,peer.name], keys=names.map(lower), pair=keys.slice().sort().join("|");
    if (this.cool.get(pair)>now || this.b.orderOf(peer.other)?.kind==="follow") return null;
    const a={names,keys,action,pair,at:now,until:now+45_000,state:"asked",dim:peer.q.dim,guards:names.map(n=>this.b.turnGuard(n))};
    if (action==="invite_peer") {
      const what=lower(item);
      if (!["fish","rest","show","explore"].includes(what)) return null;
      a.what=what;
      if (what==="explore") {
        const place=this.life.places.find(p=>lower(p.name)===lower(args.split(/\s+/).slice(2).join(" ")) && p.dim===a.dim);
        if (!place || ![place.x,place.y,place.z].every(Number.isFinite) || near(this.live(me),place)>80 || near(this.live(me),place)<10 || Math.abs(place.y-peer.q.y)>10) return null;
        a.dest={x:Math.floor(place.x),z:Math.floor(place.z)};
        a.desc="같이 탐험 · "+place.name;
      } else {
        if (n || (what==="fish" && (!mc.hubFishing || mc.modFishing || !(a.liquid=fishTogether(keys.map(k=>this.live(k)?.inv),a.dim))))) return null;
        const p=this.life.projects?.[me];
        if (what==="show" && !p?.text) return null;
        a.desc=what==="show" ? "프로젝트 구경 · "+p.text : what==="fish" ? (a.liquid==="lava" ? "함께 용암 낚시" : "함께 낚시") : "같이 쉬기";
      }
    } else {
      if (!this.m.on("pocketGive") || !this.m.on("peerDeals") || junk.length || !/^(?:[1-9]|1[0-6])$/.test(n) || this.spare(peer.other,item)<+n) return null;
      a.want=[item,+n]; a.desc=item+" ×"+n+" 부탁";
      if (action==="borrow_peer") {
        if (give || !this.e.stateRaw.peerLoans || !this.m.on("peerLoans") || this.life.loanPending || (this.life.loans||[]).some(l=>keys.includes(lower(l.borrower)) || keys.includes(lower(l.lender)))) return null;
        a.loan={borrower:name,lender:peer.name,item,n:+n,ids:names.map(n=>this.identity(n))};
        if (!a.loan.ids.every(Boolean)) return null;
        a.desc=item+" ×"+n+" 빌리기";
      } else if (action==="swap_with") {
        if (!/^(?:[1-9]|1[0-6])$/.test(count) || item===give || this.spare(me,give)<+count) return null;
        a.pay=[give,+count]; a.desc=item+" ×"+n+" 받기 ↔ "+give+" ×"+count+" 주기";
      } else if (give) return null;
    }
    const text=name+" asks you directly: "+(a.want ? "give them "+a.want.join(" x")+(a.pay ? " in exchange for their "+a.pay.join(" x") : a.loan ? " as a loan, to be returned when spare at a later meeting" : " as a favor") : a.desc)+
      '. Decide based on your own resources, plans and bond. Reply only {"decision":"accept" or "later" or "decline","message":"one natural line addressed to them"}. Later means you agree to meet after your current work within three minutes. No command or claims of completion.';
    if (!this.m.say(peer.name,"proposal",text,{slot:"main",meta:{offer:a},head:name+" · "+a.desc})) return null;
    this.active=a;
    this.cool.set(pair,now+180_000);
    this.m.mark("proposal");
    this.note(names.join(" → ")+" · 제안 · "+a.desc);
    return "";
  }
  valid(a) {
    return this.active===a && Date.now()<a.until && a.guards.every(g=>g()) && !this.e.worldAsk && !this.b.match?.now &&
      (!a.loan || (this.m.on("peerLoans") && this.e.stateRaw?.peerLoans)) && a.keys.every(k=>this.m.freeBody(k)?.dim===a.dim) && !this.e.stateRaw?.hostile;
  }
  answer(k,a,decision) {
    if (!a || !this.valid(a) || a.state!=="asked" || k!==a.keys[1] || this.b.playerWaiting()) return false;
    if (decision!=="accept" && decision!=="later") {
      this.active=null;
      if (decision==="decline") {
        const fact=a.names[1]+"이(가) "+a.names[0]+"의 제안을 거절함 · "+a.desc;
        this.remember(a.names,fact);
        this.relations.incident(a.names,fact);
      }
      return decision==="decline";
    }
    a.state="agreed"; a.after=Date.now()+(decision==="later" ? 15_000 : 0);
    a.until=Date.now()+180_000;
    this.note(a.names.join(" · ")+" 약속 · "+a.desc);
    this.advance();
    return true;
  }
  walk(a,i,dest) {
    const k=a.keys[i], line="goto "+Math.floor(dest.x)+" "+Math.floor(dest.z);
    if (!this.idle(k) || !this.e.pushOp({op:"cmd",name:a.names[i],line})) return false;
    this.b.note(k,line); this.b.lastSource.set(k,"free");
    a.walk ||= {};
    a.walk[k]=line;
    return true;
  }
  advance() {
    const a=this.active;
    if (!a) return;
    if (a.state==="sent") { if (Date.now()>a.until) this.active=null; return; }
    if (!this.valid(a)) { this.active=null; return; }
    if (a.state==="asked" || Date.now()<a.after || this.b.playerWaiting()) return;
    const [k,j]=a.keys, p=this.live(k), q=this.live(j), d=Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z);
    const finish=()=>{ this.active=null; this.remember(a.names,a.names.join(" · ")+" · "+a.desc); this.relations.incident(a.names,a.desc,"kindness"); };
    if (a.state==="exploring") {
      if (near(p,a.dest)<=4 && near(q,a.dest)<=6 && d<=7) { finish(); return; }
      if (d>7 && d<=32 && this.idle(j)) this.walk(a,1,p);
      return;
    }
    if (d>Math.min(6,Number(this.m.mc().giveRange??6))) {
      if (d<=32 && !a.walk && this.idle(k) && this.idle(j)) this.walk(a,0,q);
      return;
    }
    if (!this.idle(k) || !this.idle(j)) return;
    if (a.what==="explore") {
      if (this.walk(a,0,a.dest)) { a.state="exploring"; a.until=Date.now()+240_000; }
      return;
    }
    if (a.what==="rest" || a.what==="show") {
      for (const key of a.keys) this.m.breaks.set(key,Date.now()+(a.what==="rest"?60:30)*1000);
      this.e.writeCfg?.();
      this.e.act?.(a.names[0],a.what==="show"?"victory":"wave");
      this.e.act?.(a.names[1],"nod");
      finish(); return;
    }
    if (a.want && (!this.m.on("pocketGive") || !this.m.on("peerDeals") || this.spare(j,a.want[0],undefined,a.repay)<a.want[1] || (a.pay && this.spare(k,a.pay[0])<a.pay[1]))) { this.active=null; return; }
    if (a.what==="fish" && (!this.m.on("hubFishing") || this.m.mc().modFishing)) { this.active=null; return; }
    const op=this.e.pushOp({op:"peerAct",from:a.names[0],to:a.names[1],dim:a.dim,fish:a.what==="fish",...(a.liquid==="lava" && {liquid:"lava"}),loan:!!a.loan,want:a.want,pay:a.pay,until:Date.now()+12_000});
    if (!op) { this.active=null; return; }
    a.state="sent"; a.op=op; a.until=Date.now()+20_000;
    // Never replay an inventory change on silence, timeout or reconnect.
    if (a.loan) {
      this.life.loanPending={op,at:Date.now(),names:a.names,loan:a.loan,repay:!!a.repay,desc:a.desc};
      this.save();
    }
  }
  repayTick() {
    if (this.active || !this.life.loans?.length || this.life.loanPending || !this.m.on("peerLoans") || !this.m.on("peerDeals") ||
        !this.m.on("pocketGive") || !this.e.stateRaw?.peerDeals || !this.e.stateRaw.peerLoans || this.b.match?.now || this.b.playerWaiting() || this.e.stateRaw.hostile) return;
    const now=Date.now();
    for (const loan of this.life.loans) {
      const names=[loan.lender,loan.borrower], keys=names.map(lower);
      if (now<loan.next || names.some((n,i)=>!loan.ids[1-i] || this.identity(n)!==loan.ids[1-i] ||
          !this.m.freeBody(keys[i]) || !this.idle(keys[i]) || this.waits.has(keys[i]) || this.b.along.pend.has(keys[i]))) continue;
      const peer=this.m.peers(keys[0]).find(x=>x.other===keys[1]);
      if (!peer || peer.d>Math.min(6,Number(this.m.mc().giveRange??6))) continue;
      loan.next=now+120000;
      if (this.spare(keys[1],loan.item,undefined,true)<loan.n) {
        loan.missed=(loan.missed||0)+1;
        if (loan.missed===3) this.relations.incident(names,loan.borrower+" · "+loan.item+" ×"+loan.n+" 반납할 여분이 세 번 만나는 동안 부족했음","delay");
        this.save();
        continue;
      }
      this.active={names,keys,loan,repay:true,want:[loan.item,loan.n],dim:peer.q.dim,desc:loan.item+" ×"+loan.n+" 반납",
        state:"agreed",after:now,until:now+15000,guards:names.map(n=>this.b.turnGuard(n))};
      return;
    }
  }
  confirmLoan(op,moved) {
    const p=this.life.loanPending;
    if (!p || op!==p.op || typeof moved!=="boolean" || !(Date.now()-p.at>=60000) || this.e.worldAsk) return false;
    this.report({op,from:p.names[0],to:p.names[1],ok:moved},true);
    return true;
  }
  report(ev,manual=false) {
    const p=this.life.loanPending;
    if (p && Number(ev.op)===p.op && ev.from===p.names[0] && ev.to===p.names[1]) {
      if (this.active?.op===p.op) this.active=null;
      delete this.life.loanPending;
      if (ev.ok!==true) { this.save(); this.note(p.desc+" 실패 · 물건 이동 없음"); return; }
      const loans=this.life.loans ||= [];
      if (p.repay) this.life.loans=loans.filter(l=>l.id!==p.loan.id);
      else loans.push({...p.loan,id:p.op,at:Date.now(),next:Date.now()+300000});
      const fact=p.names[1]+" → "+p.names[0]+" · "+p.desc+" 완료"+(manual?" (플레이어 확인)":"");
      this.remember(p.names,fact);
      this.relations.incident(p.names,fact,"kindness");
      return;
    }
    const a=this.active;
    if (!a || a.state!=="sent" || Number(ev.op)!==a.op || ev.from!==a.names[0] || ev.to!==a.names[1]) return;
    this.active=null;
    if (!ev.ok) { this.note(a.names.join(" · ")+" · 약속을 실행하지 못함 · "+a.desc); return; }
    if (a.what==="fish") for (const k of a.keys) {
      if (!this.b.handBusy(k) && !this.b.isDismissed(k)) {
        this.b.hands.set(k,{kind:"fish",id:a.op,at:Date.now(),lava:a.liquid==="lava"}); this.b.lastSource.set(k,"free");
      }
    }
    this.remember(a.names,a.names.join(" → ")+" · "+a.desc+(a.what==="fish"?" 시작":" 완료"));
    this.relations.incident(a.names,a.desc,"kindness");
  }
  tick() {
    if (this.e.worldAsk || !this.e.stateRaw || Date.now()-this.e.stateRaw.at>30_000) return;
    this.playerTick();
    this.repayTick();
    this.advance();
    this.relations.tick();
    for (const [k,v] of this.visits) {
      const p=this.live(k);
      if (Date.now()>v.until || !p || p.dim!==v.place.dim || this.b.jobs.get(k)!==v.command || !this.life.places.includes(v.place)) { this.visits.delete(k); continue; }
      if (near(p,v.place)>5 || Math.abs(p.y-v.place.y)>6) continue;
      this.visits.delete(k);
      const row=(this.life.haunts ||= {})[k] ||= {}, id=String(v.place.id||v.place.name);
      if (!Object.hasOwn(row,id) && Object.keys(row).length>=12) delete row[Object.keys(row).sort((a,b)=>row[a].at-row[b].at)[0]];
      if (["__proto__","constructor","prototype"].includes(id)) continue;
      row[id]={name:v.place.name,at:Date.now(),count:(row[id]?.count||0)+1};
      this.remember([k],k+" · "+v.place.name+" 방문");
    }
    if (!this.b.playerWaiting() && !this.e.stateRaw.hostile) this.runWaits();
  }
}
