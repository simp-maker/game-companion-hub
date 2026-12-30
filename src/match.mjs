export function matchStyle(c) {
  if (["bold", "careful", "nimble", "steady"].includes(c.matchStyle)) return c.matchStyle;
  const sheet = String(c.sheet || "");
  const patterns = [
    ["careful", /신중|침착|겁이|소심|조심|방어적|cautious|patient|careful|timid|defensive/gi],
    ["nimble", /민첩|날렵|장난|약삭|재빠|장꾸|playful|agile|trickster|sneaky|nimble/gi],
    ["bold", /저돌|과감|용감|다혈질|공격적|승부욕|직진|bold|reckless|brave|aggressive|competitive/gi],
  ];
  let style = "steady", best = 0;
  for (const [id, re] of patterns) {
    const count = (sheet.match(re) || []).length;
    if (count > best) { style = id; best = count; }
  }
  return style;
}

export class Match {
  constructor(brain) { this.b = brain; this.now = null; this.said = new Map(); }
  get e() { return this.b.engine; }
  mc() { return this.b.store.config.game.minecraft; }
  user() { return this.b.store.config.userName || this.e.gameStatus?.playerName || "the player"; }
  log(t) { this.e.log?.("hub", t); }

  /** Fighting now (prep time of a battle royale does not count: then they gear up on their own). */
  busy(name) {
    const m = this.now;
    if (!m || (m.kind === "br" && m.phase === "prep")) return false;
    return m.alive.has(String(name || "").toLowerCase());
  }
  inMatch(name) { return Boolean(this.now?.alive.has(String(name || "").toLowerCase())); }

  /** Chat: "!배틀로얄 10 200 참가", "!스모 참가", "!경기 끝". Returns the text to show (or ""). */
  command(kind, arg) {
    arg = String(arg || "").trim();
    if (/^(stop|끝|그만|취소|end)/i.test(arg) || kind === "stop") return this.stop() ? "" : "§7[허브] 하는 경기가 없어요§r";
    if (this.now) return `§7[허브] 이미 ${this.now.kind === "sumo" ? "스모" : "배틀로얄"} 중이에요 (!경기 끝)§r`;
    const st = this.e.stateRaw;
    if (!st || !Number.isFinite(st.x)) return "§7[허브] 내 위치를 아직 몰라요 (게임 연결 스크립트 업데이트 필요)§r";
    const mc = this.mc();
    const all = this.b.embodied().filter((c) => !this.b.isDismissed?.(c.name));
    const nums = [], chosen = new Set();
    let join = mc.matchJoin === true, everyone = false;
    for (const token of arg.split(/[\s,，]+/).filter(Boolean)) {
      if (/^(참가|참여|나도|같이|join|me)$/i.test(token)) { join = true; continue; }
      if (/^(관전|구경|watch)$/i.test(token)) { join = false; continue; }
      if (/^(다|모두|전부|전원|all)$/i.test(token)) { everyone = true; continue; }
      if (/^\d+$/.test(token) && nums.length < (kind === "sumo" ? 1 : 2)) { nums.push(Number(token)); continue; }
      const word = token.replace(/^@/, "").toLowerCase();
      const c = all.find(x => x.name.toLowerCase() === word) || all.find(x => String(x.aliases || "").toLowerCase().split(/[,\n]+/).some(a => a.trim() === word));
      if (!c) return "§7[허브] 참가할 수 없는 이름 또는 옵션이에요. " + token + " · 가능한 동료 " + all.map(x => x.name).join(", ") + "§r";
      chosen.add(c);
    }
    const players = all.filter(c => everyone || (chosen.size ? chosen.has(c) : c.matchPlay !== false));
    let op;
    if (kind === "sumo") {
      const r = Math.max(3, Math.min(20, nums[0] || Number(mc.sumoRadius) || 5));
      op = { op: "match", action: "start", kind: "sumo", r, prepMs: 5000, cx: st.x, cy: Math.floor(st.y), cz: st.z };
    } else {
      const prep = Math.max(0, Math.min(120, nums[0] ?? Number(mc.matchPrepMin ?? 10)));
      const r = Math.max(16, Math.min(600, nums[1] || Number(mc.matchRadius) || 150));
      op = { op: "match", action: "start", kind: "br", r, rEnd: Math.min(r, Math.max(3, Number(mc.matchEndRadius) || 8)), prepMs: Math.max(5000, prep * 60_000), shrinkMs: Math.max(1, Number(mc.matchShrinkMin) || 10) * 60_000, cx: st.x, cy: Math.floor(st.y), cz: st.z };
    }
    if (players.length + (join ? 1 : 0) < 2) return "§7[허브] 경기할 동료가 모자라요 (동료 2명 이상, 또는 '참가'로 나도 같이)§r";
    op.players = players.map((c) => c.name);
    op.styles = players.map(matchStyle);
    op.rally = true;
    op.recall = mc.allowTeleport !== false;
    op.player = join;
    this.now = { kind: op.kind, phase: "prep", id: 0, alive: new Set([...players.map((c) => c.name.toLowerCase()), ...(join ? ["@player"] : [])]), names: players.map((c) => c.name), join, out: [], r: op.r, cx: Math.round(st.x), cz: Math.round(st.z), at: Date.now(), prepMs: op.prepMs };
    // v0.61.2: who was following the player before the match (only they follow again after it)
    this.now.followed = (this.b.following?.() || []).map((n) => String(n).toLowerCase());
    const id = this.e.pushOp(op);
    if (!id) { this.now = null; return "§7[허브] 경기 요청을 게임에 전달하지 못했어요. 게임 연결을 확인해 주세요.§r"; }
    Object.assign(this.now, { id, phase: "rally", op, players });
    const label = kind === "sumo" ? "스모" : "데스매치(배틀로얄)";
    const text = `${label} 집합 · ${op.players.join(", ")}${join ? " + " + this.user() : " · 나는 관전"} · 반경 ${op.r}칸 · ${kind === "br" ? "준비 " + (op.prepMs < 60000 ? "5초" : op.prepMs / 60000 + "분") : "집합 후 5초"}`;
    this.log("match: " + text + " · " + op.styles.join(", "));
    this.e.add?.({ kind: "event", type: "note", text });
    return "§6[허브] " + text + "§r";
  }
  // Track individual preparation requests. A later chat event can displace any one of them.
  prepWatch(cur) {
    const m = this.now, now = Date.now();
    if (m?.phase !== "prep" || !m.prep || now + 5000 >= m.at + m.prepMs) return;
    for (const [me, r] of m.prep) {
      const p = cur.companions.find(b => String(b.name).toLowerCase() === me);
      if (!p || p.busy !== false || (p.dim && cur.dimension && p.dim !== cur.dimension) ||
          this.b.isDismissed(me) || this.b.handBusy(me) || this.b.steps.get(me)?.list?.length ||
          this.b.planAdvancing?.has(me) || this.b.fixingNow?.has(me) || now < r.next || r.running) continue;
      const started = this.b.jobAt.get(me) || 0;
      if (started >= m.at && this.b.jobEnded?.get(me) !== this.b.jobs.get(me) &&
          (this.b.lastSource.get(me) === "player" || now-started < 15000)) continue;
      if (r.tries >= 3) continue;
      r.next = now + 30000;
      r.tries++;
      const stock = Object.entries(p.inv || {}).reduce((n,[id,k]) => /^(?:minecraft:)?(?:bread|cooked_\w+|baked_potato|apple|golden_carrot)$/.test(id) ? n + Number(k) : n,0);
      if (!r.food && stock < 4 && this.e.packProfile?.()?.id !== "sunlit") {
        const line = "food " + (4 - stock);
        this.b.along?.take(me,"matchPrep");
        this.b.lastSource.set(me,"auto");
        this.b.note(me,line);
        this.b.sendPlanned(p.name,line,this.b.jobAt.get(me));
        r.food = true;
        this.log(p.name + ": idle during prep -> " + line);
      } else {
        // One recovery of the original planning request if the mod never picked up the note.
        if (this.b.recoverPrep(p.name,m,r)) continue;
        this.b.moments.say(p.name,"matchPrep",r.text,{mode:"own",meta:{matchId:m.id},head:"continue preparation"});
      }
    }
  }
  prepText(c, op, players, join) {
    const user = this.user();
    const others = players.filter((x) => x !== c).map((x) => x.name);
    return [
      `BATTLE ROYALE (run by the hub) - ${Math.round(op.prepMs / 60000)} minutes to get ready, then a free-for-all between ${[...others, ...(join ? [user] : [])].join(", ")} and you. Last one standing wins.`,
      `The arena is the ring of radius ${op.r} around (${Math.round(op.cx)}, ${Math.round(op.cz)}); stay inside it. Use the time like a player would: a sword (or an axe), armour, food, maybe a shield - with your normal commands (get, mine, smelt, craft …). One job after another; do not stand around.`,
      `When the fight starts the hub fights for you (you cannot aim at the others with a command - never use attack on them); then you only talk. Nobody really dies: a knock-out just puts you out of the match.`,
      `"message": one line in your own voice (how you feel about it, a bit of trash talk or a plan you keep to yourself), and a "command" for your first step.`,
    ].join("\n");
  }
  stop() {
    if (!this.now) return false;
    this.e.pushOp({ op: "match", action: "stop", matchId: this.now.id });
    this.log(`match: stopped by the player`);
    this.end("", "stopped");
    return true;
  }
  end(winner, why) {
    const m = this.now;
    this.now = null;
    if (!m) return;
    const nick = this.e.gameStatus?.playerName || this.mc().playerName || "";
    const had = new Set(m.followed || []);
    for (const n of m.names) if (m.phase !== "rally" && !this.b.isDismissed?.(n)) {
      if (nick && had.has(n.toLowerCase()) && !this.b.roams?.(n)) this.e.pushOp({ op: "follow", name: n, to: nick, why: "match over" });
      else this.e.pushOp({ op: "cmd", name: n, line: "stop", started: -1 });
    }
    this.e.add?.({ kind: "event", type: "note", text: winner ? `🏆 ${winner} 우승 (${m.kind === "sumo" ? "스모" : "배틀로얄"})` : `${m.kind === "sumo" ? "스모" : "배틀로얄"} 끝 (${why || "중단"})` });
  }

  /** Game events: { kind: 'match', state: start | fight | out | end | failed, … }. */
  onEvent(ev) {
    const m = this.now;
    const user = this.user();
    const key = (n) => { const s = String(n || "").toLowerCase(); return m && !m.names.some((x) => x.toLowerCase() === s) ? "@player" : s; };
    if (!m || (ev.op && m.id && Number(ev.op) !== Number(m.id))) return;
    if (ev.state === "failed") { this.now = null; this.e.systemChat?.(`§7[허브] 경기를 시작하지 못했어요: ${ev.reason || "?"}§r`); this.log(`match failed: ${ev.reason}`); return; }
    if (ev.state === "start") {
      if (m.phase !== "rally") return;
      const actual = new Set((ev.players || m.names).map(n => String(n).toLowerCase()));
      const missed = m.names.filter(n => !actual.has(n.toLowerCase()));
      m.names = m.names.filter(n => actual.has(n.toLowerCase()));
      for (const n of missed) m.alive.delete(n.toLowerCase());
      if (missed.length) this.e.systemChat?.("§7[허브] 집합하지 못해 이번 경기에서 빠졌어요. " + missed.join(", ") + "§r");
      m.phase = "prep"; m.at = Date.now();
      const players = m.players.filter(c => actual.has(c.name.toLowerCase()));
      if (m.kind === "br") {
        m.prep = new Map();
        for (const c of players) {
          const text = this.prepText(c, m.op, players, m.join);
          m.prep.set(c.name.toLowerCase(), {text, next:m.at + 15000, tries:0});
          this.b.moments?.say(c.name, "matchPrep", text, { mode: "own", meta: {matchId:m.id}, head: "battle royale - gear up" });
        }
      }
      return;
    }
    if (ev.state === "fight") {
      if (m.phase === "fight") return;
      m.phase = "fight"; m.fightAt = Date.now();
      // targets: a rival first; a friend (fond / close) last; else the game script takes the nearest
      for (const n of m.names) {
        const t = this.pickTarget(n, m);
        if (t) this.e.pushOp({ op: "match", action: "target", name: n, target: t, matchId: m.id });
      }
      for (const n of m.names) {
        const key = n.toLowerCase(), job = this.b.jobs?.get(key);
        this.b.steps?.delete(key);
        if (job && !/^follow\b/i.test(job)) (this.b.jobEnded ||= new Map()).set(key,job);
      }
      const first = m.names[Math.floor(Math.random() * m.names.length)];
      if (first) this.talk(first, `The ${m.kind === "sumo" ? "sumo bout" : "battle royale"} just started - ${m.kind === "sumo" ? "push the others out of the ring" : "the fight is on, the ring is closing in"}. One short battle cry or a bit of trash talk aimed at someone in it (the hub fights for you; command "").`, "start");
      this.log(`match: fight (${m.names.join(", ")}${m.join ? " + the player" : ""})`);
      return;
    }
    if (ev.state === "out") {
      m.alive.delete(key(ev.name)); m.out.push(ev.name);
      this.e.add?.({ kind: "event", type: "note", text: `⚔ ${ev.by ? `${ev.by} → ` : ""}${ev.name} 탈락${ev.why === "ring" ? " (링 밖)" : ev.why === "border" ? " (자기장)" : ev.why === "fall" ? " (떨어짐)" : ""} · 남은 ${(ev.left || []).length}명` });
      this.log(`match: ${ev.name} out${ev.by ? ` (by ${ev.by})` : ""}${ev.why ? ` [${ev.why}]` : ""}, left ${(ev.left || []).join(", ")}`);
      const outC = m.names.find((x) => x.toLowerCase() === String(ev.name).toLowerCase());
      const byC = m.names.find((x) => x.toLowerCase() === String(ev.by || "").toLowerCase());
      // one line about it: the one knocked out, or now and then the one who did it
      if (outC && (!byC || Math.random() < 0.6)) this.talk(outC, `You were knocked out of the ${m.kind === "sumo" ? "sumo bout" : "battle royale"}${ev.by ? ` by ${String(ev.by).toLowerCase() === String(this.e.gameStatus?.playerName || "").toLowerCase() ? user : ev.by}` : ev.why === "border" ? " by the closing ring" : ""}. Still in: ${(ev.left || []).join(", ") || "nobody"}. React in one line, true to you (sore loser, good sport, vowing revenge …); command "".`, "out");
      else if (byC) this.talk(byC, `You just knocked ${ev.name === this.e.gameStatus?.playerName ? user : ev.name} out of the ${m.kind === "sumo" ? "sumo bout" : "battle royale"}. Still in: ${(ev.left || []).join(", ")}. One line (gloat, respect, a jab at who is next); command "".`, "ko");
      return;
    }
    if (ev.state === "end") {
      const w = ev.winner || "";
      this.log(`match: over (${w ? `winner ${w}` : ev.why || "no winner"})`);
      const wc = m.names.find((x) => x.toLowerCase() === w.toLowerCase());
      this.end(w === this.e.gameStatus?.playerName ? user : w, ev.why);
      if (wc) this.talk(wc, `You WON the ${m.kind === "sumo" ? "sumo bout" : "battle royale"}! (Out, in this order: ${(ev.out || []).join(", ")}.) Celebrate in one line, in your own way, with [bl:victory]; command "".`, "win");
      else if (w) { const loser = m.names[m.names.length - 1]; if (loser) this.talk(loser, `${user} won the ${m.kind === "sumo" ? "sumo bout" : "battle royale"} against all of you. One line about it (congrats, excuses, demanding a rematch); command "".`, "win"); }
    }
  }
  talk(name, text, kind) {
    const k = `${name}|${kind}`;
    if (Date.now() - (this.said.get(k) || 0) < 8000) return;
    this.said.set(k, Date.now());
    this.b.moments?.say(name, "match", text, { head: kind === "win" ? "the match is over" : kind === "start" ? "the match started" : "a knock-out" });
  }
  pickTarget(name, m) {
    const me = name.toLowerCase();
    const bonds = this.b.store.life?.()?.bonds?.[me] || {};
    const others = m.names.filter((n) => n.toLowerCase() !== me);
    const score = (n) => { const t = String(bonds[n]?.text || bonds[n] || ""); return /(rival|라이벌|경쟁|annoy|짜증|grudge|enemy|싫)/i.test(t) ? 2 : /(fond|best|close|friend|좋아|친한|아끼)/i.test(t) ? -1 : 0; };
    const ranked = others.map((n) => [n, score(n) + Math.random() * 0.5]).sort((a, b) => b[1] - a[1]);
    return ranked[0] && ranked[0][1] >= 1.5 ? ranked[0][0] : "";
  }
}
