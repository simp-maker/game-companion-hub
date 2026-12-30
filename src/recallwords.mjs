// v0.90.0: the memories are written in the save's language (often English) while the player may type Korean. A word search
// then finds nothing ("나비 잡으러 가자" never met "butterfly"), so Korean words of a line are also looked up in English.
// Longest first; a one-syllable word only counts when it stands alone (with a particle).
const RAW = {
  엔더드래곤: "ender dragon", 드래곤: "dragon", 엔더맨: "enderman", 크리퍼: "creeper", 좀비: "zombie", 스켈레톤: "skeleton", 해골광산: "skull cavern", 스컬동굴: "skull cavern",
  해골: "skeleton skull", 거미: "spider", 블레이즈: "blaze", 마그마큐브: "magma cube", 슬라임: "slime", 팬텀: "phantom", 드라운드: "drowned", 익사: "drowned", 마녀: "witch", 약탈자: "pillager outpost", 전초기지: "outpost",
  가스트: "ghast", 피글린: "piglin", 위더: "wither", 네더: "nether", 지옥: "nether", 요새: "fortress stronghold", 엔드: "end", 포탈: "portal", 차원문: "portal",
  죽었: "death died killed slain", 죽은: "death died killed slain", 죽음: "death died killed", 죽을: "death died", 뒤졌: "death died killed", 뒈졌: "death died killed", 부활: "respawn", 살려: "saved rescue", 구해: "saved rescue",
  다구리: "swarm mob", 놀렸: "tease mock", 놀리: "tease mock", 놀림: "tease mock", 싸움: "fight", 싸웠: "fight", 화났: "angry annoyed", 삐졌: "annoyed sulk", 미안: "apology sorry", 사과했: "apology", 고마: "thanks gift", 선물: "gift gave", 약속: "promise", 내기: "bet contest", 시합: "contest", 대결: "contest duel", 스모: "sumo", 배틀로얄: "battle royale", 장난: "prank tease",
  나비장: "butterfly house", 나비: "butterfly", 낚시: "fishing fish", 물고기: "fish", 생선: "fish", 개복치: "sunfish", 해파리: "jellyfish jelly", 삼지창: "trident", 낚싯대: "fishing rod",
  판다: "panda", 강아지: "dog", 고양이: "cat", 늑대: "wolf", 말타: "horse", 닭장: "chicken coop", 가축: "livestock", 동물: "animal livestock", 양털: "wool", 우유: "milk", 달걀: "egg", 계란: "egg", 펫: "pet",
  농사: "farm crop", 농장: "farm", 작물: "crop", 수확: "harvest", 과수원: "orchard", 과일: "fruit", 포도: "grape", 버섯: "mushroom", 꽃밭: "flower", 씨앗: "seed", 비료: "fertilizer", 메이플시럽: "maple syrup", 시럽: "syrup",
  사과나무: "apple tree", 자작나무: "birch", 가문비: "spruce", 참나무: "oak", 벚나무: "cherry", 벚꽃: "cherry", 나무: "tree wood log", 원목: "log", 판자: "plank", 숲: "forest",
  다이아: "diamond", 네더라이트: "netherite", 철곡괭이: "iron pickaxe", 곡괭이: "pickaxe", 석탄: "coal", 구리: "copper", 레드스톤: "redstone", 자수정: "amethyst", 오팔: "opal", 비취: "jade", 광물: "ore mineral", 광석: "ore", 광질: "mining", 광산: "mine mining cavern", 동굴: "cave cavern", 터널: "tunnel", 흑요석: "obsidian", 용암: "lava", 진주: "pearl",
  갑옷: "armor", 방패: "shield", 석궁: "crossbow", 화살: "arrow", 도끼: "axe", 횃불: "torch", 랜턴: "lantern", 침대: "bed", 상자: "chest", 창고: "storage chest", 화로: "furnace", 모닥불: "campfire", 책장: "bookshelf", 인챈트: "enchanting", 마법부여: "enchanting", 표지판: "sign", 배낭: "backpack", 가방: "backpack inventory", 텐트: "tent",
  타워: "tower", 오두막: "cabin hut", 산장: "lodge", 사격장: "target range", 부두: "dock", 울타리: "fence", 지붕: "roof", 창문: "window", 건축: "build", 지었: "build built", 지은: "build built", 짓: "build", 꾸미: "decorate decor", 인테리어: "decor interior", 기지: "base", 마을: "village", 구역: "zone claim", 평탄화: "flatten level terrain", 정리: "sort tidy organize",
  바다: "ocean sea", 해변: "beach", 난파선: "shipwreck", 하늘섬: "sky island", 빵집: "bakery", 박물관: "museum", 보트: "boat", 설산: "snowy mountain", 사막: "desert", 정글: "jungle", 강가: "river", 폭풍: "storm", 천둥: "thunder", 비오: "rain", 밤새: "night",
  퀘스트: "quest", 번들: "bundle", 도전과제: "achievement advancement", 돈벌: "money coins", 상점: "shop", 스크린샷: "screenshot", 사진: "screenshot photo", 생일: "birthday", 심심: "bored",
  집: "house home cabin", 돌: "stone", 흙: "dirt", 철: "iron", 금: "gold", 꽃: "flower", 배: "boat", 책: "book", 비: "rain", 양: "sheep", 소: "cow", 닭: "chicken",
};
const WORDS = Object.entries(RAW).sort((a, b) => b[0].length - a[0].length);
const PARTICLE = "(?:은|는|이|가|을|를|에|의|도|만|로|으로|에서|에게|한테|랑|이랑|하고|까지|부터|들|들이|에다|에다가)?";
const ALONE = new Map(WORDS.filter(([k]) => k.length === 1).map(([k]) => [k, new RegExp(`(?:^|[^가-힣])${k}${PARTICLE}(?![가-힣])`)]));

/** English search words for the Korean words in a line ("" when there are none). */
export function englishFor(text) {
  let rest = String(text || "");
  if (!/[가-힣]/.test(rest)) return "";
  // "해골 광산" and "해골광산" are the same word: also look at the line without its spaces, for words of 4+ letters
  const tight = rest.replace(/\s+/g, "");
  const out = [];
  for (const [ko, en] of WORDS) {
    if (ko.length === 1) { if (ALONE.get(ko).test(rest)) out.push(en); continue; }
    if (rest.includes(ko)) { out.push(en); rest = rest.split(ko).join(" "); }
    else if (ko.length >= 4 && tight.includes(ko)) out.push(en);
  }
  return out.join(" ");
}
