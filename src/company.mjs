// A follow order outlives the current PlayerEngine task. Only the player's words can
// replace it. A model's order field on a greeting, reaction or completion isn't a request.
export function travelWords(text) {
  const s=String(text || "").trim();
  const quoted=/가자고|따라오라고|따라와서\s*뭐|했잖|하자고|왜\s*따라|다음에|나중에|가지\s*마|싫|아니|혼자|\b(?:later|alone|why are you|did you|should you)\b/i.test(s);
  const stop=/(?:그만\s*따라|따라\s*(?:오지\s*마|오면\s*안|오지\s*말|오지\s*않아도|오기\s*(?:그만|중지|취소|해제))|(?:여행|동행|탐험|모험)\s*(?:은|은\s*이제|을|이제)?\s*(?:끝|그만|취소|종료|마치)|(?:여기|거기)(?:서|에)?\s*(?:대기|기다려|있어)|\b(?:stop following|don't follow|do not follow|stay here|wait here|end (?:the )?trip)\b)/i.test(s)
    || /(?:^|[\s,])(?:이제\s*)?(?:그만|멈춰|스탑|stop)[.!~\s]*$/i.test(s);
  if (stop && !/하지\s*마|아니|말라고|그만하지|끝내지/.test(s)) return "stop";
  if (quoted || /말고|그만|취소|하지\s*마|따라\s*(?:오지|오면\s*안|와\s*있|와야|와\s*달라고)|\b(?:don't|stop|do not)\b/i.test(s)) return "";
  if (/(?:같이|함께|우리|다\s*같이|나랑)\s*(?:여행|모험|탐험|산책|나들이)(?:을\s*하러|을|하러)?\s*(?:가자|갈래|떠나자|하자|다니자|가볼까|가보자|다닐래|떠날래)|(?:여행|모험|탐험|산책|나들이)\s*(?:같이|함께)\s*(?:가자|갈래|하자|떠나자)|\b(?:let['’]?s|come)\s+(?:go\s+)?(?:travel(?:ling|ing)?|explor(?:e|ing)|on (?:a trip|an adventure))\s+(?:together|with me)\b/i.test(s)) return "trip";
  if (/따라\s*(?:와(?:줘|봐|요|라)?|오(?:세요|렴|자|도록|면\s*돼)|올래|올\s*수\s*있)|따라다녀|\bfollow\s+(?:me|us)\b/i.test(s)) return "follow";
  return "";
}

export function gatherWords(text) {
  const s=String(text || "").trim();
  if (!s || /찍지\s*마|안\s*찍|찍었|찍은|찍힌|찍자고|찍는다고|나중에|다음에|모이지\s*마|오지\s*마|\b(?:don['’]?t|do not|later|took|taken)\b/i.test(s)) return "";
  const together=/(?:^|[\s,])(?:모여\s*(?:들|봐|라|줘|주라|주세요|요|줄래|줄\s*수|볼래|볼까)*(?=$|[\s.,!?~ㅋㅎㅠ])(?!\s*(?:있|살|사는))|모이자|모이세요|모여들어|집합)|\b(?:gather (?:up|round|around|here|together)|everyone (?:come )?(?:here|over)|group up|line up)\b/i.test(s);
  const here=/(?:이리|일루|여기|여기로|내\s*(?:옆|쪽|앞)(?:에|으로)?|이쪽(?:으로)?|옆으로)\s*(?:로\s*)?(?:다\s*)?(?:좀\s*)?(?:와|오(?!지|늘|른|래)|서(?=$|[\s.,!?~봐줘])|붙어)|\bcome (?:here|over|to me)\b/i.test(s);
  const photo=/사진|단체\s*샷|기념\s*샷|스샷|스크린샷|셀카|\b(?:photos?|pictures?|pics?|selfies?|screenshots?)\b/i.test(s);
  const take=/(?:사진|단체\s*샷|기념\s*샷|스샷|셀카)(?:\s*(?:을|도|좀|이나|하나|한\s*(?:장|번|방)))*\s*찍(?:자|을래|을까|게|고|으러|으려|어야)|\b(?:take|get) (?:a|one|the) (?:group )?(?:photo|picture|pic|selfie)\b/i.test(s);
  if (photo && (together || here || (take && !/\?\s*$/.test(s)))) return "photo";
  return together ? "gather" : "";
}

export function asksForWork(text) {
  const s=String(text || "").trim();
  if (/하지\s*마|캐지\s*마|필요\s*없|말라고|왜\s*(?:또|자꾸)|\b(?:don't|do not|why are you)\b/i.test(s)) return false;
  if (/(?:뭐\s*해|뭐\s*하는|어떻게\s*생각해|무슨\s*일|왜\s*그래|왜\s*채굴|하고\s*싶어\?|어디\s*가\?|where are you|what are you doing)/i.test(s)) return false;
  if (/\d+\s*(?:개|세트|묶음|마리)(?:만|씩)?[.!~\s]*$/.test(s)) return true;
  return /(?:해|어|아|봐|려|줘|해다|고|쳐|워|내|해\s*다|져다)\s*(?:줘|줭|줄래|주세요|주라|줄\s*수|주겠|주면|줄수)|부탁|하자|해보자|하러\s*가|해봐|(?:캐|파|심|모으|만들)고\s*있어|(?:캐|모아|가져와|가져다|구해|베어|심어|만들어|잡아|지어|꺼내|넣어|주워|다녀와|갔다와|가봐|이동해|해라|가자|해줘|해줄래|해요|줘)(?:줘|줘봐|봐|자|요|라|줄래|줭|주라)?(?:[\s.,!?~ㅋㅎ]|$)|(?:필요해|필요하다|갖다\s*줘|채굴해|낚시해|수확해|정리해|파자|파줘|팔아|먹어|따라가)|\b(?:please|can you|could you|go to|mine|gather|collect|build|craft|harvest|bring|give|make|pick up|ship|sell|eat|follow|fish for|chop|start|take|put|dig)\b/i.test(s);
}
export const quickCompanyAction = /^(?:eat(?:_food)?|equip|pickup_drops|look|bodylang|say)\b/i;
export const errand = /^(?:ship|sell|ship_all|sell_all|shipping_bin|put_in_bin|ship_items|pack|unpack|deposit_to_storage|drop|toss|use|open_backpack)\b/i;
export function clearPersonalPlans(answer) {
  delete answer.project;
  delete answer.routine;
  delete answer.prank;
}
