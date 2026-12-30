// v0.101: memories from SillyTavern / Marinara Engine and back, with one click or by copy and paste (server side: src/memlink.mjs, src/applink.mjs). Uses api, esc, toast, askOk, sec, $, S from app.js.

/** The summaries in a JSON file a summary extension exported (or a chat file with them inside), oldest first. null = not JSON.
 *  Formats differ, so it goes by field names: texts under a "summary" name win; settings, prompts and chat lines are left out. */
function summariesFromJson(raw) {
  raw = String(raw || "").replace(/^\uFEFF/, "").trim();
  if (!/^[{[]/.test(raw)) return null;
  let data;
  try { data = JSON.parse(raw); } catch { try { data = raw.split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l)); } catch { return null; } }
  if (!data || typeof data !== "object") return null;
  const SUM = /summar|요약/i, TEXT = ["summary", "요약", "content", "text", "memory", "value", "description"];
  const SKIP = /prompt|setting|config|preset|template|regex|api|token|version|model|^(mes|swipes|swipe_info|name|title|id|uid|key|keys|keysecondary|comment|type|role|private|metadata_schema)$/i;
  const found = [], add = (text, named) => { text = text.trim(); if (text && !found.some((x) => x.text === text)) found.push({ text, named }); };
  const walk = (v, named, depth) => {
    if (!v || typeof v !== "object" || depth > 12) return;
    if (Array.isArray(v)) return v.forEach((x) => typeof x === "string" ? named && add(x, named) : walk(x, named, depth + 1));
    if (v.failed === true || v.disable === true || v.enabled === false || v.private === true) return;
    const own = TEXT.find((k) => typeof v[k] === "string" && v[k].trim());
    if (own && (named || own !== "value")) add(v[own], named || SUM.test(own));
    for (const [k, x] of Object.entries(v)) {
      if (k === own || SKIP.test(k)) continue;
      const here = named || SUM.test(k);
      if (typeof x === "string") { if (SUM.test(k) || (named && /^\d+$/.test(k))) add(x, true); } else walk(x, here, depth + 1);
    }
  };
  walk(data, false, 0);
  const named = found.filter((x) => x.named);
  return (named.length ? named : found).map((x) => x.text);
}

const linkPanel = (() => {
  const APPS = { st: "실리태번", marinara: "마리나라 엔진" };
  const FROM = { ...APPS, other: "그 밖의 앱" };
  const blank = () => ({ id: "", text: "", title: "", who: [], source: "" });
  let view = null, app = localStorage.getItem("hub-link-app") || "", draft = blank();
  let out = "", edited = false, asked = 0, chats = null, chatsNote = "", working = "";   // chats: Marinara's conversations, once asked for
  let previews = [], step = "";   // what came from Marinara, to look over before it is kept; private chats ticked along with a group
  const picked1 = () => chats?.find((c) => c.id === view.app.chat);
  /** The private chat of each member of a group: the latest one that has a summary, else the latest. */
  const privates = (g) => (g?.people?.length > 1 ? g.people : []).map((p) => { const own = chats.filter((c) => c.people?.length === 1 && c.people[0].id === p.id); return { p, chat: own.find((c) => c.summaries) || own[0] }; });
  const aka = (p) => p.hub && p.hub.toLowerCase() !== p.name.toLowerCase() ? `${p.hub} (${p.name})` : p.name;
  /** The private chats that come along, and who is who. */
  function members() {
    const found = privates(picked1()).filter((r) => r.chat);
    return found.length ? `<div class="f"><span>개인챗도 함께 받기</span><div class="link-who">${found.map(({ p, chat }) => `<label class="check"><input type="checkbox" data-link-alone="${esc(p.id)}" ${view.app.pull.alone.includes(p.id) ? "checked" : ""} ${chat.summaries && p.hub && !working ? "" : "disabled"}> <span class="ck-t">${esc(aka(p))}${chat.summaries ? "" : " · 요약 없음"}</span></label>`).join("")}</div>
        <small class="help">둘만의 사이와 약속만 서너 줄로 줄여서 그 캐릭터만 아는 기억으로 넣어요. 고른 사람마다 요약 모델을 한 번씩 더 불러요.</small></div>` : "";
  }
  function names() {
    const all = picked1()?.people || [];
    return all.length ? `<div class="f"><span>마리나라의 누가 허브의 누구인가요?</span><div class="grid">${all.map((p) => `<label class="f"><span>${esc(p.name)}</span><select data-link-hub="${esc(p.id)}"><option value="">허브에 없음</option>${S.characters.map((c) => `<option value="${esc(c.id)}" ${c.name === p.hub ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label>`).join("")}</div></div>` : "";
  }
  /** What is folded open stays open when the page is drawn again. */
  const opened = new Set(), fold = (id, title, html, on) => `<details data-link-fold="${id}" ${on || opened.has(id) ? "open" : ""}><summary>${title}</summary>${html}</details>`;
  document.addEventListener("toggle", (ev) => { const id = ev.target.dataset?.linkFold; if (id) ev.target.open ? opened.add(id) : opened.delete(id); }, true);
  let conn = {};   // address and login being typed; undefined = as saved
  const isLocal = (u) => /^(https?:\/\/)?(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(String(u).trim());
  /** What http:// means for this address (the same places as placeOf in src/applink.mjs). "" = nothing to warn about. */
  function plain(u) {
    u = String(u).trim();
    if (!u || isLocal(u) || /^https:/i.test(u)) return "";
    const h = u.replace(/^http:\/\//i, "").split(/[/:]/)[0], ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h)?.slice(1).map(Number);
    if (ip?.[0] === 100 && ip[1] >= 64 && ip[1] < 128 || /\.ts\.net$/i.test(h) || /\[fd7a:115c:a1e0:/i.test(u)) return "";   // Tailscale encrypts by itself
    if (ip && (ip[0] === 10 || ip[0] === 192 && ip[1] === 168 || ip[0] === 172 && ip[1] >= 16 && ip[1] < 32) || /\.local$/i.test(h) || !h.includes(".")) return "같은 와이파이 안에서는 비밀번호와 기억이 암호화되지 않고 오가요. 집 와이파이라면 괜찮고, 여럿이 쓰는 와이파이라면 테일스케일 주소를 쓰세요.";
    return "http:// 주소라서 비밀번호와 기억이 암호화되지 않고 오가요. 인터넷에 있는 서버라면 https:// 주소를 쓰세요.";
  }
  const num = (n) => Number(n).toLocaleString("ko-KR");
  const HOW_IN = {
    st: "쓰시는 요약 확장에서 <b>JSON으로 내보낸 파일</b>을 고르거나, 요약 글을 복사해 붙여 넣으세요. 기본 확장이라면 <b>채팅 요약(Summarize)</b>의 <b>현재 요약</b> 칸이에요.",
    marinara: "마리나라에서 대화 설정 → <b>Automatic Summarization</b> → <b>Edit Summaries</b>를 열고, 날짜나 주를 펼쳐 Summary와 Key Details를 복사해 붙여 넣으세요. 여러 날을 이어 붙여도 돼요.",
  };
  const HOW_OUT = {
    st: `<li>실리태번에서 채팅을 열고, 입력칸 왼쪽 메뉴 → <b>작가 노트(Author's Note)</b>에 붙여 넣어요. 다음에 보낼 때는 <b>[함께 한 게임의 기억]</b>부터 끝 표시까지 새 글로 바꿔요.</li>
      <li>요약 확장의 <b>요약 설정</b>에서 <b>WI/AN 없음</b>을 켜 두면 작가 노트가 요약에 섞이지 않아요.</li>
      <li><b>현재 요약</b> 칸에 붙여도 되지만, 다음 자동 요약 때 모델이 칸 전체를 다시 쓰면서 줄거나 빠질 수 있어요. 원래 요약은 지우지 말고 맨 아래에 붙이세요.</li>`,
    marinara: `<li>버튼으로 보내는 쪽이 나아요. 버튼은 게임 카드로 넣어서 마리나라가 알아서 요약해요. 버튼을 쓸 수 없을 때만 아래처럼 하세요.</li>
      <li><b>Edit Summaries</b>에서 가장 최근의 <b>지난주(week)</b>를 펼치고 <b>Add key detail</b>을 눌러 새 칸에 붙여 넣은 뒤 저장해요. Key Details는 캐릭터가 꼭 기억할 내용으로 전달돼요.</li>
      <li>주간 요약이 아직 없으면 날짜 칸에 붙여도 돼요. 이번 주 날짜는 주가 끝나 합쳐질 때 다시 쓰일 수 있어요.</li>
      <li>요약이 하나도 없는 새 대화에는 아직 붙일 칸이 없어요. 하루 대화가 끝나고 요약이 생긴 뒤에 붙이세요.</li>`,
  };
  const box = (attr, value, on, label) => `<label class="check"><input type="checkbox" ${attr} value="${esc(value)}" ${on ? "checked" : ""}> <span class="ck-t">${esc(label)}</span></label>`;

  function entry(x) {
    return `<div class="life-row"><span class="grow"><b>${esc(x.title || FROM[x.source])}</b> <small>${x.title ? esc(FROM[x.source]) + " · " : ""}${x.who.length ? esc(x.who.join(", ")) + "만 알아요" : "모두 알아요"} · ${num(x.text.length)}자${x.on === false ? " · 꺼짐" : x.text.length <= 900 ? "" : x.full ? " · 늘 전부 들어가요" : x.gist ? " · 핵심만 늘 들어가요" : " · 핵심을 정리하기 전이라 전부 들어가요"}</small>
      ${x.gist && !x.full ? `<details><summary>늘 기억하는 핵심</summary><p style="white-space:pre-wrap">${esc(x.gist.text)}</p></details>` : ""}<details><summary>내용 보기</summary><p style="white-space:pre-wrap">${esc(x.text)}</p></details>${x.text.length > 900 && x.on !== false ? `<button type="button" class="btn small" data-link="full" data-id="${esc(x.id)}">${x.full ? "핵심만 넣기" : "늘 전부 넣기"}</button>` : ""}</span>
      <button type="button" class="btn small" data-link="toggle" data-id="${esc(x.id)}">${x.on === false ? "켜기" : "끄기"}</button><button type="button" class="btn small" data-link="edit" data-id="${esc(x.id)}">고치기</button><button type="button" class="btn small plain" data-link="drop" data-id="${esc(x.id)}">지우기</button></div>`;
  }
  /** The one-click part. */
  const goSet = (text) => `<button type="button" class="btn" data-act="goTab" data-tab="apps">${text}</button>`;
  function quick(set) {
    const a = view.app;
    if (app === "marinara") {
      const list = chats || (a.chat ? [{ id: a.chat, name: "지난번에 고른 대화", who: [], summaries: 1 }] : []);
      const lost = (picked1()?.people || []).filter((p) => !p.hub), days = { 1: "최근 하루", 3: "최근 3일", 7: "최근 7일", 0: "전체" };
      const chat = `<label class="f"><span>마리나라 대화</span><select id="linkChat" ${list.length ? "" : "disabled"}><option value="">${list.length ? "대화를 고르세요" : "불러온 대화가 없어요"}</option>${list.map((c) => `<option value="${esc(c.id)}" ${c.id === a.chat ? "selected" : ""}>${esc(c.name)}${c.who.length ? " · " + esc(c.who.join(", ")) : ""}</option>`).join("")}</select><small class="help">${chatsNote ? esc(chatsNote) : "한 번만 고르면 돼요. 받기, 보내기, 게임 카드, 자러 가는 시간이 모두 이 대화를 써요."}</small></label>`;
      if (!set) return sec("마리나라와 주고받기", "", `${chat}
        <div class="row"><button type="button" class="btn primary" data-link="pull" ${a.chat && !working ? "" : "disabled"}>${working === "pull" ? (step || (a.pull.short ? "정리하는 중…" : "가져오는 중…")) : "마리나라에서 받기"}</button><button type="button" class="btn primary" data-link="send" ${a.chat && !working ? "" : "disabled"}>${working === "send" ? "보내는 중…" : "마리나라로 보내기"}</button>${goSet(chatsNote && !list.length ? "주소 확인하기" : "받는 방식 바꾸기")}</div>
        <p class="hint" style="margin:10px 0 0"><b>받기</b>는 그 대화의 기억을 지금 세이브(<b>${esc(view.world)}</b>)에 넣어요. 다시 받으면 새 글로 바뀌어요.<br><b>보내기</b>는 아직 안 보낸 세션의 요약을 그 대화에 카드로 남겨요. 이미 보낸 세션은 다시 보내지 않아요.</p>
        ${lost.length && S.characters.length ? `<p class="hint" style="margin:8px 0 0">허브에서 못 찾은 이름이 있어요: ${esc(lost.map((p) => p.name).join(", "))}. <b>받는 방식 바꾸기</b>에서 누구인지 고를 수 있어요.</p>` : ""}
        ${previews.length ? `<div class="link-preview" style="margin-top:12px">${previews.map((p, i) => `<label class="f"><span>${p.alone ? `${esc(p.alone)}만 아는 기억` : "가져온 글"} <small class="count" data-link-count="${i}">${num(p.text.length)}자</small></span><textarea rows="${p.alone ? 5 : 10}" data-link-pre="${i}" ${p.alone ? "" : 'id="linkPre"'}>${esc(p.text)}</textarea><small class="help">${esc(p.title)} · 원래 요약은 ${num(p.whole)}자예요.${p.again ? " 전에 이 대화에서 가져온 기억을 바꿔요." : ""}${!p.alone && !p.who.length ? " 모두 아는 기억으로 들어가요." : ""}</small></label>`).join("")}
          <p class="hint">고친 뒤 넣어도 돼요. 비운 칸은 넣지 않아요.</p>
          <div class="row"><button type="button" class="btn primary" data-link="keep" ${working ? "disabled" : ""}>${previews.length > 1 ? `${previews.length}개 모두 넣기` : "이 세이브에 넣기"}</button><button type="button" class="btn" data-link="unkeep">취소</button></div></div>` : ""}`);
      return sec("마리나라와 주고받는 방식", "", `${chat}<div class="grid"><label class="f"><span>받을 범위</span><select id="linkDays" ${ownAttr("link.days")}>${ownOptions("link.days", [1, 3, 7, 0].map((k) => [k, days[k]]), a.pull.days)}</select></label></div>
          <label class="check"><input type="checkbox" id="linkShort" ${a.pull.short ? "checked" : ""}> <span class="ck-t">관계와 약속 위주로 짧게 정리해서 받기</span></label><p class="hint">요약 모델을 한 번 불러요. 끄면 고른 날의 요약을 그대로 받아요.</p>
          <label class="check"><input type="checkbox" id="linkLook" ${a.pull.look ? "checked" : ""}> <span class="ck-t">넣기 전에 글을 보고 고치기</span></label><p class="hint">꺼 두면 바로 넣어요. 직접 고친 기억을 바꾸게 될 때는 꺼 두어도 먼저 보여 줘요.</p>
          ${members()}
          ${window.convoPanel?.options() || ""}
          ${names()}`) + sec("연결 주소", "", `
        <details ${conn.open || !list.length ? "open" : ""} id="linkConn"><summary>마리나라 주소 <small class="count">${esc(a.marinara)}</small></summary>
          ${a.places.length > 1 ? `<label class="f"><span>전에 연결한 주소</span><select id="linkPlace">${a.places.map((p) => `<option value="${esc(p.url)}" ${p.url === a.marinara ? "selected" : ""}>${esc(p.url)}</option>`).join("")}</select><small class="help">고르면 바로 그 주소로 연결해요.</small></label>` : ""}
          <label class="f"><span>주소</span><input type="text" id="linkUrl" value="${esc(conn.url ?? a.marinara)}" placeholder="http://127.0.0.1:7860" spellcheck="false"></label>
          <div class="grid"><label class="f"><span>아이디</span><input type="text" id="linkUser" value="${esc(conn.user ?? a.marinaraUser)}" autocomplete="off" spellcheck="false"></label>
          <label class="f"><span>비밀번호</span><input type="password" id="linkPass" value="${esc(conn.pass || "")}" autocomplete="new-password" placeholder="${a.marinaraUser ? "저장됨 · 바꿀 때만 적으세요" : ""}"></label></div>
          <p class="hint"><b>이 PC</b>에서 켰으면 http://127.0.0.1:7860 그대로 두고, 아이디와 비밀번호를 비워 두세요.<br>
            <b>테일스케일</b>이면 마리나라가 켜진 기기의 100으로 시작하는 주소를 적으세요. 보통 아이디와 비밀번호는 없어도 돼요.<br>
            <b>같은 와이파이</b>면 그 기기의 192.168로 시작하는 주소를 적으세요. 마리나라에 원격 로그인을 정해 두고 여기에도 적어야 해요. <b>서버</b>도 원격 로그인을 적으세요.<br>비밀번호는 이 PC의 허브 폴더에 암호화 없이 저장돼요.</p>
          <div class="notice warn" id="linkPlain" ${plain(conn.url ?? a.marinara) ? "" : "hidden"}>${plain(conn.url ?? a.marinara)}</div>
          <div class="row"><button type="button" class="btn" data-link="connect">연결</button><button type="button" class="btn" data-link="chats">대화 목록 새로고침</button>${a.places.length > 1 ? '<button type="button" class="btn plain" data-link="forget">다른 주소 지우기</button>' : ""}</div></details>`);
    }
    const setup = `<div class="row nowrap"><input type="text" id="linkDir" value="${esc(a.tavern)}" placeholder="예: D:\\SillyTavern" aria-label="SillyTavern 폴더"><button type="button" class="btn ${a.tavernState === "ok" ? "" : "primary"}" data-link="install">${{ none: "연결 확장 설치", old: "업데이트", ok: "다시 설치" }[a.tavernState]}</button></div><small class="help">Start.bat이 들어 있는 SillyTavern 폴더예요. 설치한 뒤 실리태번 페이지를 새로고침하세요.</small>
      <details><summary>직접 설치하기</summary><ol class="hint link-steps"><li>이 폴더를 통째로 복사하세요.<br><code style="user-select:all;overflow-wrap:anywhere">${esc(a.extension)}</code></li><li>실리태번 폴더 안의 <code style="overflow-wrap:anywhere">public\\scripts\\extensions\\third-party</code>에 붙여 넣으세요.</li>${a.port === 4317 ? "" : `<li>붙여 넣은 폴더의 <code>index.js</code>에서 <code>4317</code>을 <code>${a.port}</code>로 바꾸세요.</li>`}<li>실리태번 페이지를 새로고침하면 확장 메뉴에 <b>게임 컴패니언 허브</b>가 생겨요.</li></ol></details>`;
    if (set) return sec("실리태번 연결 확장", "", `${a.tavernState === "old" ? '<div class="notice warn">연결 확장의 새 버전이 있어요. 업데이트해 주세요.</div>' : ""}<p class="hint">설치하면 열어 둔 채팅에서 버튼으로 기억을 주고받을 수 있어요.</p>${setup}`);
    return sec("버튼으로 주고받기", "", a.tavernState === "none" ? `<p class="hint">실리태번에 작은 연결 확장을 설치하면, 열어 둔 채팅에서 버튼으로 주고받을 수 있어요.</p>${goSet("확장 설치하러 가기")}`
      : `${a.tavernState === "old" ? `<div class="notice warn row"><span class="grow">연결 확장의 새 버전이 있어요.</span>${goSet("업데이트하러 가기")}</div>` : ""}<ol class="hint link-steps" style="margin-top:0"><li>실리태번에서 채팅을 열고 확장 메뉴 → <b>게임 컴패니언 허브</b>를 펼치세요.</li>
        <li><b>요약을 허브로 보내기</b>: 이 채팅의 요약을 지금 세이브에 넣어요. Scenario Summarizer와 기본 채팅 요약을 읽어요. 다른 요약 확장을 쓴다면 아래에 글이나 JSON으로 붙여 넣으세요.</li>
        <li><b>허브 기억 받기</b>: 아래에서 고른 항목을 이 채팅의 프롬프트에 넣어요. 요약이나 작가 노트는 건드리지 않아요.</li></ol>`);
  }
  const sent = (id) => app === "marinara" && Boolean(chats?.find((c) => c.id === view.app.chat)?.sent?.includes(id));
  function body() {
    if (!view) return '<div class="card empty">불러오는 중이에요.</div>';
    const cast = [...new Set([...S.characters.filter((c) => c.enabled !== false).map((c) => c.name), ...draft.who])], pick = view.pick[app];
    const counts = [[0, "넣지 않기"], ...[1, 3, 5, 10, 20].map((n) => [n, `최근 ${n}개`])];
    const M = app === "marinara", part = (id, title, html, on) => M ? fold(id, title, html, on) : sec(title, "", html);   // by hand is the exception for Marinara
    const byHand = part("out", M ? "골라서 보내기 · 복사하기" : `${APPS[app]}에 보낼 기억`, `<div class="seg" role="radiogroup" aria-label="보낼 범위" style="margin-bottom:12px">${[["", "전체 기억에서 고르기"], ["one", "한 세션만"]].map(([k, t]) => `<button type="button" data-link="scope" data-scope="${k}" class="${Boolean(k) === Boolean(pick.one) ? "on" : ""}" role="radio" aria-checked="${Boolean(k) === Boolean(pick.one)}" ${view.list.length ? "" : "disabled"}>${t}</button>`).join("")}</div>
        ${pick.one ? `<label class="f"><span>세션</span><select id="linkOne">${view.list.map((s) => `<option value="${esc(s.id)}" ${s.id === pick.one ? "selected" : ""}>${esc(`${new Date(s.at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} · 장면 ${s.scenes}개 · ${s.what}`)}${sent(s.id) ? " · 보냄" : ""}</option>`).join("")}</select><small class="help">${app === "marinara" ? "그 세션의 요약만 보내요. 길면 보낼 때 2~5문장 정도로 줄여요. " : "그 세션의 요약과 장면을 글 하나로 묶어요. "}${app === "marinara" ? (sent(pick.one) ? "이 대화에 이미 보냈어요. 아직 요약되기 전이라면 다시 보내서 바꿀 수 있어요." : "") : "버튼으로 보내면 전에 보낸 허브 기억 대신 들어가요."}</small></label>` : `${app === "marinara" ? '<p class="hint" style="margin:0 0 12px">세션 요약만 보내요. 긴 요약은 보낼 때 요약 모델이 2~5문장 정도로 줄여요. 허브에 있는 요약은 그대로예요.</p>' : `<div class="link-who">${[["arcs", "우리 이야기"], ["people", "사람들"], ["promises", "약속"], ["world", "월드 메모"]].map(([k, t]) => box("data-link-part", k, pick.parts.includes(k), t)).join("")}</div>`}
        <label class="f"><span>세션 요약</span><select id="linkSessions" ${ownAttr("link.sessions")}>${ownOptions("link.sessions", counts, pick.sessions)}</select></label>`}
        <label class="f"><span>보낼 글 <small id="linkCount" class="count"></small></span><textarea rows="12" id="linkOut" placeholder="고른 항목에 아직 기억이 없어요."></textarea><small class="help">복사하기 전에 고쳐도 돼요. 허브의 기억은 바뀌지 않아요. 처음과 끝 표시를 남겨 두면 나중에 가져올 때 이 부분을 빼고 가져와요.${app === "st" ? " 실리태번의 '허브 기억 받기'는 고른 항목을 그대로 보내고, 여기서 고친 글은 쓰지 않아요." : ""}</small></label>
        <div class="row">${app === "marinara" ? `<button type="button" class="btn" data-link="push" ${view.app.chat && !working ? "" : "disabled"}>${working === "push" ? "보내는 중…" : "이 글 보내기"}</button>` : ""}<button type="button" class="btn" data-link="copy">복사하기</button></div>
        <details><summary>직접 붙여 넣는 방법</summary><ol class="hint link-steps">${HOW_OUT[app]}</ol></details>`) + part("in", draft.id ? "가져온 기억 고치기" : "글로 붙여 넣어 가져오기", `<p class="hint">${HOW_IN[app]}</p>
        <label class="f"><span>기억 내용</span><textarea rows="8" id="linkText" placeholder="여기에 붙여 넣으세요. JSON도 돼요.">${esc(draft.text)}</textarea></label>
        <div class="row"><label class="btn" for="linkFile" tabindex="0" role="button">파일 고르기</label><input type="file" id="linkFile" accept=".json,.jsonl,.txt,.md" hidden><small class="help">요약만 꺼내서 위 칸에 넣어요. 확인하고 고친 뒤 가져오세요.</small></div>
        <label class="f"><span>제목 (선택)</span><input type="text" id="linkTitle" maxlength="60" value="${esc(draft.title)}" placeholder="예: 미르와의 채팅"></label>
        <div class="f"><span>누가 아는 기억인가요?</span><div class="link-who">${cast.map((n) => box("data-link-who", n, draft.who.includes(n), n)).join("")}</div><small class="help">그 채팅에 있던 캐릭터만 고르세요. 아무도 고르지 않으면 모두 알아요.</small></div>
        <div class="row"><button type="button" class="btn primary" data-link="save">${draft.id ? "바꾸기" : "가져오기"}</button>${draft.id ? '<button type="button" class="btn" data-link="cancel">취소</button>' : ""}</div>`, Boolean(draft.id));
    const set = $("#linkBox").dataset.part === "set";   // v0.127.0: how it works is a settings page, the buttons stay with the memories
    return `<section class="card"><div class="seg" role="radiogroup" aria-label="주고받을 앱">${Object.entries(APPS).map(([k, t]) => `<button type="button" data-link="app" data-app="${k}" class="${app === k ? "on" : ""}" role="radio" aria-checked="${app === k}">${t}</button>`).join("")}</div>
        <p class="hint" style="margin:10px 0 0">${app === "marinara" ? "" : "AI를 부르지 않고, "}기억은 ${app === "marinara" && !isLocal(view.app.marinara) ? "이 PC와 마리나라가 켜진 기기 사이에서만" : "이 PC 안에서만"} 오가요${app === "marinara" ? " (요약할 때는 요약 모델에도 보내요)" : ""}.</p></section>` +
      quick(set) + (set ? "" :
      (M ? "" : byHand) +
      sec(`가져온 기억 <span class="count">${view.entries.length}개</span>`, "", `<p class="hint">긴 기억은 핵심만 늘 들어가고, 나머지는 대화에 어울릴 때 떠올려요. 핵심은 요약 모델이 한 번만 정리해요 (${num(view.used)} / ${num(view.max)}자). 요약이 새로 바뀌면 고치기에서 통째로 바꾸세요.</p>
        ${view.entries.map(entry).join("")}`) + (M ? `<section class="card link-hand">${byHand}</section>` : ""));
  }
  function count() { const c = $("#linkCount"), o = $("#linkOut"); if (c && o) { c.textContent = `${num(o.value.length)}자`; $("[data-link=copy]").disabled = !o.value.trim(); } }
  function draw() { const root = $("#linkBox"); if (!root) return; root.innerHTML = body(); if ($("#linkOut")) $("#linkOut").value = out; count(); }
  const post = (action, extra = {}) => api("POST", "/api/memlink", { world: view.world, action, ...extra });
  async function build(force, pick) {
    if (!view || !$("#linkOut") || (edited && !force)) return;
    if (pick) view.pick[app] = pick;
    const seq = ++asked, r = await post("build", { target: app, ...pick });
    if (seq !== asked) return;
    out = r.text; edited = false;
    if ($("#linkOut")) { $("#linkOut").value = out; count(); }
  }
  const picked = () => view.pick[app].one ? { ...view.pick[app], one: $("#linkOne").value } : ({ one: "", parts: [...document.querySelectorAll("[data-link-part]:checked")].map((x) => x.value), sessions: Number($("#linkSessions").value) });
  const remote = (path, extra) => api("POST", "/api/memlink/" + path, { world: view.world, ...extra });
  /** Marinara's conversations. Quiet = asked by the page itself, so a closed Marinara is a note, not an error. */
  async function findChats(quiet, to) {
    try { const r = await remote("marinara", { action: "chats", ...to });
      if (to) conn = {};
      chats = r.chats; view.app = { ...r.app, chat: view.app.chat }; chatsNote = chats.length ? "" : "마리나라에 Conversation 모드 대화가 없어요."; if (chats.length && !chats.some((c) => c.id === view.app.chat)) view.app.chat = ""; }
    catch (e) { chatsNote = e.message; if (!quiet || /로그인|비밀번호/.test(e.message)) conn.open = !isLocal(view.app.marinara) || !quiet; if (!quiet) toast(e.message, "error"); }
    draw();
  }
  async function load() {
    if (!$("#linkBox")) return;
    const got = await api("GET", "/api/memlink");
    if (got.world !== S.config.world) return;
    if (view && view.world !== got.world) reset();
    app ||= got.app.chat ? "marinara" : "st";
    view = { ...got, app: { ...got.app, chat: view?.app.chat || got.app.chat, pull: view?.app.pull || got.app.pull } }; draw(); await build();
    if (app === "marinara" && !chats) await findChats(true);
  }
  /** Puts a file or a pasted JSON into the box as plain text to look over; nothing is saved yet. */
  function take(raw, title = "") {
    const list = summariesFromJson(raw);
    if (list && !list.length) throw new Error("이 JSON에서 요약을 찾지 못했어요. 요약 글을 복사해서 붙여 넣어 주세요.");
    if (!list && /^\s*[{[]\s*["{]/.test(raw)) throw new Error("JSON이 중간에 끊겼거나 형식이 맞지 않아요. 다시 내보내 주세요.");
    const others = view.entries.reduce((n, x) => n + (x.on === false || x.id === draft.id ? 0 : x.text.length), 0), room = Math.min(6000, view.max - others);
    if (room < 500) throw new Error("가져온 기억이 가득 찼어요. 안 쓰는 기억을 끄거나 지워 주세요.");
    let rows = list || [String(raw).trim()], all = rows.length, cut = false;
    while (rows.length > 1 && rows.join("\n\n").length > room) rows = rows.slice(1);
    let text = rows.join("\n\n");
    if (text.length > room) { text = text.slice(-room).trim(); cut = true; }
    draft.text = text; if (title && !draft.title) draft.title = title.slice(0, 60);
    draw(); $("#linkText").focus();
    toast(list ? `요약 ${num(rows.length)}개를 꺼냈어요.${rows.length < all || cut ? ` 길어서 최근 내용만 넣었어요 (전체 ${num(all)}개).` : ""} 확인하고 가져오기를 누르세요.` : `파일을 읽었어요.${cut ? " 길어서 끝부분만 넣었어요." : ""} 확인하고 가져오기를 누르세요.`, "ok");
  }
  function reset() { view = null; previews = []; draft = blank(); out = ""; edited = false; asked++; }
  const fail = (e) => toast(e.message, "error");
  /** What is on the page goes into the save. */
  async function keep() {
    previews = previews.filter((p) => p.text.trim());
    if (!previews.length) { draw(); return; }
    working = "keep"; draw();
    let cut = false, open = false, count = 0;
    try {
      while (previews.length) {   // what is in leaves the list, so a failure keeps only the rest
        const p = previews[0];
        view = await remote("marinara", { action: "keep", chat: p.key.replace(/^marinara:/, ""), title: p.title, who: p.who, text: p.text, alone: Boolean(p.alone) });
        previews.shift(); count++; cut ||= view.cut; open ||= !view.who.length;
      }
      toast(`'${view.world}' 세이브에 ${count > 1 ? `기억 ${count}개를 ` : ""}받았어요. 아래 가져온 기억에서 고칠 수 있어요.${cut ? " 길어서 최근 내용만 넣었어요." : ""}${open ? " 모두 아는 기억으로 넣은 글이 있어요." : ""}`, "ok");
    } finally { working = ""; draw(); }
  }
  async function act(el) {
    const what = el.dataset.link, row = view?.entries.find((x) => x.id === el.dataset.id);
    if (what === "app") { app = el.dataset.app; localStorage.setItem("hub-link-app", app); edited = false; out = ""; draw(); await build(true); if (app === "marinara" && !chats) await findChats(true); return; }
    if (what === "scope") { const one = el.dataset.scope ? view.pick[app].one || view.list[0].id : ""; view.pick[app] = { ...view.pick[app], one }; draw(); return build(true, view.pick[app]); }
    if (what === "chats") return findChats(false);
    if (what === "connect") return findChats(false, { url: $("#linkUrl").value, user: $("#linkUser").value, pass: $("#linkPass").value });
    if (what === "forget") {
      const rest = view.app.places.filter((p) => p.url !== view.app.marinara);
      if (!(await askOk(`지금 쓰는 주소만 남기고 지울까요?\n${rest.map((p) => p.url).join("\n")}\n저장한 비밀번호도 함께 지워요.`))) return;
      for (const p of rest) view.app = { ...view.app, places: (await remote("marinara", { action: "forget", url: p.url })).app.places };
      return draw();
    }
    if (what === "install") { view = await remote("install", { dir: $("#linkDir").value }); draw(); return toast("설치했어요. 실리태번 페이지를 새로고침하세요.", "ok"); }
    if (what === "send") {
      if (working) return;
      working = "send"; draw();
      try { await window.convoPanel.send(); } finally { working = ""; draw(); }
      await findChats(true); return;
    }
    if (what === "pull" || what === "push") {
      if (working) return;
      const chat = view.app.chat, text = $("#linkOut").value;
      if (what === "push" && !text.trim()) throw new Error("아직 보낼 기억이 없어요. 넣을 항목을 골라 주세요.");
      working = what; draw();
      try {
        const mine = privates(picked1()).filter((r) => r.chat?.summaries && r.p.hub && view.app.pull.alone.includes(r.p.id)).map((r) => r.chat.id), world = view.world;
        if (what === "pull" && mine.length) { step = `정리하는 중… 1/${mine.length + 1}`; draw(); }
        const one = view.pick.marinara.one, r = await remote("marinara", { action: what, chat, ...(what === "push" ? { text, session: one } : { days: view.app.pull.days, short: view.app.pull.short }) });
        view = r;
        if (what === "pull") {
          previews = [r.preview]; const skipped = [];
          // one after another: a small server and a model with a rate limit
          for (const [i, id] of mine.entries()) {
            step = `정리하는 중… ${i + 2}/${mine.length + 1}`; draw();
            const who = chats.find((c) => c.id === id).people[0].hub;
            try {
              const x = await remote("marinara", { action: "pull", chat: id, alone: true, known: r.preview.text });
              if (view?.world !== world) return;
              if (x.preview.text) previews.push(x.preview); else skipped.push(`${who}: 그룹챗과 다른 내용이 없어서 뺐어요.`);
            } catch (e) { if (view?.world !== world) throw e; skipped.push(`${who}: ${e.message}`); }
          }
          if (skipped.length) toast(skipped.join(" "), "");
        } else {
          const c = chats?.find((x) => x.id === chat); if (c) c.sent = [...(c.sent || []), r.sent];
          toast(`마리나라 대화에 카드로 남겼어요. 다음 답변부터 기억해요.${r.retired ? " 전에 로어북에 넣은 글은 겹치지 않게 꺼 뒀어요." : ""}${r.long ? " 요약을 줄이지 못해서 원래 길이로 보냈어요." : ""}`, "ok");
        }
      } finally { working = ""; step = ""; draw(); }
      if (what === "pull" && previews.length && !view.app.pull.look && !previews.some((p) => p.edited)) return keep();
      if (what === "push" && !edited) await build(true);   // the text as it was sent
      return;
    }
    if (what === "unkeep") { previews = []; return draw(); }
    if (what === "keep" && previews.length) return working ? undefined : keep();
    if (what === "edit" && row) { draft = { ...row, who: [...row.who] }; draw(); $("#linkText").focus(); return; }
    if (what === "cancel") { draft = blank(); return draw(); }
    if (what === "save") {
      const r = await post("save", { ...draft, source: draft.id ? draft.source : app });
      view = r; draft = blank(); draw();
      return toast(r.returned ? "가져왔어요. 허브에서 보냈던 부분은 빼고 저장했어요." : "가져왔어요. 다음 대화부터 기억해요.", "ok");
    }
    if (what === "drop" && row) { if (!(await askOk("이 기억을 지울까요?\n캐릭터들이 더는 떠올리지 않아요. 원래 앱의 요약은 그대로예요."))) return; view = await post("drop", { id: row.id }); if (draft.id === row.id) draft = blank(); return draw(); }
    if (what === "full" && row) { view = await post("full", { id: row.id }); return draw(); }
    if (what === "toggle" && row) { view = await post("toggle", { id: row.id }); return draw(); }
    if (what === "copy") {
      try { await navigator.clipboard.writeText($("#linkOut").value); } catch { $("#linkOut").select(); return toast("자동으로 복사하지 못했어요. 선택된 글을 Ctrl+C로 복사해 주세요.", "error"); }
      toast(`복사했어요. ${APPS[app]}에 붙여 넣으세요.`, "ok");
    }
  }
  /** Remembered with the save. */
  function prefs(x) { Object.assign(view.app.pull, x); remote("marinara", { action: "prefs", ...x }).catch(fail); }
  document.addEventListener("click", (ev) => { const el = ev.target.closest?.("[data-link]"); if (el && view) act(el).catch(fail); });
  document.addEventListener("input", (ev) => {
    const t = ev.target;
    if (t.id === "linkText") draft.text = t.value; else if (t.id === "linkTitle") draft.title = t.value;
    else if (t.id === "linkUrl" || t.id === "linkUser" || t.id === "linkPass") { conn[{ linkUrl: "url", linkUser: "user", linkPass: "pass" }[t.id]] = t.value; conn.open = true; const w = plain($("#linkUrl").value); $("#linkPlain").hidden = !w; $("#linkPlain").textContent = w; }
    else if (t.dataset?.linkPre) { previews[t.dataset.linkPre].text = t.value; $(`[data-link-count="${t.dataset.linkPre}"]`).textContent = `${num(t.value.length)}자`; }
    else if (t.id === "linkOut") { out = t.value; edited = true; count(); }
  });
  document.addEventListener("paste", (ev) => {
    if (ev.target.id !== "linkText" || !view) return;
    const raw = ev.clipboardData?.getData("text") || "";
    if (!summariesFromJson(raw)) return;   // ordinary text goes in as usual
    ev.preventDefault();
    try { take(raw); } catch (e) { fail(e); }
  });
  document.addEventListener("keydown", (ev) => { if (ev.target.htmlFor === "linkFile" && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); $("#linkFile").click(); } });
  document.addEventListener("change", (ev) => {
    const t = ev.target;
    if (t.id === "linkFile") { const f = t.files[0]; t.value = ""; if (f && view) f.text().then((x) => take(x, f.name.replace(/\.[^.]+$/, ""))).catch(fail); return; }
    if (t.matches?.("[data-link-who]")) draft.who = [...document.querySelectorAll("[data-link-who]:checked")].map((x) => x.value);
    else if (t.matches?.("[data-link-part]") || t.id === "linkSessions" || t.id === "linkOne") build(true, picked()).catch(fail);
    else if (t.id === "linkChat") { const was = view.app.chat; view.app.chat = t.value; previews = []; draw(); window.convoPanel.pick(t.value).catch((e) => { view.app.chat = was; draw(); fail(e); }); }
    else if (t.dataset?.linkAlone) { const list = view.app.pull.alone.filter((x) => x !== t.dataset.linkAlone); prefs({ alone: t.checked ? [...list, t.dataset.linkAlone] : list }); }
    else if (t.dataset?.linkHub) {
      const id = t.dataset.linkHub, name = S.characters.find((c) => c.id === t.value)?.name || "";
      remote("marinara", { action: "who", person: id, hub: t.value }).then(() => { for (const c of chats || []) for (const p of c.people || []) if (p.id === id) p.hub = name; const p = previews[0]; if (name && p && !p.alone && !p.who.includes(name)) p.who.push(name); draw(); }).catch(fail);
    }
    else if (t.id === "linkPlace") { const p = view.app.places.find((x) => x.url === t.value); findChats(false, { url: p.url, user: p.user, pass: "" }); }
    else if (t.id === "linkDays") prefs({ days: Number(t.value) });
    else if (t.id === "linkShort") prefs({ short: t.checked });
    else if (t.id === "linkLook") prefs({ look: t.checked });
  });
  return {
    page: () => '<div id="linkBox"></div>',
    sync() { if (view && view.world !== S?.config.world) reset(); draw(); load().catch(fail); },
    changed() { load().catch(() => {}); },
  };
})();
