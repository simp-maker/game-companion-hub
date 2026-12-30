// Only a witnessed event can start a disagreement. The two perspectives stay separate.
const key = name => name.toLowerCase();
const pair = names => names.map(key).sort().join("|");
const minute = 60_000;
export class Relationships {
  constructor(social) { this.s = social; }
  get rows() { return this.s.life.tensions ||= {}; }
  enabled() { return this.s.m.on("peerConflict") && this.s.m.on("freeActivities"); }
  between(a,b) {
    if (!this.enabled()) return null;
    const row=this.rows[pair([a,b])];
    return row && row.stage!=="consider" && row.stage!=="settled" ? row : null;
  }
  line(k) {
    if (!this.enabled()) return "";
    return Object.values(this.rows).filter(r=>r.names.some(n=>key(n)===k) && r.stage!=="consider" &&
      (r.stage!=="settled" || r.resolved && Date.now()-r.at<86400000)).slice(-3)
      .map(r=>r.names.join(" / ")+": "+r.event+" · "+(r.stage==="settled"?"made up":r.stage==="offer"?"repair offered, not yet accepted":"hurt feelings")+" · "+r.last).join("; ");
  }
  incident(names,event,kind="decline") {
    if (!this.enabled() || names.length!==2 || !names.every(n=>n && this.s.independent(key(n))) || key(names[0])===key(names[1])) return;
    const id=pair(names), old=this.rows[id], now=Date.now();
    if (kind==="kindness") {
      if (old?.stage==="hurt" || old?.stage==="offer") {
        old.kindness=event; old.next=Math.min(old.next,now+minute); old.attempts=0;
        this.s.save();
      }
      return;
    }
    if (old && (old.stage!=="settled" && !(old.stage==="consider" && now-old.at>10*minute) || now-old.at<15*minute)) return;
    for (const [k,r] of Object.entries(this.rows)) if (now-r.at>86400000 && ["settled","consider"].includes(r.stage)) delete this.rows[k];
    this.rows[id]={names,event,kind,at:now,stage:"consider",speaker:0,next:now+15000,attempts:0};
    this.s.save();
  }
  valid(p) {
    const s=this.s, r=p?.row;
    if (!r || !this.enabled() || this.rows[pair(r.names)]!==r || p.stage!==r.stage || p.next!==r.next ||
        Date.now()>p.until || !p.guards.every(g=>g()) || s.b.playerWaiting() || s.b.match?.now || s.e.stateRaw?.hostile) return false;
    const bodies=r.names.map(n=>s.m.freeBody(key(n)));
    return bodies.every((b,i)=>b && !b.hostile && s.idle(key(r.names[i])) && !s.paired(key(r.names[i])) && !s.waits.has(key(r.names[i]))) &&
      bodies[0].dim===bodies[1].dim && Math.hypot(...["x","y","z"].map(k=>bodies[0][k]-bodies[1][k]))<=7;
  }
  tick() {
    const s=this.s, now=Date.now();
    if (!this.enabled() || !s.m.can("feelings",60)) return;
    for (const r of Object.values(this.rows)) {
      if (r.stage==="settled" || r.next>now || r.attempts>=3 || (r.stage==="consider" && now-r.at>10*minute)) continue;
      const name=r.names[r.speaker], other=r.names[1-r.speaker];
      if (r.names.some(n=>s.b.along.pend.has(key(n)))) continue;
      const p={row:r,stage:r.stage,next:r.next,guards:r.names.map(n=>s.b.turnGuard(n)),until:now+45000};
      if (!this.valid(p)) continue;
      const bond=Object.entries(s.life.bonds?.[key(name)]||{}).find(([n])=>key(n)===key(other))?.[1]?.text;
      const choice = r.stage==="consider"
        ? "Choose leave by default. A fair refusal or loss is normal, especially among friends. Only choose hurt for a genuine sore point in your personality or history. Friendly banter is not hurt."
        : r.stage==="hurt" ? "Choose repair to clear the air in your own way (apology, practical olive branch or candid explanation), or leave if not ready."
        : "They reached out. Choose forgive only if their words actually work for you. Otherwise leave it open.";
      const text="A private moment with "+other+". Use your character, pride, patience and your own relationship ("+(bond||"not established")+"). Facts: "+
        [r.event,r.last,r.kindness].filter(Boolean).join(" / ")+". "+choice+
        ' Reply JSON {"feeling":"leave","message":""} or the chosen feeling and one short in-character line to them. No command, hostility, invented motives or pressure on the player.';
      if (!s.m.say(name,"feelings",text,{slot:"main",meta:{feeling:p},head:name+" · "+other})) continue;
      s.m.mark("feelings");
      p.next=r.next=now+3*minute;
      r.attempts++;
      s.save();
      return;
    }
  }
  answer(k,p,choice,message) {
    if (!this.valid(p)) return false;
    const r=p.row, name=r.names[r.speaker], now=Date.now();
    if (key(name)!==k) return false;
    if (choice==="leave") {
      if (r.stage==="consider") { r.stage="settled"; r.at=now; }
      else { r.next=now+10*minute; if (r.stage==="hurt") r.speaker=1-r.speaker; }
      this.s.save();
      return false;
    }
    if (!message?.trim() || choice!==({consider:"hurt",hurt:"repair",offer:"forgive"})[r.stage]) return false;
    r.stage={hurt:"hurt",repair:"offer",forgive:"settled"}[choice];
    r.at=now; r.speaker=1-r.speaker; r.attempts=0; r.next=now+(choice==="hurt"?3:1)*minute;
    r.last=name+" · "+message.slice(0,110);
    if (choice==="forgive") r.resolved=true;
    this.s.remember(r.names,r.names.join(" · ")+" · "+({hurt:"서운함을 표현함",repair:"화해를 청함",forgive:"화해함"})[choice]+" · "+r.last,true);
    return true;
  }
}
