// v0.96.0: the Zomboid story notebook on the play screen; v0.98.0: the Minecraft chronicle on the memory page (server side: src/story.mjs). Uses api, esc, toast, $ from app.js.
const storyPanel = (() => {
  let view = null, form = "", pickedBook = "";
  const mc = () => S?.config.game.mode === "minecraft", tale = () => S?.config.game.mode === "general";   // v0.103.0: a streamed story game
  const kinds = () => ({ ...(mc() ? { animal: "이름 붙인 동물" } : {}), person: "인물", place: "장소", thread: "안 풀린 일" });
  const FROM = { game: ["게임", "게임이 알려 준 일이에요"], talk: ["대화", "누군가 말한 내용이에요"], screen: ["화면", "화면에서 읽은 내용이라 틀릴 수 있어요"] };
  const day = (t) => new Date(t).toLocaleDateString("ko-KR", { month: "long", day: "numeric" });
  const tag = (from, hand) => hand ? '<span class="tag" title="직접 적거나 고친 내용이라 모델이 바꾸지 않아요">직접</span>' : `<span class="tag" title="${FROM[from]?.[1] || ""}">${FROM[from]?.[0] || ""}</span>`;
  const btn = (act, text, id = "", extra = "") => `<button type="button" class="btn small ghost" data-story="${act}" data-id="${esc(id)}" ${extra}>${text}</button>`;
  const who = (b) => b.name || (mc() ? "이 세계" : tale() ? "이 이야기" : `생존자 ${b.n}`);
  const lived = (b) => b.hours ? ` · ${Math.max(1, Math.round(b.hours / 24))}일 생존` : "";

  function cardForm(c) {
    return `<form class="storyForm" data-form="card" data-id="${esc(c?.id || "")}">
      <select name="kind" aria-label="종류">${Object.entries(kinds()).map(([k, t]) => `<option value="${k}" ${c?.kind === k ? "selected" : ""}>${t}</option>`).join("")}</select>
      <input name="name" maxlength="60" required placeholder="이름" aria-label="이름" value="${esc(c?.name || "")}">
      <input name="text" maxlength="240" placeholder="기억할 내용" aria-label="기억할 내용" value="${esc(c?.text || "")}">
      <button class="btn small primary">저장</button>${btn("cancel", "취소")}</form>`;
  }
  function cardRow(c) {
    if (form === c.id) return cardForm(c);
    return `<div class="storyCard${c.done ? (c.kind === "animal" ? " gone" : " done") : ""}">${tag(c.from, c.hand)}<span class="grow"><b>${esc(c.name)}</b>${c.text ? " · " + esc(c.text) : ""}</span>
      ${c.kind === "thread" ? btn("cardDone", c.done ? "다시 열기" : "풀림", c.id) : c.kind === "animal" ? btn("cardDone", c.done ? "아직 있어요" : "떠났어요", c.id) : ""}${btn("edit", "고치기", c.id)}${btn("cardDrop", "지우기", c.id)}</div>`;
  }
  function facts(c) {
    return c.facts.length ? `<ol class="storyFacts">${c.facts.map((f) => `<li>${tag(f.from)}<span class="grow">${esc(f.text)}</span>${c.ended ? "" : `<button type="button" class="btn small ghost" data-story="dropFact" data-id="${esc(c.id)}" data-t="${f.t}" data-text="${esc(f.text)}" aria-label="이 기록 지우기">지우기</button>`}</li>`).join("")}</ol>` : "";
  }
  function chapter(c, i) {
    if (form === c.id) return `<form class="storyForm wide" data-form="chapter" data-id="${esc(c.id)}"><input name="title" maxlength="60" placeholder="제목" aria-label="챕터 제목" value="${esc(c.title || "")}">
      <textarea name="text" rows="5" maxlength="1200" required aria-label="챕터 내용">${esc(c.text || "")}</textarea><div class="row"><button class="btn small primary">저장</button>${btn("cancel", "취소")}</div></form>`;
    return `<article class="storyChapter"><h4>${i + 1}. ${esc(c.title || c.why)} <small>${day(c.at)}${c.title ? " · " + esc(c.why) : ""}</small></h4>
      <p>${c.text ? esc(c.text) : "아직 글로 정리하지 못했어요. 기록은 아래에 남아 있어요."}</p>
      <details data-key="${esc(c.id)}"><summary>기록 ${c.facts.length}개</summary>${facts(c)}</details>
      <div class="row">${btn("edit", "고치기", c.id)}${btn("write", c.text ? "다시 정리" : "정리하기", c.id, view.writer ? "" : 'disabled title="요약 모델 연결이 필요해요"')}</div></article>`;
  }
  function draw() {
    const root = $("#pzStory");
    if (!root || !view) return;
    const open = new Set([...root.querySelectorAll("details[open]")].map((d) => d.dataset.key));
    const box = root.querySelector(".storyBody"), books = view.books, b = books.find((x) => x.id === pickedBook) || books.at(-1);
    if (!b) { box.innerHTML = `<p class="watchNote">${mc() ? "마인크래프트를 켜고 세션을 시작하면 여기에 이야기가 쌓여요." : tale() ? "세션을 시작하고 이야기를 진행하면 여기에 쌓여요." : "좀보이드 세션을 시작하면 여기에 이야기가 쌓여요."}</p>`; return; }
    const now = b.ended ? null : b.chapters.at(-1), done = b.chapters.filter((c) => c.ended);
    const cards = Object.entries(kinds()).map(([k, t]) => {
      const rows = b.cards.filter((c) => c.kind === k).sort((x, y) => Boolean(x.done) - Boolean(y.done));
      if (!rows.length) return "";
      // a world has many places: they wait behind one line
      return mc() && k === "place" ? `<details data-key="places"><summary>${t} ${rows.length}곳</summary>${rows.map(cardRow).join("")}</details>` : `<h4>${t}</h4>${rows.map(cardRow).join("")}`;
    });
    const past = done.length ? `<h4>지난 챕터</h4>${done.map((c, i) => [c, i]).reverse().map(([c, i]) => chapter(c, i)).join("")}` : "";
    if (mc()) cards.push(cards.splice(2, 1)[0]);   // places last
    box.innerHTML = `
      ${view.on ? "" : '<p class="watchNote">지금은 꺼져 있어서 새로 적지 않고, 봇들도 참고하지 않아요.</p>'}
      ${mc() ? `<div class="row"><span class="grow"></span>${btn("close", "지금 챕터 마치기")}</div>` : `<div class="row"><select data-story-book aria-label="생존자">${books.slice().reverse().map((x) => `<option value="${esc(x.id)}" ${x === b ? "selected" : ""}>${esc(who(x))}${lived(x)}${x.how === "dead" ? " · 사망" : x.ended ? " · 끝난 기록" : ""}</option>`).join("")}</select>
        ${form === "name" ? `<form class="storyForm" data-form="book"><input name="name" maxlength="60" aria-label="생존자 이름" value="${esc(b.name)}"><button class="btn small primary">저장</button>${btn("cancel", "취소")}</form>` : btn("name", "이름 고치기")}
        <span class="grow"></span>${now ? btn("close", "지금 챕터 마치기") : ""}${btn("newBook", tale() ? "새 회차 시작" : "새 생존자로 시작")}</div>`}
      ${now ? `<h4>지금 챕터 <small>기록 ${now.facts.length}개</small></h4>${now.facts.length ? `<details data-key="now"><summary>기록 보기</summary>${facts(now)}</details><div class="watchLast">${esc(now.facts.at(-1).text)}</div>` : '<p class="watchNote">아직 적힌 일이 없어요.</p>'}` : ""}
      ${mc() ? past : ""}
      ${cards.join("")}
      <div class="row">${form === "new" ? cardForm(null) : btn("new", mc() ? "동물 · 인물 · 장소 · 안 풀린 일 추가" : "인물 · 장소 · 안 풀린 일 추가")}</div>
      ${mc() ? "" : past}`;
    for (const d of box.querySelectorAll("details")) d.open = open.has(d.dataset.key);
  }
  async function load() {
    if (!["zomboid", "minecraft", "general"].includes(S?.config.game.mode) || !$("#pzStory")) return;
    const got = await api("GET", "/api/story");
    if (got.world !== S.config.world || got.mode !== S.config.game.mode) return;
    // something is being typed: the new text waits until that is saved or dropped
    view = got;
    if (!form) draw();
  }
  async function send(action, extra = {}) {
    const b = view.books.find((x) => x.id === pickedBook) || view.books.at(-1);
    view = await api("POST", "/api/story", { world: view.world, book: b?.id, action, ...extra });
    form = "";
    if (action === "newBook") pickedBook = "";
    draw();
  }
  const fail = (e) => toast(e.message, "error");
  document.addEventListener("click", (ev) => {
    const el = ev.target.closest("[data-story]");
    if (!el || !view) return;
    const act = el.dataset.story, id = el.dataset.id;
    if (act === "cancel") { form = ""; return draw(); }
    if (act === "edit" || act === "new" || act === "name") { form = act === "edit" ? id : act; draw(); $("#pzStory .storyForm input")?.focus(); return; }
    if (act === "newBook") { if (confirm(tale() ? "지금 회차의 기록을 마치고 새 회차를 시작할까요? 지난 기록은 그대로 남아요." : "지금 생존자의 기록을 마치고 새 기록을 시작할까요? 지난 기록은 그대로 남아요.")) send("newBook").catch(fail); return; }
    if (act === "cardDrop" && !confirm("이 메모를 지울까요?")) return;
    if (act === "write" && view.books.some((b) => b.chapters.some((c) => c.id === id && c.hand)) && !confirm("직접 고친 내용을 지우고 요약 모델이 다시 쓰게 할까요?")) return;
    send(act, { id, ...(act === "dropFact" ? { t: Number(el.dataset.t), text: el.dataset.text } : {}) }).then(() => { if (act === "write" || act === "close") toast("요약 모델이 챕터를 정리하고 있어요."); }).catch(fail);
  });
  // v0.103.0: the mod that hands over the words of Disco Elysium
  // v0.105.0: and the one of Baldur's Gate 3
  // v0.127.0: on the connection page both stand side by side; the play screen shows the one of this game while it is missing
  async function gameMod(link, action) {
    const root = document.querySelector(`.tale-mod[data-link="${link}"]`);
    if (!root) return;
    if (action === "removeLoader" && !confirm("Script Extender를 게임에서 뺄까요? 이것을 쓰는 다른 모드도 멈춰요.")) return;
    if (action) root.querySelectorAll("button").forEach((x) => { x.disabled = true; });
    const st = action ? await api("POST", "/api/" + link, { action }).catch((e) => { gameMod(link).catch(() => {}); throw e; }) : await api("GET", "/api/" + link);
    const b = (a, t, cls = "") => `<button type="button" class="btn small ${cls}" data-talemod="${a}">${t}</button>`;
    const html = !st.found ? '<span class="watchNote">게임을 찾지 못했어요</span>' : !st.loader && link !== "bg3" ? '<span class="watchNote">게임 폴더에 모드 로더(BepInEx)가 없어요</span>' : !st.loader || !st.installed ? b("install", "연결 모드 설치", "primary") + (link !== "bg3" ? "" : !st.loader ? ' <span class="watchNote">Script Extender도 GitHub에서 받아 함께 넣어요 (6MB)</span>' : " " + b("removeLoader", "Script Extender 빼기", "ghost")) : !st.current ? b("install", "연결 모드 업데이트", "primary") : b("remove", "연결 모드 빼기", "ghost");
    for (const el of document.querySelectorAll(`.tale-mod[data-link="${link}"]`)) { el.innerHTML = html; if (el.dataset.need) el.closest(".strip").hidden = !st.found || Boolean(st.loader && st.installed && st.current); }
    if (action) toast(action === "removeLoader" ? "Script Extender를 뺐어요." : action === "remove" ? "연결 모드를 뺐어요." : "연결 모드를 넣었어요. 게임을 켜면 연결돼요.");
  }
  document.addEventListener("click", (ev) => { const a = ev.target.closest("[data-talemod]"); if (a) gameMod(a.closest(".tale-mod").dataset.link, a.dataset.talemod).catch(fail); });
  document.addEventListener("submit", (ev) => {
    const f = ev.target.closest("#pzStory form");
    if (!f) return;
    ev.preventDefault();
    send(f.dataset.form, { id: f.dataset.id, ...Object.fromEntries(new FormData(f)) }).catch(fail);
  });
  document.addEventListener("change", (ev) => { if (ev.target.matches?.("[data-story-book]")) { pickedBook = ev.target.value; form = ""; draw(); } });
  return {
    /** What the window "이야기 노트" holds. */
    html: () => `<div id="pzStory" class="in-win">
      ${tale() ? "" : `<div class="row">${check("이야기 노트 쓰기 · 큰일을 생존자별로 적고 봇들이 기억해요 (챕터가 끝날 때 요약 모델 1번)", "config.game.zomboid.story")}</div>`}
      <p class="watchNote">화면 읽기까지 이어 보려면 화면 공유를 켜 두세요. 직접 고친 내용은 모델이 바꾸지 않아요.</p><div class="storyBody"></div></div>`,
    /** The Minecraft chronicle: a tab of the memory page. */
    page: () => `<section class="card" id="pzStory"><div class="sec-head"><div class="grow"><h2>마을 연대기</h2><div class="hint">집과 건물, 이름을 지어 준 동물, 찾은 곳, 끝낸 퀘스트, 죽거나 죽을 뻔한 곳을 이 세계의 이야기로 적어 둬요. 큰일로 챕터가 끝나면 요약 모델이 한 번 정리해요.</div></div></div>
      <div class="checks">${check("연대기 쓰기 · 큰일을 적어 두고 캐릭터들이 기억해요", "config.game.minecraft.story")}
        ${check("예전 장소에 다시 가면 한 명이 떠올리기 · 20분에 한 번까지, 같은 곳은 하루 한 번 (메인 모델 1번)", "config.game.minecraft.placeRecall")}</div>
      <div class="storyBody"></div></section>`,
    editing: () => Boolean(form && $("#pzStory .storyForm")),
    sync() { form = ""; if (view && (view.world !== S?.config.world || view.mode !== S?.config.game.mode)) view = null; draw(); load().catch(() => {}); for (const link of new Set([...document.querySelectorAll(".tale-mod")].map((x) => x.dataset.link))) gameMod(link).catch(() => {}); },
    changed() { load().catch(() => {}); },
  };
})();
