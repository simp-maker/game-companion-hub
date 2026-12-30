"use strict";
// Only the selected game window is sampled. Preview and the 60-second buffer stay in this tab.
const watchPanel = (() => {
  let view, source, pending, saving = false, info = "", nextTry = 0, wanted = 0;
  const profile = () => view.profiles[view.settings.profile];
  /** v0.128.0: the choices of how often to look. The player's own seconds stand there as a plain number. */
  const paceName = p => p.seconds ? (p.eventSeconds && p.eventSeconds!==p.seconds?"조용하면 ":"")+(p.seconds<60 || p.seconds%60 ? p.seconds+"초" : p.seconds/60+"분")+"마다" : "요청할 때만";
  const paceNow = w => w.profile==="custom" ? w.seconds : w.profile;
  const paceList = w => { const l = Object.entries(view.profiles).map(([id,p])=>[id==="custom" ? p.seconds : id,`${p.name} · ${paceName(p)}`]); return view.own ? ownOptions("watch.seconds",l,paceNow(w)) : l.map(([v,t])=>`<option value="${v}" ${v===paceNow(w)?"selected":""}>${esc(t)}</option>`).join(""); };
  const ownPace = v => Number(v)>0;
  /** What a choice means for the hub: the hourly limit comes along, for own seconds enough to look that often. */
  const paceOf = (v,event) => { if (!ownPace(v)) return {profile:v,limit:view.profiles[v].limit}; const seconds = Number(v), e = Math.min(seconds,Math.max(10,Number(event) || seconds)); return {profile:"custom",seconds,event:e,limit:Math.max(12,Math.min(view.maxLimit,Math.ceil(3600/e)))}; };
  // Streaming has its own picture size. The kept views of a moment ago stay at 1280 or less: one is made every second.
  const pictureSide = () => view.settings.side || profile().side;
  const key = () => ({ world:view.world, saveId:view.saveId, revision:view.settings.revision });
  const time = n => new Date(n).toLocaleTimeString("ko-KR",{hour:"2-digit",minute:"2-digit"});
  const button = (id, text, cls="", disabled=false) =>
    `<button type="button" class="btn small ${cls}" data-watch="${id}" ${disabled?"disabled":""}>${text}</button>`;
  const badge = document.createElement("div");
  badge.id = "watchBadge";
  // v0.127.0: a video outside the page stops at its last picture, so it waits here while another page is open
  const park = document.createElement("div");
  park.id = "watchPark"; park.setAttribute("aria-hidden","true");
  park.style.cssText = "position:fixed;right:0;bottom:0;width:2px;height:2px;overflow:hidden;opacity:0;pointer-events:none";
  document.body.append(badge,park);

  function draw() {
    const root = $("#watchPanel");
    badge.hidden = !source || Boolean(root);   // v0.127.0: on the play screen the streaming button says it
    const cast = $("#castBtn"); if (cast) { const h = castHtml(); if (cast.innerHTML !== h) { cast.innerHTML = h; menuFits(); } }
    drawRows();
    if (!source) park.replaceChildren(); else if (!source.video.isConnected) park.append(source.video);
    badge.innerHTML = badge.hidden ? "" : `${film() ? "영상" : "게임"} 창 · ${pending?"분석 중":!source.live?"대기 중":view.nextAt>Date.now()?"분석 한도 도달":"공유 중"} ${button("stop","공유 종료","danger")}`;
    if (!root || !view || view.world !== S.config.world || view.mode !== S.config.game.mode) return;
    const w = view.settings, p = profile(), model = view.models[w.slot];
    const spectator = view.mode === "general";
    const available = Boolean(w.game && w.limit && model?.model && S.status.active);
    const status = pending ? "분석 중" : source?.live ? (p.seconds ? "공유 중" : "수동 대기") : source?.paused ? "일시정지" : source ? "미리보기" : film() ? "영상 창 계속 공유하기" : "게임 창 계속 공유하기";
    const cap = w.limit === 0 ? "분석 꺼짐" : view.nextAt > Date.now() ? time(view.nextAt)+"부터 가능" : p.name;
    const preview = source && !source.paused;
    root.innerHTML = `<div class="watchRow">
        ${preview ? '<div id="watchThumb"></div>' : '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="2" y="4" width="20" height="14" rx="3"/><path d="m10 8 5 3-5 3zM8 21h8"/></svg>'}
        <div class="watchName"><b>${source?.live?'<i class="live"></i>':""}${status}</b>
          <div>${esc(w.game || "게임 미지정")} · ${film() ? w.limit && view.nextAt<=Date.now() ? "" : cap+" · " : (spectator?"관전 전용":view.mode==="minecraft"?"몸 있는 동료와 채팅 캐릭터":"선택한 동료")+" · "+cap+" · "}최근 60분 ${view.used}/${w.limit}회</div></div>
        ${!w.game ? button("settings","게임 알려주기","primary") : ""}
        ${!source ? (w.game ? button("pick",film() ? "영상 창 선택" : "게임 창 선택","primary",!S.status.active) : "") :
          (source.live ? button("now","지금 보기","primary",!!pending || view.nextAt>Date.now()) + button("pause","일시정지") :
          button("start",p.seconds ? (source.paused?"공유 재개":"공유 시작") : "수동 대기 시작","primary",!available)) + button("swap","다른 창으로 바꾸기") + button("stop","공유 종료","danger")}
        ${w.game ? button("settings",film() ? "영화 바꾸기" : spectator ? "게임과 줄거리" : "설명과 줄거리")+'<button type="button" class="btn small" data-act="goTab" data-tab="'+(film() ? 'film">영화 설정' : 'react">화면 인식 설정')+'</button>' : ""}
      </div>
      <div class="watchNote">${esc(info || (!w.game?"먼저 무슨 게임인지 알려 주세요. 캐릭터들은 플레이를 지켜보며 대화해요.":!w.limit?"화면 분석이 꺼져 있어요. 설정에서 한도를 올려 주세요.":!S.status.active?film() ? "세션을 시작한 뒤 영상 창을 선택하세요." : "세션을 시작한 뒤 게임 창을 선택하세요.":!model?.model?"연결에서 이미지 입력을 지원하는 모델을 골라 주세요.":
        source?.live && film()?.linked ? "자막과 함께 볼 장면이에요. 얼마나 자주 볼지는 영화 설정에서 정해요." : source?.live ? (p.eventSeconds ? "큰 변화는 최소 "+p.eventSeconds+"초, 그 밖의 변화는 최소 "+p.seconds+"초 간격으로 확인해요." : p.seconds ? "화면 일부만 달라져도 최소 "+p.seconds+"초 간격으로 분석해요." : "지금 보기를 눌러야 장면이 전송돼요.") :
        source ? "아직 전송하지 않아요. 공유할 창과 모델을 확인하세요." : "창을 고르고 미리 본 뒤 시작해요. 한 번만 보여 주려면 말 거는 칸 옆의 카메라를 누르세요."))}</div>
      ${source ? `<div class="watchNote">${film()?.linked ? "한 번에 장면 한 장(대사가 없을 때는 최대 넉 장)과 최근 자막을" : `분석 시 화면 최대 ${p.frames+(view.closeUp||0)}장과 대화·기억을`} <strong>${esc(model?.name)} · ${esc(model?.model)}</strong>에 보내요. 허브에 화면은 저장하지 않아요.${film()?.linked?"":view.closeUp?" 조금 전, 지금, 가운데를 확대한 화면이에요. 화면에 대해 물으면 최대 1920px 한 장을 따로 봐요.":view.detailShot?" 화면 질문(자동 모드)과 ‘지금 보기’는 최대 1920px 한 장을 따로 분석해요.":""}${spectator?"":" 기존 게임 연동 비용에 화면 분석 비용이 추가돼요."}</div>` : ""}
      ${w.scenes.length ? `<div class="watchLast">${time(w.scenes.at(-1).at)} · ${esc(w.scenes.at(-1).text)}</div>` : ""}`;
    if (preview) $("#watchThumb").append(source.video);
  }
  function checkSession() {
    if (source && (S.status.sessionId !== source.session || S.config.world !== source.world || S.config.game.mode !== source.mode)) stop();
  }
  // ---------- v0.127.0: the settings that are changed often, as rows of the settings page ----------
  const usable = () => view && view.world === S.config.world && view.mode === S.config.game.mode;
  function rows(part) {
    if (!usable()) return '<div class="lrow flat"><span class="l-t"><small>불러오는 중이에요.</small></span></div>';
    const w = view.settings, all = part === "all" || part === "more", pace = part !== "more";   // v0.147.0: a film shows them in two parts ("pace", "more")
    const row = (title, sub, input, tagName = "label") => `<${tagName} class="lrow flat"><span class="l-t"><b>${title}</b>${sub ? `<small>${sub}</small>` : ""}</span>${input}</${tagName}>`;
    const list = (k, options, now) => `<select data-watchset="${k}">${options.map(([v,t])=>`<option value="${v}" ${String(v)===String(now)?"selected":""}>${esc(t)}</option>`).join("")}</select>`;
    const tick = (k, on) => `<input type="checkbox" data-watchset="${k}" ${on?"checked":""}>`;
    const spectator = view.mode === "general", closeUp = view.closeUp || 0, game = !spectator ? "" : row(film() ? "보는 영화" : "보는 게임",w.game ? esc(w.game) : "먼저 무슨 게임인지 알려 주세요",button("settings",w.game?"바꾸기":"게임 고르기",w.game?"":"primary"),"div");
    if (!w.game && spectator) return game;
    return (part === "pace" ? "" : game) + (!pace ? "" : row("화면 보는 빈도",`최근 60분 ${view.used} / ${w.limit}회 · 한 번에 사진 최대 ${(view.profiles[w.profile]?.frames || 2)+closeUp}장`,`<select data-watchset="profile" ${view.own ? ownAttr("watch.seconds") : ""}>${paceList(w)}</select>`) + (w.profile!=="custom" ? "" :
      row("화면이 크게 바뀌면",`${w.seconds}초를 기다리지 않고 더 빨리 봐요 (초)`,`<input type="number" min="10" max="${w.seconds}" data-watchset="event" value="${w.event}">`))) + (part === "pace" ? "" :
      row("화면 반응도 음성으로 읽기","",tick("voice",w.voice)) + (!all ? "" :
      row("1시간 한도","0이면 화면을 보지 않아요. 직접 부탁한 것과 실패도 세요",`<input type="number" min="0" max="${view.maxLimit ?? 120}" data-watchset="limit" value="${w.limit}">`) +
      (view.sizes ? row("사진 크기","작은 글씨를 자주 놓치면 크게 하세요",list("side",view.sizes.map(n=>[n,`${n}px${n===1920?" · 가장 선명":n===640?" · 가장 작음":""}`]),w.side)) : "") +
      (w.slot==="vision" ? row("화면을 읽는 모델",esc(view.models.vision ? view.models.vision.name+" / "+view.models.vision.model : "연결 없음"),'<button type="button" class="btn small" data-act="goTab" data-tab="conn">바꾸러 가기</button>',"div")
        : row("화면을 읽는 모델","이미지를 볼 수 있는 모델이어야 해요",list("slot",Object.entries(view.models).map(([id,m])=>[id,`${id==="banter"?"메인":"보조"} · ${m ? m.name+" / "+m.model : "연결 없음"}`]),w.slot))) +
      row(film() ? "줄거리와 설명" : spectator ? "게임 설명, 스토리 따라가기, 줄거리" : "게임 설명과 줄거리",w.description ? esc(w.description.slice(0,60)) : "아직 적은 설명이 없어요",button(film() ? "plot" : "settings","열기"),"div")));
  }
  function drawRows() {
    for (const box of document.querySelectorAll("[data-watch-rows]")) {
      if (box.contains(document.activeElement) && document.activeElement.matches("input,select") || ownBusy(box)) continue;   // not under the user's hand
      const html = rows(box.dataset.watchRows);
      if (box._html !== html) box.innerHTML = box._html = html;
    }
  }
  /** One value changed in a row: everything else goes along as it is. */
  async function change(k,value) {
    for (let i=0; saving && i<200; i++) await new Promise(r=>setTimeout(r,50));   // two quick changes: the second waits, it used to be dropped
    if (saving || !usable()) return;
    saving = true;
    try {
      if (k==="slot" && source?.live) pause("모델을 바꿔서 공유를 멈췄어요. 확인하고 다시 시작해 주세요.");
      for (let i=0; pending && i<150; i++) await new Promise(r=>setTimeout(r,100));   // a picture on its way is answered first
      const w = view.settings, body = {...key(),game:w.game,description:w.description,story:w.story,side:w.side,tale:w.tale,profile:w.profile,slot:w.slot,limit:w.limit,voice:w.voice,seconds:w.seconds,event:w.event};
      if (k==="profile") Object.assign(body,paceOf(value)); else if (k==="event") Object.assign(body,paceOf(w.seconds,value)); else body[k] = value;
      view = await api("PUT","/api/watch",body);
      if (source) source.heartbeatAt = 0;
      toast(body.profile==="custom" && ["profile","event"].includes(k) ? `바꿨어요. 1시간에 최대 ${body.limit}번까지 봐요.` : "바꿨어요.","ok");
    } catch(err) { toast(err.message,"error"); await refresh().catch(()=>{}); }
    finally { saving = false; draw(); }
  }
  document.addEventListener("change",ev=>{
    const el = ev.target, k = el.dataset?.watchset;
    if (!k) return;
    const value = el.type==="checkbox" ? el.checked : ["limit","side","event"].includes(k) ? Math.round(Number(el.value)) : el.value;
    el.blur();
    change(k,value);
  });
  async function refresh() {
    const result = await api("GET","/api/watch");
    if (result.mode === S.config.game.mode && result.world === S.config.world) {
      view = result;
      draw();
    }
  }
  function sync() {
    checkSession();
    if (!source) info = "";
    draw();
    if ($("#watchPanel,[data-watch-rows]") && !source) refresh().catch(err=>toast(err.message,"error"));
  }

  function heartbeat(s,live) {
    if (!["sims","general"].includes(s.mode) || !profile().seconds) return;
    s.heartbeatAt=live ? Date.now() : 0;
    api("POST","/api/watch/live",{sessionId:s.session,live}).catch(()=>{});
  }
  function clearFrames(s) {
    if (s.heartbeatAt) heartbeat(s,false);
    pending?.abort();
    pending = null;
    s.frames = [];
    s.last = null;
    s.canvas.width = s.small.width = 0;
    s.live = false;
    nextTry = wanted = 0;
  }
  function pause(message="") {
    if (!source) return;
    const interrupted = Boolean(pending);
    source.track.enabled = false;
    source.paused = true;
    clearFrames(source);
    info = message;
    draw();
    if (interrupted) refresh().catch(()=>{});
  }
  function stop() {
    if (!source) return;
    source.timer?.();
    source.track.stop();
    source.video.srcObject = null;
    clearFrames(source);
    source = null;
    info = "";
    draw();
  }
  async function pick(swap=false) {
    if (!navigator.mediaDevices?.getDisplayMedia) throw new Error("Chrome 또는 Edge에서 로컬 허브를 열어 주세요.");
    const session = S.status.sessionId, world = S.config.world;
    if (!session || source && !swap) return;
    const was = source;
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video:{displaySurface:"window", frameRate:{ideal:2,max:4}}, audio:false,
      monitorTypeSurfaces:"exclude", selfBrowserSurface:"exclude", surfaceSwitching:"exclude"
    });
    const track = stream.getVideoTracks()[0];
    if (source !== was || session !== S.status.sessionId || world !== S.config.world || track?.getSettings().displaySurface !== "window") {
      stream.getTracks().forEach(t=>t.stop());
      throw new Error("공유할 게임을 ‘창’ 목록에서 선택하세요. 전체 화면과 탭은 전송하지 않아요.");
    }
    if (was) stop();   // the other window takes its place, looked at first like any other
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    const canvas = document.createElement("canvas"), small = document.createElement("canvas");
    const s = source = { session,world,mode:view.mode,video,track,canvas,small,frames:[],live:false };
    track.onended = () => { if (s===source) stop(); };
    try {
      await video.play();
      if (s!==source) return;
      info = "";
      await refresh();
      if (s!==source) return;
      let beat=0; s.timer = every(500,()=>{ if (s!==source) return; if (beat++%2===0) tick(); peek(s); });
      draw();
    } catch(err) { if (s===source) stop(); throw err; }
  }

  /** v0.140.0: a clock of its own. Behind a film in full screen the browser lets the timers of this page run once a minute. */
  function every(ms,run) {
    try {
      const url=URL.createObjectURL(new Blob([`setInterval(()=>postMessage(0),${ms})`],{type:"text/javascript"})), w=new Worker(url);
      w.onmessage=run; return ()=>{ w.terminate(); URL.revokeObjectURL(url); };
    } catch { const t=setInterval(run,ms); return ()=>clearInterval(t); }
  }
  function peek(s) {
    const f=film(), v=s.video, now=Date.now();
    s.shots=(s.shots||[]).filter(x=>now-x.at<60000);
    if (!s.live || !f?.linked || !f.playing || f.settings.picture==="off" || !s.track.enabled || s.track.muted || v.readyState<2 || !v.videoWidth) { s.part=null; return; }
    const W=192, H=108, c=s.tiny ||= document.createElement("canvas"); c.width=W; c.height=H;
    const x=c.getContext("2d",{willReadFrequently:true}), g=new Float32Array(W*H);
    x.drawImage(v,v.videoWidth*0.12,v.videoHeight*0.16,v.videoWidth*0.76,v.videoHeight*0.58,0,0,W,H);   // without the bars of the browser and the subtitles
    const p=x.getImageData(0,0,W,H).data; let dark=0, edge=0;
    for (let i=0;i<g.length;i++) { g[i]=p[i*4]*0.3+p[i*4+1]*0.59+p[i*4+2]*0.11; if (g[i]<=14) dark++; }
    for (let y=1;y<H-1;y++) for (let i=y*W+1;i<y*W+W-1;i++) edge+=Math.abs(4*g[i]-g[i-1]-g[i+1]-g[i-W]-g[i+W]);
    // bare ground or sky is the same all over: large blocks of the picture hardly differ
    const blocks=[]; for (let y=0;y<H;y+=18) for (let q=0;q<W;q+=16) { let sum=0; for (let a=y;a<y+18;a++) for (let b=q;b<q+16;b++) sum+=g[a*W+b]; blocks.push(sum/288); }
    const mean=blocks.reduce((a,b)=>a+b,0)/blocks.length, shape=Math.sqrt(blocks.reduce((a,b)=>a+(b-mean)**2,0)/blocks.length), sharp=edge/((W-2)*(H-2));
    const best=dark/g.length>=0.9 ? 0 : sharp*Math.min(1,shape/12);
    s.part ||= {start:now,best:0};
    if (best>s.part.best) {
      const k=Math.min(1,960/Math.max(v.videoWidth,v.videoHeight)), pic=s.pic ||= document.createElement("canvas");
      pic.width=Math.round(v.videoWidth*k); pic.height=Math.round(v.videoHeight*k); pic.getContext("2d").drawImage(v,0,0,pic.width,pic.height);
      const t=s.thumb ||= document.createElement("canvas"); t.width=24; t.height=15; const tx=t.getContext("2d",{willReadFrequently:true}); tx.drawImage(c,0,0,24,15);
      Object.assign(s.part,{best,at:now,sharp,shape,pixels:tx.getImageData(0,0,24,15).data});
    }
    if (now-s.part.start>=2500) keep(s);
  }
  function keep(s) { if (s.part?.best) { const {at,sharp,shape,pixels}=s.part; s.shots.push({at,sharp,shape,pixels,url:s.pic.toDataURL("image/jpeg",0.8)}); } s.part=null; }
  /** Up to four of them in order: no blur, nothing without shape, none that looks like another. null: none kept yet; []: none is any good. */
  function series(s) {
    if (s.shots) keep(s);
    const all=s.shots||[], now=Date.now();
    if (!all.length) return null;
    const mid=all.map(f=>f.sharp).sort((a,b)=>a-b)[all.length>>1], good=all.filter(f=>f.shape>=6 && f.sharp>=mid*0.5 && f.at>(s.toldAt||0));
    const pick=good.slice(-1);
    while (pick.length && pick.length<4) {
      let next=null, far=6;
      for (const f of good) { const d=Math.min(...pick.map(q=>distance(q.pixels,f.pixels))); if (d>far) { next=f; far=d; } }
      if (!next) break; pick.push(next);
    }
    return pick.sort((a,b)=>a.at-b.at).map(f=>({age:Math.min(60,Math.round((now-f.at)/1000)),url:f.url}));
  }
  // Compare RGB thumbnails locally. Include the strongest transitions plus the newest frame.
  function distance(a,b) {
    if (!a || !b) return 255;
    // A new inventory panel can be significant in a mostly static view. Compare
    // 4x3 tiles too, discounting small changes like a cursor or a blinking icon.
    let total=0, peak=0;
    for (let y=0;y<15;y+=3) for (let x=0;x<24;x+=4) {
      let sum=0;
      for (let row=y;row<y+3;row++) for (let col=x;col<x+4;col++) {
        const i=(row*24+col)*4;
        sum+=Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]);
      }
      total+=sum;
      peak=Math.max(peak,sum/36);
    }
    return Math.max(total/(24*15*3),peak/3);
  }
  function sample(s) {
    const v = s.video, now = Date.now();
    s.frames = s.frames.filter(f=>now-f.at<60000).slice(-59);
    if (!s.track.enabled || s.track.muted || v.readyState<2 || !v.videoWidth || !v.videoHeight) return null;
    const scale = Math.min(1,Math.min(pictureSide(),1280)/Math.max(v.videoWidth,v.videoHeight));
    const c = s.canvas, t = s.small;
    c.width = Math.max(1,Math.round(v.videoWidth*scale));
    c.height = Math.max(1,Math.round(v.videoHeight*scale));
    c.getContext("2d").drawImage(v,0,0,c.width,c.height);
    t.width = 24; t.height = 15;
    const ctx = t.getContext("2d",{willReadFrequently:true});
    ctx.drawImage(c,0,0,t.width,t.height);
    const pixels = ctx.getImageData(0,0,t.width,t.height).data;
    const prev = s.frames.at(-1);
    const delta = distance(pixels,prev?.pixels);
    const f = {pixels,delta:prev?delta:0,at:now,url:delta<0.8 ? prev.url : c.toDataURL("image/jpeg",0.68)};
    s.frames.push(f);
    // Streaming has no game events, so a sudden big change counts as one. Zomboid reports its own.
    if (prev && delta>=(["stream","custom"].includes(view.settings.profile)?12:35) && s.mode!=="zomboid") wanted = now;
    return f;
  }
  function look() { if (source?.live) wanted = Date.now(); }
  // Always draw the current video. A small label change can reuse the old thumbnail JPEG.
  function detailFrame(s,small) {
    const v=s.video, {maxChars}=view.detailShot, side=small ? Math.min(1280,pictureSide()) : view.detailShot.side;
    if (!s.live || s.track.readyState!=="live" || !s.track.enabled || s.track.muted || v.readyState<2 || !v.videoWidth || !v.videoHeight) return null;
    const c=document.createElement("canvas");
    for (let scale=Math.min(1,side/Math.max(v.videoWidth,v.videoHeight)); ; scale*=0.8) {
      c.width=Math.max(1,Math.round(v.videoWidth*scale));
      c.height=Math.max(1,Math.round(v.videoHeight*scale));
      c.getContext("2d").drawImage(v,0,0,c.width,c.height);
      const url=c.toDataURL("image/jpeg",0.92);
      if (url.length<=maxChars) return {age:0,url};
      if (Math.max(c.width,c.height)<800) return null;
    }
  }
  /** v0.120.0: a protected video leaves a black hole in the window. The middle is looked at: subtitles are below it, bars and tabs around it. */
  function black(s) {
    const v=s.video, c=document.createElement("canvas"), W=48, H=27;
    c.width=W; c.height=H;
    const x=c.getContext("2d",{willReadFrequently:true});
    x.drawImage(v,v.videoWidth*0.2,v.videoHeight*0.25,v.videoWidth*0.6,v.videoHeight*0.42,0,0,W,H);
    const p=x.getImageData(0,0,W,H).data;
    let dark=0;
    for (let i=0;i<p.length;i+=4) if (Math.max(p[i],p[i+1],p[i+2])<=10) dark++;
    return dark/(W*H)>=0.85;
  }
  const film = () => S.status.film?.on ? S.status.film : null;
  async function question(q) {
    const s=source;
    if (!s?.live || !["sims","general"].includes(s.mode) || s.session!==q.sessionId || view.saveId!==q.saveId || !profile().seconds) return;
    const until=Date.now()+2500;
    while (pending && Date.now()<until) await new Promise(r=>setTimeout(r,100));
    if (s!==source || !s.live || pending || !view.detailShot || view.models[view.settings.slot]?.target!==q.target) return;
    const f=sample(s);
    if (film() && f && black(s)) return void await api("POST","/api/watch",{questionId:q.id,sessionId:s.session,blank:true}).catch(()=>{});
    const pics=q.series && film() ? series(s) : null;
    if (pics && !pics.length) return void await api("POST","/api/watch",{questionId:q.id,sessionId:s.session,unclear:true}).catch(()=>{});   // v0.140.0: nothing worth a request
    if (pics) s.toldAt=Date.now();
    await send(false,f,false,q.id,q.small,pics);
  }
  // The whole screen now and its close-ups, drawn fresh: the edges for the interface (v0.102.13), while streaming also the
  // middle (small changes such as paint on the character are lost in a shrunk picture).
  function nowFrames(s,last) {
    const v=s.video, c=document.createElement("canvas"), side=pictureSide();
    const draw=(x,y,w,h,q,scale=Math.min(1,side/Math.max(w,h)))=>{
      c.width=Math.max(1,Math.round(w*scale)); c.height=Math.max(1,Math.round(h*scale));
      c.getContext("2d").drawImage(v,x,y,w,h,0,0,c.width,c.height);
      const url=c.toDataURL("image/jpeg",q);
      return url.length<=view.detailShot.maxChars ? url : Math.max(c.width,c.height)<600 ? null : draw(x,y,w,h,q,scale*0.8);
    };
    const W=v.videoWidth, H=v.videoHeight, edge=W*0.3, out=[{age:0,url:draw(0,0,W,H,0.75) || last.url}];
    const cuts=[["left",0,0,edge,H],["right",W-edge,0,edge,H]];
    if (s.mode==="general") cuts.unshift([true,W/4,H/4,W/2,H/2]);
    for (const [closeUp,...box] of cuts) { const url=draw(...box,0.82); if (url) out.push({age:0,url,closeUp}); }
    return out;
  }
  // Streaming: the screen a moment ago, then now.
  function streamFrames(s,last) {
    const out=[], age=f=>Math.min(60,Math.round((last.at-f.at)/1000));
    // the view of the last look is the "before"; without one, the oldest view still kept
    const old=s.frames.filter(f=>f!==last && age(f)>=2);
    if (old.length) {
      const before=old[0], rest=old.slice(1).filter(f=>distance(f.pixels,before.pixels)>6 && distance(f.pixels,last.pixels)>6).sort((a,b)=>b.delta-a.delta);
      out.push(...[before,...rest.slice(0,Math.max(0,profile().frames-2))].sort((a,b)=>a.at-b.at).map(f=>({age:age(f),url:f.url})));
    }
    return [...out,...nowFrames(s,last)];
  }
  function choose(s,last) {
    if (s.mode==="general") return streamFrames(s,last);
    const now = s.mode==="sims" ? nowFrames(s,last) : null;   // drawn at the chosen size, with its edges
    const selected = [last];
    const candidates = s.frames.filter(f=>f!==last && f.at >= (s.last?.at || 0));
    // A prior stable view provides the "before" half of a sudden transition.
    while (selected.length<profile().frames && candidates.length) {
      let best, score = 3;
      for (const f of candidates) {
        const change = Math.min(...selected.map(x=>distance(x.pixels,f.pixels)));
        const value = change < 3 ? 0 : change + Math.min(f.delta,30)*0.4;
        if (value>score) { best=f; score=value; }
      }
      if (!best) break;
      selected.push(best);
    }
    const out = selected.sort((a,b)=>a.at-b.at).map(f=>({age:Math.round((last.at-f.at)/1000),url:f.url}));
    return now ? [...out.slice(0,-1),...now] : out;
  }
  function tick() {
    checkSession();
    if (view?.expires[0] <= Date.now()) {
      view.expires = view.expires.filter(t=>t>Date.now());
      view.used = view.expires.length;
      view.nextAt = view.expires[view.used-view.settings.limit] || 0;
      draw();
    }
    if (!source?.live || saving) return;
    try {
      const f = sample(source), now = Date.now();
      if (f && profile().seconds && now-(source.heartbeatAt||0)>25000) heartbeat(source,true);
      if (film() && (film().linked || f && black(source))) return;   // with subtitles the hub asks for its picture itself; a black one is never sent
      if (!f || pending || !profile().seconds || !view.settings.limit || now < Math.max(view.nextAt,nextTry)) return;
      const event = Boolean(view.eventAt) && now >= view.eventAt && now-wanted < 20000;
      if (!event && now < view.autoAt) return;
      if (source.frames.length < 3) return;
      if (!event && source.last && source.frames.every(x=>x.at<=source.last.at || distance(x.pixels,source.last.pixels)<(["stream","custom"].includes(view.settings.profile)?5:9))) return;
      send(false,f,event);
    } catch(err) { pause(err.message); }
  }
  async function send(manual,f,event=false,questionId,small=false,pics=null) {
    const s = source;
    if (!s?.live || pending) return;
    if (!f) return toast((film() ? "영상" : "게임")+" 창을 볼 수 없어요. 최소화되어 있는지 확인하세요.","error");
    const ctl = pending = new AbortController();
    const detail = Boolean(view.detailShot && (questionId || manual && !view.closeUp));
    info = detail ? "현재 화면을 고해상도로 확인 중…" : "화면 분석 중…";
    draw();
    try {
      await refresh();   // the image model may have been changed in the hub settings meanwhile
      if (pending!==ctl) return;
      checkSession();
      if (pending!==ctl || source!==s || !s.live || (questionId && !profile().seconds)) return;
      const frames=pics || (detail ? [detailFrame(s,small)] : choose(s,f));
      if (!frames[0]) throw new Error("지금 화면을 읽을 수 없어요.");
      const result = await api("POST","/api/watch",{...key(), sessionId:s.session, manual, event, questionId, detail, frames, series:pics ? true : undefined, model:view.models[view.settings.slot]},ctl.signal);
      if (pending!==ctl) return;
      view = result;
      if (result.skipped) {
        info = "대화나 이전 분석이 끝나길 기다리고 있어요.";
        nextTry = Date.now()+5000;
      } else {
        info = "";
        if (wanted<=f.at) wanted=0;
        s.last = {at:f.at,pixels:f.pixels};
        s.frames = s.frames.filter(x=>x.at>=f.at);
      }
    } catch(err) {
      if (pending!==ctl) return;
      pause("분석 중단 · "+err.message.slice(0,200));
      toast("화면 분석을 일시정지했어요. "+err.message.slice(0,180),"error");
    } finally {
      if (pending===ctl) { pending=null; draw(); }
    }
  }

  // v0.100.0: ready descriptions of well-known games and the player's own
  /** v0.105.4: every streamed game has its own running story; the box follows the game picked above. */
  function storyFields(form,presets,w) {
    const f = form.elements, norm = s => String(s||"").toLowerCase().replace(/[^\p{L}\p{N}]+/gu,"");
    const key = name => norm(presets.ready.find(p=>[p.name,...p.also].some(x=>norm(x)===norm(name)))?.name || name);
    const saved = new Map([...(w.past||[])].reverse().map(p=>[key(p.game),{...p}]));
    if (w.game) saved.set(key(w.game),{game:w.game,story:w.story});
    let shown = key(w.game);
    form.gameStory = () => {
      const now = key(f.game.value);
      if (now!==shown) {
        // the first game of a save takes over what was written before it had a name
        if (shown) saved.set(shown,{...saved.get(shown),story:f.story.value});
        const story = saved.get(now)?.story || "";
        if (shown || story) f.story.value = story;
        shown = now;
      }
      $("#storyLabel",form).textContent = "이어지는 줄거리"+(f.game.value.trim() ? " · "+f.game.value.trim() : "");
      const rest = [...saved].filter(([k,p])=>k!==shown && p.story).reverse(), box = $("#otherStories",form);
      box.hidden = !rest.length;
      $("summary",box).textContent = `다른 게임의 줄거리 ${rest.length}개`;
      $("div",box).innerHTML = rest.map(([,p])=>`<p class="watchNote"><b>${esc(p.game)}</b>${p.at ? " · "+esc(new Date(p.at).toLocaleDateString("ko-KR")) : ""}<br>${esc(p.story)}</p>`).join("");
    };
    form.leftStory = () => shown===key(w.game) ? undefined : saved.get(key(w.game))?.story;
    form.gameStory();
  }
  function presetFields(form,presets,w) {
    const f = form.elements, norm = s => String(s||"").toLowerCase().replace(/[\s:.'’·_-]+/g,"");
    const all = () => [...presets.own.map(p=>({...p,own:true})),...presets.ready];
    const match = name => norm(name) ? all().find(p=>[p.name,...(p.also||[])].some(x=>norm(x)===norm(name))) : null;
    const option = (p,i) => `<option value="${i}">${esc(p.name)}</option>`;
    // v0.105.3: the games that hand over their own words stand apart; the numbers stay those of all()
    const group = (label,want,n) => `<optgroup label="${label}">${presets.ready.map((p,i)=>want(p)?option(p,n+i):"").join("")}</optgroup>`;
    let shown = norm(f.game.value);
    const linkNote = () => {
      form.gameStory();
      const now = norm(f.game.value), ready = presets.ready.find(p=>[p.name,...p.also].some(x=>norm(x)===now));
      $("#presetLink",form).hidden = !ready?.link;
      $("#nameRow",form).hidden = f.preset.value!=="";   // the list already says it
      // v0.111.2: a game without a story has no such switch; an unknown one keeps it
      if (ready && (now!==shown || !ready.story)) f.tale.checked = ready.tale;
      $("#taleRow",form).hidden = ready?.story===false;
      shown = now;
    };
    let filled = "";   // a description put in by a preset may be replaced by the next one, typed text only by an explicit pick
    const list = picked => {
      const n = presets.own.length;
      f.preset.innerHTML = `<option value="">직접 쓰기 · 다른 게임</option>${n?`<optgroup label="내 프리셋">${presets.own.map(option).join("")}</optgroup>`:""}${group("허브와 연결되는 게임",p=>p.link,n)}${group("다른 게임 (화면으로 봐요)",p=>!p.link,n)}`;
      f.preset.value = picked ? String(all().findIndex(p=>p.name===picked.name && Boolean(p.own)===Boolean(picked.own))) : "";
      $("#presetDel",form).hidden = !picked?.own; linkNote();
    };
    const fill = p => { f.game.value = p.name; f.description.value = filled = p.description; };
    const start = w.game ? null : match(view.world);   // a save named after its game
    if (start && !w.description) fill(start);
    const now = match(f.game.value);
    list(now);
    f.preset.onchange = () => {
      const p = all()[f.preset.value === "" ? -1 : Number(f.preset.value)];
      if (p) fill(p);
      else { f.game.value = ""; if (f.description.value.trim()===filled.trim() || presets.ready.some(x=>x.description===f.description.value.trim())) f.description.value = filled = ""; }
      linkNote();
      if (!p) f.game.focus();
      $("#presetDel",form).hidden = !p?.own;
    };
    f.game.onchange = () => {
      const p = match(f.game.value), text = f.description.value.trim();
      if (p && (!text || text===filled.trim())) f.description.value = filled = p.description;
      list(p);
    };
    const store = async own => { presets.own = (await api("PUT","/api/watch/presets",{own})).own; };
    const guard = run => async () => { try { await run(); } catch(err) { $('[role="alert"]',form).textContent = err.message; } };
    $("#presetSave",form).onclick = guard(async () => {
      const name = f.game.value.trim(), description = f.description.value.trim();
      if (!name || !description) throw new Error("게임 이름과 설명을 먼저 적어 주세요.");
      await store([...presets.own.filter(p=>norm(p.name)!==norm(name)),{name,description}]);
      list({name,own:true});
      toast(name+" 프리셋을 저장했어요.");
    });
    $("#presetDel",form).onclick = guard(async () => {
      const p = all()[Number(f.preset.value)];
      if (!p?.own) return;
      await store(presets.own.filter(x=>x.name!==p.name));
      list(match(f.game.value));
      toast("프리셋을 삭제했어요. 적어 둔 설명은 그대로예요.");
    });
  }
  /** plot: a film keeps its title, only what is known about it is changed. */
  async function settings(plot=false) {
    if (source?.live) pause("설정을 확인하는 동안 공유를 멈췄어요.");
    await refresh();
    const {settings:w,mode} = view;
    const snapshot = key();
    const presets = mode==="general" && !plot ? await api("GET","/api/watch/presets") : null;
    const dialog = document.createElement("dialog");
    dialog.className = "watchDialog";
    dialog.innerHTML = `<form>
      <div class="row"><h2 class="grow">${plot ? "줄거리와 설명" : mode==="general" ? "보는 게임과 줄거리" : "게임 설명과 줄거리"}</h2><button class="btn small" type="button" id="watchClose">닫기</button></div>
      ${plot ? `<b>${esc(w.game)}</b>` : mode==="general" ? `<label class="f">게임<select name="preset" autofocus></select></label>
      <label class="f" id="nameRow">게임 이름<input type="text" name="game" maxlength="80" required value="${esc(w.game)}" placeholder="예) 스타듀 밸리"></label>
      <div class="watchNote" id="presetLink" hidden>🔗 연결 모드를 넣으면 화면 공유 없이도 대사와 상황을 게임에서 바로 받아요.</div>
      <label class="check" id="taleRow"><input type="checkbox" name="tale" ${w.tale?"checked":""}><span class="ck-t">스토리 따라가기<small>대사와 선택지에 반응하고 줄거리를 이야기 노트에 적어요</small></span></label>` :
      `<div><b>${esc(w.game)} · 내 화면 공유</b><div class="watchNote">${mode==="minecraft"?"몸이 있는 동료와 채팅 캐릭터가 함께 봐요.":mode==="sims"?"친구들이 함께 봐요.":"선택한 생존자 한 명이 함께 봐요."} 공유하지 않아도 게임 연동은 그대로예요.</div></div>`}
      <div class="watchFolds">
      <details class="grp" id="aboutFold" ${presets ? "" : "open"}><summary><span class="grp-t">${plot ? "작품 설명" : "게임 설명"}</span><span class="count"></span></summary><div class="grp-b">
      ${presets ? `<label class="f">규칙과 듣고 싶은 말<textarea name="description" rows="5" maxlength="600" placeholder="어떤 게임인지, 어떤 얘기를 해 주면 좋은지">${esc(w.description)}</textarea></label>
      <div class="row"><button class="btn small" type="button" id="presetSave">내 프리셋으로 저장</button><button class="btn small danger" type="button" id="presetDel" hidden>내 프리셋 삭제</button></div>` :
      `<label class="f">${plot ? "장르, 알아 두면 좋은 것" : "장르, 규칙, 이번 플레이의 목표"}<input type="text" name="description" maxlength="600" value="${esc(w.description)}"></label>`}
      </div></details>
      <details class="grp" id="storyFold" ${presets ? "" : "open"}><summary><span class="grp-t" id="storyLabel">${mode==="zomboid" ? "지금 챕터의 흐름" : "이어지는 줄거리"+(mode==="general" && w.game ? " · "+esc(w.game) : "")}</span><span class="count"></span></summary><div class="grp-b">
      <textarea name="story" rows="4" maxlength="1200" aria-labelledby="storyLabel" placeholder="지금까지의 사건이나 목표를 직접 적어도 돼요.">${esc(w.story)}</textarea>
      <div class="watchNote">${plot ? "보는 동안" : "화면을 볼 때마다"} 저절로 갱신돼요.${mode==="zomboid" ? " 챕터가 끝나면 이야기 노트로 옮겨요." : ""}</div>
      ${mode==="general" ? `<details id="otherStories" hidden><summary></summary><div></div></details>` : ""}
      ${w.scenes.length ? `<details><summary>최근 장면 ${w.scenes.length}개</summary><ol>${w.scenes.slice().reverse().map(x=>`<li>${esc(new Date(x.at).toLocaleString("ko-KR"))} · ${esc(x.text)}</li>`).join("")}</ol>
      <label class="check"><input type="checkbox" name="clear"><span class="ck-t">저장할 때 최근 장면 비우기<small>기존 세션 기록은 유지해요</small></span></label></details>` : ""}
      </div></details>
      </div>
      <footer><div role="alert"></div>
      <div class="row"><button class="btn small" type="button" id="watchMore">${film() ? "영화 설정으로" : "화면 인식 설정으로"}</button><span class="grow"></span><button class="btn primary">설정 저장</button></div></footer></form>`;
    const form = dialog.querySelector("form"), fields = form.elements;
    if (presets) { storyFields(form,presets,w); presetFields(form,presets,w); }
    // v0.111.2: what is folded shows in one line what it holds
    const hints = () => {
      const hint = (id,text) => { $(id+" .count",form).textContent = text; }, short = s => s.trim().replace(/\s+/g," ").slice(0,60);
      hint("#aboutFold",short(fields.description.value) || "아직 없음"); hint("#storyFold",short(fields.story.value) || "아직 없음");
    };
    form.addEventListener("input",hints); form.addEventListener("change",hints); hints();
    // the browser cannot point at a wrong value inside a closed fold
    form.addEventListener("invalid",ev=>{ for (let d=ev.target.closest("details"); d; d=d.parentElement.closest("details")) d.open = true; },true);
    $("#watchClose",form).onclick = () => dialog.close(); $("#watchMore",form).onclick = () => { dialog.close(); openPage("react"); };
    form.onsubmit = async ev => {
      ev.preventDefault();
      try {
        view = await api("PUT","/api/watch",{...snapshot, game:fields.game?.value ?? w.game, description:fields.description.value, story:fields.story.value, leftStory:form.leftStory?.(),
          side:w.side, tale:fields.tale ? fields.tale.checked : plot ? w.tale : undefined, profile:w.profile, seconds:w.seconds, event:w.event, slot:w.slot, limit:w.limit, voice:w.voice, clear:!!fields.clear?.checked});
        info = "";
        dialog.close();
        draw();
      } catch(err) { $('[role="alert"]',form).textContent = err.message; }
    };
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();
  }
  document.addEventListener("click",async ev=>{
    const action = ev.target.closest("[data-watch]")?.dataset.watch;
    if (!action) return;
    try {
      if (action==="settings") { if (film()) filmPanel.change(); else await settings(); }
      if (action==="plot") await settings(true);
      if (action==="pick") await pick();
      if (action==="swap") await pick(true);
      if (action==="pause") pause();
      if (action==="stop") stop();
      if (action==="start" && source) {
        source.track.enabled = true;
        source.paused = false;
        source.live = true;
        info = "";
        draw();
      }
      if (action==="now") await now();
    } catch(err) { toast(err.name==="NotAllowedError"?"창 공유를 취소했거나 권한이 없어요.":err.message,"error"); }
  });
  /** The shared window, once, right away. */
  async function now() {
    if (!source?.live) return;
    if (pending) return toast("지금 화면을 보고 있어요.");
    if (view.nextAt>Date.now()) return toast(`최근 60분 화면 분석 한도에 도달했어요. ${time(view.nextAt)}부터 다시 볼 수 있어요.`,"error");
    if (film() && sample(source) && black(source)) return toast("화면이 검게 잡혀서 보내지 않았어요."+(film().linked ? " 자막으로 계속 따라가요." : ""),"error");
    await send(true,sample(source));
  }
  window.addEventListener("pagehide",stop);
  return {sync,checkSession,stop,look,question,now,rows,state:()=>({on:Boolean(source),live:Boolean(source?.live)}),ready:()=>usable() ? null : refresh().catch(()=>{})};
})();
