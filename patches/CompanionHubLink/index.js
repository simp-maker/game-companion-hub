// Companion Hub link: two buttons that carry memories between the open chat and the hub on this PC.
// It only reads the summaries other extensions keep in the chat file; it never changes them.
// The folder also works copied by hand; the hub's install button only fills in another port if the hub uses one.
const HUB = "http://127.0.0.1:4317/api/memlink/st", KEY = "companion_hub";
const ctx = () => SillyTavern.getContext();
const mine = () => ctx().chatMetadata?.[KEY];

/** Summaries this chat has, best source first. Newest text last. */
function summaries() {
  const { chat, chatMetadata: meta } = ctx(), out = [];
  const join = (rows) => rows.map((t) => String(t || "").trim()).filter(Boolean).join("\n\n");
  const scenes = Object.values(meta?.scenario_summarizer?.summaries || {}).sort((a, b) => a.messageIndex - b.messageIndex);
  if (scenes.length) out.push(["Scenario Summarizer", join(scenes.map((x) => x.content))]);
  const box = [...(chat || [])].reverse().find((m) => m.extra?.memory)?.extra.memory;
  if (box) out.push(["채팅 요약(Summarize)", String(box)]);
  return out.filter(([, text]) => text);
}
function people() {
  const c = ctx();
  if (!c.groupId) return [c.characters[c.characterId]?.name].filter(Boolean);
  const group = c.groups.find((g) => g.id == c.groupId);
  return (group?.members || []).map((a) => c.characters.find((x) => x.avatar === a)?.name).filter(Boolean);
}
async function hub(body) {
  let res;
  try { res = await fetch(HUB, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); }
  catch { throw new Error("허브에 연결하지 못했어요. 이 PC에서 허브가 켜져 있는지 확인해 주세요."); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "허브가 요청을 처리하지 못했어요.");
  return data;
}
/** The hub's memories go into the prompt by themselves; background requests (such as summaries) are written without them. */
function apply(on = true) { ctx().setExtensionPrompt(KEY, on ? mine()?.text || "" : "", 0, 0, false, 0); }

function draw() {
  const root = document.getElementById("companion_hub_link");
  if (!root) return;
  const open = Boolean(ctx().chatId), have = open ? summaries() : [], got = open && mine();
  const pick = root.querySelector("select"), was = pick.value;
  pick.replaceChildren(...have.map(([name, text]) => new Option(`${name} · ${text.length.toLocaleString()}자`, name)));
  if (have.some(([name]) => name === was)) pick.value = was;
  pick.hidden = have.length < 2;
  root.querySelector("[data-hub=push]").classList.toggle("disabled", !have.length);
  root.querySelector("[data-hub=pull]").classList.toggle("disabled", !open);
  root.querySelector("[data-hub=drop]").hidden = !got;
  root.querySelector(".hub-note").textContent = !open ? "채팅을 열면 쓸 수 있어요."
    : `${have.length ? `보낼 요약: ${pick.value}` : "이 채팅에는 아직 보낼 요약이 없어요."}\n${got ? `허브 기억: '${got.save}' 세이브, ${new Date(got.at).toLocaleString("ko-KR")}에 받았어요.` : "허브 기억: 아직 받지 않았어요."}`;
}
async function run(what) {
  const c = ctx(), chat = c.chatId;
  if (!chat) return;
  if (what === "push") {
    const have = summaries(), found = have.find(([name]) => name === document.querySelector("#companion_hub_link select").value) || have[0];
    if (!found) return;
    const who = people(), r = await hub({ action: "push", chat: `${who.join("+")}/${chat}`, title: c.groupId ? String(chat) : who[0] || String(chat), who, text: found[1] });
    toastr.success(`'${r.save}' 세이브에 보냈어요.${r.cut ? " 길어서 최근 내용만 넣었어요." : ""}${r.who.length ? "" : " 허브에 같은 이름의 캐릭터가 없어서 모두 아는 기억으로 넣었어요."}`);
  } else if (what === "pull") {
    const r = await hub({ action: "pull" });
    if (ctx().chatId !== chat) return toastr.warning("채팅이 바뀌어서 넣지 않았어요. 다시 눌러 주세요.");
    ctx().chatMetadata[KEY] = { text: r.text, save: r.save, at: Date.now() };
    await ctx().saveMetadata(); apply();
    toastr.success(`'${r.save}' 세이브의 기억을 이 채팅에 넣었어요.`);
  } else if (what === "drop") {
    delete c.chatMetadata[KEY];
    await c.saveMetadata(); apply();
  }
  draw();
}

jQuery(() => {
  const root = document.createElement("div");
  root.id = "companion_hub_link"; root.className = "companion-hub-link";
  root.innerHTML = `<div class="inline-drawer"><div class="inline-drawer-toggle inline-drawer-header"><b>게임 컴패니언 허브</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div>
    <div class="inline-drawer-content"><select class="text_pole" aria-label="보낼 요약" hidden></select>
      <div class="hub-row"><div class="menu_button menu_button_icon" data-hub="push" tabindex="0" role="button">요약을 허브로 보내기</div><div class="menu_button menu_button_icon" data-hub="pull" tabindex="0" role="button">허브 기억 받기</div><div class="menu_button menu_button_icon" data-hub="drop" tabindex="0" role="button" hidden>받은 기억 빼기</div></div>
      <div class="hub-note"></div></div></div>`;
  document.getElementById("extensions_settings2").append(root);
  let busy = false;
  root.addEventListener("click", (e) => {
    const el = e.target.closest("[data-hub]");
    if (!el || busy || el.classList.contains("disabled")) { if (e.target.closest(".inline-drawer-toggle")) draw(); return; }
    busy = true; run(el.dataset.hub).catch((x) => toastr.error(x.message)).finally(() => { busy = false; });
  });
  root.querySelector("select").addEventListener("change", draw);
  const { eventSource, eventTypes } = ctx();
  eventSource.on(eventTypes.CHAT_CHANGED, () => { apply(); draw(); });
  eventSource.on(eventTypes.GENERATION_STARTED, (type) => apply(type !== "quiet"));
  apply(); draw();
});
