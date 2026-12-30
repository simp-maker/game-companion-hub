// v0.106: a Marinara conversation and this session as one game (server side: src/convolink.mjs). Uses api, esc, toast, sec, $, S from app.js.
var convoPanel = (() => {
  let view = null, note = "", working = "", asked = false, was = null;
  const get = async () => { try { view = await api("GET", "/api/convolink"); } catch { view = null; } draw(); };
  const post = async (body) => { view = await api("POST", "/api/convolink", body); return view; };

  // ---------- a game agreed on in Marinara (v0.112, src/party.mjs) ----------
  let form = null;   // what the user picked in the card so far
  const small = (text) => `<small class="help">${text}</small>`, press = (what, text, main) => `<button type="button" class="btn small${main ? " primary" : ""}" data-party="${what}" ${working ? "disabled" : ""}>${working === what ? "잠시만요…" : text}</button>`;
  const played = (t) => { if (!t) return "아직 안 함"; const day = (x) => new Date(x).setHours(0, 0, 0, 0), n = Math.round((day(Date.now()) - day(t)) / 86400000); return n < 1 ? "오늘 플레이" : n === 1 ? "어제 플레이" : `${new Date(t).getMonth() + 1}월 ${new Date(t).getDate()}일 플레이`; };
  function askCard() {
    const a = view?.ask;
    if (!a) { form = null; return ""; }
    const names = a.people.map((p) => p.name).join(", ");
    if (a.later) return `<div class="party-ask"><b>${esc(names)} · ${esc(a.game)}</b>${small(`같이 ${a.film ? "보기로" : "하기로"} 했어요. 지금 하는 세션이 끝나면 여기서 준비할 수 있어요.`)}<div class="row">${press("askSkip", "그냥 둘게요")}</div></div>`;
    if (form?.id !== a.id) form = { id: a.id, save: a.save, is: {}, add: new Set(), out: new Set(), more: false };
    if (a.live) form.save = a.world;
    const cast = S.characters, who = chosen(a), stay = a.stays[form.save] || "", leave = cast.filter((c) => a.on.includes(c.id) && !who.has(c.id) && c.id !== stay);
    const tick = (c) => `<label class="check"><input type="checkbox" data-party-who="${esc(c.id)}" ${who.has(c.id) ? "checked" : ""}> <span class="ck-t">${esc(c.name)}</span></label>`;
    const invited = new Set(a.people.map((p) => p.hub || form.is[p.id]).filter(Boolean)), rest = cast.filter((c) => !invited.has(c.id)), strange = a.people.filter((p) => !p.hub);
    return `<div class="party-ask"><b>${esc(names)} · ${esc(a.game)}</b>${small(`같이 ${a.film ? "보기로" : "하기로"} 했어요${a.chatName ? " · " + esc(a.chatName) : ""}`)}
      ${a.live || a.film ? "" : `<label class="f"><span>세이브</span><select id="partySave"><option value="">세이브를 골라 주세요</option>${a.saves.map((s) => `<option value="${esc(s.name)}" ${s.name === form.save ? "selected" : ""}>${esc(s.name)} · ${played(s.last)}</option>`).join("")}${a.fresh ? `<option value="+new" ${form.save === "+new" ? "selected" : ""}>새 세이브 만들기</option>` : ""}</select></label>`}
      ${strange.map((p) => `<label class="f"><span>${esc(p.name)} · 허브에서는 누구인가요?</span><select data-party-is="${esc(p.id)}"><option value="">없어요</option>${cast.map((c) => `<option value="${esc(c.id)}" ${form.is[p.id] === c.id ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label>`).join("")}
      <div class="f"><span>함께할 친구</span><div class="link-who">${cast.filter((c) => invited.has(c.id)).map(tick).join("") || small("아직 없어요. 아래에서 골라 주세요.")}</div></div>
      ${rest.length ? `<details data-party-more ${form.more ? "open" : ""}><summary>다른 친구도 부르기</summary><div class="link-who">${rest.map(tick).join("")}</div></details>` : ""}
      ${a.people.some((p) => p.late) ? small(`조금 늦게 오는 친구: <b>${esc(a.people.filter((p) => p.late).map((p) => `${p.name} (${new Date(p.late).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" })}쯤)`).join(", "))}</b>`) : ""}
      ${leave.length ? small(`이번에 빠지는 친구: <b>${esc(leave.map((c) => c.name).join(", "))}</b>${a.live && S.config.game.mode === "minecraft" ? " · 게임에서도 나가요" : ""}`) : ""}
      ${stay && !who.has(stay) ? small(`${esc(cast.find((c) => c.id === stay)?.name || "")} · 게임 속 몸을 맡고 있어서 남아요`) : ""}
      ${small(`이번${a.film ? "" : " 게임"}에만 이렇게 해요. 세션이 끝나면 원래대로 돌아와요.`)}
      <div class="row">${press("askReady", "이대로 준비", true)}${press("askSkip", "그냥 둘게요")}</div></div>`;
  }
  const chosen = (a) => new Set([...a.people.map((p) => p.hub || form.is[p.id]).filter(Boolean), ...form.add].filter((id) => !form.out.has(id)));
  function partyRow() {
    const p = view?.party;
    if (!p) return "";
    return `<div class="party-ask"><small class="help">이번 ${esc(p.game)}에는 <b>${esc(p.on.map((c) => c.name).join(", "))}</b>만 함께해요. 끝나면 원래대로 돌아와요.</small>
      <div class="row">${p.off.length ? `<select id="partyAdd" aria-label="친구 더 부르기" ${working ? "disabled" : ""}><option value="">친구 더 부르기</option>${p.off.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("")}</select>` : ""}${press("partyOff", "지금 원래대로")}</div></div>`;
  }
  async function party(what) {
    const a = view?.ask;
    if (what === "partyOff") { if (await act(what)) toast("친구들을 원래대로 돌려놨어요.", "ok"); return; }
    if (!a) return;
    if (what === "askReady" && !form.save && !a.film) return toast("세이브를 골라 주세요.", "error");
    const ok = await act(what, { id: a.id, ...(what === "askReady" ? { save: form.save, who: [...chosen(a)], is: form.is } : {}) });
    if (ok && what === "askReady") toast(S.status.active ? "준비했어요." : a.film ? "준비했어요. 영상 페이지에서 확장 프로그램의 같이 보기를 눌러 주세요." : "준비했어요. 이제 게임을 켜 주세요.", "ok");
  }
  document.addEventListener("click", (e) => { const b = e.target.closest?.("[data-party]"); if (b) party(b.dataset.party); });
  document.addEventListener("toggle", (e) => { if (form && e.target.matches?.("[data-party-more]")) form.more = e.target.open; }, true);
  document.addEventListener("change", (e) => {
    const t = e.target;
    if (t.id === "partyAdd") { if (t.value) act("partyAdd", { hub: t.value }); return; }
    if (!form) return;
    if (t.id === "partySave") form.save = t.value;
    else if (t.dataset.partyIs) form.is[t.dataset.partyIs] = t.value;
    else if (t.dataset.partyWho) { const id = t.dataset.partyWho; (t.checked ? form.add : form.out).add(id); (t.checked ? form.out : form.add).delete(id); }
    else return;
    draw();
  });

  /** One quiet line on the play screen, only for who picked a conversation. */
  function line() {
    if (!asked || was !== S.status.active) { asked = true; was = S.status.active; get(); }   // a session began or ended
    const top = askCard() + partyRow();
    if (!view?.pick && !view?.asleep?.length) return top;
    return top + quiet();
  }
  function quiet() {
    const r = view.run, on = S.status.active, name = esc(view.name || view.bedFrom || "대화");
    const btn = (what, text) => `<button type="button" class="btn small" data-convo="${what}" ${working ? "disabled" : ""}>${working === what ? "잠시만요…" : text}</button>`;
    const row = (text, b = "") => `<div class="row nowrap" style="padding:0 0 12px"><small class="help grow">${text}</small>${b}</div>`;
    const err = view.error ? ` · ${esc(view.error)}` : "";
    if (on && view.asleep?.length) return row(`${esc(view.asleep.join(", "))} · 자러 갔어요${err}`, btn("wake", "다시 부르기"));
    if (on) return view.error ? row(`마리나라 <b>${name}</b>${err}`, r?.state === "playing" && r.here ? "" : btn("start", "게임 중 표시하기")) : "";   // v0.127.0: all is well: nothing here, the switch is in the menu
    if (working === "send" || view.unsent) return row(`지난 세션을 아직 마리나라에 안 보냈어요${err}`, btn("send", "마리나라로 보내기") + `<button type="button" class="icon-x" data-convo="hush" title="안 보내고 지우기" aria-label="이 알림 지우기" ${working ? "disabled" : ""}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`);
    return "";
  }
  /** In the menu "더 보기" of the play screen. */
  function menu() {
    if (!view?.pick || !S.status.active) return "";
    return view.run?.state === "playing" && view.run.here ? `<small class="help">마리나라 <b>${esc(view.name || "대화")}</b>에 게임 중으로 보여요</small>` : `<button type="button" data-convo="start" ${working ? "disabled" : ""}>마리나라에 게임 중 표시하기</button>`;
  }
  /** The switches of the settings of "마리나라와 주고받기" (memlink.js draws around it and has the picker). */
  function body() {
    if (!view?.pick) return "";
    const check = (id, on, text, help) => `<label class="check"><input type="checkbox" id="${id}" ${on ? "checked" : ""}> <span class="ck-t">${text}</span></label><p class="hint">${help}</p>`;
    const list = (id, key, all, now, none, text) => `<select id="${id}" ${ownAttr(key)}>${ownOptions(key, all.map((n) => [n, n ? text(n) : none]), now)}</select>`;
    return `<label class="f"><span>게임에 들어올 때 가져올 최근 대화</span>${list("convoRecent", "convo.recent", [0, 5, 10, 20, 30, 50], view.recent, "가져오지 않기", (n) => `최근 ${n}개`)}</label><p class="hint">마리나라에서 나눈 말을 알고 이어서 말해요. 영화를 같이 볼 때도 똑같아요. 많이 가져올수록 토큰이 더 들어요.</p>` +
      `<label class="f"><span>마리나라가 알게 할 허브 대화</span>${list("convoShare", "convo.share", [0, 5, 10, 20, 30], view.share, "알리지 않기", (n) => `마지막 ${n}개`)}</label><p class="hint">게임 중에는 5분마다 새로 알려 주고, 끝난 뒤에는 그날까지만 남아요. 다음 날부터는 요약과 기억에 남는 장면만 읽어요.</p>` +
      check("convoSend", view.send, "세션이 끝나면 저절로 보내기", "지금부터 끝나는 세션의 요약을 마리나라 대화에 카드로 남겨요. 실패하면 플레이 화면에 보내기 버튼이 남아요.") +
      check("convoAuto", view.auto, "세션을 시작하면 바로 게임 중으로 표시하기", "꺼 두면 플레이 화면의 더 보기(⋯)에서 표시해요. 대화에서 먼저 시작한 게임에는 저절로 이어져요.") +
      check("convoBed", view.bed, "잘 시간 10~30분 전에 인사하고 먼저 자러 가기", `마리나라 스케줄의 잠자는 시간만 봐요. 일어날 시간까지는 게임에 오지 않아요.${view.bed && view.beds?.length ? ` 이번 게임에서는 ${view.beds.map((b) => `${esc(b.name)} ${new Date(b.at).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" })}쯤`).join(", ")} 인사해요.` : ""}`) +
      (note || view.error ? `<div class="notice warn">${esc(note || view.error)}</div>` : "");
  }
  function draw() {
    const root = $("#convoBox"); if (root && !ownBusy(root)) root.innerHTML = body();
    if (typeof drawPlayLive === "function") drawPlayLive();
  }
  async function act(what, extra) {
    if (working) return;
    working = what; note = ""; draw();
    try {
      const r = await post({ action: what, ...extra });
      if (what === "send") { toast(r.count ? `${r.count > 1 ? `세션 ${r.count}개의 요약을` : "세션 요약을"} 마리나라로 보냈어요.${r.retired ? " 전에 로어북에 넣은 글은 겹치지 않게 꺼 뒀어요." : ""}` : "새로 보낼 세션이 없어요.", r.noSummary ? "" : "ok"); if (typeof linkPanel !== "undefined") linkPanel.changed(); }
      return r;
    } catch (e) { note = e.message; toast(e.message, "error"); }
    finally { working = ""; draw(); }
  }
  document.addEventListener("click", (e) => { const b = e.target.closest?.("[data-convo]"); if (b) act(b.dataset.convo); });
  document.addEventListener("change", (e) => {
    const t = e.target;
    if (t.id === "convoShare") act("set", { share: Number(t.value) });
    else if (t.id === "convoRecent") act("set", { recent: Number(t.value) });
    else if (t.id === "convoSend") act("set", { send: t.checked });
    else if (t.id === "convoAuto") act("set", { auto: t.checked });
    else if (t.id === "convoBed") act("set", { bed: t.checked });
  });
  return { asleep: (name) => S.status.active && Boolean(view?.asleep?.includes(name)), line, menu, send: () => act("send"), pick: async (chat) => { await post({ action: "set", chat }); draw(); }, options: () => { if (!asked) { asked = true; get(); } return `<div id="convoBox">${body()}</div>`; }, changed: (v) => { view = v; draw(); } };
})();
