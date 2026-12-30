// Answers the body mod's (PlayerEngine / Player2NPC) chat-completion requests.
// How the mod works (seen in real logs): a player line goes to ONE companion as "User Message: [nick]: text";
// what that companion says is then sent to the others as "Other AI Message: [Name]: text". Each is a separate
// request, one at a time. The hub answers the first with ONE model call that plans every companion's turn,
// and serves the others from that plan when their "Other AI Message" request arrives.
import { coordinate, teamPrompt, englishMine, miningParty, localMembers, roleLabel } from "./teamwork.mjs";
import { AsyncLocalStorage } from "node:async_hooks";
import { chat, extractJson, QUOTA_RE, BUSY_RE, restLeft } from "./llm.mjs";
// v0.55.0: which companion a model call is for (the typing bubble)
const callFor = new AsyncLocalStorage();
const STALE_TURN = Symbol("stale companion turn");
const quietTurn = () => ({ text: QUIET("This turn has been superseded."), usage: { prompt: 0, completion: 0 } });
import { GOAL_RULE, goalChange } from "./director.mjs";
import { FACT_RULE, factChange, factLines, soundsLikeFact } from "./facts.mjs";
import { outsideLines, entriesOf, pieceLine, PIECES } from "./memlink.mjs";
import { readyBlock } from "./barks.mjs";
import { chestPromptLine, chestRuleLine, isFreeChest, KIND_PATTERNS, sortPins, sortLayoutText } from "./storage.mjs";
import { FREE_TAG, isFreeTime, wantsLook, namesOf, nameHit, addressed } from "./engine.mjs";
import { barnJobs, fishSpotFailed, sunChoice, sunPrompt, sunAreas, sunManualArea, sunFarmArgs, markSunWork, shippingKeep, shippingFood } from "./sunlit.mjs";
import { Trip, saysComing } from "./trip.mjs";
import { travelWords, gatherWords, asksForWork, quickCompanyAction, errand, clearPersonalPlans } from "./company.mjs";
import { MODES, modeOf, modeRules, rangeOf, independent, butterflyZones, commandSheet, lifeLines, bondText, applyLife, archiveProject, placesNear, protectZones, homeBase, protectRadius } from "./life.mjs";
import { newId } from "./store.mjs";
import { coreLines, promptScenes, distinctNotes, sceneLine } from "./memory.mjs";
import { noteSession, notesDue } from "./recap.mjs";
import { cardText, personRules, PERSON_SHORT, realClock, wornOut } from "./person.mjs";
import { BLUEPRINTS, isHouse, HOUSE_TYPES, blueprintName, layout, boxBlueprint, WOODS, STONES, isDarkWood } from "./blueprints.mjs";
import fs from "node:fs";
import path from "node:path";
import { Designer, IDEA_RE, planOf } from "./design.mjs";
import { parseDecor, decorOp, DECOR_WORDS_RE } from "./decor.mjs";
import { parsePlan, planLayout, planNeed, levelGroups, CREATIVE_LIMITS, PLAN_BLOCK_RE, RICH_BLOCK_RE } from "./plans.mjs";
import { Catalog, choseong, hasHangul, jamo, lev, ORE_FOR } from "./catalog.mjs";
import { ResourceMap, SOURCES, sourcesFor, mineLine, needsMaking } from "./resources.mjs";
import { Along, ALONG_NOTE_RE } from "./along.mjs";
import { SiteAsk, SITE_GO_RE } from "./site.mjs";
import { Moments } from "./moments.mjs";
import { Match } from "./match.mjs";
import { PACK_PROFILES } from "./modjar.mjs";
import { skillsText } from "./books.mjs";

const LOOSE_FOLLOW_MS = Number(process.env.HUB_LOOSE_FOLLOW_MS) || 5 * 60_000;
const LOOSE_AUTO_MS = Number(process.env.HUB_LOOSE_AUTO_MS) || 60_000;   // v0.39: a follow the player did not ask for
// v0.40 standing orders: how the player put it decides how much and what happens at the end
const GATHER_SAY_RE = /(캐|모아|모으|구해|가져와|가져다|필요|베어|패|주워|chop|mine|gather|collect|farm|get (me|us|some|more)|need|bring)/i;
const KEEP_SAY_RE = /(계속\s*(캐|모아|해|하고)|그만하라고 할 ?때까지|그만할 ?때까지|멈추라고 할 ?때까지|쭉\s*(캐|해)|끝없이|무한|keep (on )?(chopping|mining|getting|gathering|going)|until i (say|tell)|non.?stop)/i;
const MANY_SAY_RE = /(많이|잔뜩|엄청|왕창|넉넉|한가득|여러\s*(셋|세트|스택|묶음)|대량|a lot|lots|plenty|tons|loads|a bunch|stacks)/i;
const STOP_SAY_RE = /(그만|멈춰|스탑|이제 됐|됐어|충분|stop|enough|that'?s it)/i;
// v0.43: the player asks for the base chests to be sorted ("창고 정리해줘", "상자 좀 분류해", "sort the chests")
export const SORT_ASK_RE = /(창고|상자|체스트|보관함)\s*(를|을|좀|들|도|다|정리|분류|정돈)*\s*(정리|분류|정돈)|(정리|분류|정돈)[^.?!\n]{0,8}(창고|상자)|\b(sort|organi[sz]e|tidy)\b[^.?!\n]{0,24}\b(chests?|storage)\b/i;
const SORT_NOT_RE = /(하지\s*마|하지마|말아|말고|그만|안\s*해도|했어|했니|했냐|됐어|됐니|끝났|다\s*했|don'?t|do not|stop|no need|did you|done)/i;
// Only combine consecutive, explicit deposits. A change of destination or overlapping item names ends a batch.
function batchDeposits(lines) {
  const out = [];
  let at = "", ids = [];
  for (const line of lines) {
    const m = /^deposit_to_storage\s+(-?\d+ -?\d+ -?\d+)\s+(?:minecraft:)?([a-z0-9_]+)\s+([1-9]\d*)$/i.exec(String(line).trim());
    const id = m?.[2].toLowerCase();
    if (!m || parseChestCommand(line)?.items[0]?.[0] !== id) { out.push(line); at = ""; continue; }
    if (m[1] === at && !ids.some(x => x === id || x.startsWith(id + "_") || x.endsWith("_" + id) || id.startsWith(x + "_") || id.endsWith("_" + x))) {
      out[out.length - 1] += " " + id + " " + m[3];
      ids.push(id);
    } else { out.push(line); at = m[1]; ids = [id]; }
  }
  return out;
}

function buildSpot(rest) {
  const nums = String(rest).match(/-?\d+(\.\d+)?/g);
  return nums?.length >= 3 ? nums.slice(0, 3).map(Math.floor).join(" ") : "";
}

function houseMilestone(text) {
  const word = /\b(?:hut|cabin|tower|workshop|lodge)\b|오두막|통나무집|망루|공방|산장/i.exec(text || "");
  return word && blueprintName(word[0]);
}

const FREE_ACTIVITY = /^(ask_player|invite_player|borrow_peer|ask_peer|swap_with|invite_peer|go_home|visit_home|visit|join_fishing|share_snack|revisit|take_break)\b\s*(.*)$/i;
const SHORT_CMD_RE = /^(give|toss|come|trade|tp_to|tp_bring|equip|eat|eat_food|store|take|deposit|withdraw|dig_block|bodylang|sort_chests|claim_chest|furnish|enchant|pickup_drops|look|say)\b/i;
const SET_SAY_RE = /(\d+)\s*(셋|세트|스택|묶음|stacks?|sets?)/i;
const COUNT_SAY_RE = /(\d+)\s*(개|블록|블럭|pcs|pieces|logs?|blocks?)?/i;
/** v0.39: words that announce something the speaker is about to do ("I'll grab …", "heading to …", "가서 캘게"). */
const ANNOUNCE_RE = /\b(i'?ll|i will|i'?m gonna|gonna|going to|heading|head(ing)? (over|back|out)|starting|let me|lemme|off to|on my way|be right back|brb|dumping|time to)\b|할게|할께|갈게|갈께|하러|해 ?올게|캐 ?올게|가져 ?올게|시작할|해볼게/i;
const IDLE_NOTE_RE = /^Info:\s*\[hub\]\s*\(idle\)/i;
// v0.66.1: words that say it is doing something right now, and lines that only offer / ask (no promise)
const DOING_RE = /\bi'?m on it\b|(?:^|[.!?]\s+)(?:grabbing|getting|chopping|gathering|bringing|building|making|crafting|mining|smelting|cooking|finishing|setting up|dropping off|stashing|banking|planting|fishing|digging|heading)\b|\b(?:i'?m|i am|just|now) (?:grabbing|getting|chopping|gathering|bringing|building|making|crafting|mining|smelting|cooking|finishing|setting up|dropping off|stashing|banking|planting|fishing|digging|heading)\b|(?:하는 중|하고 있어|캐는 중|굽는 중|짓는 중|만드는 중)/i;
const OFFER_RE = /\b(?:want me to|should i|shall i|need me to|if you want|or are you|or do you)\b|할까\?|해줄까|해 줄까/i;
const LET_ME_KNOW_RE = /\blet me know\b|\blet me see\b/gi;   // v0.39: the idle nudge
const IDLE_RE = /^(<\s*idle\s*>|no tasks currently running\.?)?$/i;
/** A question about each companion itself ("where are you guys?", "what do you all have?"): every one answers for itself. */
const RATIONS = /\brations?\b|\b(?:stockpile|emergency|reserve|prepare|gather|cook|stock|store)\b.{0,24}\b(?:food|meals?|fish|supplies for hunger)\b|\bfood (?:reserve|supply|stores?|stockpile|prep)\b|식량|비상식|먹을거리.{0,8}비축/i;
const COOK_FOOD = /^(?:food|meat)\b|^(?:smelt|cook|smelt_item|get|craft|collect|gather)\s+(?:[a-z0-9_]+:)?(?:cooked_\w+|baked_potato|bread|(?:raw_)?(?:cod|salmon|beef|chicken|porkchop|rabbit|mutton|potato|perch|minnow|bluegill|trout|catfish|tuna|bass|sardine|carp)|\w*fish)\b|^(?:smelt|cook|smelt_item)\s+(?:aquaculture|unusualfishmod):/i;
// Native food/meat tasks can silently choose a nearby farm animal.
const HUNT_TARGET = /^(?:attack|kill|fight|hunt)\s+(?:\d+\s+)?(?:[a-z0-9_]+:)?(?:[a-z0-9_]*_)?(?:cow|sheep|pig|chicken|rabbit|mooshroom|horse|donkey|mule|goat|llama|camel|bee|duck|yak|alpaca|turkey|livestock|animal)s?\b/i;
const STOCK_HUNT = /^(?:food|meat)\b|^(?:get|collect|gather|mine)\s+(?:\d+\s+)?(?:minecraft:)?(?:(?:raw_|cooked_)?(?:beef|mutton|chicken|porkchop|rabbit)|steak|leather|rabbit_hide|feather|(?:[a-z_]+_)?wool)\b/i;
const NO_HUNGER = "Companion hunger is disabled. Ignore past ration goals and food shortages. Never stockpile meals, hunt for food or cook fish on your own. Fish for fun, store catches raw, and cook only at the player's request. Player hunger and injury care still matter.";
const SELF_Q_RE = /\b(you guys|you all|y'all|everyone|everybody|each of you)\b[^.!]*\b(have|got|doing|at|where|far|ready|done|okay|ok|alive|hungry|need)\b|\b(where|how far|what) (are|r) (you|u) (guys|all)\b|(너희|니네|다들|얘들아|모두|각자)[^.!]*(어디|있어|가졌|가지고|챙겼|뭐\s*해|뭐하|하고\s*있|괜찮|배고|살아|준비|얼마나|몇)/i;
const QUESTION_RE = /\?|\b(how|what|where|who|which|why|when|status|report|anyone|done yet)\b|얼마|뭐|뭘|어디|누가|누구|언제|왜|어때|했어|됐어|있어/i;
const GATHER_RE = /^(get|mine|collect)\s+(\S+)/i;
const HUB_INFO_RE = /^Info:\s*\[hub\]/i;
// v0.53.0: the farm hand's commands
export const FARM_CMD_RE = /^(farm|farm_all|harvest_crops|harvest|plant_crops|plant|plant_seeds|water_crops|water|pick_fruit|harvest_fruit|harvest_cane|cut_sugar_cane|place_sprinklers|sprinklers|harvest_farm|plant_farm)\b\s*(.*)$/i;
// v0.51.1: commands that do not end a running clear (talk, gestures, hand-overs, more block work)
const BLOCKS_KEEP_RE = /^(give|toss|equip|eat_food|bodylang|\[bl:|fill_holes|clear_area|replace_blocks|dig_block|chat|say|pack|unpack)\b/i;
// v0.51.0: commands the hub's tree felling takes ("get oak_log 16", "mine birch_log", "chop 8", "chop spruce 12")
export const CHOP_CMD_RE = /^(?:(?:get|mine|collect|gather)\s+((?:[a-z0-9_]+:)?[a-z0-9_]+_(?:log|stem))|(?:chop|chop_tree|chop_trees|fell|fell_trees|cut_trees?|lumber)(?:\s+((?:[a-z0-9_]+:)?[a-z][a-z0-9_]*))?)(?:\s+(\d+))?\s*$/i;
// v0.35.2: after a game restart the hub hands each companion its old job back with this note (no model call)
const RESUME_RE = /^Info:\s*\[hub\]\s*\(resume\)\s*([^\n]+?)\s*(?:\|\|[\s\S]*)?$/i;
export { CHAT_HELP } from "./chathelp.mjs";
/** "!tp Steve", "!bring all", "!where", "!fetch Alex" (+ !teleport !goto / !call !come !summon / !pos !coords / !pickup !loot; Korean: !텔포 !불러 !위치 !주워): done by the hub, no model call. */
export const CHAT_CMD_RE = /^[!！](긴급정지|재개|일행|party|철거|unbuild|teardown|농장|퀘스트|퀘|quests?|가방|배낭|backpacks?|bag|pack|tp|teleport|goto|텔포|순간이동|bring|call|come|summon|불러|소환|where|pos|coords|위치|좌표|fetch|pickup|loot|주워|here|mark|여기|places|장소|stairs|계단|선두|광질|mine|minecrew|lead|up|comeup|climb|올라와|올라|tunnel|strip|나란히|일자|옆굴|chests?|storage|창고|상자|창고기억|창고재분류|창고정리|정리|sort|organize|level|lv|xp|레벨|경험치|enchant|인챈트|인첸트|마법부여|scatter|explore|scout|흩어져|탐험|정찰|area|corner|구역|모서리|범위|help|commands|도움|도움말|명령어|명령|spawn|스폰|worldspawn|월드스폰|bed|home|침대|집에|warp|이동|protect|보호|할일|오더|orders?|jobs?|해제|clear|release|거래|trades?|villagers?|주민|여기봐|저기봐|봐|ping|look|핑|내기|contest|bet|시합|데스매치|데스메치|deathmatch|dm|배틀로얄|배로|br|battle|battleroyale|스모|sumo|경기|match)(?=\s|$)/i;
const CHAT_WORDS = CHAT_CMD_RE.source.replace(/^.*?\(/, "").replace(/\)\(\?=.*$/, "").split("|");
// v0.34.1: short English words that are also ordinary chat ("!hello" is not "!help") are never typo targets
const NO_FUZZY = new Set(["help", "home", "bed", "warp", "spawn", "worldspawn", "area"]);
/** v0.26: "!게단" / "!블러 스티브" / "!wher" -> the chat command that was meant (one letter off; Korean counted by jamo). */
export function fixChatCommand(text) {
  const t = String(text || "").trim();
  const m = /^([!！])(\S+)([\s\S]*)$/.exec(t);
  if (!m || CHAT_CMD_RE.test(t)) return t;
  const w = m[2].toLowerCase();
  if (Array.from(w).length < 2) return t;
  let best = "", bd = 9, ties = 0;
  for (const c of CHAT_WORDS) {
    if (NO_FUZZY.has(c)) continue;
    const d = lev(jamo(w), jamo(c), 2);
    if (d < bd) { bd = d; best = c; ties = 0; } else if (d === bd) ties++;
  }
  const limit = !hasHangul(w) && w.length >= 5 ? 2 : 1;
  return best && bd <= limit && !ties ? `${m[1]}${best}${m[3]}` : t;
}
export const isChatCommand = (text) => CHAT_CMD_RE.test(fixChatCommand(text));
/** A line ending with the hold marker ("+") waits for the next line; both are answered together. */
export function isHeld(text, marker = "+") {
  const m = String(marker ?? "").trim();
  const t = String(text || "").trim();
  return Boolean(m) && t.length > m.length && t.endsWith(m);
}
export const unhold = (text, marker = "+") => String(text || "").trim().slice(0, -String(marker).trim().length).trim();
export const heldText = (user, held, last) => `${user} sent several chat lines in a row; read them together as ONE message and answer them together (not line by line): ${[...held, last].map((t, i) => `(${i + 1}) "${t}"`).join(" ")}`;
const AI_FROM_RE = /^Other AI Message:\s*\[([^\]]+)\]:\s*([\s\S]*)$/i;
const FEEDBACK_RE = /^Info:\s*Command feedback:/i;
const UNLOADED_RE = /^Info:\s*You were temporarily unloaded/i;
const BUILD_NOTE_RE = /^Info:\s*\[hub\]\s*\(build (need|done|failed)\)\s*([\s\S]*)$/i;
/** v0.23: a chest / levelling hand of the game script finished: "[hub] (take done) …", "(store failed) …". */
const HAND_NOTE_RE = /^Info:\s*\[hub\]\s*\((store|take|give|bucket|sort|flatten|stairs|machine|borrow|enchant|explore|blocks|come|trade|smelt|chop|bank|backpack|farm|craft|fishing) (done|failed)\)\s*([\s\S]*)$/i;
/** v0.24: while a companion digs stairs next to the player, these do not pull it off its steps. */
// v0.36.3: follow_grab <what …> -> block regexes and mob ids for the game script's pick-up-on-the-way
const GRAB_ORE = "^(deepslate_)?(coal|iron|copper|gold|redstone|lapis|diamond|emerald)_ore$|^nether_(quartz|gold)_ore$|^ancient_debris$";
const GRAB_BLOCKS = {
  ore: GRAB_ORE, ores: GRAB_ORE, mineral: GRAB_ORE, minerals: GRAB_ORE, 광석: GRAB_ORE, 광물: GRAB_ORE,
  coal: "^(deepslate_)?coal_ore$", 석탄: "^(deepslate_)?coal_ore$", iron: "^(deepslate_)?iron_ore$", 철: "^(deepslate_)?iron_ore$",
  copper: "^(deepslate_)?copper_ore$", 구리: "^(deepslate_)?copper_ore$", gold: "^(deepslate_)?gold_ore$|^nether_gold_ore$", 금: "^(deepslate_)?gold_ore$|^nether_gold_ore$",
  redstone: "^(deepslate_)?redstone_ore$", 레드스톤: "^(deepslate_)?redstone_ore$", lapis: "^(deepslate_)?lapis_ore$", 청금석: "^(deepslate_)?lapis_ore$",
  diamond: "^(deepslate_)?diamond_ore$", diamonds: "^(deepslate_)?diamond_ore$", 다이아: "^(deepslate_)?diamond_ore$", emerald: "^(deepslate_)?emerald_ore$", 에메랄드: "^(deepslate_)?emerald_ore$",
  quartz: "^nether_quartz_ore$", 석영: "^nether_quartz_ore$", debris: "^ancient_debris$", netherite: "^ancient_debris$", 고대잔해: "^ancient_debris$",
  log: "_(log|stem)$", logs: "_(log|stem)$", wood: "_(log|stem)$", tree: "_(log|stem)$", trees: "_(log|stem)$", 나무: "_(log|stem)$", 원목: "_(log|stem)$",
  sugar_cane: "^sugar_cane$", sugarcane: "^sugar_cane$", 사탕수수: "^sugar_cane$", bamboo: "^bamboo$", 대나무: "^bamboo$", cactus: "^cactus$", 선인장: "^cactus$",
  pumpkin: "^pumpkin$", pumpkins: "^pumpkin$", 호박: "^pumpkin$", melon: "^melon$", melons: "^melon$", 수박: "^melon$",
  mushroom: "^(brown|red)_mushroom$", mushrooms: "^(brown|red)_mushroom$", 버섯: "^(brown|red)_mushroom$",
  flower: "^(dandelion|poppy|blue_orchid|allium|azure_bluet|[a-z]+_tulip|oxeye_daisy|cornflower|lily_of_the_valley|sunflower|lilac|rose_bush|peony)$", flowers: "^(dandelion|poppy|blue_orchid|allium|azure_bluet|[a-z]+_tulip|oxeye_daisy|cornflower|lily_of_the_valley|sunflower|lilac|rose_bush|peony)$", 꽃: "^(dandelion|poppy|blue_orchid|allium|azure_bluet|[a-z]+_tulip|oxeye_daisy|cornflower|lily_of_the_valley|sunflower|lilac|rose_bush|peony)$",
  sand: "^sand$", 모래: "^sand$", gravel: "^gravel$", flint: "^gravel$", 자갈: "^gravel$", 부싯돌: "^gravel$", clay: "^clay$", 점토: "^clay$",
  glowstone: "^glowstone$", 발광석: "^glowstone$", kelp: "^kelp(_plant)?$", 다시마: "^kelp(_plant)?$",
};
const GRAB_MOBS = {
  meat: ["cow", "pig", "sheep", "chicken", "rabbit"], food: ["cow", "pig", "sheep", "chicken", "rabbit"], 고기: ["cow", "pig", "sheep", "chicken", "rabbit"], 음식: ["cow", "pig", "sheep", "chicken", "rabbit"],
  cow: ["cow"], cows: ["cow"], beef: ["cow"], leather: ["cow"], 소: ["cow"], 소고기: ["cow"], 가죽: ["cow"],
  pig: ["pig"], pigs: ["pig"], pork: ["pig"], porkchop: ["pig"], 돼지: ["pig"], 돼지고기: ["pig"],
  sheep: ["sheep"], wool: ["sheep"], mutton: ["sheep"], 양: ["sheep"], 양털: ["sheep"], 양고기: ["sheep"],
  chicken: ["chicken"], chickens: ["chicken"], feather: ["chicken"], feathers: ["chicken"], 닭: ["chicken"], 닭고기: ["chicken"], 깃털: ["chicken"],
  rabbit: ["rabbit"], 토끼: ["rabbit"], skeleton: ["skeleton"], bone: ["skeleton"], bones: ["skeleton"], 뼈: ["skeleton"], 스켈레톤: ["skeleton"],
  spider: ["spider"], string: ["spider"], 거미: ["spider"], 실: ["spider"], zombie: ["zombie"], 좀비: ["zombie"], slime: ["slime"], 슬라임: ["slime"],
  blaze: ["blaze"], blaze_rod: ["blaze"], 블레이즈: ["blaze"], magma_cube: ["magma_cube"], magma_cream: ["magma_cube"], enderman: ["enderman"], ender_pearl: ["enderman"], 엔더진주: ["enderman"],
  hoglin: ["hoglin"], 호글린: ["hoglin"], cod: ["cod"], salmon: ["salmon"], fish: ["cod", "salmon"], 물고기: ["cod", "salmon"], squid: ["squid"], ink: ["squid"], 오징어: ["squid"],
};
const GRAB_MOB_IDS = new Set(Object.values(GRAB_MOBS).flat());
/** v0.36.3: "stop: Stop task runner …\n  whenToUse: …\n\nget: Crafts …" -> "Valid Commands (names only …): stop, get, …". */
export function compactCommandText(text, head = "validCommands") {
  const names = [];
  for (const m of String(text || "").matchAll(/(?:^|\n)[ \t]*([a-z][a-z0-9_]*):[ \t]/g)) {
    const n = m[1];
    if (!/^(whentouse|examples|keywords|valid|note|usage|example)$/i.test(n) && !names.includes(n)) names.push(n);
  }
  if (!names.length) return text;
  const tips = names.includes("get") ? " | get: modded items need the full id namespace:path (e.g. create:andesite_alloy); for wood prefer generic names (planks, log, sign)" : "";
  return `${head} (names only - how to write each one is in the hub's command list above): ${names.join(", ")}${tips}`;
}
/** The mod's user JSON with its long validCommands help replaced by the names (also when the mod cut the JSON off). */
export function compactValidJson(content) {
  const c = String(content || "");
  const i = c.indexOf('"validCommands":"');
  if (i < 0 || c.length - i < 1500) return c;
  try {
    const o = JSON.parse(c);
    if (o && typeof o.validCommands === "string" && o.validCommands.length > 1500) { o.validCommands = compactCommandText(o.validCommands).replace(/^validCommands /, ""); return JSON.stringify(o); }
    return c;
  } catch {}
  // cut off by the mod (LogEgressGuard): validCommands is its last field, close the JSON after the names
  let raw = c.slice(i + 17);
  try { raw = JSON.parse('"' + raw.replace(/\\?$/, "").replace(/(?<!\\)"[\s\S]*$/, "") + '"'); } catch { raw = raw.replace(/\\n/g, "\n"); }
  const names = compactCommandText(raw).replace(/^validCommands /, "");
  return c.slice(0, i) + '"validCommands":' + JSON.stringify(names) + "}";
}
export function parseGrab(text) {
  const blocks = new Set(), mobs = new Set(), words = [], unknown = [];
  for (let w of String(text || "").toLowerCase().replace(/minecraft:/g, "").split(/[\s,;/+&]+/)) {
    w = w.replace(/^(and|also|그리고|랑|하고)$/, "").replace(/(이랑|랑|하고|도|를|을|만)$/, "").trim();
    if (!w || /^\d+$/.test(w)) continue;
    let hit = false;
    if (GRAB_BLOCKS[w]) { blocks.add(GRAB_BLOCKS[w]); hit = true; }
    if (GRAB_MOBS[w]) { GRAB_MOBS[w].forEach((m) => mobs.add(m)); hit = true; }
    if (!hit && GRAB_MOB_IDS.has(w)) { mobs.add(w); hit = true; }
    if (!hit && /^[a-z0-9_]+:?[a-z0-9_]*$/.test(w) && w.length >= 3) {
      if (/_ore$|_log$|_stem$|^[a-z_]+$/.test(w)) { blocks.add(`^${w.replace(/[^a-z0-9_]/g, "")}$`); hit = true; }
    }
    if (hit) words.push(w); else unknown.push(w);
  }
  return { blocks: [...blocks], mobs: [...mobs], label: words.join(", "), unknown };
}
const STAIRS_KEEP_RE = /^(give|drop|toss|eat_food|eat|equip|bodylang|set_follow_mode|set_attack_hostiles|place_sign|tp_to|tp_bring)\b/i;
const STAIRS_OFFSETS = [2, -2, 4, -4, 6, -6];
const WIDE_OFFSETS = [1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6];
const TUNNEL_OFFSETS = [3, -3, 6, -6, 9, -9];   // v0.30: side-by-side tunnels, two blocks of wall between lanes
const FACINGS = ["north", "south", "east", "west"];

/**
 * The mod's report after a command: "Info: Command feedback: @mine iron_ore 4 finished running. Result: … What shall we do next? …",
 * "… finished running, but: partial: mined 2 of 4 …", "… @smelt raw_iron 7 FAILED. The error was furnace in use: …".
 * -> { command, ok, partial, result, error } or null.
 */
export function parseFeedback(text) {
  const m = /^Info:\s*Command feedback:\s*@?(.+?)\s+(finished(?: running)?|FAILED)\b([\s\S]*)$/i.exec(String(text || "").trim());
  if (!m) return null;
  const rest = m[3] || "", cut = (t) => String(t || "").replace(/\s*What shall we do next\?[\s\S]*$/i, "").trim().replace(/[.\s]+$/, "");
  if (/^FAILED$/i.test(m[2])) return { command: m[1].trim(), ok: false, partial: "", result: "", error: cut(/The error was\s*([\s\S]*)/i.exec(rest)?.[1] || rest).slice(0, 300) };
  return { command: m[1].trim(), ok: true, partial: cut(/^,\s*but:\s*([\s\S]*)/i.exec(rest)?.[1]).slice(0, 300), result: cut(/Result:\s*([\s\S]*)/i.exec(rest)?.[1]).slice(0, 200), error: "" };
}
/**
 * v0.23: chest commands the game script does itself -> { mode: "store"|"take", items: [[id, n]] ([] = everything
 * except tools, armor and food), at: [x, y, z] | null } or null (not a chest command, or a take without an item).
 * deposit · deposit all · deposit <item> [n] … · deposit_to_storage <x> <y> <z> <item> [n], … · agentic store … · store …
 * withdraw_from_storage <x> <y> <z> <item> [n] · withdraw <item> [n] · take <item> [n] … · agentic retrieve … from the chest
 */
export function parseChestCommand(part) {
  const t = String(part || "").trim().replace(/^@/, "");
  let m, mode = null, rest = "";
  if ((m = /^(?:deposit(?:_all|_items|_to_storage|_into_storage)?|store|store_items|put_away)\b\s*(.*)$/i.exec(t))) { mode = "store"; rest = m[1]; }
  else if ((m = /^agentic\s+(?:store|deposit|stash|put\s+away)\b\s*(.*)$/i.exec(t))) { mode = "store"; rest = m[1]; }
  else if ((m = /^(?:withdraw(?:_from_storage|_items)?|take(?:_from_storage)?|retrieve)\b\s*(.*)$/i.exec(t))) { mode = "take"; rest = m[1]; }
  else if ((m = /^agentic\s+(?:retrieve|withdraw|take|fetch|get)\b\s*(.*)$/i.exec(t)) && /chest|storage|withdraw|retrieve/i.test(t)) { mode = "take"; rest = m[1]; }
  if (!mode) return null;
  let at = null;
  const nums = /^(-?\d+)\s+(-?\d+)\s+(-?\d+)\b\s*(.*)$/.exec(rest.trim());
  if (nums) { at = [Number(nums[1]), Number(nums[2]), Number(nums[3])]; rest = nums[4]; }
  // v0.95.2: "store chest 13" means the chest item (12-22 21:38 Steve: it became "store everything")
  rest = rest.replace(/^\s*chests?\s+(\d+)\b/i, "chest $1").replace(/\b(from|into|in|to|the|a|chests|storage|nearby|nearest|my|items?|stuff|inventory|of|and|some)\b/gi, " ").replace(/(^|\s)chest(?!\s+\d)(?=\s|$)/gi, " ");
  const items = [];
  for (const tok of rest.split(/[\s,]+/).filter(Boolean)) {
    const w = tok.toLowerCase().replace(/^minecraft:/, "");
    if (/^\d+$/.test(w)) { if (items.length && !items[items.length - 1][1]) items[items.length - 1][1] = Number(w); continue; }
    if (/^(all|everything)$/.test(w)) { items.push(["all", 0]); continue; }
    // modded ids keep their namespace ("store vinery:noir_wine 2" became "store everything")
    if (/^[a-z][a-z0-9_.-]*(:[a-z0-9_./-]+)?$/.test(w)) items.push([w, 0]);
  }
  // The relay understands namespaced ids. Handing "take mod:item" to the
  // body mod leaves a job without an operation id or completion receipt.
  const named = items.filter((it) => it[0] !== "all");
  if (mode === "take" && !named.length) return null;
  return { mode, items: mode === "store" && (!items.length || items.some((it) => it[0] === "all")) ? [] : named, at };
}
/**
 * v0.37.1: the player hands out free time in words ("각자 할일 해", "자유시간이야", "알아서 해", "do your own thing").
 * What the companions pick then is their own work (it goes on by itself), not a job the player is waiting for.
 */
export const FREE_GIVE_RE = /(자유\s*시간|자유롭게|각자.{0,10}(?:할\s*일|할\s*거|하고\s*싶은|프로젝트|놀)|알아서\s*(?:해|놀|하고\s*싶은)|하고\s*싶은\s*(?:거|것|일)\s*해|(?:맘|마음)\s*대로\s*해|free\s*time|do\s+(?:your\s+own\s+thing|whatever\s+you\s+want)|on\s+your\s+own)/i;
/** v0.37.2: words that ask to fill ground in / to dig it away. */
export const FILL_WORD_RE = /메[우워꾸꿔]|메꾸|채[우워]|막아|덮어|\bfill/i;
export const LOOK_BLOCK_RE = /(보고\s*있는|보는|바라보는|쳐다보는|가리키는|조준(한|하고 있는)?|시선|눈앞에?\s*있는)\s*(거|것|블럭|블록|[가-힣a-z_]+)?|\b(i('m| am) )?looking at\b|\bthe block i('m| am)? (look|point)|이\s*(블럭|블록)|저\s*(블럭|블록)/i;
export const BREAK_WORD_RE = /캐[줘서봐고자]|캐\s*(줄래|봐|줘|주라|주세요)|부숴|부수|깨[줘봐]|뜯어|파[줘봐]|\b(mine|break|dig)\b/i;
export const DIG_WORD_RE = /파[줘서고자]|파내|깎|밀어|치워|없애|\bdig\b|\bclear\b|\bremove\b|\bflatten\b/i;
/** v0.37: hub notes that only report the body's routine (kept in the session, left out of the prompt's recent talk). */
export const ROUTINE_NOTE_RE = /(^🛡 |밑에서 기다려요|다시 따라와요|물속에서 (멈춰|게임에)|마른 땅으로 옮김|울타리 (밑\/옆|옆에 놓은)|부순 울타리 다시|멀리 있어서 불러옴|주머니가 꽉 차서 정리|자기 아이템 주우러|주울 아이템이 없었|스스로 다음 단계|스스로 할 일|따라와요$)/;
/** v0.37: the player points at a chest by them ("여기 상자 만들었어", "이 상자에 넣어", "put it in this chest"). */
// v0.58.0: the player talks about a picture they just shared
const SHOT_REF_RE = /(보여|보이|안\s*보|봐|봐봐|봐라|보라고|이거|저거|이게|저게|여기|저기|사진|스샷|스크린샷|얼굴|화면|있잖아|안\s*믿|진짜야|\b(see|look|this|that|there|screenshot|picture|pic)\b)/i;
// v0.58.0: the player's words that mean "everything, the backpack too" when a companion puts things away
// v0.168.0: the player says to throw something away / leaves it to the companion what
const TOSS_WORDS = /버려|버리|버릴|내다\s*버|\b(?:toss|throw|trash|discard|dump|get rid of)\b/i;
const TOSS_VAGUE = /필요\s*없|쓸모\s*없|쓸데\s*없|안\s*쓰는|정리|알아서|잡템|쓰레기|아무거나|버리지\s*마|버리면\s*안|\b(?:junk|useless|don['’]?t|do not|tidy|whatever|need)\b/i;
const PACK_TIDY_RE = /(배낭|가방|백팩|정리|비워|비우|다\s*넣|전부|모두|싹|몽땅|backpack|bag|tidy|empty|everything|all of)/i;
export const HERE_CHEST_RE = /(여기|요기|이쪽|이\s*(?=상자|창고)|내가|내\s*옆)\s*.{0,10}(상자|창고|궤짝)|(상자|창고).{0,12}(여기|만들었|놨|놓았|뒀|두었|설치)|\b(this|here|my)\b.{0,16}\bchest\b|\bchest\b.{0,16}\b(here|i\s+(?:made|placed|put))\b/i;
/** v0.37: a line the model wrote twice in a row ("A. B. A. B.") -> once. */
export function dedupeRepeat(msg) {
  const t = String(msg || "").trim();
  if (t.length < 24) return msg;
  const half = Math.floor(t.length / 2);
  for (let i = half - 2; i <= half + 2; i++) {
    const a = t.slice(0, i).trim(), b = t.slice(i).trim();
    if (a.length >= 12 && a === b) return a;
  }
  return msg;
}
/** Planned follow-up commands from a model answer: a JSON array (or a ";" string) -> clean list, at most 12. */
export function cleanSteps(v) {
  const list = Array.isArray(v) ? v : typeof v === "string" ? v.split(";") : [];
  return list.map((t) => String(t ?? "").trim().replace(/^@/, "").replace(/\s+/g, " ").trim().slice(0, 160)).filter((t) => t && !/^idle\b/i.test(t)).slice(0, 12);
}
/** Commands that are complete in themselves: when one finishes and no plan follows, there is nothing to decide. */
const SELF_DONE_RE = /^(follow|goto|bodylang|equip|eat_food|set_follow_mode|set_attack_hostiles|pickup_drops|give|deposit|deposit_to_storage|create_waypoint|scan|scan_storage|read_signs|locate_waypoints|place_sign|harvest_farm|leaveboat)\b/i;
const firstWord = (cmd) => String(cmd || "").trim().replace(/^@/, "").split(/[\s;]+/)[0].toLowerCase();

/** What goes INTO the furnace for a smelted result (models often write "smelt iron_ingot"). */
export const SMELT_FROM = {
  iron_ingot: "raw_iron", gold_ingot: "raw_gold", copper_ingot: "raw_copper", cooked_beef: "beef", cooked_porkchop: "porkchop",
  cooked_chicken: "chicken", cooked_mutton: "mutton", cooked_rabbit: "rabbit", cooked_cod: "cod", cooked_salmon: "salmon",
  baked_potato: "potato", glass: "sand", smooth_stone: "stone", dried_kelp: "kelp", brick: "clay_ball", netherite_scrap: "ancient_debris",
};
/** v0.45.2: an item whose recipe needs wood (sticks, planks or a crafting table). */
/** v0.46.3: a house place's box (walls included): from its recorded footprint, or 5x5 / 7x7 around the middle (older huts / cabins). */
export function houseBox(pl) {
  if (!pl || !Number.isFinite(pl.x) || !/'s (hut|cabin|workshop|tower|lodge|building)$|오두막|통나무집/i.test(String(pl.name || ""))) return null;
  const h = pl.house;
  if (h && Number.isFinite(h.x) && h.w > 0 && h.d > 0) return { x0: h.x, z0: h.z, x1: h.x + h.w - 1, z1: h.z + h.d - 1, y0: h.y, y1: h.y + Math.min(4, Math.max(2, (h.h || 5) - 2)) };
  const r = /cabin|통나무집/i.test(pl.name) ? 3 : 2;
  return { x0: pl.x - r, z0: pl.z - r, x1: pl.x + r, z1: pl.z + r, y0: pl.y - 1, y1: pl.y + 3 };
}
/**
 * v0.158.0: the walls of a house. Since v0.89.0 the roof hangs one block over and house.w / d count that too, so furnish
 * took the eaves for the walls: nothing ever fitted ("no free spot"). The door stands in the wall: one cell inside = eaves.
 */
export function roomBox(pl) {
  const b = houseBox(pl), d = pl?.house?.door;
  if (!b || !Array.isArray(d)) return b;
  const [x, , z] = d.map(Number), edge = x === b.x0 || x === b.x1 || z === b.z0 || z === b.z1;
  const eaves = !edge && (x === b.x0 + 1 || x === b.x1 - 1 || z === b.z0 + 1 || z === b.z1 - 1);
  return eaves ? { ...b, x0: b.x0 + 1, z0: b.z0 + 1, x1: b.x1 - 1, z1: b.z1 - 1 } : b;
}
const hasPotFlower = inv => Object.keys(inv).some(k=>inv[k]>0 && /^(?:minecraft:)?(?:dandelion|poppy|blue_orchid|allium|azure_bluet|red_tulip|orange_tulip|white_tulip|pink_tulip|oxeye_daisy|cornflower|lily_of_the_valley|torchflower)$/.test(k));
const FURNITURE_RE = /^(?:crafting_table|furnace|lantern|flower_pot|bookshelf|\w+_(?:bed|carpet))$/;
/** v0.160.0: what a creative world hands out: things that stand in a room (tools, ores and food stay work). */
export const FREE_ITEM_RE = /^(?:crafting_table|furnace|smoker|blast_furnace|chest|barrel|lantern|soul_lantern|torch|flower_pot|bookshelf|lectern|loom|cartography_table|smithing_table|fletching_table|stonecutter|grindstone|composter|cauldron|bell|ladder|painting|item_frame|armor_stand|candle|\w+_(?:bed|carpet|candle|banner|sign))$/;
/** v0.169.0: a piece of furniture or decoration of any mod, by its id. Building parts, food and gear are not; the game script has the last word (is it a block?). */
const PIECE_RE = /(?:^|[^a-z0-9])(?:chair|armchair|sofa|couch|stool|seat|bench|pouffe|cushion|table|desk|bureau|vanity|dresser|drawers?|cabinet|cabinetry|cupboard|wardrobe|armoire|closet|counter|sideboard|pantry|shelf|shelves|bookshelf|bookcase|bed|lamp|lantern|chandelier|candelabra|candles?|candle_holder|sconce|(?:floor|wall|ceiling)_light|string_lights|fireplace|hearth|stove|oven|fridge|sink|basin|bath|bathtub|toilet|clock|mirror|painting|rug|carpet|door_mat|curtain|(?:flower|plant)_pots?|vase|planter|terrarium|globe|snowglobe|piano|gramophone|phonograph|radio|record_player|television|computer|typewriter|telescope|birdcage|fish_tank|plush|plushie|teddy_bear|figure|statue|display_case|item_shelf|pedestal|hat_stand|jewelry_box|music_box|toaster|microwave|hourglass|metronome|(?:ship|boat)_in_a_(?:bottle|jar)|newtons_cradle|streamer|flag|banner|item_frame|armor_stand|grandfather_clock|trophy|bust|doll|gnome|toy_plane|lucky_cat|ceiling_fan|trampoline|cash_register|storage_jar|mail_box|grill|cooler|phone|display|coffer|lockbox)(?:$|_)|^(?:fantasyfurniture|tanukidecor|whimsy_deco):/;
const NOT_PIECE_RE = /(?:^|_)(?:stairs|slab|wall|fence|fence_gate|gate|door|trapdoor|planks|log|wood|leaves|sapling|button|pressure_plate|wallpaper|wainscoting|window|pane|bricks?|tiles?|pattern|blueprints?|seeds?|spawn_egg|helmet|chestplate|leggings|boots|minecart|boat|remote|sign|post|soup|stew|salad|sandwich|pizza|slice|cake|pie|dye|template|tile|wool|creme_treats|sweetrolls)$|whiskey|_wand$|wallpaper|_pillar|blockstate|^clock$|^(?:enchanting|smithing|fletching|cartography)_table$|crafting_on_a_stick/;
export function isPiece(id) { const k = String(id || "").toLowerCase().replace(/^minecraft:/, ""); return PIECE_RE.test(k) && !NOT_PIECE_RE.test(k); }
/** …more of one kind than this at once is building material (carpet for a floor, lanterns for a path), not a present for the home. */
const PIECE_MAX = 8;
const furnitureKind = (k) => (k.endsWith("_bed") ? "bed" : k.endsWith("_carpet") ? "carpet" : k);
/** v0.46.3: "[oak_sign] f0 Hello f1=\"two words\"" or plain text -> { item, lines (front, 4 at most) }. */
export function signArgs(rest) {
  let t = String(rest || "").trim(), item = "";
  const im = /^(?:minecraft:)?([a-z_]+_sign)\b\s*/i.exec(t);
  if (im) { item = im[1].toLowerCase(); t = t.slice(im[0].length); }
  const lines = ["", "", "", ""];
  if (/(^|\s)[fb][0-3](=|\s)/i.test(t)) {
    const re = /(?:^|\s)([fb])([0-3])(?:=|\s+)("([^"]*)"|(.*?))(?=\s+[fb][0-3](?:=|\s)|$)/gi;
    let mm;
    while ((mm = re.exec(t))) if (mm[1].toLowerCase() === "f") lines[Number(mm[2])] = (mm[4] ?? mm[5] ?? "").trim();
  } else {
    const words = t.replace(/^"|"$/g, "").split(/\s+/).filter(Boolean);
    let i = 0;
    for (const w of words) { if (i > 3) break; if ((lines[i] + " " + w).trim().length > 15 && lines[i]) i++; if (i > 3) break; lines[i] = (lines[i] + " " + w).trim(); }
  }
  return { item, lines: lines.map((l) => l.slice(0, 15)) };
}
export const needsWoodItem = (item) => { item = String(item || "").toLowerCase().replace(/^minecraft:/, ""); return /_(sword|pickaxe|axe|shovel|hoe)$|^(stick|torch|crafting_table|chest|barrel|ladder|bow|fishing_rod|arrow|shield|bowl|boat|.*_boat|.*_sign|.*_fence|.*_fence_gate|.*_door|.*_trapdoor|item_frame|painting|armor_stand|lever|tripwire_hook|campfire|composter|smoker|loom|cartography_table|fletching_table|smithing_table|grindstone|lectern|bookshelf|note_block|jukebox|piston|.*_planks|.*_slab|.*_stairs)$/.test(item) && !/^(stone|cobblestone|deepslate|blackstone|iron|gold|diamond|netherite|copper|brick|sandstone|quartz|prismarine|end_stone|purpur|mud_brick|polished|smooth|cobbled)_(slab|stairs)$/.test(item); };
/** v0.46: items made with sticks (a few sticks are enough wood for them). */
const STICK_ITEM_RE = /_(sword|pickaxe|axe|shovel|hoe)$|^(torch|ladder|bow|fishing_rod|arrow|.*_sign|.*_fence|lever|tripwire_hook|painting|item_frame|armor_stand|campfire)$/;
/** v0.46: things made from what a furnace gives (a "get" of one of them after a smelt waits for the furnace). */
const SMELT_USE_RE = /iron|gold|copper|glass|brick|cooked|netherite|smooth|bucket|shears|anvil|hopper|rail|compass|clock|minecart|cauldron|chain|lantern|piston|shield|blast_furnace|smoker|lightning_rod|spyglass|bread|food|meat/;
/** "inventory: raw_iron x7, coal x31" (the status line) -> { raw_iron: 7, coal: 31 } */
export function parseInventory(text) {
  const out = {};
  const m = /inventory:\s*([^;]*)/i.exec(String(text || ""));
  if (!m) return out;
  for (const part of m[1].split(",")) {
    const w = /([a-z0-9_:]+)\s*x\s*(\d+)/i.exec(part.trim());
    if (w) out[w[1].replace(/^minecraft:/, "").toLowerCase()] = (out[w[1].replace(/^minecraft:/, "").toLowerCase()] || 0) + Number(w[2]);
  }
  return out;
}
/** A line in which the companion says it is coming over (but sent no command for it). */

/** "give PixelFox iron_ingot 4 coal 2" / "give iron_ingot 10 Steve" -> { target, items: [[item, count]] } (target = the word resolve() knows). */
export function parseGive(rest, resolve) {
  const words = String(rest || "").trim().split(/\s+/).filter(Boolean);
  let target = null;
  const left = [];
  for (const w of words) { if (!target && resolve(w)) target = resolve(w); else left.push(w); }
  const items = [];
  let pendingCount = null;
  for (const w of left) {
    if (/^\d+$/.test(w)) {
      const last = items[items.length - 1];
      if (last && last[1] === null) last[1] = Number(w); else pendingCount = Number(w);
      continue;
    }
    const item = w.toLowerCase().replace(/^minecraft:/, "").replace(/[^a-z0-9_:]/g, "");
    if (!item) continue;
    items.push([item, pendingCount]);
    pendingCount = null;
  }
  return { target, items: items.map(([i, n]) => [i, n === null ? (i === "all" ? 9999 : 1) : Math.max(1, Math.min(9999, n))]) };
}

const NAME_RE = /Your character's name is ([^\n]+?)\.\s*(?:\n|$)/;
// An EMPTY command means "say this, keep doing what you were doing". The mod prints
// "(idle ignored: current work is still running...)" in chat when it gets "idle" during a job, so the hub never sends "idle".
const QUIET = (reason) => JSON.stringify({ reason, command: "", message: "" });
const NOD = "[bl:nod_head]";
/** v0.33: a planned answer that says real words (not only a nod / gesture). */
const spoke = (a) => Boolean(a && typeof a === "object" && String(a.message || "").replace(/\[bl:[a-z_]+\]/gi, "").trim());
/** v0.27: jobs the mod picks up again after a gesture (UserTaskChain.isResumeSafe: resource tasks, follow, mining); any other
 * job (deposit, smelt, goto, attack, fish, farm, ...) is DROPPED when the mod plays a [bl:...] gesture. */
const RESUME_SAFE = new Set(["get", "mine", "follow", "idle", "stop", "bodylang", "set_follow_mode", "set_attack_hostiles", "equip", "give", "tp_to", "tp_bring", "scan"]);
/** The mod's gestures -> the same move played by the game script (no task, nothing dropped). */
const GESTURE_ACT = { nod_head: "nod", shake_head: "shake", greeting: "wave", victory: "victory", crouch: "crouch", bow: "bow" };
const TURN_RE = /^Info:\s*\[hub\]\s*\(turn\)/i;   // silent gesture: the mod only passes the turn on to the other companions when something was "said"

/** Clean one answer for the mod: no "idle", strings only. */
// ---------- v0.26: commands and item names the model gets slightly wrong ----------
export const MOD_COMMANDS = "agentic attack audit_waypoints compare_waypoints create_waypoint delete_waypoint locate_waypoint locate_waypoints bodylang chatclef deposit deposit_to_storage deposit_storage_slot eat_food equip fish follow food get give goto harvest_farm hero idle inspect leaveboat locate_storage locate_structure meat mine pickup_drops place_sign plant_farm read_signs reload_settings resetmemory scan scan_storage set_attack_hostiles set_follow_mode setup_farm smelt smith stop withdraw_from_storage withdraw_storage_slot".split(" ");
/** v0.33.1: what to look for when exploring -> biome id parts (the game script matches them against the biome under its feet). */
export const BIOME_WORDS = [
  ["mountains", /산악|산맥|고산|봉우리|절벽|(?<![광계생출하])산(?=$|\s|을|이|에|으로|지대|들)|mountain|peak|hill/i, ["peaks", "slopes", "meadow", "grove", "windswept_hills", "windswept_gravelly", "windswept_forest", "stony_peaks", "cherry_grove"]],
  ["snow", /눈|설원|snow|ice|frozen|얼음/i, ["snowy", "frozen", "ice_spikes", "grove"]],
  ["desert", /사막|desert/i, ["desert"]],
  ["badlands", /메사|배드랜드|badlands|mesa/i, ["badlands"]],
  ["jungle", /정글|jungle/i, ["jungle"]],
  ["savanna", /사바나|savanna/i, ["savanna"]],
  ["swamp", /늪|swamp|mangrove|맹그로브/i, ["swamp"]],
  ["ocean", /바다|해양|ocean|sea\b/i, ["ocean"]],
  ["beach", /해변|바닷가|beach|shore/i, ["beach", "stony_shore"]],
  ["river", /강\b|강을|강이|river/i, ["river"]],
  ["cherry", /벚꽃|cherry/i, ["cherry_grove"]],
  ["mushroom", /버섯|mushroom/i, ["mushroom_fields"]],
  ["dark forest", /어두운 숲|다크|dark.?forest|roofed/i, ["dark_forest"]],
  ["taiga", /타이가|침엽|taiga|spruce/i, ["taiga"]],
  ["flower forest", /꽃\s*숲|꽃밭|flower/i, ["flower_forest", "sunflower_plains", "meadow"]],
  ["birch forest", /자작|birch/i, ["birch_forest"]],
  ["plains", /평원|평지|plains|flat/i, ["plains"]],
  ["forest", /숲|forest|woods/i, ["forest"]],
  ["caves", /동굴|cave/i, ["caves"]],
];
export function biomeWant(text) {
  const t = String(text || "");
  for (const [label, re, want] of BIOME_WORDS) if (re.test(t)) return { label, want };
  const raw = /\b([a-z]+_[a-z_]+)\b/.exec(t);
  return raw ? { label: raw[1], want: [raw[1]] } : null;
}
const DIR_ANGLE = { s: 0, south: 0, 남: 0, 남쪽: 0, sw: 45, southwest: 45, 남서: 45, 남서쪽: 45, w: 90, west: 90, 서: 90, 서쪽: 90, nw: 135, northwest: 135, 북서: 135, 북서쪽: 135, n: 180, north: 180, 북: 180, 북쪽: 180, ne: 225, northeast: 225, 북동: 225, 북동쪽: 225, e: 270, east: 270, 동: 270, 동쪽: 270, se: 315, southeast: 315, 남동: 315, 남동쪽: 315 };
export const angleName = (a) => ["S", "SW", "W", "NW", "N", "NE", "E", "SE"][((Math.round(Number(a) / 45) % 8) + 8) % 8];
/** "explore northwest 150 for mountains" -> { angle?, dist?, label, want } */
export function parseExplore(rest) {
  const words = String(rest || "").trim().split(/\s+/).filter(Boolean);
  const out = { angle: null, dist: null };
  const left = [];
  for (const w of words) {
    const k = w.toLowerCase().replace(/[^a-z가-힣0-9-]/g, "");
    if (out.angle === null && k in DIR_ANGLE) { out.angle = DIR_ANGLE[k]; continue; }
    if (/^-?\d+$/.test(k)) { if (out.dist === null) out.dist = Number(k); continue; }
    if (/^(for|to|looking|look|the|a|an|find|some|toward|towards)$/.test(k)) continue;
    left.push(w);
  }
  Object.assign(out, biomeWant(left.join(" ")) || { label: left.join(" ").slice(0, 40), want: [] });
  return out;
}
const FINISH_GAP = 20 * 60_000;   // v0.171.0: between two tries at an unfinished build
export const HUB_COMMANDS = "finish_build build_saved place_block remove_block change_build fix_build tp_to tp_bring teleport_to teleport_bring build build_plan_ready build_stop stop_build flatten flatten_stop stop_flatten level_ground level clear_area flatten_area dig_stairs stairs_down stairs stairs_stop stop_stairs mine_down_with dig_down_with store store_items put_away take take_from_storage retrieve withdraw withdraw_items deposit_all deposit_items deposit_into_storage eat drop toss machine_make machine_put machine_take machine_stop come_up climb_up borrow dig_tunnel tunnel_stop strip_mine enchant explore explore_stop fill_holes clear_area replace_blocks build_box blocks_stop dig_block come trade trade_stop build_plan build_plan_at decorate_house decorate".split(" ");

// v0.29: crafts and the crafting table. These never need a table (2x2 or one item); anything else crafted does when its
// recipe has more than 4 ingredients or is 3 wide; without a recipe, the usual crafted things do.
const NO_TABLE_RE = /^(?:[a-z_]+_planks|stick|crafting_table|torch|soul_torch|redstone_torch|[a-z_]+_button|[a-z_]+_pressure_plate|[a-z_]+_dye|bone_meal|book|writable_book|flint_and_steel|[a-z_]+_wool|snow_block|clay|sandstone|red_sandstone|stone_bricks|polished_[a-z_]+|quartz_block|[a-z_]+_nugget|[a-z_]+_ingot|[a-z_]+_block|mushroom_stew|pumpkin_seeds|melon_seeds|sugar|fire_charge|lead|ender_eye|blaze_powder|magma_cream|leather|chiseled_[a-z_]+)$/;
const THREE_WIDE_RE = /_slab$|^(?:bowl|paper|bread|rail|[a-z_]+_carpet)$/;
const CRAFTED_RE = /_(?:pickaxe|axe|shovel|hoe|sword|helmet|chestplate|leggings|boots|bed|door|fence|fence_gate|trapdoor|boat|stairs|wall|sign|hanging_sign)$|^(?:furnace|blast_furnace|smoker|chest|barrel|bucket|shield|bow|crossbow|fishing_rod|enchanting_table|anvil|ladder|bowl|bread|cake|compass|clock|shears|hopper|piston|sticky_piston|rail|powered_rail|minecart|lantern|soul_lantern|campfire|bookshelf|smithing_table|grindstone|stonecutter|loom|composter|cauldron|scaffolding|iron_bars|glass_pane|chain|item_frame|painting|armor_stand|jukebox|note_block|dispenser|dropper|observer|lever|repeater|comparator|daylight_detector|tripwire_hook|beacon|respawn_anchor|lodestone|spyglass|brush|golden_apple|golden_carrot|cookie|pumpkin_pie|tnt|target|lectern|cartography_table|fletching_table|beehive|crafting_table)$/;
// materials a companion cannot simply go and collect while crafting (the craft then fails "no further progress")
const HARD_MATS = new Set(["diamond", "emerald", "obsidian", "netherite_ingot", "netherite_scrap", "ender_pearl", "blaze_rod", "leather", "gold_ingot", "string", "slime_ball", "gunpowder", "redstone", "lapis_lazuli", "quartz", "amethyst_shard", "echo_shard", "nether_star", "shulker_shell"]);
// what may come out of the player's pockets without asking (anything else only after "가져가" / "take it")
const CHEAP_RE = /^(?:crafting_table|log|planks|[a-z_]+_(?:log|stem|planks)|stick|cobblestone|cobbled_deepslate|dirt|torch|coal|charcoal)$/;
// v0.66.2: the item a "craft / make / get / buy X" milestone is about ("Craft a white bed" -> "bed"), or ""
export function milestoneItem(text) {
  const m = /\b(?:craft|make|get|buy|forge)\s+(?:an?\s+|the\s+|some\s+|my\s+|\d+\s+)?([a-z][a-z _-]{1,40}?)\s*(?:$|[.,(]|\bfor\b|\bto\b|\bwith\b|\band\b)/i.exec(String(text || ""));
  if (!m) return "";
  const last = m[1].trim().toLowerCase().split(/[\s_-]+/).pop();
  if (!last || /^(house|hut|home|cabin|base|room|farm|shelter|tower|bridge|wall|path|garden|it|one|stuff|things|materials|supplies|food)$/.test(last)) return "";
  return last.replace(/(ches|shes|xes)$/, (x) => x.slice(0, -2)).replace(/ies$/, "y").replace(/([^s])s$/, "$1");
}
export function itemMatches(id, word) {
  const k = String(id || "").toLowerCase().replace(/^[a-z0-9_]+:/, "");
  return k === word || k.endsWith(`_${word}`);
}
// v0.66.2: beds made by the hub from wool + planks
export const BED_COLORS = ["white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray", "light_gray", "cyan", "purple", "blue", "brown", "green", "red", "black"];
export function bedPlan(inv, color = "", want = 1) {
  const wool = (c) => Number(inv?.[`${c}_wool`] ?? inv?.[`minecraft:${c}_wool`] ?? 0) || 0;
  const w = woodOf(inv);
  const wood = w.planks + w.logs * 4;
  // the colour asked for; otherwise (or when short of it) the colour it has most of
  const pick = color && wool(color) >= 3 ? color : BED_COLORS.slice().sort((a, b) => wool(b) - wool(a))[0];
  const have = wool(pick);
  const n = Math.min(want, Math.floor(have / 3), Math.floor(wood / 3));
  return { color: pick, n: Math.max(0, n), wool: have, wood: wood >= 3 };
}
import { companionHubWoodPlan } from "./woodcraft.mjs";
import { handCraftPlan } from "./handcraft.mjs";
import { locate, difference, cellsOp, merged } from "./rebuild.mjs";
import { platformWork, platformTodo, finishPlatform } from "./platform.mjs";
import { unfinishedOf, pickUnfinished, finishOp, finishNeed, bareName } from "./unfinished.mjs";
import { footprint, placeNamed, besideSpot, meantInside, roomSpace, fitRoom } from "./siting.mjs";
const woodOf = (inv) => {
  let logs = 0, planks = 0;
  for (const [k, n] of Object.entries(inv || {})) {
    const id = String(k).replace(/^minecraft:/, "");
    if (/_(?:log|stem|wood|hyphae)$/.test(id) && !/fire_log$/.test(id)) logs += Number(n) || 0;
    else if (/_planks$/.test(id)) planks += Number(n) || 0;
  }
  return { logs, planks, ok: logs >= 1 || planks >= 4 };
};
function plankInputs(item) {
  const match = /^(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|crimson|warped|bamboo)_planks$/.exec(item);
  if (!match) return null;
  const type = match[1];
  if (type === "bamboo") return ["bamboo_block", "stripped_bamboo_block"];
  const forms = /^(crimson|warped)$/.test(type) ? ["stem", "hyphae"] : ["log", "wood"];
  return forms.flatMap((form) => [`${type}_${form}`, `stripped_${type}_${form}`]);
}
function availablePlanks(item, inputs, inv) {
  const have = shortInv(inv);
  const blocks = inputs.reduce((n, id) => n + (have[id] || 0), 0);
  return (have[item] || 0) + blocks * (item === "bamboo_planks" ? 2 : 4);
}
const craftCount = (command) => Number(/\s(\d+)$/.exec(command)?.[1]) || 1;
const shortInv = (inv) => Object.fromEntries(Object.entries(inv || {}).map(([k, n]) => [String(k).replace(/^minecraft:/, ""), Number(n) || 0]));
/**
 * v0.46.5 (12-05 04:00 "goto undefined undefined undefined"): the game state lists crafting tables as [x, y, z] (around
 * the player, in the player's dimension), not as {x, y, z}; the table guard and the craft diagnosis read .x / .y / .z.
 * The tables a companion's body is near: [{x, y, z}] nearest first.
 */
export function tablesNear(st, body, r) {
  if (!st || !body || !Number.isFinite(body.x)) return [];
  if (st.dimension && body.dim && st.dimension !== body.dim) return [];
  return (st.tables || []).map((t) => Array.isArray(t) ? { x: Math.floor(Number(t[0])), y: Math.floor(Number(t[1])), z: Math.floor(Number(t[2])) } : { x: Math.floor(Number(t.x)), y: Math.floor(Number(t.y)), z: Math.floor(Number(t.z)), dim: t.dim })
    .filter((t) => Number.isFinite(t.x) && Number.isFinite(t.y) && Number.isFinite(t.z) && (!t.dim || !body.dim || t.dim === body.dim) && dist3(t, body) <= r)
    .sort((a, b) => dist3(a, body) - dist3(b, body));
}
const dist3 = (a, b) => Math.hypot((a.x ?? a[0]) - (b.x ?? b[0]), (a.y ?? a[1]) - (b.y ?? b[1]), (a.z ?? a[2]) - (b.z ?? b[2]));
const KNOWN_COMMANDS = new Set([...MOD_COMMANDS, ...HUB_COMMANDS]);
const MOD_MORE = new Set("build_structure gamer inventory list pause unpause stash status".split(" "));
export function notCommand(line) {
  const w = String(line || "").trim().replace(/^[@/]+/, "").split(/\s+/)[0].toLowerCase();
  return Boolean(w) && !KNOWN_COMMANDS.has(w) && !MOD_MORE.has(w) && !CMD_ALIAS[w] && !nearestCommand(w);
}
/** Words models use for a command that does not exist under that name. */
export const CMD_ALIAS = {
  craft: "get", craft_item: "get", make: "get", obtain: "get", gather: "get", collect: "get", acquire: "get", grab: "get", get_item: "get", get_items: "get", fetch_item: "get",
  mine_block: "mine", break_block: "mine", cook: "smelt", smelt_item: "smelt", wear: "equip", put_on: "equip", hold: "equip",
  kill: "attack", fight: "attack", hunt: "attack", walk_to: "goto", go_to: "goto", move_to: "goto", travel_to: "goto",
  follow_player: "follow", follow_me: "follow", come_here: "come", come_over: "come", come_to: "come", come_to_player: "come", go_to_player: "come", walk_to_player: "come", regroup: "come", join: "come", hand_over: "give", give_item: "give",
  tp: "tp_to", teleport: "tp_to", harvest: "harvest_farm", fishing: "fish", eat_food_now: "eat_food",
  throw: "toss", throw_away: "toss", throw_out: "toss", toss_items: "toss", drop_items: "toss", drop_item: "toss", discard: "toss", trash: "toss", dump: "toss", get_rid_of: "toss",   // v0.168.0
  use_machine: "machine_make", make_in_machine: "machine_make", machine: "machine_make", process: "machine_make", machine_insert: "machine_put", machine_extract: "machine_take",
  buy: "trade", sell: "trade", trade_with: "trade", villager_trade: "trade", trade_villager: "trade", barter: "trade", buy_from: "trade", sell_to: "trade",
  enchant_item: "enchant", enchanting: "enchant", use_enchanting_table: "enchant", enchant_at_table: "enchant",
  place: "place_block", put_block: "place_block", set_block: "place_block", put_down: "place_block", place_item: "place_block", edit_build: "change_build", modify_build: "change_build", update_build: "change_build", repair_build: "fix_build", continue_build: "finish_build", resume_build: "finish_build", complete_build: "finish_build", keep_building: "finish_build",
  fill: "fill_holes", fill_hole: "fill_holes", patch_holes: "fill_holes", fill_area: "fill_holes", fill_in: "fill_holes", fill_pit: "fill_holes", fill_gaps: "fill_holes",
  clear: "clear_area", clear_land: "clear_area", push_away: "clear_area", dig_area: "clear_area", dig_out: "clear_area", excavate: "clear_area", bulldoze: "clear_area", clear_trees: "clear_area",
  replace: "replace_blocks", swap_blocks: "replace_blocks", change_blocks: "replace_blocks", replace_wall: "replace_blocks", rebuild_wall: "replace_blocks",
  mine_at: "dig_block", break_at: "dig_block", dig_at: "dig_block", mine_look: "dig_block", break_look: "dig_block", dig_look: "dig_block", mine_this: "dig_block", break_this: "dig_block", mine_looked: "dig_block", break_looked: "dig_block", dig_this: "dig_block",
  build_house: "build_box", build_rect: "build_box", build_room: "build_box", build_square: "build_box", box_house: "build_box", stop_blocks: "blocks_stop",
  scout: "explore", scatter: "explore", split_up: "explore", search_for: "explore", look_for: "explore", explore_for: "explore", find_biome: "explore", stop_explore: "explore_stop", scatter_stop: "explore_stop", stop_scouting: "explore_stop",
};
const ITEM_CMDS = new Set(["get", "mine", "smelt", "smith", "equip", "machine_make", "enchant"]);
const LIST_CMDS = /^(machine_put|machine_take|give|drop|toss|store|store_items|put_away|take|take_from_storage|retrieve|withdraw|withdraw_items|withdraw_from_storage|deposit|deposit_all|deposit_items|deposit_to_storage|deposit_into_storage)$/;
const LIST_KEEP = /^(-?\d+|all|everything|from|into|in|to|the|a|chest|chests|storage|nearby|nearest|my|items?|stuff|inventory|of|and|some|me|owner|player)$/i;
function nearestCommand(cmd) {
  if (cmd.length < 3) return "";
  let best = "", bd = 9, ties = 0;
  for (const c of KNOWN_COMMANDS) {
    const d = lev(cmd, c, 2);
    if (d < bd) { bd = d; best = c; ties = 0; } else if (d === bd) ties++;
  }
  return bd <= (cmd.length >= 6 ? 2 : 1) && !ties ? best : "";
}
/**
 * One command line -> { text, fixes: ["what changed"] }.
 * ctx: { cat: Catalog, inv: {id: n}, isName(word) -> bool, nick }.
 * Fixes: "@Get" / "craft" / "smeltt" -> the real command; "get 3 iron_ingot" -> "get iron_ingot 3";
 * item words -> registry ids ("iron_ingots", "철 곡괭이", "andesite_alloy" -> "create:andesite_alloy", lang keys).
 */
export function normalizeCommand(part, ctx = {}) {
  const fixes = [];
  const text = String(part || "").trim().replace(/^[@/]+/, "");
  if (!text) return { text, fixes };
  const words = text.split(/\s+/);
  let cmd = words[0].toLowerCase();
  let rest = words.slice(1);
  // v0.38.3: one block by position ("break_block 1880 54 1130", "mine look") = the hub's dig_block, not the mod's mine
  if (/^(break_block|mine_block|mine|dig|break|break_at|mine_at)$/.test(cmd) && (rest.some((w) => /^(look|looking|looked)$/i.test(w)) || (rest.length >= 3 && rest.slice(0, 3).every((w) => /^-?\d+$/.test(w))))) {
    fixes.push(`${words[0]} ${rest.join(" ")} -> dig_block`);
    return { text: `dig_block ${rest.filter((w) => /^-?\d+$/.test(w)).slice(0, 3).join(" ") || "look"}`.trim(), fixes };
  }
  if (!KNOWN_COMMANDS.has(cmd)) {
    const to = CMD_ALIAS[cmd] || nearestCommand(cmd);
    if (to) { fixes.push(`${words[0]} -> ${to}`); cmd = to; }
    else return { text, fixes };   // unknown: leave it to the mod (it reports back)
  }
  if (cmd === "follow" && !rest.length && ctx.nick) { rest = [ctx.nick]; fixes.push(`follow -> follow ${ctx.nick}`); }
  const cat = ctx.cat;
  const fixItem = (word) => {
    if (!cat || !word || /^-?\d+$/.test(word)) return "";
    if (!hasHangul(word) && cat.has(word)) return "";
    const r = cat.resolve(word, { inv: ctx.inv || {} });
    if (!r || !r.sure || r.id === word.toLowerCase().replace(/^minecraft:/, "")) return "";
    fixes.push(`${word} -> ${r.id} (${r.how})`);
    return r.id;
  };
  if (ITEM_CMDS.has(cmd) && rest.length) {
    if (rest.length >= 2 && /^\d+$/.test(rest[0]) && !/^\d+$/.test(rest[1])) { rest = [...rest.slice(1), rest[0]]; fixes.push("count after the item"); }
    const n = /^\d+$/.test(rest[rest.length - 1]) ? rest.pop() : null;
    if (rest.length) {
      const phrase = rest.join(" ");
      let fixed = fixItem(phrase);
      if (!fixed && rest.length > 1 && !hasHangul(phrase)) {
        const joined = rest.join("_").toLowerCase();
        fixed = cat?.has(joined) ? joined : fixItem(joined);
        if (fixed && fixed === joined) fixes.push(`"${phrase}" -> ${joined}`);
      }
      if (fixed) rest = [fixed];
    }
    if (n !== null) rest.push(n);
  } else if (LIST_CMDS.test(cmd) && rest.length) {
    // Korean words next to each other are one name ("철 곡괭이")
    const merged = [];
    for (const w of rest) { if (merged.length && hasHangul(w) && hasHangul(merged[merged.length - 1])) merged[merged.length - 1] += " " + w; else merged.push(w); }
    rest = merged.map((w) => {
      const mm = /^(.*?)([,.;]*)$/.exec(w);
      const core = mm[1], tail = mm[2];
      return LIST_KEEP.test(core) || ctx.isName?.(core) ? w : (fixItem(core) || core) + tail;
    });
  } else if (cmd === "scan" && rest.length) {
    const up = /[A-Z]/.test(rest[0]) && rest[0] === rest[0].toUpperCase();
    const fixed = fixItem(rest[0].toLowerCase());
    if (fixed) rest[0] = up && !fixed.includes(":") ? fixed.toUpperCase() : fixed;
  }
  const out = [cmd, ...rest].join(" ");
  return { text: out, fixes: out === text ? [] : fixes };
}

export function tidy(a) {
  const command = String(a?.command ?? "").trim();
  const out = { reason: String(a?.reason ?? ""), command: /^idle\b/i.test(command) ? "" : command, message: String(a?.message ?? "").trim() };
  if (a?.mood && typeof a.mood === "object") out.mood = a.mood;
  if (a?.steps !== undefined && a.steps !== null) out.steps = cleanSteps(a.steps);
  if (a?.routine && typeof a.routine === "object") out.routine = a.routine;
  if (/^(accept|later|counter|decline)$/.test(a?.decision)) out.decision = a.decision;
  if (Array.isArray(a?.promise)) out.promise = a.promise;
  if (a?.stuck) out.stuck = String(a.stuck).slice(0, 200);
  if (a?.vibe !== undefined && a.vibe !== null && typeof a.vibe !== "object") out.vibe = String(a.vibe).slice(0, 40);   // v0.28 (taken by the hub, never sent to the mod)
  if (a?.order && typeof a.order === "object") out.order = a.order;   // v0.40 standing order (taken by the hub)
  if (a?.facts && typeof a.facts === "object") out.facts = a.facts;   // v0.100.0 (taken by the hub)
  for (const k of ["project", "place", "prank", "bond"]) if (a?.[k] && (typeof a[k] === "object" || (k === "prank" && typeof a[k] === "string"))) out[k] = a[k];
  return out;
}
/** Same for a raw model reply (text). Left alone when it is not JSON. */
export function tidyText(text) {
  const j = extractJson(text);
  return j && typeof j === "object" && ("command" in j || "message" in j) ? JSON.stringify(tidy(j)) : text;
}

function parseJsonMaybe(text) {
  try { const v = JSON.parse(text); return v && typeof v === "object" ? v : null; } catch { return null; }
}
function deepParse(v) {   // the mod nests JSON inside strings
  if (typeof v === "string" && /^[\[{]/.test(v.trim())) { const p = parseJsonMaybe(v); return p ? deepParse(p) : v; }
  if (Array.isArray(v)) return v.map(deepParse);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepParse(x)]));
  return v;
}
/** One string field out of the mod's JSON, even when the mod cut the JSON off in the middle (it caps long messages). */
export function fieldOf(raw, key) {
  const m = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(String(raw || ""));
  if (!m) return "";
  try { return JSON.parse(`"${m[1]}"`); } catch { return m[1]; }
}

/** Short "what is going on in the game" text from the mod's worldStatus (for the hub's own characters too). */
export function summarizeWorld(world, agent) {
  if (!world || typeof world !== "object") return "";
  const out = [];
  const t = world.timeInfo || {};
  if (world.dimension) out.push(`dimension: ${world.dimension}`);
  if (t.isDay !== undefined) out.push(String(t.isDay) === "true" ? "daytime" : "night");
  const w = world.weather || {};
  if (String(w.isThundering) === "true") out.push("thunderstorm"); else if (String(w.isRaining) === "true") out.push("raining");
  if (world["nearby players"]) out.push(`players: ${[].concat(world["nearby players"]).join("; ")}`);
  if (world["nearby other npcs"]) out.push(`companions: ${[].concat(world["nearby other npcs"]).join("; ")}`);
  if (world["nearby hostiles"]) out.push(`hostiles: ${typeof world["nearby hostiles"] === "string" ? world["nearby hostiles"] : JSON.stringify(world["nearby hostiles"])}`);
  if (world["nearby blocks"] && typeof world["nearby blocks"] === "object") {
    const top = Object.entries(world["nearby blocks"]).filter(([k]) => !/^(stone|dirt|water|air|grass_block|deepslate|gravel|sand)$/.test(k)).sort((a, b) => Number(b[1]) - Number(a[1])).slice(0, 8).map(([k, n]) => `${k} x${n}`);
    if (top.length) out.push(`notable blocks nearby: ${top.join(", ")}`);
  }
  if (agent && typeof agent === "object") {
    const inv = agent.inventory || agent.items;
    if (agent.health !== undefined) out.push(`companion health: ${agent.health}`);
    if (inv) out.push(`companion inventory: ${(typeof inv === "string" ? inv : JSON.stringify(inv)).slice(0, 200)}`);
  }
  return out.join(" | ").slice(0, 900);
}

/** One companion's own status from the mod's agentStatus, as a short line. */
export function summarizeAgent(agent) {
  if (!agent || typeof agent !== "object") return "";
  const out = [];
  const pos = /\(?\s*(-?[\d.]+),\s*(-?[\d.]+),\s*(-?[\d.]+)/.exec(String(agent.position || ""));
  if (pos) out.push(`at x=${Math.round(pos[1])} y=${Math.round(pos[2])} z=${Math.round(pos[3])}`);
  const task = String(agent.taskStatus || "").replace(/\s+/g, " ").trim();
  out.push(`doing: ${IDLE_RE.test(task) ? "nothing (idle)" : task.slice(0, 120)}`);
  if (agent.health) out.push(`health ${String(agent.health).replace(/\.00/g, "")}`);
  if (agent.food && String(agent.isStarving) === "true") out.push("starving");
  const inv = agent.inventory && typeof agent.inventory === "object" ? Object.entries(agent.inventory).map(([k, n]) => `${k} x${n}`).join(", ") : String(agent.inventory || "");
  out.push(`inventory: ${inv ? inv.slice(0, 400) : "empty"}`);
  return out.join("; ");
}

/**
 * v0.32: a whole inventory as one line, valuable things first and plain blocks last (2026-11-27 01:20: Steve carried 6
 * sugar_cane but the 400-character status line had already been cut off after cobblestone, oak_log, coal … - it said
 * "fresh out").
 */
export const PLAIN_BLOCKS = new Set("cobblestone cobbled_deepslate deepslate dirt coarse_dirt gravel tuff diorite andesite granite calcite netherrack stone sand red_sand rotten_flesh wheat_seeds beetroot_seeds".split(" "));
export function inventoryLine(items, max = 900) {
  const rows = Object.entries(items || {}).filter(([, n]) => Number(n) > 0).map(([k, n]) => [String(k).replace(/^minecraft:/, ""), Number(n)]);
  if (!rows.length) return "empty";
  const plain = rows.filter(([k]) => PLAIN_BLOCKS.has(k)).sort((a, b) => b[1] - a[1]);
  const rest = rows.filter(([k]) => !PLAIN_BLOCKS.has(k));
  let out = rest.map(([k, n]) => `${k} x${n}`).join(", ");
  if (plain.length) out += `${out ? "; " : ""}plain blocks: ${plain.map(([k, n]) => `${k} ${n}`).join(", ")}`;
  return out.length > max ? out.slice(0, max - 1) + "…" : out;
}

const byNameLabel = (group, k) => group.find((c) => c.name.toLowerCase() === k)?.name || k;
const CHAT_CONTEXT = "Only actual chat is speech. Hub notes, job results, plans and memories are silent context. Never invent an intervening reply, reminder or criticism. If you spoke last and nobody answered, continue your own thought only for a new development or stay silent.";

export const REACTION_RULE = (user) => [
  `REACTION RULE - this is a group chat between friends, not a panel answering one by one:`,
  `- The FIRST one to speak answers ${user} (the question, the request, the news).`,
  `- Every LATER one reacts to what the ones before it just said - by name when it fits: agrees and adds ONE new detail, corrects or disagrees, jokes about it, asks that friend something, offers to do part of it, or answers ${user} from a clearly different angle. It hears them; it does not start from zero.`,
  `- Never a second or third version of the same answer, advice or fact, not even in other words. If someone already said it, the next one builds on it or reacts to it instead.`,
  `- Bad: A "Craft a furnace with 8 cobble." / B "You need a furnace, 8 cobblestone." / C "Just make a furnace."`,
  `  Good: A "Craft a furnace, 8 cobble." / B "Steve's right - I've got spare cobble, catch." / C "Alex sharing? Mark the date."`,
].join("\n");

// v0.28: the "vibe" the AI gives each companion: it picks the body's idle habits in the game script
export const VIBES = ["hyper", "playful", "curious", "calm", "proud", "bored", "shy", "sad", "sleepy", "grumpy"];
const VIBE_ALIAS = { excited: "hyper", energetic: "hyper", happy: "playful", cheerful: "playful", silly: "playful", joyful: "playful", interested: "curious", relaxed: "calm", chill: "calm", content: "calm", focused: "calm", smug: "proud", confident: "proud", tired: "sleepy", drowsy: "sleepy", nervous: "shy", embarrassed: "shy", anxious: "shy", down: "sad", upset: "sad", lonely: "sad", angry: "grumpy", annoyed: "grumpy", irritated: "grumpy", moody: "grumpy" };
export function vibeWord(v) {
  const w = String(v || "").toLowerCase().replace(/[^a-z]+/g, " ").trim().split(" ")[0] || "";
  return VIBES.includes(w) ? w : VIBE_ALIAS[w] || "";
}

export class ModBrain {
  constructor(engine, store) {
    this.engine = engine; this.store = store;
    try { this.res = new ResourceMap(store); } catch { this.res = null; }   // v0.38: the resource map
    this.gathers = new Map();     // v0.38: lowercase name -> a fetch the material planner started { item, block, x, z, dim, steps, forBlocks, want }
    this.playerLine = null;       // v0.32: { at, text } the player's latest chat line (player first)
    this.heardPlayer = new Map(); // v0.32: lowercase name -> when the mod last brought it a player line
    this.playerWaiters = new Set();
    this.incarnations = new Map();
    this.workFailures = new Map();
    this.workProgress = new Map();
    this.directTurns = new Map();
    this.farTurns = new Map();
    this.repairs = new Map();
    this.directLatest = new Map();
    this.typingTurns = new Map();
    this.lastReq = new Map();     // v0.32: lowercase name -> the mod's last request for it (messages, body), for the prefetch
    this.status = new Map();      // lowercase name -> { at, text, pos } : each companion's own latest status
    this.vibes = new Map();       // v0.28: lowercase name -> { vibe, at } (idle habits in the game script)
    this.singleWait = new Map();   // short, idempotent commands without a steps array
    this.jobs = new Map();        // lowercase name -> last command given (cleared by "stop")
    this.orders = new Map();      // v0.40: lowercase name -> standing order from the player { kind: follow|free|job, … }
    this.jobAt = new Map();       // lowercase name -> when that command was given (v0.22: loose followers)
    this.queue = new Map();       // lowercase name -> { command, at }: handed over when its current step ends (no model call)
    this.autoSteps = new Map();   // name -> how many turns in a row without the player speaking
    this.stats = { single: 0, grouped: 0, fromCache: 0, skippedAi: 0, side: 0, stopped: 0, hubActs: 0 };
    this.plans = [];              // recent group plans, oldest first: { at, key, promise, answers, all, servedBy:Set, done }
    this.held = [];               // player lines ending with the hold marker, waiting for the next line: { at, text }
    this.guards = new Map();      // lowercase name -> until: answers to the hub's own [hub] notes keep the running job (command "")
    this.tpAt = new Map();        // lowercase name -> last teleport (cooldown)
    this.arrivalUntil = new Map(); // pause idle choices briefly after joining the player
    this.smeltFix = new Map();    // lowercase name -> when the hub last put a "smelt first" in front of a failed craft
    this.fails = new Map();       // lowercase name -> failed steps the worker already tried to fix in a row
    this.steps = new Map();       // lowercase name -> { list, source: player|free|auto, at, fails, current }: commands the main model planned
    this.hands = new Map();       // v0.23: lowercase name -> { kind: store|take|flatten, id, at }: a game-script hand at work
    this.lastSource = new Map();  // lowercase name -> where its current job came from (player | free | auto)
    this.nearby = new Map();      // v0.26: lowercase name -> { block: count } around it (from the mod's worldStatus)
    this.invFull = new Map();     // v0.26: lowercase name -> { at, items: { id: n } } (the status line cuts long inventories)
    this.craftPrepAt = new Map(); // v0.26: "name|item" -> when mining / smelting was put in front of that craft
    this.worn = new Map();        // v0.29: lowercase name -> armor ids it wears (from the mod's status)
    this.tableAt = new Map();     // v0.29: "name|what" -> when the hub last stepped in for a crafting table / wood / materials
    this.catalogAsked = 0;
    this.along = new Along(this);  // v0.49.0: tag-along moments, follow ending, crouch signals
    this.designer = new Designer(this);   // v0.157.0: builds get a design step of their own
    this.site = new SiteAsk(this); // v0.49.0: houses wait for the player's spot (!구역)
    this.trip = new Trip(this);     // v0.172.0: who comes along to another dimension
    this.match = new Match(this);   // v0.61.0: battle royale / sumo run by the hub
    this.saidAt = new Map(); this.lastSaid = new Map();   // v0.61.4: companion -> when it last said a line (the greeting after a restart checks it)
    this.moments = new Moments(this); // v0.50.0: campfire, greeting, ping, show-off, contest, cheers, visits, care
  }

  /** v0.26: items, names and recipes of the game (written by the game script; built-in vanilla list without it). */
  catalog() {
    const dir = this.engine.instanceDir?.() || "";
    const cat = Catalog.forInstance(dir);
    if (!cat.loaded && dir && this.mc().itemCatalog !== false && Date.now() - this.catalogAsked > 10 * 60_000 && this.engine.stateRaw && Date.now() - (this.engine.stateRaw.at || 0) < 60_000) {
      this.catalogAsked = Date.now();
      try { this.engine.pushOp({ op: "catalog" }); } catch {}
    }
    return cat;
  }
  /**
   * v0.48.0: a "get <item>" under the pack's rules. null = nothing to change; { list: [commands] } = smith it (lower
   * tiers first); { drop: true } = cannot be made here (the companion was told why).
   */
  packCraft(name, word, n = 1) {
    const cat = this.catalog();
    if (!cat.loaded || !cat.recipes?.size) return null;
    const id = String(cat.resolve?.(word, { min: 0.8 })?.id || word).toLowerCase().replace(/^minecraft:/, "");
    if (cat.hasCraft(id) || !cat.smithingOf(id).length) {
      // a tool / armor piece with no recipe at all in this game: the mod would make it from its own vanilla book
      if (!cat.hasCraft(id) && !cat.smithingOf(id).length && /^(wooden|stone|iron|golden|diamond|netherite|chainmail|leather)_(pickaxe|axe|sword|shovel|hoe|helmet|chestplate|leggings|boots)$/.test(id) && (cat.recipes.get(id) || []).length === 0) {
        this.engine.log("hub", `${name}: "get ${id}" dropped (no recipe for it in this pack)`);
        this.engine.hubNote(name, `(pack rules) ${id} cannot be made in this pack (no recipe). Say so; maybe it can be bought in town.`, 0);
        return { drop: true };
      }
      return null;
    }
    const b = this.bodyOf(name);
    const inv = {};
    for (const src of [this.inventoryOf(name), b?.inv || {}]) for (const [k, v] of Object.entries(src || {})) { const key = String(k).toLowerCase().replace(/^minecraft:/, ""); inv[key] = Math.max(inv[key] || 0, Number(v) || 0); }
    const pinv = {};
    for (const [k, v] of Object.entries(this.engine.stateRaw?.inventory || {})) pinv[String(k).toLowerCase().replace(/^minecraft:/, "")] = Number(v) || 0;
    const short = (x) => String(x || "").replace(/^minecraft:/, "");
    const missingTpl = [];
    const plan = (item, depth) => {
      if (depth > 6) return null;
      if (depth > 0 && inv[item] > 0) return [];
      if (depth > 0 && cat.hasCraft(item)) return [`get ${item} 1`];
      const sm = cat.smithingOf(item)[0];
      if (!sm) return depth > 0 ? [`get ${item} 1`] : null;
      if (sm.template.length && !sm.template.some((t) => inv[short(t)] > 0)) missingTpl.push({ item, template: sm.template.map(short) });
      const base = sm.base.map(short);
      const pick = base.find((x) => inv[x] > 0) || base.find((x) => cat.hasCraft(x) || cat.smithingOf(x).length) || base[0];
      const before = pick && !(inv[pick] > 0) ? plan(pick, depth + 1) : [];
      if (before === null) return null;
      return [...before, `smith ${item} 1`];
    };
    const list = [];
    for (let k = 0; k < Math.min(4, Math.max(1, n)); k++) { const one = plan(id, 0); if (!one) break; list.push(...one); }
    if (!list.length) return null;
    const nick = this.engine.gameStatus?.playerName || this.mc().playerName || "the player";
    if (missingTpl.length) {
      const t = missingTpl[0], has = t.template.find((x) => pinv[x] > 0);
      this.engine.log("hub", `${name}: "get ${id}" is a smithing upgrade here; no ${t.template[0]} carried${has ? ` (${nick} has one)` : ""} -> told, not started`);
      this.engine.hubNote(name, `(pack rules) In this pack ${id} is not crafted at a crafting table: it is a smithing upgrade (\`smith ${t.item}\`: ${t.template.join(" / ")} + the tool one tier lower + the material). You carry no ${t.template[0]}. ${has ? `${nick} carries ${pinv[has]} - ask them to hand you one, then do it.` : "Upgrade templates and coins are not gathered: they are bought in town (the blacksmith) - say so honestly and ask."}`, 0);
      return { drop: true };
    }
    this.engine.log("hub", `${name}: "get ${id}" -> ${list.join("; ")} (pack rules: smithing upgrade, not a crafting-table recipe)`);
    this.stats.packSmith = (this.stats.packSmith || 0) + 1;
    return { list };
  }
  /** v0.26: fix the command words and item names of one command line (logged; switch: itemNames). */
  fixCommand(name, part) {
    if (this.mc().itemNames === false) return part;
    const nick = this.engine.gameStatus?.playerName || this.mc().playerName || "";
    let r;
    try { r = normalizeCommand(part, { cat: this.catalog(), inv: this.inventoryOf(name), isName: (w) => Boolean(this.resolve(w)), nick }); } catch { return part; }
    if (r.fixes.length) {
      this.stats.fixedCmds = (this.stats.fixedCmds || 0) + 1;
      this.engine.log("hub", `${name}: "${part}" -> "${r.text}" (${r.fixes.join(", ")})`);
    }
    return r.text;
  }
  /**
   * v0.26: mining / smelting the mod cannot do inside "get" (it only crafts and gathers; 2026-11-22: "Cannot finish
   * crafting Iron Sword: still need 2 iron_ingot and no reachable source" 30+ times). [] = nothing to add.
   * before = the commands already planned ahead of this one (they may bring the materials).
   */
  /** v0.29: does crafting this need a crafting table? */
  needsTable(item) {
    const base = String(item || "").toLowerCase().replace(/^minecraft:/, "");
    if (!base || NO_TABLE_RE.test(base)) return false;
    let rs = [];
    try { rs = this.catalog().recipesOf(base); } catch { rs = []; }
    const craft = rs.find((r) => /crafting/.test(r.type));
    if (craft) return craft.ins.reduce((n, x) => n + x[1], 0) > 4 || THREE_WIDE_RE.test(base);
    if (rs.length) return false;
    return CRAFTED_RE.test(base);
  }
  /** v0.29: a companion's body from the game state (fresh: at most 30 s old), or null. */
  bodyOf(name) {
    const st = this.engine.stateRaw;
    if (!st || Date.now() - (st.at || 0) > 30_000) return null;
    return (st.companions || []).find((c) => String(c.name).toLowerCase() === String(name).toLowerCase()) || null;
  }
  /**
   * v0.29: who near this companion carries what `pick(inv)` wants -> { from, item, n } or null. Friends first (within
   * 64 blocks), then the player (when borrowing from the player is allowed and `fromPlayer`).
   */
  lender(name, pick, fromPlayer = true, skip = "") {
    const st = this.engine.stateRaw, body = this.bodyOf(name);
    if (!st || !body) return null;
    const sk = [].concat(skip || []).map((x) => String(x).toLowerCase());
    for (const c of st.companions || []) {
      if (String(c.name).toLowerCase() === String(name).toLowerCase() || sk.includes(String(c.name).toLowerCase()) || c.dim !== body.dim || !c.inv || dist3(c, body) > 64) continue;
      const key = String(c.name).toLowerCase(), donor = this.present().find(x=>x.name.toLowerCase()===key);
      const role = donor && this.modeFor(donor);
      if (role==="free" || this.moments.social.paired(key)) continue;
      let stock = shortInv(c.inv);
      if (role==="friend") {
        const kept = this.jobItems()[key] || [];
        const project = this.store.life?.()?.projects?.[key];
        const reserved = [project?.text,...(project?.parts || []).filter(x=>!x.done).map(x=>x.text)].join(" ");
        if (/wood|lumber|plank|logs?|나무|목재|판자|원목/i.test(reserved)) continue;
        stock = Object.fromEntries(Object.entries(stock).filter(([id,n])=>/_(log|planks|stem)$/.test(id) && n>2 && !kept.includes(id)).map(([id,n])=>[id,n-2]));
      }
      const w = pick(stock);
      if (w) return { from: c.name, item: w[0], n: w[1] };
    }
    const pn = String(st.name || this.engine.gameStatus?.playerName || "player");
    if (fromPlayer && !sk.includes(pn.toLowerCase()) && this.mc().borrowFromPlayer !== false && st.inventory && (!st.dimension || st.dimension === body.dim) && dist3(st, body) <= 64) {
      const w = pick(shortInv(st.inventory));
      if (w && (CHEAP_RE.test(w[0]) || (this.engine.takeOk || 0) > Date.now())) return { from: pn, item: w[0], n: w[1] };
    }
    return null;
  }
  /**
   * v0.29 (2026-11-26: underground with no table and no wood, every craft sent the companion up to the surface for
   * logs and it got lost): before "get <item>" that needs a crafting table, for a companion with no table, no wood and
   * no table standing within 44 blocks: borrow one (or a log) from a friend or the player, else ask instead of leaving.
   * -> { borrow: { from, item, n } } | { ask, why } | null (nothing to do).
   */
  tableFix(name, item, before = "") {
    const mc = this.mc(), me = String(name).toLowerCase();
    if (mc.tableHelp === false || !this.needsTable(item)) return null;
    if (/crafting_table|planks|\blog\b|_log\b|borrow/.test(before)) return null;
    if (Date.now() - (this.tableAt.get(`${me}|table`) || 0) < 3 * 60_000) return null;
    const st = this.engine.stateRaw, body = this.bodyOf(name);
    if (!body || !body.inv) return null;
    const inv = shortInv(body.inv);
    if (inv.crafting_table > 0 || woodOf(inv).ok) return null;
    if ((st.tables || []).some((t) => dist3(t, body) <= 44)) return null;
    this.tableAt.set(`${me}|table`, Date.now());
    const pick = (i) => (i.crafting_table > 0 ? ["crafting_table", 1] : woodOf(i).logs > 0 ? ["log", 1] : woodOf(i).planks >= 4 ? ["planks", 4] : null);
    const lend = this.lender(name, pick);
    if (lend) return { borrow: lend };
    const user = this.store.config.userName || "the player";
    const under = body.sky === false && Number(body.y) < 50;
    return {
      why: "no crafting table, no wood, none placed near, nobody near has one",
      ask: `(no crafting table) You cannot craft ${String(item).replace(/^minecraft:/, "")} right now: you carry no crafting table and no wood, no table stands near you, and nobody near you has one or a log.${under ? " There are no trees down here - do not go off to the surface for logs (you would leave the group)." : ""} Ask ${user} or a friend for a crafting table or a log (or to put a table down near you), in one short line; command "".`,
    };
  }
  /** v0.29: logs underground: borrow from a friend or the player, else ask (no trip to the surface). Same shape as tableFix. */
  woodFix(name, n, before = "") {
    const mc = this.mc(), me = String(name).toLowerCase();
    if (mc.tableHelp === false || /borrow/.test(before)) return null;
    const body = this.bodyOf(name);
    if (!body || body.sky !== false || Number(body.y) >= 50) return null;
    if (Date.now() - (this.tableAt.get(`${me}|wood`) || 0) < 3 * 60_000) return null;
    this.tableAt.set(`${me}|wood`, Date.now());
    const want = Math.max(1, Math.min(16, Number(n) || 1));
    const lend = this.lender(name, (i) => (woodOf(i).logs > 0 ? ["log", Math.min(want, woodOf(i).logs)] : null));
    if (lend) return { borrow: lend };
    const user = this.store.config.userName || "the player";
    return { why: "logs wanted deep underground, nobody near has any", ask: `(no wood) You wanted logs, but you are deep underground: there are no trees here and going up to the surface would take you away from the group. Ask ${user} or a friend for a few logs (or planks / a crafting table) in one short line instead; command "".` };
  }
  /**
   * v0.29: "get <item> <n>" without enough of a material it cannot simply collect (2026-11-26: Steve said "nine diamonds"
   * and asked for leggings with two; "no further progress toward the craft"). -> { ask, why } | null.
   */
  shortFix(name, item, n) {
    const mc = this.mc(), me = String(name).toLowerCase();
    if (mc.tableHelp === false) return null;
    const body = this.bodyOf(name);
    if (!body || !body.inv) return null;
    const inv = shortInv(body.inv);
    let plan = null;
    try { plan = this.catalog().craftPlan(item, n, inv); } catch { plan = null; }
    const hard = (plan?.missing || []).filter(([it]) => HARD_MATS.has(String(it).replace(/^minecraft:/, "")) && !SMELT_FROM[String(it)]);
    if (!hard.length) return null;
    const key = `${me}|short|${item}`;
    if (Date.now() - (this.tableAt.get(key) || 0) < 3 * 60_000) return null;
    this.tableAt.set(key, Date.now());
    const st = this.engine.stateRaw, user = this.store.config.userName || "the player";
    const who = (it) => {
      const out = [];
      for (const c of st.companions || []) if (String(c.name).toLowerCase() !== me && shortInv(c.inv)[it] > 0) out.push(`${c.name} ${shortInv(c.inv)[it]}`);
      if (shortInv(st.inventory)[it] > 0) out.push(`${user} ${shortInv(st.inventory)[it]}`);
      return out.length ? ` (${out.join(", ")} carr${out.length > 1 ? "y" : "ies"} some)` : " (nobody near carries any)";
    };
    const need = hard.map(([it, k]) => `${k} more ${it}${who(it)}`).join("; ");
    return { why: `missing ${hard.map(([it, k]) => `${k} ${it}`).join(", ")}`, ask: `(not enough) You cannot craft ${String(item).replace(/^minecraft:/, "")} ${n > 1 ? `x${n} ` : ""}yet: you carry ${hard.map(([it]) => `${inv[it] || 0} ${it}`).join(", ")} and need ${need}. Ask someone who has them to hand them over, or get more first - and say so honestly in one short line (do not claim you are making it).` };
  }
  craftPrep(name, item, count, before = "") {
    const me = String(name).toLowerCase();
    if (this.mc().craftPrep === false) return [];
    const st = this.status.get(me);
    if (!st || Date.now() - st.at > 10 * 60_000) return [];   // without a recent inventory the hub would only guess
    const key = `${me}|${String(item).toLowerCase()}`;
    if (Date.now() - (this.craftPrepAt.get(key) || 0) < 4 * 60_000) return [];
    let prep = [];
    try { prep = this.catalog().prepFor(item, count, this.inventoryOf(name), this.nearby.get(me) || null); } catch { prep = []; }
    // something earlier in the chain already mines / smelts it
    prep = prep.filter((c) => !new RegExp(`\\b${c.split(" ")[1].replace(/^deepslate_/, "")}\\b`).test(before));
    if (prep.length) this.craftPrepAt.set(key, Date.now());
    return prep;
  }
  /**
   * v0.27: machine_make <item> [n] / machine_put [x y z] <item> [n] … / machine_take [x y z] [<item> [n]].
   * Returns { op } for the game script, { replace: "command" } (get the inputs first / no machine recipe -> plain get), or {}.
   */
  machineCommand(name, kind, rest, parts, i, later) {
    const me = String(name).toLowerCase();
    const cat = this.catalog(), inv = this.inventoryOf(name);
    let at = null;
    const nums = /^(-?\d+)\s+(-?\d+)\s+(-?\d+)\b\s*(.*)$/.exec(String(rest || "").trim());
    if (nums) { at = { x: Number(nums[1]), y: Number(nums[2]), z: Number(nums[3]) }; rest = nums[4]; }
    const words = String(rest || "").trim().split(/[\s,]+/).filter(Boolean);
    if (kind === "machine_make") {
      const item = (words[0] || "").toLowerCase().replace(/^minecraft:/, "");
      const n = Math.max(1, Math.min(256, Number(words[1]) || 1));
      if (!item) return {};
      const plan = cat.machinePlan(item, n, inv);
      if (!plan) { const g = `get ${item} ${n}`; this.engine.log("hub", `${name}: no machine recipe known for ${item} -> "${g}"`); return { replace: g }; }
      const key = `${me}|machine|${plan.want}`;
      if (plan.missing.length && Date.now() - (this.craftPrepAt.get(key) || 0) > 4 * 60_000) {
        this.craftPrepAt.set(key, Date.now());
        const prep = plan.missing.map(([it, k]) => (this.storageHas(it) ? `take ${it} ${k}` : `get ${it} ${k}`));
        this.engine.log("hub", `${name}: machine_make ${plan.want} needs its inputs first -> ${prep.join("; ")}`);
        later([...prep.slice(1), parts[i], ...parts.slice(i + 1)]);
        parts.length = i + 1;
        return { replace: prep[0] };
      }
      return { op: { op: "machine", name, mode: "run", items: plan.inputs, want: plan.want, n: plan.n, wait: Math.max(10, Math.min(300, Number(this.mc().machineWaitSec) || 90)), match: plan.match, ...(at || {}) } };
    }
    const items = [];
    for (const w of words) {
      if (/^\d+$/.test(w)) { if (items.length && !items[items.length - 1][1]) items[items.length - 1][1] = Number(w); continue; }
      items.push([w.toLowerCase().replace(/^minecraft:/, ""), 0]);
    }
    if (kind === "machine_put") return items.length ? { op: { op: "machine", name, mode: "put", items: items.map(([a, b]) => [a, b || 64]), ...(at || {}) } } : {};
    return { op: { op: "machine", name, mode: "take", want: items[0]?.[0] || "", n: items[0]?.[1] || 64, ...(at || {}) } };
  }
  /** v0.50.2: "salmonberry 10 pumpkin" -> [[id, n]] (no number = all of it). */
  listItems(rest) {
    const out = [];
    for (const w of String(rest || "").trim().split(/[\s,]+/).filter(Boolean)) {
      if (/^\d+$/.test(w)) { if (out.length && out.at(-1)[1] === 9999) out.at(-1)[1] = Number(w); continue; }
      if (/^(x|and|그리고|랑)$/i.test(w)) continue;
      out.push([w.toLowerCase().replace(/^minecraft:/, ""), 9999]);
    }
    return out;
  }
  /** v0.50.2: what a companion may sell of its own (no tools, weapons, armor, torches, blocks, seeds; food above 8 kept). */
  /** v0.58.0: ids the player gave this companion in the last 6 hours (kept: not sold, not put away with "all"). */
  giftIds(name) {
    const m = this.gifts?.get(String(name).toLowerCase());
    const now = m ? [...m.entries()].filter(([, at]) => Date.now() - at < 6 * 3_600_000).map(([k]) => k) : [];
    return [...new Set([...Object.keys(this.piecesOf(name)), ...now])];   // v0.169.0: furniture for good, not for 6 hours
  }
  piecesOf(name, make = false) {
    const life = this.store.life?.() || {}, me = String(name || "").toLowerCase();
    if (!make) return life.pieces?.[me] || {};
    return ((life.pieces ||= {})[me] ||= {});
  }
  piecesSave() { try { this.store.saveLife?.(); } catch {} }
  /** One piece found its place (or n went into a chest). */
  pieceGone(name, id, n = 1) {
    const all = this.piecesOf(name), k = String(id).replace(/^minecraft:/, ""), p = all[k];
    if (!p) return;
    p.n -= n; p.done = (p.done || 0) + n; p.tries = 0;
    if (p.n <= 0) delete all[k]; else p.next = Date.now() + 20_000;
    this.piecesSave();
  }
  pieceGift(name, got) {
    const list = Object.entries(got).map(([k, n]) => [String(k).replace(/^minecraft:/, ""), Number(n) || 0]).filter(([k, n]) => n > 0 && n <= PIECE_MAX && isPiece(k));
    if (!list.length) return "";
    const all = this.piecesOf(name, true), now = Date.now();
    for (const [k, n] of list) all[k] = { n: (all[k]?.n || 0) + n, at: now, where: "in", next: now + 180_000 };
    this.piecesSave();
    const what = list.map(([k]) => k).join(", "), home = this.roomOf(name, this.bodyOf(name)), ready = this.engine.setOutReady?.() && this.mc().allowBuild !== false;
    return ` ${what}: furniture for you to keep. ${home && ready ? `Decide yourself where it goes: \`furnish ${list[0][0]}\` = in your house (${home.name}), \`furnish ${list[0][0]} outside\` = beside your door, \`store ${list[0][0]}\` = into a chest. If you do nothing, you set it out yourself the next time you are free at home.`
      : home ? `\`store ${list[0][0]}\` puts it into a chest.` : `You have no finished house here yet: keep it for the day you do, or \`store ${list[0][0]}\` = into a chest.`} Never throw it away or sell it.`;
  }
  /** The chest a piece may go into: its own first, then one of the base that is nobody's; near its home or itself. */
  pieceChest(name, body, pl) {
    const me = String(name).toLowerCase(), at = pl || body, near = (c) => (!c.dim || !body?.dim || c.dim === body.dim) && Math.min(Math.hypot(c.x - at.x, c.z - at.z), Math.hypot(c.x - body.x, c.z - body.z)) < 48;
    const all = Object.values(this.store.life().chests || {}).filter((c) => near(c) && Math.abs(c.y-body.y)<=8 && c.free!==0 && (!c.owner || String(c.owner).toLowerCase() === me));
    return all.sort((a, b) => (b.owner ? 1 : 0) - (a.owner ? 1 : 0) || Math.hypot(a.x - body.x, a.z - body.z) - Math.hypot(b.x - body.x, b.z - body.z))[0] || null;
  }
  /** The next move for one piece. Returns "" (nothing to do now) or what was sent. walk(line) = how it gets there. */
  pieceStep(name, k, body, pl, walk) {
    const all = this.piecesOf(name), p = all[k], now = Date.now(), me = String(name).toLowerCase();
    if (!p || !body) return "";
    const b = pl && roomBox(pl), door = Array.isArray(pl?.house?.door) ? pl.house.door : null;
    const go = (x, z, far) => {   // one walk; when it did not get there within a minute the next place is tried
      if (!far) return "";
      if (p.walk && p.walk.where === p.where && now - p.walk.at > 60_000) { delete p.walk; return "stuck"; }
      if (p.walk?.where === p.where) return "walking";
      p.walk = { where: p.where, at: now }; walk(`goto ${x} ${z}`); return "walk";
    };
    for (let i = 0; i < 4; i++) {
      if ((p.where === "in" || p.where === "out") && (!pl || !this.engine.setOutReady?.() || this.mc().allowBuild === false)) p.where = "chest";
      if (p.where === "in" || p.where === "out") {
        let r = "";
        if (p.where === "in") r = go(pl.x, pl.z, !(body.x > b.x0 + 1 && body.x < b.x1 && body.z > b.z0 + 1 && body.z < b.z1 && Math.abs(body.y - pl.house.y - 1) < 2));
        else if (!door) r = "stuck";
        else {
          const dx = door[0] <= b.x0 ? -1 : door[0] >= b.x1 ? 1 : 0, dz = dx ? 0 : door[2] <= b.z0 ? -1 : 1;
          r = go(door[0] + dx * 3, door[2] + dz * 3, Math.hypot(body.x - door[0] - dx * 3 - 0.5, body.z - door[2] - dz * 3 - 0.5) > 4);
        }
        if (r === "stuck") { p.where = p.where === "in" ? "out" : "chest"; continue; }
        if (r) return r;
        delete p.walk;
        const id = this.engine.pushOp({ op: "setOut", name, owner: pl.owner, item: k, where: p.where, dim: pl.dim, box: [b.x0, b.y0, b.z0, b.x1, b.y1, b.z1], door: door || 0 });
        if (!id) return "";
        p.next = now + 60_000; (this.pieceSent ||= new Map()).set(me, { id: Number(id), k, at: now });
        return "sent";
      }
      if (p.where === "chest") {
        const c = this.mc().chestHand === false || (p.tries || 0) >= 2 ? null : this.pieceChest(name, body, pl);
        if (!c) { p.where = "keep"; continue; }
        const id = this.engine.pushOp({ op: "store", name, items: [[k, p.n]], x: c.x, y: c.y, z: c.z });
        if (!id) return "";
        p.tries = (p.tries || 0) + 1; p.next = now + 3 * 60_000;
        this.hands.set(me, { kind: "store", id, at: now, dest: `${c.x} ${c.y} ${c.z}`, dim: body.dim });
        return "store";
      }
      // nowhere to put it: it stays in the pockets, safe; tried again in an hour (a bigger house, a new chest)
      p.where = "in"; p.tries = 0; p.next = now + 3_600_000; delete p.walk; this.piecesSave();
      if (p.told !== (pl?.name || "-")) {
        p.told = pl?.name || "-";
        this.engine.log("hub", `${name}: no place for ${k} yet, it keeps it`);
        if (pl) this.engine.hubNote(name, `(room) There is no free place for ${k} in or beside ${pl.name}, and no chest of yours near. You keep it with you. If it fits the talk, ask ${this.engine.gameStatus?.playerName || "the player"} in one short line where it should go.`, 0);
      }
      return "";
    }
    return "";
  }
  /** The game script's answer about one piece. */
  pieceResult(ev) {
    const me = String(ev.name).toLowerCase(), k = String(ev.item || "").replace(/^minecraft:/, ""), p = this.piecesOf(me)[k], sent = this.pieceSent?.get(me);
    if (sent && Number(sent.id) !== Number(ev.op)) return;
    this.pieceSent?.delete(me);
    const at = Number.isFinite(ev.x) ? ` at x=${ev.x} y=${ev.y} z=${ev.z}` : "";
    if (ev.ok) {
      this.engine.add({ kind: "event", type: "note", text: `${ev.name}: ${ev.where === "out" ? "집 앞에" : "집 안에"} 놓음 · ${k}` });
      this.engine.log("hub", `${ev.name}: set out ${k} ${ev.where}${at}`);
      this.engine.hubNote(ev.name, `(room) You set ${k} down ${ev.where === "out" ? "beside the door of your house" : "in your house"}${at}. Nothing more to do for it.`, 60_000);
      if (p) p.told = undefined;
      this.pieceGone(ev.name, k);
      return;
    }
    this.engine.log("hub", `${ev.name}: ${k} not set out (${ev.where}): ${ev.reason}`);
    if (!p) return;
    if (ev.reason === "not carrying it") { p.next = Date.now() + 30 * 60_000; return; }
    if (/^(busy|far|outside|companion not found|not its house)$/.test(ev.reason)) { p.next = Date.now() + 60_000; p.miss = (p.miss || 0) + 1; if (p.miss < 4) return; }
    p.miss = 0; p.next = Date.now() + 5000;
    p.where = p.where === "in" && ev.reason !== "not a block" && ev.reason !== "error" && ev.reason !== "not possible here" ? "out" : "chest";
    this.piecesSave();
  }
  /** A piece it carries and that still waits for its place, or "". */
  pieceDue(name, inv, now = Date.now()) {
    const all = this.piecesOf(name);
    return Object.keys(all).find((k) => (Number(inv?.[k]) || 0) > 0 && now >= (all[k].next || 0)) || "";
  }
  shipAllItems(name, inv = this.inventoryOf(name)) {
    const sell = this.bodyOf?.(name)?.sell || null;   // v0.59.1: the pack's price table: only what the bin takes
    const gifts = new Set(this.giftIds(name));
    const out = [];
    for (const [id, n] of Object.entries(inv || {})) {
      if (!(Number(n) > 0) || shippingKeep.test(id) || gifts.has(String(id).replace(/^minecraft:/, ""))) continue;
      if (sell && !(Number(sell[id] ?? sell[String(id).replace(/^minecraft:/, "")]) > 0)) continue;
      const k = shippingFood.test(id) ? Number(n) - 8 : Number(n);
      if (k > 0) out.push([id, k]);
    }
    return out.slice(0, 20);
  }
  /** v0.27: does a chest near the player hold this item (from the game script's state)? */
  // Only request ingredients seen in storage. The normal take operation still checks ownership and range.
  craftSupply(name, inv, color, planks, acceptWood) {
    const st = this.engine.stateRaw, me = name.toLowerCase();
    if (this.mc().chestHand === false || !st?.at || Date.now() - st.at > 30_000) return null;
    const have = id => Number(inv[id] ?? inv["minecraft:" + id]) || 0;
    const available = {};
    const body=this.bodyOf(name), sources=[...(st.storage||[])];
    // The nearby report only lists the player's six closest chests. Include
    // recently scanned ordinary base chests near the worker, even if unsigned.
    if (body && !this.engine.worldAsk && this.mc().baseChests!==false) {
      for (const c of Object.values(this.store.life?.()?.chests || {})) {
        if (c.owner || c.dim!==body.dim || !c.at || Date.now()-c.at>90000 ||
            Math.hypot(body.x-c.x,body.y-c.y,body.z-c.z)>32 ||
            /개인|보호|잠금|금지|전용|private|protected|personal/i.test([c.label,c.sign].join(" "))) continue;
        sources.push(c);
      }
    }
    for (const chest of sources) for (const [id, n] of Object.entries(chest.items || {})) {
      const k = id.replace(/^minecraft:/,"");
      available[k] = Math.max(available[k] || 0, Number(n) || 0);
    }
    const items = [];
    if (color && have(color + "_wool") < 3) {
      const c = [color, ...BED_COLORS].find(c => have(c + "_wool") + (available[c + "_wool"] || 0) >= 3);
      if (!c) return null;
      if (have(c + "_wool") < 3) items.push([c + "_wool", 3 - have(c + "_wool")]);
    }
    const w = woodOf(acceptWood ? Object.fromEntries(Object.entries(inv).filter(([id])=>acceptWood(id))) : inv);
    let left = planks - w.planks - 4*w.logs;
    for (const [id,n] of Object.entries(available)) {
      if (left <= 0) break;
      if (acceptWood && !acceptWood(id)) continue;
      const unit = /_planks$/.test(id) ? 1 : /_(log|stem|wood|hyphae)$/.test(id) && !/fire_log$/.test(id) ? 4 : 0;
      if (!unit || n < 1) continue;
      const need = Math.min(n, Math.ceil(left/unit));
      items.push([id, need]);
      left -= need*unit;
    }
    if (!items.length || this.dupOp("supplies|" + me + "|" + JSON.stringify(items), 45_000)) return null;
    const id = this.engine.pushOp({ op:"take", name, items });
    if (!id) return null;
    this.hands.set(me, {kind:"take", id, at:Date.now()});
    return id;
  }
  storageHas(item) {
    const st = this.engine.stateRaw;
    const k = String(item).toLowerCase().replace(/^minecraft:/, "");
    return Boolean(st && Array.isArray(st.storage) && Date.now() - (st.at || 0) < 120_000 && st.storage.some((c) => Number(c.items?.[k]) > 0));
  }
  /** v0.35: "; wearing …; holding …; spare (not worn, outgrown) …" from the game script (2026-11-27: Alex wore a diamond
   * chestplate but said "it's only iron" - the old iron one was in its pockets and nothing said what it wore). */
  gearText(b) {
    if (!b) return "";
    const out = [];
    if (Array.isArray(b.armor)) out.push(`wearing: ${b.armor.length ? b.armor.join(", ") : "no armor"}`);
    if (b.hand) out.push(`holding: ${b.hand}`);
    if (Array.isArray(b.outgrown) && b.outgrown.length) out.push(`old gear in the pockets (not worn, worse than what it has): ${b.outgrown.join(", ")}`);
    if (b.pack && typeof b.pack === "object") {
      const ent = Object.entries(b.pack.items || {}).sort((x, y) => y[1] - x[1]);
      const list = ent.slice(0, 40).map(([k, n]) => `${String(k).replace(/^minecraft:/, "")} ${n}`).join(", ");
      out.push(`backpack on its back (${b.pack.used}/${b.pack.slots} slots; NOT in the inventory list): ${list || "empty"}${ent.length > 40 ? ` … +${ent.length - 40} more kinds` : ""}`);
    }
    // v0.59.1: what of it sells in the shipping bin (base price each) - the pack's price table
    if (b.sell && typeof b.sell === "object") {
      const all = { ...(b.inv || {}), ...(b.pack?.items || {}) };
      const yes = Object.keys(all).filter((k) => Number(b.sell[k]) > 0).sort((x, y) => b.sell[y] - b.sell[x]);
      const no = Object.keys(all).filter((k) => b.sell[k] === 0);
      if (yes.length || no.length) out.push(`shipping bin: sells ${yes.length ? yes.slice(0, 20).map((k) => `${String(k).replace(/^minecraft:/, "")} ${b.sell[k]}`).join(", ") : "nothing you carry"} (base price each); the bin refuses ${no.length ? no.slice(0, 12).map((k) => String(k).replace(/^minecraft:/, "")).join(", ") : "nothing"}`);
    }
    // v0.53.0: skill books it has read
    if (Array.isArray(b.skills) && b.skills.length) out.push(`skill books read: ${skillsText(b.skills)}`);
    return out.length ? `; ${out.join("; ")}` : "";
  }
  /** v0.34: an item word of a block command ("oak_planks", "참나무 판자", "planks") -> id or group; "" when unknown. */
  blockWord(name, word) {
    const w = String(word || "").trim().toLowerCase().replace(/^minecraft:/, "");
    if (!w) return "";
    if (/^(planks|log|stone|dirt|glass|any)$/.test(w)) return w;
    const r = this.catalog()?.resolve(w, { inv: this.inventoryOf(name) });
    return r && r.score >= 0.6 ? String(r.id).replace(/^minecraft:/, "") : /^[a-z0-9_:]+$/.test(w) ? w : "";
  }
  /** v0.34: the area words of a block command: "area" (marked with !구역), six numbers, "around N", "look". */
  blockArea(rest) {
    const t = String(rest || "");
    const nums = (t.match(/-?\d+/g) || []).map(Number);
    const marked = this.engine.area?.();
    if (/\b(area|marked|region|zone)\b|구역/i.test(t) && !marked && this.engine.marks?.[1] && !this.engine.marks?.[2]) return { error: "Only ONE corner is marked so far. Ask the player to look at the opposite corner and type !구역 once more (it reaches 96 blocks)." };
    if (/\b(area|marked|region|zone)\b|구역/i.test(t)) return marked ? { box: marked.box, marked: true } : { error: "No area is marked. Ask the player to mark two corners with the chat command !구역 (look at a block, type it twice), or work around them." };
    if (nums.length >= 6) return { box: nums.slice(0, 6), marked: false };
    const ar = /\b(?:around|here|r|radius)\s*(\d+)/i.exec(t);
    if (/\b(look|looking|this|that)\b/i.test(t)) return { look: true };
    return { around: ar ? Number(ar[1]) : null };
  }
  blocksOp(name, cmd, rest) {
    const me = String(name).toLowerCase(), t = String(rest || "");
    if (cmd === "dig_block") return { op: this.digOneOp(name, t) };
    const mode = cmd === "fill_holes" ? "fill" : cmd === "clear_area" ? "clear" : "replace";
    const area = this.blockArea(t);
    if (area.error) return area;
    const fromPlayer = this.lastSource.get(me) === "player";
    const op = { op: "blocks", name, mode };
    if (area.box) op.box = area.box; else if (area.look) op.look = true; else op.around = Math.max(1, Math.min(20, area.around || 4));
    { const said0 = [this.playerLine, this.heardText].filter((x) => x && Date.now() - x.at < 180_000).map((x) => x.text).join(" ");
      if (op.around && mode === "clear" && fromPlayer && /싹|전부|몽땅|모두|다\s*(밀|치워|정리|베)|넓게|크게|넓은|큰\s*땅|싹다|wide|whole|all of it|everything|big area/i.test(said0)) op.around = Math.max(op.around, 16); }
    if (mode === "clear" && area.look) return { op: this.digOneOp(name, "") };   // v0.38.3: "clear_area look" = that one block, not a 17-block cube
    if (mode === "fill") {
      const w = /\b(?:with|using)\s+(\S+)/i.exec(t);
      if (w) op.to = this.blockWord(name, w[1]);
      const said = [this.playerLine, this.heardText].filter((x) => x && Date.now() - x.at < 180_000).map((x) => x.text).join(" ");
      if ((area.marked && this.mc().fillAreaWater !== false) || /\bwater\b|(강|물|연못|호수|바다|개울)\s*(도|까지|이랑|포함)/i.test(`${t} ${said}`)) op.water = true;
      const dp = /\bdepth\s+(\d+)/i.exec(t); if (dp) op.depth = Number(dp[1]);
    } else if (mode === "clear") {
      const h = /\b(?:up|height|h)\s*(\d+)/i.exec(t); if (h) op.h = Number(h[1]);
      if (area.marked && !/\bdown\s+\d+/i.test(t)) op.level = true;
      const dn = /\bdown\s+(\d+)/i.exec(t);
      if (dn && op.box) { const b = op.box.slice(); const lo = Math.min(b[1], b[4]); b[1] = lo - Number(dn[1]); b[4] = Math.max(b[1], Math.min(Number(b[4]), lo - 1)); op.box = b; }
      // v0.35.1: the player's own words count too ("구역 싹 치워": the model often writes just clear_area area)
      const said = [this.playerLine, this.heardText].filter((x) => x && Date.now() - x.at < 180_000).map((x) => x.text).join(" ");
      // "all" = also take what someone built (doors, planks, fences …) - only when that is said outright; "싹 밀어" is about
      // the ground (v0.35.1). Inside a protected place the game script takes wild ground only, whatever this says.
      const ALL_RE = /\b(all|everything)\b|(지은|만든|세운|놓은)\s*(것|거|블록|블럭)?\s*(도|까지)|건물(도|까지)|집(도|까지)|(다|전부|몽땅)\s*(부숴|부수|철거)/i;
      if (/\b(all|everything)\b/i.test(t) || ALL_RE.test(said)) op.all = fromPlayer;
      // v0.50.2: asked by the player = their call, also inside a protected place (12-08 16:17: the base was set right
      // there a second earlier and its circle kept 298 of 313 blocks); the game script still keeps what was built
      op.force = fromPlayer;
    } else {
      const words = t.replace(/-?\d+/g, " ").replace(/\b(area|marked|region|zone|look|looking|this|that|wall|the|with|to|into|around|here|r|radius)\b|구역/gi, " ").split(/\s+/).filter(Boolean);
      const fi = words.findIndex((x) => /^from$/i.test(x));
      const toWord = fi === 0 ? words[2] : words[0];
      const fromWord = fi >= 0 ? words[fi + 1] : "";
      op.to = this.blockWord(name, toWord);
      if (!op.to) return { error: `Replace with what? Say the block (e.g. \`replace_blocks oak_planks area\`).` };
      if (fromWord) op.from = [this.blockWord(name, fromWord)].filter(Boolean).map((x) => (/^(planks|log|stone|dirt|glass|any)$/.test(x) ? x : `=${x}`));
      if (!op.box && !op.look && !area.around) op.look = true;          // "the wall I look at"
      op.force = fromPlayer;
    }
    return { op };
  }
  /** v0.38.3: one block - x y z, or the one the player looked at when they spoke (else where they look when it starts). */
  digOneOp(name, rest) {
    const nums = (String(rest || "").match(/-?\d+/g) || []).map(Number);
    const op = { op: "blocks", name, mode: "clear", one: true, look: true };
    if (nums.length >= 3) op.at = nums.slice(0, 3);
    else {
      const ls = this.lookSaid;
      if (ls && Date.now() - ls.at < 180_000 && Array.isArray(ls.pos)) op.at = ls.pos.slice(0, 3).map(Number);
    }
    return op;
  }
  /** v0.38.3: the block the player looks at right now (game state), [x, y, z, id] or null. */
  lookNow() {
    const st = this.engine.stateRaw;
    if (!st || !Array.isArray(st.lookAt) || st.lookAt.length < 3) return null;
    if (this.engine.sensesAt && Date.now() - this.engine.sensesAt > 20_000) return null;
    return st.lookAt;
  }
  /** v0.34 / v0.49.0: the materials and switches of a build_box line ("wall spruce_planks roof stone no_windows"). */
  boxOpts(name, rest) {
    const t = String(rest || "");
    const word = (k) => { const mm = new RegExp(`\\b${k}\\s+(\\S+)`, "i").exec(t); return mm ? this.blockWord(name, mm[1]) : ""; };
    const lone = t.replace(/-?\d+/g, " ").split(/\s+/).filter((x) => x && !/^(x|by|area|marked|wall|roof|floor|frame|no_roof|no_floor|no_door|no_windows|flat|high|tall|blocks?)$/i.test(x))[0];
    const opts = { wall: word("wall") || (lone && !/^(wall|roof|floor|frame)$/i.test(lone) ? this.blockWord(name, lone) : ""), roof: word("roof"), floor: word("floor"), frame: word("frame") };
    if (/no_roof|without (a )?roof|지붕\s*없/i.test(t)) opts.roof = "none";
    if (/no_floor|without (a )?floor|바닥\s*없/i.test(t)) opts.floor = false;
    if (/no_door/i.test(t)) opts.door = false;
    if (/no_windows?/i.test(t)) opts.windows = false;
    for (const k of Object.keys(opts)) if (opts[k] === "") delete opts[k];
    return opts;
  }
  /** v0.34: "build_box 9 7 4 [wall <item>] [roof <item>] [floor <item>] [no_roof] [no_floor] [no_door] [no_windows] [area]" */
  /** v0.134.0: the player's world was made in creative: the hub's builders need no blocks there (the game script checks it again). */
  creative() {
    const st = this.engine.stateRaw;
    return st?.creative === true && Date.now() - (st.at || 0) < 60_000;
  }
  /** v0.134.0: a world the hub does not know yet (no save chosen): the places it remembers are of another world. */
  newWorldLine() {
    if (this.engine.worldAsk) return "- This is a NEW world. Every place, house, chest, base and project you remember is in ANOTHER world and does not exist here: never walk to one. Work with what is around you.";
    // v0.139.0: the save was played in another world before: its notes still tell of places there
    return this.store.otherSpots?.().length ? "- You played in ANOTHER Minecraft world before this one. Houses, chests, bases and coordinates in your memories may be from there and do not exist here. Only the places listed as known places and what you see around you are in this world." : "";
  }
  /** v0.134.0: a walk to a remembered place of the other world. */
  otherWorldWalk(part) {
    const others = this.store.otherSpots?.() || [];
    const m = (this.engine.worldAsk || others.length) && /^@?goto\s+(-?\d+)(?:\s+(-?\d+))?\s+(-?\d+)\s*$/i.exec(String(part || ""));
    if (!m) return null;
    const x = Number(m[1]), y = m[2] === undefined ? null : Number(m[2]), z = Number(m[3]);
    const near = (p) => Number.isFinite(p.x) && Math.hypot(p.x - x, p.z - z) <= 10 && (y === null || !Number.isFinite(p.y) || Math.abs(p.y - y) <= 10);
    // v0.139.0: the places in use are this world's own; ground seen in this world is no memory of the other one
    if ((this.store.life().places || []).some(near)) return null;
    if (!this.engine.worldAsk && this.res?.chunkAt(this.engine.stateRaw?.dimension || "", x, z)) return null;
    return others.find(near) || null;
  }
  creativeLine() {
    if (!this.creative() || this.mc().allowBuild === false) return "";
    const L = CREATIVE_LIMITS;
    return `- This is a CREATIVE world: building blocks are free and unlimited for \`build\`, \`build_box\` and \`build_plan\`. Never mine, get, craft or ask for building blocks, and never tell anyone you need materials: give the build command right away. Furniture is free too: \`get furnace 1\` (crafting_table, chest, white_bed, lantern, bookshelf …) puts it into your pockets at once, \`furnish\` gives your finished house what it lacks, and furniture you design yourself (a table with chairs, a fireplace, shelves) goes into your house with \`build_plan <name> keep inside | idea: …\`. Something that belongs to a building that stands gets \`by <that place>\` in the head, so it stands beside it. You yourself cannot fly or open a creative inventory; the blocks simply are there when you build. Here a build_plan may be up to ${L.w} wide, ${L.d} long, ${L.h} high and ${L.blocks} blocks, so make something worth looking at. For what the player asks for and for anything big write \`build_plan <name> keep | idea: <what it is, how big, its mood and materials>\`: a careful plan is drawn from your idea and built about a minute later (say in the chat that you think it over first). One build_plan for the WHOLE thing, never base, head and hat as separate ones: each is placed somewhere else. Something small you draw yourself with parts: a base, corner posts, windows, a roof with stairs and slabs, lights, a few matching materials (gold_block, iron_block, diamond_block, emerald_block, lapis_block, obsidian are fine here too). Use \`keep\` unless it is only for a moment. When you are asked or allowed to build, put the build command in that same answer: talking about it builds nothing.`;
  }
  boxBuild(name, rest) {
    if (this.mc().allowBuild === false) return { error: "Building is switched off in the hub." };
    const t = String(rest || "");
    const area = /\b(area|marked|region|zone)\b|구역/i.test(t) ? this.blockArea("area") : null;
    if (area?.error) return area;
    const nums = (t.replace(/\b(area|marked)\b/gi, "").match(/\b\d+\b/g) || []).map(Number);
    let [w, d, h] = nums;
    let box = area?.box ? area.box.map(Number) : null;
    if (box) { const b = [Math.min(box[0], box[3]), Math.min(box[1], box[4]), Math.min(box[2], box[5]), Math.max(box[0], box[3]), Math.max(box[1], box[4]), Math.max(box[2], box[5])]; box = b; w = b[3] - b[0] + 1; d = b[5] - b[2] + 1; if (!h || nums.length < 3) h = nums.length === 1 ? nums[0] : 4; }
    const opts = this.boxOpts(name, t);
    const made = boxBlueprint(w || 7, d || 7, h || 4, opts);
    // the door faces the player (or the companion when the player is unknown)
    const st = this.engine.stateRaw, me = this.posOf(name);
    const cx = box ? (box[0] + box[3]) / 2 : me?.x, cz = box ? (box[2] + box[5]) / 2 : me?.z;
    let facing = "south";
    const ref = st && Number.isFinite(st.x) ? st : null;
    if (ref && Number.isFinite(cx)) { const dx = ref.x - cx, dz = ref.z - cz; if (Math.abs(dx) + Math.abs(dz) > 0.5) facing = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? "east" : "west") : dz > 0 ? "south" : "north"; }
    const turned = facing === "east" || facing === "west";
    const madeT = box && turned ? boxBlueprint(d || 7, w || 7, h || 4, opts) : made;   // the area keeps its shape after turning
    const L = layout(`box ${madeT.w}x${madeT.d}`, facing, madeT);
    // A marked floor uses the selected surface when houseSunk is on.
    const at = box ? { x: box[0], y: box[4] + 1, z: box[2] } : ref ? { nx: Math.floor(ref.x + (facing === "east" ? -1 : facing === "west" ? 1 : 0) * (L.w + 2)), nz: Math.floor(ref.z + (facing === "south" ? -1 : facing === "north" ? 1 : 0) * (L.d + 2)) } : {};
    const label = `${L.w}x${L.d} 건물`;
    const marked=Boolean(box && L.sunk);
    const id = this.engine.pushOp({ op: "build", name, ...(this.creative() ? { free: true } : {}), marked, bp: "box", label, w: L.w, d: L.d, h: L.h, cells: L.cells, ...at, facing: L.facing, door: L.door || 0, sunk: this.mc().houseSunk !== false && L.sunk });
    if (!id) return { error: "The game script is not installed." };
    this.jobs.set(name.toLowerCase(), `build_box ${L.w} ${L.d} ${h || 4}`);
    this.building = this.building || new Map();
    this.building.set(name.toLowerCase(), { id, bp: "box", at: Date.now() });
    this.engine.log("hub", `${name}: build_box ${L.w}x${L.d}x${h || 4} facing ${facing}${box ? ` in the marked area at ${box[0]} ${box[1]} ${box[2]}` : " near the player"} (${L.cells.length} blocks; ${Object.entries(L.need).map(([k, n]) => `${k.replace(/=/g, "")} ${n}`).join(", ")})`);
    return { build: { id, bp: "box" } };
  }
  /**
   * v0.33.1: "explore [direction] [distance] [for <what>]" -> the game script's op. Several companions sent out within
   * 30 s without a direction (or the same one) get directions spread around the player's view.
   */
  exploreOp(name, rest, group = null) {
    const p = parseExplore(rest);
    const st = this.engine.stateRaw;
    const nick = this.engine.gameStatus?.playerName || this.mc().playerName || "";
    this.exploreDirs = (this.exploreDirs || []).filter((d) => Date.now() - d.at < 30_000 && d.name !== String(name).toLowerCase());
    let angle = p.angle;
    const taken = this.exploreDirs.map((d) => d.angle);
    const gap = (a, b) => { const d = Math.abs(((a - b) % 360 + 360) % 360); return Math.min(d, 360 - d); };
    if (angle === null || taken.some((t) => gap(t, angle) < 45)) {
      const face = Number.isFinite(Number(st?.facing)) ? Number(st.facing) : 180;
      const cands = [0, 120, 240, 60, 180, 300, 30, 150, 270, 90, 210, 330].map((o) => (face + o) % 360);
      angle = cands.reduce((best, a) => (Math.min(...taken.map((t) => gap(t, a)), 999) > Math.min(...taken.map((t) => gap(t, best)), 999) ? a : best), cands[0]);
    }
    this.exploreDirs.push({ name: String(name).toLowerCase(), angle, at: Date.now() });
    const max = Math.max(32, Math.min(1500, Number(this.mc().exploreMax ?? 400) || 400));
    const item = String(rest).match(/(?:^|\s)for\s+(?:minecraft:)?([a-z_]+)\s*$/i)?.[1]?.toLowerCase();
    const resource = item && sourcesFor(item) ? item : "";
    // v0.133.0: looking for a material stays within the material range unless a distance was given
    const dist = Math.max(32, Math.min(max, p.dist || (resource ? Number(this.mc().resMaxDist ?? 320) || 320 : max)));
    const sources = resource && SOURCES[resource];
    const want = resource ? Array.isArray(sources) ? sources : typeof sources === "function" ? ["tree"]
      : /_planks$/.test(resource) ? [resource.replace(/_planks$/, "_log"), resource.replace(/_planks$/, "_stem")] : [resource] : p.want;
    const free = this.modeFor(this.embodied().find((c) => c.name.toLowerCase() === name.toLowerCase())) === "free";
    const op = { op: "explore", name, angle, dist, want, label: resource || p.label, back: free || resource ? "" : nick, group, sec: Math.round(dist * 2.5) + 60 };
    if (resource) {
      op.resource = resource;
      const dim = this.bodyOf(name)?.dim;
      op.avoid = [...this.gatherAvoid(), ...(this.res?.world?.()?.bad || []).filter((b) => b.until > Date.now() && (!dim || !b.dim || b.dim === dim) && (b.item === resource || b.item === "*")).map((b) => ({ x: b.x, z: b.z, r: 20 }))];
    }
    return op;
  }
  /** v0.33: "enchant [item] [1|2|3] [x y z]" -> the game script's op. */
  enchantOp(name, rest) {
    const t = String(rest || "").trim().split(/\s+/).filter(Boolean);
    const nums = t.filter((w) => /^-?\d+$/.test(w)).map(Number);
    const words = t.filter((w) => !/^-?\d+$/.test(w) && !/^(slot|level|lv|at|with|the|my|best|any|item)$/i.test(w));
    const op = { op: "enchant", name, item: (words[0] || "").toLowerCase().replace(/^minecraft:/, "") };
    if (nums.length >= 3) { [op.x, op.y, op.z] = nums.slice(-3); if (nums.length >= 4 && nums[0] >= 1 && nums[0] <= 3) op.slot = nums[0]; }
    else if (nums.length && nums[0] >= 1 && nums[0] <= 3) op.slot = nums[0];
    return op;
  }
  villagers() {
    const st = this.engine.stateRaw;
    return this.mc().tradeHand !== false && st && Date.now() - (st.at || 0) < 120_000 && Array.isArray(st.villagers) ? st.villagers : [];
  }
  /** Short text of one offer: "32 stick → 1 emerald". */
  offerText(o) {
    const s = (x) => x ? `${x[1]} ${x[0]}${x[2] ? ` (${x[2]})` : ""}` : "";
    return `${s(o.a)}${o.b ? ` + ${s(o.b)}` : ""} → ${s(o.r)}${o.out ? " [sold out]" : o.left <= 3 ? ` [${o.left} left]` : ""}`;
  }
  villagerLine(user) {
    const vs = this.villagers();
    if (!vs.length) return "";
    const rows = vs.slice(0, 8).map((v) => `${v.prof} lv${v.lvl} (${v.x} ${v.y} ${v.z})${v.busy ? ` [${user} is trading with it]` : ""}: ${v.offers.map((o) => this.offerText(o)).join("; ")}`);
    return `- Villagers you may trade with (${user} traded with them before; \`trade <item> [n]\`): ${rows.join(" | ")}`.slice(0, 1800);
  }
  /** Chest stock of an exact item near a companion (base chests the hub remembers). */
  chestStock(name, id) {
    const b = this.bodyOf(name) || this.posOf(name);
    let n = 0;
    for (const ch of Object.values(this.store.life().chests || {})) {
      if (b && ((ch.dim && b.dim && ch.dim !== b.dim) || Math.hypot(ch.x - b.x, ch.z - b.z) > 64)) continue;
      if (ch.owner && String(ch.owner).toLowerCase() !== String(name).toLowerCase()) continue;   // another companion's own chest
      n += Number(ch.items?.[id]) || 0;
    }
    return n;
  }
  /** Which offer "trade …" means, how many times, and what is missing in the pockets. */
  tradePick(name, rest) {
    const words = String(rest || "").toLowerCase().replace(/minecraft:/g, "").split(/\s+/).filter(Boolean);
    const fi = words.indexOf("from");
    const prof = fi >= 0 ? String(words[fi + 1] || "") : "";
    const times = /(?:^|\s)(?:x\s*(\d+)|(\d+)\s*(?:times|x)\b)/.exec(words.join(" "));
    const nums = words.filter((w, i) => /^\d+$/.test(w) && !(fi >= 0 && i === fi + 1));
    const what = words.filter((w, i) => !/^\d+$/.test(w) && !(fi >= 0 && (i === fi || i === fi + 1)) && !/^(for|x|times|with|the|a|an|some|buy|sell|me|some|more)$/.test(w)).join("_").replace(/^enchanted_book_/, "");
    if (!what) return { why: "say what to trade for (trade <item> [n])" };
    const vs = this.villagers().filter((v) => !prof || v.prof.includes(prof));
    if (!vs.length) return { why: `no villager ${prof ? `(${prof}) ` : ""}you can trade with is near - only villagers ${this.store.config.userName || "the player"} has traded with count` };
    const body = this.bodyOf(name) || this.posOf(name) || this.engine.stateRaw;
    const ench = (o) => o.r[2] && o.r[2].toLowerCase().split(/,\s*/).some((e) => e.replace(/\s+\d+$/, "") === what || e.replace(/\s+/g, "_") === what);
    const cands = [];
    for (const v of vs) for (const o of v.offers) {
      const buy = o.r[0] === what || o.r[0].endsWith(`_${what}`) || ench(o);
      const sell = !buy && o.a[0] === what;
      if (!buy && !sell) continue;
      const d = body && Number.isFinite(body.x) ? Math.hypot(v.x - body.x, v.z - body.z) : 0;
      cands.push({ v, o, buy, d: d + (o.out ? 1e4 : 0) + (v.busy ? 5e3 : 0) + (buy ? 0 : 500) });
    }
    if (!cands.length) return { why: `none of the villagers ${this.store.config.userName || "the player"} traded with offers ${what.replace(/_/g, " ")} (they offer: ${vs.flatMap((v) => v.offers.map((o) => o.r[2] || o.r[0])).slice(0, 12).join(", ")})` };
    cands.sort((a, b) => a.d - b.d);
    const { v, o, buy } = cands[0];
    if (o.out) return { why: `the ${v.prof} at ${v.x} ${v.y} ${v.z} is sold out of that (it restocks at its workstation)` };
    if (v.busy) return { why: `${this.store.config.userName || "the player"} is trading with that ${v.prof} right now` };
    const n = Number(times?.[1] || times?.[2]) || (ench(o) ? 0 : Number(nums[0]) || 0);
    let t = times ? n : buy ? Math.max(1, Math.ceil((n || o.r[1]) / o.r[1])) : Math.max(1, n ? Math.floor(n / o.a[1]) : 0);
    const inv = this.bodyOf(name)?.inv || this.inventoryOf(name);
    const per = [[o.a[0], o.a[1]], ...(o.b ? [[o.b[0], o.b[1]]] : [])];
    if (!buy && !n) t = Math.max(1, Math.floor(((Number(inv[o.a[0]]) || 0) + this.chestStock(name, o.a[0])) / o.a[1]));   // sell all it can get hold of
    t = Math.max(1, Math.min(t, o.left || 1, 64));
    const can = Math.min(...per.map(([id, k]) => Math.floor(((Number(inv[id]) || 0) + this.chestStock(name, id)) / k)));
    if (can < 1) return { why: `not enough to pay: one trade needs ${per.map(([id, k]) => `${k} ${id}`).join(" + ")} (you carry ${per.map(([id]) => `${Number(inv[id]) || 0} ${id}`).join(", ")}, the chests near hold ${per.map(([id]) => `${this.chestStock(name, id)} ${id}`).join(", ")})` };
    t = Math.min(t, can);
    const missing = per.map(([id, k]) => [id, Math.max(0, k * t - (Number(inv[id]) || 0))]).filter(([, k]) => k > 0);
    return { v, o, times: t, buy, missing, label: `${o.r[2] ? `${o.r[0]} (${o.r[2]})` : o.r[0]} x${o.r[1] * t}` };
  }
  /** v0.33: "level 12 (30/41 to the next)" from the game script's state, or "". */
  xpText(name) {
    if (this.mc().companionXp === false) return "";
    const b = this.bodyOf(name);
    return b && Number.isFinite(b.level) ? `level ${b.level}${Number.isFinite(b.xpInto) && Number.isFinite(b.xpNeed) ? ` (${b.xpInto}/${b.xpNeed} to the next)` : ""}` : "";
  }
  /** v0.27: the mod machines near the player and what is in them (one line for the prompt, or ""). */
  machineLine(user) {
    const st = this.engine.stateRaw;
    if (this.mc().machineHand === false || !st || !Array.isArray(st.machines) || !st.machines.length || Date.now() - (st.at || 0) > 60_000) return "";
    const rows = st.machines.slice(0, 6).map((m) => `${m.id} (${m.x} ${m.y} ${m.z})${Object.keys(m.items || {}).length ? ": " + Object.entries(m.items).map(([k, n]) => `${k} ${n}`).join(", ") : ": empty"}`);
    return `- Mod machines near ${user} (the hub can use them with machine_make / machine_put / machine_take): ${rows.join("; ")}.`;
  }
  /** v0.32: who carries the items the player named ("사탕수수 있는 사람?") - from the live pockets; one line or "". */
  carriersLine(text, group, user) {
    if (this.mc().itemNames === false || !String(text || "").trim()) return "";
    let ids = [];
    try { ids = this.catalog().mentions(String(text).slice(0, 600), 4).map((f) => f.id); } catch { ids = []; }
    const has = (c, k) => {
      const b = this.bodyOf(c.name);
      const live = b?.inv;
      const n = live ? Number(live[k]) || 0 : Number(this.inventoryOf(c.name)[k]) || 0;
      const p = Number(b?.pack?.items?.[k]) || 0;
      return [n, p];
    };
    const rows = ids.map((id) => {
      const k = id.replace(/^minecraft:/, "");
      const who = group.map((c) => { const [n, p] = has(c, k); return n + p > 0 ? `${c.name} ${n + p}${p ? ` (${p} in the backpack)` : ""}` : ""; }).filter(Boolean);
      return `${k}: ${who.length ? who.join(", ") : "nobody"}`;
    });
    const out = [];
    if (rows.length) out.push(`- Who carries what ${user} just named (counted in their pockets and backpacks right now; trust this over memory): ${rows.join("; ")}.`);
    try { const fz = this.fuzzyCarried(text, group, new Set(ids.map((x) => x.replace(/^minecraft:/, "")))); if (fz) out.push(fz); } catch {}
    return out.join("\n");
  }
  /** v0.59.0: who carries an item (companions' pockets + backpacks) and how many the base chests hold: "Zero 3, chests 20". */
  questCarriers(item) {
    const k = String(item || "").replace(/^minecraft:/, "");
    if (!k) return "";
    const st = this.engine.stateRaw, out = [];
    for (const b of st?.companions || []) { const n = (Number(b.inv?.[k]) || 0) + (Number(b.pack?.items?.[k]) || 0); if (n > 0) out.push(`${b.name} ${n}`); }
    let ch = 0;
    for (const c of Object.values(this.store.life().chests || {})) ch += Number(c.items?.[k]) || 0;
    if (ch > 0) out.push(`chests ${ch}`);
    const me = Number(st?.inventory?.[k] ?? st?.inventory?.["minecraft:" + k]) || 0;
    if (me > 0) out.unshift(`the player has ${me}`);
    return out.join(", ");
  }
  /** v0.59.0: one task of a quest for people / the model: "16 iron_ingot (5/16; Zero 3, chests 20)". */
  questTaskText(t, withWho = true) {
    const what = t.item ? `${t.n} ${t.item}` : t.t || t.type || "?";
    const prog = t.n > 1 || t.have ? ` ${t.have}/${t.n}` : "";
    const who = withWho && t.item ? this.questCarriers(t.item) : "";
    return `${what}${prog || who ? ` (${[prog.trim(), who].filter(Boolean).join("; ")})` : ""}${t.use ? " [handed in]" : ""}`;
  }
  questRewardText(rw) { return (rw || []).map((r) => (r.item ? `${r.n || 1} ${r.item}` : r.t)).filter(Boolean).slice(0, 5).join(", "); }
  /**
   * v0.59.1: the collection chapters (Sunlit: 80 fish, 91 crops …) with what could go in now: items still missing that
   * someone holds (the player, the companions' pockets / backpacks, the base chests), and missing fish that bite this
   * season (Sunlit's season tables). [{ title, done, total, ready: [{ id, who }], now: [{ id, at, when, rain }], fishy }]
   */
  questColls(qs) {
    const fishNow = new Map((qs?.fishNow || []).map((f) => [f.id, f]));
    return (qs?.coll || []).map((c) => {
      const miss = c.missing || [];
      const ready = [];
      for (const id of miss) { const who = this.questCarriers(id); if (who) ready.push({ id, who }); if (ready.length >= 6) break; }
      const now = miss.filter((id) => fishNow.has(id)).slice(0, 8).map((id) => fishNow.get(id));
      return { title: c.title, done: c.done, total: c.total, ready, now, fishy: /fish|낚시|물고기|어류/i.test(c.title) };
    });
  }
  /**
   * v0.59.3: "contest <what> [minutes] [with <name> … | with everyone]" from a companion: a contest between it and the
   * ones it named (the player only when named or "everyone"); the hub counts and announces it like any other.
   */
  companionContest(name, rest) {
    const mo = this.moments, t = String(rest || "").trim();
    if (mo.contest) { this.engine.hubNote(name, "(contest) A contest is already on - finish that one first.", 0); return "a contest is already on"; }
    const nick = this.engine.gameStatus?.playerName || this.mc().playerName || "", user = this.store.config.userName || "";
    const wm = /\bwith\s+(.+)$/i.exec(t);
    const before = wm ? t.slice(0, wm.index) : t;
    const mins = Number((/(\d+)/.exec(before) || [])[1]) || 0;
    const w0 = (before.replace(/\d+\s*(min(utes?)?|m|분)?/gi, " ").trim().split(/\s+/)[0] || "").toLowerCase();
    const word = { diamonds: "diamond", iron: "raw_iron", gold: "raw_gold", copper: "raw_copper", emeralds: "emerald", lapis: "lapis_lazuli", ore: "ores", mining: "ores", chopping: "log", trees: "log", tree: "log", wood: "log", fishing: "fish" }[w0] || w0;
    const names = wm ? wm[1].split(/[\s,&]+|\band\b/i).map((x) => x.trim()).filter(Boolean) : [];
    const all = names.some((x) => /^(everyone|everybody|all|us|모두|다같이|전부)$/i.test(x));
    const lc = (x) => String(x || "").toLowerCase();
    const player = all || names.some((x) => [lc(nick), lc(user), "player", "you"].includes(lc(x)));
    const comp = this.embodied().map((c) => c.name);
    const only = all ? null : [name, ...names.map((x) => comp.find((c) => lc(c) === lc(x))).filter(Boolean)];
    if (only && only.length < 2 && !player) { this.engine.hubNote(name, "(contest) Name who you challenge: contest <what> [minutes] with <name> (or with everyone).", 0); return "nobody named"; }
    const err = mo.contestStart(word, mins, { announce: false, how: `${name}'s own challenge`, only: only ? only.map(lc) : null, player, by: name });
    if (err) { this.engine.hubNote(name, `(contest) Could not start: ${err}`, 0); return err; }
    const ct = mo.contest;
    const rivals = Object.values(ct.names).filter((n) => n !== name);
    this.engine.pushModInbox?.(`(내기) ${name}의 도전: ${ct.first ? `${ct.it.label} 먼저 ${ct.first}개` : `${ct.min}분 동안 ${ct.it.label} 많이 모으기`} · ${[...("_player" in ct.score ? [nick || user || "player"] : []), ...Object.values(ct.names)].join(", ")}. 허브가 센다.${rivals.length ? ` (${rivals.join(", ")}: 받아 줘!)` : ""}`);
    return `contest started (${only ? only.join(", ") : "everyone"}${player && only ? ` + ${nick || user || "the player"}` : ""})`;
  }
  /** v0.59.2: the quests the player hid (config, per pack: [{ id, title }]). */
  questHidden() { return new Set((this.mc().questHide || []).map((x) => String(x?.id ?? x))); }
  /**
   * v0.59.2: the next story quests worth a word: not a guide page (checkmark only), and not one that has been "next"
   * for an hour of play with no progress (the player is plainly not doing it; it comes back when its progress moves).
   */
  questNext(open) {
    const now = Date.now();
    this.questNextSeen ||= new Map();
    const out = [];
    for (const q of open) {
      if (q.info) continue;
      const sum = (q.tasks || []).reduce((a, t) => a + (Number(t.have) || 0) + (t.done ? 1000 : 0), 0);
      let r = this.questNextSeen.get(q.id);
      if (!r || r.sum !== sum) { r = { since: now, sum, play: 0, last: now }; this.questNextSeen.set(q.id, r); }
      if (now - r.last < 5 * 60_000) r.play += now - r.last;   // only time the game runs counts
      r.last = now;
      out.push({ q, idle: r.play > 3 * 3600_000 });
    }
    out.sort((x, y) => Number(x.idle) - Number(y.idle));
    return out.slice(0, 2).map((x) => (x.idle ? { ...x.q, idle: true } : x.q));
  }
  /** v0.59.0 / v0.59.1: the quest book for the prompt - a few story quests that matter now, the collections in a line. */
  questLine(user) {
    if (this.mc().quests === false) return "";
    const qs = this.engine.stateRaw?.quests;
    if (!qs || !Array.isArray(qs.open) || Date.now() - (Number(qs.at) || 0) > 180_000) return "";
    // the story quests worth a word: pinned by the player, the ones whose progress moved in the last half hour; when
    // there are none of those, the next two of the story
    // v0.59.2: quests the player hid (they will never do them: multiplayer accounts, chunk guides …) are not told at all;
    // guide pages (checkmark only) are not pushed as next; v0.59.3: an untouched one only waits behind the others
    const hidden = this.questHidden();
    const open = qs.open.filter((q) => !hidden.has(q.id));
    const pinned = open.filter((q) => q.pin).slice(0, 3), recent = open.filter((q) => !q.pin && q.recent).slice(0, 2);
    const pick = pinned.length || recent.length ? [...pinned, ...recent] : this.questNext(open).slice(0, 2);
    const rows = pick.map((q) => {
      const need = (q.tasks || []).filter((t) => !t.done).slice(0, 4).map((t) => this.questTaskText(t)).join(", ");
      const rw = this.questRewardText(q.rewards);
      return `"${q.title}"${q.chapter ? ` (${q.chapter})` : ""}${q.pin ? " [pinned by them]" : q.recent ? " [worked on just now]" : q.idle ? " [waiting - they have not touched it for a while; only if it fits]" : " [next in the story]"}: needs ${need || "?"}${rw ? ` -> reward: ${rw}` : ""}`;
    });
    const colls = this.questColls(qs);
    const collRows = colls.filter((c) => c.ready.length || c.now.length || c.fishy).slice(0, 3).map((c) => {
      const parts = [`${c.title} ${c.done}/${c.total}`];
      if (c.ready.length) parts.push(`missing but on hand now (hand it in from the quest book): ${c.ready.map((r) => `${r.id} (${r.who})`).join(", ")}`);
      if (c.now.length) parts.push(`missing and biting this ${qs.season || "season"}: ${c.now.map((f) => `${f.id}${f.at || f.when || f.rain ? ` (${[f.at, f.when === "night" ? "night" : "", f.rain ? "rain" : ""].filter(Boolean).join(", ")})` : ""}`).join(", ")}`);
      else if (c.fishy && qs.fishNow?.length) parts.push(`every fish that bites this ${qs.season || "season"} is already in - the rest come in other seasons`);
      return parts.join(" - ");
    });
    const others = colls.filter((c) => !collRows.some((r) => r.startsWith(`${c.title} `))).map((c) => `${c.title} ${c.done}/${c.total}`);
    const un = (qs.unclaimed || []).length ? ` Rewards not claimed yet (in the quest book): ${qs.unclaimed.slice(0, 4).join(", ")}.` : "";
    if (!rows.length && !collRows.length && !un) return "";
    return `- ${user}'s quest book (FTB Quests: ${qs.done}/${qs.total} done). ${rows.length ? `Story quests that matter now: ${rows.join(" | ")}.` : ""}${collRows.length ? ` Collections (one item each, any order): ${collRows.join(" | ")}${others.length ? `; also ${others.slice(0, 8).join(", ")}` : ""}.` : others.length ? ` Collections: ${others.slice(0, 8).join(", ")}.` : ""}${un} Bring quests up only when it fits (they are working on it, it is next, or you carry / can get something for it) - not every line. You can hand ${user} what a quest needs (\`give\`), gather / craft / fish what is missing. Only ${user} hands items in and claims rewards (in the quest book) - never say a quest is done before the hub says so.`;
  }
  /** v0.58.0: items the companions carry whose game name looks like a word of the player's line (partly / by sound). */
  fuzzyCarried(text, group, skip) {
    const words = [...new Set((String(text).match(/[가-힣]{2,}/g) || []).map((w) => w.replace(/(이랑|에서|으로|한테|이나|하고|은|는|이|가|을|를|도|만|랑|좀|요|야|아)$/, "")).filter((w) => w.length >= 2 && !/^(혹시|그거|이거|저거|갖고|가지고|있지|않았|있어|없어|어디|너희|니가|네가|내가|우리|아까|지금|그냥|진짜|정말|그때)/.test(w)))];
    if (!words.length) return "";
    const cat = this.catalog();
    const hits = [];
    for (const c of group) {
      const b = this.bodyOf(c.name);
      const all = { ...(b?.inv || this.inventoryOf(c.name)) };
      const pack = b?.pack?.items || {};
      for (const k of new Set([...Object.keys(all), ...Object.keys(pack)])) {
        const id = String(k).replace(/^minecraft:/, "");
        if (skip.has(id)) continue;
        const nm = cat.nameOf(id) || cat.nameOf("minecraft:" + id) || "";
        if (!nm || !/[가-힣]/.test(nm)) continue;
        const flat = nm.replace(/\s+/g, ""), cho = choseong(flat);
        // a part of the word that sounds like a part of the name ("뫄뫄푸르트" ~ "패션프루트": ㅍㄹㅌ)
        const hit = words.some((w) => flat.includes(w) || (w.length >= 3 && [...Array(w.length - 2).keys()].some((i) => [...Array(w.length - i - 2).keys()].some((j) => cho.includes(choseong(w.slice(i, i + 3 + j)))))));
        if (!hit) continue;
        const n = Number(all[k]) || 0, p = Number(pack[k]) || 0;
        hits.push(`${id} "${nm}" (${c.name}: ${n ? `${n} in the pockets` : ""}${n && p ? ", " : ""}${p ? `${p} in the backpack` : ""})`);
        if (hits.length >= 4) break;
      }
    }
    return hits.length ? `- Things you carry whose name in the game is close to words ${this.store.config.userName || "the player"} just used (they may mean one of these - names get misremembered or half-said): ${hits.join("; ")}.` : "";
  }
  /** v0.26: items named in a message, with the id to use and how they are made (one line for the prompt, or ""). */
  itemHints(text, me) {
    if (this.mc().itemNames === false || !String(text || "").trim()) return "";
    let rows = [];
    try {
      const cat = this.catalog();
      const inv = me ? this.inventoryOf(me.name) : {};
      rows = cat.mentions(String(text).slice(0, 600), 4).map((f) => {
        const how = cat.describe(f.id, inv, { machineHand: this.mc().machineHand !== false, user: this.store.config.userName || "the player" });
        // v0.27: a modded item gets its chain a few steps down (what the ingredients come from)
        const chain = f.id.includes(":") ? cat.chain(f.id, 3).slice(1) : [];
        return `${f.said ? `"${f.said}" = ` : ""}${f.id}${how ? ` (${how})` : ""}${chain.length ? ` [chain: ${chain.join("; ")}]` : ""}`;
      });
    } catch { rows = []; }
    return rows.length ? `- Items named in this message (use these exact ids in commands): ${rows.join("; ")}.` : "";
  }

  /**
   * Take "steps" (and "stuck") out of an answer before it goes to the mod, and remember the plan.
   * keepList: a worker's fix without "steps" keeps the steps that were still planned.
   */
  // Only turn explicit, immediate commitments into action. Never guess a target from loose chat.
  commitment(me, a, source) {
    if (!a || a.later || a.command || a.order || !(a.message || a.__promise) || source !== "player" || this.mc().modSteps === false ||
        this.handBusy(me) || this.steps.get(me)?.list?.length || this.orders.has(me) || this.moments.resting(me) ||
        this.bodyOf(me)?.busy !== false || (this.jobs.has(me) && this.jobEnded?.get(me) !== this.jobs.get(me))) return;
    const line = String(a.message || a.__promise);
    if (/[?？]|\b(?:later|if|unless|maybe|won't|not|can't|after|might)\b|나중|이따|못\s|안\s|하면|않을/i.test(line) ||
        !/(?:\bI(?:['’]ll| will|['’]m| am)\s+(?:get|grab|gather|collect|mine|mining|craft|make|cook|smelt|fish|hunt|bring)\w*\b|(?:가져올|캐올|캘|모을|모아올|만들|구할|구해올|낚을|잡아올|구울)게)/i.test(line)) return;
    const safe = /^(?:(?:get|mine|collect|craft|smelt)\s+(?:minecraft:)?[a-z][a-z0-9_]*(?:\s+[1-9]\d?)?|(?:food|meat|fish)(?:\s+[1-9]\d?)?)$/i;
    if (Array.isArray(a.steps) && a.steps.length && a.steps.every(step => safe.test(step))) {
      a.command = a.steps.shift();
      this.engine.log("hub", me + ": action was only in steps -> " + a.command);
      return;
    }
    if (!a.steps?.length && !/[0-9]|여러|두 개|세 개|\b(?:two|three|some|another|more)\b/i.test(line)) {
      const item = /\b(?:craft|make|crafting|making) (?:a |one |the )?(bed|chest)\b/i.exec(line)?.[1]?.toLowerCase() ||
        (/침대(?:를)?\s*만들게/.test(line) ? "bed" : /상자(?:를)?\s*만들게/.test(line) ? "chest" : "");
      const inv = this.bodyOf(me)?.inv || {}, w = woodOf(inv);
      if ((item === "bed" && this.mc().bedHand !== false && bedPlan(inv).n) ||
          (item === "chest" && this.mc().chestHand !== false && w.logs*4+w.planks >= 8)) {
        a.command = "craft " + item + " 1";
        return;
      }
    }
    if (a.steps?.length || (this.commitments?.get(me)?.at || 0) > Date.now() - 60_000) return;
    const c = this.present().find(x => x.name.toLowerCase() === me);
    if (!c) return;
    const at = Date.now(), valid = this.turnGuard(me), playerAt = this.playerLine?.at;
    const id = this.engine.pushOp({ op:"info", name:c.name, text:"[hub] (commit " + at + ") Check your promised next action." });
    if (!id) return;
    (this.commitments ||= new Map()).set(me, { at, line:line.slice(0,240), safe, valid:() => valid(true) && this.playerLine?.at === playerAt });
    this.engine.log("hub", c.name + ": promise without command -> one worker check");
  }
  decision(name,a,direct) {
    const k=name.toLowerCase(), social=this.moments.social;
    const choice=a.decision;
    delete a.decision;
    const stop=/^stop\b/i.test(a.command || "") || /^(none|stop|cancel|clear|end)$/.test(a.order?.do || "");
    if (direct && stop) social.reset(k);
    if (direct && !stop && !choice && social.independent(k) && /^give\b/i.test(a.command || "")) {
      const line = [this.playerLine,this.heardText].filter(Boolean).sort((x,y)=>y.at-x.at)[0]?.text || "";
      if (/(?:있(?:어|는 사람|나|니|음)|가진 사람|누구.*갖|who has|anyone (?:have|got))/i.test(line) &&
          !/(?:줘|줄래|넘겨|건네|필요|give|pass|need)/i.test(line)) return true;
    }
    if (direct && !stop && social.independent(k) && /^(decline|counter|later)$/.test(choice)) {
      if (choice==="later" && !social.defer(k,a)) a.message="";
      delete a.promise;
      return true;
    }
    delete a.promise;
    return false;
  }
  pauseRations() {
    if (this.engine.modHunger?.() !== false) return;
    const life=this.store.life?.();
    let changed=false;
    for (const [key,p] of Object.entries(life?.projects || {})) {
      if (p?.text && RATIONS.test(p.text) && archiveProject(life,key,"paused")) {
        changed=true;
        this.engine.log("hub",key+": hunger disabled, paused "+p.text);
      }
    }
    if (changed) { this.store.saveLife(); this.engine.emit("life",{life}); }
  }
  // The log, game script and model can all report the same failed attempt.
  // Track actual starts, not messages, and keep the item even if its requested count changes.
  workKey(me, command) {
    const line = String(command || "").trim().toLowerCase().replace(/^@/, "").replace(/\bminecraft:/g, "").replace(/\s+/g," ");
    if (!line || /^(stop|idle|follow|bodylang|agentic|작업)( |$)/.test(line)) return "";
    const item = /^(get|craft|make|mine|collect|gather|smelt) ([\w:/.-]+)(?: \d+)?$/.exec(line);
    return (this.bodyOf(me)?.dim || this.engine.stateRaw?.dimension || "") + "|" +
      (item ? item[1].replace(/^(make|craft)$/,"get") + " " + item[2] : line.slice(0,140));
  }
  workResult(name, command, ok, attempt, reason = "") {
    const me = name.toLowerCase(), key = this.workKey(me,command), now = Date.now();
    if (!key || this.isDismissed(me) || this.workHeld(me) || this.engine.workLinkQuiet || this.match?.busy(me)) return false;
    // The mod has not scanned a newly reached area yet. Only its retry is a real attempt.
    if (!ok && this.canWarmRetry(me,{command,error:reason})) return false;
    const history = ((this.workFailures ||= new Map()).get(me) || []).filter(x => now-x.at < 600000);
    const item = /^(?:get|mine|collect|gather|craft|make|smelt)\s+(?:minecraft:)?([\w:.-]+)/i.exec(command)?.[1];
    const count = inv => Number(inv?.[item] ?? inv?.["minecraft:"+item]) || 0;
    const bag = this.bodyOf(me)?.inv, start = this.jobStart?.get(me);
    const gained = item && bag && ((start?.cmd === command && count(bag)>count(start.inv)) ||
      history.some(x=>x.key===key && x.have!=null && count(bag)>x.have));
    const id = attempt ?? this.jobAt.get(me);
    if (ok || gained) {
      if (id != null) (this.workProgress ||= new Map()).set(me,{key,id});
      // Progress breaks the rapid failure streak. Keep other recurring goals
      // so a successful detour cannot hide a loop on the original task.
      this.workFailures.set(me, history.filter(x => x.key !== key).map(x=>({...x, beforeProgress:true})));
      return false;
    }
    const progress = this.workProgress?.get(me);
    if (progress?.key===key && progress.id===id) return false;
    if (id == null || history.some(x=>x.key===key && x.id===id)) return false;
    history.push({key, id, at:now, have:item && bag ? count(bag) : null});
    this.workFailures.set(me, history.slice(-24));
    const repeated = history.filter(x => x.key===key).length >= 3;
    if (!repeated && history.filter(x=>!x.beforeProgress && now-x.at<120000).length<6) return false;
    const why = (repeated ? "같은 작업 3회 실패" : "2분 사이 작업 6회 실패") + " · " + String(command).slice(0,80);
    this.engine.log("hub", name+" work paused: "+why+" · "+String(reason).slice(0,160));
    this.holdWork(name, why);
    return true;
  }
  workHeld(name) {
    const record = this.store?.saveMeta?.[this.store.config.world]?.workHolds?.[String(name).toLowerCase()];
    return record && (record.manual || record.until>Date.now()) ? record : null;
  }
  heldWork() {
    return this.store.characters.filter(c=>c.embodied && c.enabled!==false && this.workHeld(c.name))
      .map(c=>({name:c.name,...this.workHeld(c.name)}));
  }
  recoverBody(name, at, wait, water = false) {
    const me = String(name || "").toLowerCase(), now = Date.now();
    const c = this.store.characters.find(c => c.enabled!==false && c.embodied && c.name.toLowerCase()===me);
    if (!c || this.isDismissed(me) || !Number.isFinite(at) || at > now+1000 || now-at>30000) return;
    const old = this.store.saveMeta?.[this.store.config.world]?.workHolds?.[me];
    if (old?.manual || old?.at>=at || (old?.until>now && (!old.recovery || water))) return;
    // Keep the failed action out of autonomous replanning, even if a quantity changes.
    const hand = this.hands.get(me);
    const cmd = String(hand?.recoveryCommand || this.currentJob(me) || hand?.kind || "").split(";")[0].trim();
    // A late receipt from a canceled job must not start its next step. Keep
    // construction receipts so unfinished buildings can still be recovered.
    if (hand && !/^(build|blocks|stairs|flatten|smelt)$/.test(hand.kind)) this.retireWork(me,hand.id);
    const failed = (old?.recovery?.failed || []).filter(f=>f.until>now);
    if (cmd && !/^stop\b/i.test(cmd)) failed.push({key:this.recoveryKey(me,cmd),until:now+300000});
    const until = Math.max(now+5000, at+Math.max(5000,Math.min(Number(wait)||5000,120000)),old?.until || 0);
    const why = (water ? "반복 구조로 작업 초기화" : "몸 모드 오류로 행동 초기화") + (cmd ? " · "+cmd.slice(0,64) : "");
    this.holdWork(c.name, why, { at, until, failed:failed.slice(-6), water });
    this.engine.log("hub", c.name+" · "+why+" · "+Math.ceil((until-now)/1000)+"s");
  }
  recoveryKey(me, cmd) {
    const line = String(cmd || "").replace(/^@/,"").toLowerCase().trim().replace(/\s+/g," ");
    const chest = parseChestCommand(line);
    if (chest && !chest.at && chest.items.length===1) return chest.mode+" "+chest.items[0][0];
    return this.workKey(me,line) || line;
  }
  recoveringTask(me, cmd) {
    const recent = this.store.saveMeta?.[this.store.config.world]?.workHolds?.[me]?.recovery;
    if (!recent?.failed?.length || !cmd) return false;
    return String(cmd).split(";").some(part=>recent.failed.some(f=>f.until>Date.now() && f.key===this.recoveryKey(me,part)));
  }
  holdWork(name, why = "", recovery = null) {
    const me = name.toLowerCase(), now = Date.now(), world = this.store.config.world;
    const meta = (this.store.saveMeta ||= {})[world] ||= {game:"minecraft"};
    const holds = meta.workHolds ||= {}, old = holds[me];
    if (old?.manual || (!recovery && why && old?.until>now)) return;
    const manual = !why || Boolean(!recovery && old && !old.recovery && now-old.at<1800000);
    const record = recovery ? {at:recovery.at, manual:false, until:recovery.until, why, recovery}
      : {at:now, manual, until:manual ? 0 : now+300000, why:why || "직접 정지"};
    Object.defineProperty(holds,me,{value:record,writable:true,enumerable:true,configurable:true});
    // Invalidate drafts and pending retries before sending the one stop. Keep world
    // memory, unfinished works and the mod's own entity and inventory intact.
    const dismissed = this.dismissed?.get(me);
    this.engine.cancelPendingOps?.(name);
    this.workProgress?.delete(me);
    this.forgetChar(name);
    if (dismissed) this.dismissed.set(me,dismissed);
    for (const map of [this.workFailures,this.noWood,this.jobEnded,this.sentCommands,this.sortRetry,this.building,this.jobStart,this.blockedWork,this.jobProg,this.gotoSeen,this.owed,this.lastReq,this.moments.breaks,this.moments.visits]) map?.delete(me);
    this.designer?.cancel(name, "work stopped");
    this.store.writeSaveMeta?.();
    const saved = this.store.read?.("resume.json", null);
    if (saved?.world===world && saved.jobs && (!saved.saveId || saved.saveId===meta.saveId)) {
      for (const n of Object.keys(saved.jobs)) if (n.toLowerCase()===me) delete saved.jobs[n];
      this.store.write("resume.json",saved);
    }
    const waiting = this.engine.arrivals?.jobs;
    for (const n of Object.keys(waiting || {})) if (n.toLowerCase()===me) delete waiting[n];
    if (!dismissed && !this.engine.workLinkQuiet && (!recovery || recovery.water)) this.engine.pushOp({op:"cmd",name,line:"stop",started:-1,workStop:now});
    const text = name+" · "+record.why+" · "+(recovery ? Math.ceil((record.until-now)/1000)+"초 뒤 자동 해제" : (manual?"작업 정지":"5분간 작업 정지")+" (!재개 "+name+")");
    this.engine.add({kind:"event",type:"note",text});
    this.engine.systemChat?.("§6[허브] "+text+"§r");
    this.engine.writeCfg?.();
    this.engine.emit?.("status",this.engine.status?.());
  }
  releaseWork(name) {
    const me = name.toLowerCase(), holds = this.store.saveMeta?.[this.store.config.world]?.workHolds;
    if (!holds?.[me]) return;
    if (this.engine.pendingOps?.().some(op=>op.workStop && op.name===name)) this.engine.cancelPendingOps(name);
    delete holds[me];
    this.workFailures.delete(me);
    this.store.writeSaveMeta?.();
    this.engine.writeCfg?.();
    this.engine.emit?.("status",this.engine.status?.());
  }
  rememberBlocked(me,command) {
    if (this.engine.packProfile?.()?.id!=="sunlit" || this.lastSource.get(me)==="player" ||
        !/^(?:goto|get|craft|make|mine|collect|smelt|build|place_sign)\s/i.test(command||"")) return;
    const b=this.bodyOf(me);
    if (!b) return;
    (this.blockedWork ||= new Map()).set(me,{cmd:command.trim().toLowerCase(),dim:b.dim,at:Date.now(),inv:JSON.stringify(b.inv||{})});
  }
  adoptSteps(me, answer, source, opts = {}) {
    if (source!=="player" && this.recoveringTask(me,answer.command)) {
      answer.command=""; answer.message=""; delete answer.steps;
      this.steps.delete(me);
      return;
    }
    if (source!=="player" && !opts.keepList && !answer.later && !this.company(me) && !this.match?.inMatch(me) &&
        this.engine.packProfile?.()?.id==="sunlit") {
      const cmd=String(answer.command||"").trim();
      // A bare agentic placeholder has no action. Start the concrete first step, if any.
      if ((!cmd || /^agentic$/i.test(cmd)) && answer.steps?.length && !answer.order && !answer.rest && !this.handBusy(me) &&
          !this.steps.get(me)?.list?.length && this.bodyOf(me)?.busy===false && !this.orders.has(me)) answer.command=answer.steps.shift();
      if (/^agentic$/i.test(answer.command)) answer.command="";
      const blocked=this.blockedWork?.get(me), body=this.bodyOf(me);
      const line=String(answer.command||"").split(";")[0].trim().toLowerCase();
      const retry=blocked && blocked.cmd===line && Date.now()-blocked.at<180000 &&
        blocked.dim===body?.dim && blocked.inv===JSON.stringify(body?.inv||{});
      const walk=/^goto\s+(-?\d+)\s+(?:(-?\d+)\s+)?(-?\d+)$/.exec(line);
      const enclosure=walk && butterflyZones(this.store.life?.()?.places).some(p=>(!p.dim || p.dim===body?.dim) &&
        Math.abs(p.x-Number(walk[1]))<=p.r && Math.abs(p.z-Number(walk[3]))<=p.r && (!walk[2] || Math.abs(p.y-Number(walk[2]))<=9));
      if (enclosure || retry || (/^follow(?:_grab)?\b/.test(line) && !["job","follow","tag"].includes(this.orders.get(me)?.kind) && !this.match?.busy(me))) {
        answer.command=""; answer.message=""; delete answer.steps; clearPersonalPlans(answer);
        if (retry) this.engine.log("hub",me+": waiting for a different approach to "+line);
        return;
      }
    }
    if (source!=="player" && this.engine.modHunger?.()===false) {
      const lines=[answer.command,...(Array.isArray(answer.steps)?answer.steps:[])];
      if (RATIONS.test(answer.project?.set || "") || lines.some(line=>String(line||"").split(";").some(cmd=>COOK_FOOD.test(cmd.trim().replace(/^@/,""))))) {
        answer.command=""; answer.message=""; delete answer.steps; delete answer.project;
        if (opts.keepList && this.steps.get(me)?.source!=="player") this.steps.delete(me);
        return;
      }
    }
    if (source!=="player" && !answer.__sun && this.engine.packProfile?.()?.id==="sunlit" && !this.match?.inMatch(me)) {
      const commands=[answer.command,...(Array.isArray(answer.steps)?answer.steps:[])].join(";");
      // Free-time model guesses must not spend inventory, ship gifts or duplicate a claimed farm role.
      if (/(?:^|;)\s*(?:ship(?:_all|_items)?|sell(?:_all)?|shipping_bin|put_in_bin|farm\s+(?:stock|cycle))\b/i.test(commands) ||
          (source==="free" && !opts.keepList && sunAreas(this).length && /(?:^|;)\s*(?:farm(?:_all)?|harvest(?:_farm|_crops)?|water|pick_fruit|fish(?:ing)?|mine\s+(?:minecraft:)?(?:coal|\w+_ore))\b/i.test(commands))) {
        answer.command=""; answer.message=""; delete answer.steps; clearPersonalPlans(answer);
      }
    }
    if (!opts.keepList) this.commitment(me, answer, source);
    const lines = [answer.command, ...(Array.isArray(answer.steps) ? answer.steps : [])];
    const actions = lines.flatMap(x => String(x || "").split(";")).map(x => x.trim().replace(/^@/, "")).filter(Boolean);
    const failed = this.failedStores?.get(me);
    if (failed && source !== "player" && Date.now() - failed.at < 120_000 && failed.dim === this.bodyOf(me)?.dim && actions.some(x => {
      const chest = parseChestCommand(x);
      return chest?.mode === "store" && chest.at?.join(" ") === failed.dest;
    })) {
      this.engine.log("hub", me + ": skipped recently unavailable chest " + failed.dest);
      answer.command = ""; answer.message = ""; delete answer.steps;
      return;
    }
    const social = actions.some(x => FREE_ACTIVITY.test(x));
    if ((social && (actions.length !== 1 || !FREE_ACTIVITY.test(String(answer.command || "").trim()))) ||
        (source !== "player" && this.roams(me) && actions.some(x => /^(?:follow(?:_(?:and_)?(?:grab|collect|gather|pick))?\b|(?:collect|gather|grab|pick_up)_along\b|(?:clear_area|fill_holes|replace_blocks)\s+(?:around|look)\b)/i.test(x)))) {
      answer.command = ""; answer.message = ""; delete answer.steps;
      return;
    }
    if (answer.command && lines.length > 1 && this.mc().chestHand !== false && this.mc().modSteps !== false) {
      const batch = batchDeposits(lines);
      if (batch.length < lines.length) { answer.command = batch.shift(); answer.steps = batch; }
    }
    this.adoptLife(me, answer);
    if (String(answer.command || "").trim() && !opts.keepList) {
      const playerBusy = social && this.lastSource.get(me) === "player" && this.jobs.has(me) &&
        this.jobEnded?.get(me) !== this.jobs.get(me) && (Date.now() - (this.jobAt.get(me) || 0) < 30_000 || this.jobFragile(me));
      if (social && (playerBusy || this.bodyOf(me)?.busy || this.steps.get(me)?.list?.length || this.handBusy(me) || this.orders.get(me)?.kind === "follow")) {
        answer.command = ""; answer.message = ""; delete answer.steps;
        return;
      }
      if (source === "player") { this.moments.breaks.delete(me); this.moments.visits.delete(me); }
      if (source === "player" && !opts.keepList && !opts.scheduled) this.moments.social.interrupt(me,answer.command);
      this.lastSource.set(me, source);
    }
    let steps = answer.steps;
    delete answer.steps; delete answer.stuck;
    // v0.35: "follow" never ends, so a plan "follow Ari, then mine" stood still at follow (2026-11-27, 22:00-22:30):
    // follow with steps after it (or in the middle of the steps) becomes "come" (walk over, then go on)
    if (Array.isArray(steps) && steps.length && /^follow\b/i.test(String(answer.command || "").trim())) { answer.command = String(answer.command).trim().replace(/^follow\b/i, "come"); this.engine.log("hub", `${me}: "follow" with steps after it -> "come" (it ends when there)`); }
    if (Array.isArray(steps)) for (let i = 0; i < steps.length - 1; i++) if (/^follow\b/i.test(String(steps[i]).trim())) steps[i] = String(steps[i]).trim().replace(/^follow\b/i, "come");
    const cmd = String(answer.command || "").trim();
    if (/^stop\b/i.test(cmd)) { this.steps.delete(me); return; }
    if (this.mc().modSteps === false || !cmd) return;    // only talking / keep going: the running plan continues
    const old = this.steps.get(me);
    if (opts.keepList && old) {
      // v0.32: the helper changed the rest of the plan: steps done so far + the new rest = the new total
      if (steps) { const done = (old.total || old.list.length + 1) - old.list.length; old.list = steps; old.total = done + steps.length; }
      return;
    }
    // v0.155.0 (12-26 23:11, 23:17, 23:23): "goto 6 -60 -14" and then the same goto again: it arrived and set off once more
    const walk = (t) => String(t).trim().toLowerCase().replace(/\s+/g, " ");
    if (Array.isArray(steps)) steps = steps.filter((t, i) => !/^goto\b/.test(walk(t)) || walk(t) !== walk(i ? steps[i - 1] : cmd));
    if (Array.isArray(steps) && steps.length) this.steps.set(me, { list: steps, total: steps.length + 1, source, at: Date.now(), fails: 0, current: cmd });
    else this.steps.delete(me);                          // a new job without a plan replaces the old plan
  }
  /**
   * v0.32: plan progress, one entry per companion with a job of several steps ("2/4") or with the helper model
   * working on it. For the line above the hotbar and the hub's play screen.
   */
  progress() {
    const out = [];
    const showAll = this.mc().progressAll !== false;   // v0.66.1: every running job, not only plans of 2+ steps
    for (const c of this.embodied()) {
      const me = c.name.toLowerCase(), p = this.steps.get(me);
      const flash = this.doneFlash?.get(me), fix = this.fixingNow?.get(me);
      const fixing = Boolean(fix && Date.now() - fix.at < 90_000);
      const ended = p && this.jobEnded?.get(me) && this.jobEnded.get(me) === p.current && !fixing && !p.waitHand && !p.waitBuild;
      if (!ended && p && (p.total || 0) >= 2) {
        const total = Math.max(p.total, p.list.length + 1);
        out.push({ name: c.name, step: Math.max(1, total - p.list.length), total, cmd: String(p.current || this.jobs.get(me) || "").slice(0, 40), fixing });
      } else if (fixing) out.push({ name: c.name, step: 0, total: 0, cmd: String(fix.cmd || "").slice(0, 40), fixing: true });
      else if (flash && flash.until > Date.now()) out.push({ name: c.name, step: flash.total, total: flash.total, cmd: flash.cmd, done: true });
      else if (showAll && !this.isDismissed(me)) {
        // a single job (1/1) or a game-script hand (stairs, smelting, chests, building …) that is running right now
        const job = String(this.currentJob(me) || "");
        const hand = this.hands.get(me), build = this.building?.get(me);
        const running = this.handBusy(me) || this.engine.bodyBusy(c.name) === true ||
          this.singleWait.get(me)?.current === job || p?.idleAt ||
          (job && Date.now() - (this.jobAt.get(me) || 0) < 8000);
        if (!running || /^(follow|stop|idle|nothing)\b/i.test(job) && !hand && !build) continue;
        if (this.jobEnded?.get(me) === job && !hand && !build) continue;
        const label = build ? `build ${typeof build.bp === "string" ? build.bp : build.bp?.name || ""}`.trim() : hand && !/^(come|follow|sort|store)$/.test(hand.kind) && !job ? hand.kind : job || hand?.kind || "";
        if (!label || /^(follow|come)\b/i.test(label)) continue;
        out.push({ name: c.name, step: 1, total: 1, cmd: label.slice(0, 40), single: true });
      }
    }
    for (const row of out) {
      if (row.done || row.fixing) continue;
      const me = row.name.toLowerCase(), plan = this.steps.get(me) || this.singleWait.get(me);
      const work = this.hands.get(me) || this.building?.get(me);
      row.status = plan?.ready ? "다음 단계 준비" : work ? work.status || "게임 수신 대기" :
        plan?.retried && plan.idleAt ? "재시도 중" : plan?.idleAt || plan?.waitHand || plan?.waitBuild ? "완료 확인 중" :
        this.planAdvancing?.has(me) ? "다음 단계 시작" : "";
    }
    const m = this.match?.now;
    if (showAll && m?.phase === "prep" && m.prep) for (const c of this.embodied()) {
      const me=c.name.toLowerCase(), r=m.prep.get(me);
      if (!r || this.isDismissed(me) || out.some(x=>x.name===c.name)) continue;
      out.push({name:c.name,step:0,total:0,cmd:"경기 준비",status:r.running ? "계획 받는 중" :
        r.tries >= 3 ? "추가 지시 대기" : this.engine.bodyBusy?.(c.name) ? "진행 중" : "다음 작업 확인 중"});
    }
    return out;
  }
  /** v0.66.1: a job as short as it can be said above the hotbar ("mine deepslate_diamond_ore 4" -> "mine diamond_ore 4"). */
  shortCmd(cmd, max = 22) {
    let t = String(cmd || "").split(";")[0].trim().replace(/\b[a-z0-9_]+:(?=[a-z])/g, "").replace(/\bdeepslate_(?=\w+_ore\b)/g, "").replace(/\s+-?\d+\s+-?\d+(\s+-?\d+)?\b/, "").replace(/\s+/g, " ");
    return t.length > max ? t.slice(0, max - 1) + "…" : t;
  }
  progressText() {
    const list = this.progress();
    if (!list.length) return "";
    const one = (x, cmd) => `§b${x.name}§r ${!x.total && !x.fixing ? "준비" : ""}${x.done ? "§a✓ " : ""}${x.total ? `${x.step}/${x.total}` : ""}${x.fixing ? `${x.total ? " " : ""}§e보조 모델이 고치는 중${x.total || !cmd ? "" : `: ${cmd}`}§r` : cmd ? ` §7${cmd}§r` : ""}`;
    const visible = (t) => t.replace(/§./g, "").length;
    const budget = Math.max(60, Number(this.mc().progressWidth) || 110);
    for (const max of [40, 22, 14, 0]) {
      const t = list.map((x) => one(x, max ? this.shortCmd(x.cmd, max) : "")).join("  §8|§r  ");
      if (visible(t) <= budget || !max) return t;
    }
    return "";
  }
  /** v0.32: a plan of several steps ended well: "✓ 4/4" stays up for a few seconds. */
  planFinished(me, plan, cmd) {
    if (!plan || (plan.total || 0) < 2) return;
    this.doneFlash = this.doneFlash || new Map();
    this.doneFlash.set(me, { total: plan.total, cmd: String(cmd || plan.current || "").slice(0, 40), until: Date.now() + 8000 });
  }
  /** "project" / "place" / "prank" in an answer: remember them (the mod never sees these fields). */
  adoptLife(me, answer) {
    if (answer.facts) { this.engine.applyFacts?.(factChange(answer.facts)); delete answer.facts; }   // v0.100.0
    if (this.company(me)) clearPersonalPlans(answer);
    if (this.engine.modHunger?.()===false && RATIONS.test(answer.project?.set || "")) delete answer.project;
    const routine = answer.routine && this.moments.social.independent(me) ? answer.routine : null;
    delete answer.routine;
    const has = answer.project || answer.place || answer.prank || answer.bond || routine;
    const raw = { project: answer.project, place: answer.place, prank: answer.prank, bond: answer.bond, routine };
    // v0.61.4: a bond written with a name from the card ("Steve") is kept under the game name (Steve)
    if (raw.bond && typeof raw.bond === "object" && !Array.isArray(raw.bond)) {
      const out = {};
      for (const [n, v] of Object.entries(raw.bond)) { const low = String(n).trim().toLowerCase(); const c = this.embodied().find((x) => namesOf(x).some((a) => a.toLowerCase() === low)); out[c ? c.name : n] = v; }
      raw.bond = out;
    }
    delete answer.project; delete answer.place; delete answer.prank; delete answer.bond;
    if (!has) return;
    const who = this.embodied().find((c) => c.name.toLowerCase() === me)?.name || me;
    const life = this.store.life();
    // v0.38.2: "여기 우리집이야" names the place where the PLAYER is (11-29 00:31 Noor, 154 blocks off in the forest,
    // saved "Our House" at its own spot - a protected place in the middle of the woodcutting area)
    let at = this.posOf(who);
    const pl = this.playerLine, st = this.engine.stateRaw;
    if (raw.place && typeof raw.place === "object" && ![raw.place.x, raw.place.z].every((n) => Number.isFinite(Number(n))) && pl && Date.now() - pl.at < 180_000 && /(여기|이곳|요기|이 ?자리|\bhere\b|this (place|spot))/i.test(pl.text) && st && Number.isFinite(st.x)) at = { x: st.x, y: st.y, z: st.z, dim: st.dimension || at?.dim || "" };
    // v0.66.2 (12-14 17:49 Zero: "Yeah, got the bed" right after handing its wool away -> "Craft a bed 완료", then 20
    // minutes of walking to its hut to place a bed it never had): a "craft / make / get X" milestone counts only when X
    // is in its pockets (or already in its house)
    if (raw.project && typeof raw.project==="object" && this.mc().milestoneCheck !== false) {
      raw.project.done=[].concat(raw.project.done || []).filter(v=>typeof v==="number" || typeof v==="string").map(Number).filter(n=>Number.isInteger(n) && n>0);
      const p = life.projects?.[me], inv = this.bodyOf(who)?.inv;
      if (p?.parts?.length && raw.project.done.length) {
        const houses = this.knownHouses(who);
        const stage=this.engine.deckReady?.() && platformWork(life,who,this.bodyOf(who)?.dim);
        if (stage) raw.project.done=raw.project.done.filter(n=>n!==stage.index+1);
        raw.project.done = raw.project.done.filter(n => {
          const text = p.parts[n - 1]?.text || "", bp = houseMilestone(text);
          if (!bp || !/\b(build|construct|finish)\b|짓|완성|건설/i.test(text)) return true;
          const site = houses.find(h => h.bp === bp);
          return this.building?.get(me)?.bp !== bp && (!site || site.built);
        });
      }
      if (p?.parts?.length && inv && typeof inv === "object") {
        const room = this.rooms?.get(me);
        raw.project.done = raw.project.done.filter((n) => {
          const text = String(p.parts[Number(n) - 1]?.text || "");
          const word = milestoneItem(text);
          if (!word || p.parts[Number(n) - 1]?.done) return true;
          const has = Object.entries(inv).some(([k, c]) => c > 0 && itemMatches(k, word)) || (room?.found || []).some((f) => itemMatches(f, word));
          if (!has) {
            this.engine.log("hub", `${who}: milestone "${text}" not marked done - no ${word} in its pockets or house`);
            this.engine.hubNote(who, `(not done) "${text}" is not done: you carry no ${word}. Do not say you have it; make or get it first.`, 60_000);
          }
          return has;
        });
      }
      if (raw.project.finish===true && p?.parts?.some((part,i)=>!part.done && !raw.project.done.includes(i+1))) {
        delete raw.project.finish;
        delete raw.project.set;
        this.engine.log("hub",who+": kept project open, milestones still outstanding");
      }
    }
    const notes = applyLife(life, who, raw, at, newId);
    if (!notes.length) return;
    this.store.saveLife();
    this.engine.emit("life", { life: this.store.life() });
    for (const text of notes) this.engine.add({ kind: "event", type: "note", text });
  }
  /** Where a companion stands: the game script's export first, else its last status from the mod. */
  posOf(name) {
    const k = String(name || "").toLowerCase();
    const b = (this.engine.stateRaw?.companions || []).find((c) => String(c.name || "").toLowerCase() === k);
    if (b && Number.isFinite(b.x)) return { x: b.x, y: b.y, z: b.z, dim: b.dim || this.engine.stateRaw?.dimension || "" };
    const m = /at x=(-?\d+) y=(-?\d+) z=(-?\d+)/.exec(this.status.get(k)?.text || "");
    return m ? { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]), dim: "" } : null;
  }
  modeFor(c) { return modeOf(c, this.mc()); }
  /** Role rules for everyone in the list, grouped by role (stable text). */
  roleBlock(chars, user, nick) {
    const by = new Map();
    for (const c of chars) { const m = this.modeFor(c); if (!by.has(m)) by.set(m, []); by.get(m).push(c.name); }
    const out = [];
    for (const [m, names] of by) {
      out.push(chars.length > 1 ? `- Role "${m}" (${MODES[m]}) - ${names.join(", ")}:` : "");
      out.push(...modeRules(m, user, nick, this.mc()).map((t) => (chars.length > 1 ? "  " + t : t)));
    }
    return out.filter(Boolean);
  }

  /**
   * "Coming to you now!" with an empty command (seen often in the 2026-11-17 run): the companion said it but nothing
   * moved it. When it is not on a job that needs it elsewhere, the hub adds the follow it forgot.
   */
  comingBack(name, answer) {
    if (String(answer.command || "").trim() || !saysComing(answer.message) || this.trip.blocked(name)) return;
    const me = name.toLowerCase(), job = this.jobs.get(me) || "";
    if (/^follow\b/i.test(job) || this.handBusy(me) || this.engine.bodyBusy(name) === true) return;
    const nick = this.engine.gameStatus?.playerName || this.mc().playerName || "";
    if (!nick) return;
    answer.command = `follow ${nick}`;
    this.engine.log("hub", `${name} said it is coming but sent no command -> follow ${nick}`);
  }
  /**
   * v0.66.1 (12-13 run: "Heading back to base to start building my Champion Hut", "I'm on it. Smelting my own batch up
   * here", "going straight for diamond chestplate next" - all with command "", and the speaker stood still): an idle
   * companion that says it is doing / about to do something owes that step; idleWatch has the helper model turn its
   * own words into commands as soon as the player pauses. Questions and offers ("want me to …?") do not count.
   */
  checkAnnouncement(name,a,source) {
    if (source==="player" || a.later || a.__hand || a.__build || a.command || !a.message ||
        this.engine.packProfile?.()?.id!=="sunlit" || this.handBusy(name) || this.engine.bodyBusy?.(name)!==false) return;
    const line=a.message.replace(/\[bl:[a-z_]+\]/gi,"").trim();
    if (!OFFER_RE.test(line) && (DOING_RE.test(line) || (ANNOUNCE_RE.test(line) &&
        /\b(?:get|make|build|craft|mine|collect|smelt|harvest|farm|fish|grab|gather|bring|chop|head|heading)\b|수확|채집|만들|캐러|가져|지으|하러/i.test(line)))) a.message="";
  }
  saidNoCommand(name, answer) {
    if (String(answer.command || "").trim() || this.mc().owedWork === false) return;
    const msg = String(answer.message || "").replace(/\[bl:[a-z_]+\]/gi, " ").replace(/\s+/g, " ").trim();
    if (!msg || !(ANNOUNCE_RE.test(msg.replace(LET_ME_KNOW_RE, "")) || DOING_RE.test(msg))) return;   // "coming" ones got their follow from comingBack (command set)
    if (OFFER_RE.test(msg)) return;
    const me = name.toLowerCase();
    const c = this.embodied().find((x) => x.name.toLowerCase() === me);
    if (!c || this.isDismissed(me)) return;
    const job = String(this.jobs.get(me) || "");
    if (/^follow\b/i.test(job) && !this.looseFollower(c)) return;      // following because it was asked: talk is fine
    if (this.handBusy(me) || this.building?.has(me) || this.steps.get(me)?.list?.length || this.engine.bodyBusy(name) !== false) return;
    if (this.moments.resting(me) || this.match?.busy(me)) return;
    this.owe(name, { why: "said it, no command", said: msg });
  }

  /**
   * v0.46: does something after a "smelt" need what comes out of the furnace? Then the companion waits there (the mod's
   * smelt); otherwise the hub's smelt-and-go runs. Later commands in the chain and the planned steps both count.
   */
  smeltNeeded(me, rest, item) {
    const out = Object.entries(SMELT_FROM).find(([, v]) => v === item)?.[0] || item.replace(/^raw_/, "").replace(/_ore$/, "");
    const list = [...(rest || []), ...(this.steps.get(me)?.list || [])];
    return list.some((c) => {
      const t = String(c || "").trim().toLowerCase();
      if (/^(craft|build|equip|give|drop|deposit|store|enchant|trade|place|smith|upgrade)\b/.test(t)) return true;
      if (/^smelt\b/.test(t)) return false;   // another smelt is loaded the same way after this one
      if (/^(get|make)\b/.test(t) && (t.includes(out) || SMELT_USE_RE.test(t))) return true;
      return t.includes(out);
    });
  }

  /** After the hub took over parts of the command (tp, direct give), the mod may have nothing left to run and would never report back: start the next planned step now. */
  fillFromSteps(name, answer, hadCommand) {
    const me = name.toLowerCase();
    for (let i = 0; i < 12 && hadCommand && !String(answer.command || "").trim(); i++) {
      const p = this.steps.get(me);
      // a build (v0.23: or a chest / levelling hand) runs in the game script for a while: the next steps wait for its note
      if (answer.__build) { if (p) p.waitBuild = true; break; }
      if (answer.__hand) { if (p) p.waitHand = true; break; }
      if (!p?.list.length) break;
      answer.command = p.list.shift();
      this.stats.fromSteps = (this.stats.fromSteps || 0) + 1;
      this.hubCommands(name, answer, null, p.source);
    }
    const p = this.steps.get(me);
    if (p && answer.command) p.current = answer.command;
  }

  /** v0.51.0: does the hub fell trees for the companions (hubChop: "pack" = where the pack has a tree-felling mod)? */
  chopOn() {
    const v = String(this.mc().hubChop ?? "pack");
    if (v === "off" || v === "false") return false;
    if (v === "on" || v === "true") return true;
    // v0.51.1: packProfile() gives { id, name, auto } - the switches are in PACK_PROFILES (22:5x: never on, the mod's mine ran)
    try { const pr = this.engine.packProfile?.(); return Boolean(pr && (pr.treeFell || PACK_PROFILES[pr.id]?.treeFell)); } catch { return false; }
  }
  /** v0.53.0: a farm command -> the game script's farm op { jobs, seed, box | around, replant } */
  farmOp(name, cmd, rest) {
    const t = String(rest || "").toLowerCase();
    const valley=cmd==="farm" && sunFarmArgs(t);
    if (valley) {
      if (this.engine.packProfile?.()?.id!=="sunlit") return {error:"Sunlit Valley only"};
      return {op:"farm",name,around:12,...valley};
    }
    const JOB = { harvest: /\b(harvest|crops?|수확)\b/, plant: /\b(plant|seeds?|sow|심)/, water: /\b(water|watering|물)/, fruit: /\b(fruit|fruits|과일)\b/, cane: /\b(cane|sugar_cane|bamboo|cactus|사탕수수)\b/, sprinklers: /\b(sprinklers?|스프링클러)\b/ };
    let jobs = [];
    const by = { farm_all: ["harvest", "plant", "water", "fruit", "cane"], harvest_crops: ["harvest"], harvest: ["harvest"], harvest_farm: ["harvest"], plant_crops: ["plant"], plant: ["plant"], plant_seeds: ["plant"], plant_farm: ["plant"], water_crops: ["water"], water: ["water"], pick_fruit: ["fruit"], harvest_fruit: ["fruit"], harvest_cane: ["cane"], cut_sugar_cane: ["cane"], place_sprinklers: ["sprinklers"], sprinklers: ["sprinklers"] };
    if (cmd === "farm") { jobs = Object.keys(JOB).filter((k) => JOB[k].test(t)); if (!jobs.length || /\ball\b/.test(t)) jobs = ["harvest", "plant", "water", "fruit", "cane"]; }
    else { jobs = by[cmd] || ["harvest"]; for (const k of Object.keys(JOB)) if (k !== "sprinklers" && JOB[k].test(t) && !jobs.includes(k)) jobs.push(k); }
    const area = this.blockArea(t.replace(/\b(all|harvest|plant|water|fruit|cane|seeds?|with)\b/g, " "));
    if (area.error) return { error: area.error };
    const op = { op: "farm", name, jobs, replant: this.mc().farmReplant !== false };
    if (area.box) op.box = area.box; else op.around = Math.max(2, Math.min(24, area.around || 12));
    // the seed (plant) or sprinkler kind: "seed <x>", or an item word that is not a job word
    const sw = /\bseeds?\s+([a-z0-9_:]+)/.exec(t) || /\b([a-z0-9_]+:[a-z0-9_]+|[a-z_]+_(?:seeds?|sprinkler))\b/.exec(t);
    if (sw && (jobs.includes("plant") || jobs.includes("sprinklers"))) op.seed = sw[1].replace(/^minecraft:/, "").replace(/_seeds?$/, "");
    else if (jobs.includes("plant")) {   // "plant_farm wheat=16", "plant carrot": a bare crop word
      const w = t.replace(/=\s*\d+/g, " ").replace(/\b(all|harvest|plant|water|fruit|cane|seeds?|with|area|marked|around|here|radius|r)\b|-?\d+/g, " ").trim().split(/\s+/).find((x) => /^[a-z][a-z0-9_:]*$/.test(x));
      if (w) op.seed = w.replace(/^minecraft:/, "");
    }
    return op;
  }
  /** v0.51.0: "get oak_log 16" / "chop birch 8" / "chop" -> the game script's felling op */
  chopOp(name, word, num) {
    const w = String(word || "").toLowerCase().replace(/^minecraft:/, "").trim();
    let want = null;
    if (w && !/^(logs?|wood|woods|tree|trees|나무|통나무|원목)$/.test(w)) {
      const base = w.replace(/^([a-z0-9_]+:)/, "").replace(/_(log|stem|wood|hyphae)$/, "");
      if (/^[a-z0-9_]+$/.test(base)) want = `(^|:)${base}_(log|wood|stem|hyphae)$`;
    }
    const me = String(name).toLowerCase();
    return { op: "chop", name, n: Math.max(1, Math.min(128, Number(num) || 16)), want, force: this.lastSource.get(me) === "player" };
  }

  /** A word from a command -> { kind: "player"|"companion", name } or null. */
  resolve(word) {
    const w = String(word || "").trim().replace(/^@/, "").toLowerCase();
    if (!w) return null;
    const nick = String(this.engine.gameStatus?.playerName || this.mc().playerName || "").toLowerCase();
    const user = String(this.store.config.userName || "").toLowerCase();
    if ((nick && w === nick) || (user && w === user) || ["owner", "me", "player", "@p"].includes(w)) return { kind: "player", name: this.engine.gameStatus?.playerName || this.mc().playerName || this.store.config.userName || w };
    for (const c of this.embodied()) {
      const names = [c.name, ...String(c.aliases || "").split(/[,，、\n]/)].map((t) => t.trim().toLowerCase()).filter(Boolean);
      if (names.includes(w)) return { kind: "companion", name: c.name };
    }
    return null;
  }
  guard(name, ms = 45_000) { this.guards.set(String(name).toLowerCase(), Date.now() + ms); }

  /**
   * Commands the hub carries out itself (the mod never sees them): tp_to / tp_bring, and "give" as a direct hand-over.
   * Works on a ";" chain; what is left goes to the mod. Returns the answer with its command rewritten.
   */
  hubCommands(name, answer, exploreGroup = null, source = "player") {
    if (source!=="player" && this.recoveringTask(name.toLowerCase(),answer.command)) {
      answer.command=""; answer.message=""; delete answer.steps;
      this.steps.delete(name.toLowerCase());
      return answer;
    }
    const parts = String(answer.command || "").split(";").map((t) => t.trim()).filter(Boolean);
    if (!parts.length) return answer;
    const mc = this.mc(), keep = [], me = name.toLowerCase();
    // v0.23: a hand that runs in the game script for a while (build, chest, levelling): what came after it in the
    // ";" chain has to wait for it (it went to the mod at once before, e.g. crafting before the ingots were taken out).
    let deliveryFailed = false;
    const request = op => {
      const id = this.engine.pushOp(op);
      if (id === 0) deliveryFailed = true;
      return id;
    };
    const later = (rest) => {
      if (!rest.length) return;
      const p = this.steps.get(me) || { list: [], source: this.lastSource.get(me) || "auto", at: Date.now(), fails: 0 };
      const done = Math.max(0, (p.total || 1) - p.list.length - 1);
      p.list = [...rest, ...p.list].slice(0, 14);
      p.total = done + p.list.length + 1;
      p.current ||= parts[0];
      this.steps.set(me, p);
    };
    let dispatched;
    const hand = (kind, info) => {
      const job = this.hands.get(me);
      if (info?.id && job?.id===info.id) job.recoveryCommand = dispatched;
      Object.defineProperty(answer, "__hand", { value: { kind, ...info }, configurable: true, enumerable: false, writable: true });
    };
    for (let i = 0; i < parts.length && !deliveryFailed; i++) {
      dispatched = parts[i];
      // Observe a walk separately, including on resume. No later action before arrival.
      if (keep.length && (/^@?goto\b/i.test(parts[i]) || keep.some(s=>/^goto\b/i.test(s)))) {
        later(parts.slice(i));
        break;
      }
      // Keep the common recipe names out of fuzzy catalog matching (e.g. chest -> a mod chest).
      const basic = /^(get|make|craft)\s+(?:(\d+)\s+)?(?:minecraft:)?((?:[a-z_]+[ _])?beds?|chests?)(?:\s+(\d+))?$/i.exec(parts[i]);
      let part = basic ? [basic[1],basic[3].replace(" ","_"),basic[2] || basic[4]].filter(Boolean).join(" ") : this.fixCommand(name, parts[i]), m;
      if (basic && keep.length) { later(parts.slice(i)); break; }
      part = this.gotoStand(name, part);   // v0.66.2
      // PlayerEngine may wait indefinitely on "get" for the modded rod.
      // Prefer a real, recently seen rod. An explicit craft stays a craft.
      if (mc.chestHand!==false && (m=/^@?get\s+((?:[\w.-]+:)?lava_fishing_rod)(?:\s+(\d+))?$/i.exec(part))) {
        const body=this.bodyOf(name), id=m[1].toLowerCase(), n=Number(m[2])||1;
        const matches=k=>k===id || (id==="lava_fishing_rod" && k.endsWith(":"+id));
        const held=Object.entries(body?.inv||{}).reduce((sum,[k,count])=>sum+(matches(k)?Number(count):0),0);
        if (held>=n) continue;
        const stock=this.knownStorage(name,body).flatMap(({c})=>Object.keys(c.items||{}).filter(k=>matches(k) && c.items[k]>=n-held))[0];
        if (stock) part="take "+stock+" "+(n-held);
      }
      const valley=this.engine.packProfile?.()?.id==="sunlit";
      const clean=part.replace(/^@/,"");
      { const old = source !== "player" && this.otherWorldWalk(clean);
        if (old) {
          this.engine.log("hub", `${name}: "${part}" dropped (${old.name} is in another world)`);
          this.engine.hubNote(name, `(new world) ${old.name} is not in this world. Stay around here and work with what you see.`, 0);
          continue;
        } }
      if (this.creative() && mc.allowBuild !== false && (m = /^(?:get|craft|make)\s+(?:minecraft:)?([a-z_]+)(?:\s+(\d+))?\s*$/i.exec(clean)) && FREE_ITEM_RE.test(m[1].toLowerCase())) {
        const item = m[1].toLowerCase(), have = Number(this.bodyOf(name)?.inv?.[item]) || 0, n = Math.max(0, Math.min(/_bed$/.test(item) ? 1 : 16, Number(m[2]) || 1) - have);
        if (!n) { this.engine.log("hub", `${name}: "${part}" dropped (carries it already)`); continue; }
        if (this.giveFree(name, item, n)) { this.stats.hubActs++; continue; }
      }
      // v0.134.0: nobody goes mining for blocks that are free (12-26 03:15 "mine logs 16" on a flat creative world); the player's own request stays
      if (source !== "player" && this.creative() && mc.allowBuild !== false) {
        const g = /^(?:mine|get|craft)\s+(?:minecraft:)?([a-z_]+)(?:\s+\d+)?\s*$/i.exec(clean);
        if (g && (PLAN_BLOCK_RE.test(g[1].toLowerCase()) || RICH_BLOCK_RE.test(g[1].toLowerCase())) && !/^(?:crafting_table|furnace|smoker|chest|barrel|white_bed)$/i.test(g[1])) {
          this.engine.log("hub", `${name}: "${part}" dropped (creative world: blocks are free)`);
          if (Date.now() - ((this.creativeTold ||= new Map()).get(me) || 0) > 5 * 60_000) {
            this.creativeTold.set(me, Date.now());
            this.engine.hubNote(name, "(creative) No gathering needed: blocks are free in this world. Give build_plan (your own design) or build <blueprint> right away.", 0);
          }
          continue;
        }
      }
      if (this.engine.stateRaw?.dimension==="society:skull_cavern" && /^(?:mine|dig_block|clear_area|flatten)\b/i.test(clean)) continue;
      if (HUNT_TARGET.test(clean) || (valley && STOCK_HUNT.test(clean))) {
        this.steps.delete(me);
        this.engine.log("hub",name+": prevented livestock hunt ("+clean+")");
        this.engine.hubNote(name,"(farm safety) No hunting or native food/meat tasks. Use food you carry, farm harvest, fish, or farm shear with magic shears. Ask for missing supplies.",0);
        answer.message="";
        break;
      }
      if (/^(?:attack|kill|hunt|fight)\s+(?:minecraft:)?phantom\b/i.test(part)) {
        this.engine.log("hub", name+": skipped an airborne phantom chase");
        continue;
      }
      const activity = FREE_ACTIVITY.exec(parts[i]);
      if (activity) {
        const action = activity[1].toLowerCase();
        const choice = parts.length === 1 ? this.moments.play(name, action, activity[2].trim()) : null;
        this.steps.delete(me);
        if (choice === null) {
          this.engine.log("hub", `${name}: ${action} skipped (unavailable here)`);
          answer.message = "";
        }
        if (!choice) break;
        part = choice;
      }
      // v0.59.3 (before the hand stops: challenging someone does not stop the felling / farming): a companion starts a contest itself ("contest log 10 with Steve" / "with everyone")
      if ((m = /^(contest|challenge|bet|race)\b\s*(.*)$/i.exec(part)) && this.moments) {
        if (this.engine.packProfile?.()?.id === "sunlit" && /^(?:minecraft:)?(?:coal|ores?|mining|\w+_ore|석탄|광물|광석)(?:\s|$)/i.test(m[2]) &&
            !(Date.now() - (this.playerLine?.at || 0) < 60000 && /coal|ore\b|ores\b|석탄|광물|광석/i.test(this.playerLine.text))) {
          answer.message = "";
          continue;
        }
        const r = this.companionContest(name, m[2]);
        this.engine.log("hub", `${name}: "${part}" -> ${r}`);
        this.stats.hubActs++;
        continue;
      }
      // v0.51.0: a new command while the hub fells trees for this companion ends the felling first
      if (this.hands.get(me)?.kind === "explore" && /^(?:stop|follow|goto|mine|get|craft|chop|build|fish|dig_stairs|dig_tunnel|farm|attack|smelt|come)\b/i.test(part)) {
        const old = this.hands.get(me);
        this.engine.pushOp({ op: "exploreStop", name, previous: old.id, stay: true, replaced: !/^stop\b/i.test(part) });
        this.hands.delete(me);
      }
      if (this.hands.get(me)?.kind === "chop" && !CHOP_CMD_RE.test(part)) { this.engine.pushOp({ op: "chopStop", name }); this.hands.delete(me); }
      // v0.51.1 (12-08 22:47-22:53 Steve: the clear kept walking it back every few seconds while the mod mined birches -
      // nothing got done): a new job while the game script clears for this companion ends the clear first
      if (this.hands.get(me)?.kind === "farm" && !BLOCKS_KEEP_RE.test(part) && !FARM_CMD_RE.test(part)) { this.engine.pushOp({ op: "farmStop", name }); this.hands.delete(me); }   // v0.53.0
      if (this.hands.get(me)?.kind === "blocks" && this.hands.get(me).mode === "clear" && !BLOCKS_KEEP_RE.test(part)) {
        this.engine.pushOp({ op: "blocksStop", name }); this.hands.delete(me);
        this.engine.log("hub", `${name}: "${part}" -> the clear it was doing stopped first`);
      }
      // v0.46.5: a step with a broken number in it ("goto undefined undefined undefined", 12-05 04:00) never reaches the mod
      if (/^(goto|tp|tp_pos|dig_block|place|build\w*|mine_at)\b/i.test(part) && /(^|\s)(undefined|NaN|null|Infinity)(\s|$)/.test(part)) { this.engine.log("hub", `${name}: "${part}" dropped (broken coordinates)`); continue; }
      // v0.43: "agentic sort the chests" (11-30 00:17 Alex, nothing happened) -> the hub's sort
      if (/^agentic\b/i.test(part) && SORT_ASK_RE.test(part) && !SORT_NOT_RE.test(part)) { this.engine.log("hub", `${name}: "${part}" -> sort_chests`); part = "sort_chests"; }
      const ground = /^(?:mine|get|collect|gather)\s+(?:minecraft:)?(stone|cobblestone|deepslate|cobbled_deepslate|dirt|grass_block|sand|red_sand|gravel|clay|andesite|diorite|granite|tuff|[a-z_]+_ore)(?:\s+\d+)?$/i.exec(part);
      const miner = ground && this.bodyOf(name);
      if (miner?.settlement) {
        const item = ground[1].toLowerCase();
        const zones = this.gatherAvoid().map(z => ({ ...z, r: z.r + 40 }));
        const site = this.res?.find(item, miner, { avoid: zones }).find(s => !s.across && s.dist >= 64 && !this.res.chunkAt(miner.dim, s.x, s.z)?.village);
        if (site && site.dist <= 220) {
          const amount = Number(/\s(\d+)$/.exec(part)?.[1]) || 1;
          const atSite = item === "cobblestone" || item === "cobbled_deepslate" ? mineLine(item, site.block, amount) : part;
          later([atSite, ...parts.slice(i + 1)]);
          keep.push(`goto ${site.x} ${site.z}`);
          break;
        }
        // v0.42.1: no known site outside -> it goes ahead here; the game script's village ground guard keeps the open
        // ground (top three layers under the sky) from being dug, so only cliff / hillside faces and what is under
        // them can be mined (GPT's v0.42.0 stopped the job instead, and the companion stood around)
        this.engine.log("hub", `${name}: "${part}" near the village, no known site outside -> goes ahead (open ground is guarded)`);
      }
      // v0.41.2: "get <log / dirt / sand / gravel> n" -> "mine …": PlayerEngine's get searched for unreachable logs for
      // minutes, logging ~20 "EllieGPS … sufficiency=0" lines a second (11-29 22:51-22:56: get oak_log 64, the server
      // lagged); mine fails fast ("no matching block within range") and the hub's planner moves it
      // v0.47.1 (12-05 17:12 Alex's "get water_bucket 1" broke the base floor over the water under it): the hub fills
      // buckets - water / lava outside the base and the houses, the blocks around it left alone
      if (mc.hubBucket !== false && (m = /^get\s+(?:minecraft:)?(water|lava)_bucket(?:\s+(\d+))?\s*$/i.exec(part))) {
        const liquid = m[1].toLowerCase(), n = Math.max(1, Math.min(4, Number(m[2]) || 1));
        if (this.dupOp(`bucket|${me}`, 20_000)) continue;
        const id = request({ op: "bucket", name, liquid, n });
        if (!id) break;
        this.hands.set(me, { kind: "bucket", id, at: Date.now() });
        hand("bucket",{id});
        later(parts.slice(i+1));
        this.stats.hubActs++;
        this.engine.log("hub", `${name}: "${part}" -> the hub fills the bucket (${liquid} outside the base and the houses)`);
        break;
      }
      if (/^(chop_stop|stop_chop)\b/i.test(part)) { this.engine.pushOp({ op: "chopStop", name }); this.hands.delete(me); continue; }
      if ((m = CHOP_CMD_RE.exec(part)) && this.chopOn()) {
        const op = this.chopOp(name, m[1] || m[2], m[3]);
        const far = this.chopWalk(name, part, m[1] || m[2], source);
        if (far) { parts.splice(i, 1, ...far); i--; continue; }
        if (this.dupOp(`chop|${me}`, 20_000)) continue;
        const id = request(op);
        if (id) {
          this.hands.set(me, { kind: "chop", id, at: Date.now(), word: m[1] || m[2] || "", n: op.n, source });
          this.jobs.set(me, part);
          hand("chop", { id });
          this.stats.hubActs++;
          this.engine.log("hub", `${name}: "${part}" -> the hub fells trees from the bottom (${op.n} logs${op.want ? `, ${m[1] || m[2]}` : ""})`);
          later(parts.slice(i + 1));
          break;
        }
        continue;
      }
      if (mc.getToMine !== false && (m = /^get\s+(?:minecraft:)?([a-z_]+_(?:log|stem)|dirt|sand|red_sand|gravel)(?:\s+(\d+))?\s*$/i.exec(part))) {
        const nw = `mine ${m[1].toLowerCase()} ${Number(m[2]) || 16}`;
        this.engine.log("hub", `${name}: "${part}" -> "${nw}" (get searches for minutes and lags the game; mine fails fast)`);
        part = nw;
      }
      // v0.45 (12-04 17:50 game crash, Zuri "fish"): PlayerEngine's own fishing bobber (playerengine:custom_fishing_bobber)
      // has no client renderer at all - the moment one is in sight the game closes (NullPointerException "entityrenderer
      // is null"). The game script now stops that bobber from appearing; the hub does not run "fish" either, unless
      // switched on again (modFishing) once the mod is fixed.
      if (/^(fish(?:ing)?|fish_stop|stop_fishing)\b/i.test(part) && mc.modFishing !== true) {
        if (/^(fish_stop|stop_fishing)\b/i.test(part)) { this.engine.pushOp({ op: "fishStop", name }); this.hands.delete(me); continue; }
        if (mc.hubFishing === false) {
          this.engine.log("hub", `${name}: "${part}" dropped (the mod's fishing bobber crashes the game client; hub fishing is off)`);
          this.engine.hubNote(name, `(no fishing) Fishing is switched off. Pick something else (try farm harvest or ask for food).`, 0);
          continue;
        }
        const n = Math.max(1, Math.min(64, Number((/\b(\d+)\b/.exec(part) || [])[1]) || 10));
        if (source!=="player" && fishSpotFailed(this,me)) {
          this.engine.log("hub",name+": waiting for a different fishing spot");
          this.steps.delete(me);answer.message="";break;
        }
        if (this.dupOp(`fish|${me}`, 20_000)) continue;
        // v0.170.0: "fish 5 lava" / "fish 5 water"; without a word the game script goes by the rod and the place
        const liquid = /lava|용암/i.test(part) ? "lava" : /\bwater\b/i.test(part) ? "water" : "";
        const id = request({ op: "fish", name, n, ...(liquid && { liquid }) });
        if (!id) { this.steps.delete(me); this.opSeen?.delete(`fish|${me}`); answer.message = ""; break; }
        this.hands.set(me, { kind: "fish", id, at: Date.now(), n, lava: liquid === "lava", sun:answer.__sun===true });
        if (answer.__sun) markSunWork(this,["fish"]);
        hand("fish", { id });
        later(parts.slice(i + 1));
        this.stats.hubActs++;
        this.engine.log("hub", `${name}: "${part}" -> the hub's ${liquid === "lava" ? "lava " : ""}fishing (${n})`);
        break;
      }
      if (mc.houseSignFix !== false && (m = /^place_sign\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+(up|down|north|south|east|west)\b\s*(.*)$/i.exec(part))) {
        const face = m[4].toLowerCase(), v = { up: [0, 1, 0], down: [0, -1, 0], north: [0, 0, -1], south: [0, 0, 1], east: [1, 0, 0], west: [-1, 0, 0] }[face];
        const sx = Number(m[1]) + v[0], sy = Number(m[2]) + v[1], sz = Number(m[3]) + v[2];
        const h = this.houseAt(sx, sy, sz);
        if (h) {
          const { item, lines } = signArgs(m[5]);
          this.engine.pushOp({ op: "houseSign", name, box: h.box, door: h.door || 0, facing: h.facing || "", item, lines, dim: h.dim || "" });
          this.hands.set(me, { kind: "sign", at: Date.now() });
          this.stats.hubActs++;
          this.engine.log("hub", `${name}: "${part.slice(0, 80)}" would stand inside ${h.name} -> on the front wall beside the door (game script)`);
          continue;
        }
      }
      if (mc.signText !== false && (m = /^place_sign\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+(up|down|north|south|east|west)\b\s*(.*)$/i.exec(part))) {
        const v = { up: [0, 1, 0], down: [0, -1, 0], north: [0, 0, -1], south: [0, 0, 1], east: [1, 0, 0], west: [-1, 0, 0] }[m[4].toLowerCase()];
        const { lines } = signArgs(m[5]);
        if (lines.some(Boolean)) {
          this.engine.pushOp({ op: "signText", name, x: Number(m[1]) + v[0], y: Number(m[2]) + v[1], z: Number(m[3]) + v[2], lines, dim: this.bodyOf(name)?.dim || "" });
          this.engine.log("hub", `${name}: the sign's text (${lines.filter(Boolean).join(" / ").slice(0, 60)}) is written by the game script once it stands`);
        }
      }
      if ((m = /^(?:get|craft)\s+([a-z0-9_.:-]+)(?:\s+(\d+))?\s*$/i.exec(part)) && this.engine.packProfile?.()) {
        const pc = this.packCraft(name, m[1], Number(m[2]) || 1);
        if (pc?.drop) continue;
        if (pc?.list?.length) { keep.push(pc.list[0]); later([...pc.list.slice(1), ...parts.slice(i + 1)]); break; }
      }
      {
        const ct = /^(?:get|craft)\s+(?:minecraft:)?crafting_table(?:\s+(\d+))?\s*$/i.exec(part);
        if (ct && mc.tableGuard !== false) {
          const b = this.bodyOf(name), said = [this.playerLine].filter((x) => x && Date.now() - x.at < 180_000).map((x) => String(x.text || "")).join(" ");
          const near = b && tablesNear(this.engine.stateRaw, b, 16)[0];
          const asked = this.lastSource.get(me) === "player" && /작업대|crafting.?table|table/i.test(said);
          const carryNeed = [...parts.slice(i + 1), ...(this.steps.get(me)?.list || [])].some((c) => /^(build|place|give|deposit|store|furnish)\b/i.test(c));
          if (near && !asked && !carryNeed) {
            this.engine.log("hub", `${name}: "${part}" dropped (a crafting table stands at ${near.x} ${near.y} ${near.z}, ${Math.round(dist3(near, b))} blocks away)`);
            this.engine.hubNote(name, `(table here) No new crafting table needed: one stands at x=${near.x} y=${near.y} z=${near.z}, ${Math.round(dist3(near, b))} blocks from you, and a craft walks to it by itself. If a craft failed, the table was not the reason.`, 0);
            continue;
          }
        }
      }
      // The pack also has reverse recipes using vertical slabs or a portable crafting table.
      const plain = /^(get|craft|make)\s+(?:minecraft:)?(smoker|crafting_table|oak_slab|birch_slab)(?:\s+(\d+))?$/i.exec(part);
      if (plain && this.engine.packProfile?.()?.id==="sunlit") {
        if (keep.length) { later(parts.slice(i)); break; }
        const item=plain[2].toLowerCase(), inv=this.bodyOf(name)?.inv || {};
        const owned=Number(inv[item] || inv["minecraft:"+item] || 0);
        const n=(Number(plain[3])||1) - (plain[1].toLowerCase()==="get" ? owned : 0);
        if (n<=0) continue;
        const plan=companionHubWoodPlan(inv,item,n);
        if (plan) {
          const id=request({op:"makeWood",name,item,n});
          if (id) {
            this.hands.set(me,{kind:"craft",id,at:Date.now(),before:{...inv},output:item,n:plan.n});
            hand("craft",{id});
            later(parts.slice(i+1));
            break;
          }
        } else if (item==="smoker") {
          // The normal recipe planner can still fetch missing materials.
          if (source!=="player" && !this.handBusy(me) && !this.storageHas("furnace") && !inv.furnace) {
            this.engine.hubNote(name,"(craft failed) Need a furnace and four logs per smoker. Get the furnace first.",60000);
            this.steps.delete(me); answer.message=""; break;
          }
        } else if (n<=(item==="crafting_table" ? 8 : 60)) {
          const cost=item==="crafting_table" ? 4*n : Math.ceil(n/6)*3;
          const accepts=id=>!!companionHubWoodPlan({[id]:4},item,1);
          const id=!this.handBusy(me) && this.craftSupply(name,inv,"",cost,accepts);
          if (id) {
            hand("take",{id});
            later([part,...parts.slice(i+1)]);
          } else {
            const kind=item==="crafting_table" ? "wood" : item.split("_")[0];
            this.engine.hubNote(name,"(craft failed) Need "+cost+" "+kind+" planks in total for "+item+". Gather matching wood first. Do not use a reverse recipe.",0);
            this.steps.delete(me);
          }
          break;
        }
      }
      {
        const cm = mc.chestHand !== false && /^(?:get|craft|make)\s+(?:minecraft:)?chests?(?:\s+(\d+))?\s*$/i.exec(part);
        if (cm) {
          const k = Math.max(1, Math.min(8, Number(cm[1]) || 1)), inv = this.bodyOf(name)?.inv || this.inventoryOf(name) || {};
          const w = woodOf(Object.fromEntries(Object.entries(inv).filter(([id]) => !/fire_log/.test(id))));
          const can = Math.floor((w.planks + w.logs * 4) / 8);
          if (!can && !this.handBusy(me) && this.craftSupply(name, inv, "", 8)) {
            hand("take", {id:this.hands.get(me).id});
            later([part, ...parts.slice(i+1)]);
            break;
          }
          if (can >= 1) {
            const id = request({ op: "makeChest", name, n: Math.min(k, can) });
            if (id) {
              this.hands.set(me, { kind: "craft", id, at: Date.now(), before:{...inv}, output:"chest", n:Math.min(k,can) });
              hand("craft", { id });
              this.engine.log("hub", `${name}: "${part}" -> the hub makes ${Math.min(k, can)} chest(s) from ${w.planks} planks / ${w.logs} logs (the mod's chest crafting loops in Quark packs)`);
              this.stats.hubActs++; this.stats.chestsMade = (this.stats.chestsMade || 0) + Math.min(k, can);
              later([...(k > can ? [`get chest ${k - can}`] : []), ...parts.slice(i + 1)]);
              break;
            }
          } else if (!this.handBusy(name) && this.woodBorrow(name, "chest", parts.slice(i + 1))) {
            hand("borrow", { id: this.hands.get(me)?.id });
            later([part, ...parts.slice(i + 1)]);
            break;
          } else {
            this.engine.log("hub", `${name}: "${part}" not passed on (no wood for a chest: ${w.planks} planks, ${w.logs} logs; nobody near to borrow from)`);
            this.engine.hubNote(name, `(no wood) A chest takes 8 planks (or 2 logs) and you carry ${w.planks} planks / ${w.logs} logs. Get logs first (chop or take some from a chest), or ask ${this.engine.gameStatus?.playerName || "the player"} for a chest.`, 0);
            this.steps.delete(me); break;
          }
        }
      }
      {
        const bm = mc.bedHand !== false && /^(?:get|craft|make)\s+(?:minecraft:)?(?:([a-z_]+?)_)?beds?(?:\s+(\d+))?\s*$/i.exec(part);
        if (bm && (!bm[1] || BED_COLORS.includes(bm[1].toLowerCase()))) {
          const want = Math.max(1, Math.min(4, Number(bm[2]) || 1));
          const inv = this.bodyOf(name)?.inv || this.inventoryOf(name) || {};
          const plan = bedPlan(inv, bm[1]?.toLowerCase() || "", want);
          if (!plan.n && !this.handBusy(me) && this.craftSupply(name, inv, bm[1] || plan.color, 3)) {
            hand("take", {id:this.hands.get(me).id});
            later([part, ...parts.slice(i+1)]);
            break;
          }
          if (plan.n >= 1) {
            const id = request({ op: "makeBed", name, color: plan.color, n: plan.n });
            if (id) {
              this.hands.set(me, { kind: "craft", id, at: Date.now(), before:{...inv}, output:plan.color+"_bed", n:plan.n });
              hand("craft", { id });
              this.engine.log("hub", `${name}: "${part}" -> the hub makes ${plan.n} ${plan.color}_bed from ${plan.color}_wool + planks (the mod's bed crafting picks a dye recipe in modpacks)`);
              this.stats.hubActs++;
              later([...(want > plan.n ? ["craft " + plan.color + "_bed " + (want - plan.n)] : []), ...parts.slice(i + 1)]);
              break;
            }
          } else if (plan.wool >= 3 && !plan.wood) {
            if (!this.handBusy(name) && this.woodBorrow(name, `${plan.color}_bed`, parts.slice(i + 1))) {
              hand("borrow", { id: this.hands.get(me)?.id });
              later([part, ...parts.slice(i + 1)]);
              break;
            }
            this.engine.hubNote(name, `(no wood) A bed takes 3 ${plan.color}_wool + 3 planks (1 log is 4 planks); you have the wool but no wood. Get a log first.`, 0);
            this.steps.delete(me); break;
          } else {
            const woolNow = Object.entries(inv).filter(([k, n]) => /_wool$/.test(k) && n > 0).map(([k, n]) => `${n} ${k}`).join(", ") || "none";
            this.engine.log("hub", `${name}: "${part}" not passed on (a bed takes 3 wool of one colour; carries ${woolNow})`);
            this.engine.hubNote(name, `(no wool) A bed takes 3 wool of ONE colour + 3 planks. You carry ${woolNow} - not enough. Get wool first (use magic shears on sheep, or ask for wool / a bed); do not say you made a bed until it is in your pockets.`, 0);
            this.steps.delete(me); break;
          }
        }
      }
      // v0.133.0: everything for an ordinary recipe is in the pockets and a table is near: the hub makes it (handcraft.mjs)
      if (mc.craftHand !== false && !keep.length && (m = /^(get|craft|make)\s+(?:minecraft:)?([a-z0-9_]+)(?:\s+(\d+))?\s*$/i.exec(part)) && !this.handBusy(me) && this.engine.handCraftReady?.()) {
        const inv = this.bodyOf(name)?.inv, item = m[2].toLowerCase();
        const n = (Number(m[3]) || 1) - (m[1].toLowerCase() === "get" ? Number(inv?.[item] ?? inv?.["minecraft:" + item]) || 0 : 0);
        const plan = inv && n > 0 ? handCraftPlan(this.catalog(), item, n, inv) : null;
        const big = plan && (plan.size > 4 || THREE_WIDE_RE.test(item)) && !NO_TABLE_RE.test(item);
        if (plan && (!big || Number(inv.crafting_table ?? inv["minecraft:crafting_table"]) > 0 || tablesNear(this.engine.stateRaw, this.bodyOf(name), 16)[0])) {
          const id = request({ op: "makeItem", name, item, n: plan.n, take: plan.take, put: plan.put });
          if (id) {
            this.hands.set(me, { kind: "craft", id, at: Date.now(), before: { ...inv }, output: item, n: plan.n, take: plan.take });
            hand("craft", { id });
            this.stats.hubActs++;
            this.engine.log("hub", `${name}: "${part}" -> the hub makes ${plan.n} ${item} from ${plan.take.map(([k, c]) => `${k} x${c}`).join(", ")}`);
            later(parts.slice(i + 1));
            break;
          }
        }
      }
      // v0.45.2: a get the crafting loop stopped (no wood) is not passed on again for 5 minutes while the companion
      // still carries no wood - and underground (below y 40) a wooden-handled tool / table is never started without wood
      {
        const gw = /^(?:get|craft)\s+(?:minecraft:)?([a-z0-9_]+)/i.exec(part);
        if (gw && mc.woodCheck !== false) {
          const item = gw[1].toLowerCase(), nw = this.noWood?.get(me), b = this.bodyOf(name);
          const needsWood = needsWoodItem(item);
          const recent = nw && !nw.other && nw.item === item && Date.now() - nw.at < 5 * 60_000;
          const deep = b && Number.isFinite(b.y) && b.y < 40;
          // v0.46: no wood for it -> borrow some from a friend / the player near by first; the craft runs after it
          if (needsWood && b?.inv && !this.woodEnough(item, b.inv, craftCount(part)) && !this.handBusy(name) && this.woodBorrow(name, item, parts.slice(i + 1), "", craftCount(part))) {
            hand("borrow", { id: this.hands.get(me)?.id });
            later([part, ...parts.slice(i + 1)]);
            break;
          }
          if (needsWood && b?.inv && !this.woodEnough(item, b.inv, craftCount(part)) && (recent || deep)) {
            (this.noWood ||= new Map()).set(me, { item, at: Date.now(), job: part, source: this.lastSource.get(me) });
            this.engine.log("hub", `${name}: "${part}" not passed on (needs wood for sticks / planks / a table, carries none${deep ? `, underground at y ${Math.round(b.y)}` : ""})`);
            this.engine.hubNote(name, `(no wood) "${part}" needs sticks / planks / a crafting table and you carry no wood${deep ? " - and there are no trees down here" : ""}. Ask ${this.engine.gameStatus?.playerName || "the player"} for ${plankInputs(item)?.[0] || "wood"}, or collect it from a chest or the surface first.`, 0);
            continue;
          }
        }
      }
      // v0.41.2: "get arrow" loops placing and breaking gravel for flint (11-27: an hour; 11-30 00:20 again, in free
      // time) - only when the player asked for arrows
      if (/^get\s+(?:minecraft:)?arrows?\b/i.test(part)) {
        const said = [this.playerLine, this.heardText].filter((x) => x && Date.now() - x.at < 180_000).map((x) => String(x.text || "")).join(" ");
        if (!/화살|arrow|활|bow/i.test(said)) {
          this.engine.log("hub", `${name}: "${part}" dropped (nobody asked for arrows; it loops on gravel for flint and lags the game)`);
          this.engine.hubNote(name, `(no arrows) "get arrow" is not done unless someone asks for arrows (it places and breaks gravel for flint over and over). Pick something else.`, 0);
          continue;
        }
      }
      // v0.38.3: the player asked for the block they look at ("내가 보고 있는 옵시디언 캐줘") and the model wrote
      // \`mine obsidian\` / \`get obsidian\` / clear_area look: that one block (the mod would walk off to some other one)
      if (mc.blockHand !== false && (m = /^(mine|get|clear_area|break_block|mine_block)\b\s*(.*)$/i.exec(part))) {
        const ls = this.lookSaid;
        const said = this.playerLine && Date.now() - this.playerLine.at < 180_000 ? this.playerLine.text : "";
        if (ls && Date.now() - ls.at < 180_000 && said && LOOK_BLOCK_RE.test(said) && BREAK_WORD_RE.test(said) && !/구역|\barea\b|around\s+\d/i.test(m[2])) {
          const word = String(m[2] || "").trim().split(/\s+/)[0].toLowerCase().replace(/^minecraft:/, "");
          const id = String(ls.id || "").replace(/^minecraft:/, "");
          const same = !word || /^(look|looking|this|that|it)$/.test(word) || word === id || (/^\d+$/.test(word) && m[1].toLowerCase() !== "get") || id.replace(/^(deepslate_|crying_)/, "") === word.replace(/^(deepslate_|crying_)/, "");
          if (same && (m[1].toLowerCase() !== "clear_area" || !m[2] || /^look/i.test(m[2]))) {
            this.engine.log("hub", `${name}: "${part}" but the player asked for the block they look at (${id} ${ls.pos.slice(0, 3).join(" ")}) -> dig_block`);
            part = `dig_block ${ls.pos.slice(0, 3).join(" ")}`;
          }
        }
      }
      if ((m = /^(tp_to|tp_bring|teleport_to|teleport_bring)\s+(\S+)/i.exec(part))) {
        const t = this.resolve(m[2]);
        if (!t || t.name.toLowerCase() === me) continue;
        if (mc.allowTeleport === false) { this.engine.log("hub", `${name}: teleport refused (switched off)`); continue; }
        const last = this.tpAt.get(me) || 0;
        if (Date.now() - last < (Number(mc.teleportCooldownSec) || 0) * 1000) continue;
        this.tpAt.set(me, Date.now());
        const bring = /bring/i.test(m[1]);
        if ((bring || t.kind !== "companion") && this.trip.blocked(bring ? t.name : name)) { this.engine.log("hub", `${name}: ${part} left out (not in the trip's party)`); continue; }
        this.engine.pushOp({ op: "tp", who: bring ? t.name : name, to: bring ? name : t.name, by: name });
        if (bring && t.kind === "companion") this.calledOver(t.name, name);
        this.stats.hubActs++;
        continue;
      }
      // v0.89.0: the companion's own small project (plans.mjs): blocks first, then the player marks the spot, then the build
      // "Place a fence around the perimeter" describes a whole railing, not a single block at the centre.
      if (/^place_block\s+\w+_fence\b.*(?:perimeter|around|둘레|가장자리)/i.test(part) ||
          /^build_plan\s+\S*(?:railings?|난간)\S*\b/i.test(part)) {
        const stage=this.deckStage(name);
        const coords=part.match(/-?\d+\s+-?\d+\s+-?\d+/)?.[0]?.split(/\s+/).map(Number);
        const head=part.split("|")[0].toLowerCase();
        const sameProject=stage && head.includes(bareName(stage.row).toLowerCase().replace(/[_ -]?(platform|deck)$/,""));
        if (stage && (!coords || (coords[0]===stage.row.x && coords[2]===stage.row.z && Math.abs(coords[1]-stage.row.y)<=1)) &&
            (source!=="player" || coords || sameProject)) {
          part="finish_build "+bareName(stage.row);
        } else if (/^place_block/i.test(part)) {
          this.engine.hubNote(name,"(place_block) One coordinate cannot describe a perimeter. Use change_build on the existing structure.",30000);
          continue;
        }
      }
      if ((m = /^build_plan(_at|_ready)?\b\s*(.*)$/i.exec(part))) {
        if (mc.allowBuild === false) { this.engine.log("hub", `${name}: build_plan refused (building is switched off)`); continue; }
        const r = this.planCommand(name, m[1] ? m[1].slice(1).toLowerCase() : "plan", m[2], parts, i, later, keep, { source, said: answer.message });
        if (r && r.id) {
          Object.defineProperty(answer, "__build", { value: r, configurable: true, enumerable: false, writable: true });
          this.stats.hubActs++;
          later(parts.slice(i + 1));
          break;
        }
        if (r === "wait") break;
        continue;
      }
      if ((m = /^build_saved\b\s*(.*)$/i.exec(part))) {   // v0.160.0: a design that found no room before
        if (mc.allowBuild === false) { this.engine.log("hub", `${name}: build_saved refused (building is switched off)`); continue; }
        const r = this.savedPlan(name, m[1]) ? this.planCommand(name, "ready", "", parts, i, later, keep, { source, said: answer.message }) : null;
        if (r?.id) {
          Object.defineProperty(answer, "__build", { value: r, configurable: true, enumerable: false, writable: true });
          this.stats.hubActs++;
          later(parts.slice(i + 1));
          break;
        }
        if (r === "wait") break;
        continue;
      }
      if ((m = /^finish_build\b\s*(.*)$/i.exec(part))) {   // v0.171.0: goes on with a build that was never finished
        if (mc.allowBuild === false) { this.engine.log("hub", `${name}: finish_build refused (building is switched off)`); continue; }
        const r = this.finishBuild(name, m[1], parts, i, later, keep, source);
        if (r?.id) {
          Object.defineProperty(answer, "__build", { value: r, configurable: true, enumerable: false, writable: true });
          this.stats.hubActs++;
          later(parts.slice(i + 1));
          break;
        }
        if (r === "wait") break;
        continue;
      }
      if ((m = /^(place_block|remove_block|change_build|fix_build)\b\s*(.*)$/i.exec(part))) {   // v0.160.0
        if (mc.allowBuild === false) { this.engine.log("hub", `${name}: ${m[1]} refused (building is switched off)`); continue; }
        const r = this.changeCommand(name, m[1].toLowerCase(), m[2], source, parts.slice(i + 1));
        if (r?.id) {
          Object.defineProperty(answer, "__build", { value: r, configurable: true, enumerable: false, writable: true });
          this.stats.hubActs++;
          later(parts.slice(i + 1));
          break;
        }
        if (r === "wait") break;
        continue;
      }
      if ((m = /^decorate(?:_house)?\b\s*(.*)$/i.exec(part))) {   // v0.137.0
        const r = this.decorCommand(name, m[1], source);
        if (r) {
          Object.defineProperty(answer, "__build", { value: r, configurable: true, enumerable: false, writable: true });
          this.stats.hubActs++;
          later(parts.slice(i + 1));
          break;
        }
        continue;
      }
      if ((m = /^(build_stop|stop_build|build\s+stop)\b/i.exec(part))) {
        this.engine.pushOp({ op: "buildStop", name });
        this.designer.cancel(name, "build_stop"); this.designer.ready.delete(me);
        this.building?.delete(me);
        this.stats.hubActs++;
        continue;
      }
      if ((m = /^build\s+(\S+)(.*)$/i.exec(part))) {
        if (mc.allowBuild === false) { this.engine.log("hub", `${name}: build refused (switched off)`); continue; }
        const run = this.building?.get(me);
        if (run && run.bp === blueprintName(m[1]) && Date.now() - run.at < 40 * 60_000) {
          // 2026-11-22: the same hut was started twice a minute apart (the second start threw the first away)
          this.engine.log("hub", `${name}: build ${run.bp} is already running, kept`);
          Object.defineProperty(answer, "__build", { value: run, configurable: true, enumerable: false, writable: true });
          later(parts.slice(i + 1));
          break;
        }
        const cleared = this.site?.cleared(name);
        // A place exists from the first block, even after a restart. A second free-time
        // build must not move that place or ask the player for another site.
        const bp = blueprintName(m[1]);
        const existing = isHouse(bp) && this.knownHouses(name).find(p => p.bp === bp);
        if (existing && !cleared && (source !== "player" || (!existing.built && !m[2].trim()))) {
          const h = existing.house;
          const resume = !existing.built && (!h.stopped || source === "player") && existing.dim &&
            existing.dim === this.bodyOf(name)?.dim && this.engine.stateRaw?.resumeHouse === true;
          const started = resume && this.startBuild(name, bp, "", existing);
          if (started) {
            Object.defineProperty(answer, "__build", {value: started, configurable: true});
            this.stats.hubActs++;
            later(parts.slice(i + 1));
          } else {
            this.steps.delete(me);
            this.engine.log("hub", name + ": kept existing " + bp + " at " + [h.x,h.y,h.z].join(" ") + (existing.built ? " (complete)" : " (resume unavailable)"));
          }
          answer.message = "";
          break;
        }
        const blocked = this.blockedSites?.get(me);
        if (blocked && !cleared?.spot && this.lastSource.get(me) !== "player" && Date.now() - blocked.at < 600_000 &&
            blocked.spot === buildSpot(m[2]) && blocked.dim === this.bodyOf(me)?.dim) {
          this.engine.log("hub", name + ": skipped recently blocked build site " + blocked.spot);
          this.steps.delete(me); answer.message = "";
          break;
        }
        if (!cleared && this.site?.wants(name, "bp", m[1], m[2])) {
          const prep0 = this.buildMaterials(name, m[1], null, m[2]);
          if (prep0.length) {
            this.engine.log("hub", `${name}: build ${m[1]} needs blocks first (before asking for the spot) -> ${prep0.join("; ")}`);
            later([...prep0.slice(1), part, ...parts.slice(i + 1)]);
            keep.push(prep0[0]);
            break;
          }
          this.site.ask(name, { kind: "bp", word: m[1], rest: m[2], after: parts.slice(i + 1) });
          const nk = this.engine.gameStatus?.playerName || mc.playerName || this.store.config.userName || "";
          if (nk) keep.push(`follow ${nk}`);
          break;
        }
        if (!cleared?.spot) { const near = this.houseSpot(name, m[1], m[2]);
          if (near) {
            if (cleared) cleared.at = Date.now();   // v0.49.0: still cleared when it gets there
            this.engine.log("hub", `${name}: build ${m[1]} ${near.why} -> goto ${near.x} ${near.z} first (${near.dist} blocks from ${near.base})`);
            this.engine.add({ kind: "event", type: "note", text: `${name}: 집 자리로 ${near.near === "close" ? "기지 앞마당을 벗어나" : near.near === "crowded" ? "다른 집과 떨어진" : `${near.base} 근처`} (${near.x}, ${near.z})로 먼저 감` });
            later([`build ${m[1]}${String(m[2] || "").replace(/-?\d+(\.\d+)?\s+-?\d+(\.\d+)?\s+-?\d+(\.\d+)?/, "").replace(/\s+/g, " ").trimEnd()}`, ...parts.slice(i + 1)]);
            keep.push(`goto ${near.x} ${near.z}`);
            break;
          }
        }
        const prep = this.buildMaterials(name, m[1], null, m[2]);
        if (prep.length) {
          // v0.23: blocks first, then the build (the 2026-11-22 hut started with empty pockets and ran out at block 0)
          this.engine.log("hub", `${name}: build ${m[1]} needs blocks first -> ${prep.join("; ")}`);
          later([...prep.slice(1), part, ...parts.slice(i + 1)]);
          keep.push(prep[0]);
          break;
        }
        const started = this.startBuild(name, m[1], m[2]);
        if (started) {
          Object.defineProperty(answer, "__build", { value: started, configurable: true, enumerable: false, writable: true });
          this.stats.hubActs++;
          later(parts.slice(i + 1));
          break;
        }
        continue;
      }
      // v0.37.2: "구역 평평하게 메워줄래?" became flatten (it dug the ground away, 11-28 23:24). When the player's words
      // ask to fill (메워 / 메꿔 / 채워 / fill) and not to dig, it is a fill.
      if (mc.blockHand !== false && /^(flatten|level_ground|level|flatten_area|clear_area)\b/i.test(part)) {
        const said = [this.playerLine, this.heardText].filter((x) => x && Date.now() - x.at < 180_000).map((x) => x.text).join(" ");
        if (FILL_WORD_RE.test(said) && !DIG_WORD_RE.test(said)) {
          const fixed = `fill_holes${/구역|\barea\b|marked/i.test(`${said} ${part}`) && this.engine.area?.() ? " area" : ""}`;
          this.engine.log("hub", `${name}: "${part}" but the player said to fill ("${said.slice(0, 60)}") -> "${fixed}"`);
          part = fixed;
        }
      }
      if (mc.flattenHand !== false && (m = (mc.blockHand === false ? /^(flatten|level_ground|level|clear_area|flatten_area)\b(.*)$/i : /^(flatten|level_ground|level|flatten_area)\b(.*)$/i).exec(part))) {   // v0.34: clear_area = the block hand
        const op = this.flattenOp(name, m[2]);
        const id = request(op);
        if (id) {
          this.hands.set(me, { kind: "flatten", id, at: Date.now() });
          this.jobs.set(me, "flatten");
          hand("flatten", { id });
          this.stats.hubActs++;
          later(parts.slice(i + 1));
          break;
        }
        continue;
      }
      if (/^(flatten_stop|stop_flatten)\b/i.test(part)) { this.engine.pushOp({ op: "flattenStop", name }); this.hands.delete(me); this.stats.hubActs++; continue; }
      // v0.36.3: follow AND pick up on the way what the AI chose (ores, logs, meat, wool …)
      if (mc.grabHand !== false && (m = /^(follow_grab|follow_collect|follow_gather|follow_and_collect|follow_and_gather|follow_and_grab|collect_along|gather_along|grab_along|pick_up_along|follow_pick)\b\s*(.*)$/i.exec(part))) {
        const nick = this.engine.gameStatus?.playerName || mc.playerName || this.store.config.userName || "";
        const arg = String(m[2] || "").trim();
        if (!arg || /^(off|stop|none|nothing|no|그만|끝)$/i.test(arg)) {
          this.grabStop(name, "asked");
        } else {
          const g = parseGrab(arg);
          g.mobs=g.mobs.filter(id=>!HUNT_TARGET.test("attack "+id));
          if (!g.blocks.length && !g.mobs.length) { this.engine.hubNote(name, `(follow_grab) The hub does not know what "${arg}" is. Use words like ores, diamond, logs, sugar_cane, mushrooms, or hostile mobs. Never hunt livestock.`, 0); }
          else {
            this.grabs = this.grabs || new Map();
            this.grabs.set(me, { label: g.label, at: Date.now() });
            this.engine.pushOp({ op: "grab", name, to: nick, blocks: g.blocks, mobs: g.mobs, label: g.label });
            this.engine.add?.({ kind: "event", type: "note", text: `${name}: 따라오면서 ${g.label} 줍기` });
            this.engine.log("hub", `${name}: "${part}" -> follows ${nick} and picks up: ${g.label}${g.unknown.length ? ` (unknown: ${g.unknown.join(", ")})` : ""}`);
            this.stats.hubActs++;
          }
        }
        if (nick) keep.push(`follow ${nick}`);
        continue;
      }
      if (/^furnish\b/i.test(part)) {   // v0.158.0: words behind it ("furnish dark_gothic") went to the mod, which does not know the command
        const body = this.bodyOf(name), pl = this.roomOf(name,body);
        if (mc.allowBuild === false || !pl || !body || this.match?.busy(me)) {
          this.engine.hubNote(name, "Furnishing needs your own finished house in this dimension and building enabled.", 30000);
          continue;
        }
        // v0.169.0: one named piece it carries, of any mod, in the house or beside the door
        const wish = part.replace(/^furnish\s*/i, "").trim().toLowerCase(), outside = /\b(?:outside|out|outdoors|yard|garden|porch|door|front)\b|밖|앞|마당/.test(wish);
        const word = wish.split(/\s+/)[0].replace(/^minecraft:/, ""), carried = Object.keys(body.inv || {}).filter((k) => body.inv[k] > 0);
        const piece = word && (carried.find((k) => k === word) || carried.find((k) => isPiece(k) && k.split(":").pop() === word.split(":").pop()));
        if (piece && this.engine.setOutReady?.() && (isPiece(piece) || this.piecesOf(me)[piece])) {
          const all = this.piecesOf(name, true), p = all[piece] ||= { n: 1, at: Date.now() };
          // sent again after its own walk: goes on where it was (inside did not work -> outside -> chest), no walking in circles
          if (p.asked !== part || Date.now() - (p.askedAt || 0) > 5 * 60_000) Object.assign(p, { where: outside ? "out" : "in", next: 0, tries: 0, miss: 0, asked: part, askedAt: Date.now() });
          let walked = "";
          const did = this.pieceStep(name, piece, body, pl, (line) => { walked = line; });
          this.engine.log("hub", `${name}: "${part}" -> ${did || "nothing"} (${piece}, ${p.where})`);
          if (walked) { keep.push(walked); later([part, ...parts.slice(i + 1)]); break; }
          continue;
        }
        // v0.158.0: it looked a moment ago and carries nothing the room still lacks: no use going again
        const looked = this.roomLooked?.get(me), inv = body.inv || {};
        const stuck=this.roomStuck?.get(me);
        if (source!=="player" && stuck?.place===pl.name && Date.now()-stuck.at<600000 && stuck.items.every(k=>inv[k]>0)) continue;
        const chestReady=this.homeStorage() && inv.chest>0 && looked?.storage<2;
        if (!chestReady && !(looked?.emptyPots && hasPotFlower(inv)) && !(this.creative() && this.engine.siteReady?.()) && looked?.place === pl.name && Date.now() - looked.at < 10 * 60_000 && !Object.keys(inv).some((k) => inv[k] > 0 && FURNITURE_RE.test(k) && !looked.found.includes(furnitureKind(k)))) {
          this.engine.log("hub", `${name}: furnish skipped (nothing in its pockets that ${pl.name} lacks)`);
          if (Date.now() - (looked.told || 0) > 5 * 60_000) {
            looked.told = Date.now();
            this.engine.hubNote(name, `(room) \`furnish\` only sets down furniture you CARRY, and you carry nothing ${pl.name} still needs${looked.missing.length ? ` (missing: ${looked.missing.join(", ")})` : ""}. Get or craft one first, or do something else; do not send furnish again before that.`, 0);
          }
          continue;
        }
        // v0.158.0: it walks in with the mod's own goto: the script's way in gave up at a carpet in the middle of the room
        const b = roomBox(pl), inside = body.x > b.x0 + 1 && body.x < b.x1 && body.z > b.z0 + 1 && body.z < b.z1;
        const far = Math.hypot(body.x-pl.x,body.z-pl.z)>18;
        if (far || (!inside && Date.now() - (this.roomWalk?.get(me) || 0) > 60_000)) {
          if (!far) (this.roomWalk ||= new Map()).set(me, Date.now());
          keep.push(`goto ${pl.x} ${pl.z}`); later(["furnish",...parts.slice(i+1)]); break;
        }
        this.sendRoom(name,pl,true,false);
        continue;
      }
      if ((m = /^(claim_chest|my_chest|own_chest|place_chest|make_chest|set_chest|chest_claim)\b\s*(.*)$/i.exec(part))) { this.claimChest(name, m[2]); this.stats.hubActs++; continue; }
      if (/^(unclaim_chest|release_chest)\b/i.test(part)) { this.unclaimChest(name); continue; }
      // v0.36.5: sorting the base chests (the game script does the sorting once it stands by them)
      if (/^(sort_chests|organize_chests|tidy_chests|sort_storage|organize_storage)\b/i.test(part) && this.dupOp(`sort|${me}`, 60_000)) continue;
      if (/^(sort_chests|organize_chests|tidy_chests|sort_storage|organize_storage)\b/i.test(part)) { const id = request(this.sortOp(name)); this.sortAt = Date.now(); this.hands.set(me, { kind: "sort", id, at: Date.now() }); hand("sort", {id}); this.stats.hubActs++; later(parts.slice(i + 1)); break; }
      // a new job that is not following ends the picking up
      if (this.grabs?.has(me) && !/^(follow|bodylang|give|drop|toss|eat_food|eat|equip|set_follow_mode|set_attack_hostiles)\b/i.test(part)) this.grabStop(name, "new job");
      // v0.28: allowed to climb up to the player (who is up high): follow them up for this trip
      if ((m = /^(come_up|climb_up|climb_to_me|come_up_here)\b/i.test(part))) {
        this.engine.allowClimb?.([name], true);
        const nick = this.engine.gameStatus?.playerName || mc.playerName || this.store.config.userName || "";
        if (nick) keep.push(`follow ${nick}`);
        this.jobs.set(me, `follow ${nick}`); this.jobAt.set(me, Date.now());
        this.stats.hubActs++;
        continue;
      }
      // v0.24: digging down next to the player
      if ((m = /^(stairs_stop|stop_stairs|dig_stairs\s+stop|tunnel_stop|stop_tunnel|dig_tunnel\s+stop|strip_mine\s+stop)\b/i.exec(part))) { this.stopStairs(name); continue; }
      // v0.30: digging straight on side by side with the player (strip mining lanes)
      if (mc.stairsHand !== false && (m = /^(dig_tunnel|tunnel|strip_mine|mine_beside|dig_beside|dig_alongside)\b(.*)$/i.exec(part))) {
        if (this.startStairs(name, m[2], "tunnel")) { hand("stairs", {}); this.stats.hubActs++; later(parts.slice(i + 1)); break; }
        continue;
      }
      if (mc.stairsHand !== false && (m = /^(dig_stairs|stairs_down|stairs|mine_down_with|dig_down_with)\b(.*)$/i.exec(part))) {
        if (this.startStairs(name, m[2])) { hand("stairs", {}); this.stats.hubActs++; later(parts.slice(i + 1)); break; }
        continue;
      }
      if (this.hands.get(me)?.kind === "stairs" && this.handBusy(me)) {
        if (/^follow\b/i.test(part)) continue;                 // it is already going down right next to the player
        if (!STAIRS_KEEP_RE.test(part)) this.stopStairs(name);  // a new job that needs its legs ends the staircase
      }
      // v0.35: come = walk over to the player and stop (a plan step that ends; follow never ends)
      if ((m = /^come\b\s*(.*)$/i.exec(part))) {
        const nick = this.engine.gameStatus?.playerName || this.mc().playerName || "";
        const to = (m[1] || "").trim().split(/\s+/)[0] || nick;
        const id = request({ op: "come", name, to, dist: 4, sec: 150, tpFar: Number(mc.followTeleport ?? 0) || 0 });
        if (id) {
          this.hands.set(me, { kind: "come", id, at: Date.now() });
          this.jobs.set(me, part); this.jobAt.set(me, Date.now());
          hand("come", { id });
          this.engine.log("hub", `${name}: "${part}" -> walking over to ${to} (ends there${this.steps.get(me)?.list?.length ? `, then: ${this.steps.get(me).list[0]}` : ""})`);
          this.stats.hubActs++;
          later(parts.slice(i + 1));
          break;
        }
        continue;
      }
      // v0.34: the block hand - fill holes, clear an area, replace blocks, box-shaped buildings
      if (/^(blocks_stop|stop_blocks)\b/i.test(part)) { this.engine.pushOp({ op: "blocksStop", name }); this.hands.delete(me); this.stats.hubActs++; continue; }
      if (mc.blockHand !== false && (m = /^(fill_holes|clear_area|replace_blocks|build_box|dig_block)\b\s*(.*)$/i.exec(part))) {
        // v0.49.0: a box-shaped house without an area waits for the player's spot too (materials checked first)
        if (m[1].toLowerCase() === "build_box" && mc.allowBuild !== false) {
          const cleared = this.site?.cleared(name);
          if (!cleared && this.site?.wants(name, "box", "", m[2])) {
            const nums = (String(m[2]).match(/\b\d+\b/g) || []).map(Number);
            const prep0 = this.buildMaterials(name, "box", boxBlueprint(nums[0] || 7, nums[1] || 7, nums[2] || 4, this.boxOpts(name, m[2])));
            if (prep0.length) {
              this.engine.log("hub", `${name}: build_box needs blocks first (before asking for the spot) -> ${prep0.join("; ")}`);
              later([...prep0.slice(1), part, ...parts.slice(i + 1)]);
              keep.push(prep0[0]);
              break;
            }
            this.site.ask(name, { kind: "box", rest: m[2], after: parts.slice(i + 1) });
            const nk = this.engine.gameStatus?.playerName || mc.playerName || this.store.config.userName || "";
            if (nk) keep.push(`follow ${nk}`);
            break;
          }
        }
        const r = m[1].toLowerCase() === "build_box" ? this.boxBuild(name, m[2]) : this.blocksOp(name, m[1].toLowerCase(), m[2]);
        if (r?.error) { this.engine.hubNote(name, `(blocks failed) ${r.error}`, 0); continue; }
        if (r?.build) { Object.defineProperty(answer, "__build", { value: r.build, configurable: true, enumerable: false, writable: true }); this.stats.hubActs++; later(parts.slice(i + 1)); break; }
        const id = r?.op && request(r.op);
        if (id) {
          (this.blockOpsSent ||= new Map()).set(me, r.op);
          this.hands.set(me, { kind: "blocks", id, at: Date.now(), mode: r.op.mode });
          this.jobs.set(me, part); this.jobAt.set(me, Date.now());
          hand("blocks", { id });
          this.engine.log("hub", `${name}: "${part}" -> block hand (${r.op.one ? `one block ${r.op.at ? r.op.at.join(" ") : "where the player looks"}` : `${r.op.mode}${r.op.box ? ` ${r.op.box.join(" ")}` : r.op.look ? " where the player looks" : ` around the player r${r.op.around}`}`}${r.op.to ? ` -> ${r.op.to}` : ""})`);
          this.stats.hubActs++;
          later(parts.slice(i + 1));
          break;
        }
        continue;
      }
      // v0.33.1: exploring / splitting up (the game script walks it off in its own direction and watches the biome)
      if (/^(explore_stop|stop_explore|explore\s+stop)\b/i.test(part)) { this.engine.pushOp({ op: "exploreStop", name, stay: true }); this.hands.delete(me); this.stats.hubActs++; continue; }
      if ((m = /^explore\b\s*(.*)$/i.exec(part))) {
        const op = this.exploreOp(name, m[1], exploreGroup);
        const id = op && request(op);
        if (id) {
          this.hands.set(me, { kind: "explore", id, group: op.group, label: op.label, at: Date.now() });
          this.jobs.set(me, part); this.jobAt.set(me, Date.now());
          hand("explore", { id });
          this.engine.log("hub", `${name}: "${part}" -> exploring ${angleName(op.angle)} ${op.dist} blocks${op.want.length ? ` looking for ${op.label}` : ""}`);
          this.stats.hubActs++;
          later(parts.slice(i + 1));
        } else {
          this.steps.delete(me);
          this.engine.noteOnce?.(`explore-delivery|${me}`, `${name}: 탐색 명령을 게임에 전달하지 못해 뒤의 작업을 멈췄어요.`, 60_000);
        }
        break;
      }
      // v0.41: trading with a villager the player has traded with (payment out of a base chest first when it lacks it)
      if (/^trade_stop\b/i.test(part)) { this.engine.pushOp({ op: "tradeStop", name }); this.hands.delete(me); continue; }
      if ((m = /^trade\b\s*(.*)$/i.exec(part))) {
        if (mc.tradeHand === false) { this.engine.hubNote(name, `(trade failed) Trading with villagers is switched off in the hub.`, 0); continue; }
        const pk = this.tradePick(name, m[1]);
        if (pk.why) { this.engine.hubNote(name, `(trade failed) ${pk.why}.`, 0); this.engine.log("hub", `${name}: "${part}" -> no trade (${pk.why})`); continue; }
        this.tradeTook ||= new Map();
        const miss = pk.missing[0];
        const tk = `${me}|${miss?.[0]}`;
        if (miss && Date.now() - (this.tradeTook.get(tk) || 0) > 90_000) {
          // fetch the payment first; the trade comes again after the chest hand (and is checked again then)
          this.tradeTook.set(tk, Date.now());
          this.engine.log("hub", `${name}: "${part}" needs ${pk.missing.map(([id, k]) => `${k} ${id}`).join(" + ")} more -> out of the chest first`);
          parts.splice(i + 1, 0, ...pk.missing.slice(1).map(([id, k]) => `take ${id} ${k}`), part);
          part = `take ${miss[0]} ${miss[1]}`;
        } else {
          const id = request({ op: "trade", name, vid: pk.v.id, i: pk.o.i, times: pk.times, label: pk.label });
          if (id) {
            this.hands.set(me, { kind: "trade", id, at: Date.now() });
            this.jobs.set(me, part); this.jobAt.set(me, Date.now());
            hand("trade", { id });
            this.engine.log("hub", `${name}: "${part}" -> trades with the ${pk.v.prof} at ${pk.v.x} ${pk.v.y} ${pk.v.z}: ${this.offerText(pk.o)} x${pk.times}`);
            this.stats.hubActs++;
            later(parts.slice(i + 1));
            break;
          }
          continue;
        }
      }
      // v0.33: enchanting with the companion's own levels (the game script walks it to the table)
      if ((m = /^enchant\b\s*(.*)$/i.exec(part))) {
        if (mc.enchantHand === false || mc.companionXp === false) { this.engine.hubNote(name, `(enchant failed) Enchanting is switched off in the hub.`, 0); continue; }
        const id = request(this.enchantOp(name, m[1]));
        if (id) {
          this.hands.set(me, { kind: "enchant", id, at: Date.now() });
          this.jobs.set(me, part); this.jobAt.set(me, Date.now());
          hand("enchant", { id });
          this.engine.log("hub", `${name}: "${part}" -> enchanting hand`);
          this.stats.hubActs++;
          later(parts.slice(i + 1));
          break;
        }
        continue;
      }
      if (mc.farmHand !== false && /^setup_farm\b/i.test(part)) { this.engine.hubNote(name, "(farm) setup_farm is not used here - the farmland is the owner's. Use `farm harvest plant water` on the farmland there is.", 0); continue; }
      if (mc.farmHand !== false && (m = FARM_CMD_RE.exec(part))) {
        const op = this.farmOp(name, m[1].toLowerCase(), m[2]);
        if (op.error) { this.engine.hubNote(name, `(farm failed) ${op.error}`, 0); continue; }
        if (answer.__sun && op.jobs.includes("returntools")) {
          op.auto=true;
        } else if (answer.__sun) {
          const view=sunAreas(this,this.bodyOf(name)).find(v=>v===answer.__farmView);
          if (!view) continue;
          op.box=view.box; op.auto=true;
          if (answer.__farmTools?.length) op.tools=answer.__farmTools;
          if (view.areaKey) op.areaKey=view.areaKey;
        } else if (answer.__farmShortcut) {
          const view=sunManualArea(this,name,op);
          if (view?.areaKey) { op.box=view.box; op.areaKey=view.areaKey; }
        }
        // v0.132.0: a companion's own idea of one barn chore becomes the whole visit. The player's words keep their scope.
        else if (source!=="player" && this.engine.packProfile?.()?.id==="sunlit" && op.jobs.every(j=>barnJobs.includes(j))) op.jobs=[...barnJobs];
        if (this.dupOp(`farm|${me}|${op.jobs.join(",")}|${op.machine||""}|${op.input||""}|${op.areaKey||""}`, 15_000)) continue;
        if (op.auto && op.jobs.includes("collect")) op.cycle=true;
        if (op.auto || op.cycle || this.engine.packProfile?.()?.id==="sunlit") op.keep=this.giftIds(name);
        const id = request(op);
        if (id) {
          this.hands.set(me, { kind:"farm", id, at:Date.now(), jobs:op.jobs, areaKey:op.areaKey, tools:op.tools, sun:!!op.auto });
          if (op.jobs.includes("returntools")) markSunWork(this,["returntools:"+me]);
          if (op.auto) markSunWork(this,op.jobs,op.areaKey);
          this.jobs.set(me, part);
          hand("farm", { id });
          this.stats.hubActs++;
          this.engine.log("hub", `${name}: "${part}" -> the farm hand (${op.jobs.join(", ")}${op.seed ? `, ${op.seed}` : ""}${op.box ? ", marked area" : `, around ${op.around}`})`);
          later(parts.slice(i + 1));
          break;
        }
        continue;
      }
      // v0.52.0: the backpack - unpack <item|all> [n] (backpack -> pockets), pack <item|all> [n] (pockets -> backpack)
      if (mc.backpacks !== false && (m = /^(unpack|pack|backpack_take|backpack_put|take_from_backpack|put_in_backpack)\b\s*(.*)$/i.exec(part))) {
        const verb = /^(unpack|backpack_take|take_from_backpack)$/i.test(m[1]) ? "unpack" : "pack";
        const items = /^all\b/i.test(m[2].trim()) || !m[2].trim() ? [["all", 0]] : this.listItems(m[2]);
        if (!items.length) continue;
        const id = request({ op: verb, name, items });
        if (id) {
          this.engine.log("hub", `${name}: "${part}" -> ${verb === "unpack" ? "out of its backpack" : "into its backpack"} (${items.map((x) => x.join(" ")).join(", ")})`);
          this.stats.hubActs++;
          if (parts.length > i + 1 || this.steps.get(me)) { later(parts.slice(i + 1)); hand("backpack", { id }); this.hands.set(me, { kind: "backpack", id, at: Date.now() }); break; }
        }
        continue;
      }
      if (mc.pocketTidy !== false && (m = /^(toss|drop)\b\s*(.*)$/i.exec(part))) {
        const pl = this.playerLine, told = source === "player" && pl && Date.now() - pl.at < 120_000 && TOSS_WORDS.test(String(pl.text || ""));
        const words = m[2].replace(/\b(?:all|everything|my|the|some|of)\b/gi, " ");
        if (m[1].toLowerCase() === "toss" || ((source !== "player" || told) && !parseGive(m[2], (w) => this.resolve(w)).target)) {
          let items = this.listItems(words).map(([k, n]) => [k, n === 9999 ? 0 : n]).slice(0, 12);
          if (!items.length) items = [["junk", 0]];
          const force = Boolean(told && !TOSS_VAGUE.test(String(pl.text)));
          const sell = this.bodyOf?.(name)?.sell || null, junk = new Set(String(mc.junkItems || "").split(/[\s,]+/)), sells = [];
          if (sell && !force) items = items.filter(([k]) => { if (junk.has(k) || !(Number(sell[k] ?? sell["minecraft:" + k]) > 0)) return true; sells.push(k); return false; });
          if (sells.length) this.engine.hubNote(name, `(toss) Kept: ${sells.join(", ")}. The shipping bin buys that; sell it or put it in a chest instead. No need to say anything.`, 0);
          if (!items.length || this.dupOp(`toss|${me}|${JSON.stringify(items)}`, 45_000)) continue;
          if (request({ op: "toss", name, items, ...(force ? { force: true } : {}) })) {
            this.engine.log("hub", `${name}: "${part}" -> thrown away on the ground${force ? " (the player asked for it)" : ""}`);
            this.stats.hubActs++;
          }
          continue;
        }
      }
      if (/^(bank|bank_coins|deposit_coins|coins_to_bank|put_coins|atm|deposit_money)\b/i.test(part) && mc.bankHand !== false) {
        if (this.dupOp(`bank|${me}`, 15_000)) continue;
        const id = request({ op: "bank", name });
        if (id) {
          this.hands.set(me, { kind: "bank", id, at: Date.now() });
          hand("bank", { id });
          this.engine.log("hub", `${name}: "${part}" -> its coins into the owner's bank account (nearest bank terminal)`);
          this.stats.hubActs++;
          later(parts.slice(i + 1));
          break;
        }
        continue;
      }
      // v0.27: mod machines (the game script puts the inputs in, waits, takes the result)
      // v0.50.2 (12-08 Sunlit Valley "the bots can't put things into the shipping bin"): ship <item> [n] … / ship_all ->
      // the machine hand puts them into the nearest shipping bin (Forge item handler; it sells overnight for its owner)
      if ((m = /^(ship|sell|ship_all|sell_all|shipping_bin|put_in_bin|ship_items)\b\s*(.*)$/i.exec(part)) && this.mc().shipHand !== false) {
        if (source!=="player" && !answer.__sun) { this.steps.delete(me); break; }
        let items = /_all$/i.test(m[1]) || /^(all|everything|전부|다)$/i.test(m[2].trim()) ? this.shipAllItems(name) : this.listItems(m[2]);
        // v0.59.1: things the pack's shipping bin refuses are not even carried there
        const sellMap = this.bodyOf?.(name)?.sell;
        if (sellMap && items.length) {
          const no = items.filter(([id]) => sellMap[String(id).replace(/^minecraft:/, "")] === 0);
          if (no.length) { items = items.filter((x) => !no.includes(x)); this.engine.hubNote(name, `(ship) The shipping bin does not take ${no.map(([id]) => id).join(", ")} (no price in this pack) - keep it, store it or use it.`, 0); }
        }
        if (!items.length) { this.engine.hubNote(name, `(ship) Nothing to put into the shipping bin${/_all$/i.test(m[1]) ? " (only tools, armor, food you need and blocks in your pockets)" : ""}.`, 0); continue; }
        const id = request({ op: "machine", name, mode: "put", items, ...(answer.__sun ? {sunShip:true,harvestOp:this.sunBatch?.get(me)?.op} : {manualShip:true}), match: { contains: "shipping_bin" } });
        if (id && answer.__sun) { markSunWork(this,["ship"]); this.sunBatch?.delete(me); }
        if (id) {
          this.hands.set(me, { kind: "machine", id, at: Date.now() });
          this.jobs.set(me, part); this.jobAt.set(me, Date.now());
          hand("machine", { id });
          this.engine.log("hub", `${name}: "${part}" -> shipping bin (${items.map(([a, b]) => `${a} ${b}`).join(", ")})`);
          this.stats.hubActs++;
          later(parts.slice(i + 1));
          break;
        }
        continue;
      }
      if (mc.machineHand !== false && /^machine_stop\b/i.test(part)) { this.engine.pushOp({ op: "machineStop", name }); this.hands.delete(me); this.stats.hubActs++; continue; }
      if (mc.machineHand !== false && (m = /^(machine_make|machine_put|machine_take)\b\s*(.*)$/i.exec(part))) {
        const r = this.machineCommand(name, m[1].toLowerCase(), m[2], parts, i, later);
        if (r.op) {
          if (source==="player") r.op.manualShip=true;
          const id = request(r.op);
          if (id) {
            this.hands.set(me, { kind: "machine", id, at: Date.now() });
            this.jobs.set(me, part); this.jobAt.set(me, Date.now());
            hand("machine", { id });
            this.engine.log("hub", `${name}: "${part}" -> machine hand (${r.op.mode}${r.op.want ? " " + r.op.want + " x" + r.op.n : ""})`);
            this.stats.hubActs++;
            later(parts.slice(i + 1));
            break;
          }
          continue;
        }
        if (!r.replace) continue;
        part = r.replace;
      }
      const chest = mc.chestHand !== false ? parseChestCommand(part) : null;
      if (chest) {
        // v0.37: "여기 상자 만들었어 / 이 상자에 넣어" - the chest by the player (11-28 21:18 Alex used a village chest 80 blocks off)
        const pl = this.playerLine;
        let autoStore=false;
        if (source!=="player" && chest.mode==="store" && chest.at && (mc.preferStocked!==false || mc.chestSigns!==false)) {
          const own=this.ownChestList().some(([x,y,z])=>Math.abs(x-chest.at[0])<=1 && y===chest.at[1] && Math.abs(z-chest.at[2])<=1);
          autoStore=!own;
        }
        const nearPlayer = source==="player" && chest.mode === "store" && !chest.at && pl && Date.now() - pl.at < 120_000 && HERE_CHEST_RE.test(String(pl.text || ""));
        if (this.dupOp(`${chest.mode}|${me}|${JSON.stringify(chest.items)}|${chest.at || ""}`)) continue;
        const allStore = chest.mode === "store" && !chest.items.length;
        const packToo = allStore && pl && Date.now() - pl.at < 180_000 && PACK_TIDY_RE.test(String(pl.text || ""));
        const gifts = allStore ? this.giftIds(name) : [];
        const hints = !chest.at && !nearPlayer ? this.storageHints(name,chest) : [];
        const id = request({ op: chest.mode, name, items: chest.items, ...(hints.length ? {hints,hintDim:this.bodyOf(name)?.dim} : {}), ...(chest.at ? { x: chest.at[0], y: chest.at[1], z: chest.at[2] } : {}), ...(autoStore ? { why:"auto" } : {}), ...(nearPlayer ? { nearPlayer: true } : {}), ...(packToo ? { pack: true } : {}), ...(gifts.length ? { keepIds: gifts } : {}) });
        if (id) {
          this.hands.set(me, { kind: chest.mode, id, at: Date.now(), dest: chest.at?.join(" "), dim: this.bodyOf(me)?.dim });
          hand(chest.mode, { id });
          this.engine.log("hub", `${name}: "${part}" -> chest hand (${chest.mode} ${chest.items.map((it) => it[0] + (it[1] ? " " + it[1] : "")).join(", ") || "all"})`);
          this.stats.hubActs++;
          later(parts.slice(i + 1));
          break;
        }
      }
      if (/^eat(_food)?\b/i.test(part) && this.hubHealth()) {
        // the mod refuses to eat while its hunger is switched off (always "full"): the game script eats and heals instead
        this.engine.pushOp({ op: "eat", name });
        this.stats.hubActs++;
        continue;
      }
      if ((m = /^get\s+(?:minecraft:)?([a-z0-9_]+)(?:\s+(\d+))?\s*$/i.exec(part)) && SMELT_FROM[m[1].toLowerCase()]) {
        // "get iron_ingot 5" fails in the mod (it only crafts); with the raw item in the pockets it is a smelt
        const from = SMELT_FROM[m[1].toLowerCase()], inv = this.inventoryOf(name);
        if (inv[from] > 0) { part = `smelt ${from} ${Math.min(Number(m[2]) || 1, inv[from])}`; this.engine.log("hub", `${name}: "get ${m[1]}" -> "${part}"`); }
      }
      // v0.29: "borrow <item> [n] [from <who>]" (the model, or the hub's own fixes below): from a friend or the player
      let fix = null;
      if ((m = /^borrow\s+(?:minecraft:)?([a-z0-9_]+)(?:\s+(\d+))?(?:\s+from\s+(\S+))?\s*$/i.exec(part))) {
        const it = m[1].toLowerCase(), k = Math.max(1, Math.min(64, Number(m[2]) || 1));
        let t = m[3] ? this.resolve(m[3]) : null;
        if (t?.kind === "companion" && this.moments.social.independent(t.name.toLowerCase())) {
          this.engine.hubNote(name, "(borrow failed) Ask that companion directly with ask_peer. No items moved.",0);
          continue;
        }
        if (t?.kind === "player" && (mc.borrowFromPlayer === false || (!CHEAP_RE.test(it) && !((this.engine.takeOk || 0) > Date.now())))) {
          this.engine.hubNote(name, `(borrow failed) You may not take ${it} out of ${t.name}'s pockets by yourself - ask ${t.name} to hand it over.`, 0);
          continue;
        }
        const lend = t ? { from: t.name, item: it, n: k } : this.lender(name, (i) => (Object.keys(i).some((id) => id === it || id.endsWith("_" + it)) ? [it, k] : null), true);
        if (!lend) { this.engine.hubNote(name, `(borrow failed) Nobody near you carries ${it}.`, 0); continue; }
        fix = { borrow: lend, plain: true };
      }
      // v0.38: nothing of it around (the mod's own "nearby blocks") but the resource map knows a place: walk there first
      // instead of letting the mod search here for minutes (11-28 21:32-21:44 "get oak_log 8" at the village)
      if (!fix && mc.resPlanner !== false && this.res && !this.engine.worldAsk && !this.building?.has(me) && (m = /^(get|mine|collect)\s+(?:minecraft:)?([a-z0-9_]+)(?:\s+(\d+))?\s*$/i.exec(part)) && sourcesFor(m[2])) {
        const it = m[2].toLowerCase(), k = Number(m[3]) || 1, hit = sourcesFor(it), near = this.nearby.get(me);
        const canMake = /(_planks|planks|stick|crafting_table|chest)$/.test(it) && this.carries(name, "log") + this.carries(name, "planks") > 0;
        const key = `${me}|${it}`;
        this.proGoto ||= new Map();
        const body = this.bodyOf(name) || this.posOf(name);
        // v0.38.1: what the map knows about the 24 blocks around (village / base chunks do not count: their logs are
        // houses - 11-29 00:13 "mine oak_log 64" at the village failed, the forest it had cut 40 logs in was 120 away);
        // the mod's own "nearby blocks" list only when the map knows nothing there
        const local = body ? this.res.localCount(it, body, 24) : null;
        const bodyScan = this.nearbyStamp?.get(me);
        const freshScan = bodyScan && body && Date.now()-bodyScan.at < 30_000 && bodyScan.dim === body.dim && Math.hypot(bodyScan.x-body.x,bodyScan.z-body.z) < 8;
        const scanMissing = Boolean(near && Object.keys(near).length && !Object.entries(near).some(([b, c]) => c > 0 && hit(b)));
        const sight = this.scouted?.get(me);
        const found = sight && (sight.item === it || sight.block === it) && body && body.dim === sight.dim && Date.now()-sight.at < 30_000 && Math.hypot(body.x-sight.x,body.y-sight.y,body.z-sight.z) < 8;
        const noneHere = (freshScan && scanMissing) || (local !== null ? local < 4 : scanMissing);
        const failedHere = body && this.res.isBad(body.dim, it, body.x, body.z);
        if (!found && (noneHere || failedHere) && this.carries(name, it) < k && !canMake && (failedHere || Date.now() - (this.proGoto.get(key) || 0) > 180_000)) {
          const c = body ? this.res.find(it, body, { avoid: this.gatherAvoid(), max: Number(mc.resMaxDist ?? 320) || 320 }).find((x) => !x.across) : null;
          if (c && c.dist > 24) {
            this.proGoto.set(key, Date.now());
            this.engine.log("hub", `${name}: "${part}" with none around -> known spot ${c.block} x${c.count} ${c.dist} blocks away: goto ${c.x} ${c.z} first`);
            later([part, ...parts.slice(i + 1)]);
            parts.length = i + 1;
            keep.push(`goto ${c.x} ${c.z}`);
            continue;
          }
          if (failedHere && !c) {
            if (mc.exploreMax !== 0) {
              this.engine.log("hub", `${name}: "${part}" failed around here and no other place is known -> explores for ${it} first`);
              parts.splice(i + 1, 0, `explore for ${it}`, part);
              continue;
            }
            this.steps.delete(me);
            keep.push("stop");
            this.engine.noteOnce?.(`no-source|${me}|${it}`, `${name}: 이 근처에서는 ${it}을 구하지 못했고 다른 채취 장소도 아직 확인되지 않았어요.`, 180_000);
            this.engine.hubNote?.(name, `(no source) "${part}" did not work around here a moment ago and no other place with ${it} is known, so the hub stopped it. Pick something else to do (or go looking farther with \`explore for ${it}\`).`, 20_000);
            break;
          }
        }
      }
      if (!fix && (m = /^get\s+((?:[a-z0-9_]+:)?[a-z0-9_]+)(?:\s+(\d+))?\s*$/i.exec(part)) && !SMELT_FROM[m[1].toLowerCase()]) {
        const before = parts.slice(0, i).join(" ; ");
        const item = m[1].toLowerCase(), k = Number(m[2]) || 1;
        fix = /^(?:[a-z_]+_)?(?:log|stem|wood)$/.test(item.replace(/^minecraft:/, "")) ? this.woodFix(name, k, before) : this.shortFix(name, item, k) || this.tableFix(name, item, before);
      } else if (!fix && (m = /^mine\s+(?:minecraft:)?((?:[a-z_]+_)?(?:log|stem))(?:\s+(\d+))?/i.exec(part))) {
        fix = this.woodFix(name, Number(m[2]) || 1, parts.slice(0, i).join(" ; "));
      }
      if (fix?.borrow) {
        const id = request({ op: "borrow", name, from: fix.borrow.from, items: [[fix.borrow.item, fix.borrow.n]] });
        if (id) {
          this.hands.set(me, { kind: "borrow", id, at: Date.now() });
          hand("borrow", { id });
          this.engine.log("hub", `${name}: ${fix.plain ? `"${part}"` : `"${part}" with no crafting table / wood ->`} borrow ${fix.borrow.item} ${fix.borrow.n} from ${fix.borrow.from}${fix.plain ? "" : " first"}`);
          this.stats.hubActs++; this.stats.borrows = (this.stats.borrows || 0) + 1;
          later(parts.slice(fix.plain ? i + 1 : i));
          break;
        }
      } else if (fix?.ask) {
        // held back: it would only fail or wander off; the companion asks instead (what came after it waits with it)
        this.engine.log("hub", `${name}: "${part}" held back - ${fix.why}`);
        // Rejected before note() assigns a job start. Count this request exactly once.
        if (this.workResult(name,part,false,Symbol(),fix.why)) {
          answer.command = ""; answer.message = "";
          return answer;
        }
        this.engine.hubNote(name, fix.ask, 0);
        if (this.steps.get(me)?.list?.length) this.stopWaiting(name,"제작 조건을 충족하지 못했어요 · " + fix.why,undefined,false);
        this.stats.hubActs++; this.stats.heldBack = (this.stats.heldBack || 0) + 1;
        break;
      }
      // v0.26: ingots / ore drops a craft needs: mine and smelt first (the mod's get cannot), then the craft
      if ((m = /^get\s+((?:[a-z0-9_]+:)?[a-z0-9_]+)(?:\s+(\d+))?\s*$/i.exec(part)) && !SMELT_FROM[m[1].toLowerCase()]) {
        const prep = this.craftPrep(name, m[1].toLowerCase(), Number(m[2]) || 1, parts.slice(0, i).join(" ; ") + " ; " + (this.steps.get(me)?.current || ""));
        if (prep.length) {
          this.engine.log("hub", `${name}: "${part}" needs ingots first -> ${prep.join("; ")}`);
          this.stats.craftPrep = (this.stats.craftPrep || 0) + 1;
          later([...prep.slice(1), part, ...parts.slice(i + 1)]);
          parts.length = i + 1;
          part = prep[0];
        }
      }
      // v0.26: "smelt raw_iron 3" with no raw iron in the pockets ("could not start the smelt (no_input_items)"): mine it first
      if ((m = /^smelt\s+(?:minecraft:)?(raw_[a-z]+)(?:\s+(\d+))?\s*$/i.exec(part)) && ORE_FOR[m[1].toLowerCase()] && this.mc().craftPrep !== false) {
        const raw = m[1].toLowerCase(), want = Number(m[2]) || 1, st = this.status.get(me);
        const have = Number(this.inventoryOf(name)[raw]) || 0;
        const before = parts.slice(0, i).join(" ; ");
        const key = `${me}|${raw}`;
        if (st && Date.now() - st.at < 10 * 60_000 && have < want && !/\bmine\b/.test(before) && Date.now() - (this.craftPrepAt.get(key) || 0) > 4 * 60_000) {
          const cat = this.catalog();
          const ore = cat.prepMissing([[raw, want - have]], {}, this.nearby.get(me) || null).find((c) => /^mine\b/.test(c));
          if (ore) {
            this.craftPrepAt.set(key, Date.now());
            this.engine.log("hub", `${name}: "${part}" with ${have} ${raw} in the pockets -> ${ore} first`);
            later([part, ...parts.slice(i + 1)]);
            parts.length = i + 1;
            keep.push(ore);
            continue;
          }
        }
      }
      if ((m = /^smelt\s+(?:minecraft:)?([a-z0-9_]+)(.*)$/i.exec(part)) && SMELT_FROM[m[1].toLowerCase()]) {
        // "smelt iron_ingot 3" names the result; the mod wants what goes in
        const fixed = `smelt ${SMELT_FROM[m[1].toLowerCase()]}${m[2]}`;
        this.engine.log("hub", `${name}: "${part}" -> "${fixed}"`);
        part = fixed;
      }
      if ((m = /^smelt\s+(?:minecraft:)?((?:[a-z0-9_.-]+:)?[a-z0-9_]+)(?:\s+(\d+))?\s*$/i.exec(part)) &&
          (COOK_FOOD.test(part) || m[1].includes(":") || (mc.smeltGo !== false && !this.smeltNeeded(me, parts.slice(i + 1), m[1].toLowerCase())))) {
        const item = m[1].toLowerCase(), n = Number(m[2]) || 0;
        const wait = this.smeltNeeded(me, parts.slice(i+1), item);
        if (this.dupOp(`smeltGo|${me}|${item}`, 20_000)) continue;
        const id = request({ op: "smeltGo", name, item, n, ...(COOK_FOOD.test(part) ? {recipeOnly:true} : {}), ...(wait ? { wait:true } : {}) });
        if (id) {
          this.hands.set(me, { kind: "smelt", id, at: Date.now(), item, n, wait });
          hand("smelt", { id });
          this.stats.hubActs++;
          this.engine.log("hub", `${name}: "${part}" -> smelt and go (the hub loads the furnace, ${name} does not wait there)`);
          later(parts.slice(i + 1));
          break;
        }
      }
      if (/^(smelt_collect|collect_smelt|smelt\s+collect|furnace_collect|collect_furnace)\b/i.test(part)) {
        if (this.dupOp(`smeltCollect|${me}`, 15_000)) continue;
        const id = request({ op: "smeltCollect", name });
        if (id) { this.hands.set(me, { kind: "smelt", id, at: Date.now() }); hand("smelt", { id }); later(parts.slice(i + 1)); break; }
        continue;
      }
      if (mc.shareFurnace !== false && (m = /^smelt\s+(?:minecraft:)?([a-z0-9_]+)(?:\s+(\d+))?\s*$/i.exec(part))) {
        const item = m[1].toLowerCase(), count = Number(m[2]) || 1;
        const opId = this.engine.pushOp({ op: "furnace", name, item });
        if (opId) Object.defineProperty(answer, "__prep", { value: [...(answer.__prep || []), { opId, item, count }], configurable: true, enumerable: false, writable: true });
        keep.push(part);
        continue;
      }
      if (mc.pocketGive !== false && (m = /^(give|drop)\s+(.+)$/i.exec(part))) {
        const g = parseGive(m[2], (w) => this.resolve(w));
        if (g.target && g.items.length && g.target.name.toLowerCase() !== me) {
          // v0.37: the same hand-over a moment later is a repeat (11-28 20:22 Alex's pickaxe twice: "failed: not carrying it")
          if (this.dupOp(`give|${me}|${g.target.name.toLowerCase()}|${JSON.stringify(g.items)}`, 45_000)) continue;
          const id = request({ op: "give", from: name, to: g.target.name, items: g.items });
          this.stats.hubActs++;
          if (id && this.steps.get(me) && !keep.length) {
            this.hands.set(me,{kind:"give",id,at:Date.now()});
            hand("give",{id});
            later(parts.slice(i+1));
            break;
          }
          continue;
        }
      }
      keep.push(part);
    }
    if (deliveryFailed) {
      if (this.hands.get(me)?.id === 0) this.hands.delete(me);
      this.stopWaiting(name,"게임에 작업 요청을 전달하지 못했어요");
      // A report about the job just finished is still useful even if its hand-over could not be sent.
      answer.command = "";
      if (ANNOUNCE_RE.test(answer.message || "") || DOING_RE.test(answer.message || "")) answer.message = "";
      return answer;
    }
    const words = keep.filter((s) => notCommand(s));   // v0.161.0
    if (words.length) {
      keep.splice(0, keep.length, ...keep.filter((s) => !notCommand(s)));
      this.engine.log("hub", `${name}: "${words.join("; ").slice(0, 120)}" is not a command -> left out`);
      if (source === "player" && !keep.length && !answer.__hand && !answer.__build && !this.steps.get(me)?.list?.length)
        this.engine.hubNote(name, `(command) "${words[0].slice(0, 80)}" is not a command, nothing was started. Use a command from your list, or say in one short line that you cannot do it.`, 0);
    }
    answer.command = keep.join("; ");
    const plan = this.steps.get(me);
    if (plan && /^goto\b/i.test(answer.command)) plan.current=answer.command;
    if (plan && answer.__hand) {
      plan.waitHand = true;
      plan.handId = answer.__hand.id;
      plan.handAt = Date.now(); delete plan.orphanAt;
      delete plan.ready;
    }
    if (plan && answer.__build) { plan.waitBuild = true; plan.buildId = this.building?.get(me)?.id; plan.handAt = Date.now(); }
    if ((answer.__hand || answer.__build) && !answer.command && /^goto\b/i.test(this.jobs.get(me) || "")) {
      // A script operation replaced this walk. Do not send the old walk again after the operation ends.
      this.jobs.delete(me);
      this.jobAt.delete(me);
    }
    return answer;
  }

  /**
   * v0.89.0: build_plan <plan> (checked, materials first, then the player's spot) / build_plan_at <x> <y> <z> <facing>
   * (the spot came from the player's marks: the saved plan is built there). Returns { id, bp } when a build started,
   * "wait" when it gets blocks or asks for the spot first, else null.
   */
  planCommand(name, mode, rest, parts, i, later, keep, { source = "", said = "" } = {}) {
    const me = String(name).toLowerCase();
    this.ownPlans = this.ownPlans || new Map();
    if (mode === "at") {
      const saved = this.ownPlans.get(me);
      const nums = (String(rest).match(/-?\d+/g) || []).map(Number);
      const facing = FACINGS.find((f) => new RegExp(`\\b${f}\\b`, "i").test(rest)) || "south";
      if (!saved || nums.length < 3 || Date.now() - saved.at > 60 * 60_000) { this.engine.log("hub", `${name}: build_plan_at without a plan`); return null; }
      return this.planStart(name, saved.plan, { x: nums[0], y: nums[1], z: nums[2] }, facing);
    }
    let plan = mode === "ready" ? this.designer.take(name) : parsePlan(rest, this.creative() ? CREATIVE_LIMITS : undefined);
    if (!plan) { this.engine.log("hub", `${name}: build_plan_ready without a design`); return null; }
    if (plan.change) { this.designer.ready.delete(me); return this.changeTo(name, (this.store.life().places || []).find((p) => p.name === plan.change), plan); }   // v0.160.0
    if (mode !== "ready" && source !== "player") {   // v0.171.0: first what it began, before the next one is started
      const open = this.unfinished(name).find((p) => !(Date.now() - (p.finish?.at || 0) < FINISH_GAP) || (plan.name && bareName(p).toLowerCase() === String(plan.name).toLowerCase()));
      if (open) { this.engine.log("hub", `${name}: build_plan ${plan.name || ""} waits, ${open.name} is not finished yet`); return this.finishBuild(name, bareName(open), parts, i, later, keep, source); }
    }
    if (mode !== "ready") {   // v0.157.0: asked for by the player or big -> designed in a call of its own, then it comes back as build_plan_ready
      const idea = IDEA_RE.exec(rest)?.[1] || "", head = String(rest).split("|")[0].trim(), body = this.bodyOf(name), room = this.planRoom(name, head, plan.name || head.split(/\s+/)[0], idea);
      if (/\binside\b/i.test(head) && !room && this.engine.siteReady?.()) {
        const own = this.roomOf(name, body);
        this.engine.hubNote(name, `(build_plan) \`inside\` is for the inside of your own finished house (5 to 13 blocks wide)${own ? `. Go there first (\`goto ${own.x} ${own.z}\`), then send it again` : ", and you have none here. Build one first (`build cabin`), or leave out `inside`"}.`, 0);
        this.engine.log("hub", `${name}: build_plan inside refused (${own ? "too far from its house" : "no house"})`);
        return null;
      }
      if (room && !plan.error) { plan.inside = true; plan.idea = idea; }
      if (!plan.error && plan.kind === "custom") plan.parts = String(rest).split("|").slice(1).map((x) => x.trim()).filter((x) => x && !/^idea\b/i.test(x));
      plan.asked = source === "player"; plan.idea = idea;
      const why = this.designer.wants(name, plan, idea, source);
      if (why && this.designer.start(name, { plan, head: String(rest).split("|")[0].trim(), idea, draft: String(rest).split("|").slice(1).filter((x) => !/^\s*idea\b/i.test(x)).join("|"), why, room: room?.space, found: room ? this.rooms?.get(me)?.found || [] : [], rest: parts.slice(i + 1), said })) return "wait";
    }
    if (plan.error) {
      this.engine.hubNote(name, `(build_plan) Your plan was not accepted: ${plan.error}. Fix it and send build_plan again, or drop the idea.`, 0);
      this.engine.log("hub", `${name}: build_plan refused - ${plan.error}`);
      return null;
    }
    if (plan.errors.length && mode !== "ready") this.engine.hubNote(name, `(build_plan) Left out of your plan: ${plan.errors.slice(0, 4).join("; ")}. The rest goes ahead.`, 0);
    const inRoom = plan.inside ? this.planRoom(name, "inside", plan.name, "")?.space : null;   // v0.160.0: furniture stands in the room, not on the lawn
    if (inRoom) {
      plan = fitRoom(plan, inRoom);
      if (!plan.cells.length) { this.engine.hubNote(name, "(build_plan) Nothing of that fits into your room. Draw it inside its size, smaller.", 0); return null; }
    }
    this.ownPlans.set(me, { plan, at: Date.now() });
    const key = `${me}|${plan.name}`;
    this.planPrepAt = this.planPrepAt || new Map();
    if (this.mc().buildPrep !== false && Date.now() - (this.planPrepAt.get(key) || 0) > 20 * 60_000) {
      const prep = this.planMaterials(name, plan);
      if (prep.length) {
        this.planPrepAt.set(key, Date.now());
        this.engine.log("hub", `${name}: build_plan ${plan.name} needs blocks first -> ${prep.join("; ")}`);
        later([...prep.slice(1), parts[i], ...parts.slice(i + 1)]);
        keep.push(prep[0]);
        return "wait";
      }
    }
    if (inRoom) {
      const r = this.planStart(name, plan, { x: inRoom.x, y: inRoom.y, z: inRoom.z, room: true }, inRoom.facing);
      if (r) this.designer.ready.delete(me);
      return r;
    }
    // v0.92.0: built right away near the companion (the game script finds free ground; protected places and base yards
    // are circles it keeps out of); "ask" = the player marks the spot as before
    if (!plan.ask && this.mc().planAnywhere !== false) {
      const pos = this.posOf(name);
      let near = null;
      if (plan.at && pos && Number.isFinite(pos.x) && Math.hypot(plan.at[0] - pos.x, plan.at[2] - pos.z) <= 32) near = { nx: plan.at[0], nz: plan.at[2] };
      if (!near && !plan.here) { const spot = this.planSpot(name, plan); if (spot) return this.planStart(name, plan, { nx: spot.x, nz: spot.z }, spot.facing, { by: spot.by }); }
      return this.planStart(name, plan, near, this.planFacing(name));
    }
    if (!this.site) return null;
    this.site.ask(name, { kind: "plan", word: plan.name, dims: [plan.w, plan.d, plan.h], after: parts.slice(i + 1) });
    const nk = this.engine.gameStatus?.playerName || this.mc().playerName || this.store.config.userName || "";
    if (nk) keep.push(`follow ${nk}`);
    return "wait";
  }
  deckStage(name) {
    const b=this.bodyOf(name);
    if (!b || this.mc().allowBuild===false || this.engine.worldAsk || !this.engine.deckReady?.()) return null;
    const stage=platformWork(this.store.life(),name,b.dim);
    return stage && Math.hypot(stage.row.x-b.x,stage.row.z-b.z)<=160 ? stage : null;
  }
  unfinished(name, { any = false } = {}) {
    const b = this.posOf(name), e = this.engine;
    if (!b || !Number.isFinite(b.x) || this.mc().allowBuild === false || e.worldAsk || !e.finishReady?.()) return [];
    const busy=[...(this.building?.values() || [])].map(r=>r.finish || r.label);
    const list=unfinishedOf(this.store.life().places || [], {name,x:b.x,z:b.z,dim:this.bodyOf(name)?.dim || "",busy,any});
    const stage=this.deckStage(name);
    if (!stage) return list;
    const row=stage.row;
    if (any) return [row,...list];
    // Keep a previous drawing for manual resumption without starting a second deck during this stage.
    const base=bareName(row).toLowerCase().replace(/[_ -]?(platform|deck)$/,"");
    const other=list.filter(p=>!base || bareName(p).toLowerCase()!==base);
    if (row.halted || (row.finish?.tries||0)>=5 || busy.includes(row.name)) return other;
    return [row,...other];
  }
  /** v0.171.0: a companion with nothing to do goes on with its unfinished build (no model call). true = it does. */
  finishIdle(c) {
    const me = c.name.toLowerCase();
    if (this.building?.has(me) || this.designer?.jobs.has(me)) return false;
    const p = this.unfinished(c.name).find((x) => !(Date.now() - (x.finish?.at || 0) < FINISH_GAP));
    if (!p) return false;
    this.engine.log("hub", `${c.name}: nothing to do -> goes on with ${p.name} (try ${(p.finish?.tries || 0) + 1})`);
    Promise.resolve(this.serve(c.name, { reason: "Finishing what it began.", command: `finish_build ${bareName(p)}`, message: "" }, {}, null, { source: "free" })).catch((e) => this.engine.log("hub", `${c.name}: ${e.message}`));
    return true;
  }
  /** v0.171.0: finish_build [name]: the missing blocks first, then there, then the rest of it. */
  finishBuild(name, rest, parts, i, later, keep, source) {
    const me = String(name).toLowerCase(), e = this.engine, body = this.posOf(name), said = String(rest || "").trim();
    const no = (why, tell) => { e.log("hub", `${name}: finish_build refused (${why})`); if (tell) e.hubNote(name, `(finish_build) ${tell}`, 0); return null; };
    if (!e.finishReady?.()) {
      if (!this.finishTold) { this.finishTold = true; e.systemChat?.("§e[허브] 짓다 만 것 이어 짓기는 허브의 게임 연결에서 스크립트를 업데이트하고 게임을 다시 켜야 돼요§r"); }
      return no("old game script", "It does not work yet: the game script needs an update first.");
    }
    if (!body || !Number.isFinite(body.x)) return no("not in the game");
    const row = pickUnfinished(this.unfinished(name, { any: true }), said, name);
    if (!row) return no("nothing unfinished", `There is no unfinished build${said ? ` called "${said}"` : ""} near you.`);
    const stage=row.built && this.deckStage(name);
    const deck=stage && stage.row===row ? platformTodo(stage,this.inventoryOf(name),this.creative()) : null;
    if (row.built && !deck) return no("platform no longer active");
    const target=deck ? {...row,todo:deck} : row;
    const free = this.creative(), title = bareName(row), step = `finish_build ${title}`, now = Date.now(), run = (this.finishRun ||= new Map()).get(me);
    const going = run && run.place === row.name && now - run.at < 40 * 60_000 ? run : { place: row.name, at: now, prep: false, walked: 0 };
    if (going !== run) {   // a new try
      this.finishRun.set(me, going);
      row.finish = { at: now, tries: (row.finish?.tries || 0) + 1 };
      this.store.saveLife();
    }
    if (!free && !going.prep && this.mc().buildPrep !== false) {
      going.prep = true;
      const inv = this.inventoryOf(name), prep = Object.keys(inv).length ? this.houseMaterials(name, finishNeed(target), inv) : [];
      if (prep.length) {
        e.log("hub", `${name}: ${step} needs blocks first -> ${prep.join("; ")}`);
        later([...prep.slice(1), step, ...parts.slice(i + 1)]);
        keep.push(prep[0]);
        return "wait";
      }
    }
    const f = footprint(row) || { x0: row.x, x1: row.x, z0: row.z, z1: row.z }, gap = Math.max(f.x0 - body.x, body.x - f.x1, f.z0 - body.z, body.z - f.z1);
    if (gap > 24 && going.walked < 2) {
      going.walked++;
      later([step, ...parts.slice(i + 1)]);
      keep.push(`goto ${f.x0 - 2} ${f.z0 - 2}`);
      return "wait";
    }
    this.finishRun.delete(me);
    const op = finishOp(target, { free });
    if (!op) return no("no drawing of it", `The drawing of ${title} is gone. Leave it.`);
    const id = e.pushOp({ op: "build", name, bp: "plan", plan: true, ...(free ? { free: true } : {}), note: "이어 짓기", label: title, door: 0, sunk: false, avoid: [], ...op.op, ...(deck?{deckDim:row.dim}:{}) });
    if (!id) return null;
    this.jobs.set(me, `build_plan ${title}`);
    (this.building ||= new Map()).set(me, { id, bp: "plan", label: title, spot: "", dim: row.dim || "", at: now, cleanup: row.cleanup || { keep: true }, prop: false, finish: row.name, resume: true, parts: row.parts || null, cells: op.op.fill ? null : op.op.cells });
    if (deck) this.building.get(me).change={place:row.name,deck:{step:stage.step,index:stage.index,project:stage.project,total:deck.cells.length,waitLight:deck.waitLight}};
    e.log("hub", `${name}: goes on with ${row.name} at ${op.op.x} ${op.op.y} ${op.op.z} (${op.op.fill ? `${target.todo.placed} of ${target.todo.cells.length} stood` : "drawn again at its old place, level"})`);
    return { id, bp: "plan" };
  }
  keepDesign(ev, active) {
    if (ev.bp !== "plan" || ev.placed || !active?.parts?.length || active.prop || !/no free flat spot|spot is not free/i.test(ev.reason || "")) return false;
    const e = this.engine, life = this.store.life(), list = life.unbuilt ||= [], name = ev.name, title = String(active.label || ev.label), body = this.bodyOf(name), ko = title.replace(/_/g, " ");
    let row = list.find((r) => r.title === title && r.name === name);
    if (!row) { row = { name, title, tries: 0 }; list.push(row); }
    Object.assign(row, { parts: active.parts, cleanup: active.cleanup, dim: active.dim || "", x: Math.round(body?.x ?? 0), z: Math.round(body?.z ?? 0), w: ev.w || 0, d: ev.d || 0, at: Date.now(), tries: row.tries + 1 });
    life.unbuilt = list.sort((a, b) => b.at - a.at).slice(0, 12);
    this.store.saveLife();
    const to = /no free flat spot/i.test(ev.reason) && row.tries <= 2 ? this.openLand(name, Math.max(row.w, row.d)) : null;
    e.log("hub", `${name}: no room for ${title} -> the design is kept${to ? `, looks for open land around ${to.x} ${to.z} (try ${row.tries})` : ""}`);
    e.add?.({ kind: "event", type: "note", text: `${name}: ${ko} 지을 자리가 없어서 설계를 보관${to ? `, 빈 땅을 찾으러 가요 (${to.x}, ${to.z})` : "해요"}` });
    e.systemChat?.(`§7[허브] ${name}: ${ko} 자리가 없어서 설계는 남겨 뒀어요${to ? ". 빈 땅을 찾아 더 가 볼게요" : ". 넓은 곳에서 다시 지으라고 하면 돼요"}§r`);
    if (to) this.siteGo(name, `goto ${to.x} ${to.z}; build_saved ${title}`, "there was no room near here");
    else e.hubNote(name, `(build failed) There is no room for ${title} here. Its design is kept: on open ground say \`build_saved ${title}\`. Do not design it again.`, 0);
    return true;
  }
  savedBuilt(name, title) {
    const life = this.store.life(), before = life.unbuilt?.length || 0;
    if (!before) return;
    life.unbuilt = life.unbuilt.filter((r) => !(r.name === name && r.title === title));
    if (life.unbuilt.length !== before) this.store.saveLife();
  }
  /** The nearest land away from everything known: 72 to 136 blocks out (the game script itself looked 80 blocks around). */
  openLand(name, size) {
    const b = this.posOf(name), dim = this.bodyOf(name)?.dim || "";
    if (!b || !Number.isFinite(b.x)) return null;
    const boxes = (this.store.life().places || []).filter((p) => !p.dim || !dim || p.dim === dim).map((p) => footprint(p)).filter(Boolean), circles = this.planAvoid(name).filter((a) => a.length === 3);
    const tried = (this.store.life().unbuilt || []).filter((r) => !dim || !r.dim || r.dim === dim);
    let best = null;
    for (const r of [72, 104, 136]) for (let i = 0; i < 16; i++) {
      const x = Math.round(b.x + r * Math.cos(i * Math.PI / 8)), z = Math.round(b.z + r * Math.sin(i * Math.PI / 8));
      const gap = Math.min(64, ...boxes.map((q) => Math.hypot(Math.max(q.x0 - x, 0, x - q.x1), Math.max(q.z0 - z, 0, z - q.z1))), ...circles.map((c) => Math.hypot(c[0] - x, c[1] - z) - c[2]), ...tried.map((t) => Math.hypot(t.x - x, t.z - z) - 24));
      const score = Math.min(gap, size + 16) * 2 - r / 4;
      if (gap > size / 2 + 4 && (!best || score > best.score)) best = { x, z, score };
    }
    return best;
  }
  /** build_saved [name] [at x y z | by <place>]: puts a kept design in the designer's hand. */
  savedPlan(name, rest) {
    const e = this.engine, me = String(name).toLowerCase(), list = this.store.life().unbuilt || [], t = String(rest || ""), key = (s) => String(s).toLowerCase().replace(/[_\s]+/g, " ").trim(), said = key(t.split(/\s+(?:at|by|here|keep|temp)\b/i)[0]);
    const own = [...list].sort((a, b) => (b.name.toLowerCase() === me) - (a.name.toLowerCase() === me) || b.at - a.at), row = said ? own.find((r) => key(r.title) === said) || own.find((r) => key(r.title).includes(said) || said.includes(key(r.title))) : own[0];
    if (!row) { e.log("hub", `${name}: build_saved without a kept design`); e.hubNote(name, `(build_saved) No such design is kept.${list.length ? ` Kept: ${list.map((r) => r.title).join(", ")}.` : ""}`, 0); return false; }
    const plan = planOf({ parts: row.parts }, row.title, this.creative() ? CREATIVE_LIMITS : undefined), h = parsePlan(`x keep ${/\b(?:at|by)\b.*$/i.exec(t)?.[0] || ""} | block stone 0 0 0`);
    if (!plan || plan.error) { e.hubNote(name, "(build_saved) That design does not fit this world.", 0); return false; }
    Object.assign(plan, { cleanup: row.cleanup || { keep: true }, at: h.at, by: h.by, here: !h.by });
    if (row.name.toLowerCase() !== me) { row.name = this.bodyOf(name)?.name || name; this.store.saveLife(); }
    this.designer.ready.set(me, { plan, at: Date.now() });
    return true;
  }
  /**
   * v0.160.0: place_block <block> [x y z | here] [high|panel|facing <side>] [top] [open] [instead] / remove_block [x y z] /
   * change_build <place> | <what changes> (designed again, only the difference is built) / fix_build <place> (stairs and
   * trapdoors the wrong way round, holes in table tops). Companions touch what a companion built; the rest only for the player.
   */
  changeCommand(name, cmd, rest, source, after = []) {
    const e = this.engine, body = this.bodyOf(name), dim = body?.dim || "", st = e.stateRaw || {}, user = this.store.config.userName || "the player";
    const no = (why, tell) => { e.log("hub", `${name}: ${cmd} refused (${why})`); if (tell) e.hubNote(name, `(${cmd}) ${tell}`, 0); return null; };
    if (!body) return no("not in the game");
    if (!e.siteReady?.()) { if (!this.changeTold) { this.changeTold = true; e.systemChat?.("§e[허브] 블록 놓기와 지은 것 고치기는 허브의 게임 연결에서 스크립트를 업데이트하고 게임을 다시 켜야 돼요§r"); } return no("old game script", "It does not work yet: the game script needs an update first."); }
    const mine = (this.store.life().places || []).filter((p) => p.blocks?.length && (!p.dim || !dim || p.dim === dim));
    if (cmd === "change_build" || cmd === "fix_build") {
      const [word, ...more] = String(rest).split("|"), want = more.join("|").replace(/^\s*idea\s*:?/i, "").trim(), said = word.replace(/_/g, " ").trim();
      const own = mine.filter((p) => String(p.owner || "").toLowerCase() === String(name).toLowerCase()), byAge = (l) => [...l].sort((a, b) => (b.at || 0) - (a.at || 0));
      const pl = said ? mine.find((p) => p.name.toLowerCase() === said.toLowerCase()) || placeNamed(byAge(own), said, { exact: true }) || placeNamed(byAge(mine), said, { exact: true }) : byAge(own)[0];
      if (!pl) return no(`no build "${said}"`, `There is no finished build called "${said}". Yours: ${own.slice(-8).map((p) => p.name.replace(/^.*?'s\s+/, "")).join(", ") || "none"}.`);
      if (Math.hypot(pl.x - body.x, pl.z - body.z) > 96) return no("too far away", `${pl.name} is too far away. Go there first (\`goto ${pl.x} ${pl.z}\`).`);
      const parts = this.partsOf(pl);
      if (!parts) return no("no drawing of it", `The drawing of ${pl.name} is gone, so it cannot be changed as a whole. Single blocks work: \`place_block\`, \`remove_block\`.`);
      if (cmd === "fix_build") return this.changeTo(name, pl, planOf({ parts }, "x", CREATIVE_LIMITS));
      if (!want) return no("no change named", "Say what changes: `change_build <name> | <what is different afterwards>`.");
      const label = pl.name.replace(/^.*?'s\s+/, "").replace(/\s*\(.*$/, "").replace(/\s+/g, "_");
      if (this.designer.start(name, { plan: null, head: `${label} keep`, idea: want, draft: "", why: "change", rest: after, change: { place: pl.name, parts, want } })) return "wait";
      return no("no model for the design", "The design model does not answer now. Try again later.");
    }
    const t = String(rest || ""), asked = source === "player" || (this.playerLine && Date.now() - this.playerLine.at < 120_000), at = (t.match(/-?\d+/g) || []).map(Number).slice(0, 3);
    const look = this.lookSaid && Date.now() - this.lookSaid.at < 180_000 ? this.lookSaid.pos : null;
    const recorded = (p) => mine.find((q) => q.blocks.some((b) => b[0] === p[0] && b[1] === p[1] && b[2] === p[2]));
    let cells, row = null, up = false, label;
    if (cmd === "remove_block") {
      const p = at.length === 3 ? at : asked && look ? look.slice(0, 3) : null;
      if (!p) return no("no place", "Say which block: `remove_block <x> <y> <z>`.");
      row = recorded(p);
      if (!row && source !== "player") return no("not built by a companion", `Without being asked you take away only blocks a companion built. That one is not in any record.`);
      cells = [[...p, "air", null]]; label = "블록 빼기";
    } else {
      const word = t.trim().split(/\s+/)[0] || "", id = PLAN_BLOCK_RE.test(word.toLowerCase().replace(/^minecraft:/, "")) || FREE_ITEM_RE.test(word.toLowerCase()) ? word.toLowerCase().replace(/^minecraft:/, "") : this.blockWord(name, word);
      if (!id || /_bed$/.test(id) || !(PLAN_BLOCK_RE.test(id) || (this.creative() && RICH_BLOCK_RE.test(id)) || (FREE_ITEM_RE.test(id) && !/_bed$|^(?:painting|item_frame|armor_stand|ladder)$/.test(id)))) return no(`${word} cannot be placed`, /_bed$/.test(String(id)) ? "A bed goes in with `furnish`." : `"${word}" cannot be set down this way. Use an ordinary building or decoration block.`);
      const instead = /\binstead\b|\breplace\b/i.test(t);
      let p = at.length === 3 ? at : null;
      if (!p && asked && look && Math.hypot(look[0] - body.x, look[2] - body.z) <= 48) p = instead ? look.slice(0, 3) : [look[0], look[1] + 1, look[2]];
      if (!p) p = [Math.floor(body.x) + 1, Math.floor(body.y), Math.floor(body.z)];
      if (Math.hypot(p[0] - body.x, p[2] - body.z) > 64) return no("too far away", "That spot is too far away. Go closer first.");
      row = instead ? recorded(p) : mine.find((q) => { const f = footprint(q); return f && p[0] >= f.x0 && p[0] <= f.x1 && p[2] >= f.z0 && p[2] <= f.z1; }) || null;
      if (instead && !row && source !== "player") return no("not built by a companion", "Without being asked you replace only blocks a companion built.");
      const one = PLAN_BLOCK_RE.test(id) ? parsePlan(`x keep | block ${id} 0 0 0 ${t.trim().split(/\s+/).slice(1).filter((w) => !/^-?\d+$/.test(w)).join(" ")}`, CREATIVE_LIMITS) : null;
      const compass = /\b(?:facing|high|panel)\s+(?:north|south|east|west)\b/i.test(t);   // seen from the player's side otherwise
      const face = compass || !Number.isFinite(st.x) ? "south" : this.planFacing(name);
      cells = one?.cells?.length ? planLayout(one, face).cells.map((c) => [p[0] + c[0], p[1] + c[1], p[2] + c[2], String(c[3][0]).replace(/^=/, ""), c[4] || null, null]) : [[...p, id, /^(?:furnace|smoker|blast_furnace|chest|barrel|lectern|loom|stonecutter|grindstone|bell)$/.test(id) ? { facing: face } : null, null]];
      up = !instead && cells.length === 1; label = `${id} 놓기`;
      if (!this.creative() && !(Number(this.inventoryOf(name)[id]) > 0)) return no(`carries no ${id}`, `You carry no ${id}. Get one first (\`get ${id} 1\`).`);
    }
    return this.sendChange(name, cells, { label, row, up });
  }
  /** The parts of a build that stands: kept with its place, or (built before v0.160.0) in the kept designs. */
  partsOf(pl) {
    if (Array.isArray(pl.parts) && pl.parts.length) return pl.parts;
    const title = pl.name.replace(/^.*?'s\s+/, "").replace(/\s*\(.*$/, "");
    try {
      const dir = path.join(this.store.dir || "", "designs"), tail = `-${String(pl.owner || "").toLowerCase()}-${title}.json`;
      for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(tail)).sort().reverse()) {
        const parts = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")).parts;
        if (Array.isArray(parts) && locate(planOf({ parts }, "x", CREATIVE_LIMITS), pl.blocks)) return parts;
      }
    } catch {}
    return null;
  }
  /** v0.160.0: makes the build at a place look like `next`. */
  changeTo(name, pl, next) {
    const e = this.engine, parts = pl && this.partsOf(pl), old = parts && planOf({ parts }, "x", CREATIVE_LIMITS), spot = old && !old.error ? locate(old, pl.blocks) : null;
    if (!spot || !next || next.error) { e.log("hub", `${name}: change of ${pl?.name || "?"} not possible (${next?.error || "its place was not found"})`); e.hubNote(name, "(change_build) That did not work: the build does not stand there any more the way it was drawn.", 0); return null; }
    const cells = difference(next, spot, pl.blocks, { old });
    if (!cells.length) { e.hubNote(name, `(change_build) Nothing is different: ${pl.name} already looks like that.`, 0); return null; }
    return this.sendChange(name, cells, { label: `${pl.name.replace(/^.*?'s\s+/, "").replace(/\s*\(.*$/, "")} 고치기`, row: pl, parts: next.parts });
  }
  sendChange(name, cells, { label, row = null, up = false, parts = null }) {
    const me = String(name).toLowerCase(), e = this.engine;
    const id = e.pushOp({ op: "build", name, bp: "plan", plan: true, room: true, over: !up, ...(up ? { up: true } : {}), ...(this.creative() ? { free: true } : {}), label, facing: "", door: 0, sunk: false, avoid: [], ...cellsOp(cells) });
    if (!id) return null;
    this.jobs.set(me, `build_plan ${label}`);
    (this.building ||= new Map()).set(me, { id, bp: "plan", label, spot: "", dim: this.bodyOf(name)?.dim, at: Date.now(), cleanup: { keep: true }, change: { place: row?.name || "", cells, parts } });
    e.log("hub", `${name}: ${label} (${cells.length} blocks${row ? `, ${row.name}` : ""}) at ${cells[0].slice(0, 3).join(" ")}`);
    return { id, bp: "plan" };
  }
  /** v0.160.0: what the game says about a change. */
  changeEvent(ev, active, receipt = "") {
    const e = this.engine, c = active.change, row = (this.store.life().places || []).find((p) => p.name === c.place);
    if (!/^(done|failed|stopped|stalled)$/.test(ev.state)) { if (ev.state === "need") e.hubNote(ev.name, `(build need) ${ev.count} more ${String(ev.slots || "").replace(/=/g, "")} needed for the change; get them, it goes on by itself.`, 0); return; }
    const placed = Array.isArray(ev.blocks) ? ev.blocks : [];
    if (row && placed.length) {
      // set down one up: the game says where it really went
      const cells = placed.map((b) => [Number(b[0]), Number(b[1]), Number(b[2]), String(b[3])]);
      row.blocks = merged(row.blocks, cells);
      if (ev.state === "done" && c.parts) row.parts = c.parts;
      if (c.deck) {
        const completed=finishPlatform(this.store.life(),ev.name,c.deck,ev);
        if (completed || (ev.state==="done" && c.deck.waitLight)) delete row.finish;
        if (completed) e.add?.({kind:"event",type:"note",text:ev.name+" 프로젝트 진행 · "+c.deck.step+" 완료"});
        e.emit?.("life",{life:this.store.life()});
      }
      this.store.saveLife();
    }
    const plan = this.steps?.get(String(ev.name).toLowerCase());
    if (c.deck && ev.state==="done" && plan?.waitBuild) {
      plan.waitBuild=false;
      if (plan.list.length) plan.ready=this.readyStep(String(ev.name).toLowerCase(),"build",ev.at);
      else this.steps.delete(String(ev.name).toLowerCase());
    }
    if (c.deck && ev.state==="done" && c.deck.waitLight) {
      e.add?.({kind:"event",type:"note",text:ev.name+" · 발판과 난간 설치, 랜턴이 더 필요해요"});
      e.hubNote(ev.name,"(platform) Floor and railing in place. A lantern is still needed. Use finish_build "+active.label+" when ready.",0);
      return;
    }
    e.add?.({ kind: "event", type: "note", text: `${ev.name}: ${active.label} ${ev.state === "done" && ev.placed ? `끝 (${ev.placed}블록)` : `안 됨 (${ev.reason || "막혀 있어요"})`}` });
    if (plan?.waitBuild) { plan.waitBuild = false; plan.ready = this.readyStep(String(ev.name).toLowerCase(), "build", ev.at); if (plan.list.length) return; }
    e.hubNote(ev.name, ev.state === "done" && ev.placed ? `(change done) ${active.label.replace(/고치기$/, "changed").replace(/놓기$/, "set down").replace(/^블록 빼기$/, "block taken away")} (${ev.placed} blocks${ev.skipped ? `, ${ev.skipped} not possible` : ""}).${receipt}` : `(change failed) ${ev.reason || "something is in the way there"}. Nothing was changed${ev.placed ? " beyond " + ev.placed + " blocks" : ""}; do not say it worked.`, 0);
  }
  /**
   * v0.92.0: the build op for a plan. at = { x, y, z } (a marked spot, built exactly there) or { nx, nz } (search near
   * there) or null (search in front of the companion). How long it stays goes with it (cleanup) and is told in the chat.
   */
  planStart(name, plan, at, facing, opts = {}) {
    const me = String(name).toLowerCase();
    let cleanup = plan.cleanup;
    if (!cleanup && opts.prop) cleanup = { minutes: 15 };
    if (!cleanup) {
      cleanup = { minutes: 60 };
      this.engine.hubNote(name, "(build_plan) You did not say whether it stays, so it counts as temporary: it is taken down in 60 minutes. Next time put `keep` or `temp <minutes>` in the head.", 0);
    }
    const L = planLayout(plan, facing);
    const avoid = (at && Number.isFinite(at.x)) || opts.avoid === false ? [] : this.planAvoid(name);
    if (opts.prop) L.cells.forEach((c) => { c[5] = (c[5] || 0) | 8; });   // v0.93.0: a hub prop, nothing from the pockets
    const level = opts.prop || at?.room ? [] : levelGroups(plan, L);   // v0.171.0: a floor is level, with a base down to the lower ground
    const op = { op: "build", name, bp: "plan", plan: true, ...(level.length ? { level } : {}), ...(this.creative() ? { free: true } : {}), note: cleanup.keep ? "계속 둠 (!철거로 치우기)" : `${cleanup.minutes}분 뒤 치움 (!철거 유지로 남기기)`, label: plan.name, w: L.w, d: L.d, h: L.h, cells: L.cells, facing: L.facing, door: 0, sunk: false, avoid };
    if (at && Number.isFinite(at.x)) Object.assign(op, { x: at.x, y: at.y, z: at.z, ...(at.room ? { room: true } : {}) });
    else if (at && Number.isFinite(at.nx)) Object.assign(op, { nx: at.nx, nz: at.nz });
    const id = this.engine.pushOp(op);
    if (!id) return null;
    if (this.designer?.ready.get(me)?.plan === plan) this.designer.ready.delete(me);
    this.jobs.set(me, `build_plan ${plan.name}`);
    this.building = this.building || new Map();
    this.building.set(me, { id, bp: "plan", label: plan.name, spot: "", dim: this.bodyOf(name)?.dim, at: Date.now(), cleanup, prop: !!opts.prop, parts: Array.isArray(plan.parts) ? plan.parts : null, cells: at?.room ? null : L.cells });
    this.engine.log("hub", `${name}: build_plan ${plan.name} ${L.w}x${L.d} ${op.x !== undefined ? `${at.room ? "inside its house " : ""}at ${op.x} ${op.y} ${op.z}` : opts.by ? `${opts.by} (around ${op.nx} ${op.nz})` : "near it"} facing ${L.facing} (${L.cells.length} blocks, ${cleanup.keep ? "keep" : `temp ${cleanup.minutes} min`})`);
    return { id, bp: "plan" };
  }
  decorCommand(name, rest, source) {
    const me = String(name).toLowerCase(), e = this.engine, user = this.store.config.userName || "The player", st = e.stateRaw || {};
    const no = (why, tell) => { e.log("hub", `${name}: decorate_house refused (${why})`); if (tell) e.hubNote(name, `(decorate) ${tell}`, 0); return null; };
    if (this.mc().allowBuild === false) return no("building is switched off", "Building is switched off, so nothing is decorated.");
    if (this.engine.worldAsk) return no("this world has no save yet", "");
    const asked = this.decorAsked && Date.now() - this.decorAsked.at < 10 * 60_000 ? this.decorAsked : null;
    const own = source !== "player" && !asked ? this.decorOwn(name) : null, of = /\b(?:of|for)\s+(\S+)/i.exec(String(rest || ""))?.[1] || "";
    if (source !== "player" && !asked && (!own || /\barea\b/i.test(String(rest)) || (of && of.toLowerCase() !== me)))
      return no("nobody asked", `Without being asked you decorate only your own finished house, once${own ? "" : " (you have none left to decorate)"}. Other buildings only when ${user} asks; you may offer it in one short line.`);
    if (e.decorReady?.() === false) { e.systemChat?.("§e[허브] 건물 꾸미기는 허브의 게임 연결에서 스크립트를 업데이트하고 게임을 다시 켜야 돼요§r"); return no("old game script", "It does not work yet: the game script needs an update first."); }
    const free = this.creative(), D = parseDecor(rest, { free, hint: asked?.text || "" });
    const dim = this.bodyOf(name)?.dim || st.dimension || "";
    const near = Number.isFinite(st.x) ? st : this.posOf(name) || {};
    const houses = (this.store.life().places || []).filter((p) => p.house && Number.isFinite(p.house.x) && p.house.w > 0 && p.house.d > 0 && (!p.dim || !dim || p.dim === dim))
      .map((p) => ({ p, d: Math.hypot(Math.max(p.house.x - near.x, 0, near.x - p.house.x - p.house.w + 1), Math.max(p.house.z - near.z, 0, near.z - p.house.z - p.house.d + 1)) })).sort((a, b) => a.d - b.d);
    const ar = e.area?.(), fresh = ar && ar.dim === dim && Date.now() - Math.max(e.marks[1].at, e.marks[2].at) < 30 * 60_000 ? ar : null;
    let box = null, what = "";
    if (own) {
      box = own.house; what = own.name;
      if (!free) {   // survival, its own idea: only with what it carries, nobody goes gathering for it
        const inv = this.inventoryOf(name);
        for (const k of Object.keys(D.parts)) D.parts[k] = D.parts[k].filter((id) => Number(inv[id]) > 0);
        if (!Object.values(D.parts).some((l) => l.length)) return no("carries no decoration", "You carry nothing to decorate with. Collect a few flowers, lanterns, carpets or pumpkins first if you feel like it; no hurry.");
      }
    } else if (D.of && !D.area) { const w = D.of.toLowerCase(), h = houses.find((x) => String(x.p.owner || "").toLowerCase() === w && x.d <= 96); if (h) { box = h.p.house; what = h.p.name; } }
    if (!box && !D.area && houses[0]?.d <= 12) { box = houses[0].p.house; what = houses[0].p.name; }
    if (box) box = [box.x, box.y, box.z, box.x + box.w - 1, box.y + (box.h || 6), box.z + box.d - 1];
    else if (fresh) { box = fresh.box; what = "the marked building"; }
    if (!box) {
      this.decorAsk = { name, rest: String(rest || "").replace(/\b(?:of|for)\s+\S+/i, " ").replace(/\s+/g, " ").trim(), at: Date.now() };
      e.marks = { next: 1 };
      e.systemChat?.(`§e[허브] ${name}: 어느 건물을 꾸밀까요? → 건물 바깥 모서리의 아래쪽 블록을 보고 !구역, 대각선 반대쪽 모서리에서 한 번 더 !구역§r`);
      return no("which building?", `The hub asked ${user} to mark the building with !구역 (two opposite corners). It starts by itself after that.`);
    }
    if (D.errors.length) e.hubNote(name, `(decorate) These do not fit there, so the theme's own blocks are used: ${D.errors.slice(0, 5).join(", ")}.`, 0);
    const max = free ? { light: 16, door: 8, beds: 60, edge: 24, floor: 64, inside: 8 } : { light: 4, door: 2, beds: 12, edge: 6, floor: 12, inside: 2 };
    const id = e.pushOp({ op: "build", name, bp: "plan", plan: true, decor: true, ...(own && !free ? { optional: true } : {}), ...(free ? { free: true } : {}), label: D.label, note: "!철거로 장식만 치우기", box, dim, parts: decorOp(D.parts), max, w: 1, d: 1, h: 1, cells: [], door: 0, avoid: [] });
    if (!id) return null;
    this.decorAsk = null;
    this.jobs.set(me, `build_plan ${D.label}`);
    (this.building ||= new Map()).set(me, { id, bp: "plan", label: D.label, spot: "", dim, at: Date.now(), cleanup: { keep: true }, prop: false, decorOf: (own || houses.find((x) => x.p.name === what)?.p)?.name || "" });
    e.log("hub", `${name}: decorate_house ${D.theme}${own ? " (its own idea)" : ""} on ${what} [${box.join(" ")}] (${Object.entries(D.parts).map(([k, v]) => `${k}=${v.join(",") || "none"}`).join(" ")})`);
    return { id, bp: "plan" };
  }
  /** v0.138.0: its own finished house that nobody decorated yet, close enough to go there (or null). */
  decorOwn(name) {
    if (this.mc().allowBuild === false || this.engine.worldAsk || this.engine.decorReady?.() === false) return null;
    const b = this.posOf(name), dim = this.bodyOf(name)?.dim || "";
    if (!b || !Number.isFinite(b.x)) return null;
    return this.knownHouses(name).filter((p) => p.built && !p.decor && !p.house.stopped && p.house.w > 0 && p.house.d > 0 && (!p.dim || !dim || p.dim === dim))
      .map((p) => ({ p, d: Math.hypot(p.x - b.x, p.z - b.z) })).filter((x) => x.d <= 96).sort((x, y) => x.d - y.d)[0]?.p || null;
  }
  /** v0.138.0: a finished decoration is remembered with the house, so nobody starts it again by itself (also after !철거). */
  decorDone(active, ev) {
    const pl = active?.decorOf && Number(ev.placed) >= 3 && this.store.life().places.find((p) => p.name === active.decorOf);
    if (pl) { pl.decor = { at: Date.now(), by: ev.name, label: ev.label || "" }; this.store.saveLife?.(); }
  }
  /** v0.138.0: a quiet reminder in its prompt that the house is still plain. */
  decorLine(name) {
    const p = this.decorOwn(name);
    return p ? `- Your own ${p.name.replace(/^.*?'s\s+/, "")} is finished but still plain. When you have nothing better to do, make it yours with \`decorate_house <theme> …\` in your own taste (no need to ask or announce it${this.creative() ? "" : "; it uses the flowers, lanterns, carpets … you carry"}).` : "";
  }
  /** v0.137.0: the second corner of the building came in: the decoration that waited for it starts. */
  decorMarked() {
    const a = this.decorAsk;
    if (!a || Date.now() - a.at > 15 * 60_000 || !this.engine.area()) return false;
    this.decorAsk = null;
    this.decorAsked = { at: Date.now(), text: this.decorAsked?.text || "" };
    this.siteGo(a.name, `decorate_house ${a.rest} area`, `${this.store.config.userName || "the player"} marked the building`);
    return true;
  }
  /**
   * v0.154.0 (12-26 23:18:33: the player marked the spot for Zuri's cabin, the note got lost while a slow group answer
   * was still running and nothing was built until they asked again two minutes later): the note as before, and
   * siteWatch starts the build itself when the mod has not asked about it in 8 s.
   */
  siteGo(name, full, why) {
    (this.siteGoing ||= new Map()).set(name.toLowerCase(), { name, full, at: Date.now(), done: false });
    this.engine.pushOp({ op: "info", name, text: `[hub] (site go) ${full} || ${why}` });
  }
  siteWatch() {
    for (const [me, g] of this.siteGoing || []) {
      const age = Date.now() - g.at;
      if (age > 120_000) { this.siteGoing.delete(me); continue; }
      if (g.done || age < 8000) continue;
      const run = this.building?.get(me);
      if (run && run.at < g.at) continue;   // it still builds something else: right after that
      g.done = true;
      if (run || this.isDismissed(me)) continue;
      this.engine.log("hub", `${g.name}: the note about the marked spot got lost -> the hub starts "${g.full.slice(0, 80)}" itself`);
      Promise.resolve(this.serve(g.name, { reason: "The player chose where to build.", command: g.full, message: "" }, {}, null, { source: "player" })).catch((e) => this.engine.log("hub", `${g.name}: ${e.message}`));
    }
  }
  /** v0.92.0: z of a plan grows away from the player when they are near (else away from where the companion looks: south). */
  planFacing(name) {
    const me = this.posOf(name), st = this.engine.stateRaw || {};
    if (!me || !Number.isFinite(st.x) || Math.hypot(st.x - me.x, st.z - me.z) > 48) return "south";
    const dx = st.x - me.x, dz = st.z - me.z;
    return Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? "east" : "west") : (dz > 0 ? "south" : "north");
  }
  /** v0.160.0: the companion's own room a plan is meant for (it has to be close by): { pl, space } or null. */
  planRoom(name, head, title, idea) {
    const body = this.bodyOf(name), pl = body && this.engine.siteReady?.() ? this.roomOf(name, body) : null;
    if (!pl || !meantInside(head, title, idea, pl) || Math.hypot(body.x - pl.x, body.z - pl.z) > 48) return null;
    return { pl, space: roomSpace(roomBox(pl), pl.house) };
  }
  /** v0.160.0: where a plan belongs: beside the building it names, before the player who asked for it, or beside its builder's last project. */
  planSpot(name, plan) {
    const me = this.posOf(name), body = this.bodyOf(name), st = this.engine.stateRaw || {}, dim = body?.dim || st.dimension || "", key = String(name).toLowerCase();
    if (!me) return null;
    const places = (this.store.life().places || []).filter((p) => (!p.dim || !dim || p.dim === dim) && Number.isFinite(p.x) && Math.hypot(p.x - me.x, p.z - me.z) <= 96 && !/장식/.test(p.name));
    const known = places.map((place) => ({ place, box: footprint(place) })).filter((x) => x.box);
    const size = (f) => (f === "east" || f === "west" ? { w: plan.d, d: plan.w } : { w: plan.w, d: plan.d });
    const list = known.map((x) => x.place), title = String(plan.name || "").replace(/_/g, " ");
    const player = Number.isFinite(st.x) && (!st.dimension || !dim || st.dimension === dim) ? { x: st.x, z: st.z } : null;
    let anchor = (plan.by && placeNamed(list, plan.by, { exact: true })) || placeNamed(list, `${title} ${plan.idea || ""}`, { not: plan.name }), why = anchor ? "beside" : "";
    if (!anchor && plan.asked && player && Math.hypot(player.x - me.x, player.z - me.z) <= 48) {   // the player asked: where they look, its front to them
      const yaw = (Number(st.facing) || 0) * Math.PI / 180, vx = -Math.sin(yaw), vz = Math.cos(yaw);
      const facing = Math.abs(vx) > Math.abs(vz) ? (vx > 0 ? "west" : "east") : vz > 0 ? "north" : "south", s = size(facing), far = 5 + (Math.abs(vx) > Math.abs(vz) ? s.w : s.d) / 2;
      return { x: Math.round(player.x + vx * far), z: Math.round(player.z + vz * far), facing, by: "in front of the player" };
    }
    if (!anchor) {
      anchor = known.filter((x) => String(x.place.owner || "").toLowerCase() === key && (x.place.house || x.place.site) && Math.hypot(x.place.x - me.x, x.place.z - me.z) <= 48).sort((a, b) => (b.place.at || 0) - (a.place.at || 0))[0]?.place;
      why = "beside its last project";
    }
    if (!anchor) return null;
    const circles = this.planAvoid(name).filter((a) => a.length === 3), boxes = known.map((x) => x.box);
    const spot = besideSpot({ anchor: footprint(anchor), size, boxes, circles, me, player, gap: anchor.protect ? 5 : 3 });
    return spot && { ...spot, by: `${why}${why === "beside" ? "" : ","} ${anchor.name} (${spot.side})` };
  }
  /** v0.92.0: circles a plan built on its own keeps out of: every protected place (bases, homes) and every house. */
  planAvoid(name) {
    const out = [];
    for (const pl of this.store.life().places || []) {
      if (!Number.isFinite(pl.x) || !Number.isFinite(pl.z)) continue;
      if (pl.protect) out.push([Math.round(pl.x), Math.round(pl.z), protectRadius(pl) + 2]);
      else if (pl.house) out.push([Math.round(pl.x), Math.round(pl.z), (Number(pl.house.w) || 7) / 2 + 3]);
      // v0.156.0 (12-26 23:08 gym_roof, 23:15 modern_bench): a plan's columns stand on what is there, so one that landed on
      // an older project was torn into steps
      else {
        const { x0, z0, x1, z1 } = footprint(pl) || {};
        if (!Number.isFinite(x0)) continue;
        // v0.160.0: its outline; a circle around a long building also took the free ground beside it
        out.push(this.engine.siteReady?.() ? [x0, z0, x1, z1] : [Math.round((x0 + x1) / 2), Math.round((z0 + z1) / 2), Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 2) + 1]);
      }
    }
    const me = this.posOf(name);
    if (me) { const far = (a) => (a.length === 4 ? Math.hypot(Math.max(a[0] - me.x, 0, me.x - a[2]), Math.max(a[1] - me.z, 0, me.z - a[3])) : Math.hypot(a[0] - me.x, a[1] - me.z) - a[2]); out.sort((a, b) => far(a) - far(b)); }
    return out.slice(0, 40);
  }
  /** v0.89.0: get commands for a plan's blocks the companion does not carry (a target may be a hay bale instead). */
  planMaterials(name, plan) {
    if (this.creative()) return [];   // v0.134.0
    const inv = this.inventoryOf(name);
    if (!Object.keys(inv).length) return [];
    const need = planNeed(plan);
    if (need.target && (Number(inv.target) || 0) < need.target) { const short = need.target - (Number(inv.target) || 0); need.target -= short; need.hay_block = (need.hay_block || 0) + short; if (!need.target) delete need.target; }
    return this.houseMaterials(name, Object.fromEntries(Object.entries(need).map(([id, n]) => [`=${id}`, n])), inv);
  }
  /**
   * v0.89.0: the blocks of this companion's house. "wood <type>" / "roof <type>" / "stone <block>" in the build line
   * win; else the wood it carries most of (oak when none), a darker roof when it carries enough of a dark wood.
   * Kept for 40 minutes per companion and blueprint, so the dry run, the spot asked from the player and the build
   * itself use the same blocks.
   */
  housePalette(name, bp, rest = "") {
    const me = String(name).toLowerCase(), t = String(rest || "").toLowerCase();
    this.palettes = this.palettes || new Map();
    const word = (k, list) => { const m = new RegExp(`\\b${k}\\s+(?:minecraft:)?([a-z_]+)`).exec(t); const v = m ? m[1].replace(/_(planks|log|wood|stairs)$/, "") : ""; return list.includes(v) ? v : ""; };
    const asked = { wood: word("wood", WOODS), roof: word("roof", WOODS), stone: word("stone", STONES) };
    const kept = this.palettes.get(`${me}|${bp}`);
    if (kept && Date.now() - kept.at < 40 * 60_000 && !asked.wood && !asked.roof && !asked.stone) return kept.pal;
    const inv = this.inventoryOf(name);
    const woodN = (w) => (Number(inv[`${w}_log`]) || 0) * 4 + (Number(inv[`${w}_planks`]) || 0);
    const most = WOODS.map((w) => [w, woodN(w)]).sort((a, b) => b[1] - a[1]);
    const wood = asked.wood || (most[0][1] > 0 ? most[0][0] : kept?.pal.wood || "oak");
    const dark = !isDarkWood(wood) && most.find(([w, n]) => isDarkWood(w) && n >= 40);
    const pal = { wood, roof: asked.roof || (dark ? dark[0] : kept?.pal.roof && !asked.wood ? kept.pal.roof : wood), stone: asked.stone || kept?.pal.stone || "cobblestone" };
    this.palettes.set(`${me}|${bp}`, { pal, at: Date.now() });
    return pal;
  }
  /** v0.89.0: get commands for the exact blocks of a house that the companion does not carry yet. */
  houseMaterials(name, need, inv) {
    const have = (id) => Number(inv[id]) || 0, out = [], miss = {};
    let pane = 0;
    for (const [k, n] of Object.entries(need)) {
      const g = k.split("|");
      if (g[0] === "=glass_pane") { pane += n; continue; }
      if (!g[0].startsWith("=") || g.length > 1 || /_trapdoor$/.test(g[0])) continue;   // optional trim, any door: below
      const id = g[0].slice(1);
      if (have(id) < n) miss[id] = (miss[id] || 0) + n - have(id);
    }
    const wood = Object.keys(need).map((k) => /^=([a-z_]+)_planks$/.exec(k)?.[1]).find(Boolean) || "oak";
    if (need.door && !Object.keys(inv).some((id) => /_door$/.test(id) && id !== "iron_door")) miss[`${wood}_door`] = 1;
    // crafted from planks first (they would eat the logs meant for walls), the logs themselves last
    const rank = (id) => (/_(stairs|slab|door)$/.test(id) ? 0 : /_planks$/.test(id) ? 1 : /_log$/.test(id) ? 3 : 2);
    let plankUse = 0;
    for (const [id, n] of Object.entries(miss)) plankUse += /_stairs$/.test(id) ? n * 1.5 : /_slab$/.test(id) ? n / 2 : /_door$/.test(id) ? 2 * n : /_planks$/.test(id) ? n : 0;
    for (const [id, n] of Object.entries(miss).sort((a, b) => rank(a[0]) - rank(b[0]))) {
      let k = n;
      // logs the crafting above will burn from the pockets come back on top
      if (/_log$/.test(id)) { const planks = Object.entries(inv).filter(([i]) => /_planks$/.test(i)).reduce((a, [, c]) => a + c, 0); k += Math.min(have(id), Math.ceil(Math.max(0, plankUse - planks) / 4)); }
      out.push(`get ${id} ${Math.min(256, Math.ceil(k))}`);
    }
    const glass = have("glass_pane") + have("glass");
    if (pane > glass) {
      const panes = pane - glass, glassNeed = 6 * Math.ceil(panes / 16);
      if (have("glass") < glassNeed) {
        const sand = glassNeed - have("glass");
        if (have("sand") < sand) out.push(`get sand ${sand - have("sand")}`);
        out.push(`smelt sand ${sand}`);
      }
      out.push(`get glass_pane ${16 * Math.ceil(panes / 16)}`);
    }
    return out;
  }
  /**
   * v0.23: the blocks a blueprint needs that the companion does not carry, as commands to get them first
   * ([] = it has enough, or it was already asked to get them for this build in the last 20 minutes).
   */
  buildMaterials(name, word, made = null, rest = "") {
    const bp = made ? "box" : blueprintName(word);
    if (!bp || this.mc().buildPrep === false || this.creative()) return [];   // v0.134.0: nothing to gather in creative
    const me = name.toLowerCase();
    this.buildPrepAt = this.buildPrepAt || new Map();
    const before = this.buildPrepAt.get(me);
    if (before && before.bp === bp && Date.now() - before.at < 20 * 60_000) return [];
    const inv = this.inventoryOf(name);
    if (!Object.keys(inv).length) return [];   // nothing known about its pockets: let the build report what is missing
    if (!made && isHouse(bp)) {
      // v0.89.0: a house of exact blocks (its palette): get exactly those, crafted things first, logs last
      const out = this.houseMaterials(name, layout(bp, "south", null, { palette: this.housePalette(name, bp, rest) }).need, inv);
      if (out.length) this.buildPrepAt.set(me, { bp, at: Date.now() });
      return out;
    }
    const need = made ? layout("box", "south", made).need : layout(bp, "south").need;
    let wall = 0, fence = 0, gate = 0, door = 0;
    const exact = {};   // v0.49.0: a box with a named block ("=spruce_planks") needs that block itself
    for (const [k, n] of Object.entries(need)) {
      const g = k.split("|");
      if (g[0].startsWith("=")) { exact[g[0].slice(1)] = (exact[g[0].slice(1)] || 0) + n; continue; }
      if (g.includes("planks") || g.includes("stone") || g.includes("log") || g.includes("any")) wall += n;
      else if (g[0] === "fence") fence += n;
      else if (g[0] === "gate") gate += n;
      else if (g[0] === "door") door += n;
    }
    const sum = (re) => Object.entries(inv).filter(([id]) => re.test(id)).reduce((a, [, n]) => a + n, 0);
    const logs = Object.entries(inv).filter(([id]) => /_(log|wood|stem)$/.test(id)).sort((a, b) => b[1] - a[1]);
    const planks = sum(/_planks$/), logN = sum(/_(log|wood|stem|hyphae)$/);
    const stone = sum(/^(cobblestone|cobbled_deepslate|stone|stone_bricks|mossy_cobblestone|bricks|sandstone|andesite|diorite|granite|blackstone|tuff)$/);
    const dirt = need.any ? sum(/^(dirt|coarse_dirt|rooted_dirt|mud)$/) : 0;
    const wood = logs[0] ? logs[0][0].replace(/_(log|wood|stem)$/, "").replace(/^stripped_/, "") : "oak";
    const out = [];
    const hasPick = Object.keys(inv).some((id) => /_pickaxe$/.test(id));
    const needDoor = door > 0 && !sum(/_door$/);
    if (wall) {
      // logs count as wall blocks; a door takes 6 planks (2 logs); a log made into planks gives 3 more blocks
      let p = planks, l = logN;
      if (needDoor) { if (p >= 6) p -= 6; else if (l >= 2) l -= 2; else p = Math.max(0, p - 6); }
      const short = wall - (p + l + stone + dirt);
      if (short > 0) {
        // PlayerEngine adds the requested amount to the current inventory.
        // Each log converted to planks removes one usable wall block.
        const batches = Math.min(l, Math.ceil(short / 3));
        if (l * 3 >= short) out.push(`get ${wood}_planks ${Math.min(256, 4 * batches)}`);
        else if (hasPick) out.push(`get cobblestone ${Math.min(256, short)}`);
        else out.push(`get ${wood}_planks ${Math.min(256, batches + short + (needDoor && logN < 2 ? Math.max(0, 6 - planks) : 0))}`);
      }
    }
    for (const [id, n] of Object.entries(exact)) { const have = Number(inv[id] || 0); if (have < n) out.push(`get ${id} ${Math.min(256, n - have)}`); }
    if (needDoor) out.push(`get ${wood}_door 1`);
    const missingFence = fence - sum(/_fence$/);
    if (missingFence > 0) out.push(`get ${wood}_fence ${missingFence}`);
    if (gate && !sum(/_fence_gate$/)) out.push(`get ${wood}_fence_gate 1`);
    if (out.length) this.buildPrepAt.set(me, { bp, at: Date.now() });
    return out;
  }

  /**
   * v0.24: "dig_stairs [left|right] [north|south|east|west]": the companion digs its own 1-wide staircase next to the
   * player. Adjacent lanes form one staircase. Spaced lanes remain optional.
   */
  startStairs(name, rest = "", mode = "stairs", crew = null) {
    const me = name.toLowerCase(), mc = this.mc();
    const OFFS = mode === "tunnel" ? mc.tunnelWide === false ? TUNNEL_OFFSETS : WIDE_OFFSETS
      : mc.stairsWide === false ? STAIRS_OFFSETS : WIDE_OFFSETS;
    const front = /(?:^|\s)(?:lead|선두)(?=\s|$)/i.test(rest);
    if (!crew && front && ![...this.stairsAt || []].some(([k,o]) => k !== me && o === 0 && this.hands.get(k)?.kind === "stairs" && this.handBusy(k))) {
      const y = /(?:^|\s)y=?(-?\d+)\b/i.exec(rest);
      crew = {offset:0, role:"lead", team:"solo-" + me + "-" + Date.now(), ...(y && mode !== "tunnel" ? {targetY:Number(y[1])} : {})};
    }
    const nick = this.engine.gameStatus?.playerName || mc.playerName || this.store.config.userName || "";
    this.stairsAt = this.stairsAt || new Map();
    const taken = new Set([...this.stairsAt].filter(([k]) => k !== me && this.hands.get(k)?.kind === "stairs" && this.handBusy(k)).map(([, v]) => v));
    const side = /\b(left|왼)/i.test(rest) ? -1 : /\b(right|오른)/i.test(rest) ? 1 : 0;
    const order = side ? OFFS.filter((o) => Math.sign(o) === side) : OFFS;
    const offset = crew?.offset ?? order.find((o) => !taken.has(o)) ?? OFFS.find((o) => !taken.has(o));
    if (offset == null) return false;
    const dir = FACINGS.find((f) => new RegExp(`\\b${f}\\b`, "i").test(rest)) || "";
    const lead = Math.min(6, Math.max(0, Math.floor(Number(mc.stairsLead ?? 3) || 0)));
    const ahead = Math.max(1,Math.min(6,Math.round(Number(mc.miningLead) || 5)));
    const id = this.engine.pushOp({ op: "stairs", name, follow: nick, offset, ...(mode === "tunnel" ? { mode, lead:mc.tunnelWide === false ? 1 : lead } : { lead }), ...(dir ? { dir } : {}), ...(crew?.team ? {...crew,lead:ahead} : crew || {}) });
    if (!id) return false;
    this.stairsAt.set(me, offset);
    this.hands.set(me, { kind: "stairs", id, mode, team:crew?.team, role:crew?.role, at: Date.now() });
    this.jobs.set(me, "dig_stairs");
    return true;
  }
  // Mining is a temporary activity during the trip. Keep existing follow orders
  // and leave movement available for combat and for the rope descent.
  caveParty() {
    return this.embodied().map(c=>c.name.toLowerCase()).filter(n=>
      !this.isDismissed(n) && !this.orderOf(n)?.paused && this.orderOf(n)?.kind!=="job" &&
      this.companyReady(n) && !this.match?.busy(n));
  }
  resumeCave(group) {
    const allowed=this.caveParty(), st=this.engine.stateRaw;
    const names=localMembers(this,group).filter(c=>allowed.includes(c.name.toLowerCase())).map(c=>c.name);
    if (names.length) this.engine.pushOp({op:"caveResume",names});
    const msg=!names.length ? "근처에 지금 참여할 수 있는 동료가 없어요." :
      st.y>=504 || st.biome==="society:cavern_top" ? "입구에서는 쉬고 아래층부터 자동으로 채굴해요." :
      "해골광산 자동 채굴 · "+names.join(", ");
    this.engine.systemChat("§7[허브] "+msg+"§r");
  }
  // The log and each companion's model request can carry the same player line.
  // Only one of them assigns work, even when the mod request arrives first.
  mineChat(text, source = "log") {
    const mc = this.mc(), line = String(text || "").trim();
    if (!mc.modBridge || mc.stairsHand === false || mc.mineChat === false || !line || /^[!/]/.test(line) || isHeld(line,mc.holdMarker) || this.held.length) return false;
    const now = Date.now();
    this.mineLines = (this.mineLines || []).filter(r => now-r.at < 90_000);
    const seen = this.mineLines.find(r => r.line === line && (source === "mod" || !r.logged || now-r.at < 1500));
    if (seen) { if (source === "log") seen.logged = true; return true; }
    const straight = /^(?:얘들아|다들|우리|이번엔|이제|계단말고|같이)*(?:앞으로|일자로|수평으로)(?:쭉|일자로|곧장|계속|좀|같이)*(?:파자|파줘|파줄래|파보자|뚫자|뚫어줘)$/.test(line.replace(/[\s,.!?~]/g,""));
    const words = (straight ? "터널파자" : englishMine(line) || line).replace(/[\s,.!~?…ㅋㅎ。！？]+/g,"").toLowerCase();
    if (/나중|이따|다음에|아까|어제|내일|어떻게|하지마|말자|말고|싫|않|안파|안가|가면|하면|파면|했|라고|자고|["“”']/.test(words)) return false;
    const all = this.embodied(), {ids} = addressed(line, all);
    const group = all.filter(c => !ids.size || ids.has(c.id));
    const mining = /광질|채굴|광산|곡괭이|터널|계단|일자굴|일자로파|옆굴|나란히|옆으로파|앞장서서파|선두로파/.test(words);
    const stop = /(?:그만|멈춰|멈추자|그만파자|그만해|그만하자|그만파|중지|파지마)$/.test(words);
    const report = /(?:광질|채굴)(?:현황|보고|상황)(?:알려줘|보여줘)?$|얼마나캤어$/.test(words);
    const cavern=this.engine.stateRaw?.dimension==="society:skull_cavern";
    const active = group.filter(c => cavern || this.hands.get(c.name.toLowerCase())?.kind === "stairs");
    if (stop || report) {
      if (!active.length || (!mining && !/파자|그만파|파지마|얼마나캤어/.test(words))) return false;
      if (report) this.engine.pushOp({op:"mineReport",names:active.map(c => c.name)});
      else for (const c of active) this.stopStairs(c.name);
    } else {
      const start = /(?:광질|채굴|광산|광질하러|채굴하러|광산으로|광산에)(?:좀)?(?:하자|가자|갈래|내려가자|시작하자|시작해|해줘|하러가자|하러내려가자)$/.test(words);
      const dig = /(?:파자|파줘|파줄래|캐자|캐줘|캐줄래|파보자|파볼까|파주세요|뚫자|뚫어줘|파내려가자|파러가자|앞장서줘)$/.test(words);
      if (/곡괭이/.test(words) && !/계단|터널|광질|광산|채굴|앞장서|선두/.test(words)) return false;
      const beside = /옆에서|내옆|양옆|내가가운데/.test(words);
      if (beside && !/나란히|일자|같이|양옆|내가가운데/.test(words)) return false;
      if (!mining || (!start && !dig) || /올라가|올라오|위로|왼쪽|오른쪽|한줄|철광석|다이아|석탄|광맥|만파/.test(words)) return false;
      const mode = !/계단|내려가/.test(words) && /터널|일자|옆굴|나란히|옆으로|수평/.test(words) ? "tunnel" : "stairs";
      const y = /y=?(-?\d+)/.exec(words);
      if (y && (mode === "tunnel" || +y[1] < -58 || +y[1] > 319)) return false;
      if (cavern) this.resumeCave(group);
      else {
        const nearby = localMembers(this,group);
        const assigned = this.startMineCrew(nearby.map(c => c.name),mode,"",false,y ? Number(y[1]) : null,{nearbyOnly:true,beside});
        this.engine.systemChat(assigned.length ? "§7[허브] "+(mode==="tunnel"?"공동 터널":"공동 계단")+" · "+assigned.join(", ")+"§r" : "§7[허브] 근처에 지금 참여할 수 있는 곡괭이 든 동료가 없어요.§r");
      }
    }
    this.mineLines.unshift({line,at:now,logged:source === "log"});
    return true;
  }
  startMineCrew(names, mode, leader, solo, targetY, {nearbyOnly=false,beside=false,wide=false} = {}) {
    const candidates = names.map(name => {
      const body = this.bodyOf(name);
      const inv = body?.inv || this.inventoryOf(name);
      const tool = body?.mining;
      const rank = ["golden","wooden","stone","iron","diamond","netherite"].reduce((n,t,i) =>
        (inv[t+"_pickaxe"] || inv["minecraft:"+t+"_pickaxe"]) ? [1,1,2,3,4,4][i] : n, 0);
      const equipped = tool?.tier >= 0 ? tool.tier + 1 : rank;
      return {name, rank:equipped, speed:tool?.speed || 0, fortune:tool?.fortune || 0,
        hasInventory:!!body?.inv, free:body?.free ?? 12, torches:Number(inv.torch || inv["minecraft:torch"] || 0)};
    }).filter(c => !this.isDismissed(c.name) && (!this.handBusy(c.name) || this.hands.get(c.name.toLowerCase())?.kind === "stairs"));
    // Prefer a pick that can harvest diamonds, then compare real speed including Efficiency.
    const byPick = (a,b) => Number(a.free===0)-Number(b.free===0) || Number(b.rank >= 3)-Number(a.rank >= 3) || b.speed-a.speed || b.rank-a.rank;
    candidates.sort(byPick);
    const first = leader ? candidates.find(c => c.name === leader) : candidates.find(c=>c.rank || !c.hasInventory);
    if (!first) return [];
    const party = miningParty(candidates,first,solo,beside,wide);
    this.teamEpoch=(this.teamEpoch||0)+1;
    // Close old lanes before changing direction or switching to a solo leader.
    for (const c of this.embodied()) {
      const hand = this.hands.get(c.name.toLowerCase());
      if (hand?.kind === "stairs" && (!nearbyOnly || names.includes(c.name) || hand.team)) this.stopStairs(c.name);
    }
    const team = "mine-" + (this.mineSeq = Math.max(Date.now(), (this.mineSeq || 0)+1));
    const active = [];
    for (const c of party) {
      if (beside) {
        if (!this.startStairs(c.name,"",mode,{nearbyOnly,role:"side",...(targetY != null ? {targetY} : {})})) break;
        active.push(c.name+"(옆줄)");
        continue;
      }
      const {role,torch,offset}=c;
      const ok = this.startStairs(c.name, "", mode, {team,role,torch,nearbyOnly,offset,...(targetY != null ? {targetY} : {})});
      if (!ok) break;
      active.push(roleLabel(c));
    }
    return active;
  }
  stopStairs(name) {
    this.teamEpoch=(this.teamEpoch||0)+1;
    const me = String(name).toLowerCase();
    this.engine.pushOp({ op: "stairsStop", name });
    if (this.hands.get(me)?.kind === "stairs") this.hands.delete(me);
    if (this.jobs.get(me) === "dig_stairs") this.jobs.delete(me);
    this.stats.hubActs++;
  }

  /** v0.23: "flatten [radius] [x y z]": level the ground around the player (or the given spot) to the player's feet. */
  flattenOp(name, rest = "") {
    const nums = String(rest).match(/-?\d+/g)?.map(Number) || [];
    const st = this.engine.stateRaw, me = this.posOf(name);
    const r = nums.length === 1 || nums.length === 4 ? Math.max(1, Math.min(8, nums[0])) : 5;
    const at = nums.length >= 3 ? nums.slice(-3) : null;
    const nearPlayer = st && Number.isFinite(st.x) && (!me || Math.hypot(st.x - me.x, st.z - me.z) < 32);
    const c = at ? { x: at[0], y: at[1], z: at[2] } : nearPlayer ? { x: st.x, y: st.y, z: st.z } : me ? { x: me.x, y: me.y, z: me.z } : {};
    return { op: "flatten", name, r, h: 6, ...c };
  }

  /**
   * "build hut [x y z] [north|south|east|west]": the game script builds it from the companion's own inventory.
   * Without coordinates it finds a free spot next to the companion; without a direction the door faces the player.
   */
  /**
   * v0.42.3: where a house (hut / cabin) should go instead, when the companion (or the coordinates it gave) is farther
   * than houseNearBase (48) from the base: a point just outside the base's protected circle, on the companion's side.
   * null = build here.
   */
  houseSpot(name, word, rest = "") {
    const mc = this.mc();
    const hn = Number(mc.houseNearBase ?? 48);
    const bp = blueprintName(word);
    if (!(hn > 0) || !isHouse(bp)) return null;
    const pos = this.posOf(name);
    if (!pos || !Number.isFinite(pos.x)) return null;
    const base = homeBase(this.store.life().places, pos);
    if (!base) return null;
    const nums = String(rest).match(/-?\d+(\.\d+)?/g)?.map(Number) || [];
    const at = nums.length >= 3 ? { x: nums[0], z: nums[2] } : { x: pos.x, z: pos.z };
    const dist = Math.hypot(at.x - base.x, at.z - base.z);
    if (Math.hypot(pos.x - base.x, pos.z - base.z) > 600) return null;   // another region of the world: leave it
    const min = protectRadius(base) + Math.max(4, Number(mc.houseYard ?? 14) || 14);
    const max = Math.max(hn, min + 24);
    const others = this.housesNear(base, name);
    const crowded = (x, z) => others.some((o) => Math.hypot(o.x - x, o.z - z) < 18);
    if (dist >= min && dist <= max && !crowded(at.x, at.z)) return null;
    const ring = min + 6;
    const a0 = Math.atan2(pos.z - base.z, pos.x - base.x);
    let spot = null;
    for (let k = 0; k <= 24 && !spot; k++) {
      const a = a0 + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 12);
      const x = Math.round(base.x + Math.cos(a) * ring), z = Math.round(base.z + Math.sin(a) * ring);
      if (!crowded(x, z)) spot = { x, z };
    }
    if (!spot) spot = { x: Math.round(base.x + Math.cos(a0) * (ring + 14)), z: Math.round(base.z + Math.sin(a0) * (ring + 14)) };
    const why = dist < min ? (nums.length >= 3 ? "at coordinates too close to the base" : "too close to the base (its front yard)") : dist > max ? (nums.length >= 3 ? "at coordinates far from the base" : "far from the base") : "right next to another house";
    return { ...spot, dist: Math.round(dist), base: base.name, why, near: dist < min ? "close" : dist > max ? "far" : "crowded" };
  }
  /** v0.46.3: the other companions' houses around a base (places named "<name>'s hut|cabin", or built houses). */
  housesNear(base, except = "") {
    const ex = String(except || "").toLowerCase();
    return (this.store.life().places || []).filter((pl) => Number.isFinite(pl.x) && /'s (hut|cabin|workshop|tower|lodge|house)$|오두막|통나무집/i.test(String(pl.name || "")) && String(pl.owner || "").toLowerCase() !== ex && (!base || Math.hypot(pl.x - base.x, pl.z - base.z) < 400));
  }
  /** v0.46.3: the house a cell is inside (its inner space, walls excluded): { name, box, door, facing, dim } or null. */
  houseAt(x, y, z) {
    for (const pl of this.store.life().places || []) {
      const b = houseBox(pl);
      if (!b) continue;
      if (x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1 && y >= b.y0 && y <= b.y1 + 1) return { name: pl.name, box: [b.x0, b.y0, b.z0, b.x1, b.y1, b.z1], door: pl.house?.door || null, facing: pl.house?.facing || "", dim: pl.dim || "" };
    }
    return null;
  }
  /**
   * v0.46.3: signs already standing inside the houses (built before) are moved once onto the front wall beside the
   * door, text kept (game script; only houses within 96 blocks of the player, in its dimension).
   */
  signSweep(cur) {
    if (this.mc().houseSignFix === false || !cur || !Number.isFinite(cur.x) || Date.now() - (cur.at || 0) > 30_000) return [];
    this.signSent ||= new Map();
    const out = [];
    for (const pl of this.store.life().places || []) {
      const b = houseBox(pl);
      if (!b || pl.signChecked || (pl.dim && cur.dimension && pl.dim !== cur.dimension)) continue;
      if (Math.hypot(pl.x - cur.x, pl.z - cur.z) > 96 || Date.now() - (this.signSent.get(pl.name) || 0) < 120_000) continue;
      this.signSent.set(pl.name, Date.now());
      this.engine.pushOp({ op: "houseSign", name: "", move: true, place: pl.name, box: [b.x0, b.y0, b.z0, b.x1, b.y1, b.z1], door: pl.house?.door || 0, facing: pl.house?.facing || "", dim: pl.dim || "" });
      out.push(pl.name);
    }
    // v0.93.1: house signs that came out blank (before v0.93.1) get the house's name, once per house
    for (const pl of this.store.life().places || []) {
      const b = houseBox(pl);
      if (!b || !pl.signChecked || pl.signFixed || (pl.dim && cur.dimension && pl.dim !== cur.dimension)) continue;
      if (Math.hypot(pl.x - cur.x, pl.z - cur.z) > 96 || Date.now() - (this.signSent.get("fix|" + pl.name) || 0) < 120_000) continue;
      this.signSent.set("fix|" + pl.name, Date.now());
      const bp = pl.house?.bp || HOUSE_TYPES.find((t) => pl.name.toLowerCase().endsWith("'s " + t));
      const owner = pl.owner || pl.name.replace(/'s\s.*$/, "");
      this.engine.pushOp({ op: "signFix", place: pl.name, box: [b.x0, b.y0, b.z0, b.x1, b.y1, b.z1], lines: [owner, `${BLUEPRINTS[bp]?.label || "집"}`], dim: pl.dim || "" });
      out.push(pl.name);
    }
    return out;
  }
  /** v0.46.3: circles the game script keeps a new house out of: the base (its protected circle + 8) and the others' houses. */
  houseAvoid(name) {
    const pos = this.posOf(name);
    const base = homeBase(this.store.life().places, pos && Number.isFinite(pos.x) ? pos : null);
    const out = [];
    if (base && Number(this.mc().houseNearBase ?? 48) > 0) out.push([Math.round(base.x), Math.round(base.z), protectRadius(base) + 8]);
    for (const o of this.housesNear(base, name)) out.push([Math.round(o.x), Math.round(o.z), (Number(o.house?.w) || (/cabin|통나무집/i.test(o.name) ? 7 : 5)) / 2 + 6]);
    return out.slice(0, 24);
  }
  knownHouses(name) {
    const key = name.toLowerCase();
    return (this.store.life?.()?.places || []).flatMap(p => {
      if (!p.house || p.owner?.toLowerCase() !== key) return [];
      // Older saves only stored the blueprint in the place name.
      const bp = p.house.bp || HOUSE_TYPES.find(t => p.name.toLowerCase() === key + "'s " + t);
      return isHouse(bp) ? [{...p, bp}] : [];
    }).sort((a,b) => (b.at || 0) - (a.at || 0));
  }
  houseStatus(name) {
    return this.knownHouses(name).map(({bp,house:h,built}) => {
      const state = built ? "finished" : h.stopped ? "stopped by request" : "already started, completion unconfirmed";
      const next = !built && !h.stopped && !this.building?.has(name.toLowerCase()) && this.engine.stateRaw?.resumeHouse
        ? "Use build " + bp + " to continue there only. Wait for build done before marking complete." : "";
      return name + "'s " + bp + " at " + [h.x,h.y,h.z].join(" ") + " is " + state + ". Do not start over or ask for another site. " + next;
    }).join(" ");
  }
  startBuild(name, word, rest = "", resume = null) {
    const bp = blueprintName(word);
    if (!bp) {
      this.engine.log("hub", `${name}: unknown blueprint "${word}"`);
      const k = name.toLowerCase(), told = (this.noBpTold ||= new Map());   // v0.154.0: it is told why nothing happened
      if (Date.now() - (told.get(k) || 0) > 5 * 60_000) {
        told.set(k, Date.now());
        const w = String(word).toLowerCase(), there = (this.store.life().places || []).some((p) => String(p.owner || "").toLowerCase() === k && String(p.name || "").toLowerCase().endsWith("'s " + w));
        this.engine.hubNote(name, there ? `(build) Your ${w} already stands. Pick something else.` : `(build) There is no ready-made "${w}". Design it yourself: build_plan ${w} keep | idea: <what it looks like, how big, its materials>.`, 0);
      }
      return null;
    }
    const nums = String(rest).match(/-?\d+(\.\d+)?/g)?.map(Number) || [];
    let facing = FACINGS.find((f) => new RegExp(`\\b${f}\\b`, "i").test(rest)) || "";
    const me = this.posOf(name), st = this.engine.stateRaw;
    if (!facing) {
      facing = "south";
      if (me && st && Number.isFinite(st.x)) {
        const dx = st.x - me.x, dz = st.z - me.z;
        facing = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? "east" : "west") : dz > 0 ? "south" : "north";
      }
    }
    const h = resume?.house;
    // v0.89.0: a house started before v0.89.0 (no style in its record) is finished the old way
    const legacy = !!h && isHouse(bp) && !h.style;
    const pal = isHouse(bp) && !legacy ? (h?.palette || this.housePalette(name, bp, rest)) : null;
    const L = layout(bp, h?.facing || facing, null, legacy ? { legacy: true } : pal ? { palette: pal } : {});
    if (h && (h.facing !== L.facing || h.w !== L.w || h.d !== L.d || h.h !== L.h ||
        ![h.x,h.y,h.z].every(Number.isInteger))) return null;
    const at = h ? { x:h.x, y:h.y, z:h.z, resumeDim:resume.dim } :
      nums.length >= 3 ? { x: Math.floor(nums[0]), y: Math.floor(nums[1]), z: Math.floor(nums[2]) } : {};
    // v0.46.3: the floor laid into the ground, kept out of the base / other houses / roads (game script)
    const house = isHouse(bp);
    const foot=this.site?.cleared(name)?.spot && this.site.placed.get(name.toLowerCase())?.foot;
    const marked=!!(L.sunk && foot && foot.x0===at.x && foot.z0===at.z && foot.y+1===at.y && foot.w===L.w && foot.d===L.d);
    const extra = { marked, facing: L.facing, door: L.door || 0, sunk: this.mc().houseSunk !== false && L.sunk, ...(house ? { avoid: this.houseAvoid(name) } : {}) };
    const id = this.engine.pushOp({ op: "build", name, ...(this.creative() ? { free: true } : {}), bp, label: BLUEPRINTS[bp].label, w: L.w, d: L.d, h: L.h, cells: L.cells, ...at, ...extra });
    if (!id) return null;
    this.jobs.set(name.toLowerCase(), `build ${bp}`);
    this.building = this.building || new Map();
    this.building.set(name.toLowerCase(), { id, bp, spot: buildSpot(rest), dim: this.bodyOf(name)?.dim, at: Date.now(), resume: !!h, ...(L.palette ? { style: 2, palette: L.palette } : {}) });
    if (L.palette) this.engine.log("hub", `${name}: ${bp} of ${L.palette.wood} (roof ${L.palette.roof}, base ${L.palette.stone})`);
    return { id, bp };
  }

  /** Remember what a companion was last told to do. */
  note(me, command) {
    const c = String(command || "").trim();
    if (!c) return;
    this.arrivalUntil.delete(me);
    this.moments.social.start(me,c);
    this.sentCommands?.delete(me); this.doneFlash?.delete(me); this.landings?.delete(me);
    this.singleWait.delete(me);
    if (!this.steps.has(me) && /^(get|equip)\s+[\w:]+(?:\s+\d+)?$/i.test(c))
      this.singleWait.set(me,{current:c,list:[]});
    const p = this.steps.get(me);
    if (p) { delete p.commandResult; delete p.idleJob; delete p.idleAt; delete p.retried; }
    if (this.queue.has(me) && this.queue.get(me).move !== c) this.queue.delete(me);
    (this.jobVersions ||= new Map()).set(me, (this.jobVersions?.get(me) || 0) + 1);
    // v0.37.2: a running job replaced by a new one before it reported back (the mod then reports the old one as the
    // new command "finished" - see the replace report in complete())
    const prev = String(this.jobs.get(me) || "");
    (this.replacedAt ||= new Map());
    if (prev && prev !== c && (this.jobEnded?.get(me) || "") !== prev && /^(get|mine|collect|gather|smelt|craft|food|fish|meat|hunt|goto|attack|harvest_farm|plant_farm)\b/i.test(prev) && !this.hands.has(me) && Date.now() - (this.jobAt.get(me) || 0) > 1500) this.replacedAt.set(me, Date.now());
    this.jobEnded?.delete(me);
    if (/^stop\b/i.test(c)) this.jobs.delete(me); else this.jobs.set(me, c);
    if (/^(mine|get|collect|gather)\b/i.test(c)) (this.jobStart ||= new Map()).set(me, { cmd: c, inv: { ...(this.bodyOf(me)?.inv || {}) } });   // v0.133.0
    this.jobAt.set(me, Math.max(Date.now(), (this.jobAt.get(me) || 0) + 1));
  }
  /** v0.28: keep the "vibe" a reply gave (raw model JSON of one companion). Returns the vibe when it changed. */
  adoptVibe(name, raw) {
    if (this.mc().idleQuirks === false || !raw || typeof raw !== "object" || raw.vibe === undefined) return "";
    const v = vibeWord(raw.vibe), me = String(name).toLowerCase();
    if (!v || this.vibes.get(me)?.vibe === v) return "";
    this.vibes.set(me, { vibe: v, at: Date.now() });
    this.engine.emit?.("status", this.engine.status?.());
    this.engine.log("hub", `${name}: vibe ${v}`);
    try { this.engine.writeCfg(); } catch {}
    return v;
  }
  vibeMap() { return Object.fromEntries([...this.vibes].map(([k, v]) => [k, v.vibe])); }
  /** v0.42.4: where each companion is walking (its goto), so the game script can swim it there through water. */
  swimTargets() {
    const out = {};
    for (const [k, job] of this.jobs) {
      const m = /^goto\s+(-?\d+(?:\.\d+)?)(?:\s+(-?\d+(?:\.\d+)?))?(?:\s+(-?\d+(?:\.\d+)?))?\s*$/i.exec(String(job || "").split(";")[0].trim());
      if (!m || this.isDismissed(k) || this.jobEnded?.get(k) === job) continue;
      const leg = this.gotoSeen?.get(k);
      if (leg?.door && leg.job === job && leg.stamp === this.jobAt.get(k)) { out[k] = leg.door; continue; }
      out[k] = m[3] !== undefined ? [Number(m[1]), Number(m[2]), Number(m[3])] : [Number(m[1]), null, Number(m[2])];
    }
    return out;
  }
  /** v0.29: items each companion is collecting right now (the pocket tidy never throws those away). */
  jobItems(opts = {}) {
    const out = {};
    for (const [k, job] of this.jobs) {
      const ids = [];
      for (const part of String(job || "").split(";")) {
        const m = /^(?:get|mine|collect)\s+(?:minecraft:)?([a-z0-9_]+)/i.exec(part.trim());
        if (m) ids.push(m[1].toLowerCase(), m[1].toLowerCase().replace(/^deepslate_/, "").replace(/_ore$/, ""));
      }
      if (ids.length) out[k] = [...new Set(ids)];
    }
    // v0.58.0: what the player gave stays in the pockets / backpack when full pockets are put away
    if (!opts.noGifts) for (const k of new Set([...(this.gifts?.keys?.() || []), ...Object.keys(this.store.life?.()?.pieces || {})])) { const g = this.giftIds(k); if (g.length) out[k] = [...new Set([...(out[k] || []), ...g])].slice(0, 40); }
    return out;
  }
  vibeText(name) {
    const v = this.vibes.get(String(name).toLowerCase());
    return v ? `${v.vibe} (since ${Math.max(1, Math.round((Date.now() - v.at) / 60_000))} min)` : "not set yet";
  }
  /** Lowercase names of companions whose current job is following the player. */
  following() {
    // v0.47.3: only companions of this save's cast (one taken out kept "follow" and was summoned back by the script)
    const cast = new Set(this.embodied().map((c) => c.name.toLowerCase()));
    return [...this.jobs].filter(([n, c]) => /^follow\b/i.test(c) && !this.isDismissed(n) && cast.has(String(n).toLowerCase()) && !this.trip.blocked(n) && !this.match?.busy(n) && (!this.company(n) || this.companyReady(n))).map(([n]) => n);
  }
  /**
   * v0.47.3: a new save (or another game): everything the brain keeps about jobs, orders, plans and bodies starts
   * empty, like after a hub restart. Kept: the resource map object (it reads the current save itself), the counters,
   * the idle moods (they belong to the characters).
   */
  resetWorld() {
    this.interruptBackground();
    this.moments.pokes?.clear();
    const KEEP = new Set(["engine", "store", "res", "stats", "vibes", "catalogAsked"]);
    const fresh = new ModBrain(this.engine, this.store);
    for (const k of Object.keys(this)) if (!KEEP.has(k)) delete this[k];
    for (const k of Object.keys(fresh)) if (!KEEP.has(k)) this[k] = fresh[k];
    this.res?.listen?.();   // v0.139.0: not the throw-away one's map
    if (this.along) this.along.b = this;   // v0.49.0: the helpers point at this brain, not the throw-away one
    if (this.site) this.site.b = this;
    if (this.match) this.match.b = this;
    if (this.trip) this.trip.b = this;
    if (this.moments) this.moments.b = this;
    return true;
  }
  /** v0.47.3: a character taken out of the cast (or without a body now): its jobs, steps and orders are dropped. */
  forgetChar(name) {
    const me = String(name || "").toLowerCase();
    if (!me) return false;
    this.incarnations.set(me, (this.incarnations.get(me) || 0) + 1);
    this.arrivalUntil.delete(me);
    for (const key of this.repairs.keys()) if (key.startsWith(me+"|")) this.repairs.delete(key);
    const had = this.jobs.has(me) || this.steps.has(me) || this.orders.has(me);
    for (const m of [this.jobs, this.jobAt, this.singleWait, this.steps, this.orders, this.queue, this.gathers, this.hands, this.lastSource, this.fails, this.guards]) m?.delete?.(me);
    this.dismissed?.delete(me); this.idleSeen?.delete(me); this.idlePending?.delete(me); this.deaf?.delete(me); this.strays?.delete(me);
    this.along?.pend.delete(me); this.moments.pokes?.delete(me); this.site?.pending.delete(me);
    this.moments.social.reset(me);
    return had;
  }
  /** name -> who it follows, for companions whose whole job is one "follow <someone>" (the game script widens the gap). */
  /** v0.61.2: companions on the free role ("자유") that the player has not told to follow: they keep to their own spot
   *  (the idle stroll stays around where they are, a stopped job does not turn into following the player). */
  roamers() {
    const out = [];
    for (const c of this.embodied()) {
      const k = String(c.name || "").toLowerCase();
      if (!k || this.modeFor(c) !== "free" || this.orderOf(k)?.kind === "follow" || /^follow\b/i.test(String(this.jobs.get(k) || ""))) continue;
      out.push(k);
    }
    return out;
  }
  roams(name) { return this.roamers().includes(String(name || "").toLowerCase()); }
  followTargets() {
    const out = {};
    for (const [n, c] of this.jobs) {
      const m = /^follow\s+(\S+)\s*$/i.exec(String(c).trim());
      if (!m) continue;
      const t = this.resolve(m[1]);
      out[n] = t ? t.name : m[1];
    }
    return out;
  }
  arrivedAtPlayer(name, at) {
    const me = name.toLowerCase(), now = Date.now(), landed = Number(at) || now;
    if (now-landed >= 45_000 || this.isDismissed(me) || (this.jobAt.get(me) || 0) > landed) return;
    this.idleSeen?.delete(me);
    this.idlePending?.delete(me);
    this.arrivalUntil.set(me,Math.min(landed,now)+45_000);
  }
  /** A companion was teleported to someone and told to follow them (the game script switches its task): note it here too. */
  calledOver(name, to, stay = false) {
    const me = String(name).toLowerCase();
    if (stay) {
      const order=this.orders.get(me);
      if (/^(follow|tag)$/.test(order?.kind)) this.endOrder(name,"stopped",true);
      if (order?.prev?.kind==="follow") delete order.prev;
      if (this.grabs?.has(me)) this.grabStop(name,"called over");
      (this.jobVersions ||= new Map()).set(me,(this.jobVersions.get(me)||0)+1);
    }
    if (this.building?.has(me)) return;
    this.jobs.set(me, stay ? "" : `follow ${to}`);
    this.jobAt.set(me, Date.now());
    this.steps.delete(me);
  }
  /** What a companion carries, from its last status. */
  inventoryOf(name) {
    const k = String(name).toLowerCase();
    const full = this.invFull.get(k), st = this.status.get(k);
    if (full && st && full.st === st) return { ...full.items };   // only together with the status it came with
    return parseInventory(st?.text || "");
  }
  /** Does the hub look after the companions' health (the mod's own hunger is off)? */
  hubHealth() { return this.mc().companionRegen !== false && !this.engine.modHunger(); }
  /** Is some companion without a job right now (as far as its last status says)? */
  /** v0.23: is a game-script hand (build, chest, levelling) working for this companion? Old entries (a restart) expire. */
  handEnded(name, re) {
    const me = String(name || "").toLowerCase();
    this.hands.delete(me);
    for (const job of [this.jobs.get(me), this.steps.get(me)?.current]) if (job && re.test(String(job))) (this.jobEnded ||= new Map()).set(me, String(job));
    if (re.test(String(this.jobs.get(me) || ""))) this.jobs.delete(me);
  }
  handBusy(name) {
    const k = String(name || "").toLowerCase();
    const b = this.building?.get(k), h = this.hands.get(k);
    if (b && Date.now() - (b.activeAt || b.at) > 45 * 60_000) this.building.delete(k);
    if (h) {
      const minutes = h.kind === "fish" ? Math.max(20, 2 + (h.n || 0) / 2)
        : h.kind === "smelt" && h.wait ? 20 : h.kind === "stairs" ? 90 : h.kind === "flatten" ? 20 : h.kind === "design" ? 6 : h.kind === "site" || h.kind === "chop" ? 16
        : h.kind === "blocks" || h.kind === "farm" ? 30 : 3;
      if (Date.now() - (h.activeAt || h.at) > minutes * 60_000) this.hands.delete(k);
    }
    return Boolean(this.building?.has(k) || this.hands.has(k) || this.match?.busy(k));
  }
  isFree(c) {
    const k = c.name.toLowerCase();
    if (this.arrivalUntil.get(k) > Date.now()) return false;
    if (this.moments.social.question?.k===k) return false;
    if (this.moments.resting(k) || this.moments.social.paired(k) || this.moments.social.waits.has(k)) return false;
    const plan = this.steps.get(k);
    if (this.handBusy(k) || plan?.ready || plan?.waitHand || plan?.waitBuild || this.planAdvancing?.has(k) ||
        (plan?.list?.length && plan.current === this.jobs.get(k) && this.jobEnded?.get(k) !== plan.current && !notCommand(plan.current))) return false;
    const order = this.orderOf(k);
    if (this.company(k) || (order?.kind==="tag" && !order.paused && /^follow\b/i.test(this.jobs.get(k) || ""))) return false;
    if (this.looseFollower(c)) return true;   // v0.22: only tagging along for minutes with nobody asking anything
    const body = this.engine.bodyBusy(c.name);            // what the game says right now wins
    if (body !== null) return !body;
    const st = this.status.get(c.name.toLowerCase());
    return !st || /doing: nothing \(idle\)/.test(st.text);
  }
  /**
   * v0.22 (2026-11-21 run: "they only follow me, they do nothing by themselves"): a friend / free spirit whose whole job
   * has been "follow <player>" for LOOSE_FOLLOW_MS while the player said nothing counts as free, so free time may send it
   * back to its own project. Helpers keep following.
   */
  looseFollower(c) {
    const me = c.name.toLowerCase();
    if (!independent(this.modeFor(c))) return false;
    if (!/^follow\b/i.test(this.jobs.get(me) || "") || this.steps.get(me)?.list?.length) return false;
    if (["follow","tag"].includes(this.orders?.get(me)?.kind)) return false;
    // v0.42.4: the player gave free time: a follow the hub or its own idea started is loose at once (13:42 Steve and
    // Alex kept following "busy with follow" and stayed at the player's side through free time)
    if (this.orders?.get(me)?.kind === "free" && this.lastSource.get(me) !== "player") return true;
    // v0.35: the player chatting no longer keeps it following (they talk all the time while playing); only how long
    // ago follow was given (or asked for again by the player) counts
    const since = this.jobAt.get(me) || 0;
    // v0.39: a follow nobody asked for (the leash, a summon, its own or the helper's idea) is loose after a minute -
    // 11-29 01:24-01:29 Steve and Noor were called back by the leash, then counted as busy for free time and stood
    // next to Ari while Alex cut trees ("두 명은 주위에 나무 많은데도 멀뚱히 서 있기만")
    if (this.lastSource.get(me) !== "player") return since > 0 && Date.now() - since > LOOSE_AUTO_MS;
    return since > 0 && Date.now() - since > LOOSE_FOLLOW_MS;
  }
  looseFollowers() { return this.embodied().filter((c) => this.looseFollower(c)); }
  anyoneFree() { return this.present().some((c) => this.isFree(c)); }
  freeReport() { return this.embodied().map((c) => `${c.name}: ${this.isDismissed(c.name) ? "dismissed" : this.isFree(c) ? "free" : "busy"}`).join(", "); }
  /** Gestures the mod does not know (crouch, bow) are played by the game script; the marker is taken out of the text. */
  /**
   * v0.27: is this companion on a job the mod would drop if it played a gesture now? (a game-script hand counts too:
   * its walking is a mod task.) Unknown or idle -> false.
   */
  jobFragile(me) {
    me = String(me).toLowerCase();
    if (this.handBusy(me)) return true;
    const job = this.steps.get(me)?.current || this.jobs.get(me) || "";
    const w = firstWord(job);
    if (!w || RESUME_SAFE.has(w)) return false;
    if (this.jobEnded?.get(me) === job) return false;   // v0.47.1: a hand job that already ended
    const st = this.status.get(me);
    if (st && Date.now() - st.at < 90_000 && /doing: nothing \(idle\)/.test(st.text)) return false;
    return Date.now() - (this.jobAt.get(me) || 0) < 15 * 60_000;
  }
  /**
   * v0.27: a free-time answer for a companion that was busy when the quiet minutes were noticed keeps its job
   * (the prompt said so, but 11-15 .. 11-23 runs show ~25 free-time turns that switched a busy companion to something else).
   */
  keepBusy(name, a) {
    if (!a || !String(a.command || "").trim() || this.mc().protectJobs === false) return;
    const me = String(name).toLowerCase();
    const c = this.embodied().find((x) => x.name.toLowerCase() === me);
    if (c && this.looseFollower(c)) return;   // only tagging along: free time may send it off (v0.22)
    this.engine.log("hub", `${name}: free time wanted "${a.command}" but ${name} is busy with "${this.steps.get(me)?.current || this.jobs.get(me) || "a job"}" -> keeps its job`);
    this.stats.keptJobs = (this.stats.keptJobs || 0) + 1;
    // v0.39: its words were about the job that is now dropped ("Starting on the outpost frame right now" while it kept
    // getting cobblestone, 11-29 00:43) - it says nothing instead of announcing what it will not do
    if (a.message && (a.project || ANNOUNCE_RE.test(a.message) || /\b(grabbing|getting|chopping|gathering|bringing|building|making|crafting|mining)\b|캐러|가져올|구하러|만들러|짓고 올/i.test(a.message))) { this.engine.log("hub", `${name}: its words "${String(a.message).slice(0, 60)}" went with the dropped job -> silent`); a.message = ""; }
    a.command = ""; a.steps = [];
    delete a.project; delete a.place; delete a.prank; delete a.order;
  }
  /**
   * v0.27: the model re-sends the job the companion is already doing ("get log 32" while getting logs): the mod would
   * restart it from scratch (11-22: 3 times; the hub's own plan did it once too). Same command + same target while it runs -> keep going.
   */
  /** The job the hub last gave this companion (plan step or plain command), "" when none. */
  currentJob(name) {
    const me = String(name).toLowerCase();
    return String(this.steps.get(me)?.current || this.jobs.get(me) || "").trim();
  }
  sameJob(name, answer, prev) {
    if (this.mc().protectJobs === false) return;
    const cmd = String(answer.command || "").trim();
    if (!cmd || cmd.includes(";")) return;
    const me = String(name).toLowerCase();
    const cur = String(prev !== undefined ? prev : this.currentJob(name)).split(";")[0].trim();
    if (this.jobEnded?.get(me) === cur) return;
    const key = (x) => { const words = x.toLowerCase().replace(/minecraft:/g, "").split(/\s+/); return words.slice(0, words[0] === "goto" ? 4 : 2).join(" "); };
    // v0.39: it is walking to a known spot first (the hub's goto-first / planner) and the model asks again for the job
    // that walk is for: keep walking (11-29 01:10:30 Steve's "mine oak_log 8" replaced its walk to the grove and failed
    // at the village, where there are no trees)
    const nextStep = String(this.steps.get(me)?.list?.[0] || "").trim();
    if (cur && /^goto\b/i.test(cur) && nextStep && key(nextStep) === key(cmd) && /^(get|mine|collect)\b/i.test(cmd) && this.engine.bodyBusy?.(name) !== false) {
      this.engine.log("hub", `${name}: "${cmd}" is what its walk (${cur}) is for -> keeps walking`);
      this.stats.keptJobs = (this.stats.keptJobs || 0) + 1;
      answer.command = "";
      return;
    }
    if (!cur || key(cur) !== key(cmd) || !/^(get|mine|food|meat|smelt|fish|harvest_farm|attack|goto|follow)\b/i.test(cmd)) return;
    const busy = this.engine.bodyBusy?.(name);
    const st = this.status.get(me);
    // v0.33.1: following is "busy" too - a following companion is not doing the other job
    const doing = st && Date.now() - st.at < 60_000 ? (/doing: ([^;]*)/.exec(st.text)?.[1] || "") : "";
    if (!/^follow\b/i.test(cmd) && /follow/i.test(doing)) return;
    const running = busy === true || (busy !== false && st && Date.now() - st.at < 60_000 && !/doing: nothing \(idle\)/.test(st.text));
    if (/^follow\b/i.test(cmd) && this.lastSource.get(me) === "player") this.jobAt.set(me, Date.now());   // v0.35: asked to follow again
    if (!running || Date.now() - (this.jobAt.get(me) || 0) > 15 * 60_000) return;
    this.engine.log("hub", `${name}: "${cmd}" is what it is already doing -> keeps going (no restart)`);
    this.stats.keptJobs = (this.stats.keptJobs || 0) + 1;
    answer.command = "";
  }
  /** v0.27: an answer that keeps a fragile job: its gestures are played by the game script instead of the mod. true = some were taken out. */
  protectJob(name, answer) {
    if (this.mc().protectJobs === false || String(answer.command || "").trim()) return false;
    if (!/\[bl:[a-z_]+\]/i.test(answer.message || "") || !this.jobFragile(name)) return false;
    answer.message = String(answer.message).replace(/\[bl:([a-z_]+)\]/gi, (m, g) => { const act = GESTURE_ACT[g.toLowerCase()]; if (act) this.engine.act(name, act); return " "; }).replace(/\s+/g, " ").trim();
    this.stats.keptJobs = (this.stats.keptJobs || 0) + 1;
    this.engine.log("hub", `${name}: gesture played by the game script (the mod would drop "${this.steps.get(name.toLowerCase())?.current || this.jobs.get(name.toLowerCase()) || "?"}")`);
    return true;
  }
  /**
   * v0.33: lines of one group answer are said in the order the model wrote them. The mod asks the companions one by one
   * in its own order (2026-11-27 16:36: Noor teased Alex about "tactical" holes before Alex had said it). A companion
   * asked before an earlier speaker does its part now (command, steps) and keeps its words; they come when it is asked
   * again after the earlier one spoke (the mod relays every spoken line), or by a "(turn)" note. Never more than 20 s.
   * Returns null (serve as it is), "quiet" (still waiting, nothing to do now) or the answer to serve now without words.
   */
  waitTurn(name, me, mine, plan, answers) {
    if (!plan || !answers || this.mc().speakInOrder === false || !spoke(mine)) return null;
    const order = plan.order || [];
    const i = order.indexOf(me);
    if (i <= 0) return null;
    const first = order.slice(0, i).find((k) => spoke(answers[k]));   // its words are still to come
    if (!first) return null;
    plan.waits ||= {};
    const since = (plan.waits[me] ||= Date.now());
    if (Date.now() - since > 20_000) return null;
    const words = { message: mine.message, command: "", later: true, ...(mine.speechOnly ? { speechOnly: true } : {}) };
    answers[me] = words;
    this.stats.inOrder = (this.stats.inOrder || 0) + 1;
    const c = this.embodied().find((x) => x.name.toLowerCase() === first);
    if (!mine.later) this.engine.log("hub", `${name}: waits for ${c ? c.name : first} to speak first (order of the group answer)`);
    // the earlier one has not been asked yet: give it its turn (the mod may only ask it much later otherwise)
    if (c && !plan.nudged?.has(first)) {
      (plan.nudged ||= new Set()).add(first);
      setTimeout(() => { if (this.plans.includes(plan) && !this.isDismissed(first) && plan.guards?.get(first)?.() !== false && !plan.servedBy.has(first) && spoke(plan.answers?.[first])) this.engine.pushOp({ op: "info", name: c.name, text: `[hub] (turn) your planned line comes now.` }); }, 1100).unref?.();
    }
    if (mine.later) return "quiet";
    const now = { ...mine, message: "" };
    if (!mine.command && plan.source === "player") Object.defineProperty(now, "__promise", {value:mine.message});
    return now;
  }
  /** v0.33: after a line was said, a companion that kept its words for later gets its turn if the mod does not ask it soon. */
  turnAfter(plan, me, message = "") {
    if (!plan?.waits) return;
    const delay = Math.min(2400, 650 + 19 * message.replace(/\[bl:\w+\]/gi, "").length);
    for (const k of Object.keys(plan.waits)) {
      if (k === me || !plan.answers?.[k]?.later) continue;
      const c = this.embodied().find((x) => x.name.toLowerCase() === k);
      if (!c) continue;
      setTimeout(() => {
        const a = plan.answers?.[k];
        if (!a?.later || !this.plans.includes(plan) || this.isDismissed(k) || plan.guards?.get(k)?.() === false) return;
        const order = plan.order || [], i = order.indexOf(k);
        if (order.slice(0, Math.max(0, i)).some((x) => spoke(plan.answers?.[x]))) return;   // someone before it still has to speak
        this.engine.pushOp({ op: "info", name: c.name, text: `[hub] (turn) your planned line comes now.` });
      }, delay).unref?.();
    }
  }
  /** v0.27: the speaker stayed silent (to keep its job): the others of the same plan get their turn through a hub note. */
  passTurns(name, plan) {
    const me = String(name).toLowerCase();
    for (const [k, a] of Object.entries(plan.answers || {})) {
      if (this.isDismissed(k) || plan.guards?.get(k)?.() === false || k === "__usage" || k === me || plan.servedBy?.has(k) || !(a && (a.command || a.message))) continue;
      const c = this.embodied().find((x) => x.name.toLowerCase() === k);
      if (c) this.engine.pushOp({ op: "info", name: c.name, text: `[hub] (turn) ${name} answered without words; your planned turn comes now.` });
    }
  }
  gestures(name, answer) {
    const m = /\[bl:(crouch|bow)\]/i.exec(answer.message || "");
    if (!m) return answer;
    this.engine.act(name, m[1].toLowerCase());
    answer.message = answer.message.replace(/\[bl:(crouch|bow)\]/gi, " ").replace(/\s+/g, " ").trim();
    return answer;
  }
  /**
   * v0.173.0: lava with a safe bank is close and the lava rod is in the pockets: something to do in free time. The
   * character decides; not again for ten minutes after it fished there, nor with an order, monsters or full pockets.
   */
  lavaFishLine(name) {
    const me = String(name || "").toLowerCase(), b = this.bodyOf(name), mc = this.mc(), order = this.orderOf(me)?.kind;
    if (!b?.lavaFish || mc.hubFishing === false || mc.modFishing === true || (order && order !== "free") || this.hands.has(me) || b.burning ||
        (b.health ?? 20) <= 10 || b.free === 0 || this.engine.stateRaw?.hostile || Date.now() - (this.lavaFished?.get(me) || 0) < 600_000) return "";
    return "You carry a lava fishing rod and there is lava with a safe place to stand close by: `fish 5 lava` works right here. If your character likes fishing, quiet moments or trying odd things, this is a good moment for it; if not, leave it.";
  }
  /** Rules for a "free time" turn (nobody spoke; quiet minutes have passed). `chars` = who is planned in this turn. */
  freeTime(user, nick, many, chars = []) {
    const each = many ? "each companion that has nothing to do" : "you, if you have nothing to do,";
    const modes = new Set(chars.map((c) => this.modeFor(c)));
    const own = [...modes].some(independent);
    const helpers = !modes.size || modes.has("helper");
    const range = chars.length ? Math.max(...chars.map((c) => rangeOf(this.modeFor(c)))) : 40;
    const loose = (chars.length ? chars : this.embodied()).filter((c) => this.looseFollower(c));
    const lava = chars.map((c) => [c.name, this.lavaFishLine(c.name)]).filter(([, t]) => t);
    return [
      `FREE TIME - the last message (it starts with "${FREE_TAG}") was not said by anyone. It is a silent signal that a few quiet minutes have passed; the words after the tag are only search keywords, not a request.`,
      `Like friends playing the same game, ${each} now decide${many ? "s" : ""} by ${many ? "itself" : "yourself"} what to do next and start${many ? "s" : ""} it with a command (and "steps" for the rest of that job).`,
      ...(own ? [`Friends and free spirits work on their PERSONAL PROJECT (the next open milestone); one without a project may pick one that fits its character ("project":{"set":…,"parts":[…]}) and starts it. Free spirits centre daily activity on their own home, current worksite and favorite places, within loaded range. Friends may invite the player, then continue independently if there is no answer. Keeping a routine or watching another friend is fine. Never invent a new project every turn.`] : []),
      ...(helpers ? [`Helpers pick something for the shared goals, something useful for the group (food, wood, torches where it is dark, tools someone lacks, picking up drops), or plain curiosity close by (an opening, a cave mouth, something odd in the surroundings or in the screenshot).`] : []),
      `${many ? "Different companions pick different things. " : ""}Limits: each stays within its role's range of ${user} (helpers about 40 blocks${own ? `, friends about 96, free spirits about 160` : ""}; never more than ${range}); nothing risky, nothing that breaks or changes what ${user} or another built, never take ${user}'s things, never dig or mine at or under the base (gather materials away from it), near a village only into a cliff or hillside wall, never down into the ground. Do not pick \`get arrow\` (it loops for an hour placing and breaking gravel for flint) unless someone asked for arrows. A companion that is busy keeps its job (command ""); it may comment on something, but never says it is going to do something else (it is not). A companion that is following ${user} because ${user} asked for it keeps following (command ""); it may still say something.`,
      ...(loose.length ? [`${loose.map((c) => c.name).join(" and ")} ${loose.length > 1 ? "are" : "is"} only tagging along behind ${user} (${user} did not ask for it, or asked minutes ago). Like a friend would, ${loose.length > 1 ? "they" : "it"} may now go back to ${loose.length > 1 ? "their own projects" : "its own project"} or do something useful nearby - say so in a few words ("I'll be at my bunker, shout if you need me") and start it with a command. Keep following only if ${user} is fighting, hurt, in the dark, underground or clearly heading somewhere together with them.`] : []),
      ...lava.map(([n, t]) => `For ${n}: ${t}`),
      `Helpers prioritize shared goals. Friends keep shared commitments, then pursue their own interests. Free spirits decide whether to join at all. A question, departure or invitation is not an order.`,
      `If there is honestly nothing worth doing, do nothing (command "") - but standing around every time is boring; prefer a small sensible action.`,
      many
        ? `Talking: most of the time nobody speaks. Otherwise one remark, or an exchange between two of them, about something real: what one just saw, a question for the other, an opinion, something from earlier. Never what they are about to do. They are friends hanging out, so do let them talk to EACH OTHER now and then, not only to ${user}. Never mention "free time", signals or the hub.`
        : `Talking: mostly nothing (message ""). At most one remark about something you just noticed, wondered or remembered - not an announcement of what you do next. Never mention "free time", signals or the hub.`,
    ].join("\n");
  }

  embodied() { return this.store.characters.filter((c) => c.enabled !== false && c.embodied && !this.workHeld(c.name)); }
  /** v0.46.1: the embodied companions that are in the world (not sent away by the player with Player2NPC's dismiss). */
  present() { return this.embodied().filter((c) => !this.isDismissed(c.name) && !this.engine.arrivals?.waiting?.(c.name)); }   // v0.94.0: nor those still logging on
  isDismissed(name) { return Boolean(this.dismissed?.has(String(name || "").toLowerCase())); }
  markDismissed(name, via = "log") {
    if (this.mc().dismissRespect === false) return false;
    const c = this.embodied().find((x) => x.name.toLowerCase() === String(name || "").toLowerCase());
    if (!c) return false;
    const me = c.name.toLowerCase();
    this.dismissed ||= new Map();
    const had = this.dismissed.get(me);
    if (had) { had.at = Date.now(); return false; }
    const job = String(this.jobs.get(me) || "");
    this.incarnations.set(me, (this.incarnations.get(me) || 0) + 1);
    this.engine.cancelPendingOps?.(name);
    this.queue.delete(me); this.lastReq.delete(me); this.hands.delete(me);
    this.moments.breaks.delete(me); this.moments.visits.delete(me); this.along.pend.delete(me); this.moments.pokes?.delete(me);
    this.designer?.cancel(name, "sent away");
    this.dismissed.set(me, { at: Date.now(), via, job });
    this.moments.social.reset(me);
    this.steps.delete(me);
    this.jobs.delete(me);
    this.jobAt.delete(me);
    this.orders.delete(me);
    this.deaf?.delete(me); this.idleSeen?.delete(me); this.idlePending?.delete(me); this.strays?.delete(me);
    this.engine.add({ kind: "event", type: "note", text: `${via === "bedtime" ? `${c.name}: 자러 감 - 일어날 시간까지 허브가 안 불러요` : `${c.name}: 돌려보냄 - 다시 불러낼 때까지 허브가 안 불러요`}${job ? ` (하던 일 "${job}" 멈춤)` : ""}` });
    this.engine.log("hub", `${c.name}: dismissed by the player (${via})${job ? `, job "${job}" dropped` : ""} -> no hub summons until the player summons it again`);
    try { this.engine.writeCfg(); } catch {}
    this.engine.emit?.("status", this.engine.status?.());
    return true;
  }
  /** v0.46.1: a dismissed companion that is back in the world (the player summoned it) is looked after again. */
  dismissWatch(cur) {
    if (!this.dismissed?.size || !cur?.companions || Date.now() - (cur.at || Date.now()) > 30_000) return [];
    const out = [];
    for (const [me, d] of this.dismissed) {
      const b = cur.companions.find((x) => String(x.name).toLowerCase() === me);
      if (!b || Date.now() - d.at < 10_000) continue;
      this.dismissed.delete(me);
      const name = this.embodied().find((x) => x.name.toLowerCase() === me)?.name || me;
      this.lastReq.get(me) && (this.lastReq.get(me).at = Math.max(this.lastReq.get(me).at || 0, Date.now() - 60_000));
      this.engine.add({ kind: "event", type: "note", text: `${name}: 다시 나옴` });
      this.engine.log("hub", `${name}: back in the world (the player summoned it) -> the hub looks after it again`);
      out.push(name);
    }
    if (out.length) { try { this.engine.writeCfg(); } catch {} }
    return out;
  }
  mc() { return this.store.config.game.minecraft; }

  /** Extra rules put after the mod's own system prompt. `me` = the character this request is for. */
  addendum(me, opts = {}) {
    const p = this.addendumParts(me, opts);
    return p.stable + (p.live ? "\n" + p.live : "");
  }

  /**
   * The hub's additions in two parts: `stable` stays the same from call to call (sheet, persona, rules), so the start
   * of the prompt can be reused by the provider's cache; `live` changes every turn (status, senses, talk, deaths, goals).
   */
  addendumParts(me, opts = {}) {
    const cfg = this.store.config;
    const nick = this.engine.gameStatus.playerName || this.mc().playerName || "";
    const user = cfg.userName || "";
    const lines = ["Additional information and rules from the companion hub:"], personal = [];
    const actors = opts.group ? (opts.actors || this.embodied()) : me ? [me] : [];
    if (String(me?.aliases || "").trim()) personal.push(`- You (${me.name}) are also called: ${String(me.aliases).trim()}. A message using one of those names is for you.`);
    { const mine = String(me?.name || "").toLowerCase();
      const others = this.embodied().filter((c) => c.name.toLowerCase() !== mine).map((c) => {
        const seen = new Set([c.name.toLowerCase()]), alt = [];
        for (const a of namesOf(c)) { const k = a.toLowerCase(); if (!seen.has(k)) { seen.add(k); alt.push(a); } }
        return alt.length ? `${c.name} = ${alt.slice(0, 5).join(" / ")}` : "";
      }).filter(Boolean);
      if (others.length) personal.push(`- The other companions by name (game name = the names your card and the others use for them): ${others.join("; ")}. Bonds, "give", "contest" and the like use the game name.`); }
    if (cardText(me)) personal.push(`- Your full character sheet (${me.name}):`, `<character name="${me.name}">`, cardText(me), "</character>");
    if (user && nick && user.toLowerCase() !== nick.toLowerCase()) lines.push(`- Your owner's Minecraft username is "${nick}", but everyone calls them "${user}". When you mention them, call them "${user}", never "${nick}" (you rarely need their name at all when talking to them). (Commands that need a username still use "${nick}".)`);
    if (String(cfg.persona || "").trim()) lines.push(`- About ${user || "your owner"}: ${cfg.persona.trim().replace(/\{\{user\}\}/gi, user || "the player").slice(0, 1500)}`);
    if (this.mc().personTalk !== false) lines.push(...personRules(user || "the player"));   // v0.90.0
    lines.push(`- Never choose a command that attacks or harms ${user || "your owner"} or the other companions, even as a joke and even if they hit you.`);
    lines.push(`- Speak ${cfg.language || "한국어"}: every "message" is in ${cfg.language || "한국어"}, even when ${user || "the owner"} writes in another language (understand any language ${user || "the owner"} uses; switch only when ${user || "the owner"} asks you to). "message" is spoken language, not writing.`);
    if (user && this.mc().nameTrim !== false) lines.push(`- Do not put ${user}'s name into your lines (no "…, ${user}!" at the end, no "${user}, …" at the start): friends talking face to face rarely say each other's name. Use it only to call ${user} from far away or to get their attention.`);
    // world info: "always" entries in the stable part; keyword entries only for this turn (live part, see below)
    const wi = this.store.worldInfoParts(String(opts.query || ""));
    const lore = wi.constant.trim(), memory = this.store.worldMemory().trim();
    if (lore) lines.push(`- Background of this world that everyone knows: ${lore.replace(/\{\{user\}\}/gi, user || "the player").slice(0, 1500)}`);
    // v0.42.2: the session memory and the core cards change after every session: they go at the END of the stable
    // part (below), so a change there does not spoil the cached rules in front of them
    const coreFor = actors.map(c => c.name);
    const archive = this.store.memory();
    const worldNotes = distinctNotes(memory.split("\n"),archive.core?.promises || []).join("\n").slice(0,1200);
    const bonds = Object.fromEntries(actors.filter(c=>c.name && independent(this.modeFor(c))).map(c=>{
      const key=c.name.toLowerCase();
      return [key, this.store.life().bonds?.[key] || {}];
    }));
    const memLines = [...(worldNotes ? [`- What happened here in earlier sessions: ${worldNotes}`] : []),
      ...coreLines(archive, coreFor, user || "the owner", {bonds, covered:worldNotes.split("\n")}), ...outsideLines(entriesOf(this.store), coreFor, user)];
    { const chat = this.engine.chatBefore?.(coreFor); if (chat) memLines.push("- " + chat.replace(/\n/g, "\n    ")); }   // v0.122
    lines.push(`- A new chat message does NOT cancel a job. If you are in the middle of something and ${user || "the owner"} just talks, asks a question or speaks to someone else, answer with command "" and keep working. Replace your job only when ${user || "the owner"} asks YOU for something else, tells you to stop/come, or the situation clearly calls for it (someone in danger).`);
    lines.push(`- Command syntax that is easy to get wrong: \`give <username> <item> <count>\` (username FIRST, e.g. \`give ${nick || "Player"} stone_pickaxe 1\`); item and block ids are lowercase (\`scan iron_ore\`).`);
    lines.push(...this.abilities(user || "the owner", nick, me, { deaths: false }));
    lines.push(`- Moving as a group: after agreeing to travel together, use \`follow ${nick || user || "owner"}\` to stay with them. Use come to meet once, goto for a destination. Never leave ${user || "the owner"} behind during an agreed outing. A departure alone creates no commitment. Respect stop and dismissal immediately.`);
    lines.push(`- Only state facts you can see in the status data (your inventory, position, task). If you do not have the data, say you are not sure instead of inventing it.`);
    // v0.23 (2026-11-22 run: vertical shafts the player fell into, the base floor dug up, a door broken, "on my way" from 250 blocks)
    lines.push(`- Digging: never dig straight down and never leave open pits or shafts (${user || "the owner"} falls into them); go down in a staircase. Never mine, dig or break blocks in or right next to a base or house (places marked [protected]; the floor and the walls included) - get dirt, stone and wood somewhere else. Near a village or the base never dig down into the open ground: a mine there starts from the face of a cliff or a hillside (dig sideways into the wall), or away from the village. Use doors, never break them or walls to get in or out. To level ground use \`flatten\`.`);
    lines.push(`- Coming vs following: \`come\` = walk over to ${user || "the owner"} and stop there - use it when you only have to get to them first ("이리 와서 같이 캐자": \`come\` then steps \`mine iron_ore 8\`). \`follow ${nick || "<player>"}\` = stay with them until someone says otherwise; never put follow before other steps (it never ends, the next step would never start). "나만 따라오지 말고 …" / "알아서 해" = stop following and do your own job.`);
    if (this.mc().allowBuild !== false) lines.push(`- What stands can be changed: \`place_block <block> <x> <y> <z> [high|panel|facing front|back|left|right|north|south|east|west] [top] [open] [instead]\` sets ONE block down exactly there (on top when the cell is taken; \`instead\` replaces what is there; without numbers: on the block ${user || "the owner"} looks at); \`remove_block <x> <y> <z>\` takes one away. \`change_build <name of the build> | <what is different afterwards>\` changes a finished build_plan ("make the roof darker", "add a chimney") without building a second one. \`fix_build <name>\` turns stairs and trapdoors that lie the wrong way round.`);
    if (this.mc().blockHand !== false) lines.push(`- Block work (the hub places and breaks the blocks for you, from and into your pockets): \`fill_holes [area|around N] [with <block>]\` fills holes, pits and puddles in the ground (dirt / cobblestone you carry; in a marked area rivers and ponds too) - "메워 / 메꿔 / 채워 / 평평하게 메워" = fill_holes, never flatten (flatten and clear_area take blocks AWAY); \`clear_area [area|around N up H] [down D] [all]\` clears everything in it top down, trees and plants too ("밀어", "싹 치워"; a marked area: every block in it goes, the marked ground layer included, plus what stands on it up to 12 high; around up to 20 - "싹 / 넓게" = around 16 or more, a field = 20; with down D it digs a pit / basement D deep under the area; what someone built stays unless "all"); \`replace_blocks <block> [from <block>] [area|look]\` swaps blocks for <block> ("벽을 나무로 바꿔": \`replace_blocks oak_planks look\` = the wall ${user || "the owner"} is looking at; you need enough of <block>); \`build_box <w> <d> <h> [wall <block>] [roof <block>] [floor <block>] [no_roof] [no_windows] [area]\` builds a box-shaped house of any size (door towards ${user || "the owner"}). "area" = the corners ${user || "the owner"} marked with !구역 (see "Marked area" below); without it the work is around ${user || "the owner"}. Missing blocks: the work pauses and the hub gets them (a chest, a friend, or you mine them away from the area) - no command needed. \`blocks_stop\` stops. \`dig_block [x y z]\` breaks ONE block into your pockets: without numbers the one ${user || "the owner"} is looking at ("내가 보고 있는 거 캐줘", "이 블럭 부숴줘", "저 옵시디언 캐줘") - never \`mine <item>\` for that (it walks off to another one); obsidian needs a diamond pickaxe.`);
    lines.push(`- Splitting up / exploring ("흩어져서 산 찾아봐", "split up and look for a desert", "정찰해 줘"): \`explore [direction] [blocks] for <what>\` - you walk off by yourself (each companion its own direction; leave the direction out and the hub spreads you around ${user || "the owner"}'s view), watching the land under your feet. When you stand in what you were looking for (mountains, snow, desert, ocean, jungle, cherry, mushroom, swamp …) you stop there and the game tells everyone; the others on the same search stop searching. A resource search reports exposed source blocks within reach. On the free role stay in the area afterwards. At the end of your walk the game also tells you where the nearest one is from there. At most ~${Number(this.mc().exploreMax ?? 400) || 400} blocks out; far from the group you do not hear normal chat (the hub passes ${user || "the owner"}'s words on). \`explore_stop\` ends it. For villages or other structures use \`locate_structure\` instead.`);
    if (this.mc().enchantHand !== false && this.mc().companionXp !== false) lines.push(`- Experience and enchanting: you have your own experience level (in your status; you earn it by killing monsters, mining ores like coal / diamond / lapis / redstone and picking up orbs; ${user || "the owner"} can give you some of theirs with the chat command !레벨 <name> <n>). \`enchant <item> [1|2|3]\` walks you to the nearest enchanting table and enchants that item (from your pockets, your hands or what you wear) like a player does: slot 3 is the strongest and needs the highest level (about 30 with 15 bookshelves around the table), costs 3 levels and 3 lapis_lazuli; slot 1 is cheap. Leave the slot out to take the best one you can pay for, and the item out to take your best tool / weapon / armor. An item that is already enchanted cannot be enchanted again at a table. Not enough levels or lapis -> say so honestly. No table near: say so or make one (\`get enchanting_table 1\` needs a book, 2 diamonds and 4 obsidian).`);
    lines.push(`- Animal pens: go in and out through the gate. Never break a fence or put a block next to one to climb over (the animals walk out after you).`);
    if (this.mc().stairsHand !== false) lines.push(`- Mining side by side on the same level ("내 옆에서 일자로 파자", "같이 파자", "strip mine with me", "dig next to me"): use \`dig_tunnel\` - you dig your own straight tunnel next to ${user || "the owner"}'s, in your assigned lane. Mine exposed veins and resume. For "앞장서서 터널 파줘" use \`dig_tunnel lead\` to open the center yourself. Never answer that with \`mine deepslate\` / \`mine stone\`: those dig any such block anywhere around. While you do it keep command "" (talking is fine); \`tunnel_stop\` ends it.`);
    if (this.mc().stairsHand!==false && this.engine.stateRaw?.dimension==="society:skull_cavern")
      lines.push("- In Skull Cavern stay with the player and defend them. The hub automatically mines exposed ores and resource nodes below the flat entrance. Leave mining to the hub. Never tunnel, break walls, dig to another floor or use the ordinary mine command here.");
    else if (this.mc().stairsHand !== false) lines.push(`- Going down to mine together ("같이 내려가자", "같이 광질하자", "아래로 땅 파줘"): use \`dig_stairs\` to dig next to ${user || "the owner"} in their facing direction. If asked to take the lead, dig FOR them, or their pick broke ("앞장서", "대신 파줘", "곡괭이 부서졌어"), one miner uses \`dig_stairs lead\` (optional Y-50 target), others use \`dig_stairs\`. The hub assigns lanes and mines exposed veins before resuming. Only report measured results from the hub. Don't just follow. Keep command "" while digging. \`stairs_stop\` ends it.`);
    lines.push(`- When ${user || "the owner"} names a spot as the base or home ("this is our base", "여기가 우리 기지야"), remember it: add "place":{"name":"<the name>","base":true} (= where you stand now; give "x","y","z" when they said coordinates). The hub then keeps everyone from digging there.`);
    lines.push(`- ${FACT_RULE(user || "the owner")}`);   // v0.100.0
    lines.push(`- Distances are real: walking 100 blocks takes about 20-30 seconds. Never say you are "right here" or "almost there" when your status shows you far away; say how far you are.`);
    lines.push(`- A message that starts with "${FREE_TAG}" was not said by ${user || "the owner"} or anyone: it is a silent signal from the game (the words after it are search keywords). Never answer it as if someone had spoken, never quote it.`);
    lines.push(`- Be honest about jobs: say what you are doing or about to do ("making it now", "I'll bring it over"), never that it is made, handed over or worn until a report or your pockets show it. If you cannot do it (no crafting table and no wood, not enough materials, full pockets), say so and ask ${user || "the owner"} or a friend - do not pretend. Deep underground there are no trees: never wander up to the surface for logs; ask for a crafting table or a log (\`borrow crafting_table 1\` / \`borrow log 2\` takes one from a friend near you${this.mc().borrowFromPlayer !== false ? ` or from ${user || "the owner"}` : ""}).`);
    if (this.mc().idleQuirks !== false) lines.push(`- Vibe: your body has an idle mood that decides how it fidgets when you have nothing to do (bouncing on the spot, hopping about, spinning, looking around, sulking ...). Pick it yourself from your character and what is going on: one of ${VIBES.join(", ")}. Add "vibe":"<word>" to your reply whenever it changes (when it is "not set yet", set it now); leave it out otherwise.`);
    if (this.mc().perchWait !== false) lines.push(`- When ${user || "the owner"} climbs up high (a pillar, a tree, a tower top), you wait at the bottom by yourself (your body says "waiting below") - climbing after them strands you up there. Come up only when ${user || "the owner"} asks you to: command \`come_up\` (then you follow them up). Coming down again is fine: you take no fall damage.`);
    lines.push(`- Body language inside "message" (it plays on your body, it is not spoken): [bl:greeting] wave, [bl:nod_head], [bl:shake_head], [bl:victory] little dance, [bl:crouch] quick crouch, [bl:bow] crouch twice (the Minecraft way to say hi / thanks / sorry). Use one now and then when it fits, like a person would; a message may be only a gesture.`);
    const ready = readyBlock(this.store, actors);
    if (ready) personal.push(`- ${ready.split("\n").join("\n  ")}`);
    lines.push(`- Command field: use "" (empty) when you only talk or want to keep doing your current job. Never use "idle". Use "stop" only to cancel what you are doing.`);
    // v0.58.0: what is in the backpack is theirs too (12-11 18:38 Zero "never heard of that" - 27 of it in its backpack)
    if (this.mc().backpacks !== false) lines.push(`- Your backpack (if you wear one) is part of what you carry: when ${user || "the owner"} asks whether you have something, look in your inventory AND your backpack list; ${user || "the owner"} may use a game name in their language, a nickname or a half-remembered name - match it to what you carry by meaning, and if something is close, say what you have. "Put everything away / tidy up" puts the backpack's things away too (the hub does it); what ${user || "the owner"} gave you stays with you.`);
    if (this.mc().itemNames !== false) lines.push(`- Item names in commands: use the item's id (lowercase; a modded item as namespace:path, e.g. create:andesite_alloy - never the display name or the lang key). The hub fixes small spelling mistakes and Korean names, but the id is safest. A craft that needs ingots or ore drops you do not carry starts with mining / smelting; the hub puts those steps in front by itself when it can. Items made only in a modded machine (a press, mixer, crusher ...) cannot be made with commands: say so and ask ${user || "the owner"} to do that step (or to put the inputs in).`);
    lines.push(`- This world is a big modpack. If a command fails with "no gather task can obtain <some modded item>" or asks for an odd modded ingredient, do not repeat the same command: first collect plain vanilla materials that are really nearby (look at the nearby blocks in worldStatus, e.g. \`mine spruce_log 4\`), make the basics in order (planks, sticks, crafting_table), then try again. If it fails twice, say so briefly and ask ${user || "the owner"}.`);
    // v0.48.0: rules of the pack the hub reads (only when that pack's rules are on)
    const pack = this.engine.packProfile?.();
    if (pack?.id === "sunlit" && this.mc().farmHand!==false) lines.push(sunPrompt(this));
    if (pack?.id === "sunlit") lines.push(`- This modpack is Sunlit Valley. Keep away from the butterfly enclosure. During free time stay at your own worksite unless invited. Announce a task only with an executable first command. If blocked, explain what you need or choose a different step. Prioritize crop care, livestock care, fishing, fruit and artisan processing at known machines. Never attack livestock or named animals. Never run food or meat (these hunt animals). Fish or harvest crops. Animals of one barn are one companion's visit with everything at once, never one job each. A trough usually handles feeding. Use farm feed pet milk shear produce for a whole-barn request. Stay with the player during shared travel. No unsolicited ore gathering, coal races or mining projects. Mine only on request or for a concrete missing ingredient. Iron, gold, diamond and netherite tools and armor are NOT crafted at a crafting table here: they are upgrades at a smithing table, one tier at a time (wooden -> stone -> iron -> golden -> diamond -> netherite; leather -> chainmail -> iron … for armor): \`smith <item>\` (the hub turns "get" into it). Each upgrade needs a template or coin (iron / gold / diamond upgrade templates, numismatics cogs) plus the material; templates and coins are bought in town, never gathered or crafted - if you have none, say so and ask ${user || "the owner"}. Money is ${user || "the owner"}'s (their bank account); you only hand over coins you carry${this.mc().bankHand !== false ? ` - or put them into ${user || "the owner"}'s account yourself with \`bank\` (you walk to the nearest bank terminal; all the coins in your pockets go in)` : ""}. Selling only on explicit player request. Never fetch goods from storage to sell. Put crops, forage, fish, produce into the shipping bin with \`ship <item> [n] …\` or \`ship_all\` (what you do not need; it sells overnight and the money goes to ${user || "the owner"}) - never \`deposit\` / \`store\` for that. Slimes here (splendid slimes) are livestock you raise and feed, never enemies: never attack them. Nights are safe here: hostile monsters do not spawn on the surface at night (they live in the mines / caverns and dungeons) - darkness is no reason to hide, hurry home, light torches against mobs or stop working; talk about the night like a quiet farm evening, not a danger.`);
    if (this.chopOn()) lines.push(`- Wood: \`get <log> [n]\` or \`chop [kind] [n]\` (e.g. \`chop birch 12\`) fells whole trees the way this world does it - you chop the bottom log and the trunk comes down into your pockets (no climbing, no floating tree tops). Trees within 20 blocks of you; an axe makes it quicker.`);
    const roleChars = actors;
    personal.push(...this.roleBlock(roleChars, user || "the owner", nick));
    const helperOnly = roleChars.length && roleChars.every((c) => this.modeFor(c) === "helper");
    if (this.mc().modStayClose !== false && (helperOnly || !roleChars.length)) personal.push(`- Stay with the group. Prefer targets close to you and ${user || "the owner"}; when a job is finished or cannot be done, come back with \`follow ${nick || user || "owner"}\` instead of wandering off or standing far away.`);
    else if (this.mc().modStayClose !== false) personal.push(`- Helpers stay with the group and come back with \`follow ${nick || user || "owner"}\` when a job is done; friends and free spirits keep to their own range (see their role) but never leave ${user || "the owner"} alone in danger.`);
    if (this.mc().modSteps !== false) lines.push(commandSheet(nick, this.mc()));
    // v0.32: 2026-11-27 "they only get it when told": "사탕수수 있는 사람? 넘겨줘" got words, a burning zombie on the player
    // got comments, "여기서 같이 파자" got no command. Stable rule (cached part of the prompt).
    if (this.mc().initiative !== false) personal.push(`- Initiative depends on YOUR role. A stock question ("철 있는 사람?") asks for availability. Helpers may give spare items immediately. Friends answer, offer a share and prefer joining an outing. Free spirits weigh personal goals, stock and relationships before accepting, negotiating or declining. An invitation is not consent. Once you accept, include the real first command now, with follow-up steps. In immediate danger help if safe.`);
    if (this.mc().modSteps !== false) {
      lines.push(`- Planning a job with several commands: put the first command in "command" and the rest, in order, in "steps" (a JSON array of command lines), e.g. "command":"mine oak_log 8","steps":["get crafting_table 1","get wooden_pickaxe 1","give ${nick || "Player"} wooden_pickaxe 1"]. The hub starts each step by itself as soon as the one before has finished (you are not asked again; a helper fixes a step that fails), so plan the WHOLE job now, up to 12 steps. Use "steps":[] when "command" alone does the job. Each step is one command line with the same syntax as "command"; you may use any command you know, not only the ones listed for this turn. When you only talk or keep your current job (command ""), leave "steps" out: your running plan goes on.`);
    } else {
      lines.push(`- When ${user || "the owner"} gives a job with several steps, keep going on your own: each time a command finishes, start the next step without waiting to be asked, and only report briefly. When the whole job is done, say so.`);
    }
    // v0.41: villager trading (stable rule)
    if (this.mc().tradeHand !== false) { const u = user || "the owner"; lines.push(`- Villager trading: \`trade <item> [n] [from <profession>]\` trades with a villager ${u} has already traded with (listed under "Villagers you may trade with"; never any other villager): buy n of <item> (an enchanted book by its enchantment: \`trade mending\`), or sell what it wants, e.g. \`trade emerald 10\` = sell sticks to the fletcher for 10 emeralds, \`trade stick\` = sell all your sticks. You walk there and pay from your pockets; missing payment (emeralds, books, sticks …) the hub takes out of the base chests first. Villagers do not give you ${u}'s discounts. A sold-out offer restocks when the villager works at its workstation. \`trade_stop\` stops.`); }
    // v0.40: standing orders (stable rule)
    if (this.ordersOn()) { const u = user || "the owner"; lines.push(`- Standing orders: in an answer to ${u}'s own words, a job ${u} gives you can carry "order" next to "command": "order":{"do":"get","item":"<block or item id>","count":N,"then":"report"|"ask"|"keep"}. Decide N and "then" from how ${u} put it AND from the situation - what ${u} said earlier, the shared goals, a build, trade or craft it is for, what the chests and pockets already hold. A number ("나무 20개", "2세트" = 2 x 64) -> that many, "report". ${u} needs a lot ("나무 많이 필요해", "잔뜩") -> a real amount for what it is for (usually 2-4 stacks of 64, less when the chests already hold some), "report" (you come back and tell ${u}). Plain "나무 캐(줘)" -> a fair amount (about 32-64, more when the situation clearly needs it), "ask" (you ask whether to get more). Only "계속 캐 / 내가 그만하라고 할 때까지 / keep chopping" -> "keep". Only when ${u} directly tells YOU to follow ("따라와", "follow me") -> "order":{"do":"follow"} until changed. For "잠깐 따라와", "같이 가자" or joining voluntarily, use the follow command without an order for temporary company; "자유시간 / 각자 할일 해" -> {"do":"free"}; "그만 / 됐어" or "no more" -> {"do":"none"}. The hub keeps the job going by itself until the count (never repeat it); a short thing in between (hand something over, come here a moment, look, a quick craft) does not end it - do it, the job goes on afterwards.`); }
    personal.push(...memLines);
    { const tale = this.engine.story?.context?.(); if (tale) personal.push(`- ${tale}`); }   // v0.98.0
    { const known = factLines(this.store.facts?.() || [], user || "the owner"); if (known) personal.push(`- ${known}`); }   // v0.100.0
    const live = [];
    if (this.playerLine && Date.now() - this.playerLine.at < 60_000 && soundsLikeFact(this.playerLine.text)) live.push(`- ${user || "The owner"}'s message may state a lasting rule of the game: check it against the "facts" rule.`);
    live.push(...this.abilities(user || "the owner", nick, me, { deaths: true, rules: false }));
    live.push(...this.orderLines(user || "the owner"));
    live.push(...this.giftLines(user || "the owner"));
    { const vl = this.villagerLine(user || "the owner"); if (vl) live.push(vl); }
    const goals = this.store.goals().filter((g) => !g.done);
    live.push(`- Shared goals of the group right now: ${goals.length ? goals.map((g, i) => `${i + 1}. ${g.text}`).join("; ") : "(none yet)"}`);
    const chests = this.storageLine(user || "the owner");
    if (chests) live.push(chests);
    const machines = this.machineLine(user || "the owner");
    if (machines) live.push(machines);
    { const ar = this.mc().blockHand !== false ? this.engine.area?.() : null; if (ar) live.push(`- Marked area (${user || "the owner"} marked it with !구역): from ${ar.box.slice(0, 3).join(" ")} to ${ar.box.slice(3).join(" ")} = ${ar.size} (blocks across x depth x high). Commands with \`area\` work inside it.`); }
    { const kept = (this.store.life().unbuilt || []).filter((r) => r.name === me?.name); if (kept.length && this.mc().allowBuild !== false) live.push(`- Your finished designs that wait for room: ${kept.map((r) => r.title).join(", ")}. On open ground: \`build_saved <name>\` (also \`at <x> <y> <z>\` or \`by <place>\`). Never design them again.`); }   // v0.160.0
    if (me) { const open = this.unfinished(me.name); if (open.length) live.push(`- Begun and not finished yet, yours: ${open.slice(0, 3).map((p) => bareName(p)).join(", ")}. \`finish_build <name>\` goes on with it (the hub gets the blocks); do that before you begin another build.`); }   // v0.171.0
    { const cr = this.creativeLine(); if (cr) live.push(cr); const nw = this.newWorldLine(); if (nw) live.push(nw); }   // v0.134.0
    if (me && independent(this.modeFor(me))) { const dl = this.decorLine(me.name); if (dl) live.push(dl); }   // v0.138.0
    // v0.49.0: waiting for the player's building spot; structures found on the way
    if (me?.name) { const sl = this.site?.promptLine(me.name); if (sl) live.push(sl); }
    { const st = this.engine.stateRaw; const fl = st && Number.isFinite(st.x) ? this.along?.findLines({ x: st.x, z: st.z, dim: st.dimension || "" }) : ""; if (fl) live.push(`- Structures found around (remembered): ${fl}.`); }
    { const pl = this.moments?.pingLine(); if (pl) live.push(pl); }   // v0.50.0
    { const ll = this.moments?.lingerLine?.(me?.name); if (ll) live.push(ll); }   // v0.163.0
    { const cl = this.moments?.contestLine(); if (cl) live.push(cl); }   // v0.50.1
    { const ql = this.questLine(user || "the owner"); if (ql) live.push(ql); }   // v0.59.0
    // v0.59.3: what the player is busy with (so a fond companion can take it over, a rival can make it a race)
    if (!me || independent(this.modeFor(me))) { const pa = this.moments?.playerActivity(user || "the owner"); if (pa) live.push(pa); }
    // v0.31: the base's chests (remembered)
    if (this.mc().baseChests !== false) { const st = this.engine.stateRaw; const line = chestPromptLine(this.store.life().chests, st ? { x: st.x, z: st.z } : null); if (line) live.push(line); const rule = chestRuleLine(this.store.life().chests); if (rule) live.push(rule); }
    if (!opts.group) {
      const plan = me ? this.steps.get(me.name.toLowerCase()) : null;
      if (plan?.list.length) live.push(`- Your planned next steps (the hub runs them after the current command): ${plan.list.join(" -> ")}. A new "command" from you replaces this plan; give new "steps" with it.`);
      if (this.engine.modHunger?.()===false) live.push(NO_HUNGER);
      if (me) live.push(...lifeLines(this.store.life(), me.name, this.posOf(me.name), this.modeFor(me), user || "the owner"));
      if (me) live.push(this.houseStatus(me.name));
      if (me && independent(this.modeFor(me))) { live.push(this.moments.social.line(me)); const peers = this.moments.peerLine(me.name); if (peers) live.push(peers); }
      if (me && independent(this.modeFor(me))) {
        // v0.36.4: personal projects kept stalling (the companions follow the player most of the time)
        const home = this.roomOf(me.name,this.bodyOf(me.name)) || this.homeOf(me.name);
        const own = this.ownChestsOf(me.name).filter(c=>!home || ((!home.dim || !c.dim || c.dim===home.dim) && Math.abs(c.y-home.y)<=8 && Math.hypot(c.x-home.x,c.z-home.z)<=Math.max(16,home.r||0)));
        const tips = [];
        if (this.mc().grabHand !== false && !this.roams(me.name)) tips.push(`while you follow ${user || "the owner"}, gather what your project needs on the way (\`follow_grab logs stone\` …) instead of only following`);
        tips.push(own.length ? `keep its materials in your own chest at (${own.map((c) => `${c.x} ${c.y} ${c.z}`).join("), (")})` : home ? `you may keep a chest of your own in "${home.name}" (${home.x} ${home.y} ${home.z}${home.protect ? ", the base" : ", your house"}): stand there and \`claim_chest\` (it takes the free chest next to you or puts down one you carry)` : `once your house stands or the player has a base, you can keep a chest of your own there`);
        if (this.mc().allowBuild !== false) {
          const room=this.roomOf(me.name,this.bodyOf(me.name)), info=this.rooms?.get(me.name.toLowerCase());
          if (room && this.mc().roomSetup!==false && info?.place===room.name && info.emptyPots) tips.push('Your room has an empty flower pot. Bring a small flower like a poppy or dandelion when you find one and use furnish.');
          if (room && this.mc().roomSetup!==false) tips.push(`use your home at ${room.x} ${room.z} for crafting, smelting, storage and rest. ${info?.place===room.name ? "Inside: "+(info.found.join(", ")||"empty")+". Missing: "+(info.missing.join(", ")||"nothing essential") : "Check what is inside"}. Get a missing item, then use furnish. Add your own decor`);
          else if (!room && !this.knownHouses(me.name).length) {
            const used=(this.store.life().places || []).map(p=>p.name?.split("'s ")[1]);
            const options=HOUSE_TYPES.filter(x=>!used.includes(x)), pool=options.length ? options : HOUSE_TYPES;
            const seed=Array.from(me.name).reduce((n,s)=>n+s.codePointAt(0),0);
            tips.push(`for your own home consider build ${pool[seed%pool.length]} or another style matching your character. Vary it from your neighbors`);
          }
        }
        tips.push(`a build that waits for blocks gets them out of a chest by itself`);
        live.push(`- Moving your project on: ${tips.join("; ")}.`);
      }
      if (me) live.push(...this.memoryLines(me.name, opts.query || "", this.posOf(me.name), archive));
      if (me && this.mc().idleQuirks !== false) live.push(`- Your vibe right now: ${this.vibeText(me.name)}.`);
      if (me && this.xpText(me.name)) live.push(`- Your experience: ${this.xpText(me.name)}.`);
      if (me && this.grabText(me.name)) live.push(`- While you follow, you also pick up: ${this.grabText(me.name)} (follow_grab; \`follow_grab off\` or any other job stops it).`);
      { const g = me ? this.gearText(this.bodyOf(me.name)) : ""; if (g) live.push(`- Your gear${g.replace(/^;/, ":")}.`); }
      // v0.37.1: how a long walk is going (11-28 21:47-22:00 Alex stood at a coast and said "halfway there":
      // it only knew it was "busy with goto")
      { const gs = me ? this.gotoSeen?.get(me.name.toLowerCase()) : null;
        if (gs && /^goto\b/i.test(String(this.jobs.get(me.name.toLowerCase()) || ""))) { const st = Math.round((Date.now() - gs.at) / 60000); live.push(`- Your walk (\`${gs.job}\`): ${gs.best} blocks left${st >= 2 ? `, and you have NOT got any closer for ${st} minutes (stuck - say so honestly)` : ""}.`); } }
      { const rl = me ? this.resourceLine(me) : ""; if (rl) live.push(rl); }
      const body = this.engine.senseOf(me?.name);
      if (body) live.push(`- Your body right now (measured by the game a moment ago; trust this over guesses - e.g. whether you are underground): ${body}`);
      const mates = this.mates(me?.name);
      if (mates.length) live.push("- The other companions right now:", ...mates.map((t) => `    ${t}`));
    }
    const shared = this.engine.watch?.context();
    if (shared) live.push("- " + shared + " Trust your own measured state for position, possessions and tasks.");
    const now = this.engine.gameState && Date.now() - this.engine.gameState.at < 60_000 ? this.engine.gameState.text : "";
    if (now) live.push(`- ${user || "Your owner"}'s situation right now: ${now}`);
    const recentN = Math.max(4, Math.min(100, Number(this.mc().recentLines) || 16));
    const recentMs = Math.max(1, Math.min(180, Number(this.mc().recentMinutes) || 15)) * 60_000;
    // v0.37: routine body notes (waiting below / following again, out of the water, fence footing, summons, pockets
    // tidied) are not part of the talk: 11-28 20:42-20:44 twenty "out of the water" notes filled all 16 lines
    const rc = this.mc().sessionRecap !== false ? this.engine.session?.recap : null;
    const through = rc?.text?.trim() ? Number(rc.upTo) || 0 : 0;
    const talk = this.sessionTalk().filter((e) => Date.now() - e.t < recentMs && (!through || e.n == null || e.n > through)).slice(-recentN);
    if (rc?.text) {
      const notes = distinctNotes(String(rc.text).split("\n"),[...worldNotes.split("\n"),...talk.map(e=>e.text)]);
      if (notes.length) live.push("- Earlier in this session (notes of what was said and done before the conversation below, oldest first):",
        ...notes.map(l=>`    ${l.trim().replace(/^[-*•]\s*/, "- ")}`));
    }
    try { this.maybeRecap(); } catch {}
    if (talk.length) live.push("- Recent group conversation, oldest first (friends on voice chat who have no body in the game are part of the group too; you hear them; lines in [brackets] are what the hub saw happen):", ...talk.map((e) => e.kind === "event" ? `    [${String(e.text).slice(0, 160)}]` : `    ${e.kind === "user" ? user || "Owner" : e.who}: ${e.text}`));
    if (this.mc().personTalk !== false) {
      const cast = opts.group ? actors : me ? [this.store.characters?.find((c) => c.name === me.name) || me] : [];
      live.push(realClock(user || "the player", cast));
      live.push(...String(this.engine.late?.lines?.() || "").split("\n").filter(Boolean).map((l) => "- " + l));   // v0.141.0
      const skip = [user, nick, ...this.embodied().flatMap((c) => namesOf(c))];
      const worn = cast.map((c) => [c.name, wornOut(talk.filter((e) => e.kind === "line" && e.who === c.name).map((e) => e.text), skip)]).filter(([, t]) => t);
      if (worn.length) live.push(`- Worn out lately, say it differently or leave it out: ${worn.map(([n, t]) => `${n} ${t}`).join("; ")}.`);
    }
    live.push(CHAT_CONTEXT);
    if (opts.stop) live.push(`- IMPORTANT: you have now worked ${opts.stop} steps in a row on your own. Stop here: use the command "stop" and tell ${user || "the owner"} briefly what you finished and what is still left, then wait for them.`);
    const hints = this.itemHints(opts.query || "", me);
    if (hints) live.push(hints);
    { const sh = this.sortHint(opts.query || "", user); if (sh) live.push(sh); }
    if (wi.triggered) live.push(`- World info that matters right now: ${wi.triggered.replace(/\{\{user\}\}/gi, user || "the player").slice(0, 2000)}`);
    const common = lines.join("\n"), specific = personal.join("\n");
    return { common, specific, stable: [common, specific].filter(Boolean).join("\n"), live: live.join("\n") };
  }

  /** v0.23: the chests near the player and what is in them (from the game script), so nobody guesses coordinates. */
  storageLine(user) {
    const st = this.engine.stateRaw;
    if (!st || !Array.isArray(st.storage) || !st.storage.length || Date.now() - (st.at || 0) > 60_000) return "";
    const rows = st.storage.slice(0, 6).map((c) => {
      const items = Object.entries(c.items || {}).map(([k, n]) => `${k} ${n}`).join(", ");
      return `(${c.x} ${c.y} ${c.z}) ${items || "empty"}${Number.isFinite(c.free) ? ` · ${c.free} free slots` : ""}`;
    });
    return `- Chests near ${user} right now and what is in them: ${rows.join("; ")}.${this.mc().chestHand !== false ? " \`take <item> <n>\` gets something out (the hub picks the chest that has it), \`store\` puts your things away." : ""}`;
  }

  /** What the hub can do for the companions (teleport, hand-over, armor), plus recent deaths. */
  abilities(user, nick, me, opts = {}) {
    const mc = this.mc(), out = [];
    const rules = opts.rules !== false, deaths = opts.deaths !== false;
    if (!rules) return deaths ? this.deathLines(user) : out;
    const mates = this.embodied().map((c) => c.name);
    out.push("- The request's validCommands list is only a short selection picked by keywords: `follow`, `come`, `goto` and every hub command in these rules always work, even when validCommands does not list them. When asked to follow, use `follow <name>`, never `stop`.");
    if (mc.allowTeleport !== false) out.push(`- Teleporting is possible here (the hub does it): \`tp_to <name>\` = YOU jump right next to <name>; \`tp_bring <name>\` = <name> is brought right next to YOU. <name> is ${user} or another companion (roster: ${mates.join(", ") || "-"}; exclude yourself). Use it when ${user} asks for it ("tp to me", "bring me to you", "텔포", "순간이동") or agrees to your offer, or to get back to a friend who is stuck or far away; not as a habit instead of walking.`);
    if (mc.pocketGive !== false) out.push(`- Handing items over: \`give <name> <item> <count>\` (several items: \`give ${nick || user} iron_ingot 3 coal 5\`) puts them straight into <name>'s inventory; if you are more than ${Number(mc.giveRange) || 6} blocks away you walk over first. Nothing is thrown on the ground. Works for ${user} and for the other companions: when someone says they need something you carry (or obviously lacks it), you may give it. \`<item>\` may be \`all\` (everything you carry).`);
    if (mc.pocketTidy !== false) out.push(`- Throwing things away: when your pockets are cluttered, you decide yourself what you do not need: \`toss <item> [n]\` (several: \`toss gravel 40 rotten_flesh\`; \`toss junk\` = the usual rubbish). It lands on the ground a few blocks off, where nobody stands, and is gone after 5 minutes. Gifts, tools, armor, food, valuables and what your job needs are kept. Useful things go into a chest or to a friend instead. Do it now and then, not as a habit, and without announcing it.`);
    if (mc.farmHand !== false) out.push(`- Farming (the hub does it, around ${"you"} or a marked area): \`harvest\` ripe crops (${this.engine.packProfile?.()?.id === "sunlit" ? "reset to sprouts without consuming seeds" : "replanted from their own seeds"}) and melons / pumpkins; \`plant [seed <kind>]\` seeds you carry on empty farmland (in season only); \`water\` dry farmland (needs a watering can in your pockets); \`pick_fruit\` ripe fruit off fruit trees; \`harvest_cane\` sugar cane / bamboo / cactus, the bottom block left so it grows back; \`place_sprinklers\` sprinklers you carry at their spacing over the farmland (iron 3x3, gold 5x5, diamond 7x7, netherite 9x9); \`farm all\` = harvest + plant + water + fruit + cane. Add \`area\` (!구역) or \`around N\` (default 12). Farmland is never broken, tilled or replaced - never use setup_farm, never dig there.${this.engine.packProfile?.()?.id === "sunlit" && mc.botSkills !== false ? " Skill books (society:…) you are handed are read by you (used up); the ones that work for you are listed with your gear." : ""}`);
    if (mc.backpacks !== false) out.push(`- Backpack: a backpack you carry is put on your back by the hub (it takes the chestplate's place). What is in it is listed with your gear ("backpack on its back …") - the game's inventory list does not show it. Gifts, shipping, chests, block work and coins take from it by themselves, and full pockets go into it by themselves. For your own crafting / smelting / placing / eating the things must be in your pockets: \`unpack <item> [n]\` takes them out first (e.g. \`unpack iron_ingot 3; get iron_pickaxe 1\`); \`pack <item> [n]\` / \`pack all\` puts things in.`);
    if (mc.autoEquip !== false) out.push(`- Armor you carry is put on by the hub automatically (no command needed). \`equip <item>\` is only for holding a different weapon or tool.${mc.giveWorn !== false ? " What you wear can be handed over with `give` too (it is taken off you)." : ""}`);
    if (this.hubHealth()) out.push(`- Health: you heal slowly by yourself while nothing hurts you${mc.companionAutoEat !== false ? `, and you eat food you carry by yourself when your health is low. \`eat_food\` makes you eat now and heals you (your hunger bar always shows full; that does not matter)` : ""}. Low on health and no food: stay back and ask for food.`);
    // v0.36: what the game script does by itself (so they do not ask for torches or forget the player's food)
    { const care = [];
      if (mc.autoTorch !== false) care.push(`when ${user} stands in the dark underground, a helper or friend with spare supplies puts one of its torches on the floor next to ${user} (torches are made from your coal / charcoal + sticks when you have none), and a companion working alone in the dark lights its own spot`);
      if (mc.feedPlayer !== false) care.push(`when ${user} is hungry and carries no food, helpers respond first, friends share spare food, and independent free spirits save theirs unless it is an emergency`);
      if (mc.grabAlong === true && this.engine.packProfile?.()?.id !== "sunlit") care.push(`while you follow ${user}, an exposed ore you pass within a few blocks (coal … diamond, quartz, debris) is mined for you and you keep following`);
      if (mc.supplyTorch !== false) care.push(`when ${user} runs out of torches underground, a helper or friend with 8+ shares half`);
      if (mc.fullFix !== false && mc.pocketTidy !== false) care.push(`when your pockets are full and nothing in them is junk, your things go into a chest close by (yours, a base chest or the one right by ${user}) or into a chest made from 8 of your planks and put down next to you - do not try to craft a chest with full pockets`);
      if (mc.lavaGuard !== false) care.push(`near lava (and anywhere in the nether) you are stopped at lava edges, blocks that hold lava back are not mined and your path-finder makes no jumps over gaps - so an ore right next to lava may be left alone; say so instead of insisting`);
      if (mc.gotoUnstick !== false && mc.allowTeleport !== false) care.push(`a long walk (\`goto\`) that has been stuck for minutes is finished by a jump to where you were going`);
      if (care.length) out.push(`- The hub does these for you without a command: ${care.join("; ")}. Do not ask ${user} for torches while you carry coal and sticks; you may mention what you did when it fits.`); }
    out.push(`- When you say you are coming / heading back, also send the command that moves you (usually \`follow ${nick || user}\`). Never announce an action without the command for it.`);
    if (mc.smeltGo !== false) out.push(`- Smelting does not keep you by the furnace: a \`smelt <item> <n>\` with nothing after it that needs the result is loaded into a free furnace for you (with fuel you carry) and you are free at once - do something else meanwhile. You get a note when it is ready; the result goes into your pockets when you pass by, or send \`smelt_collect\` to walk back for it. When the next step needs the result (\`smelt raw_iron 3; get iron_pickaxe\`), you wait for it as before.`);
    out.push(mc.shareFurnace !== false
      ? `- Furnaces are shared: when the nearest furnace only holds fuel or the same item you smelt, the hub hands its contents to you so you can load everything together (the count is raised for you).${mc.placeFurnace !== false ? " If no furnace near you is free and you carry one, the hub puts yours down next to you before smelting." : ""} If \`smelt\` still fails because the furnace holds a different item, do not wait in line: make your own (\`get furnace 1\`) or do something else and smelt later. \`smelt\` takes what goes IN (\`smelt raw_iron 3\`, not iron_ingot); \`get\` only crafts, so ingots come from \`smelt\`, and a craft that needs ingots you do not have yet starts with \`smelt raw_iron <n>;\`.`
      : `- If \`smelt\` fails because the furnace is in use, do not wait in line: make your own (\`get furnace 1\`) or do something else and smelt later.`);
    if (deaths) out.push(...this.deathLines(user));
    return out;
  }
  deathLines(user) {
    const out = [];
    const deaths = (this.engine.deathNotes || []).filter((d) => Date.now() - d.at < 600_000);
    for (const d of deaths) out.push(`- ${d.player ? user : d.who} died ${Math.max(1, Math.round((Date.now() - d.at) / 60_000))} min ago at x=${d.x} y=${d.y} z=${d.z}${d.cause ? ` (${d.cause})` : ""}.${d.fetcher ? ` ${d.fetcher} went to pick up the dropped items.` : " The items there vanish 5 minutes after death."}`);
    return out;
  }

  /** Scenes this companion remembers that fit the moment (words of this turn, where it stands, recent first). */
  /** Lines of talk and what the hub saw happen in this session (no routine body notes). */
  sessionTalk() {
    return (this.engine.session?.entries || []).filter((e) => e.kind === "line" || e.kind === "user" || (e.kind === "event" && (e.type === "note" || e.type === "advancement") && e.text && !/^(명령: |보호 구역 준비|base chests|목표 완료|새 목표|목표 )/.test(e.text) && !ROUTINE_NOTE_RE.test(e.text)));
  }
  /**
   * v0.60.0: the session's running notes. The prompt shows only the last recentLines of talk from the last recentMinutes (15);
   * what falls out of that is merged into a few notes by the worker model (in the background, one call per
   * sessionRecapEvery lines, or when older lines have waited 5 minutes) and shown above the recent lines.
   */
  maybeRecap() {
    const mc = this.mc(), s = this.engine.session;
    if (mc.sessionRecap === false || !s || this.recapBusy || Date.now() - (this.recapAt || 0) < 60_000) return false;
    const rc = s.recap || { text: "", upTo: 0, at: 0 };
    const keep = Math.max(4, Math.min(100, Number(mc.recentLines) || 16));
    const winMs = Math.max(1, Math.min(180, Number(mc.recentMinutes) || 15)) * 60_000;
    const talk = this.sessionTalk().filter((e) => e.n > rc.upTo);
    const shown = new Set(talk.filter((e) => Date.now() - e.t < winMs).slice(-keep).map((e) => e.n));
    const old = talk.filter((e) => !shown.has(e.n));
    if (!notesDue(old, rc, s.startedAt, Math.max(10, Number(mc.sessionRecapEvery) || 30))) return false;
    noteSession(this.engine, this, { batch: old.slice(0, 120), about: `the player ${this.store.config.userName || "the player"} and the companions ${this.embodied().map((c) => c.name).join(", ")}`,
      moments: mc.liveMoments !== false && Boolean(s.id) && Boolean(this.store.ownsSession?.(s)) });   // v0.91.0
    return true;
  }
  sceneContext(opts, archive=this.store.memory()) {
    const notes = [this.store.worldMemory?.(), this.mc().sessionRecap !== false && this.engine.session?.recap?.text]
      .filter(Boolean).flatMap(s=>String(s).split("\n"));
    // v0.91.0: what came to mind a while ago rests, and the memory page can show what was picked
    const who = opts.who || opts.audience || [], world = this.store.config.world, log = this.engine.recalled;
    const found = promptScenes(archive,{...opts, covered:[...notes,...(archive.core?.promises || [])], names: this.engine.peopleNames?.(), rest: log ? (s) => log.resting(world, who, s) : null});
    log?.note(world, who, opts.query, found);
    return found;
  }
  memoryLines(name, query, pos, archive) {
    const k = Number(this.store.config.director.recallScenes ?? 4);
    if (!k) return [];
    const project = this.store.life().projects[String(name).toLowerCase()]?.text || "";
    const found = this.sceneContext({query, project, pos, who:name, k},archive);
    const outside = this.engine.outsideFit?.(query, [name]) || [];
    return [...(found.length ? [`- Things you remember that may matter now:`, ...found.map((s) => `    ${sceneLine(s)}`)] : []),
      ...(outside.length ? [`- ${PIECES(this.store.config.userName)}`, ...outside.map((s) => `    ${pieceLine(s)}`)] : [])];
  }

  /** Short status lines of the other companions (for a companion deciding alone). */
  mates(exceptName) {
    const skip = String(exceptName || "").toLowerCase();
    return this.embodied().filter((c) => c.name.toLowerCase() !== skip).map((c) => {
      if (this.isDismissed(c.name)) return `${c.name}: sent away by the player (not in the world until summoned again)`;
      const st = this.status.get(c.name.toLowerCase());
      const body = this.engine.senseOf(c.name).split(";")[0];
      const text = st && Date.now() - st.at < 600_000 ? st.text.replace(/; inventory: .*/, "") : "";
      return text || body ? `${c.name}: ${[text, body].filter(Boolean).join("; ")}` : "";
    }).filter(Boolean);
  }

  /**
   * Copy of the mod's messages with the hub rules added (and a pending screenshot attached once).
   * Cache layout (default): the mod ends its system prompt with the commands picked for THIS turn, which changes every
   * call. That list, the hub's changing notes and `opts.extra` move into the last user message, so the system prompt
   * and the older history stay byte-identical and the provider can reuse them (cached input is much cheaper).
   */
  /**
   * v0.42.2: the cached part (system prompt) of a companion's requests should stay byte-identical. When it changes, the
   * hub log says where (the mod's own part / the hub's rules / the group part), so whatever breaks the cache can be found.
   * Only a position, never the text (it holds the character sheets).
   */
  prefixWatch(me, text, modLen, hubEnd, group = false, modStart = 0) {
    if (this.mc().cacheWatch === false) return;
    const name = String(me?.name || "?") + (group ? " (group call)" : ""), key = name.toLowerCase();
    this.lastSys ||= new Map();
    const prev = this.lastSys.get(key);
    this.lastSys.set(key, text);
    if (!prev || prev === text) return;
    let i = 0;
    const n = Math.min(prev.length, text.length);
    while (i < n && prev.charCodeAt(i) === text.charCodeAt(i)) i++;
    const where = i < modStart ? "shared hub rules" : i < modStart + modLen ? "the mod's own part" : i < hubEnd ? "the hub's rules" : "the group part";
    this.prefixChanges ||= new Map();
    const pc = this.prefixChanges.get(key) || { n: 0, at: 0 };
    pc.n++;
    this.prefixChanges.set(key, pc);
    if (Date.now() - pc.at < 60_000) return;
    pc.at = Date.now();
    this.engine.log("hub", `cache: ${name}'s system prompt changed at char ${i} of ${text.length} (${Math.round((i / Math.max(1, text.length)) * 100)} %, in ${where}; ${pc.n} change(s) so far)`);
  }
  prepare(messages, me, opts = {}) {
    const out = messages.map((m) => ({ ...m }));
    // v0.36.3: the mod's own command help (~23k characters ≈ 6k tokens on every call: whenToUse / examples / keywords of
    // 23 commands) is cut down to the command names; the hub's command list in the rules says how to use them.
    if (this.mc().compactCommands !== false) {
      const lu = [...out].reverse().find((m) => m.role === "user" && typeof m.content === "string");
      if (lu) lu.content = compactValidJson(lu.content);
    }
    const sys = out.find((m) => m.role === "system");
    const lastText = [...messages].reverse().find((m) => m.role === "user" && typeof m.content === "string")?.content || "";
    const parts = this.addendumParts(me, { ...opts, query: opts.query ?? (fieldOf(lastText, "userMessage") || lastText.slice(0, 300)) });
    const extra = opts.extra || "";
    const last = [...out].reverse().find((m) => m.role === "user" && typeof m.content === "string");
    if (sys && typeof sys.content === "string") {
      if (this.mc().cacheLayout !== false && last && last !== sys) {
        const cut = sys.content.search(/\n[ \t]*Valid Commands \(/);
        let valid = cut >= 0 ? sys.content.slice(cut).trim() : "";
        if (valid.length > 1500 && this.mc().compactCommands !== false) valid = compactCommandText(valid, "Valid Commands");
        // Native instructions start naming the individual after ~550 characters. Put the
        // invariant rules first even when alternating speakers, group calls and workers.
        const modPart = (cut >= 0 ? sys.content.slice(0, cut) : sys.content).trimEnd();
        const common = parts.common || "";
        const base = [common, modPart, parts.specific ?? parts.stable].filter(Boolean).join("\n\n");
        sys.content = base + (opts.fixed ? "\n" + opts.fixed : "");
        this.prefixWatch(me, sys.content, modPart.length, base.length, Boolean(opts.fixed), common ? common.length + 2 : 0);
        const turn = [valid, parts.live ? `Changing information from the companion hub (for this turn):\n${parts.live}` : "", extra].filter(Boolean).join("\n\n");
        if (turn) last.content += `\n\n----- For this turn -----\n${turn}`;
      } else sys.content += "\n" + parts.stable + (parts.live ? "\n" + parts.live : "") + (opts.fixed ? "\n" + opts.fixed : "") + (extra ? "\n" + extra : "");
    }
    let img = this.engine.modImage;
    // v0.58.0: the player talks about the picture they shared a little while ago ("보여?", "나무에 얼굴 있잖아") -> again
    const ps = this.engine.playerShot, pl = this.playerLine;
    if (!(img && Date.now() - img.at < 180_000) && ps && Date.now() - ps.at < 180_000 && (ps.sent || 0) < 4 && pl && Date.now() - pl.at < 60_000 && pl.at > ps.at && SHOT_REF_RE.test(String(pl.text || ""))) img = { at: Date.now(), url: ps.url, zoom: ps.zoom, by: "player", again: true };
    if (img && Date.now() - img.at < 180_000) {
      const lastUser = [...out].reverse().find((m) => m.role === "user" && typeof m.content === "string");
      if (lastUser) {
        const user = this.store.config.userName || "The owner";
        const zoom = img.zoom && this.mc().shotZoom !== false;
        const what = img.by === "auto" ? `(A look at ${user}'s screen right now, taken by the hub - ${user} did not send it or ask about it; use it only as background.)`
          : `(${img.again ? `The screenshot ${user} shared ${Math.round((Date.now() - (ps?.at || Date.now())) / 1000)} s ago, attached again because they are talking about it` : img.by === "hub" ? `${user} asked you to look: a picture of their screen, taken just now` : `${user} just shared a screenshot of what they see in the game`}: ${zoom ? "picture 1 = the whole view, picture 2 = a close-up of the middle around the crosshair (where they look)" : "it is attached"}. It is THEIR screen and they see it better than this small picture shows: when they point at something you cannot make out (small, dark, far), say you can't quite see it and ask, or go with what they say - never tell them they are imagining it. React to what is actually there.)`;
        lastUser.content = [{ type: "text", text: lastUser.content + "\n" + what }, { type: "image_url", image_url: { url: img.url } }, ...(zoom && img.by !== "auto" ? [{ type: "image_url", image_url: { url: img.zoom } }] : [])];
        if (img === this.engine.modImage) this.engine.modImage = null;
        if (img.by === "player" && ps) ps.sent = (ps.sent || 0) + 1;
      }
    }
    return out;
  }

  /**
   * v0.32: the player handed a companion something (threw it and it was picked up, or put it in): the player's pockets
   * lost what a companion near them gained, with no hub hand-over in between. 2026-11-27 00:15 Noor "just checked
   * my pockets and I already have eight diamonds" - Ari: "내가 넣어준거야 바보!".
   */
  giftWatch(prev, cur) {
    if (this.mc().giftNotice === false || !prev || !cur || !Number.isFinite(cur.x)) return [];
    const now = Date.now();
    const a = shortInv(prev.inventory), b = shortInv(cur.inventory);
    this.lost = (this.lost || []).filter((l) => now - l.at < 15_000 && l.n > 0);
    for (const [k, n] of Object.entries(a)) { const d = n - (b[k] || 0); if (d > 0 && !PLAIN_BLOCKS.has(k)) this.lost.push({ k, n: d, at: now }); }
    if (!this.lost.length) return [];
    const lc = (v) => String(v || "").toLowerCase();
    const handOp = (name) => (this.engine.modOps || []).some((o) => now - Number(o.id) < 20_000 && ["give", "borrow", "take", "store", "fetch"].includes(o.op) && [o.name, o.from, o.to].some((v) => lc(v) === lc(name)));
    const jobs = this.jobItems?.({ noGifts: true }) || {};
    const out = [];
    for (const c of cur.companions || []) {
      const was = (prev.companions || []).find((x) => lc(x.name) === lc(c.name));
      if (!was || !c.inv || !was.inv || !Number.isFinite(c.x)) continue;
      if ((c.dim && cur.dimension && c.dim !== cur.dimension) || dist3(c, cur) > 10 || handOp(c.name)) continue;
      const mine = new Set((jobs[lc(c.name)] || []).map(lc));
      const got = {};
      for (const [k0, n] of Object.entries(c.inv)) {
        const k = String(k0).replace(/^minecraft:/, "");
        let d = Number(n) - (Number(was.inv[k0] ?? was.inv[k]) || 0);
        if (d <= 0 || mine.has(k)) continue;
        for (const l of this.lost) {
          if (l.k !== k || l.n <= 0 || d <= 0) continue;
          const m = Math.min(d, l.n); l.n -= m; d -= m; got[k] = (got[k] || 0) + m;
        }
      }
      const items = this.giftNew(c.name, got, "pockets");
      if (!Object.keys(items).length) continue;
      out.push({ name: c.name, items });
      this.giftGot(c, items, cur);
    }
    return out;
  }
  /**
   * v0.109.0: the game script follows what the player throws (kind "gift"), the pockets are compared as before (things put
   * in by hand, older scripts). Both can see the same gift: what the other one already told is not told again.
   */
  giftNew(name, got, via) {
    const now = Date.now(), me = String(name).toLowerCase(), out = {};
    this.giftSeen = (this.giftSeen || []).filter((g) => now - g.at < 20_000);
    for (const [k, n0] of Object.entries(got)) {
      let n = n0;
      for (const g of this.giftSeen) if (g.me === me && g.k === k && g.via !== via && g.n > 0 && n > 0) { const m = Math.min(n, g.n); g.n -= m; n -= m; }
      if (n > 0) { out[k] = n; this.giftSeen.push({ me, k, n, via, at: now }); }
    }
    return out;
  }
  giftEvent(ev) {
    if (this.mc().giftNotice === false) return;
    const c = this.embodied().find((x) => x.name.toLowerCase() === String(ev.name || "").toLowerCase());
    const k = String(ev.item || "").replace(/^minecraft:/, ""), n = Number(ev.n) || 0;
    if (!c || !k || n <= 0 || PLAIN_BLOCKS.has(k)) return;
    const items = this.giftNew(c.name, { [k]: n }, "script");
    if (!Object.keys(items).length) return;
    // several things thrown one after the other are one gift
    const me = c.name.toLowerCase(), wait = (this.giftWait ||= new Map());
    const w = wait.get(me) || { items: {} };
    for (const [i, m] of Object.entries(items)) w.items[i] = (w.items[i] || 0) + m;
    clearTimeout(w.timer);
    w.timer = setTimeout(() => {
      wait.delete(me);
      try { this.giftGot(c, w.items, this.engine.stateRaw || {}); } catch (e) { this.engine.log("hub", `gift: ${e.message}`); }
    }, 1500);
    w.timer.unref?.();
    wait.set(me, w);
  }
  giftGot(c, got, cur) {
    const nick = this.engine.gameStatus?.playerName || this.mc().playerName || this.store.config.userName || "the player";
    const list = Object.entries(got).map(([k, n]) => `${k} x${n}`).join(", ");
    const meant = this.giftMeant(c.name, cur);
    if (meant) {
      this.engine.add({ kind: "event", type: "note", text: `${nick} → ${c.name}: ${list} (건네줌 · ${meant} 몫이라 넘겨줌)` });
      this.engine.log("hub", `${nick} handed ${c.name} ${list}, meant for ${meant} -> passed on`);
      this.engine.pushOp({ op: "give", from: c.name, to: meant, items: Object.entries(got).map(([k, n]) => [k, n]) });
      this.engine.pushOp({ op: "info", name: c.name, text: `[hub] You picked up ${list} that ${nick} threw for ${meant}; the hub is passing it on to ${meant} for you (no command needed).` });
      this.engine.pushOp({ op: "info", name: meant, text: `[hub] ${nick} threw you ${list}; ${c.name} picked it up first and is passing it on to you now.` });
      return;
    }
    this.engine.add({ kind: "event", type: "note", text: `${nick} → ${c.name}: ${list} (건네줌)` });
    this.engine.log("hub", `${nick} handed ${c.name} ${list} (seen in the pockets)`);
    const text = `[hub] (gift) ${nick} just handed you ${list} - it is in your pockets now (a gift from ${nick}, not something you found).${this.pieceGift(c.name, got)}`;
    (this.giftTold ||= new Map()).set(c.name.toLowerCase(), { at: Date.now(), list, text });
    this.engine.pushOp({ op: "info", name: c.name, text });
    // v0.58.0 (12-11 18:28 the chocolate hat the player had just given was sold with ship_all): gifts are kept
    try { const g = this.gifts ||= new Map(); const m = g.get(c.name.toLowerCase()) || new Map(); for (const k of Object.keys(got)) m.set(String(k).replace(/^minecraft:/, ""), Date.now()); g.set(c.name.toLowerCase(), m); } catch {}
    try { this.woodGift(c.name, got); } catch (e) { this.engine.log("hub", `${c.name}: wood gift check failed: ${e.message}`); }
  }
  /** v0.36.4: the companion's finished home (a place it owns whose building was completed), or null. */
  roomOf(name,body) {
    const me = String(name).toLowerCase();
    return (this.store.life().places || []).filter(p => p.built && p.house && p.house.door &&
      p.dim && p.dim === body?.dim && String(p.owner).toLowerCase() === me && houseBox(p) &&
      [p.house.w,p.house.d].every(n => n>=5 && n<=13))
      .sort((a,b) => Math.hypot(a.x-body.x,a.z-body.z)-Math.hypot(b.x-body.x,b.z-body.z))[0];
  }
  homeStorage() {
    const mc=this.mc();
    return mc.roomSetup!==false && mc.chestHand!==false && mc.baseChests!==false && mc.sortMakeChests!==false;
  }
  sendRoom(name,pl,visit,rest) {
    const b=roomBox(pl), key=String(name).toLowerCase();
    this.roomSent ||= new Map();
    const id=this.engine.pushOp({op:"furnish",name,owner:pl.owner,place:pl.name,dim:pl.dim,visit,rest,homeStorage:this.homeStorage(),
      box:[b.x0,b.y0,b.z0,b.x1,b.y1,b.z1],door:Array.isArray(pl.house?.door) ? pl.house.door : 0});
    if (id) this.roomSent.set(key,{at:Date.now(),id,visit,rest,box:b});
    return id;
  }
  /** v0.160.0: puts n of a piece of furniture into the pockets of a companion in a creative world. false = not possible (old game script). */
  giveFree(name, item, n = 1, quiet = false) {
    if (!this.creative() || !this.engine.siteReady?.()) {
      if (this.creative() && !this.freeTold && this.engine.siteReady) { this.freeTold = true; this.engine.systemChat?.("§e[허브] 가구를 재료 없이 받으려면 허브의 게임 연결에서 스크립트를 업데이트하고 게임을 다시 켜 주세요§r"); }
      return false;
    }
    const id = this.engine.pushOp({ op: "makeItem", name, item, n, free: true, take: [], put: [[item, n]] });
    if (id && quiet) (this.freeOps ||= new Set()).add(Number(id));
    if (id) this.engine.log("hub", `${name}: ${n} ${item} for free (creative world)`);
    return !!id;
  }
  /** v0.160.0: a creative world: what the room still lacks is handed out and set down in the same visit (every 3 minutes at most). */
  roomFree(ev, pl, sent) {
    const key = String(ev.name).toLowerCase();
    if (ev.state !== "inside" || !this.creative() || this.mc().allowBuild === false || !this.engine.siteReady?.() || Object.keys(ev.skipped || {}).length) return false;
    if (Date.now() - ((this.roomFreeAt ||= new Map()).get(key) || 0) < 3 * 60_000) return false;
    const inv = this.bodyOf(ev.name)?.inv || {}, found = ev.found || [], carries = (k) => Object.keys(inv).some((i) => inv[i] > 0 && furnitureKind(i) === k);
    const lack = [...(ev.missing || []), ...["lantern", "bookshelf", "flower_pot"].filter((k) => !found.includes(k))].filter((k) => !carries(k)).slice(0, 3);
    if (ev.emptyPots>0 && !hasPotFlower(inv) && lack.length<3) lack.push("poppy");
    if (!lack.length) return false;
    this.roomFreeAt.set(key, Date.now());
    const got = lack.filter((k) => this.giveFree(ev.name, k === "bed" ? "white_bed" : k, 1, true));
    if (got.length) this.sendRoom(ev.name, pl, true, !!sent?.rest);
    return got.length > 0;
  }
  roomResult(ev) {
    const key=String(ev.name).toLowerCase(), sent=this.roomSent?.get(key);
    if (!sent || Number(ev.op)!==Number(sent.id)) return;
    const pl=this.roomOf(ev.name, {dim:ev.dim,x:ev.x,z:ev.z});
    if (!pl || ev.place!==pl.name || ev.x!==(sent.box?.x0 ?? pl.house.x) || ev.y!==pl.house.y || ev.z!==(sent.box?.z0 ?? pl.house.z)) return;
    if (ev.state==="walking") { sent.walking=true; return; }
    (this.roomLooked ||= new Map()).set(key,{at:Date.now(),place:pl.name,storage:ev.storage,emptyPots:ev.emptyPots,found:ev.found || [],missing:ev.missing || [],told:this.roomLooked?.get(key)?.told || 0});
    if (ev.state!=="inside") { (this.roomOut ||= new Map()).set(key,Date.now()); return; }   // v0.158.0: no way in: not asked again every few seconds
    this.roomOut?.delete(key);
    this.rooms ||= new Map();
    this.rooms.set(key,{place:pl.name,at:Date.now(),storage:ev.storage,emptyPots:ev.emptyPots,chestSpace:ev.chestSpace===true,found:ev.found || [],missing:ev.missing || []});
    if (sent.rest || sent.visit) (this.roomVisit ||= new Map()).set(key,Date.now());
    if (ev.placed?.length) this.engine.add({kind:"event",type:"note",text:`${ev.name} 방에 배치 · ${ev.placed.join(", ")}`});
    // v0.66.3 (12-14 18:35: the player HAD made and handed Zero the bed): a carried thing the room could not take is
    // said - hub log, session note once, and the companion stops trying the same thing (room sweep waits 10 min)
    const skipped = Object.entries(ev.skipped || {});
    if (!skipped.length) this.roomStuck?.delete(key);
    if (skipped.length) {
      const why = skipped.map(([k, r]) => `${k}: ${r}`).join(", ");
      this.engine.log("hub", `${ev.name}: furnish could not place what it carries (${why})`);
      this.roomStuck ||= new Map();
      const prev = this.roomStuck.get(key);
      if (!prev || prev.why !== why || Date.now() - prev.at > 10 * 60_000) {
        this.roomStuck.set(key, { at: Date.now(), why, place:pl.name, items:skipped.map(([k])=>k) });
        const ko = skipped.map(([k, r]) => `${k === "bed" ? "침대" : k} (${/named/.test(r) ? "이름 붙은 아이템이라 안 놓음" : /side by side|free spot/.test(r) ? "놓을 빈 바닥이 없음" : "블록 설치 실패"})`).join(", ");
        this.engine.add({ kind: "event", type: "note", text: `${ev.name}: 집에 못 놓음 · ${ko}` });
        this.engine.hubNote(ev.name, `(room) You carry ${skipped.map(([k]) => k).join(" / ")} but it could not go into ${pl.name} (${why}). Do not walk back and forth or keep reporting it. Leave it for now. If asked, describe only what failed, without assuming the whole house is full.`, 0);
      }
    }
    for (const k of ev.placed || []) this.pieceGone(ev.name, k);
    if (this.roomFree(ev, pl, sent)) return;
    // v0.66.2 (12-14 17:53-18:03 Zero furnished its hut eight times for a bed it did not have; nobody told it): what is
    // still missing and not carried is said once in a while, so it gets the thing instead of coming back again
    if (!ev.placed?.length && ev.missing?.length) {
      const inv = this.bodyOf(ev.name)?.inv || {};
      const lack = ev.missing.filter((k) => !Object.keys(inv).some((id) => inv[id] > 0 && (k === "bed" ? /_bed$/.test(id) : id.replace(/^minecraft:/, "") === k)));
      this.roomTold ||= new Map();
      if (lack.length && Date.now() - (this.roomTold.get(key) || 0) > 5 * 60_000) {
        this.roomTold.set(key, Date.now());
        const how = lack.map((k) => k === "bed" ? "a bed (3 wool of one colour + 3 planks: `get white_bed 1`)" : k === "crafting_table" ? "a crafting table (4 planks)" : k === "furnace" ? "a furnace (8 cobblestone)" : k).join(", ");
        this.engine.hubNote(ev.name, `(room) You are in ${pl.name}. It still has no ${lack.join(" / ")}, and you carry none, so \`furnish\` cannot put one there. First make or get ${how}, then \`furnish\` again. Do not say you placed it.`, 0);
        this.engine.log("hub", `${ev.name}: room still lacks ${lack.join(", ")} and it carries none -> told`);
      }
    }
  }
  roomSweep(cur) {
    const now=Date.now(), mc=this.mc();
    const yard=mc.ownGarden===true || mc.ownPath===true;
    if (mc.allowBuild===false || mc.freeActivities===false || (!yard && mc.roomSetup===false) || !cur?.companions || !cur.at || now-cur.at>15000 || now-(this.roomCheck||0)<5000) return;
    this.roomCheck=now;
    const night=cur.time>=13000 && cur.time<23000;
    for (const c of this.embodied()) {
      const me=c.name.toLowerCase(), order=this.orderOf(me), sent=this.roomSent?.get(me);
      if (this.moments.social.paired(me) || this.moments.social.waits.has(me) || this.moments.social.question?.k===me) continue;
      if (!independent(this.modeFor(c)) || this.isDismissed(me) || this.handBusy(me) || this.match?.now?.alive?.has(me) ||
          order && order.kind!=="free" || this.steps.get(me)?.list?.length || this.queue.has(me) ||
          this.moments.resting(me) || this.guards.get(me)>now || now-(this.jobAt.get(me)||0)<20000 ||
          this.lastSource.get(me)==="player" && this.jobs.has(me) && !this.jobEnded?.has(me)) continue;
      const body=cur.companions.find(b=>String(b.name).toLowerCase()===me);
      if (!body || body.busy!==false || body.hostile>0 || body.health<10 || body.burning || body.inWater) continue;
      const pl=this.roomOf(c.name,body);
      if (!pl || Math.abs(body.y-pl.house.y-1)>3 || Math.hypot(body.x-pl.x,body.z-pl.z)>21) continue;
      if (now-(this.roomStuck?.get(me)?.at||0)<10*60_000) continue;   // v0.66.3: it could not place it a moment ago
      const b=roomBox(pl), inside=body.x>b.x0+1 && body.x<b.x1 && body.z>b.z0+1 && body.z<b.z1;
      const inv=body.inv||{}, last=this.rooms?.get(me);
      if (yard && !night && !cur.hostile && !this.engine.worldAsk && !this.playerWaiting() && !this.match?.now &&
          cur.yard && now-(this.yardAt?.get(me)||0)>90000 && Array.isArray(pl.house.door) &&
          Math.hypot(body.x-pl.house.door[0],body.z-pl.house.door[2])<=6 &&
          Object.keys(inv).some(id=>inv[id]>0 && (mc.ownPath && /_carpet$/.test(id) || mc.ownGarden && /^(poppy|dandelion|azure_bluet|cornflower|oxeye_daisy|[a-z]+_tulip|lantern)$/.test(id)))) {
        (this.yardAt ||= new Map()).set(me,now);
        this.engine.pushOp({op:"yard",name:c.name,owner:pl.owner,dim:pl.dim,door:pl.house.door,until:now+12000,
          box:[b.x0,b.y0,b.z0,b.x1,b.y1,b.z1]});
        continue;
      }
      if (mc.roomSetup===false) continue;
      const piece=!cur.hostile && this.pieceDue(me,inv,now);   // v0.169.0
      if (piece) {
        const did=this.pieceStep(c.name,piece,body,pl,line=>{ if (this.engine.pushOp({op:"cmd",name:c.name,line})) { this.note(me,line); this.lastSource.set(me,"auto"); } });
        if (did) continue;
      }
      const known=last?.place===pl.name && now-last.at<600000 ? last : null;
      const needsChest=this.homeStorage() && (!known || (known.storage<2 && known.chestSpace));
      const carried=(known?.emptyPots && hasPotFlower(inv)) || (needsChest && inv.chest>0) || Object.keys(inv).some(k=>inv[k]>0 && /^(crafting_table|furnace|lantern|flower_pot|bookshelf|\w+_(bed|carpet))$/.test(k) &&
        !known?.found.includes(k.endsWith("_bed")?"bed":k.endsWith("_carpet")?"carpet":k));
      const bedtime=night && this.store.life().routines?.[me]?.rhythm!=="night";
      const visit=now-(this.roomVisit?.get(me)||0)>300000 && (bedtime || carried || !known);
      if (!inside && (!visit || now-(this.roomOut?.get(me)||0)<10*60_000)) continue;
      if (sent && now-sent.at < (sent.walking && inside ? 2000 : carried ? 15000 : 60000)) continue;
      // One recipe at a time, only from materials in the pockets, using the mod's actual crafting.
      if (inside && known && !carried && now-known.at<180000 &&
          (!this.jobs.has(me) || this.jobEnded?.get(me)===this.jobs.get(me))) {
        const wood=Object.keys(inv).filter(k=>/_planks$/.test(k)).reduce((sum,k)=>sum+Number(inv[k]),0);
        const wool=Object.keys(inv).find(k=>/_wool$/.test(k) && inv[k]>=3);
        const recipes=[];
        if (known.missing.includes("crafting_table") && wood>=4) recipes.push("crafting_table");
        if (known.found.includes("crafting_table")) {
          if (mc.placeFurnace!==false && known.missing.includes("furnace") && inv.cobblestone>=8) recipes.push("furnace");
          if (known.missing.includes("bed") && wood>=3 && wool) recipes.push(wool.replace(/_wool$/,"_bed"));
        }
        const item=recipes.find(id=>!inv[id] && now-(this.roomCraft?.get(me+"|"+id)||0)>600000);
        if (item) {
          const line="get "+item+" 1";
          if (this.engine.pushOp({op:"cmd",name:c.name,line})) {
            (this.roomCraft ||= new Map()).set(me+"|"+item,now);
            this.note(me,line); this.lastSource.set(me,"auto");
          }
          continue;
        }
        // Only after a live room scan, with a free wall spot and spare wood in the owner's pockets.
        if (needsChest && !inv.chest && !cur.hostile && !this.engine.worldAsk && !this.playerWaiting() &&
            now-(this.roomCraft?.get(me+"|chest")||0)>120000) {
          const {logs}=woodOf(inv);
          if (wood+logs*4>=8 && this.engine.pushOp({op:"makeChest",name:c.name,n:1})) {
            (this.roomCraft ||= new Map()).set(me+"|chest",now);
            known.chestSpace=false;
            continue;
          }
        }
      }
      if (!inside && pl.decor) {   // v0.158.0: a carpet in the middle stops the script's own way in: the mod walks there, the next sweep finds it inside
        const line=`goto ${pl.x} ${pl.z}`;
        (this.roomOut ||= new Map()).set(me,now);
        if (this.engine.pushOp({op:"cmd",name:c.name,line})) { this.note(me,line); this.lastSource.set(me,"auto"); }
        continue;
      }
      this.sendRoom(c.name,pl,visit,bedtime && (visit || Boolean(sent?.walking)));
    }
  }
  homeOf(name, pos = null) {
    const k = String(name || "").toLowerCase();
    const places = this.store.life().places || [];
    const own = places.filter((p) => String(p.owner || "").toLowerCase() === k && p.built).sort((a, b) => (b.at || 0) - (a.at || 0));
    const names = new Set(this.embodied().map((c) => c.name.toLowerCase()));
    const bases = places.filter((p) => p.protect === true && !(p.owner && names.has(String(p.owner).toLowerCase())));
    const all = [...own, ...bases];
    if (!pos) return all[0] || null;
    const d = (p) => Math.hypot(p.x - pos.x, p.z - pos.z);
    return all.slice().sort((a, b) => d(a) - d(b))[0] || null;
  }
  // A remembered chest is only a search hint. The relay checks live stock,
  // signs and ownership again and must walk there before moving any items.
  knownStorage(name,b) {
    if (!b?.dim || this.mc().baseChests===false || this.engine.worldAsk) return [];
    const me=name.toLowerCase(), now=Date.now(), hits=[];
    for (const c of Object.values(this.store.life().chests || {})) {
      if (c.dim!==b.dim || !(now-c.at<=1800000) || (c.owner && String(c.owner).toLowerCase()!==me)) continue;
      const d=Math.hypot(c.x+.5-b.x,c.y+.5-b.y,c.z+.5-b.z);
      if (d<=96) hits.push({c,d});
    }
    return hits.sort((a,b)=>a.d-b.d);
  }
  storageHints(name,chest) {
    const b=this.bodyOf(name), take=chest.mode==="take";
    const ids=chest.items.length ? chest.items.map(it=>it[0]) : Object.keys(b?.inv||{});
    const hits=[];
    for (const {c,d} of this.knownStorage(name,b)) {
      if (d<30) continue;
      const match=ids.some(id=>c.items?.[id]>0);
      if (!match && (take || !(c.owner || c.sign || c.label))) continue;
      hits.push({pos:[c.x,c.y,c.z],rank:match?0:c.owner?1:/잡동사니|misc/i.test(c.sign || c.label)?2:3,d});
    }
    return hits.sort((a,b)=>a.rank-b.rank || a.d-b.d).slice(0,8).map(v=>v.pos);
  }
  ownChestsOf(name) {
    const k = String(name || "").toLowerCase();
    return Object.entries(this.store.life().chests || {}).filter(([, c]) => String(c.owner || "").toLowerCase() === k).map(([key, c]) => ({ key, ...c }));
  }
  claimChest(name, arg = "") {
    const life = this.store.life();
    const note = (t) => this.engine.hubNote(name, `(chest) ${t}`, 0);
    const pos = this.posOf(name);
    const home = this.homeOf(name, pos);
    if (!home) { note(`Settle first: your own chest goes into your finished house or the player's base (build your house first, e.g. \`build hut\`; your project). Until then use the base chests.`); return false; }
    const near = (a, b, r) => a && b && Math.abs(a.x - b.x) <= r && Math.abs(a.z - b.z) <= r && Math.abs((a.y ?? b.y) - (b.y ?? a.y)) <= 8;
    const homeR = home.protect ? Math.max(12, (Number(home.r) || 12) + 2) : 10;
    if (!near(pos, home, homeR)) { note(`Your own chest goes into "${home.name}" at x=${home.x} y=${home.y} z=${home.z} (your house or the base). Go there first (\`goto ${home.x} ${home.y} ${home.z}\`), then \`claim_chest\`.`); return false; }
    const nums = (String(arg).match(/-?\d+/g) || []).map(Number);
    const at = nums.length >= 3 ? { x: nums[0], y: nums[1], z: nums[2] } : pos;
    const cand = Object.entries(life.chests || {}).map(([key, c]) => ({ key, c }))
      .filter(({ c }) => near(c, at, nums.length >= 3 ? 1 : 4) && near(c, home, homeR + 2) && (!c.dim || !pos?.dim || c.dim===pos.dim) &&
        (nums.length>=3 ? (!c.owner || String(c.owner).toLowerCase()===name.toLowerCase()) :
          !c.owner && !c.sign && !c.label && c.free>0 && c.items && !Object.keys(c.items).length))
      .sort((a, b) => Math.hypot(a.c.x - at.x, a.c.z - at.z) - Math.hypot(b.c.x - at.x, b.c.z - at.z))[0];
    if (cand) return this.setChestOwner(cand.key, cand.c, name);
    const inv = this.bodyOf(name)?.inv || {};
    if (!(Number(inv.chest || inv["minecraft:chest"]) > 0) && !this.giveFree(name, "chest", 1, true)) { note(`There is no free chest right next to you and you carry none. Make one (\`get chest 1\`, 8 planks) and then \`claim_chest\` again in your home.`); return false; }
    this.engine.pushOp({ op: "placeChest", name });
    this.engine.log("hub", `${name}: puts down its own chest at home (${home.name})`);
    return true;
  }
  setChestOwner(key, c, name) {
    c.owner = name;
    if (!c.label || /^.+'s chest$/i.test(c.label)) c.label = `${name}'s chest`;
    this.store.saveLife(); this.engine.emit?.("life", { life: this.store.life() });
    this.engine.add?.({ kind: "event", type: "note", text: `${name}: 자기 상자로 찜 (${c.x}, ${c.y}, ${c.z})` });
    this.engine.log("hub", `${name} claimed the chest at ${c.x} ${c.y} ${c.z}`);
    this.engine.hubNote(name, `(chest) The chest at x=${c.x} y=${c.y} z=${c.z} in your home is yours now: keep your project materials there (\`deposit_to_storage ${c.x} ${c.y} ${c.z} <item> <n>\` / \`withdraw_from_storage ${c.x} ${c.y} ${c.z} <item> <n>\`). The others leave it alone.`, 0);
    this.engine.writeCfg?.();
    return true;
  }
  unclaimChest(name) {
    let n = 0;
    for (const { key } of this.ownChestsOf(name)) { const c = this.store.life().chests[key]; delete c.owner; if (c.label === `${name}'s chest`) c.label = ""; n++; }
    if (n) { this.store.saveLife(); this.engine.writeCfg?.(); this.engine.log("hub", `${name} gave up ${n} chest(s)`); }
    return n;
  }
  /** v0.36.4: the game script put down the companion's chest (op placeChest). */
  chestPlaced(ev) {
    if (!ev.ok) { this.engine.hubNote(ev.name, `(chest) Putting down your own chest did not work: ${ev.reason || "?"}.`, 0); return; }
    const life = this.store.life();
    life.chests = life.chests || {};
    const key = `${ev.dim || ""}|${ev.x},${ev.y},${ev.z}`;
    life.chests[key] = life.chests[key] || { x: ev.x, y: ev.y, z: ev.z, dim: ev.dim || "", items: {}, free: 27, size: 27, double: false, at: Date.now(), auto: { kind: "empty", share: 0, second: "" }, label: "", block: "chest" };
    this.setChestOwner(key, life.chests[key], ev.name);
  }
  /**
   * v0.43: the op that sorts the base's chests (by kind unless switched off): the kinds' patterns and the chests the
   * player named (by sign or in the hub) go with it, so the game script keeps "광물" for ores and leaves "포션" alone.
   */
  sortOp(name, reclass = false) {
    const mc = this.mc();
    if (!reclass && mc.sortByKind === false) return { op: "sort", name };
    return { op: "sort", name, ...(reclass ? {reclass:true} : {}), byKind: true, kinds: KIND_PATTERNS, pins: sortPins(this.store.life().chests, reclass || mc.chestSigns !== false), minSlots: Math.max(1, Number(mc.sortMinSlots ?? 3) || 3), make: mc.sortMakeChests !== false, maxNew: Math.max(0, Math.min(8, Number(mc.sortMaxNew ?? 4))) };
  }
  /** v0.43: a prompt line when the player's words ask for the chests to be sorted (the mod rarely offers the command). */
  sortHint(text, user) {
    if (!SORT_ASK_RE.test(String(text || "")) || SORT_NOT_RE.test(String(text || ""))) return "";
    const u = user || "The player";
    return `- ${u} wants the base chests sorted: exactly ONE of you answers with command \`sort_chests\` (the one ${u} named, else the nearest one that is free) - the hub then sorts every base chest by kind (ores, blocks, wood, food, farm, mob drops, gear, misc)${this.mc().sortByKind === false ? "" : `, and makes new chests from the base's wood when there are too few`}. It is a real command that works even when it is not in validCommands; never "agentic" for this. The others only talk.`;
  }
  sortAsked(line) {
    const mc = this.mc();
    const sec = Number(mc.sortAutoSec ?? 30);
    if (mc.sortAuto === false || !(sec > 0) || !line?.text || isChatCommand(line.text) || !SORT_ASK_RE.test(line.text) || SORT_NOT_RE.test(line.text)) return;
    const t = setTimeout(() => {
      if ((this.sortAt || 0) >= line.at - 5 * 60_000) return;   // started since (or a sort ran just before)
      const who = this.engine.sortBy?.("", { auto: true, text: line.text });
      if (who) this.engine.log("hub", `sorting asked for ("${line.text.slice(0, 50)}") and nobody started it in ${sec} s -> ${who}`);
    }, sec * 1000);
    t.unref?.();
  }
  /**
   * v0.43: a sort by kind that was short of chests and had no wood for them: the companion makes them (\`get chest N\`,
   * the mod gathers logs if it must) and the hub sorts again once it carries them.
   */
  sortShort(ev) {
    const mc = this.mc();
    if (mc.sortMakeChests === false || !(ev?.lack > 0) || !ev.ok) return false;
    const c = this.embodied().find((x) => x.name.toLowerCase() === String(ev.name).toLowerCase());
    if (!c) return false;
    const me = c.name.toLowerCase();
    this.sortRetry ||= new Map();
    if (this.sortRetry.get(me)?.done) { this.sortRetry.delete(me); return false; }   // the sort after the chests were made: once per request
    const n = Math.min(4, Math.max(1, Number(ev.lack) || 1));
    const line = `get chest ${n}`;
    this.sortRetry.set(me, { at: Date.now(), n, name: c.name });
    const w = woodOf(this.bodyOf(c.name)?.inv || {});
    if (mc.chestHand !== false && Math.floor((w.planks + w.logs * 4) / 8) >= n) this.engine.pushOp({ op: "makeChest", name: c.name, n });   // v0.57.1
    else this.engine.pushOp({ op: "cmd", name: c.name, line });
    this.note(me, line);
    this.jobAt?.set(me, Date.now());
    this.engine.add({ kind: "event", type: "note", text: `${c.name}: 상자가 ${n}개 모자라서 만들어 와서 다시 정리할게요 (${line})` });
    this.engine.log("hub", `${c.name}: sort short of ${n} chest(s), no wood at the base -> ${line}, sorts again after`);
    return true;
  }
  /** v0.43: the second sort once the chests are in its pockets (or the job is over); given up after 15 minutes. */
  sortWatch(cur) {
    if (!this.sortRetry?.size || !cur?.companions) return;
    for (const [me, r] of this.sortRetry) {
      if (r.done) { if (Date.now() - r.at > 5 * 60_000) this.sortRetry.delete(me); continue; }
      if (Date.now() - r.at > 15 * 60_000) { this.sortRetry.delete(me); this.engine.log("hub", `${r.name}: no chests made in 15 min -> sort not repeated`); continue; }
      if (Date.now() - r.at < 15_000) continue;
      const b = cur.companions.find((x) => String(x.name).toLowerCase() === me);
      const have = Number(b?.inv?.chest || 0);
      if (!b || have < r.n || b.busy === true) continue;
      const id = this.engine.pushOp(this.sortOp(r.name));
      this.sortAt = Date.now();
      this.hands.set(me, { kind: "sort", id, at: Date.now() });
      const p = this.steps.get(me);
      if (p?.waitHand) { p.handId = id; p.handAt = Date.now(); }
      this.engine.log("hub", `${r.name}: carries ${have} chest(s) now -> sorts again`);
      this.sortRetry.set(me, { ...r, done: true, at: Date.now() });   // a second shortfall right after is not chased again
    }
  }
  freeChestList() { return Object.values(this.store.life().chests || {}).filter((c) => isFreeChest(c)).map((c) => [c.x, c.y, c.z]); }
  /** v0.36.4: [[x, y, z, owner]] for the game script (others' own chests are not used by the chest hand). */
  ownChestList() {
    return Object.values(this.store.life().chests || {}).filter((c) => c.owner).map((c) => [c.x, c.y, c.z, c.owner]);
  }
  /**
   * v0.36.4: a build waits for blocks. 11-27 23:08-23:33 Steve's hut stood at 0/99 for 25 minutes: "get oak_planks 82"
   * again and again (no logs near, the craft gave nothing), then "get stone 82" dug up the base - while the base chest
   * held 640 cobblestone. Now the blocks come out of a chest first (its own chest, the free / junk chest, any base chest;
   * never another companion's), without a model call; only when no chest has them is the companion asked.
   */
  buildFromChest(ev) {
    if (this.mc().buildFromChest === false) return "";
    const key = `${ev.name}|${ev.op}|${ev.count}`;
    this.buildTake = this.buildTake || new Map();
    if (Date.now() - (this.buildTake.get(key) || 0) < 180_000) return "";
    const groups = String(ev.slots || "").split("|").map((g) => g.trim()).filter(Boolean);
    const RE = { planks: /_planks$/, log: /_(log|wood|stem|hyphae)$/, stone: /^(cobblestone|cobbled_deepslate|stone|stone_bricks|mossy_cobblestone|bricks|sandstone|deepslate_bricks|andesite|diorite|granite|polished_andesite|polished_diorite|polished_granite|blackstone|tuff|mud_bricks)$/, dirt: /^(dirt|coarse_dirt|rooted_dirt|mud)$/, glass: /^(glass|tinted_glass|[a-z_]+_stained_glass)$/ };
    const hit = (id) => groups.some((g) => (g.startsWith("=") ? id === g.slice(1) : RE[g] ? RE[g].test(id) : id === g));
    const me = String(ev.name).toLowerCase();
    const chests = Object.values(this.store.life().chests || {}).filter((c) => (!ev.dim || !c.dim || c.dim === ev.dim) && (!c.owner || String(c.owner).toLowerCase() === me) && (!Number.isFinite(ev.x) || Math.hypot(c.x - ev.x, c.z - ev.z) < 96));
    let best = null;
    for (const c of chests) {
      const items = Object.entries(c.items || {}).map(([k, n]) => [String(k).replace(/^minecraft:/, ""), Number(n) || 0]).filter(([k, n]) => n > 0 && hit(k)).sort((a, b) => b[1] - a[1]);
      const total = items.reduce((t, [, n]) => t + n, 0);
      const score = total + (c.owner ? 10_000 : 0) + (isFreeChest(c) ? 5_000 : 0);
      if (total > 0 && (!best || score > best.score)) best = { c, items, total, score };
    }
    if (!best) return "";
    this.buildTake.set(key, Date.now());
    let left = Math.min(Number(ev.count) || 64, 320);
    const want = [];
    for (const [k, n] of best.items) { if (left <= 0) break; const t = Math.min(n, left); want.push([k, t]); left -= t; }
    this.engine.pushOp({ op: "take", name: ev.name, items: want.slice(0, 5), x: best.c.x, y: best.c.y, z: best.c.z });
    const list = want.map(([k, n]) => `${k} x${n}`).join(", ");
    this.engine.log("hub", `${ev.name}: build needs ${ev.count} ${groups.join("/")} -> taking ${list} from the chest at ${best.c.x} ${best.c.y} ${best.c.z}`);
    return list;
  }
  /** v0.36.3: stop picking things up on the way (it keeps following unless a new job came). */
  grabStop(name, why = "") {
    const me = String(name).toLowerCase();
    if (!this.grabs?.has(me)) return false;
    this.grabs.delete(me);
    this.engine.pushOp({ op: "grabStop", name });
    this.engine.log("hub", `${name}: stops picking things up on the way (${why})`);
    return true;
  }
  /** v0.36.3: what this companion is picking up while it follows, for the prompt ("" = nothing). */
  grabText(name) {
    const g = this.grabs?.get(String(name).toLowerCase());
    return g ? g.label : "";
  }
  /** v0.36: which other companion the player's words of the last minute say a handed item is for ("알렉스한테", "give it to Alex"). */
  giftMeant(got, cur) {
    if (this.mc().giftForward === false) return "";
    const pl = this.playerLine;
    if (!pl || Date.now() - pl.at > 60_000) return "";
    const text = String(pl.text || "").toLowerCase();
    if (!/(한테|에게|께|줘|줄게|받아|넘겨|가져|give|for|to|catch|take)/i.test(text)) return "";
    const hits = this.embodied().filter((c) => c.name.toLowerCase() !== String(got).toLowerCase()).filter((c) =>
      [c.name, ...String(c.aliases || "").split(/[,，、\n]/)].map((n) => n.trim().toLowerCase()).filter((n) => n.length >= 2 || (n.length === 1 && hasHangul(n))).some((n) => {
        const i = text.indexOf(n);
        if (i < 0) return false;
        const after = text.slice(i + n.length, i + n.length + 4);
        return /^(이?한테|이?에게|이?께|아?\s*받아|야\s*받아)/.test(after) || new RegExp(`(give|for|to|throw)\\s+(it\\s+|this\\s+|these\\s+|them\\s+)?(to\\s+)?${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(text);
      }));
    if (hits.length !== 1) return "";
    const b = (cur.companions || []).find((x) => String(x.name).toLowerCase() === hits[0].name.toLowerCase());
    const a = (cur.companions || []).find((x) => String(x.name).toLowerCase() === String(got).toLowerCase());
    if (!b || !a || !Number.isFinite(b.x) || dist3(a, b) > 24) return "";
    return hits[0].name;
  }
  /**
   * v0.32: a companion on a job it picked itself (free time, its own idea) that got far beyond its role's range is
   * called back. 2026-11-27: free-time "food" took Noor 412 blocks away, "come back" never reached him.
   */
  /**
   * v0.35: old gear (outgrown armor / lower-tier tools, from the game script) goes into a base chest when the companion
   * is at a protected place and not on a job; away from the base it is thrown away first when the pockets get full.
   */
  gearCheck(cur) {
    if (this.mc().gearTidy === false || !cur?.companions?.length) return [];
    const zones = protectZones(this.engine.store.life().places || []);
    const out = [];
    this.gearAt ||= new Map();
    for (const b of cur.companions) {
      const me = String(b.name || "").toLowerCase();
      if (!Array.isArray(b.outgrown) || !b.outgrown.length || this.handBusy(me)) continue;
      const c = this.embodied().find((x) => x.name.toLowerCase() === me);
      if (!c) continue;
      const job = this.currentJob(c.name);
      if (job && !/^follow\b/i.test(job) && b.busy === true) continue;
      const home = zones.find((z) => (!z.dim || !b.dim || z.dim === b.dim) && dist3(z, b) <= Math.max(24, z.r + 12));
      if (!home || Date.now() - (this.gearAt.get(me) || 0) < 180_000) continue;
      this.gearAt.set(me, Date.now());
      const id = this.engine.pushOp({ op: "store", name: c.name, items: b.outgrown.map((x) => [x, 0]), why: "gear" });
      if (id) { this.hands.set(me, { kind: "store", id, at: Date.now(), quiet: true }); out.push(c.name); this.engine.log("hub", `${c.name}: old gear ${b.outgrown.join(", ")} -> base chest`); }
    }
    return out;
  }
  /**
   * v0.35.1: a mod job that runs far too long is stopped (11-27 22:40 .. 23:40: Noor's free-time "get arrow" ran an
   * hour at the base, placing and breaking gravel for flint, and broke the house around it). Jobs the companion picked
   * itself get jobWatchMin minutes, jobs the player gave three times as long; following and the hub's hands never.
   */
  tracksKills() {
    return [...this.jobs].some(([me, j]) => /^attack\s+[\w:]+(?:\s+\d+)?$/i.test(j) && this.jobEnded?.get(me) !== j);
  }
  onHuntKill(ev) {
    const me = String(ev.by || "").toLowerCase(), job = this.jobs.get(me), stamp = this.jobAt.get(me);
    const hit = /^attack\s+(?:minecraft:)?([a-z0-9_]+)(?:\s+(\d+))?$/i.exec(job || "");
    if (!ev.at || ev.player || !hit || hit[1].toLowerCase() !== String(ev.mob).toLowerCase() || !stamp || Number(ev.at) < stamp ||
        this.jobEnded?.get(me) === job || this.handBusy(me) || this.isDismissed(me)) return;
    this.huntKills ||= new Map();
    let r = this.huntKills.get(me);
    if (!r || r.stamp !== stamp || r.job !== job) { r = {stamp,job,seen:new Set()}; this.huntKills.set(me,r); }
    r.seen.add(ev.id || ev.at);
    if (r.seen.size < Number(hit[2] || 1)) return;
    const c = this.present().find(x => x.name.toLowerCase() === me);
    if (!c) return;
    const p = this.steps.get(me);
    if (p?.waitHand || p?.waitBuild) return;
    if (p?.list?.length) void this.advancePlanned(c.name,job,"confirmed kill");
    else {
      (this.jobEnded ||= new Map()).set(me,job);
      if (p) { this.planFinished(me,p,job); this.steps.delete(me); }
      this.engine.log("hub", c.name + ": confirmed kill completed " + job);
    }
  }
  huntWatch(c, b, job, stamp, cur, stallMin) {
    const me = c.name.toLowerCase(), now = Date.now(), plan = this.steps.get(me);
    if (!stamp || stallMin <= 0 || !cur.at || now-cur.at > 15_000 || this.isDismissed(me) || this.match?.inMatch?.(me) ||
        this.fixingNow?.has(me) || plan?.waitHand || plan?.waitBuild || this.planAdvancing?.has(me) || this.engine.worldAsk ||
        ![b.x,b.y,b.z].every(Number.isFinite) || (this.engine.leftAt && stamp <= this.engine.leftAt)) return false;
    this.huntChecks ||= new Map();
    const sig = JSON.stringify(Object.entries(b.inv || {}).filter(([k]) => /beef|chicken|porkchop|mutton|rabbit|leather/.test(k)));
    let r = this.huntChecks.get(me);
    if (!r || r.job !== job || r.stamp !== stamp || r.dim !== b.dim || r.last < now-30_000) {
      r = {job,stamp,dim:b.dim,x:b.x,y:b.y,z:b.z,sig,at:now,retry:false};
      this.huntChecks.set(me,r);
    }
    if (r.last === cur.at) return false;
    r.last = cur.at;
    if (r.sig !== sig || Math.hypot(b.x-r.x,b.y-r.y,b.z-r.z) > 2) Object.assign(r,{x:b.x,y:b.y,z:b.z,sig,at:now});
    if (b.busy !== false) r.idle = 0;
    else r.idle ||= now;
    const idle = r.idle && now-r.idle >= 15_000;
    const stuck = b.busy === true && now-r.at >= Math.min(90_000, stallMin*60_000);
    if (!idle && !stuck) return false;
    if (idle && !r.retry && /^meat\s+\d+$/i.test(job)) {
      r.retry = true; r.idle = now; r.at = now;
      if (this.engine.pushOp({op:"cmd",name:c.name,line:job,started:stamp})) {
        this.engine.log("hub", c.name + ": idle before meat finished -> retry once");
        return true;
      }
    }
    // Missing prey or a dropped command is not evidence of success. Let the next normal turn replan.
    if (stuck) this.engine.pushOp({op:"cmd",name:c.name,line:"stop",started:-1});
    this.steps.delete(me);
    (this.jobEnded ||= new Map()).set(me,job);
    (this.logHandled ||= new Map()).set(me,{cmd:job,at:now});
    this.engine.add?.({kind:"event",type:"note",text:c.name+" · "+job+" 진행 확인이 안 돼서 중단"});
    this.engine.log("hub", c.name + ": no confirmed progress, released " + job);
    this.engine.hubNote?.(c.name, "(job stalled) " + job + " has stopped without confirmed completion. Check your pockets and surroundings before choosing another way. Do not repeat that command. Remaining plan: " + (plan?.list || []).join("; ").slice(0,200),0);
    return true;
  }
  jobWatch(cur) {
    const min = Number(this.mc().jobWatchMin ?? 12) || 0;
    const nick = this.engine.gameStatus?.playerName || this.mc().playerName || "";
    if (min <= 0 || !nick || !cur?.companions?.length) return [];
    const out = [];
    this.jobWatchAt ||= new Map();
    for (const c of this.embodied()) {
      const me = c.name.toLowerCase();
      const b = cur.companions.find((x) => String(x.name).toLowerCase() === me);
      const job = String(this.jobs.get(me) || "");
      if (!b || !job || this.jobEnded?.get(me) === job || !/^(get|mine|collect|gather|smelt|cook|food|fish|craft|farm|hunt|kill|meat|attack|chop|dig)\b/i.test(job)) continue;
      if (this.handBusy(c.name) || this.building?.has(me)) continue;
      const since = this.jobAt.get(me) || 0;
      const player = this.lastSource.get(me) === "player";
      const limit = min * 60_000 * (player ? 3 : 1);
      const busy = b.busy === true || (b.busy !== false && this.engine.bodyBusy?.(c.name) === true);
      // v0.37: no progress at all (same spot, nothing new in the pockets) for jobStallMin minutes counts as stuck too.
      // 11-28 21:32-21:44 Steve's "get oak_log 8" found 40 logs it could not reach, logged ~20 lines a second and the
      // server fell 10 s behind four times before the 12-minute limit stopped it.
      const stallMin = Number(this.mc().jobStallMin ?? 4) || 0;
      const sig = JSON.stringify(b.inv || {});
      this.jobProg ||= new Map();
      let pr = this.jobProg.get(me);
      if (!pr || pr.job !== job || pr.since !== since || pr.sig !== sig || Math.hypot(b.x - pr.x, b.z - pr.z) > 6) { pr = { job, since, sig, x: b.x, z: b.z, at: Date.now() }; this.jobProg.set(me, pr); }
      if (/^(meat|attack|hunt|kill)\b/i.test(job)) {
        if (this.huntWatch(c, b, job, since, cur, stallMin)) { out.push(c.name); continue; }
      }
      if (!busy) { pr.at = Date.now(); delete pr.gps; }
      // v0.109.0 (12-24 21:21-21:23 all three stood before a block they could not break until the mod gave up after 2 min):
      // mining on one spot with nothing gained is over sooner than other jobs (crafting, smelting, long searches)
      const digging = /^(?:mine|chop|dig)\b|^(?:get|collect|gather)\s+(?:minecraft:)?[a-z_]*(?:_log|_ore|cobblestone|dirt|sand|gravel)\b/i.test(job);
      const stallMs = digging ? Math.min(stallMin * 60_000, Math.max(20, Number(this.mc().mineStuckSec ?? 45) || 45) * 1000) : stallMin * 60_000;
      const stalled = stallMin > 0 && busy && (pr.gps || Date.now() - pr.at >= stallMs);
      if (!since || !busy || (!stalled && Date.now() - since < limit) || this.jobWatchAt.get(me) === since) continue;
      this.jobWatchAt.set(me, since);
      const spent = Date.now() - (stalled ? pr.at : since), short = spent < 90_000;
      const mins = Math.round(spent / (short ? 1000 : 60000)), unitKo = short ? "초" : "분", unit = short ? "seconds" : "minutes", unitS = short ? "s" : "min";
      // v0.38: a stalled gather: this spot is marked as no good and the planner sends it to a known place instead
      const gm = stalled ? /^(?:get|mine|collect|gather)\s+(?:minecraft:)?([a-z0-9_]+)(?:\s+(\d+))?/i.exec(job) : null;
      if (gm && sourcesFor(gm[1]) && this.res) {
        this.res.markBad(b.dim || cur.dimension, gm[1], b.x, b.z, (Number(this.mc().resBadMin ?? 30) || 30) * 60_000, "no progress");
        const g = this.gatherPlan(c.name, gm[1], Number(gm[2]) || 16, { noFriend: true, after: (this.steps.get(me)?.list || []).slice() });
        if (g.how === "map") {
          const [first, ...rest] = g.steps;
          this.steps.set(me, { list: rest, source: this.lastSource.get(me) || "auto", at: Date.now(), fails: 0, current: first, total: g.steps.length });
          this.note(me, first);
          this.engine.pushOp({ op: "cmd", name: c.name, line: first });
          this.engine.add({ kind: "event", type: "note", text: `${c.name}: "${job}" ${mins}${unitKo}째 제자리라 아는 곳(${g.spot.x}, ${g.spot.z} · ${g.spot.dist}칸)으로 옮겨 감` });
          this.engine.log("hub", `${c.name}: "${job}" no progress for ${mins} ${unitS} -> known spot ${g.spot.x} ${g.spot.z}`);
          out.push(c.name);
          continue;
        }
      }
      if (stalled && this.workResult(c.name,job,false,since,"no progress")) { out.push(c.name); continue; }
      this.rememberBlocked(me,job);
      this.steps.delete(me);
      // v0.42.4: on free time / its own things it stops and picks something else instead of following the player
      // (13:41 Zuri's fish -> follow, then "free time wanted … but busy with follow" kept it at the player's side)
      const ord = this.orderOf(c.name)?.kind;
      // v0.46: a craft that went nowhere for want of wood: remembered, so wood handed over later starts it again
      { const gw = /^(?:get|craft)\s+(?:minecraft:)?([a-z0-9_]+)/i.exec(job), bw = this.bodyOf(c.name);
        if (stalled && gw && needsWoodItem(gw[1]) && bw?.inv && !this.woodEnough(gw[1], bw.inv, craftCount(job))) (this.noWood ||= new Map()).set(me, { item: gw[1].toLowerCase(), at: Date.now(), job, source: this.lastSource.get(me) }); }
      // v0.61.2: the free role never ends up following the player here (12-12 01:35 Zuri "smelt" -> follow, user 01:36)
      if (ord !== "follow" && (ord === "free" || !player || this.modeFor(c) === "free") && this.modeFor(c) !== "helper") {
        this.engine.pushOp({ op: "cmd", name: c.name, line: "stop", started: -1 });
        this.note(me, "stop");
        this.lastSource.set(me, "auto");
        this.engine.pushOp({ op: "info", name: c.name, text: stalled
          ? `[hub] For ${mins} ${unit} "${job}" got you nowhere (you stayed in one spot and got nothing new - what it looks for is out of reach), so the hub stopped it. Say so honestly in one short line and pick something else to do on your own (another place, another job) - not the same job again.`
          : `[hub] You have been on "${job}" for ${mins} ${unit} without finishing, so the hub stopped it. Pick something else to do on your own; do not start the same job again right away.` });
        this.engine.add({ kind: "event", type: "note", text: stalled ? `${c.name}: "${job}" ${mins}${unitKo}째 제자리에서 아무것도 못 얻어서 멈춤 (자유시간이라 다른 일 고르기)` : `${c.name}: "${job}" ${mins}${unitKo}째 안 끝나서 멈춤 (자유시간이라 다른 일 고르기)` });
        this.engine.log("hub", `${c.name}: "${job}" ${stalled ? `no progress for ${mins} ${unitS}` : `running ${mins} ${unitS}`} -> stopped (free / own job: no follow)`);
        out.push(c.name);
        continue;
      }
      this.note(me, `follow ${nick}`);
      this.engine.pushOp({ op: "follow", name: c.name, to: nick, why: "watchdog" });
      this.lastSource.set(me, "auto");
      this.engine.pushOp({ op: "info", name: c.name, text: stalled
        ? `[hub] For ${mins} ${unit} "${job}" got you nowhere (you stayed in one spot and got nothing new - what it looks for is out of reach), so the hub stopped it and you are following ${nick} now. Say so honestly in one short line; try another way (another place, a chest, \`take\`, ask ${nick}) instead of the same job again.`
        : `[hub] You have been on "${job}" for ${mins} ${unit} without finishing, so the hub stopped it and you are following ${nick} now. If it still matters, say what went wrong or try a different way; do not start the same job again right away.` });
      this.engine.add({ kind: "event", type: "note", text: stalled ? `${c.name}: "${job}" ${mins}${unitKo}째 제자리에서 아무것도 못 얻어서 멈춤` : `${c.name}: "${job}" ${mins}${unitKo}째 안 끝나서 멈춤` });
      this.engine.log("hub", stalled ? `${c.name}: "${job}" no progress for ${mins} ${unitS} (same spot, same pockets) -> stopped` : `${c.name}: "${job}" running ${mins} ${unitS} (${player ? "player's" : "own"} job, limit ${Math.round(limit / 60000)}) -> stopped`);
      out.push(c.name);
    }
    return out;
  }
  /** v0.38: how many of item it carries ("log" / "planks" count every kind). */
  carries(name, item) {
    const inv = this.inventoryOf(name), it = String(item).toLowerCase().replace(/^minecraft:/, "");
    if (it === "log" || it === "wood") return Object.entries(inv).filter(([k]) => /_(log|stem)$/.test(k)).reduce((t, [, n]) => t + n, 0);
    if (it === "planks") return Object.entries(inv).filter(([k]) => /_planks$/.test(k)).reduce((t, [, n]) => t + n, 0);
    return Number(inv[it]) || 0;
  }
  /** v0.38: places not to dig at for materials: protected places, work zones, plus extra [{x, z, r}]. */
  protectedStop(ev) {
    const me = String(ev.name).toLowerCase(), job = this.jobs.get(me) || "";
    if (!job || !ev.at || ev.at < this.jobAt.get(me) || Date.now() - ev.at > 15000 ||
        this.isDismissed(me) || this.handBusy(ev.name) || this.match?.busy(me) || this.building?.has(me)) return "";
    const g = /^(?:get|mine|collect|gather)\s+(?:minecraft:)?([a-z0-9_]+)(?:\s+(\d+))?$/i.exec(job);
    if (!g && !/^goto\b/i.test(job)) return "";
    const plan = this.steps.get(me), source = this.lastSource.get(me) || "auto";
    this.steps.delete(me);
    this.gathers.delete(me);
    this.note(me, "stop");
    if (!g || !this.res || !sourcesFor(g[1])) return "stopped";
    this.res.markBad(ev.dim, g[1], ev.x, ev.z, 30*60000, "protected block");
    const route = this.gatherPlan(ev.name, g[1], Number(g[2]) || 16, {
      noFriend:true, noChest:true, avoid:[{x:ev.x,z:ev.z,r:40}], after:(plan?.list || []).slice()
    });
    if (route.how !== "map") return "stopped";
    const [first,...list] = route.steps;
    this.steps.set(me, {list, source, at:Date.now(), fails:0, current:first, total:route.steps.length});
    this.note(me, first);
    this.engine.pushOp({op:"cmd",name:ev.name,line:first});
    return "rerouted";
  }
  /** v0.133.0: what a tree-felling command is after, as an item of the resource map ("birch" -> birch_log, "" -> log). */
  logItem(word) {
    const w = String(word || "").toLowerCase().replace(/^minecraft:/, "").trim();
    if (!w || /^(logs?|wood|woods|tree|trees|나무|통나무|원목)$/.test(w)) return "log";
    return /_(log|stem)$/.test(w) ? w : `${w.replace(/_(wood|hyphae)$/, "")}_log`;
  }
  woodTry(me, item, max = 3) {
    const key = `${me}|${item}`, map = (this.woodTries ||= new Map());
    const list = (map.get(key) || []).filter((t) => Date.now() - t < 10 * 60_000);
    if (list.length >= max) return false;
    list.push(Date.now()); map.set(key, list);
    return true;
  }
  /** The nearest known trees of that kind within the material range, not the ones right here. */
  woodSpot(item, body, near = 12) {
    if (!this.res || this.mc().resMap === false || !body || !Number.isFinite(body.x)) return null;
    return this.res.find(item, body, { avoid: this.gatherAvoid(), max: Number(this.mc().resMaxDist ?? 320) || 320 }).find((x) => !x.across && x.dist > near) || null;
  }
  chopWalk(name, part, word, source) {
    const mc = this.mc(), me = String(name).toLowerCase();
    if (mc.resPlanner === false || !this.res || mc.resMap === false || this.building?.has(me)) return null;
    const body = this.bodyOf(name), item = this.logItem(word);
    if (!body || !Number.isFinite(body.x)) return null;
    const here = this.res.localCount(item, body, 24), failed = this.res.isBad(body.dim, item, body.x, body.z);
    if (!failed && here !== 0) return null;                    // some here, or the ground here is not known
    const c = this.woodSpot(item, body);
    if (c) {
      if (!this.woodTry(me, item)) return null;
      this.engine.log("hub", `${name}: "${part}" with no ${item} here -> known trees ${c.block} x${c.count} ${c.dist} blocks away: goto ${c.x} ${c.z} first`);
      return [`goto ${c.x} ${c.z}`, part];
    }
    if (mc.exploreMax === 0 || item.includes(":")) return null;
    const other = item === "log" ? null : this.woodSpot("log", body, 0);
    if (other && other.dist <= 64 && source !== "player") {     // its own idea: another wood is close, let it choose
      this.engine.hubNote(name, `(no ${item} known) No ${item} is known within reach, but ${other.block} stands ${other.dist} blocks away (${other.x} ${other.z}). Use that wood if the kind does not matter, or look farther with \`explore for ${item}\`.`, 60_000);
      return null;
    }
    if (!this.woodTry(me, `explore ${item}`, 1)) return null;
    this.engine.log("hub", `${name}: "${part}" with no ${item} here and none known -> explores for it first`);
    return [`explore for ${item}`, part];
  }
  /** v0.133.0: the felling hand ended short of what was asked because no (more) trees could be reached here -> the next known trees. */
  chopRetry(ev) {
    const mc = this.mc(), me = String(ev.name || "").toLowerCase(), h = this.hands.get(me);
    if (mc.resPlanner === false || !this.res || h?.kind !== "chop" || !h.n || !ev.op || Number(h.id) !== Number(ev.op)) return false;
    if (!/^no (more )?trees? within|could not reach/.test(String(ev.reason || "")) || this.building?.has(me)) return false;
    const left = h.n - (Number(ev.logs) || 0), body = this.bodyOf(ev.name), item = this.logItem(h.word);
    if (left <= 0 || !body || !Number.isFinite(body.x)) return false;
    this.res.markBad(body.dim, item, body.x, body.z, (Number(mc.resBadMin ?? 30) || 30) * 60_000, ev.reason);
    const c = this.woodSpot(item, body);
    if (!c || !this.woodTry(me, item)) return false;
    const c0 = this.embodied().find((x) => x.name.toLowerCase() === me), name = c0?.name || ev.name;
    const first = `goto ${c.x} ${c.z}`, p = this.steps.get(me);
    const list = [`chop ${h.word ? `${h.word} ` : ""}${left}`, ...(p?.list || [])];
    this.retireWork(me, h.id);
    this.hands.delete(me);
    this.opSeen?.delete(`chop|${me}`);
    this.steps.set(me, { list, source: p?.source || h.source || "auto", at: Date.now(), fails: 0, current: first, total: list.length + 1 });
    this.note(me, first);
    this.engine.pushOp({ op: "cmd", name, line: first });
    const got = Object.entries(ev.got || {}).map(([k, n]) => `${k} ${n}`).join(", ");
    this.engine.add({ kind: "event", type: "note", text: `${name}: ${got ? `${got} 베고, 나머지는 ` : "여기엔 벨 나무가 없어서 "}아는 숲(${c.x}, ${c.z} · ${c.dist}칸)으로 감` });
    this.engine.log("hub", `${name}: felling ended with ${ev.logs || 0}/${h.n} (${ev.reason}) -> known trees ${c.block} ${c.dist} blocks away: ${first}`);
    return true;
  }
  /** v0.133.0: how much of a mined material the pockets hold (stone counts as the cobblestone it gives, ores as their drop). */
  minedCount(item, inv) {
    const it = String(item || "").toLowerCase(), ore = /^(?:deepslate_)?([a-z]+)_ore$/.exec(it)?.[1];
    const ids = it === "log" ? null : it === "stone" ? ["stone", "cobblestone"] : it === "deepslate" ? ["deepslate", "cobbled_deepslate"] : it === "clay" ? ["clay", "clay_ball"]
      : ore ? [it, `raw_${ore}`, ore, `${ore}_lazuli`] : [it];
    return Object.entries(inv || {}).reduce((n, [k, v]) => { const id = String(k).replace(/^minecraft:/, ""); return n + (ids ? ids.includes(id) : /_(log|stem)$/.test(id)) * (Number(v) || 0); }, 0);
  }
  /**
   * v0.133.0: a mine / get the mod timed out (120 s) while it was getting somewhere goes on right there with the rest; it used
   * to count as "none here" and the companion walked to the next spot (12-24: oak forest to oak forest, four times).
   * -> { line } to send again, { done: true } when it has everything, null when nothing was gained.
   */
  timedOutGoing(name, fb, dh) {
    const me = String(name).toLowerCase(), from = this.jobStart?.get(me);
    if (fb.ok || !/timed? ?out/i.test(`${fb.error || ""}`) || from?.cmd !== fb.command) return null;
    const m = /^(mine|get|collect|gather)\s+(?:minecraft:)?([a-z0-9_]+)(?:\s+(\d+))?/i.exec(fb.command), inv = this.bodyOf(name)?.inv;
    if (!m || !inv) return null;
    const now = this.minedCount(dh.item, inv), got = now - this.minedCount(dh.item, from.inv);
    if (got <= 0) return null;
    const asked = Number(m[3]) || 16, get = m[1].toLowerCase() === "get", left = get ? asked - now : asked - got;
    if (left <= 0) return { done: true, got };
    if (!this.woodTry(me, `more ${dh.item}`, 4)) return null;
    return { line: get ? fb.command : `${m[1]} ${m[2]} ${left}`, got, left };
  }
  gatherAvoid(extra = []) {
    let zones = [];
    try { zones = protectZones(this.store.life().places || []); } catch {}
    const work = (this.engine.workZones || []).filter((w) => w.until > Date.now()).map((w) => w.zone);
    return [...zones, ...work, ...extra].map((z) => ({ x: Number(z.x), z: Number(z.z), r: Number(z.r) || 8 }));
  }
  /**
   * v0.38 material planner: where to get n of item, the way a player would - pockets, a remembered chest (own, free,
   * base; never another companion's own), a friend nearby who is not busy with a hand job, then the resource map: the
   * best known spot (near, on this side of the water, not in a village / base / work zone, not one that failed lately)
   * -> steps [goto x z,] mine <block> <k> [, get <item> n] [, …after]. Returns { how: "pockets"|"chest"|"friend"|"map"|"",
   * steps, spot, note }. opts: { after: [], forBlocks, avoid: [{x, z, r}], noChest, noFriend }.
   */
  gatherPlan(name, item, n, opts = {}) {
    const mc = this.mc(), me = String(name).toLowerCase();
    const it = String(item || "").toLowerCase().replace(/^minecraft:/, "");
    const want = Math.max(1, Math.min(256, Number(n) || 16));
    if (mc.resPlanner === false || !it) return { how: "" };
    const have = this.carries(name, it);
    if (have >= want) return { how: "pockets" };
    const body = this.bodyOf(name) || this.posOf(name);
    if (!opts.noChest) {
      const slots = it === "log" || /_(log|stem)$/.test(it) ? "log" : it === "planks" || /_planks$/.test(it) ? "planks" : it === "cobblestone" || it === "stone" ? "stone" : it === "dirt" ? "dirt" : `=${it}`;
      const took = this.buildFromChest({ name, op: `gather|${it}`, count: want - have, slots, dim: body?.dim, x: body?.x, z: body?.z });
      if (took) return { how: "chest", note: took };
    }
    if (!opts.noFriend) {
      const lend = this.lender(name, (inv) => { const k = Object.keys(inv).find((id) => id === it || (it === "log" && /_(log|stem)$/.test(id)) || (it === "planks" && /_planks$/.test(id))); return k && inv[k] >= Math.min(8, want - have) ? [k, Math.min(inv[k], want - have)] : null; }, false);
      if (lend && !this.handBusy(lend.from) && !this.building?.has(String(lend.from).toLowerCase())) {
        this.engine.pushOp({ op: "give", from: lend.from, to: name, items: [[lend.item, lend.n]] });
        return { how: "friend", note: `${lend.from} → ${name}: ${lend.item} x${lend.n}` };
      }
    }
    if (!this.res || mc.resMap === false || !body || !Number.isFinite(body.x)) return { how: "" };
    const cands = this.res.find(it, body, { avoid: this.gatherAvoid(opts.avoid || []), max: Number(mc.resMaxDist ?? 320) || 320 });
    const c = cands.find((x) => !x.across) || cands[0];
    if (!c) return { how: "" };
    // how many source blocks: planks 4 per log, sticks 8, a chest 2 logs, a table 1; the rest one for one (8-64)
    const per = /_planks$|^planks$/.test(it) ? 4 : it === "stick" ? 8 : it === "chest" ? 0.5 : 1;
    const k = Math.max(8, Math.min(64, Math.ceil(Math.ceil((want - have) / per) / 8) * 8));
    const steps = [];
    if (c.dist > 16) steps.push(`goto ${c.x} ${c.z}`);
    steps.push(mineLine(it, c.block, k));
    if (needsMaking(it, c.block) && opts.make !== false) steps.push(`get ${it} ${want}`);
    steps.push(...(opts.after || []));
    this.gathers.set(me, { item: it, block: c.block, x: c.x, z: c.z, dim: c.dim, steps: steps.slice(), at: Date.now(), forBlocks: Boolean(opts.forBlocks), want: k });
    this.engine.log("hub", `${name}: needs ${want} ${it} -> known spot ${c.block} x${c.count} at ${c.x} ${c.z} (${c.dist} blocks${c.across ? ", across water" : ""}) -> ${steps.join(" ; ")}`);
    return { how: "map", steps, spot: c };
  }
  /** v0.38: a get / mine that failed or got nowhere: that spot is left out for a while and the planner tries elsewhere. */
  /** v0.38.1: a get / mine report that means "none (more) of it here" (failed, or finished partly with "relocate"). */
  dryHere(fb) {
    const m = /^(?:get|mine|collect|gather)\s+(?:minecraft:)?([a-z0-9_]+)(?:\s+(\d+))?\s*$/i.exec(fb?.command || "");
    if (!m || !sourcesFor(m[1])) return null;
    const why = `${fb.error || ""} ${fb.partial || ""}`;
    if (fb.ok && !/no more|within range|relocate|none left|nothing left/i.test(fb.partial || "")) return null;
    if (!fb.ok && !/reach|source|found|could ?n.t|timeout|timed out|nothing|none|no matching|within range|range|relocate|no .*(left|nearby|around)|stuck|unable|cannot|can't|failed to get/i.test(why)) return null;
    const got = Number(/mined (\d+)/i.exec(why)?.[1]) || 0;
    return { item: m[1].toLowerCase(), n: Math.max(1, (Number(m[2]) || 16) - got), why: why.trim() };
  }
  /** v0.42: a companion just got somewhere new (goto finished, the hub moved it). */
  arrived(name) { (this.arrivedAt ||= new Map()).set(String(name).toLowerCase(), Date.now()); }
  /**
   * v0.42: PlayerEngine's `mine` looks only into its block scanner's cache (BlockScanner: rescans every 80 ticks, chunk
   * by chunk) and fails on its first tick when that has nothing in range - "no matching block within range". Right
   * after a walk the cache still holds the old place: 12-03 18:28:50 Zuri reached the oak spot, `mine oak_log 12`
   * failed 1 s later, the hub marked the spot bad and sent it 69 blocks on, where the same happened, then off exploring.
   * A mine / get that fails like that within 15 s of arriving is sent again once after warmRetryMs (6 s), no call.
   */
  canWarmRetry(me, fb) {
    if (this.mc().warmRetry === false || fb?.ok) return false;
    if (!/^(?:mine|get|collect|gather)\s+\S+/i.test(fb.command || "")) return false;
    if (!/no matching block|no_target|within range|no .*in range/i.test(`${fb.error || ""} ${fb.partial || ""}`)) return false;
    const at = this.arrivedAt?.get(me) || 0;
    if (!at || Date.now() - at > 15_000) return false;
    return Date.now() - (this.warmTried?.get(`${me}|${fb.command}`) || 0) >= 3 * 60_000;
  }
  warmRetry(name, fb) {
    const mc = this.mc(), me = String(name).toLowerCase();
    if (!this.canWarmRetry(me,fb)) return false;
    const valid = this.turnGuard(me);
    this.warmTried ||= new Map();
    const key = `${me}|${fb.command}`;
    this.warmTried.set(key, Date.now());
    const c = this.embodied().find((x) => x.name.toLowerCase() === me);
    const line = fb.command;
    setTimeout(() => {
      if (!valid() || this.workHeld(me) || this.engine.workLinkQuiet) return;
      const job = String(this.jobs.get(me) || "");
      if (job && job !== line) return;                                   // it got something else to do meanwhile
      if (this.handBusy(c?.name || name) || this.building?.has(me)) return;
      this.note(me, line);
      this.engine.pushOp({ op: "cmd", name: c?.name || name, line, started: this.jobAt.get(me) });
      this.engine.log("hub", `${c?.name || name}: "${line}" again now that it has looked around the new place`);
    }, Number(mc.warmRetryMs ?? 6000) || 6000).unref?.();
    return true;
  }
  gatherRetry(name, fb, plan) {
    const mc = this.mc(), me = String(name).toLowerCase();
    if (mc.resPlanner === false) return null;
    const dh = this.dryHere(fb);
    if (!dh) return null;
    const it = dh.item, n = dh.n;
    const going = this.timedOutGoing(name, fb, dh);
    if (going) {
      const rest = (plan?.list || []).slice(), next = going.done ? rest.shift() : going.line;
      this.engine.log("hub", `${name}: "${fb.command}" ran out of time but got ${going.got} -> ${next ? `"${next}"` : "enough"}`);
      if (!next) { this.steps.delete(me); this.jobs.delete(me); return { text: QUIET("You have all of it."), usage: { prompt: 0, completion: 0 } }; }
      const src = plan?.source || this.lastSource.get(me) || "auto";
      this.steps.set(me, { list: rest, source: src, at: Date.now(), fails: 0, current: fb.command, total: rest.length + 1 });
      return this.serve(name, { reason: going.done ? "Got all of it; next step." : `Got ${going.got} so far; the rest is still here.`, command: next, message: "" }, { prompt: 0, completion: 0 }, null, { source: src, keepList: true });
    }
    const key = `${me}|${it}`;
    this.gatherTries ||= new Map();
    const tr = (this.gatherTries.get(key) || []).filter((t) => Date.now() - t < 10 * 60_000);
    if (tr.length >= 2) return null;
    tr.push(Date.now()); this.gatherTries.set(key, tr);
    const run = this.gathers.get(me), pos = this.posOf(name);
    const spot = pos || (run && run.item === it ? { x: run.x, z: run.z, dim: run.dim } : null);
    if (run?.item === it && this.res && spot && Math.hypot(spot.x - run.x, spot.z - run.z) <= 40)
      this.res.markBad(run.dim, it, run.x, run.z, (Number(mc.resBadMin ?? 30) || 30) * 60_000, dh.why);
    if (spot && this.res) this.res.markBad(spot.dim, it, spot.x, spot.z, (Number(mc.resBadMin ?? 30) || 30) * 60_000, dh.why || "failed");
    const g = this.gatherPlan(name, it, n, { after: (plan?.list || []).slice(), noFriend: true });
    if (g.how === "map") {
      const [first, ...rest] = g.steps;
      // v0.38.2: "current" is still the failed command: with the goto already as current, sameJob called the goto
      // "what it is already doing" and dropped it (11-29 00:20:46 and 00:24:40: Steve never left the roof)
      this.steps.set(me, { list: rest, source: plan?.source || this.lastSource.get(me) || "auto", at: Date.now(), fails: 0, current: fb.command, total: g.steps.length });
      this.jobs.set(me, fb.command);
      this.engine.add({ kind: "event", type: "note", text: `${name}: ${it} 여기선 못 구해서 아는 곳(${g.spot.x}, ${g.spot.z} · ${g.spot.dist}칸)으로 감` });
      return this.serve(name, { reason: `No ${it} reachable here; a known spot is ${g.spot.dist} blocks away.`, command: first, message: "" }, { prompt: 0, completion: 0 }, null, { source: plan?.source || "auto", keepList: true });
    }
    if (g.how === "chest") {
      this.steps.set(me, { list: [fb.command, ...(plan?.list || [])], source: plan?.source || "auto", at: Date.now(), fails: 0, current: "take", waitHand: true });
      this.engine.add({ kind: "event", type: "note", text: `${name}: ${it} 여기선 못 구해서 상자에서 꺼냄 (${g.note})` });
      return { text: QUIET("The hub is taking it out of a chest for you; the job goes on after that."), usage: { prompt: 0, completion: 0 } };
    }
    // v0.133.0: no other place is known -> it goes looking within the material range (once in 10 minutes), then goes on
    if (!g.how && mc.exploreMax !== 0 && !needsMaking(it) && this.res && mc.resMap !== false && pos && !this.building?.has(me) && this.woodTry(me, `explore ${it}`, 1)) {
      const src = plan?.source || this.lastSource.get(me) || "auto", again = /^(mine|get|collect|gather)/i.exec(fb.command)[1];
      const list = [`${again} ${it} ${again.toLowerCase() === "get" ? Number(/\s(\d+)\s*$/.exec(fb.command)?.[1]) || n : n}`, ...(plan?.list || [])];
      this.steps.set(me, { list, source: src, at: Date.now(), fails: 0, current: fb.command, total: list.length + 1 });
      this.engine.add({ kind: "event", type: "note", text: `${name}: 이 근처엔 ${it} 더 없어서 멀리 찾으러 감` });
      return this.serve(name, { reason: `No ${it} reachable here and no other place known; looking farther.`, command: `explore for ${it}`, message: "" }, { prompt: 0, completion: 0 }, null, { source: src, keepList: true });
    }
    return null;
  }
  /**
   * v0.38.1: a command report read from the game log. 11-29 00:13:03 Alex's "mine oak_log 64 FAILED … no matching
   * block within range" queued together with a (turn) note; the mod asked once with the newest event and the report
   * never reached the hub - Alex stood there. If the mod has not passed it on within 6 s and the job is still that
   * command, a "none here" report goes to the planner (op cmd + steps), no model call.
   */
  logFeedback(name, text) {
    const c = this.embodied().find((x) => x.name.toLowerCase() === String(name).toLowerCase());
    const fb = parseFeedback(text);
    if (!c || !fb) return;
    const key=c.name.toLowerCase();
    if (!fb.ok && this.jobs.get(key)===fb.command) {
      if (this.workResult(c.name,fb.command,false,undefined,fb.error)) return;
      this.rememberBlocked(key,fb.command);
    }
    if (fb.ok && !fb.partial && !this.dryHere(fb)) {
      const started = this.jobAt.get(c.name.toLowerCase());
      setTimeout(() => {
        if (this.jobAt.get(c.name.toLowerCase()) !== started) return;
        // The mod can label the replaced job's callback with the new command. Do not accept that as success.
        if (Date.now() - (started || 0) < 4000 && this.engine.bodyBusy?.(c.name) !== false) return;
        if (/^goto\b/i.test(fb.command) && !this.walkArrived(c.name, fb.command)) return;
        // Keep verifyGets' guarantee: a reported craft is not completion unless the result really exists.
        const get = /^get\s+(?:minecraft:)?([a-z0-9_]+)(?:\s+(\d+))?$/i.exec(fb.command);
        if (get && this.mc().verifyGets !== false) {
          const b = this.bodyOf(c.name), id = get[1].toLowerCase(), have = Number(b?.inv?.[id] ?? b?.inv?.[`minecraft:${id}`]) || 0;
          if (have < (Number(get[2]) || 1) && !(b?.armor || []).includes(id)) return;
        }
        const me = c.name.toLowerCase(), plan = this.steps.get(me);
        if (this.jobs.get(me) !== fb.command || this.isDismissed(me) || this.handBusy(me) ||
            this.jobEnded?.get(me) === fb.command || (this.engine.leftAt && started <= this.engine.leftAt)) return;
        if (!plan?.list?.length && /^(meat|hunt|kill|attack)\b/i.test(fb.command)) {
          (this.jobEnded ||= new Map()).set(me,fb.command);
          if (plan && !plan.waitBuild && !plan.waitHand) { this.planFinished(me,plan,fb.command); this.steps.delete(me); }
          return;
        }
        this.workResult(c.name,fb.command,true);
        this.finishCommand(c.name,fb.command,"game log");
      }, Number(this.mc().logFbWaitMs ?? 1200)).unref?.();
      return;
    }
    if (this.mc().resPlanner === false || !this.dryHere(fb)) return;
    const me = c.name.toLowerCase(), at = Date.now(), valid = this.turnGuard(c.name);
    setTimeout(() => {
      if (!valid(true) || this.workHeld(me) || this.engine.workLinkQuiet) return;
      const seen = this.fbSeen?.get(me);
      if (seen && seen.cmd === fb.command && seen.at >= at - 1000) return;            // the mod passed it on
      if (String(this.jobs.get(me) || "") !== fb.command || this.handBusy(c.name) || this.building?.has(me)) return;
      if (this.warmRetry(c.name, fb)) { (this.logHandled ||= new Map()).set(me, { cmd: fb.command, at: Date.now() }); this.engine.log("hub", `${c.name}: "${fb.command}" failed right after arriving (read from the game log) -> again in a few seconds`); return; }
      const dh = this.dryHere(fb);
      const going = this.timedOutGoing(c.name, fb, dh);   // v0.133.0
      if (going?.line) {
        (this.logHandled ||= new Map()).set(me, { cmd: fb.command, at: Date.now() });
        this.note(me, going.line);
        this.engine.pushOp({ op: "cmd", name: c.name, line: going.line });
        this.engine.log("hub", `${c.name}: "${fb.command}" ran out of time but got ${going.got} (read from the game log) -> "${going.line}"`);
        return;
      }
      if (going?.done && this.steps.get(me)?.list?.length) { void this.advancePlanned(c.name, fb.command, "pockets"); return; }
      const ps = this.posOf(c.name);
      if (ps && this.res) this.res.markBad(ps.dim, dh.item, ps.x, ps.z, (Number(this.mc().resBadMin ?? 30) || 30) * 60_000, dh.why);
      const g = this.gatherPlan(c.name, dh.item, dh.n, { noFriend: true, after: (this.steps.get(me)?.list || []).slice() });
      if (g.how !== "map") return;
      const [first, ...rest] = g.steps;
      this.steps.set(me, { list: rest, source: this.lastSource.get(me) || "auto", at: Date.now(), fails: 0, current: first, total: g.steps.length });
      this.note(me, first);
      (this.logHandled ||= new Map()).set(me, { cmd: fb.command, at: Date.now() });
      this.engine.pushOp({ op: "cmd", name: c.name, line: first });
      this.engine.add({ kind: "event", type: "note", text: `${c.name}: ${dh.item} 여기선 없어서 아는 곳(${g.spot.x}, ${g.spot.z} · ${g.spot.dist}칸)으로 감` });
      this.engine.log("hub", `${c.name}: "${fb.command}" failed (read from the game log, the mod did not pass it on) -> ${g.steps.join(" ; ")}`);
    }, Number(this.mc().logFbWaitMs ?? 6000)).unref?.();
  }
  // Ignore conversational turns while checking the job generation of a completed operation.
  retireWork(me,id) {
    if (!id) return;
    (this.closedOps ||= new Set()).add(me+"|"+id);
    if (this.closedOps.size > 256) this.closedOps.delete(this.closedOps.values().next().value);
  }
  // A result can be missing from the event file even when the server completed the operation.
  // Match both the actor and the live operation. Never move the normal event cursor past other messages.
  recoverWork(cur) {
    if (!Array.isArray(cur.work?.results)) return;
    for (const ev of cur.work.results) {
      const me = String(ev.name || "").toLowerCase();
      if (!ev.op || !ev.id || ev.at > cur.at || this.isDismissed(me)) continue;
      const work = ev.kind === "build" ? this.building?.get(me) :
        ev.kind === "commandDone" ? this.sentCommands?.get(me) : this.hands.get(me);
      if (!work || work.id !== Number(ev.op) || work.recovered === ev.id ||
          (work.kind && ev.kind !== work.kind && ev.kind !== "dispatchFailed")) continue;
      if (ev.kind === "commandDone" && (this.jobs.get(me) !== ev.line || ev.started !== this.jobAt.get(me))) continue;
      this.engine.onReport(ev);
      work.recovered = ev.id;
      (this.engine.recoveredEvents ||= new Set()).add(ev.id);
      if (this.engine.recoveredEvents.size > 128) this.engine.recoveredEvents.delete(this.engine.recoveredEvents.values().next().value);
      this.engine.log("hub", ev.name + ": result recovered from game state " + ev.kind + " #" + ev.op);
    }
  }
  stopWaiting(name, reason, op, countFailure = true) {
    const me = name.toLowerCase(), p = this.steps.get(me);
    const h = this.hands.get(me), b = this.building?.get(me);
    if (op && h?.id !== op && b?.id !== op && p?.handId !== op && p?.buildId !== op && this.sentCommands?.get(me)?.id !== op) return;
    const ownsPlan = !op || p?.handId === op || p?.buildId === op || this.sentCommands?.get(me)?.id === op ||
      (p?.waitHand && !p.handId && h?.id === op) || (p?.waitBuild && !p.buildId && b?.id === op);
    const label = (ownsPlan && p?.current) || h?.kind || this.jobs.get(me) || "작업";
    if (countFailure && ownsPlan && this.workResult(name,label,false,op || this.jobAt.get(me) || p?.at,reason)) return;
    if (ownsPlan) this.rememberBlocked(me,label);
    if (op) this.retireWork(me,op);
    if (op && h?.id === op) this.hands.delete(me);
    if (op && b?.id === op) this.building.delete(me);
    if (op && this.sentCommands?.get(me)?.id === op) this.sentCommands.delete(me);
    if (ownsPlan) { this.steps.delete(me); this.singleWait.delete(me); }
    if (ownsPlan && this.jobs.get(me) === label) (this.jobEnded ||= new Map()).set(me,label);
    this.engine.add({kind:"event",type:"note",text:name + ": " + label + " 중단 · " + reason});
    this.engine.log("hub", name + ": stopped waiting for " + label + " #" + (op || "-") + " (" + reason + "), remaining " + (p?.list || []).join("; "));
  }
  // An inventory match alone can be a gift, a partial batch or an item the bot already owned.
  crafted(h, inv) {
    const before = h.before;
    if (!before || !inv || !h.output || !h.n) return false;
    const count = (bag,id) => Number(bag[id] ?? bag["minecraft:" + id]) || 0;
    const wood = bag => { const w = woodOf(bag); return w.planks + 4*w.logs; };
    if (h.take) return count(inv,h.output)-count(before,h.output) >= h.n;   // v0.133.0
    if (h.output==="smoker") return count(inv,"smoker")-count(before,"smoker")>=h.n &&
      count(before,"furnace")-count(inv,"furnace")>=h.n && woodOf(before).logs-woodOf(inv).logs>=4*h.n;
    const bed = h.output.endsWith("_bed"), wool = h.output.replace(/_bed$/, "_wool");
    return count(inv,h.output)-count(before,h.output) >= h.n &&
      wood(before)-wood(inv) >= (bed ? 3 : h.output==="crafting_table" ? 4 : h.output.endsWith("_slab") ? 0.5 : 8)*h.n &&
      (!bed || count(before,wool)-count(inv,wool) >= 3*h.n);
  }
  watchOperation(c, cur, body, p) {
    const me = c.name.toLowerCase(), now = Date.now();
    const build = this.building?.get(me), h = this.hands.get(me);
    const work = h || build;
    if (p?.ready || this.planAdvancing?.has(me)) return;
    const waiting = p?.waitHand || p?.waitBuild;
    if (!work?.id) {
      if (waiting && !work && !(this.sortRetry?.has(me) && !this.sortRetry.get(me).done)) {
        p.orphanAt ||= p.handAt || p.at || now;
        if (now-p.orphanAt >= 15000) this.stopWaiting(c.name,"진행 중인 작업과 완료 기록을 찾지 못했어요",p.handId || p.buildId);
      }
      return;
    }
    if (!work.at || cur.at <= work.at || work.quiet || work.at <= (this.engine.leftAt || 0)) return;
    const age = now-work.at, server = Array.isArray(cur.work?.active);
    const live = server && cur.work.active.find(a => Number(a.op) === work.id && String(a.name).toLowerCase() === me);
    const read = cur.opsRead == null || cur.opsRead >= work.id;
    if (live) {
      work.absentAt = 0;
      const progress = [live.progress,body.x,body.y,body.z].join("/");
      if (work.lastProgress !== progress) { work.lastProgress = progress; work.progressAt = now; }
      work.status = now-work.progressAt >= 30000 ? "게임에서 진행 중 · 변화 확인 중" : "게임에서 진행 중";
      work.activeAt = work.progressAt;
      return;
    }
    if (!read) {
      work.status = "게임 수신 대기";
      if (age > 65000) this.stopWaiting(c.name,"게임에서 명령을 받지 못했어요",work.id);
      return;
    }
    work.status = "완료 확인 중";
    work.absentAt ||= now;
    if (h?.kind === "craft" && age >= 5000 && this.crafted(h,body.inv)) {
      this.engine.log("hub",c.name + ": verified craft #" + h.id + " from ingredients and output");
      this.confirmHand({name:c.name,op:h.id,at:cur.at},h,"(craft done) inventory");
      return;
    }
    // The mod's busy flag does not include server-side farming, builds or fishing.
    // On legacy relays only bound instant recipes; other hands have their own execution limits.
    if ((server && now-work.absentAt >= 15000) || (h?.kind === "craft" && age >= 45000))
      this.stopWaiting(c.name,"완료를 확인할 수 없어 다음 단계를 보류했어요",work.id);
  }
  sendPlanned(name, line, started) {
    const me = name.toLowerCase();
    const id = this.engine.pushOp({op:"cmd",name,line,started});
    if (id === 0) { this.stopWaiting(name,"게임에 명령을 전달하지 못했어요"); return false; }
    if (id) (this.sentCommands ||= new Map()).set(me,{id,line,started});
    return true;
  }
  readyStep(me, kind, at) {
    const valid = this.turnGuard(me), version = this.jobVersions?.get(me), job = this.jobs.get(me);
    return {at:Number(at) || Date.now(), kind, valid:() => valid() && version === this.jobVersions?.get(me) && job === this.jobs.get(me)};
  }
  // Completion is a game event. The mod may never ask about the matching conversation note.
  confirmHand(ev, hand, text) {
    const me = String(ev.name || "").toLowerCase(), p = this.steps.get(me);
    const hn = HAND_NOTE_RE.exec("Info: [hub] " + text);
    if (!hn || !ev.op || !hand?.id || Number(hand.id) !== Number(ev.op) ||
        (hn[1] === "fishing" ? "fish" : hn[1]) !== hand.kind || hand.quiet) return false;
    if (p?.handId && Number(p.handId) !== Number(ev.op)) return true;
    if (hand.kind === "craft" && ev.ok && hand.output && (ev.item !== hand.output || Number(ev.n) < hand.n)) {
      this.stopWaiting(ev.name,"요청한 제작 수량을 확인하지 못했어요",hand.id);
      return true;
    }
    this.retireWork(me,hand.id);
    if (this.hands.get(me) === hand) this.hands.delete(me);
    if (hand.kind === "sort" && ev.lack && this.sortRetry?.has(me)) return false;
    const goal = p?.current || (hand.kind==="craft" && hand.output ? "craft "+hand.output : hand.kind);
    if (this.workResult(ev.name,goal,hn[2]==="done",hand.id,ev.reason)) return true;
    if (hn[2] === "done" && p?.waitHand && p.list?.length && !p.waitBuild &&
        !(hn[1] === "come" && this.orders.get(me)?.phase === "reporting")) {
      p.ready = this.readyStep(me, hn[1], ev.at);
      this.receipts?.delete(me + "|" + hn[1]);
      this.engine.log("hub", ev.name + ": confirmed " + hn[1] + " " + ev.op + ", next step on fresh inventory");
      return true;
    }
    // A missed final/failure note must not hold this bot busy for minutes.
    if (p?.waitHand && !p.waitBuild) {
      if (hn[2] === "done") this.planFinished(me,p,p.current);
      this.steps.delete(me);
    }
    return false;
  }
  finishCommand(name,job,via) {
    const me=name.toLowerCase(), plan=this.steps.get(me);
    if (this.jobs.get(me)!==job || plan?.waitHand || plan?.waitBuild || this.handBusy(me)) return;
    if (plan?.list?.length) { void this.advancePlanned(name,job,via); return; }
    (this.jobEnded ||= new Map()).set(me,job);
    this.sentCommands?.delete(me); this.singleWait.delete(me);
    if (plan && plan.current===job) { this.planFinished(me,plan,job); this.steps.delete(me); }
  }
  /** Run a known next step directly. Neither the mod's conversation queue nor an LLM is needed. */
  async advancePlanned(name, command, via, handDone = false) {
    const me = name.toLowerCase(), p = this.steps.get(me);
    if ((!handDone && String(this.jobs.get(me) || "") !== command) || !p?.list?.length || (p.waitHand && !handDone) || p.waitBuild || this.handBusy(name) || this.building?.has(me)) return false;
    const started = this.jobAt.get(me);
    const revision = this.jobVersions?.get(me) || 0;
    if (this.planAdvancing?.has(me)) return false;
    (this.planAdvancing ||= new Set()).add(me);
    try {
      if (handDone) { p.waitHand = false; delete p.ready; delete p.handId; delete p.buildId; delete p.handAt; delete p.orphanAt; }
      const next = p.list.shift();
      if (/^goto\b/i.test(command)) this.arrived(name);   // v0.42.1: the mod's block scanner has not looked around yet
      (this.jobEnded ||= new Map()).set(me, command);
      if (!handDone) (this.logHandled ||= new Map()).set(me, { cmd: command, at: Date.now() });
      this.stats.fromSteps = (this.stats.fromSteps || 0) + 1;
      const direct = { source: p.source, keepList: true, beforeNote: () => this.steps.get(me) === p && (this.jobVersions?.get(me) || 0) === revision };
      const result = await this.serve(name, { reason: `Next planned step (after ${command}).`, command: next, message: "" }, { prompt: 0, completion: 0 }, null, direct);
      const answer = extractJson(result.text);
      // settle() may have awaited furnace preparation; a new player job takes precedence.
      if (this.steps.get(me) !== p || (direct.notedVersion !== undefined && this.jobVersions?.get(me) !== direct.notedVersion) || (this.jobAt.get(me) !== started && this.jobs.get(me) !== answer?.command)) return false;
      if (answer?.command && !this.sendPlanned(name,answer.command,this.jobAt.get(me))) return false;
      this.engine.log("hub", `${name}: ${via} completed "${command}" -> next planned step directly, no AI: ${answer?.command || next}`);
      return true;
    } catch (e) {
      if (this.steps.get(me) === p && !p.waitHand && !p.waitBuild && (this.jobVersions?.get(me) || 0) === revision)
        this.stopWaiting(name,"다음 단계를 시작하지 못했어요");
      this.engine.log("hub", `${name}: direct plan step failed: ${e.message}`); return false;
    }
    finally { this.planAdvancing.delete(me); }
  }
  walkArrived(name, command, body = this.bodyOf(name)) {
    const m = /^goto\s+(-?\d+)\s+(-?\d+)(?:\s+(-?\d+))?\s*$/i.exec(command);
    if (!m || !body || !Number.isFinite(body.x)) return false;
    if (m[3] === undefined && /^(mine|chop|get|collect|gather)\b/i.test(this.steps.get(String(name).toLowerCase())?.list?.[0] || "") &&
        Math.hypot(body.x - Number(m[1]), body.z - Number(m[2])) <= 6) return true;
    if (body.blockedGoal?.[0] === Number(m[1]) && body.blockedGoal[2] === Number(m[3] ?? m[2]) &&
        body.blockedGoal[1] === (m[3] === undefined ? null : Number(m[2]))) return false;
    return Math.hypot(body.x - Number(m[1]), body.z - Number(m[3] ?? m[2])) <= 3 && (m[3] === undefined || Math.abs(body.y - Number(m[2])) <= 2);
  }
  /**
   * v0.66.2 (12-14 17:51-17:53 Zero: "goto -142 63 101" = the floor block of its own hut; the path-finder cannot stand
   * inside a block and wandered "failed to make progress" for 2 minutes): a goto into a known house stands ON its floor.
   */
  houseUnder(x, z, dim = "") {
    if (this.engine.worldAsk) return null;   // v0.134.0: a new world without its save yet: the known houses stand in another one
    for (const pl of this.store.life?.()?.places || []) {
      const b = houseBox(pl);
      if (!b || !pl.house || (dim && pl.dim && pl.dim !== dim)) continue;
      if (x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1) return { pl, b };
    }
    return null;
  }
  gotoStand(name, part) {
    const m = /^goto\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)\s*$/i.exec(String(part || ""));
    if (!m || this.mc().gotoStand === false) return part;
    const x = Number(m[1]), y = Number(m[2]), z = Number(m[3]);
    const h = this.houseUnder(x, z, this.bodyOf(name)?.dim || "");
    // v0.164.0 (12-27 15:00-15:50 Alex, Steve, Noor): the model takes the house's corner ("goto -137 62 65") for the
    // house. That is a wall: the walk pushed against it until the hub ended it or moved the companion outside.
    const room = h && roomBox(h.pl), door = h?.pl.house?.door;
    if (room && y <= room.y0 + 2 && !(door && Number(door[0]) === x && Number(door[2]) === z) &&
        (((x === room.x0 || x === room.x1) && z >= room.z0 && z <= room.z1) || ((z === room.z0 || z === room.z1) && x >= room.x0 && x <= room.x1))) {
      const inside = `goto ${Math.floor((room.x0 + room.x1) / 2)} ${room.y0 + 1} ${Math.floor((room.z0 + room.z1) / 2)}`;
      this.engine.log("hub", `${name}: "${part}" is the wall of ${h.pl.name} -> "${inside}" (inside)`);
      return inside;
    }
    if (!h || y > h.b.y0) return part;
    const fixed = `goto ${x} ${h.b.y0 + 1} ${z}`;
    this.engine.log("hub", `${name}: "${part}" is the floor of ${h.pl.name} -> "${fixed}" (stand on it)`);
    return fixed;
  }
  /**
   * v0.66.2 (12-14 17:50-18:03 Zero walked back and forth for 15 minutes: "goto -142 101" ended after 2 s every time,
   * far from its hut - no path; the hub re-sent it twice, the model sent it again, and so on): a walk that keeps
   * stopping short after the hub's retries is finished with a jump to the place (like a stuck walk, gotoWatch).
   */
  requestLanding(name,job,x,y,z,dim,exactY) {
    const me=name.toLowerCase(), stamp=this.jobAt.get(me);
    const pending=(this.landings ||= new Map()).get(me);
    if (pending?.job===job && pending.stamp===stamp) return;
    const id=this.engine.pushOp({op:"tpPos",name,x,y,z,why:"goto",dim,exactY});
    this.landings.set(me,{id,job,stamp,at:Date.now()});
  }
  checkLanding(name,job,b,at) {
    const me=name.toLowerCase(), pending=this.landings?.get(me);
    if (!pending) return false;
    if (pending.job!==job || pending.stamp!==this.jobAt.get(me)) { this.landings.delete(me); return false; }
    if (at<=pending.at) return true;
    if (this.walkArrived(name,job,b)) {
      this.landings.delete(me);
      this.arrived(name);
      // v0.109.0 (12-24 21:34:39-21:38 Steve was put right next to the chest it walked to, but the walk went on for
      // three more minutes, round and round): the jump ends the walk.
      if (b.busy !== false && this.jobs.get(me) === job && this.jobEnded?.get(me) !== job) { this.endWalk(name, job, "position (jump)", "The hub brought you there because the way was blocked."); return true; }
      return false;
    }
    if (at-pending.at<15000) return true;
    this.landings.delete(me);
    if (b.busy) this.engine.pushOp({op:"cmd",name,line:"stop",started:-1});
    this.stopWaiting(name,"목적지 높이와 통로를 확인할 수 없어 이동을 중단했어요");
    (this.jobEnded ||= new Map()).set(me,job);
    this.engine.hubNote?.(name,"(goto failed) Could not safely reach "+job+". You are at "+[b.x,b.y,b.z].join(" ")+". Do not repeat the same target. For gathering nearby trees, chop from here.",0);
    return true;
  }
  /** At the place, but the path-finder keeps walking: the hub ends the walk and goes on with what was planned after it. */
  endWalk(name, job, via, why) {
    const me = name.toLowerCase();
    this.engine.pushOp({ op: "cmd", name, line: "stop", started: -1 });   // -1: its own report is not passed on
    (this.jobEnded ||= new Map()).set(me, job);
    if (this.steps.get(me)?.list?.length) void this.advancePlanned(name, job, via);
    else this.engine.pushOp({ op: "info", name, text: `Command feedback: @${job} finished running. (${why})` });
  }
  stopWalk(name,job,reason) {
    const me=name.toLowerCase();
    if (this.jobs.get(me)!==job || this.jobEnded?.get(me)===job || this.handBusy(me)) return;
    this.stopWaiting(name,reason);
    (this.jobEnded ||= new Map()).set(me,job);
    this.sentCommands?.delete(me);
    this.engine.pushOp({op:"cmd",name,line:"stop",started:-1});
    this.engine.hubNote?.(name,"(goto failed) No safe approach to "+job+". Do not repeat it. Pick another task or ask for an entrance.",0);
  }
  walkBlocked(c, job, b, cur) {
    const mc = this.mc();
    const m = /^goto\s+(-?\d+)(?:\s+(-?\d+))?(?:\s+(-?\d+))?\s*$/i.exec(job);
    if (!m || mc.allowTeleport === false || mc.gotoUnstick === false || mc.walkBlockedTp === false) return false;
    if (b.dim && cur.dimension && b.dim !== cur.dimension) return false;
    const tx = Number(m[1]), tz = Number(m[3] ?? m[2]);
    let ty = m[3] !== undefined ? Number(m[2]) : null;
    const h = this.houseUnder(tx, tz, b.dim || cur.dimension || "");
    if (h && (ty === null || ty <= h.b.y0)) ty = h.b.y0 + 1;
    const d = Math.round(Math.hypot(b.x - tx, b.z - tz));
    if (this.walkArrived(c.name,job,b)) return false;
    this.requestLanding(c.name,job,tx,ty ?? Math.max(-60,Math.floor(b.y)),tz,b.dim || cur.dimension || "",ty!==null);
    this.engine.add({ kind: "event", type: "note", text: `${c.name}: 길을 못 찾고 ${d}칸 앞에서 계속 멈춰서 목적지로 순간이동 (${tx}, ${tz})` });
    this.engine.log("hub", `${c.name}: "${job}" kept stopping short (no path, ${d} blocks left) after the retries -> teleported there`);
    // Wait for tpPos confirmation before announcing arrival.
    return true;
  }
  // A group command belongs to its recipient, even if the mod never asks that bot to speak.
  recoverPrep(name,m,r) {
    const me=name.toLowerCase(), req=this.lastReq.get(me);
    const missed=this.along?.pending(me).find(n=>n.kind==="matchPrep" && n.meta?.matchId===m.id);
    if (!missed || Date.now()-missed.at < 12000 || r.recovered || !req?.messages ||
        Date.now()-req.at > 600000 || this.playerWaiting() || this.engine.worldAsk) return false;
    const messages=req.messages.map(x=>({...x}));
    const last=messages.findLast(x=>x.role==="user" && typeof x.content==="string");
    if (!last) return false;
    const payload=parseJsonMaybe(last.content), line="Info: [hub] (along:matchPrep)";
    last.content=payload && typeof payload==="object" ? JSON.stringify({...payload,userMessage:line}) : line;
    const guard=this.turnGuard(name);
    const current=()=>this.match.now===m && m.phase==="prep" && this.match.inMatch(me) &&
      Date.now()+5000 < m.at+m.prepMs && !this.engine.worldAsk;
    if (!current()) return false;
    this.along.take(me,"matchPrep");
    r.running=r.recovered=true;
    const ctx={name,valid:()=>current() && guard(true)};
    const run=async()=>{
      const extra=missed.text+" Return only the next work and its steps. No chat message.";
      const routine=this.mc().workerRoutine!==false;
      const result=await this.background(()=>this.call(routine ? this.workPrompt(req.character,name,extra) : this.prepare(messages,req.character,{extra}),req.body,routine ? "worker" : "main"));
      if (!result || !ctx.valid() || this.handBusy(me) || this.engine.bodyBusy(name)!==false || this.steps.get(me)?.list?.length) return;
      const raw=extractJson(result.text);
      const a=this.along.fix(name,routine ? this.workAnswer(raw) : tidy(raw),"matchPrep","own",missed.meta);
      if (!a.command && a.steps?.length) a.command=a.steps.shift();
      if (!a.command) return;
      const opts={source:"free"};
      const answer=await this.serve(name,{...a,message:""},result.usage,null,opts);
      const command=extractJson(answer.text)?.command;
      if (command && current() && guard() && opts.notedVersion===this.jobVersions?.get(me)) this.sendPlanned(name,command,this.jobAt.get(me));
    };
    void callFor.run(ctx,run).catch(e=>this.engine.log("hub",name+": prep recovery ended: "+(e?.message || "superseded")))
      .finally(()=>{r.running=false;this.endTyping(ctx)});
    return true;
  }
  async dispatchAssigned(c, plan, a) {
    const me = c.name.toLowerCase();
    if (!plan.guards?.get(me)?.(true) || a.speechOnly || a.later || this.match?.busy(me)) return;
    (plan.dispatched ||= new Set()).add(me);
    if (a.message) plan.answers[me] = {message:a.message, command:"", later:true, speechOnly:true};
    else delete plan.answers[me];
    const opts = {source:"player", direct:true, line:plan.key};
    try {
      const result = await this.serve(c.name, {...a, steps:a.steps || [], message:""}, {prompt:0, completion:0}, null, opts);
      const line = extractJson(result.text)?.command;
      if (line && plan.guards.get(me)() && opts.notedVersion === this.jobVersions?.get(me))
        this.sendPlanned(c.name,line,this.jobAt.get(me));
    } catch (err) { this.engine.log("hub", c.name + ": group step failed: " + err.message); }
  }
  assignedWatch(c) {
    const me = c.name.toLowerCase(), now = Date.now();
    if (this.handBusy(me) || this.planAdvancing?.has(me) || this.fixingNow?.has(me) || this.steps.get(me)?.ready) return false;
    // A later chat-only answer for someone else does not cancel a pending assignment.
    const plan = this.plans.findLast(p => p.source === "player" && now-p.at < 90_000 && p.guards?.has(me) &&
      (!p.done || p.dispatched?.has(me) || p.answers?.[me]?.command || p.answers?.[me]?.order || p.answers?.[me]?.decision));
    const a = plan?.answers?.[me];
    if (a && plan.done && !plan.servedBy.has(me) && !plan.dispatched?.has(me) && !a.speechOnly && !a.later &&
        (a.command || a.order?.do === "follow" || travelWords(plan.key)) && plan.guards.get(me)(true) &&
        (!plan.prefetch || plan.servedBy.size || (now-plan.at >= 8000 && this.playerLine?.text === plan.key)) &&
        !/^(decline|counter|later)$/.test(a.decision)) {
      void this.dispatchAssigned(c,plan,a);
      return true;
    }
    return false;
  }
  /** Fresh coordinates also confirm arrival when the mod drops the completion event entirely. */
  planWatch(cur) {
    if (!cur?.companions || Date.now() - (cur.at || 0) > 15_000) return;
    if (this.engine.worldAsk || (this.engine.leftAt && cur.at <= this.engine.leftAt)) return;
    this.recoverWork(cur);
    this.planWalkSeen ||= new Map();
    for (const c of this.embodied()) {
      const me = c.name.toLowerCase(), job = this.jobs.get(me) || "", p = this.steps.get(me);
      const b = cur.companions.find((x) => String(x.name).toLowerCase() === me);
      if (!b || this.isDismissed(me) || (b.dim && cur.dimension && b.dim !== cur.dimension)) { this.planWalkSeen.delete(me); continue; }
      this.watchOperation(c,cur,b,p);
      if (p && this.steps.get(me) !== p) continue;
      if (this.assignedWatch(c)) continue;
      if (p?.ready) {
        if (!p.ready.valid()) { this.steps.delete(me); continue; }
        if (cur.at >= p.ready.at) void this.advancePlanned(c.name, p.current || p.ready.kind, "game " + p.ready.kind, true);
        continue;
      }
      const get = /^get\s+(?:minecraft:)?([a-z0-9_]+)(?:\s+(\d+))?$/i.exec(job);
      if (p?.commandResult && p.commandResult.job === job && p.commandResult.started === this.jobAt.get(me) &&
          cur.at >= p.commandResult.at && !p.waitHand && !p.waitBuild && !this.handBusy(me)) {
        const r = p.commandResult;
        if (!get && !/^goto\b/i.test(job) && (b.busy === false || cur.at-r.started >= 4000)) {
          delete p.commandResult;
          this.finishCommand(c.name,job,"game command receipt");
          continue;
        }
      }
      const track = p || this.singleWait.get(me);
      const have = get && (Number(b.inv?.[get[1]] ?? b.inv?.["minecraft:" + get[1]]) >= (Number(get[2]) || 1) ||
        ((Number(get[2]) || 1) === 1 && b.armor?.includes(get[1])));
      const equip = /^equip\s+(?:minecraft:)?([a-z0-9_]+)$/i.exec(job);
      if (track && track.current === job && !track.waitHand && !track.waitBuild && b.busy === false &&
          cur.at > (this.jobAt.get(me) || 0) && (have || (equip && (b.armor?.includes(equip[1]) || b.hand===equip[1])))) {
        this.finishCommand(c.name,job,"inventory");
        continue;
      }
      // Do not wait forever on an idle body if the mod lost a plan callback. Retry only idempotent requests.
      if (track && track.current === job && !track.waitHand && !track.waitBuild && !this.handBusy(me) && this.jobEnded?.get(me) !== job &&
          !this.planAdvancing?.has(me) && !this.fixingNow?.has(me) && !this.engine.worldAsk &&
          /^(get|equip|eat_food|mine|collect|gather|smelt|food|pickup_drops|craft|cook|place|drop|give|deposit|use|harvest_farm|plant_farm)\b/i.test(job)) {
        if (track.idleJob !== job) { track.idleJob = job; track.retried = false; track.idleAt = 0; }
        if (b.busy !== false) track.idleAt = 0;
        if (b.busy === false) {
          track.idleAt ||= Date.now();
          const gap = Date.now() - track.idleAt;
          if (gap > 15000 && !track.retried && /^(get|equip|pickup_drops)\b/i.test(job) && !job.includes(";")) {
            track.retried = true;
            this.sendPlanned(c.name,job,this.jobAt.get(me));
          } else if (gap > 45000) {
            this.stopWaiting(c.name,"게임에서 45초 동안 진행이나 완료를 확인할 수 없었어요");
            this.engine.hubNote(c.name, "(stalled) No result for " + job + ". Check your inventory before retrying. Do not claim success. Remaining plan: " + track.list.join("; "),0);
          }
        }
      }
      if (!/^goto\b/i.test(job) || this.jobEnded?.get(me) === job || p?.waitHand || p?.waitBuild || this.handBusy(c.name) || this.building?.has(me)) { this.planWalkSeen.delete(me); continue; }
      if (this.checkLanding(c.name,job,b,cur.at)) continue;
      const leg=this.gotoSeen?.get(me);
      if (leg?.door && leg.job===job && leg.stamp===this.jobAt.get(me)) continue;
      const stamp = this.jobAt.get(me) || 0;
      let r = this.planWalkSeen.get(me);
      if (!r || r.stamp !== stamp || r.job !== job) { r = { job, stamp, near: 0 }; this.planWalkSeen.set(me, r); }
      if (this.walkArrived(c.name, job, b)) {
        r.nearSince ||= Date.now();
        if (++r.near >= 2 && Date.now() - stamp >= 1500) {
          if (p?.list?.length) {
            void this.advancePlanned(c.name, job, "position");
            continue;
          }
          if (b.busy === false) { this.finishCommand(c.name,job,"position"); continue; }
        }
        // v0.42.3: there, but the walk never ends - 12-04 13:26-13:32 Noor jumped in place for 6 minutes at
        // "goto 1870 67 1132" (the base's marker: a slab under a ceiling with one block of headroom; the path-finder
        // cannot stand there and keeps hopping - the "stairs bug"). After arriveLoopSec (8 s, 20 s before v0.109.0) the hub ends the walk.
        const loopMs = Math.max(6, Number(this.mc().arriveLoopSec ?? 8) || 8) * 1000;
        if (!r.ended && this.mc().arriveLoopSec !== 0 && b.busy !== false && Date.now() - r.nearSince >= loopMs && Date.now() - stamp >= loopMs) {
          r.ended = true;
          this.endWalk(c.name, job, "position (walk ended by the hub)", "You are there; the hub ended the walk because you kept hopping on the spot.");
          this.engine.log("hub", `${c.name}: at the end of "${job}" for ${Math.round((Date.now() - r.nearSince) / 1000)} s but still walking (hopping on the spot) -> walk ended`);
        }
      } else {
        r.near = 0; r.nearSince = 0;
        if (b.busy === false && Date.now() - stamp > 6000 && Date.now() - (r.retry || 0) > 10_000 && (r.tries || 0) < 2) {
          r.retry = Date.now(); r.tries = (r.tries || 0) + 1;
          this.engine.pushOp({ op: "cmd", name: c.name, line: job, started: stamp });
          this.engine.log("hub", `${c.name}: planned walk is idle before arrival -> sends "${job}" directly (retry ${r.tries}/2, no AI)`);
        } else if (b.busy === false && (r.tries || 0) >= 2 && !r.tp && Date.now() - (r.retry || 0) > 8_000) {
          // v0.66.2: both retries stopped short too -> the place cannot be reached on foot from here
          r.tp = true;
          if (!this.walkBlocked(c, job, b, cur)) this.stopWalk(c.name,job,"두 번 다시 걸었지만 목적지에 도착하지 못했어요");
        }
      }
    }
    this.match?.prepWatch?.(cur);
  }
  /** v0.38: the prompt line with the nearest known sources. */
  resourceLine(me) {
    if (!this.res || this.mc().resMap === false) return "";
    const pos = this.posOf(me?.name || me);
    if (!pos || !Number.isFinite(pos.x)) return "";
    const rows = this.res.nearText(pos, undefined, { avoid: this.gatherAvoid() });
    return rows.length ? `- Known places for materials (seen by you all lately; not in a base, village or work area): ${rows.join("; ")}. Far ones: \`goto x z\` first, then mine there.` : "";
  }
  selfLoopOn() { return this.mc().selfCheck !== false; }
  /**
   * v0.37.2: a block job (fill) ran out of blocks. 11-28 23:26 the fill stopped short and "get dirt" was left to a
   * hub note the model often never saw (player first). Now without a model call: blocks from a chest, else a friend who
   * is not on a block job lends some, else the companion goes and mines them (the marked area is kept as a work zone
   * while it digs, so it does not take the dirt from right next to the hole); the paused job waits and goes on.
   */
  blocksNeed(ev) {
    const mc = this.mc();
    if (mc.blocksGather === false || ev.mode !== "fill") return "";
    const me = String(ev.name || "").toLowerCase();
    this.needAt ||= new Map();
    const key = `${me}|${ev.op}`;
    if (Date.now() - (this.needAt.get(key) || 0) < 45_000) return "";
    this.needAt.set(key, Date.now());
    const want = Math.max(8, Math.min(256, Number(ev.count) || 32));
    const plain = !ev.to || /\bor\b|dirt|cobble/.test(String(ev.to));
    const body = this.bodyOf(ev.name);
    const took = this.buildFromChest({ name: ev.name, op: `${ev.op}|fill`, count: want, slots: plain ? "dirt|=cobblestone|=cobbled_deepslate|=netherrack" : String(ev.to).split(/\s+/)[0], dim: body?.dim, x: body?.x, z: body?.z });
    if (took) { this.engine.add({ kind: "event", type: "note", text: `${ev.name}: 메울 흙이 모자라서 상자에서 꺼내 옴 (${took})` }); return "chest"; }
    const ids = plain ? ["dirt", "cobblestone", "cobbled_deepslate", "netherrack", "coarse_dirt"] : [String(ev.to).split(/\s+/)[0]];
    const lend = this.lender(ev.name, (inv) => { for (const id of ids) if ((inv[id] || 0) >= 8) return [id, Math.min(inv[id], want)]; return null; }, false);
    if (lend && !(this.hands.get(String(lend.from).toLowerCase())?.kind === "blocks")) {
      this.engine.pushOp({ op: "give", from: lend.from, to: ev.name, items: [[lend.item, lend.n]] });
      this.engine.add({ kind: "event", type: "note", text: `${lend.from} → ${ev.name}: ${lend.item} x${lend.n} (메우기 재료 나눠 줌)` });
      return "friend";
    }
    const item = plain ? "dirt" : ids[0];
    const n = Math.min(64, want);
    const op = this.blockOpsSent?.get(me);
    if (op?.box) this.engine.addWorkZone?.(op.box, 20 * 60_000);
    // v0.38: one fetch per job and material: a friend on the same fill waits for it instead of going too
    const box = op?.box ? JSON.stringify(op.box) : "";
    for (const [k, g] of this.gathers) if (k !== me && g.forBlocks && g.item === item && g.box === box && Date.now() - g.at < 5 * 60_000) { this.engine.log("hub", `${ev.name}: ${k} is already fetching ${item} for this job -> waits`); return "waits"; }
    const g = this.gatherPlan(ev.name, item, n, { forBlocks: true, noChest: true, noFriend: true, make: false });
    if (g.how === "map") {
      this.gathers.get(me).box = box;
      this.engine.pushOp({ op: "cmd", name: ev.name, line: g.steps[0], forBlocks: true, item, want: n });
      this.note(me, g.steps[0]);
      this.engine.add({ kind: "event", type: "note", text: `${ev.name}: 메울 ${item}이 모자라서 아는 곳(${g.spot.x}, ${g.spot.z} · ${g.spot.dist}칸)에서 ${n}개 캐 올게요` });
      return "mine";
    }
    this.engine.pushOp({ op: "cmd", name: ev.name, line: `mine ${item} ${n}`, forBlocks: true, item, want: n });
    this.engine.add({ kind: "event", type: "note", text: `${ev.name}: 메울 ${item}이 모자라서 떨어진 데서 ${n}개 캐 올게요 (구역 근처는 안 파요)` });
    this.engine.log("hub", `${ev.name}: fill needs ${ev.count} ${ev.to} -> mine ${item} ${n} (no chest / friend had them)`);
    return "mine";
  }
  async selfCheck({ name, me, character, messages, body, fb, user, source, idle = 0, said = "", owed = false }) {
    if (!said && this.arrivalUntil.get(me) > Date.now()) return quietTurn();
    if (this.company(me) && !this.steps.get(me)?.list?.length) return null;
    if (this.moments.social.paired(me) || this.moments.social.waits.has(me) || this.moments.resting(me) || this.moments.social.question?.k===me) return quietTurn();
    const mc = this.mc();
    if (!this.selfLoopOn() || (source === "player" && !idle) || this.handBusy(name) || this.building?.has(me)) return null;
    const now = Date.now();
    const lastUser = [...(this.engine.session?.entries || [])].reverse().find((e) => e.kind === "user");
    const quietSince = this.playerLine?.at || lastUser?.t || this.engine.session?.startedAt || now;
    // v0.66.1 (12-13 run: 30 % of idle nudges and many finished jobs ended in nothing while the player chatted): with
    // playerFirst the call is dropped the moment the player speaks, so a short quiet gap is enough; a check that is
    // skipped or dropped for the player's sake is owed and comes back as soon as the player pauses (idleWatch)
    const gap = mc.playerFirst === false ? 20_000 : owed ? 6_000 : 12_000;
    if (now - quietSince < gap) { this.owe(name, { why: "talk", said }); return null; }   // the player is talking: their turn
    const afk = Math.max(0, Number(mc.selfCheckAfkMin ?? 45) || 0);
    if (afk && now - quietSince > afk * 60_000) { this.engine.log("hub", `${name}: self check skipped (${user} quiet for ${Math.round((now - quietSince) / 60000)} min)`); return null; }
    this.selfChecks ||= new Map();
    const rec = this.selfChecks.get(me) || { at: 0, hour: [], last: [] };
    rec.hour = rec.hour.filter((t) => now - t < 3_600_000);
    const cap = Math.max(1, Number(mc.selfCheckPerHour ?? 20) || 20);
    if (now - rec.at < (owed ? 15_000 : 40_000) || rec.hour.length >= cap) return null;
    rec.at = now; rec.hour.push(now); this.selfChecks.set(me, rec);
    const c = character || this.embodied().find((x) => x.name.toLowerCase() === me);
    const help={};
    if (!said && this.sunTurn(c,help)) {
      this.owed?.delete(me);
      return this.serve(name,help,{},null,{source:"free"});
    }
    const helper = c && !independent(this.modeFor(c));
    const past = rec.last.length ? ` Your last self checks (oldest first, do not go round in circles): ${rec.last.map((r) => `after \`${r.after}\` -> \`${r.next || "rest"}\``).join("; ")}.` : "";
    const following = /^follow\b/i.test(this.jobs.get(me) || "");
    const recovery = this.store.saveMeta?.[this.store.config.world]?.workHolds?.[me]?.recovery;
    const avoided = recovery?.failed?.filter(x=>x.until>now).map(x=>x.key.split("|").pop()) || [];
    const reset = !said && idle && avoided.length ? " Your previous action failed. Choose a different activity, away from " + JSON.stringify(avoided) + ". " : "";
    const opening = said
      ? `YOU SAID IT - a moment ago you told the others "${String(said).slice(0, 200)}", but nothing started it and you are standing still. Do exactly that now: "command" = its first step, "steps" = the rest. If it cannot be done right now (missing tools, too far, already done), "command":"" and "rest":true - and say nothing.`
      : idle
      ? `IDLE CHECK - ${following ? `you have only been tagging along behind ${user} for ${Math.round(idle / 1000)} s; ${user} did not ask you to stay close` : `you have been standing around with nothing to do for ${Math.round(idle / 1000)} s`}${fb.command && fb.command !== "nothing" ? ` (last job: \`${fb.command}\`)` : ""}. ${user} gave you no new orders. Friends playing together do not stand next to each other waiting - pick something worth doing and start it now. Not \`follow\` (that is standing around too), unless ${user} is fighting, hurt, in the dark or clearly heading somewhere and wants company.`
      : `SELF CHECK - ${user} gave you no new orders and your own job just finished: \`${fb.command}\`${fb.result ? ` (${fb.result})` : ""}${fb.partial ? ` - partly: ${fb.partial}` : ""}.`;
    const roaming = this.roams(me);
    const sunlit = this.engine.packProfile?.()?.id === "sunlit";
    const extra = `${opening}${reset} ${sunlit ? "Sunlit Valley priorities: harvest ripe crops, water dry farmland, pick fruit, care for livestock, fish or process produce. Never default to coal or suggest an ore contest. " : ""}${roaming ? "You are playing independently. No follow, follow_grab or edits around the player. " : ""}${this.lavaFishLine(name) ? this.lavaFishLine(name) + " " : ""}Think like a player who has a plan of their own, then act:
1. What did that give you? Look at your pockets (listed above) and at what you are working towards: your personal project and its milestones, or what you set out to do in free time.
2. What does the next step need? Enough materials -> do the next real step (build, craft, smelt, place, put things into your chest, set up the farm …). Not enough -> gather more, with counts (\`get oak_log 16\`, \`mine iron_ore 8\`${roaming ? "" : `, \`follow_grab …\` while staying near ${user}`}). A milestone that is done now -> "project":{"done":[n]}; the whole project done -> "project":{"finish":true}, and pick a new one that fits you ("project":{"set":…,"parts":[…]}).
3. "command" = the next step, "steps" = the 2-5 after it, in order.${!helper && mc.freeActivities !== false ? " You can also choose one standalone visit, ask_peer, swap_with, invite_peer, share_snack, join_fishing, revisit or take_break with no steps. Let your character and bonds guide your choice." : ""}
4. "message" is normally "". One short line only when it is worth telling the person involved, including another companion (a milestone done, something cool you found, you need help or an item).
Only when nothing useful is left: "command":"" and "rest":true.${helper ? ` You are ${user}'s helper: if nothing of yours needs doing, \`follow ${user}\` instead of resting far away.` : ""} Do not start again what just failed or got nowhere.${past}`;
    this.stats.selfChecks = (this.stats.selfChecks || 0) + 1;
    let r;
    const project = this.store.life?.()?.projects?.[me];
    // Leave completion and selection of a new project to the main model.
    const continuation = !idle && project?.text && project.parts?.filter(part => !part.done).length > 1 && fb.ok && !fb.partial;
    // v0.66.1: turning its own words into commands is the helper model's kind of work
    // Repeated rests and personal decisions deserve the full context.
    const repeatedRest = rec.last.length >= 2 && rec.last.slice(-2).every(x => !x.next);
    const routineIdle = idle && mc.workerRoutine !== false && !repeatedRest;
    let worker = mc.selfCheckModel === "worker" || continuation || Boolean(said || routineIdle);
    // v0.109.0 (12-24: cabin, tower and farm were all still "gather more" after 35 minutes): the helper may not start a
    // build, so after three rounds of only gathering the full model decides what the project really needs next.
    const GATHERING = /^(?:mine|get|gather|collect|chop|goto)\b/i;
    const open = project?.text && project.parts?.some((part) => !part.done);
    let push = "";
    if (!said && !sunlit && open && mc.selfCheckModel !== "worker" && rec.last.length >= 3 && rec.last.every((x) => GATHERING.test(x.next)) && now - (rec.pushAt || 0) > 10 * 60_000) {
      rec.pushAt = now;
      worker = false;
      push = ` Your last three choices were all gathering, and "${project.text}" is no further. Take the next REAL step of it now: start the build with what you have (\`build …\`, it fetches missing blocks from the chests and waits for the rest), craft or place something. If one thing is truly missing, name it, get exactly that and put the real step into "steps" right after it.`;
      this.engine.log("hub", `${name}: three rounds of gathering, project "${project.text.slice(0, 60)}" -> asks for its next real step`);
    }
    const task = opening + reset + (sunlit ? " Prioritize farming, fruit, livestock and fishing, never default to mining." : "") +
      (roaming ? " Work independently, no following or editing around the player." : "") + past +
      (said ? "" : " Pick a useful short activity matching your personality and current goals, with optional steps. Rest if appropriate. Choose consult to start or finish a project, or to spend time with friends.") +
      (continuation ? ' Only continue this project. You may return "project":{"done":[n]} for an intermediate milestone proven complete by this result.' : "");
    try {
      r = await this.background(async () => {
        if (worker) {
          const reply = await this.call(this.workPrompt(character,name,task), body, "worker");
          const a = extractJson(reply.text);
          // Ignore stray goal edits when confirming a milestone. Only an explicit consult
          // should turn a routine acknowledgement into a second, full planning turn.
          const personal = a?.consult || a?.stuck || (!continuation && (a?.project?.set || a?.project?.finish || a?.bond || a?.routine)) ||
            /^(consult|borrow_peer|ask_peer|swap_with|invite_peer|ask_player|invite_player)\b/.test(a?.command || "") ||
            // v0.154.0: a design of its own is drawn by the main model, never by the helper
            [a?.command, ...(Array.isArray(a?.steps) ? a.steps : [])].some((x) => /^build_plan\b/i.test(String(x || "")) || (/^build\s+(\S+)/i.test(String(x || "")) && !/^build\s+stop\b/i.test(x) && !blueprintName(/^build\s+(\S+)/i.exec(x)[1])));
          if (a && !personal && (typeof a.command === "string" || a.rest || a.steps?.length)) return reply;
          worker = false;
        }
        return this.call(this.prepare(messages, character, {extra: extra + push}), body, "main");
      });
      if (!r) { this.owe(name, { why: "interrupted", said }); return quietTurn(); }
    }
    catch (e) { this.engine.log("hub", `${name}: self check failed (${String(e.message).slice(0, 100)})`); return null; }
    const one = extractJson(r.text);
    if (!one || typeof one !== "object") return null;
    const a = worker ? this.workAnswer(one) : tidy(one);
    if (said || this.justSpoke(name)) a.message = "";
    else if (a.message) a.message = this.routineLine(name, a.message, "work");
    if (worker && continuation && Array.isArray(one.project?.done)) a.project = {done: one.project.done};
    if (project!==this.store.life?.()?.projects?.[me]) delete a.project;
    if (!a.command && !one.rest && a.steps?.length) a.command = a.steps.shift();
    if (sunlit && idle && !said && !this.match?.inMatch(me) && /^(?:(?:mine|get|collect|gather)\s+(?:minecraft:)?(?:coal|(?:deepslate_)?[a-z_]+_ore)\b|(?:contest|race|bet|challenge)\b.*(?:coal|ore|석탄|광물))/i.test(a.command)) {
      // Older relays have no survey. Keep the previous non-destructive crop check in that case.
      a.command = !this.engine.stateRaw?.sunlit && mc.sunlitHelp!==false && mc.farmHand!==false &&
        ![...this.hands.values()].some(h=>h.kind==="farm") ? "farm harvest fruit" : "";
      a.message = ""; delete a.steps; delete a.project;
    }
    rec.last = [...rec.last, { after: String(fb.command).slice(0, 60), next: String(a.command || "").replace(/^(build_plan\s+\S+)[\s\S]*/i, "$1").slice(0, 60) }].slice(-3);
    // v0.39: an idle check that answers "follow" again changes nothing - counted as resting
    if (idle && /^follow\b/i.test(String(a.command || "").trim()) && !a.steps?.length) a.command = "";
    this.owed?.delete(me);
    if (!a.command && !a.steps?.length) {
      this.engine.log("hub", `${name}: ${said ? "own words check" : idle ? "idle check" : `self check after "${fb.command}"`} -> rests${one.rest ? "" : " (no command)"}`);
      if (a.message) return this.serve(name, { ...a, command: "" }, r.usage, null, { source: source || "free" });
      this.adoptLife(me, a);
      return { text: QUIET("Self check: nothing useful left right now; hang out."), usage: r.usage };
    }
    this.engine.add({ kind: "event", type: "note", text: `${name}: ${said ? "말한 작업 검토" : "다음 작업 검토"} (${String(a.command || a.steps?.[0] || "").slice(0, 60)}${a.steps?.length ? ` 외 ${a.steps.length}개` : ""})` });
    this.engine.log("hub", `${name}: ${said ? "own words check" : idle ? `idle check (${Math.round(idle / 1000)} s)` : `self check after "${fb.command}"`} -> "${a.command}"${a.steps?.length ? ` then ${a.steps.join(" ; ")}` : ""}`);
    return this.serve(name, a, r.usage, null, { source: idle || source === "auto" || source === "player" ? "free" : source || "free" });
  }
  /** v0.37: true when the same hand job was sent within ms (logged); otherwise it is remembered. */
  dupOp(sig, ms = 20_000) {
    this.opSeen ||= new Map();
    const at = this.opSeen.get(sig) || 0;
    if (Date.now() - at < ms) { this.engine.log("hub", `${sig.split("|").slice(0, 2).join(" ")}: same as ${Math.round((Date.now() - at) / 1000)} s ago -> not sent again`); return true; }
    this.opSeen.set(sig, Date.now());
    if (this.opSeen.size > 200) for (const [k, t] of this.opSeen) if (Date.now() - t > 120_000) this.opSeen.delete(k);
    return false;
  }
  ordersOn() { return this.mc().standingOrders !== false; }
  orderOf(name) { return this.orders.get(String(name || "").toLowerCase()) || null; }
  // Independent of jobs, which also holds a short interruption (food, inventory, etc.).
  company(name) {
    const o=this.orderOf(name);
    if (!this.ordersOn() || !o || o.paused || this.isDismissed(name)) return null;
    if (o.kind==="tag") return (o.requested || o.trip) && Date.now()-o.at<this.tagMinutes()*60000 ? o : null;
    return o.kind==="follow" && (o.pinned || o.trip) ? o : null;
  }
  companyTarget(o) {
    return o?.target || this.engine.gameStatus?.playerName || this.engine.stateRaw?.name || this.mc().playerName || "";
  }
  companyReady(me) {
    const p=this.steps.get(me);
    return !this.handBusy(me) && !this.match?.inMatch?.(me) && !this.planAdvancing?.has(me) && !this.fixingNow?.has(me) &&
      !p?.list?.length && !p?.waitHand && !p?.waitBuild && !p?.ready && !this.queue.has(me);
  }
  companyTargets() {
    const out={};
    for (const c of this.embodied()) {
      const me=c.name.toLowerCase(), o=this.company(me);
      if (!o || this.match?.inMatch?.(me)) continue;
      const target=this.companyTarget(o);
      if (target) out[me]=target;
    }
    return out;
  }
  companyTick(cur) {
    if (!this.ordersOn() || this.engine.worldAsk || !cur?.companions || (cur.at && Date.now()-cur.at>30000)) return;
    for (const c of this.embodied()) {
      const me=c.name.toLowerCase(), o=this.company(me);
      if (!o || !this.companyReady(me)) continue;
      const b=cur.companions.find(x=>String(x.name).toLowerCase()===me);
      if (!b || b.waitBelow || b.health===0 || (b.dim && cur.dimension && b.dim!==cur.dimension)) continue;
      const target=this.companyTarget(o), job=this.jobs.get(me) || "";
      if (!target || /^follow\b/i.test(job)) continue;
      const done=job && this.jobEnded?.get(me)===job;
      if (!done && job && !SHORT_CMD_RE.test(job) && !errand.test(job)) continue;
      // A delayed idle sample is not proof a newly dispatched action has finished.
      if (!done && (b.busy!==false || Date.now()-(this.jobAt.get(me)||o.at)<4000)) continue;
      if (this.steps.get(me)?.current===job) this.steps.delete(me);
      this.note(me,"follow "+target);
      this.lastSource.set(me,"player");
      this.engine.log("hub",c.name+": rejoining "+target+" after "+(job || "brief errand"));
      // The relay checks the live controller, distance and hazards before resuming.
    }
  }
  // Gate the action before adoptSteps, which can itself start a hand or record a project.
  companyPriority(name,answer,source,direct,line,continuation=false) {
    const me=String(name).toLowerCase(), o=this.company(me);
    if (!o) return;
    clearPersonalPlans(answer);
    if (continuation && this.steps.get(me)?.source==="player") return;
    if (direct && source==="player" && asksForWork(line) && !gatherWords(line)) return;
    const cmd=String(answer.command || "").trim();
    const small=cmd && !cmd.includes(";") && quickCompanyAction.test(cmd) && (direct || !/^pickup_drops\b/i.test(cmd)) &&
      this.companyReady(me) && /^follow\b/i.test(this.jobs.get(me) || "");
    if (!small && cmd) {
      this.engine.log("hub",name+": staying with "+this.companyTarget(o)+" instead of "+cmd.slice(0,90));
      answer.command="";
      if (!direct) answer.message="";
    }
    delete answer.steps; delete answer.order; delete answer.__promise;
  }
  /** Items a job counts: logs of any kind for wood, the drop of an ore, cobblestone for stone. */
  orderIds(item) {
    const it = String(item || "").toLowerCase().replace(/^minecraft:/, "");
    if (/^(log|logs|wood|tree|trees|나무|통나무)$|_(log|stem|wood)$/.test(it)) return (k) => /_(log|stem)$/.test(k) && !/^stripped_/.test(k);
    if (/^(planks|plank)$|_planks$/.test(it)) return (k) => /_planks$/.test(k);
    const ore = /^(?:deepslate_)?([a-z]+)_ore$/.exec(it);
    if (ore) { const drop = { coal: "coal", iron: "raw_iron", gold: "raw_gold", copper: "raw_copper", diamond: "diamond", redstone: "redstone", lapis: "lapis_lazuli", emerald: "emerald" }[ore[1]] || it; return (k) => k === drop || k === it; }
    if (it === "stone" || it === "cobblestone") return (k) => k === "cobblestone" || k === "stone";
    return (k) => k === it;
  }
  orderHave(me, inv) {
    const o = this.orders.get(me);
    if (!o?.ids) return 0;
    let n = 0;
    for (const [k, c] of Object.entries(inv || {})) if (o.ids(k)) n += Number(c) || 0;
    return n;
  }
  setOrder(name, o, why = "") {
    const me = String(name).toLowerCase(), cur = this.orders.get(me);
    const prev = cur && cur.kind !== "tag" ? (cur.kind === "job" ? cur.prev || null : { kind:cur.kind, pinned:cur.pinned, target:cur.target, trip:cur.trip }) : null;
    const rec = { ...o, at: Date.now(), prev: o.kind === "job" ? prev : null };
    if (rec.kind==="follow" || rec.kind==="tag") {
      rec.target=this.companyTarget(rec);
      this.idlePending?.delete(me); this.owed?.delete(me);
      if (rec.pinned || rec.trip) this.grabStop(name,"travelling together");
    }
    if (rec.kind === "job") {
      rec.ids = this.orderIds(rec.item);
      rec.got = 0; rec.phase = "work"; rec.dry = 0; rec.rounds = 0;
      const b = this.bodyOf(name);
      rec.last = this.orderHave2(rec, b?.inv || this.inventoryOf(name));
    }
    this.orders.set(me, rec);
    const label = this.orderLabel(name, rec);
    this.engine.log("hub", `${name}: standing order -> ${label}${why ? ` (${why})` : ""}`);
    this.engine.add({ kind: "event", type: "note", text: `${name}: ${this.orderKo(rec)}` });
    this.engine.emit?.("status", this.engine.status?.());
    return rec;
  }
  orderHave2(rec, inv) { let n = 0; for (const [k, c] of Object.entries(inv || {})) if (rec.ids(k)) n += Number(c) || 0; return n; }
  orderLabel(name, o) {
    if (!o) return "none";
    if (o.kind === "follow") return "follow the player";
    if (o.kind === "tag") return "tag along temporarily";
    if (o.kind === "free") return "free time";
    return `${o.item} ${o.then === "keep" ? `(keep going, ${o.got || 0} so far)` : `${o.got || 0}/${o.count}`}, then ${o.then}`;
  }
  orderKo(o) {
    if (!o) return "명령 없음";
    if (o.kind === "follow") return (o.trip ? "여행 동행" : "따라오기") + (o.target ? " · "+o.target : "") + " (내가 바꿀 때까지)";
    if (o.kind === "tag") return "잠시 동행" + (o.target ? " · "+o.target : "") + " (" + this.tagMinutes() + "분 후 자유시간)";
    if (o.kind === "free") return "자유시간";
    const end = o.then === "keep" ? "그만하라고 할 때까지" : o.then === "report" ? "다 하면 와서 보고" : "다 하면 더 할지 물어봄";
    return `${o.item} ${o.then === "keep" ? `${o.got || 0}개째` : `${o.got || 0}/${o.count}`} · ${end}`;
  }
  /** The order ends: done / stopped / replaced. The one before it (follow / free) comes back. */
  endOrder(name, why = "", quiet = false) {
    const me = String(name).toLowerCase(), o = this.orders.get(me);
    if (!o) return null;
    this.orders.delete(me);
    const back = o.kind === "job" && o.prev ? o.prev : null;
    if (back) this.orders.set(me, { ...back, at: Date.now() });
    this.engine.log("hub", `${name}: standing order "${this.orderLabel(name, o)}" ended (${why})${back ? ` -> back to ${this.orderLabel(name, back)}` : ""}`);
    if (!quiet) this.engine.add({ kind: "event", type: "note", text: `${name}: ${this.orderKo(o)} 끝 (${why === "done" ? "완료" : why === "asked" ? "더 안 하기로" : why === "short" ? "더 못 찾음" : why === "stopped" ? "그만" : why === "replaced" ? "다른 일" : why})${back ? ` → ${this.orderKo(back)}` : ""}` });
    this.engine.emit?.("status", this.engine.status?.());
    return back;
  }
  /** After the order ended: back to following (the hub sends it, no model call). */
  resumePrev(name, back) {
    if (back?.kind !== "follow") return null;
    const nick = this.companyTarget(back);
    return nick ? `follow ${nick}` : null;
  }
  /**
   * An answer to the player's line (or free time handed out in words): the model's "order" field, else what the line
   * and the command say. `direct` = this answer is for the player's own words.
   */
  tagMinutes() { return Math.max(1, Math.min(120, Math.round(Number(this.mc().tagAlongMin) || 5))); }
  adoptOrder(name, answer, source, direct, line) {
    const raw = answer.order;
    delete answer.order;
    if (!this.ordersOn() || !direct) return;
    const me = String(name).toLowerCase(), cur = this.orders.get(me);
    const cmd = String(answer.command || "").split(";")[0].trim();
    const pl = [this.playerLine, this.heardText].filter((x) => x && Date.now() - x.at < 120_000).sort((a, b) => b.at - a.at)[0];
    const said = String(line ?? pl?.text ?? "");
    const intent = travelWords(said), trip = intent==="trip", asksFollow = trip || intent==="follow";
    const cast=this.embodied(), targets=addressed(said,cast);
    const addressedToMe=targets.everyone || !targets.ids.size || cast.some(c => c.name.toLowerCase()===me && targets.ids.has(c.id));
    const requested = source === "player" && asksFollow && addressedToMe;
    if (!addressedToMe && intent && /^(follow|stop)\b/i.test(cmd)) {
      answer.command=""; delete answer.steps; return;
    }
    const onWalk=cur?.kind==="follow" || cur?.kind==="tag" || /^follow\b/i.test(this.jobs.get(me)||"");
    if (addressedToMe && (onWalk || (!cur && /^follow\b/i.test(cmd))) && (intent==="stop" || FREE_GIVE_RE.test(said))) {
      this.grabStop(name,"company ended");
      this.endOrder(name,"stopped");
      if (FREE_GIVE_RE.test(said)) this.setOrder(name,{kind:"free"},"free time");
      answer.command="stop"; delete answer.steps;
      return;
    }
    if (this.company(me) && !requested && (!addressedToMe || !asksForWork(said) || gatherWords(said))) {
      this.companyPriority(name,answer,source,true,addressedToMe ? said : "");
      return;
    }
    const brief = /잠깐|잠시|조금만|일단|당분간|동안만|for (?:a (?:little )?(?:bit|while|moment|minute|sec)|now|\d+ (?:minutes?|seconds?))|briefly|temporarily|just (?:a )?(?:moment|briefly)/i.test(said);
    const pin = requested && !brief;
    let o = null, m;
    if (requested) {
      o = pin ? {kind:"follow", pinned:true, trip} : {kind:"tag", trip, requested:true};
      delete answer.steps;
      clearPersonalPlans(answer);
      const nick = this.companyTarget(o);
      answer.command = nick ? "follow " + nick : "";
    } else if (this.company(me) && (SHORT_CMD_RE.test(cmd) || errand.test(cmd))) {
      const short=s=>SHORT_CMD_RE.test(s) || errand.test(s);
      const keep=s=>String(s).split(";").map(x=>x.trim()).filter(short).join("; ");
      answer.command=keep(answer.command);
      if (Array.isArray(answer.steps)) answer.steps=answer.steps.map(keep).filter(Boolean);
      return;
    } else if (raw && typeof raw === "object") {
      const d = String(raw.do || raw.kind || "").toLowerCase();
      if (/^(none|stop|clear|end|cancel)$/.test(d)) { const back = this.endOrder(name, cur?.kind === "job" && cur.phase === "asked" ? "asked" : "stopped"); const f = this.resumePrev(name, back); if (f && !cmd) answer.command = f; return; }
      if (d === "free") o = { kind: "free" };
      else if (/^(get|mine|collect|gather|job|chop)$/.test(d) && raw.item) o = { kind: "job", item: String(raw.item).toLowerCase().replace(/^minecraft:/, "").trim(), count: Math.max(1, Math.min(2304, Math.round(Number(raw.count) || 64))), then: /^(report|ask|keep)$/.test(String(raw.then)) ? String(raw.then) : "ask" };
    }
    if (!o && source === "free" && FREE_GIVE_RE.test(said)) o = { kind: "free" };
    if (!o && source === "player" && /^follow\b/i.test(cmd)) {
      if (!cur || cur.kind === "free") o = { kind:"tag" };
    }
    if (!o && source === "player" && said && GATHER_SAY_RE.test(said) && (m = /^(?:get|mine|collect)\s+(?:minecraft:)?([a-z0-9_]+)(?:\s+(\d+))?/i.exec(cmd)) && sourcesFor(m[1])) {
      const n = Number(m[2]) || 32, sets = SET_SAY_RE.exec(said), cnt = !sets && COUNT_SAY_RE.exec(said);
      const keep = KEEP_SAY_RE.test(said), many = MANY_SAY_RE.test(said);
      const count = sets ? Number(sets[1]) * 64 : cnt && Number(cnt[1]) > 0 && Number(cnt[1]) <= 2304 ? Number(cnt[1]) : many ? Math.max(n, 128) : n;
      o = { kind: "job", item: m[1].toLowerCase(), count, then: keep ? "keep" : many || sets || cnt ? "report" : "ask" };
    }
    if (o) {
      // v0.42.1: "다들 나 따라와봐" (12-03 22:44): every model set the order to follow but answered command "stop" (follow
      // was not in the mod's short validCommands list) and nobody moved. An order to follow always moves now.
      if ((o.kind === "follow" || o.kind === "tag") && !/^follow\b/i.test(answer.command || "")) {
        const nick = this.engine.gameStatus?.playerName || this.mc().playerName || "";
        if (nick) { answer.command = [`follow ${nick}`, ...String(answer.command || "").split(";").slice(1).map((t) => t.trim()).filter(Boolean)].join("; "); this.engine.log("hub", `${name}: order "follow" with command "${cmd || "(none)"}" -> follow ${nick}`); }
      }
      if (o.kind === "job" && cur?.kind === "job" && cur.item === o.item && cur.phase === "work" && !raw) return;   // the same job again
      if (o.kind === cur?.kind && o.kind !== "job") {
        if (requested && o.kind === "tag") { cur.at=Date.now(); cur.requested=true; }
        if (pin && o.kind === "follow") cur.pinned = true;
        if (requested) cur.target=this.companyTarget(o);
        if (o.trip) cur.trip = true;
        return;
      }
      this.setOrder(name, o, raw ? "the model" : "the player's words");
      return;
    }
    if (!cur) return;
    if (cur.kind === "tag" && cmd && !/^(follow|follow_grab)\b/i.test(cmd) && !SHORT_CMD_RE.test(cmd)) { this.endOrder(name, "replaced"); return; }
    // a player's line: "그만" ends a job; a new real job (not a short thing) replaces follow / a job
    if (source === "player" && cur.kind === "job" && STOP_SAY_RE.test(said) && (!cmd || /^(stop|follow|come|idle)\b/i.test(cmd))) { this.endOrder(name, "stopped"); return; }
    // a short thing in between (give, come, craft a few torches, smelt …) keeps the job and it goes on afterwards
    const longJob = /^(mine|collect|explore|build|build_box|fill_holes|clear_area|replace_blocks|dig_tunnel|dig_stairs|setup_farm|plant_farm|harvest_farm|food|meat|fish|hunt|attack|goto)\b/i.test(cmd) || /^get\s+(?:minecraft:)?([a-z_]+_(log|stem|ore)|dirt|sand|gravel|stone|cobblestone|clay|deepslate)\b/i.test(cmd);
    if (source === "player" && cmd && !SHORT_CMD_RE.test(cmd) && !/^follow\b/i.test(cmd) && (cur.kind === "follow" || (cur.kind === "job" && longJob && !cur.ids?.(String(/^(?:get|mine|collect)\s+(?:minecraft:)?([a-z0-9_]+)/i.exec(cmd)?.[1] || "").toLowerCase())))) this.endOrder(name, "replaced");
  }
  /** Game state tick: count what came into the pockets; an unanswered "more?" falls back after 3 minutes. */
  orderTick(cur) {
    if (!this.ordersOn() || !cur?.companions?.length) return;
    this.companyTick(cur);
    this.trip.tick();
    for (const [me, o] of this.orders) {
      if (o.kind !== "job") continue;
      const b = cur.companions.find((x) => String(x.name).toLowerCase() === me);
      if (b?.inv) {
        const n = this.orderHave2(o, b.inv);
        if (n > (o.last ?? n)) o.got = (o.got || 0) + (n - o.last);
        o.last = n;
      }
      if (o.phase === "asked" && Date.now() - (o.askedAt || 0) > 3 * 60_000) {
        const c = this.embodied().find((x) => x.name.toLowerCase() === me);
        const back = this.endOrder(c?.name || me, "asked");
        const f = this.resumePrev(c?.name || me, back);
        if (f && c) { this.note(me, f); this.lastSource.set(me, "player"); this.engine.pushOp({ op: "follow", name: c.name, to: f.split(/\s+/)[1], why: "order" }); }
      }
    }
  }
  /**
   * A command of this companion finished while its job order is on: keep it going (no model call), or at the count
   * come back and report / ask. Returns a served answer, { escalate } for a model turn, or null (nothing to do).
   */
  orderNext(name, me, fb, user) {
    const o = this.orders.get(me);
    if (!this.ordersOn() || o?.kind !== "job" || o.phase !== "work") return null;
    const zero = { prompt: 0, completion: 0 };
    const b = this.bodyOf(name);
    if (b?.inv) { const n = this.orderHave2(o, b.inv); if (n > (o.last ?? n)) o.got += n - o.last; o.last = n; }
    const gather = /^(get|mine|collect)\b/i.test(fb.command);
    if (gather) { o.rounds++; o.dry = o.got > (o.gotAtRound ?? -1) ? 0 : o.dry + 1; o.gotAtRound = o.got; }
    const nick = this.engine.gameStatus?.playerName || this.mc().playerName || "";
    if (o.then !== "keep" && o.got >= o.count) {
      if (o.then === "report") {
        o.phase = "reporting";
        const st = this.engine.stateRaw, far = b && st && Number.isFinite(st.x) ? Math.hypot(b.x - st.x, b.z - st.z) : 99;
        this.engine.log("hub", `${name}: order done (${o.got}/${o.count} ${o.item}) -> ${far > 6 ? "comes back to report" : "reports"}`);
        if (far > 6 && nick) return this.serve(name, { reason: `Got ${o.got} ${o.item}; coming back to report.`, command: `come ${nick}`, message: "" }, zero, null, { source: "player", fromOrder: true });
        const back = this.endOrder(name, "done");
        return { escalate: this.orderReportText(name, o, user) + (back?.kind === "follow" && nick ? ` Then you follow ${user} again (command \`follow ${nick}\`).` : "") };
      }
      o.phase = "asked"; o.askedAt = Date.now();
      this.engine.log("hub", `${name}: order reached (${o.got}/${o.count} ${o.item}) -> asks whether to go on`);
      return { escalate: `ORDER CHECK - ${user} asked you for ${o.item.replace(/_/g, " ")} and you now have ${o.got} new (the aim was about ${o.count}). Stop here (command "") and ask ${user} in ONE short line, in your own voice, whether to get more (say how many you have). If ${user} then says yes / more, start again with "order":{"do":"get","item":"${o.item}","count":<how many more>,"then":"ask"}; if no, "order":{"do":"none"}.` };
    }
    if (o.dry >= 3) {
      this.engine.log("hub", `${name}: order "${this.orderLabel(name, o)}" - nothing new in 3 rounds -> gives up and says so`);
      const back = this.endOrder(name, "short");
      return { escalate: `ORDER - you could not find any more ${o.item.replace(/_/g, " ")} around (${o.got} so far for ${user}'s request${o.then === "keep" ? "" : `, the aim was ${o.count}`}). Tell ${user} honestly in one short line${back?.kind === "follow" ? ` and \`follow ${nick}\` again` : ""}.` };
    }
    // keep going: the same gather again (the hub's goto-first / planner moves it when none is left here)
    const left = o.then === "keep" ? 32 : Math.max(8, Math.min(64, o.count - o.got));
    const verb = /^get\b/i.test(fb.command) ? "get" : "mine";
    const fbItem = (/^(?:get|mine|collect)\s+(?:minecraft:)?([a-z0-9_]+)/i.exec(fb.command)?.[1] || "").toLowerCase();
    const what = fbItem && o.ids(fbItem) ? fbItem : o.lastWhat || o.item;
    o.lastWhat = what;
    const line = `${verb} ${what} ${left}`;
    this.engine.log("hub", `${name}: order ${this.orderLabel(name, o)} -> goes on: ${line} (no call)`);
    this.stats.fromSteps = (this.stats.fromSteps || 0) + 1;
    return this.serve(name, { reason: `Standing order: ${this.orderLabel(name, o)}.`, command: line, message: "" }, zero, null, { source: "player", fromOrder: true });
  }
  orderReportText(name, o, user) {
    return `ORDER DONE - you got ${o.got} ${o.item.replace(/_/g, " ")} for ${user} (the aim was ${o.count}) and you are back with ${user}. Tell ${user} in ONE short line, in your own voice, what you got, and hand it over if that is what it was for (\`give\`) or say where you will put it.`;
  }
  /** The "come" back to the player after an order finished. */
  orderReportDue(me, hn, user) {
    const o = this.orders.get(me);
    if (!o || o.phase !== "reporting" || hn[1].toLowerCase() !== "come") return "";
    const c = this.embodied().find((x) => x.name.toLowerCase() === me);
    const text = this.orderReportText(c?.name || me, o, user);
    const back = this.endOrder(c?.name || me, "done");
    return text + (back?.kind === "follow" ? ` Then you follow ${user} again (command \`follow ${this.engine.gameStatus?.playerName || this.mc().playerName || user}\`).` : "");
  }
  /** v0.109.0: prompt lines for gifts of the last two minutes, so "선물이야" is answered with what it really was. */
  giftLines(user) {
    return this.embodied().map((c) => [c.name, this.giftTold?.get(c.name.toLowerCase())]).filter(([, g]) => g && Date.now() - g.at < 120_000)
      .map(([name, g]) => `- ${user} handed ${name} ${g.list} ${Math.max(1, Math.round((Date.now() - g.at) / 1000))} s ago. It was a gift, ${name} has it.`);
  }
  /** A gift nobody could react to (the player was talking) comes up again once, unless the companion spoke meanwhile. */
  giftTick() {
    for (const [me, g] of this.giftTold || []) {
      if (!g.owed) continue;
      if (Date.now() - g.at > 60_000 || (this.saidAt.get(me) || 0) > g.at) { g.owed = false; continue; }
      if (this.playerWaiting() || Date.now() - g.owed < 4000) continue;
      g.owed = false;
      const c = this.embodied().find((x) => x.name.toLowerCase() === me);
      if (c) this.engine.pushOp({ op: "info", name: c.name, text: g.text });
    }
  }
  /** Prompt lines: everyone's standing order. */
  orderLines(user) {
    if (!this.ordersOn()) return [];
    const trip = this.trip.lines(user, this.engine.gameStatus?.playerName || this.mc().playerName || user);
    const rows = [];
    for (const c of this.embodied()) {
      const o = this.orders.get(c.name.toLowerCase());
      if (!o) continue;
      if (this.company(c.name)) {
        if (o.photo) { rows.push(c.name+" is standing with "+this.companyTarget(o)+" for a picture. Stay right there, no other command until it is taken. Posing with words is welcome."); continue; }
        rows.push(c.name+" is "+(o.trip?"travelling with ":"accompanying ")+this.companyTarget(o)+". Stay nearby when they stop. Rejoin after food, nearby drops or danger. No unsolicited mining, projects, detours or contests. Ordinary conversation needs no command.");
        continue;
      }
      if (o.kind === "tag") { rows.push(`${c.name}: temporarily accompanying ${user}, free to return to its own work afterwards`); continue; }
      rows.push(`${c.name}: ${o.kind === "follow" ? `follows ${user} because ${user} asked (keeps following until ${user} says otherwise)` : o.kind === "free" ? `free time (its own things)` : o.phase === "asked" ? `asked ${user} whether to get more ${o.item} (${o.got} so far) - waiting for the answer` : `${user}'s job: ${o.item} ${o.then === "keep" ? `until ${user} says stop (${o.got} so far)` : `${o.got}/${o.count}, then ${o.then === "report" ? `come back and report` : `ask whether to get more`}`}${o.prev ? `; afterwards back to ${o.prev.kind === "follow" ? "following" : "free time"}` : ""}`}`);
    }
    return rows.length ? [`- Standing orders (kept by the hub; a job goes on by itself until its count - you do not need to repeat it): ${rows.join("; ")}.`, ...trip] : trip;
  }
  orderList() { return this.embodied().map((c) => { const o = this.orders.get(c.name.toLowerCase()); return o ? { name: c.name, text: this.orderKo(o), kind: o.kind, phase: o.phase || "" } : null; }).filter(Boolean); }
  /**
   * v0.41.2: PlayerEngine logs "EllieGPS Breakdown … sufficiency=0" every tick while a get / craft looks for a source
   * it cannot reach; at ~20 lines a second the server falls behind (11-29 22:51-22:56, 23:10-23:12, 11-30 00:20 lag).
   * The line has no companion name: the companion on a running get / craft job that started most recently is the one;
   * its job counts as stalled at once (the job watch stops it on the next state tick: known spot or follow + note).
   */
  /**
   * v0.42: the game script pulled this companion out from under water three times in 90 s - its job keeps taking it
   * back in (a goto to a spot in the sea, clay on a river bed …). Under water PlayerEngine's own escape froze the
   * server (12-03 18:40). Its job stops (unless a hub hand works there on purpose) and it follows the player.
   */
  waterStop(name) {
    const c = this.embodied().find((x) => x.name.toLowerCase() === String(name).toLowerCase());
    if (!c) return null;
    const me = c.name.toLowerCase();
    if (this.hands.has(me) && this.handBusy(c.name)) return null;
    const nick = this.engine.gameStatus?.playerName || this.mc().playerName || "";
    const job = String(this.jobs.get(me) || "");
    // v0.42.4: following the player through water is not a job to stop (13:37 Alex / Sunny: "follow PixelFox
    // kept taking you under water" -> follow again, a loop; the swim assist moves them along now)
    if (/^follow\b/i.test(job)) return null;
    const gm = /^(?:get|mine|collect|gather)\s+(?:minecraft:)?([a-z0-9_]+)/i.exec(job);
    const ps = this.posOf(c.name);
    if (gm && ps && this.res && sourcesFor(gm[1])) this.res.markBad(ps.dim, gm[1], ps.x, ps.z, 60 * 60_000, "under water");
    this.steps.delete(me);
    this.gathers.delete(me);
    // v0.42.4: back to following only when following is its standing order; on free time / its own things it just
    // stops and picks something else (13:36 Alex's own build -> it followed the player through free time)
    const follow = nick && this.orderOf(c.name)?.kind === "follow";
    if (follow) {
      this.note(me, `follow ${nick}`);
      this.engine.pushOp({ op: "follow", name: c.name, to: nick, why: "water" });
      this.lastSource.set(me, "player");
    } else {
      this.engine.pushOp({ op: "cmd", name: c.name, line: "stop", started: -1 });
      this.note(me, "stop");
    }
    this.engine.pushOp({ op: "info", name: c.name, text: `[hub] (water) ${job ? `"${job}"` : "What you were doing"} kept taking you under water - the hub pulled you out three times and stopped it${follow ? `; you follow ${nick} again` : ""}. Work on dry land: no goto into the sea or a river, nothing from under water.${follow ? "" : " Pick something else to do on land."} Say so in one short line if you like.` });
    return c.name;
  }
  /**
   * v0.45.2: the mod's crafting resolver loops on an item (it logs it every tick; no wood within reach for the sticks /
   * planks / table): every companion on "get <item>" stops at once, is told why, and the same get is not passed on
   * for 5 minutes while it carries no wood.
   */
  craftLoop(item, ctx = null) {
    const now = Date.now();
    this.noWood ||= new Map();
    const hit = [];
    // v0.61.1: it holds wood and is collecting something else for the recipe (cobblestone for a stone pickaxe) - not a
    // wood problem. Still getting somewhere: left alone. Stuck: that part is mined first, then the craft runs again.
    if (ctx && (ctx.wood || !needsWoodItem(item)) && ctx.ext?.length && !ctx.ext.every((e) => /_(log|planks)$|^stick$/.test(e.id))) {
      const need = ctx.ext.filter((e) => !/_(log|planks)$|^stick$/.test(e.id));
      if (ctx.progressing !== false) {
        if (now - (this.craftCollectLog?.get(item) || 0) > 60_000) { (this.craftCollectLog ||= new Map()).set(item, now); this.engine.log("hub", `crafting ${item}: collecting ${need.map((e) => `${e.id} x${e.n}`).join(", ")} for it (it has wood) -> left running`); }
        return hit;
      }
      for (const c of this.embodied()) {
        const me = c.name.toLowerCase(), job = String(this.jobs.get(me) || "");
        const m = /^(?:get|craft)\s+(?:minecraft:)?([a-z0-9_]+)/i.exec(job);
        if (!m || m[1].toLowerCase() !== item || now - (this.noWood.get(me)?.at || 0) < 20_000) continue;
        if (this.isDismissed(me) || this.handBusy(me) || this.jobEnded?.get(me) === job) continue;
        if (this.workResult(c.name,job,false,undefined,"craft loop")) { hit.push(c.name); continue; }
        this.noWood.set(me, { item, at: now, other: true });
        const e0 = need[0], ore = {iron_ingot:"iron",gold_ingot:"gold",copper_ingot:"copper"}[e0.id];
        const extra = [];
        let line = `mine ${e0.id === "cobblestone" ? "stone" : e0.id} ${e0.n + 1}`;
        if (ore) {
          const raw = "raw_" + ore, have = Number(this.bodyOf(me)?.inv?.[raw]) || 0;
          const smelt = `smelt ${raw} ${e0.n}`;
          if (have < e0.n) { line = `mine ${ore}_ore ${e0.n-have}`; extra.push(smelt); }
          else line = smelt;
        } else if (!/^(?:cobblestone|stone|coal|sand|gravel|clay|redstone|[a-z_]+_ore)$/.test(e0.id)) {
          this.engine.pushOp({op:"cmd", name:c.name, line:"stop", started:-1});
          this.steps.delete(me); this.note(me,"stop");
          this.engine.hubNote(c.name, `(craft stalled) Missing ${e0.id} x${e0.n} for ${job}. Check the recipe and obtain that ingredient before retrying.`, 0);
          hit.push(c.name);
          continue;
        }
        this.engine.pushOp({ op: "cmd", name: c.name, line: "stop", started: -1 });
        this.engine.pushOp({ op: "cmd", name: c.name, line });
        this.note(me, line);
        const rest = [...extra, job, ...(this.steps.get(me)?.list || [])];
        this.steps.set(me, { current:line, total:rest.length+1, list:rest, source: this.lastSource.get(me) || "auto", at: now, fails: 0 });
        this.engine.log("hub", `${c.name}: "${job}" was stuck collecting ${e0.id} -> "${line}" first, then the craft again`);
        hit.push(c.name);
      }
      return hit;
    }
    for (const c of this.embodied()) {
      const me = c.name.toLowerCase(), job = String(this.jobs.get(me) || "");
      const m = /^(?:get|craft)\s+(?:minecraft:)?([a-z0-9_]+)/i.exec(job);
      if (!m || m[1].toLowerCase() !== item || this.isDismissed(me) || this.handBusy(me) || this.jobEnded?.get(me) === job) continue;
      if (now - (this.noWood.get(me)?.at || 0) < 20_000) continue;
      const resume = this.steps.get(me);
      if (this.workResult(c.name,job,false,undefined,"craft loop")) { hit.push(c.name); continue; }
      this.noWood.set(me, { item, at: now, job, resume, source: this.lastSource.get(me) });
      this.steps.delete(me);
      this.engine.pushOp({ op: "cmd", name: c.name, line: "stop", started: -1 });
      this.note(me, "stop");
      if (!needsWoodItem(item) || (ctx?.wood && this.woodEnough(item, this.bodyOf(me)?.inv || {}, craftCount(job)))) {
        this.noWood.set(me,{ item, at:now, other:true });
        this.engine.hubNote(c.name, `(craft stalled) Crafting ${job} kept looping. Verify the missing recipe materials and crafting table before retrying.`, 0);
        this.engine.log("hub", c.name + ": stopped recipe loop without assuming missing wood: " + job);
        hit.push(c.name);
        continue;
      }
      // v0.46: someone near carries wood -> borrow it and run the craft again after it
      if (this.woodBorrow(c.name, item, [], "", craftCount(job))) {
        this.steps.set(me, { list: [job, ...(resume?.list || [])], source: this.lastSource.get(me) || "auto", at: now, fails: 0, waitHand: true });
        hit.push(c.name);
        continue;
      }
      this.engine.hubNote(c.name, `(no wood) "${job}" was stopped: the game kept looking for wood for the sticks / planks / crafting table and found none it can reach, and that lagged the whole server. Do not try it again down here: ask ${this.engine.gameStatus?.playerName || "the player"} for sticks or planks, or find ${plankInputs(item)?.[0] || "wood"} in a chest or on the surface first.`, 0);
      hit.push(c.name);
    }
    if (hit.length) {
      this.engine.log("hub", `crafting loop on ${item} (the game logs it every tick, server lag) -> stopped: ${hit.join(", ")}`);
      this.engine.add({ kind: "event", type: "note", text: `${hit.join(", ")}: ${item} 만들기가 계속 반복돼 멈춤` });
    }
    return hit;
  }
  /** v0.46: enough wood in the pockets for this item (sticks count only for things made with sticks). */
  woodEnough(item, inv, count = 1) {
    item = String(item || "").toLowerCase().replace(/^minecraft:/, "");
    if (!needsWoodItem(item)) return true;
    const inputs = plankInputs(item);
    if (inputs) return availablePlanks(item, inputs, inv) >= count;
    const w = woodOf(inv || {});
    if (w.ok) return true;
    if (STICK_ITEM_RE.test(item) && Number((inv || {}).stick || 0) >= 2) return true;
    return Number((inv || {}).crafting_table || 0) > 0 && item !== "crafting_table" && STICK_ITEM_RE.test(item) && Number((inv || {}).stick || 0) >= 1;
  }
  woodBorrow(name, item, rest = [], skip = "", count = 1) {
    const mc = this.mc(), me = String(name).toLowerCase();
    item = String(item || "").toLowerCase().replace(/^minecraft:/, "");
    if (mc.tableHelp === false) return null;
    const key = `${me}|woodb|${item}`;
    const skipped = [].concat(skip || []).filter(Boolean);
    if (!skipped.length && Date.now() - (this.tableAt.get(key) || 0) < 60_000) return null;
    const sticky = STICK_ITEM_RE.test(item);
    const inputs = plankInputs(item);
    const missing = inputs ? Math.max(0, count - availablePlanks(item, inputs, this.bodyOf(name)?.inv)) : count;
    if (!missing) return null;
    const pick = (i) => {
      if (inputs) {
        const id = inputs.find((key) => i[key] > 0);
        if (id) return [id, Math.min(i[id], Math.ceil(missing / (item === "bamboo_planks" ? 2 : 4)))];
        return i[item] > 0 ? [item, Math.min(i[item], missing)] : null;
      }
      const w = woodOf(i);
      if (w.logs > 0) return ["log", Math.min(2, w.logs)];
      if (w.planks >= 4) return ["planks", Math.min(8, w.planks)];
      if (sticky && i.stick >= 2) return ["stick", Math.min(4, i.stick)];
      return null;
    };
    const lend = this.lender(name, pick, true, skip);
    if (!lend) return null;
    const id = this.engine.pushOp({ op: "borrow", name, from: lend.from, items: [[lend.item, lend.n]] });
    if (!id) return null;
    this.tableAt.set(key, Date.now());
    this.hands.set(me, { kind: "borrow", id, at: Date.now(), wood: { item, count, rest: rest.slice(), tried: [...skipped, lend.from] } });
    this.stats.hubActs++; this.stats.borrows = (this.stats.borrows || 0) + 1;
    this.engine.log("hub", `${name}: "${item}" needs wood, carries none -> borrow ${lend.item} ${lend.n} from ${lend.from} first`);
    this.engine.add({ kind: "event", type: "note", text: `${name}: ${item} 만들 나무가 없어서 ${lend.from}에게서 ${lend.item} ${lend.n}개 빌리는 중` });
    return lend;
  }
  /** v0.46: a wood borrow failed (the friend walked off, "too far") -> the next one near (the player too). true = retried. */
  borrowRetry(ev) {
    const me = String(ev.name || "").toLowerCase(), h = this.hands.get(me);
    if (!h?.wood || ev.ok) return false;
    const lend = this.woodBorrow(ev.name, h.wood.item, h.wood.rest, [...(h.wood.tried || []), ev.from], h.wood.count);
    if (!lend) return false;
    const p = this.steps.get(me);
    if (p?.waitHand && p.handId === h.id) { p.handId = this.hands.get(me)?.id; p.handAt = Date.now(); }
    this.engine.log("hub", `${ev.name}: borrowing from ${ev.from} failed (${ev.reason || "?"}) -> ${lend.from} instead`);
    return true;
  }
  /** v0.46: wood just handed to a companion whose craft stopped for want of wood -> that craft starts again (no model call). */
  woodGift(name, got) {
    const me = String(name).toLowerCase(), nw = this.noWood?.get(me);
    if (!nw || nw.other || Date.now() - nw.at > 20 * 60_000 || !(plankInputs(nw.item) ? this.woodEnough(nw.item, got) : this.hasWood(got))) return false;
    const job = String(this.jobs.get(me) || "");
    if (job && !/^(?:idle|stop|follow|(?:mine|get|collect)\s+(?:minecraft:)?[a-z_]*(?:_log|_planks|stick|wood))\b/i.test(job) && !new RegExp(`\\b${nw.item}\\b`).test(job)) return false;
    if (this.handBusy?.(name)) return false;
    this.noWood.delete(me);
    const line = nw.job || `get ${nw.item} 1`;
    if (nw.resume) this.steps.set(me, nw.resume);
    this.note(me, line); this.lastSource.set(me, nw.source || "auto");
    this.engine.pushOp({ op: "cmd", name, line });
    this.engine.pushOp({ op: "info", name, text: `[hub] With that wood the hub started "${line}" again for you (it had stopped for want of wood). Keep at it.` });
    this.engine.log("hub", `${name}: got wood -> "${line}" again (had stopped for want of wood)`);
    this.engine.add({ kind: "event", type: "note", text: `${name}: 나무를 받아서 ${nw.item} 만들기 다시 시작` });
    return true;
  }
  /** v0.45.2: wood the crafting needs (sticks, planks, a table) in the pockets: logs, planks, sticks or a crafting table. */
  hasWood(inv) {
    return Object.entries(inv || {}).some(([k, n]) => n > 0 && /(_log|_wood|_stem|_hyphae|_planks|^stick|^crafting_table)$/.test(String(k).replace(/^minecraft:/, "")));
  }
  gpsSpam({ item = "", since = 0, dim = "" } = {}) {
    const now = Date.now();
    if (this.mc().gpsGuard === false || now - (this.gpsAt || 0) < 30_000) return null;
    const possible = [];
    for (const c of this.present()) {
      const me = c.name.toLowerCase(), job = String(this.jobs.get(me) || "");
      if (!/^(get|craft|collect|gather|food|meat|smith)\b/i.test(job) || this.jobEnded?.get(me) === job || this.engine.bodyBusy?.(c.name) === false) continue;
      const b = this.bodyOf(c.name), at = this.jobAt.get(me);
      if (dim && b?.dim && dim !== b.dim) continue;
      if (item && job.split(/\s+/)[1]?.replace(/^minecraft:/, "") !== item) continue;
      // A just-started craft may be the source. Never blame an older job by elimination.
      possible.push({ c, me, job, at, b });
    }
    if (possible.length !== 1) return null;
    const { c, me, job, at, b } = possible[0];
    if (!at || now - at < 8000 || (since && at > since) || this.handBusy(me)) return null;
    const pr = this.jobProg?.get(me), sig = JSON.stringify(b?.inv || {});
    if (pr?.since === at && (pr.sig !== sig || (b && Math.hypot(b.x-pr.x,b.z-pr.z) > 6) || now - pr.at < 8000)) return null;
    this.gpsAt = now;
    this.jobProg ||= new Map();
    this.jobProg.set(me, { job, since: at, sig, x: b?.x ?? 0, z: b?.z ?? 0, at: pr?.since === at ? pr.at : at, gps: true });
    this.engine.log("hub", `${c.name}: GPS stall candidate "${job}" -> checking for progress before stopping`);
    return c.name;
  }
  queuedFor(name, uuid, text = "") {
    const c = this.embodied().find((x) => x.name.toLowerCase() === String(name).toLowerCase());
    if (!c || this.isDismissed(c.name)) return;
    if (/^Info: Command feedback:|\[hub\] \((wake|far chat|idle|along:[a-z]+|turn)\)|^Other AI Message/i.test(String(text || ""))) return;
    const me = c.name.toLowerCase();
    this.deaf ||= new Map();
    let d = this.deaf.get(me) || {};
    // a new wait after it was asked = a new episode (the old one's stage made the next wait "still deaf" at once)
    if (!d.since || (d.uuid && uuid && d.uuid!==uuid) || (this.lastReq.get(me)?.at || 0) >= d.since) d = { since: Date.now() };
    d.uuid = uuid; d.last = Date.now();
    if (/^User\s*Message(?:\(|:)/i.test(text) && !text.includes(FREE_TAG)) d.playerAt ||= d.last;
    this.deaf.set(me, d);
  }
  wakeReport(ev) {
    const me=String(ev.name||"").toLowerCase(), d=this.deaf?.get(me);
    if (!d || !d.op || Number(ev.op)!==d.op || (this.lastReq.get(me)?.at||0)>=d.since) return;
    d.ack=ev.ok===true;
    this.engine.log("hub",me+": conversation queue "+(d.ack?"accepted wake":"wake failed")+" ("+(ev.reason||"unknown")+"), waiting for a new request");
  }
  deafWatch(cur) {
    if (this.mc().deafWatch === false || !this.deaf?.size || !cur || Date.now() - (cur.at || 0) > 30_000) return [];
    const now = Date.now(), out = [];
    const anyReq = Math.max(0, ...[...this.lastReq.values()].map((r) => r.at || 0));
    for (const [me, d] of this.deaf) {
      const asked = this.lastReq.get(me)?.at || 0;
      if (asked >= d.since) { if (d.stage) this.engine.log("hub", `${me}: the mod asks for it again (was deaf ${Math.round((asked - d.since) / 1000)} s)`); this.deaf.delete(me); continue; }
      const waiting = d.playerAt && now - d.playerAt >= 40_000 && anyReq >= d.playerAt + 20_000;
      if (this.typingTurns.has(me) || (!waiting && (now - d.since < 75_000 || anyReq < d.since + 20_000))) continue;
      const c = this.embodied().find((x) => x.name.toLowerCase() === me);
      if (!c) continue;
      if (this.isDismissed(me)) { this.deaf.delete(me); continue; }
      const retry=d.stage===1 && !d.retried && now-d.at>=30000 && now-d.at<=90000;
      if (!d.stage || retry) {
        if (!retry) { d.stage=1; d.at=now; }
        else d.retried=true;
        const reset=!!(retry && d.ack && !d.playerAt && now-d.last>15000 && !this.handBusy(me) && !this.playerWaiting());
        d.op=this.engine.pushOp({op:"unstick",name:c.name,uuid:d.uuid||"",playerWaiting:!!d.playerAt,reset,expires:now+15000});
        d.ack=false;
        this.engine.log("hub",c.name+": queued events for "+Math.round((now-d.since)/1000)+" s, "+(reset?"requested individual queue reset":"requested conversation wake"));
        out.push(c.name);
      } else if (d.stage === 1 && now - d.at > 90_000) {
        d.stage = 2; d.at = now;
        this.engine.add({ kind: "event", type: "note", text: `${c.name}: 몸 모드가 이 캐릭터한테 말을 안 걸어요 (AI 연결 끊김) - 월드를 나갔다 다시 들어오면 돌아와요` });
        if (now - (this.deafToldAt || 0) > 10 * 60_000) {
          this.deafToldAt = now;
          const names = [...this.deaf].filter(([, x]) => x.stage >= 1).map(([k]) => this.embodied().find((x) => x.name.toLowerCase() === k)?.name || k);
          this.engine.pushOp({ op: "tell", text: `§e[허브] ${names.join(", ")}: 몸 모드가 AI를 안 불러서 멈춰 있어요. 월드를 저장 후 나갔다가 다시 들어오면 돌아와요.§r` });
        }
        this.engine.log("hub", `${c.name}: still deaf after the unstick -> told the player to rejoin the world`);
        out.push(c.name);
      }
    }
    return out;
  }
  idleOn() { return this.selfLoopOn() && (Number(this.mc().idleNudgeSec ?? 45) || 0) > 0; }
  owe(name, { why = "", said = "" } = {}) {
    if (this.mc().owedWork === false) return;
    const me = String(name || "").toLowerCase();
    if (!me || this.isDismissed?.(me)) return;
    this.owed ||= new Map();
    const old = this.owed.get(me);
    this.owed.set(me, { at: old?.at || Date.now(), why: old?.why && !said ? old.why : why, said: said || old?.said || "", tries: old?.tries || 0 });
    if (!old) this.engine.log("hub", `${name}: owes its next step (${why}${said ? `: "${String(said).slice(0, 60)}"` : ""}) -> picked up when ${this.store.config.userName || "the player"} pauses`);
  }
  sunTurn(c,answer) {
    if (!c || this.engine.packProfile?.()?.id!=="sunlit" || !(independent(this.modeFor(c)) || this.orderOf(c.name)?.kind==="free") || !this.isFree(c) || answer.later || answer.speechOnly) return false;
    const selection={}, cmd=sunChoice(this,c.name,selection);
    if (!cmd || this.recoveringTask(c.name.toLowerCase(),cmd)) return false;
    clearPersonalPlans(answer);
    delete answer.order; delete answer.steps;
    answer.message=""; answer.command=cmd;
    Object.defineProperty(answer,"__sun",{value:true,configurable:true});
    Object.defineProperty(answer,"__farmView",{value:selection.view,configurable:true});
    Object.defineProperty(answer,"__farmTools",{value:selection.tools,configurable:true});
    return true;
  }
  idleWatch(cur) {
    if (!this.idleOn() || !cur?.companions?.length || Date.now() - (cur.at || Date.now()) > 30_000) return [];
    const mc = this.mc(), now = Date.now();
    const sec = Math.max(15, Number(mc.idleNudgeSec ?? 45) || 45);
    this.idleSeen ||= new Map(); this.idleAt ||= new Map();
    const lastUser = [...(this.engine.session?.entries || [])].reverse().find((e) => e.kind === "user");
    const quietSince = this.playerLine?.at || lastUser?.t || this.engine.session?.startedAt || now;
    const afk = Math.max(0, Number(mc.selfCheckAfkMin ?? 45) || 0);
    const talking = now - quietSince < 20_000 || (afk && now - quietSince > afk * 60_000);
    const pending = this.plans.some((p) => !p.done && now - p.at < 90_000);
    const out = [];
    this.owed ||= new Map();
    const workers=this.present().slice();
    if (cur.sunlit && mc.sunlitHelp!==false) {
      const equipped=c=>{
        const inv=this.bodyOf(c.name)?.inv;
        return Number(!!(inv?.["society:magic_shears"] || inv?.["society:milk_pail"]));
      };
      workers.sort((a,b)=>equipped(b)-equipped(a));
    }
    for (const c of workers) {
      const me = c.name.toLowerCase();
      const b = cur.companions.find((x) => String(x.name).toLowerCase() === me);
      if (!b || !Number.isFinite(b.x) || (b.dim && cur.dimension && b.dim !== cur.dimension)) { this.idleSeen.delete(me); continue; }
      if (this.company(me) || this.arrivalUntil.get(me) > now) { this.idleSeen.delete(me); continue; }
      const job = String(this.jobs.get(me) || "");
      const following = /^follow\b/i.test(job);
      const loose = following && this.looseFollower(c);
      const idle = b.busy === false && !following;
      // v0.66.1: the idle note it was sent never came back as its own turn (another event was asked instead) -> owed
      const ip = this.idlePending?.get(me);
      if (ip && !ip.lost && (this.lastReq.get(me)?.at || 0) > ip.at + 1500 && now - ip.at > 10_000) {
        ip.lost = true;
        this.engine.log("hub", `${c.name}: its idle note was passed over (the mod asked about something newer)`);
        if (idle || loose) this.owe(c.name, { why: "note passed over", said: ip.said });
      }
      let owed = this.owed.get(me) || null;
      if (owed && (now - owed.at > 6 * 60_000 || owed.tries >= 3 || this.isDismissed(me))) { this.owed.delete(me); owed = null; }
      const ord = this.orders.get(me);
      // v0.40: a follow the player asked for holds; so does a job that is reporting or waiting for "more?" (a job that
      // stalled with nothing running gets the nudge, and the nudge picks the job up again without a model call)
      const held = ord && (ord.kind === "follow" || (ord.kind === "job" && (ord.phase === "reporting" || (ord.phase === "asked" && now - (ord.askedAt || 0) < 3 * 60_000))));
      // an owed step that is being done (a job runs again) is no longer owed
      if (owed && !idle && !loose) { this.owed.delete(me); owed = null; }
      if ((!independent(this.modeFor(c)) && !owed?.said) || this.moments.resting(me) || this.moments.social.paired(me) || this.moments.social.waits.has(me) || held || this.handBusy(c.name) || this.building?.has(me) || this.steps.get(me)?.list?.length || (!idle && !loose)) { this.idleSeen.delete(me); continue; }
      const kind = idle ? "idle" : "tagging";
      let rec = this.idleSeen.get(me);
      if (!rec || rec.kind !== kind) { rec = { kind, at: now }; this.idleSeen.set(me, rec); }
      const need = owed ? 10_000 : idle ? sec * 1000 : Math.max(90, sec * 2) * 1000;
      // owed work: the player only has to pause for a moment; only its own pending answer holds it back
      const busyTalk = owed ? (now - quietSince < 8_000 || this.plans.some((p) => !p.done && now - p.at < 90_000 && !p.servedBy?.has(me))) : talking || pending;
      if (busyTalk || this.fixingNow?.has(me) || now-(this.lastReq.get(me)?.at||0)<(owed?4000:8000)) continue;
      // v0.109.0: 180 s and 60 s after a free-time round before (12-24 21:29-21:30:47 two stood about for 105 / 126 s)
      const wait=owed ? 25000 : 90000;
      const recovery = this.store.saveMeta?.[this.store.config.world]?.workHolds?.[me]?.recovery;
      const recovered = idle && !job && recovery && now>=recovery.until && now-recovery.until<120000 && (this.idleAt.get(me)||0)<recovery.until;
      const nudge=(recovered || (now-rec.at>=need && now-(this.idleAt.get(me)||0)>=wait && (owed || now-(this.engine.lastFreeAt||0)>=30000))) && !this.deaf?.get(me)?.stage;
      // A fresh survey can start work without waking the model or waiting for its chat cooldown.
      const farmReady=now-rec.at>=8000 && now-(this.idlePending?.get(me)?.at||0)>=30000 &&
        now-(this.jobAt.get(me)||0)>=8000 && now-(cur.at||0)<15000;
      if (!owed && idle && (farmReady || nudge)) {
        const a={};
        if (this.sunTurn(c,a) && (nudge || a.command.startsWith("farm "))) {
          const chosen=a.command;
          this.hubCommands(c.name,a,null,"free");
          if (a.__hand) {
            this.lastSource.set(me,"free"); this.jobAt.set(me,now); this.jobs.set(me,chosen);
            this.idleAt.set(me,now); rec.at=now;
            this.engine.add({kind:"event",type:"note",text:c.name+" · 농장 돕기 ("+chosen+")"});
            out.push(c.name); continue;
          }
        }
      }
      if (!nudge) continue;
      if (!recovered && !owed && idle && this.finishIdle(c)) { this.idleAt.set(me, now); rec.at = now; out.push(c.name); continue; }   // v0.171.0
      const sc = this.selfChecks?.get(me);
      if (sc && (now - sc.at < (owed ? 15_000 : 40_000) || sc.hour.filter((t) => now - t < 3_600_000).length >= Math.max(1, Number(mc.selfCheckPerHour ?? 20) || 20))) continue;
      this.idleAt.set(me, now);
      const idleFor = Math.max(1,now - rec.at);
      if (owed) owed.tries++;
      (this.idlePending ||= new Map()).set(me, { at: now, idle: idleFor, job, said: owed?.said || "", owed: Boolean(owed) });
      rec.at = now;
      this.engine.pushOp({ op: "info", name: c.name, text: `[hub] (idle) You have had nothing to do for a while. Pick your own next thing.` });
      this.engine.log("hub", owed ? `${c.name}: owed step (${owed.why}${owed.said ? `: "${owed.said.slice(0, 50)}"` : ""}) -> idle check now (try ${owed.tries}/3)` : `${c.name}: ${kind === "idle" ? "standing with nothing to do" : "only tagging along"} for ${Math.round(idleFor / 1000)} s -> idle check`);
      out.push(c.name);
    }
    return out;
  }
  /** v0.39: a build of this companion finished -> its project's first open build milestone (and the gathering before it) is done. */
  buildMilestone(name, bp) {
    const life = this.store.life(), key = String(name).toLowerCase();
    const p = life.projects?.[key];
    if (!p?.parts?.length) return "";
    const GATHER = /\b(gather|collect|get|mine|chop|cut|stock|materials?)\b|모으|모아|캐|재료/i;
    const i = p.parts.findIndex(x => {
      if (x.done || GATHER.test(x.text) || /\b(furnish|decorate|light|outfit|interior)\b|꾸미|장식|조명/i.test(x.text)) return false;
      if (bp === "farm_fence") return /\bfence\b|울타리/i.test(x.text);
      const type = houseMilestone(x.text);
      if (type && bp) return type === bp;
      return /\b(build|built|construct|house|outpost|shelter|shack|bunker|lookout|armory|base|home)\b|짓|지어|집|기지|창고/i.test(x.text) || !!type;
    });
    if (i < 0) return "";
    const notes = [];
    for (let k = 0; k <= i; k++) if (!p.parts[k].done && (k === i || GATHER.test(p.parts[k].text))) { p.parts[k].done = true; notes.push(`${p.who || name} 프로젝트 진행: ${p.parts[k].text} 완료`); }
    this.store.saveLife();
    this.engine.emit("life", { life });
    for (const text of notes) this.engine.add({ kind: "event", type: "note", text });
    this.engine.log("hub", `${name}: build finished -> milestone "${p.parts[i].text}" done`);
    return p.parts[i].text;
  }
  /**
   * v0.37: a long walk that stopped moving. 11-28 21:24 Alex got "goto 1290 65 52" (the old base, ~1200 blocks)
   * and stood at a coast 250 blocks out for 30 minutes while it still counted as busy; "where are you?" got "halfway
   * there". A goto that has not got 3 blocks closer for gotoStallMin minutes and is still far from its target: with
   * teleporting allowed the hub puts it there (it was going there anyway), else it is stopped and told.
   */
  /**
   * v0.45: a companion that went into another dimension on its own (12-04 16:55 Noor's "goto 1867 63 1161" led
   * through a nether portal; the hub then "finished" the stuck walk with a jump 1900 blocks into the nether and the body
   * was lost until the player summoned it at 17:47). When a companion's dimension changes while the player stayed
   * where they are (not in the 30 s after the player's own trip), and it is not where the player is: after 4 s its job
   * is stopped and it is summoned back to the player; the model is told the way went through a portal.
   */
  strayWatch(cur) {
    const mc = this.mc();
    if (mc.portalStrayReturn === false || !cur?.companions?.length || !cur.dimension) return;
    const now = Date.now();
    this.dimSeen ||= new Map();
    this.strays ||= new Map();
    if (this.playerDim?.dim !== cur.dimension) this.playerDim = { dim: cur.dimension, at: now };
    const nick = this.engine.gameStatus?.playerName || mc.playerName || "";
    for (const c of this.present()) {
      const me = c.name.toLowerCase();
      const b = cur.companions.find((x) => String(x.name).toLowerCase() === me);
      if (!b?.dim) continue;
      const prev = this.dimSeen.get(me);
      this.dimSeen.set(me, { dim: b.dim, at: prev?.dim === b.dim ? prev.at : now });
      const s = this.strays.get(me);
      if (b.dim === cur.dimension) { if (s && !s.sent) this.strays.delete(me); continue; }
      if (!s && prev && prev.dim !== b.dim && prev.dim === cur.dimension && now - this.playerDim.at > 30_000) this.strays.set(me, { at: now, from: prev.dim, to: b.dim, job: String(this.jobs.get(me) || "") });
      const t = this.strays.get(me);
      if (!t || t.sent || now - t.at < 4000) continue;
      t.sent = now;
      const where = String(t.to).replace("minecraft:", "");
      this.steps?.delete?.(me);
      this.engine.pushOp({ op: "cmd", name: c.name, line: "stop", started: -1 });
      this.jobs.delete(me);
      this.engine.pushOp({ op: "summon", name: c.name, why: "portal" });
      this.engine.add({ kind: "event", type: "note", text: `${c.name}: 혼자 포털로 ${where}에 들어가서 데려옴${t.job ? ` (하던 일 "${t.job}" 멈춤)` : ""}` });
      this.engine.log("hub", `${c.name}: went into ${t.to} on its own (player in ${cur.dimension})${t.job ? ` during "${t.job}"` : ""} -> job stopped, summoned back`);
      this.engine.hubNote(c.name, `(portal) You walked into a portal by accident and ended up in ${where}, alone. The hub brought you back next to ${nick || "the player"} and stopped "${t.job || "what you were doing"}" - that way leads through the portal. Say so in a short line if you like; pick a way around it or something else.`, 0);
    }
    for (const [me, t] of this.strays) if (t.sent && now - t.sent > 60_000) this.strays.delete(me);
  }
  gotoWatch(cur) {
    const mc = this.mc();
    const min = Number(mc.gotoStallMin ?? 1.5) || 0;
    if (min <= 0 || !cur?.companions?.length || this.engine.worldAsk || (cur.at && Date.now()-cur.at>15000)) return [];
    const out = [];
    this.gotoSeen ||= new Map();
    for (const c of this.embodied()) {
      const me = c.name.toLowerCase();
      const b = cur.companions.find((x) => String(x.name).toLowerCase() === me);
      const job = String(this.jobs.get(me) || "");
      const m = /^goto\s+(-?\d+)(?:\s+(-?\d+))?(?:\s+(-?\d+))?\s*$/i.exec(job);
      if (!b || !Number.isFinite(b.x) || !m || this.jobEnded?.get(me) === job || this.handBusy(c.name) || this.building?.has(me)) { this.gotoSeen.delete(me); continue; }
      // v0.45: a goto's place is in the player's dimension; a companion in another one (12-04 16:55 Noor walked into
      // a nether portal on the way) is not measured against it - strayWatch brings it back
      if (b.dim && cur.dimension && b.dim !== cur.dimension) { this.gotoSeen.delete(me); continue; }
      const tx = Number(m[1]), tz = Number(m[3] ?? m[2]), ty = m[3] !== undefined ? Number(m[2]) : null;
      const d = Math.round(Math.hypot(b.x - tx, b.z - tz));
      let rec = this.gotoSeen.get(me);
      const stamp = this.jobAt.get(me);
      const distance = Math.hypot(d, ty === null ? 0 : (b.y ?? ty) - ty);
      if (!rec || rec.job !== job || rec.stamp !== stamp) {
        rec = { job, stamp, best: distance, at: Date.now() };
        this.gotoSeen.set(me, rec);
      }
      if (rec.door) {
        const [x,y,z] = rec.door;
        const atDoor = Math.hypot(b.x-x,b.z-z) <= 2 && Math.abs((b.y ?? y)-y) <= 2;
        if (!atDoor && Date.now()-rec.legAt < 20000 && (b.busy !== false || Date.now()-rec.legAt < 3500)) continue;
        delete rec.door;
        rec.best = distance; rec.at = Date.now(); rec.still = null;
        if (!this.walkArrived(c.name,job,b)) {
          this.engine.pushOp({op:"cmd",name:c.name,line:job,started:-1});
          this.planWalkSeen?.delete(me);
        }
        continue;
      }
      if (distance < rec.best - 2) { rec.best = distance; rec.at = Date.now(); }
      const busy = b.busy === true || (b.busy !== false && this.engine.bodyBusy?.(c.name) === true);
      const blocked=b.noRoute && b.noRoute[0]===tx && b.noRoute[1]===ty && b.noRoute[2]===tz &&
        cur.at>stamp && Date.now()-stamp>=12000;
      if (!busy && !blocked) { rec.at = Date.now(); rec.still = null; continue; }
      if (!rec.still || Math.hypot(b.x-rec.still.x,b.z-rec.still.z) > 8 || Math.abs((b.y ?? 0)-rec.still.y) > 6) rec.still = {x:b.x,y:b.y ?? 0,z:b.z,at:Date.now()};
      const stillSec = Math.max(0, Number(mc.gotoStuckSec ?? 30) || 0) * (distance <= 6 ? 0.5 : 1);
      const stuck = stillSec > 0 && Date.now()-rec.still.at >= stillSec*1000 && Date.now()-rec.at >= stillSec*1000;
      if (rec.done || this.walkArrived(c.name, job, b)) continue;
      // v0.166.0 (12-27 12:23 Alex): the goal is inside a building without an entrance: right outside is as far as it goes.
      // It used to be put inside, and then had to be let out again.
      if (b.sealed && b.sealed[0] === tx && b.sealed[1] === ty && b.sealed[2] === tz && cur.at > stamp) {
        rec.done = true;
        this.engine.log("hub", `${c.name}: "${job}" lies inside a building with no way in -> stops outside (${d} blocks left)`);
        this.endWalk(c.name, job, "position (outside)", "That spot is inside a building with no entrance. You stand right outside it; do not try to go in.");
        out.push(c.name);
        continue;
      }
      // Try the entrance instead of repeatedly pathing straight through a wall.
      const hut = this.houseUnder(tx,tz,b.dim || cur.dimension);
      const door = hut?.pl.house.door;
      if (door?.length === 3 && !rec.viaDoor && (blocked || Date.now()-rec.at >= 15000) && Math.hypot(b.x-door[0],b.z-door[2]) > 3) {
        rec.viaDoor = true; rec.door = door.map(Number); rec.legAt = Date.now();
        this.engine.pushOp({op:"cmd",name:c.name,line:"goto " + door.join(" "),started:-1});
        continue;
      }
      // v0.133.0: with the jump allowed, a blocked walk of its own ends at its goal too. It used to be given up ("No safe
      // approach"), 34 times in the logs, mostly between two places inside the base.
      if (blocked && Date.now()-rec.at>=6000 && (mc.allowTeleport===false || mc.gotoUnstick===false)) {
        rec.done=true;
        this.stopWalk(c.name,job,"여러 방향에서 길을 찾았지만 통로가 막혀 있어요");
        out.push(c.name);
        continue;
      }
      if (!stuck && !(blocked && Date.now()-rec.at >= 12000) && Date.now() - rec.at < min * 60_000) continue;
      rec.done = true;
      const waited = Math.round((Date.now() - rec.at) / 1000), ko = waited < 90 ? `${waited}초` : `${Math.round(waited / 60)}분`;
      if (mc.allowTeleport !== false && mc.gotoUnstick !== false) {
        this.requestLanding(c.name,job,tx,ty ?? (hut ? hut.b.y0 + 1 : Math.max(64, Math.floor(b.y))),tz,cur.dimension || "",ty!==null || !!hut);
        this.engine.add({ kind: "event", type: "note", text: `${c.name}: ${d}칸 남기고 ${ko}째 길이 막혀서 목적지로 순간이동 (${tx}, ${tz})` });
        this.engine.log("hub", `${c.name}: "${job}" did not get closer for ${waited} s${stuck ? " and stayed on one spot" : ""} (${d} blocks left) -> teleported there`);
      } else {
        this.stopWalk(c.name,job,"목적지로 가는 길이 계속 막혀 있어요");
      }
      out.push(c.name);
    }
    return out;
  }
  /**
   * v0.35.2: the jobs to pick up again after a game restart (the mod forgets them; the hub keeps them in
   * data\\resume.json): each embodied companion's current mod command, where it came from and the planned steps after it.
   */
  snapshotJobs() {
    const out = {};
    for (const c of this.embodied()) {
      const me = c.name.toLowerCase();
      const job = String(this.jobs.get(me) || "").trim();
      const company=this.company(me);
      if (company?.kind==="follow" && !this.match?.busy?.(me) && this.companyTarget(company) &&
          (!job || /^follow\b/i.test(job) || quickCompanyAction.test(job) || this.jobEnded?.get(me)===job)) {
        out[c.name]={job:"follow "+this.companyTarget(company),source:"player",at:this.jobAt.get(me)||company.at,
          steps:[],planSource:"player",company:{target:this.companyTarget(company),trip:Boolean(company.trip)}};
        continue;
      }
      if (!job || notCommand(job) || /^(idle|stop|bodylang)\b/i.test(job) || this.jobEnded?.get(me) === job) continue;
      // A fresh dig command starts at the live player, not the old excavation.
      if (/^dig_(stairs|tunnel)\b/i.test(job) || (this.orderOf(me)?.kind === "tag" && /^follow\b/i.test(job))) continue;
      if (this.match?.busy?.(c.name)) continue;   // v0.61.6: a match is not picked up again
      const plan = this.steps.get(me);
      out[c.name] = { job, source: this.lastSource.get(me) || "auto", at: this.jobAt.get(me) || Date.now(), steps: plan?.list?.slice(0, 12) || [], planSource: plan?.source || "" };
    }
    return out;
  }
  /** Hands the saved jobs back (one note each; the note is answered with the job itself, no model call). */
  resumeJobs(saved, names = null) {
    const out = [];
    const nick = this.engine.gameStatus?.playerName || this.mc().playerName || "";
    for (const [name, r] of Object.entries(saved || {})) {
      const c = this.embodied().find((x) => x.name.toLowerCase() === name.toLowerCase());
      if (!c || (names && !names.some((n) => n.toLowerCase() === name.toLowerCase()))) continue;
      let job = String(r.job || "").trim();
      if (!job || /^dig_(stairs|tunnel)\b/i.test(job)) continue;
      if (/^follow\b/i.test(job) && nick && !r.company) job = "follow "+nick;
      if (/^build_plan\b/i.test(job)) {   // v0.171.0: the plan itself is not in the job's name
        const open = this.engine.finishReady?.() && (this.store.life().places || []).find((p) => p.todo && String(p.owner).toLowerCase() === c.name.toLowerCase() && bareName(p) === job.replace(/^build_plan\s+/i, "").split(/\s/)[0]);
        if (!open) continue;
        job = `finish_build ${bareName(open)}`;
      }
      const me = c.name.toLowerCase();
      if (this.jobs.has(me) && (this.jobAt.get(me) || 0) > (Number(r.at) || 0)) {
        this.engine.log("hub", `${c.name}: saved job is older than its current job -> keeps current work`);
        continue;
      }
      if (r.company && /^follow\s+\S+$/i.test(job) && job.slice(7)===r.company.target) {
        if (!this.ordersOn() || this.isDismissed(me) || this.handBusy(me) || (this.jobAt.get(me)||0)>(Number(r.at)||0)) continue;
        this.setOrder(c.name,{kind:"follow",pinned:true,trip:!!r.company.trip,target:r.company.target},"resumed company");
        this.note(me,job); this.lastSource.set(me,"player");
        out.push({name:c.name,job});
        continue;
      }
      this.resumeFor ||= new Map();
      this.resumeFor.set(me, { job, queuedAt: Date.now(), source: r.source || "auto", steps: Array.isArray(r.steps) ? r.steps : [], planSource: r.planSource || r.source || "auto" });
      this.engine.pushOp({ op: "info", name: c.name, text: `[hub] (resume) ${job} || The game was restarted; you are picking up what you were doing before it closed.` });
      this.engine.log("hub", `${c.name}: game restarted -> picks up "${job}"${r.steps?.length ? ` (+${r.steps.length} planned steps)` : ""}`);
      out.push({ name: c.name, job });
    }
    return out;
  }
  leashCheck(cur) {
    if (this.mc().freeLeash === false || !cur || !Number.isFinite(cur.x) || Date.now() - (cur.at || Date.now()) > 30_000) return [];
    const nick = this.engine.gameStatus?.playerName || this.mc().playerName || "";
    if (!nick) return [];
    this.leashAt = this.leashAt || new Map();
    const out = [];
    for (const c of this.embodied()) {
      const me = c.name.toLowerCase();
      const b = (cur.companions || []).find((x) => String(x.name).toLowerCase() === me);
      if (!b || !Number.isFinite(b.x) || (b.dim && cur.dimension && b.dim !== cur.dimension)) continue;
      const job = String(this.jobs.get(me) || "");
      if (!job || /^(follow|stop|idle)\b/i.test(job) || this.lastSource.get(me) === "player") continue;
      if (this.handBusy(c.name) || this.building?.has(me)) continue;
      const d = Math.round(dist3(b, cur));
      const limit = rangeOf(this.modeFor(c)) + Math.max(0, Number(this.mc().leashSlack ?? 40) || 0);
      const seen = (this.leashSeen ||= new Map()).get(me);
      const sig = JSON.stringify(b.inv || {});
      if (!seen || dist3(seen, b) > 4 || seen.sig !== sig) this.leashSeen.set(me, { x: b.x, y: b.y, z: b.z, sig, at: Date.now(), idle: seen?.idle || 0 });
      const rec = this.leashSeen.get(me);
      const busy = b.busy === true || (b.busy !== false && this.engine.bodyBusy?.(c.name) === true);
      if (busy) rec.idle = 0; else if (!rec.idle) rec.idle = Date.now();
      const hardSet = Number(this.mc().leashHard ?? 0) || 0;
      const hard = hardSet > 0 ? Math.max(limit, hardSet) : Infinity;
      const stallMs = Math.max(30, Number(this.mc().leashStallSec ?? 180) || 180) * 1000;
      const why = d > hard ? "edge" : !busy && rec.idle && Date.now() - rec.idle > 30_000 ? "idle" : busy && Date.now() - rec.at > stallMs ? "stuck" : "";
      if (d <= limit || !why || Date.now() - (this.leashAt.get(me) || 0) < 120_000) continue;
      if (why !== "edge" && this.roams(c.name)) continue;
      // v0.39: standing idle far off -> first its own next thing (idle check), not a walk back to stand next to the
      // player (11-29 01:23-01:25 all three were called back like that); called back only if the check changed nothing
      if (why === "idle" && this.idleOn() && independent(this.modeFor(c)) && Date.now() - (this.idleAt?.get(me) || 0) > 240_000) continue;
      this.leashAt.set(me, Date.now());
      this.steps.delete(me);
      this.note(me, `follow ${nick}`);
      this.lastSource.set(me, "auto");
      this.engine.pushOp({ op: "follow", name: c.name, to: nick, why: "leash" });
      const reason = why === "edge" ? `farther than the hub lets anyone go (${hard} blocks)` : why === "idle" ? "and you were just standing there with nothing to do" : `and you have not moved or picked anything up for ${Math.round(stallMs / 60000)} minutes (stuck)`;
      this.engine.pushOp({ op: "info", name: c.name, text: `[hub] You are ${d} blocks away from ${nick} on a job you picked yourself (${job}), ${reason}. The hub called you back: you are following ${nick} now (command ""). Say in one short line that you are heading back, if it fits.` });
      this.engine.add({ kind: "event", type: "note", text: `${c.name}: 멀리서 ${why === "edge" ? "너무 멀어져서" : why === "idle" ? "할 일 없이 서 있어서" : "한참 막혀 있어서"} 다시 불러옴 (${d}칸 · ${job})` });
      this.engine.log("hub", `${c.name}: ${d} blocks away on its own job "${job}" (${why}; limit ${limit}, edge ${hard}) -> called back (follow ${nick})`);
      out.push(c.name);
    }
    return out;
  }
  /** v0.32: the game script sent this companion at a monster that went for the player. */
  guardStarted(name, mob) { this.guarding = this.guarding || new Map(); this.guarding.set(String(name).toLowerCase(), { mob, at: Date.now() }); }

  /** The first companion asked about a player line gets its planned answer (shared by the normal path and the prefetch). */
  serveFirst(name, me, answers, plan) {
    const zero = { prompt: 0, completion: 0 };
    if (plan.dispatched?.has(me) && !answers[me]) return quietTurn();
    if (!answers[me]) return { text: QUIET("Nothing planned for you."), usage: zero };
    if (this.isDismissed(me) || plan.guards?.get(me)?.() === false) return quietTurn();
    let mine = answers[me]; delete answers[me];
    const w = this.waitTurn(name, me, mine, plan, answers);
    if (w === "quiet") return { text: QUIET("Your planned line comes after another companion's; wait."), usage: zero };
    if (w) mine = w;
    // The mod asks the other companions only after this one "said" something: a silent nod keeps the turn moving.
    if (!mine.message && Object.values(answers).some((a) => a && typeof a === "object" && (a.command || a.message))) {
      if (mine.speechOnly || (this.mc().protectJobs !== false && !mine.command && this.jobFragile(me))) { const r = this.serve(name, mine, answers.__usage || zero, plan); this.passTurns(name, plan); return r; }
      mine.message = NOD;
    }
    return this.serve(name, mine, answers.__usage || zero, plan);
  }
  /**
   * v0.32: the hub reads the player's chat from the game log within about a second, but the body mod asks only when its
   * one answer thread is free (2026-11-27 01:20: 98 s later). The group call starts at once from the mod's last request
   * (same system prompt and history, the new line in place of the last user message); when the mod asks, the plan is
   * ready. Skipped when a line is being held ("+"), for chat commands, free time and with one companion.
   */
  directTarget(text) {
    if (this.mc().modGroupReply === false || !text || isHeld(text, this.mc().holdMarker) || isChatCommand(text) || isFreeTime(text)) return null;
    const group = this.present();
    if (group.length < 2) return null;
    const { ids, everyone } = addressed(text, this.store.characters.filter((c) => c.enabled !== false));
    if (everyone || ids.size !== 1) return null;
    const c = group.find((x) => ids.has(x.id));
    const line = text.trim().toLowerCase();
    return c && namesOf(c).some((n) => {
      n = n.toLowerCase();
      if (!line.startsWith(n)) return false;
      return /^(?:아|야)?(?:$|[\s.,!?…，。？！])/.test(line.slice(n.length));
    }) ? c : null;
  }
  directTurn(c, text, newLine = false) {
    const now = Date.now();
    for (const [id,t] of this.directTurns) if (now-t.at > 120_000 || !t.valid()) this.directTurns.delete(id);
    const old = [...this.directTurns.values()].reverse().find((t) => t.text === text && t.name === c.name);
    if (old && (!newLine || (!old.fromLog && now-old.at < 3000))) { if (newLine) old.fromLog = true; return old; }
    const id = this.directSeq = Math.max(now, (this.directSeq || 0) + 1);
    const me = c.name.toLowerCase();
    this.directLatest.set(me, id);
    const live = this.turnGuard(c.name);
    const turn = { id, at: now, text, name: c.name, valid: () => live() && this.directLatest.get(me) === id, fromLog: newLine };
    this.directTurns.set(turn.id, turn);
    return turn;
  }
  askDirect(turn, req) {
    if (turn.promise) return turn.promise;
    const ask = async () => {
      if (this.mc().autoShotOnLook !== false && wantsLook(turn.text)) await this.engine.lookNow().catch(() => false);
      if (!turn.valid()) throw STALE_TURN;
      const msgs = req.messages.map((m) => ({ ...m }));
      const last = [...msgs].reverse().find((m) => m.role === "user" && typeof m.content === "string");
      if (!last) throw new Error("호명 응답에 쓸 대화 기록이 없어요.");
      const payload = parseJsonMaybe(last.content);
      const line = `User Message: [${this.engine.gameStatus?.playerName || this.store.config.userName}]: ${turn.text}`;
      last.content = payload && typeof payload === "object" ? JSON.stringify({ ...payload, userMessage: line }) : line;
      const epoch=this.teamEpoch;
      const c=this.present().find(c=>c.name===turn.name);
      const extra="The player called you by name. Answer for yourself, using your current job and inventory.\n"+(c?teamPrompt(this,[c]):"");
      const r = await this.call(this.prepare(msgs, req.character, {extra}), req.body);
      if (!turn.valid()) throw STALE_TURN;
      const a = extractJson(tidyText(r.text));
      if (c && coordinate(this,a?.team,turn.text,[c],{},null,epoch))
        return {answer:{command:"",message:"",speechOnly:true},usage:r.usage,decidedAt:Date.now()};
      if (!a || typeof a !== "object" || !("command" in a || "message" in a)) throw new Error("호명 응답을 읽지 못했어요.");
      return { answer: tidy(a), usage: r.usage, decidedAt: Date.now() };
    };
    const ctx = { name: turn.name, valid: turn.valid, talk: true };
    turn.promise = callFor.run(ctx, ask).finally(() => this.endTyping(ctx));
    return turn.promise;
  }
  async directReply(turn, req) {
    if (!turn.valid() || turn.claimed) return quietTurn();
    turn.claimed = true;
    this.heardPlayer.set(turn.name.toLowerCase(), Date.now());
    this.autoSteps.set(turn.name.toLowerCase(), 0);
    try {
      const { answer, usage, decidedAt } = await this.askDirect(turn, req);
      if (!turn.valid()) return quietTurn();
      this.engine.log("hub", `direct reply: ${turn.name}, chat to decision ${decidedAt - turn.at} ms, decision to mod request ${Date.now() - decidedAt} ms`);
      return this.serve(turn.name, answer, usage, null, { source: "player", direct: true, line: turn.text });
    } catch (err) {
      turn.promise = null; turn.claimed = false;
      if (err === STALE_TURN) return quietTurn();
      throw err;
    }
  }
  canRelaySpeech(name) {
    if (this.mc().farHearing !== false) return true;
    const raw = this.engine.stateRaw, b = this.bodyOf(name);
    if (!b || !raw?.at || Date.now() - raw.at >= 30_000) return true;
    return (!b.dim || !raw.dimension || b.dim === raw.dimension) && dist3(raw, b) < 64;
  }
  directWake(turn) {
    if (!this.canRelaySpeech(turn.name)) return;
    if (!turn.woken && !turn.claimed && turn.valid()) turn.woken = Boolean(this.engine.pushOp({ op: "info", name: turn.name, text: `[hub] (direct:${turn.id})` }));
  }
  // Player2 asks once per body. Bind the echoes of one log event to a single shared plan,
  // including a near companion's normal User Message or an already-running prefetch.
  registerFar(text, notes, near) {
    if (this.mc().modGroupReply === false || isFreeTime(text) || isChatCommand(text)) return "";
    const names = new Set([...near, ...notes.map(x=>x.name)].map(n=>n.toLowerCase()));
    const group = this.present().filter(c => names.has(c.name.toLowerCase()));
    if (group.length < 2) return "";
    const at = Date.now(), id = this.farSeq = Math.max(at,(this.farSeq || 0)+1);
    for (const [k,t] of this.farTurns) if (at-t.at > 90_000 || this.farTurns.size >= 32) this.farTurns.delete(k);
    const plan = this.plans.findLast(p => !p.farId && p.key === text && at-p.at < 3000);
    const turn = {id, at, text, group, guards:this.planGuards(group), plan,
      quiet: notes.filter(n=>n.quiet).map(n=>n.name)};
    if (plan) plan.farId = id;
    this.farTurns.set(id,turn);
    return `[group:${id}] `;
  }
  prefetch(text) {
    const mc = this.mc();
    const said = String(text || "").trim();
    if (!said || mc.modBridge === false || !mc.modBridge || mc.prefetch === false || mc.modGroupReply === false) return null;
    if (mc.chatCommands !== false && isChatCommand(said)) return null;
    if (isHeld(said, mc.holdMarker) || isFreeTime(said)) return null;
    const group = this.present();
    if (group.length < 2) return null;
    if (this.plans.some((p) => p.key === said && Date.now() - p.at < 90_000)) return null;
    const s = this.engine.session;
    if (s && s.entries.slice(-12).some((e) => e.kind === "user" && e.held && Date.now() - (e.t || 0) < 180_000)) return null;
    // the request of a companion that will hear the line (within 64 blocks), the newest first
    const st = this.engine.stateRaw;
    const near = (n) => {
      if (!st || !Number.isFinite(st.x) || Date.now() - (st.at || 0) > 30_000) return true;
      const b = (st.companions || []).find((x) => String(x.name).toLowerCase() === n);
      return !b || !Number.isFinite(b.x) || ((!b.dim || !st.dimension || b.dim === st.dimension) && Math.hypot(b.x - st.x, b.y - st.y, b.z - st.z) < 64);
    };
    const reqs = [...this.lastReq.entries()].filter(([n, r]) => Date.now() - r.at < 10 * 60_000 && group.some((c) => c.name.toLowerCase() === n)).sort((a, b) => b[1].at - a[1].at);
    const pick = reqs.find(([n]) => near(n)) || null;
    if (!pick) return null;
    const req = pick[1];
    const nick = this.engine.gameStatus?.playerName || mc.playerName || this.store.config.userName || "Player";
    const messages = JSON.parse(JSON.stringify(req.messages || []));
    const last = [...messages].reverse().find((m) => m.role === "user" && typeof m.content === "string");
    if (!last) return null;
    const line = `User Message: [${nick}]: ${said}`;
    const payload = parseJsonMaybe(last.content);
    if (payload && typeof payload === "object") { payload.userMessage = line; last.content = JSON.stringify(payload); }
    else last.content = line;
    const before = this.previousChat();
    const plan = { at: Date.now(), key: said, source: this.selfLoopOn() && FREE_GIVE_RE.test(said) ? "free" : "player", promise: null, all: {}, servedBy: new Set(), guards: this.planGuards(group), prefetch: true };
    const wantShot = mc.autoShotOnLook !== false && wantsLook(said);
    const first = req.character || { name: req.name };
    plan.promise = Promise.resolve(before?.promise.catch(() => ({})))
      .then(() => (wantShot ? this.engine.lookNow().catch(() => false) : null))
      .then(() => {
        const far = this.farTurns.get(plan.farId);
        return this.groupCall(messages, req.body || {}, first, far?.group || group, said, false, { held: [], before, guards: plan.guards, far });
      })
      .catch((e) => { plan.failed = e; this.engine.log("hub", `prefetch failed (${String(e.message).slice(0, 120)}) - the mod's own request will ask again`); return {}; })
      .then((a) => { plan.done = true; plan.answers = a; plan.all = { ...a }; plan.order = a?.__order || []; return a; });
    for (const c of group) this.autoSteps.set(c.name.toLowerCase(), 0);
    this.plans = [...this.plans.filter((p) => Date.now() - p.at < 120_000), plan].slice(-6);
    this.stats.prefetched = (this.stats.prefetched || 0) + 1;
    this.engine.log("hub", `prefetch: asking for everyone's answer to "${said.slice(0, 60)}" now (from ${req.name}'s last request)`);
    return plan;
  }

  /** v0.32: the player just said something (engine.userSay). */
  playerSaid(text, via = "game") {
    this.playerLine = { at: Date.now(), text: String(text || "") };
    if (!isChatCommand(text)) this.designer.playerSaid(text);   // v0.157.0
    this.moments.social.playerSaid(text);
    // v0.38.3: where the player looked when they said it (they turn round to the companion while it answers)
    try { const lk = this.lookNow(); if (lk) this.lookSaid = { at: Date.now(), pos: lk.slice(0, 3).map(Number), id: String(lk[3] || "") }; } catch {}
    if (this.mc().modBridge && isHeld(text, this.mc().holdMarker)) this.rememberHeld(text);
    if (this.mineChat(text)) { this.interruptBackground(); return; }
    try { if (!isChatCommand(text) && !isHeld(text, this.mc().holdMarker)) this.trip.hear(text); } catch (e) { this.engine.log("hub", `trip: ${e.message}`); }   // v0.172.0
    try { this.photoCall(text); } catch (e) { this.engine.log("hub", `called together: ${e.message}`); }
    const target = this.mc().modBridge && !this.held.length && this.directTarget(text);
    if (target) {
      const turn = this.directTurn(target, text, true);
      const req = this.lastReq.get(target.name.toLowerCase());
      if (this.canRelaySpeech(target.name) && this.mc().prefetch !== false && req?.messages && Date.now()-req.at < 600_000) this.askDirect(turn, req).catch(() => { if (!turn.claimed) turn.promise = null; });
    } else if (via === "game") { try { this.prefetch(text); } catch (e) { this.engine.log("hub", `prefetch: ${e.message}`); } }
    if (via === "game") this.ackSoon(this.playerLine);
    try { this.sortAsked(this.playerLine); } catch {}
    if (DECOR_WORDS_RE.test(String(text || "")) && !isChatCommand(text)) this.decorAsked = { at: Date.now(), text: String(text) };   // v0.137.0
    try { this.site?.playerSaid(text); } catch {}   // v0.49.0: "알아서" / "짓지 마" while a building spot is asked
    try { if (!isChatCommand(text)) this.moments?.contestWords(text); } catch (e) { this.engine.log("hub", `contest words: ${e.message}`); }   // v0.50.1
    this.interruptBackground();
  }
  photoCall(text) {
    const mc = this.mc();
    if (mc.gatherCall === false || !mc.modBridge || !this.ordersOn() || !this.along?.gatherAll || isChatCommand(text) || isHeld(text, mc.holdMarker)) return [];
    const kind = gatherWords(text);
    if (!kind) return [];
    const cast = this.present().filter((c) => !this.isDismissed(c.name) && !this.match?.inMatch?.(c.name.toLowerCase()));
    const to = addressed(text, cast);
    // "단체사진" and "다들 모여" mean everybody, also when one name is in the line
    const all = to.everyone || !to.ids.size || /단체|다\s*같이|다들|모두|전부|group|everyone|all of/i.test(text);
    // v0.172.0: "모여" in another dimension calls the party, not the ones who stayed home (a name in the line does)
    return this.along.gatherAll(all ? cast.filter((c) => !this.trip.blocked(c.name) || to.ids.has(c.id)) : cast.filter((c) => to.ids.has(c.id)), kind === "photo");
  }
  /**
   * v0.36: the model takes 10-40 s on a busy evening; a friend would at least look up. When nobody has answered the
   * player's line after ackSec, the companion it was meant for (named, else the nearest one within 12 blocks) nods.
   * Only a gesture played by the game script - no model call, no words.
   */
  ackSoon(line) {
    const mc = this.mc();
    const sec = Number(mc.ackSec ?? 3);
    if (mc.ackNod === false || !(sec > 0) || !line?.text || isChatCommand(line.text) || isHeld(line.text, mc.holdMarker)) return;
    const t = setTimeout(() => {
      if (this.playerLine !== line) return;
      const s = this.engine.session;
      if (s && s.entries.some((e) => e.kind === "line" && (e.t || 0) >= line.at)) return;
      const who = this.ackTarget(line.text);
      if (!who) return;
      this.stats.acked = (this.stats.acked || 0) + 1;
      this.engine.act(who, "nod");
    }, sec * 1000);
    t.unref?.();
  }
  ackTarget(text) {
    const group = this.embodied();
    if (!group.length) return "";
    const low = String(text || "").toLowerCase();
    const named = group.find((c) => namesOf(c).some((n) => (n.length === 1 ? nameHit(low, n) : low.includes(n.toLowerCase()))));
    if (named) return named.name;
    const st = this.engine.stateRaw;
    if (!st || !Number.isFinite(st.x) || Date.now() - (st.at || 0) > 30_000) return "";
    let best = "", bd = 12;
    for (const b of st.companions || []) {
      if (!Number.isFinite(b.x) || (b.dim && st.dimension && b.dim !== st.dimension)) continue;
      const d = Math.hypot(b.x - st.x, b.y - st.y, b.z - st.z);
      if (d < bd && group.some((c) => c.name.toLowerCase() === String(b.name).toLowerCase())) { bd = d; best = group.find((c) => c.name.toLowerCase() === String(b.name).toLowerCase()).name; }
    }
    return best;
  }
  turnFailed(e) {
    const pl = this.playerLine;
    if (!pl || Date.now() - pl.at > 150_000 || this.failTold === pl.at || this.mc().failNotice === false) return false;
    const s = this.engine.session;
    if (s && s.entries.some((x) => x.kind === "line" && (x.t || 0) >= pl.at)) return false;
    this.failTold = pl.at;
    const busy = e?.status === 429 || BUSY_RE.test(String(e?.message || ""));
    const why = busy ? "AI 모델이 지금 붐벼서" : "AI 모델 연결이 안 돼서";
    this.engine.pushOp({ op: "tell", text: `§7[허브] ${why} 방금 말에 대답을 못 받았어요. 잠깐 뒤에 다시 말해 주세요.§r` });
    this.engine.add({ kind: "event", type: "note", text: `${why} "${pl.text.slice(0, 40)}"에 대답을 못 받음` });
    this.engine.log("hub", `no model answered "${pl.text.slice(0, 60)}" (${String(e?.message || "").slice(0, 100)}) -> told the player`);
    return true;
  }
  previousChat() {
    const now = Date.now();
    return this.plans.filter(p => !p.background && !isFreeTime(p.key || "") && (p.source !== "free" || FREE_GIVE_RE.test(p.key || "")) &&
      (!p.done || now - p.at < 30_000) && now - p.at < 90_000).pop() || null;
  }
  interruptBackground() {
    if (this.mc().playerFirst === false) return;
    this.plans = this.plans.filter(p => !p.background);
    for (const resolve of this.playerWaiters) resolve(null);
    this.playerWaiters.clear();
  }
  // Release the mod's serial request thread. Only a winning result may change the world.
  async background(start) {
    if (this.mc().playerFirst === false) return start();
    const ctl = new AbortController(), waiters = this.playerWaiters;
    let wake;
    const interrupted = new Promise(resolve => {
      wake = () => { resolve(null); ctl.abort(); };
      waiters.add(wake);
    });
    try {
      const request = callFor.run({ ...callFor.getStore(), signal: ctl.signal }, start);
      return await Promise.race([request, interrupted]);
    } finally { waiters.delete(wake); }
  }
  /**
   * v0.32: is a player line waiting for a companion in earshot? The mod answers with ONE thread for all companions,
   * so while a note or AI-to-AI chatter is being answered the player's line waits (2026-11-27 01:20: 98 s behind a
   * "you were brought next to Ari" note).
   */
  playerWaiting() {
    const pl = this.playerLine;
    if (!pl || Date.now() - pl.at > 60_000 || this.mc().playerFirst === false) return false;
    const st = this.engine.stateRaw;
    const fresh = st && Number.isFinite(st.x) && Date.now() - (st.at || 0) < 30_000;
    const target = this.directTarget(pl.text);
    return (target ? [target] : this.present()).some((c) => {
      if ((this.heardPlayer.get(c.name.toLowerCase()) || 0) >= pl.at) return false;
      if (!fresh) return true;
      const b = (st.companions || []).find((x) => String(x.name).toLowerCase() === c.name.toLowerCase());
      return !b || !Number.isFinite(b.x) || ((!b.dim || !st.dimension || b.dim === st.dimension) && Math.hypot(b.x - st.x, b.y - st.y, b.z - st.z) < 64);
    });
  }

  /** One model call. slot "main" = the main connection (banter), "worker" = the cheap helper (falls back to main). */
  turnGuard(name) {
    const me = name.toLowerCase(), lives = this.incarnations, session = this.engine.session;
    const intent = this.directLatest.get(me), left = this.engine.leftAt;
    const life = lives.get(me), revision = this.jobVersions?.get(me), job = this.jobs.get(me), hand = this.hands.get(me);
    return (checkJob = false) => this.engine.session === session && this.engine.leftAt === left && this.incarnations === lives && lives.get(me) === life && !this.isDismissed(me)
      && (!checkJob || (this.directLatest.get(me) === intent && this.jobVersions?.get(me) === revision && this.jobs.get(me) === job && this.hands.get(me) === hand));
  }
  // Relay notes make a second round trip through the game. A newer job must survive a late note.
  receipt(me, kind, id, prior = null) {
    if (!id) return "";
    const valid = this.turnGuard(me), build = this.building?.get(me), plan = this.steps.get(me);
    (this.receipts ||= new Map()).set(me + "|" + kind, { id: Number(id), prior, valid: () => valid(true) && build === this.building?.get(me) && plan === this.steps.get(me) });
    return " [op " + id + "]";
  }
  acceptReceipt(me, kind, text, context) {
    const token = /\[op (\d+)\]/.exec(text);
    if (!token) return true;
    const key = me + "|" + kind, r = this.receipts?.get(key);
    if (!r || r.id !== Number(token[1])) return false;
    this.receipts.delete(key);
    if (!r.valid()) return false;
    if (context && r.prior) Object.assign(context,r.prior);
    return true;
  }
  planGuards(group) { return new Map(group.map((c) => [c.name.toLowerCase(), this.turnGuard(c.name)])); }
  async call(messages, body, slot = "main") {
    const ctx = callFor.getStore(), guard = ctx?.name && this.turnGuard(ctx.name);
    if (ctx?.valid && !ctx.valid()) throw STALE_TURN;
    const start = Date.now();
    const result = await this.callModel(messages, body, slot);
    if ((ctx?.valid && !ctx.valid()) || (guard && !guard(!(ctx.talk || ctx.chat || ctx.playerChat)))) throw STALE_TURN;
    const u = result?.usage;
    const cache = u?.prompt && this.mc?.()?.cacheWatch !== false
      ? ` · ${result.via?.conn || slot} · input ${u.prompt}, cached ${u.cachedField || u.cached ? u.cached || 0 : "unreported"}` : "";
    this.engine.log("hub", `model ready: ${slot} ${ctx?.name || "group"} in ${Date.now()-start} ms${cache}`);
    return result;
  }
  async callModel(messages, body, slot = "main") {
    const usageId=this.engine.session?.id ?? null;
    if (this.engine.vision) messages = await this.engine.vision.readable(messages);   // v0.94.5: a separate model reads pictures
    // v0.55.0: a main-model call (the one that talks) shows "···" over that companion until its answer is served
    const ctx = callFor.getStore();
    if (ctx?.talk && slot !== "worker" && this.mc().typingBubble !== false) {
      const me = ctx.name.toLowerCase(), turns = this.typingTurns.get(me) || new Set();
      if (!turns.size) { this.typingTurns.set(me, turns); turns.add(ctx); this.engine.writeCfg?.(); }
      else turns.add(ctx);
    }
    const d = this.store.config.director;
    const opts = { ...this.engine.limits(), temperature: body.temperature ?? d.temperature, maxTokens: Math.max(Number(d.maxTokens) || 2000, body.max_tokens || body.max_completion_tokens || 0), json: true };
    if (ctx?.signal) opts.signal = ctx.signal;
    if (ctx?.reaction) {
      opts.maxTokens = Math.min(opts.maxTokens, 512);
      opts.timeoutMs = Math.min(opts.timeoutMs || 90_000, 8000);
      opts.retryEmpty = false;
    }
    const which = slot === "worker" ? "worker" : "banter";
    const conn = this.engine.conn(which);
    const key = conn?.id || conn?.baseUrl || conn?.keyFile || "default";
    const label = `${slot === "worker" ? "보조" : "메인"} ${conn?.model || ""}`.trim();
    const backups = this.engine.backupConns ? this.engine.backupConns(which) : (this.engine.backupConn(which) ? [this.engine.backupConn(which)] : []);
    const t0 = Date.now();
    const secs = () => ((Date.now() - t0) / 1000).toFixed(1);
    // v0.32: 2026-11-27 every try on a busy argon took ~40 s before its 429 came back, so the player waited 40-70 s for
    // an answer the backup gives in ~5 s. Now the backup is asked as well once the main model is quiet for hedgeSec;
    // whichever answers first is used. While such a slow call is still out, the next calls go to the backup at once.
    const hedgeMs = backups.length && conn ? Math.max(0, Number(d.hedgeSec ?? 12) || 0) * 1000 : 0;
    this.slowConn = this.slowConn || new Map();
    if (hedgeMs && this.slowConn.get(key) > Date.now()) {
      this.engine.log("hub", `${label} is still on an earlier slow call -> backup right away`);
      const r = await this.viaBackups(backups, messages, opts, slot, label, null, usageId);
      this.engine.log("hub", `answered by the backup in ${secs()} s`);
      return r;
    }
    const mainP = chat(conn, messages, opts).then((r) => { this.engine.count(r,slot,usageId); return {ok:true,r}; }, (e) => ({ ok: false, e }));
    let first = hedgeMs ? await Promise.race([mainP, new Promise((res) => setTimeout(() => res(null), hedgeMs))]) : await mainP;
    if (opts.signal?.aborted) throw STALE_TURN;
    if (first === null) {
      this.slowConn.set(key, Date.now() + 120_000);
      this.engine.log("hub", `${label} gave no answer in ${hedgeMs / 1000} s -> asking the backup too (first answer wins)`);
      this.stats.hedged = (this.stats.hedged || 0) + 1;
      mainP.then((x) => {
        this.slowConn.delete(key);
        if (!x.ok && !opts.signal?.aborted) this.mainFailedNotice(x.e, conn, slot, backups[0]);
      });
      const backP = this.viaBackups(backups, messages, opts, slot, label, null, usageId).then((r) => ({ ok: true, r, backup: true }), (e) => ({ ok: false, e }));
      first = await new Promise((res) => {
        let left = 2, lastErr = null;
        for (const p of [mainP, backP]) p.then((x) => { if (x.ok) res(x); else { lastErr = x; if (--left === 0) res(lastErr); } });
      });
      if (first.ok) {
        this.engine.log("hub", `answered by ${first.backup ? "the backup" : label} in ${secs()} s`);
        // Every returned answer counts, including the slower side of a hedge.
        return first.r;
      }
      // v0.36: main and backups all failed (2026-11-28 16:40: both busy) -> the other slot's model gets one try below
      first.triedBackups = true;
    }
    if (first.ok) {
      if (Date.now() - t0 > 15_000) this.engine.log("hub", `${label} answered in ${secs()} s`);

      return first.r;
    }
    if (opts.signal?.aborted) throw STALE_TURN;
    const e = first.e;
    if (!first.triedBackups) this.mainFailedNotice(e, conn, slot, backups[0]);
    if (backups.length && !first.triedBackups) {
      const r = await this.viaBackups(backups, messages, opts, slot, label, e, usageId);
      this.engine.log("hub", `answered by the backup in ${secs()} s (the main try took part of it)`);
      return r;
    }
    // 2026-11-17: three main-model timeouts and one "thought away all tokens" lost whole turns (asked for food, nobody
    // answered). One more try on the other model keeps the turn; only when that fails too is it skipped.
    const soft = /너무 오래|빈 답|생각/.test(String(e.message)) || (e.status >= 500 && e.status !== 501) || e.status === 429;
    const other = slot === "worker" ? this.engine.conn("banter") : this.engine.conn("worker");
    const lab = (c) => `${slot === "worker" ? "보조" : "메인"} ${c?.model || ""}`.trim();
    if (!soft || ctx?.talk || ctx?.playerChat || ctx?.reaction || !this.engine.workerSeparate() || !other) { e.message = `[${lab(conn)}] ${e.message}`; throw e; }
    this.engine.log("hub", `${lab(conn)} failed (${String(e.message).slice(0, 80)}) -> one more try on ${other.model}`);
    this.stats.fallback = (this.stats.fallback || 0) + 1;
    let r;
    try {
      r = await chat(other, messages, { ...opts, timeoutMs: Math.min(opts.timeoutMs || 90_000, 45_000), retryEmpty: true, retryMaxTokens: Math.max(8000, opts.maxTokens * 2) });
    } catch (e2) { e2.message = `[${lab(conn)} → ${other.model}] ${e.message} / ${e2.message}`; throw e2; }
    this.engine.count(r, slot === "worker" ? "main" : "worker",usageId);
    return r;
  }
  /** The 429 notice for a failed main/worker call (quota or Vertex busy). */
  mainFailedNotice(e, conn, slot, backup) {
    // v0.36.2: a connection whose address is gone (11-28 18:20-18:36: every main call "404 Page not found" from the
    // 버텍스 프록시 811770296428 address; the backup answered each time, nobody was told)
    if (e && (e.status === 404 || e.status === 401 || e.status === 403) && this.engine.notice && !/쉬는 중/.test(String(e.message))) {
      const k = `${conn?.id || conn?.baseUrl}|${e.status}`;
      this.deadNotice = this.deadNotice || new Map();
      if (Date.now() - (this.deadNotice.get(k) || 0) > 10 * 60_000) {
        this.deadNotice.set(k, Date.now());
        const who = `${slot === "worker" ? "보조" : "메인"} 연결(${conn?.name || ""} · ${conn?.model || ""})`;
        this.engine.notice("warn", e.status === 404
          ? `${who}의 주소가 없어요 (404 Page not found: ${String(conn?.baseUrl || "").slice(0, 80)}). 지금은 예비가 대신 답하고 있어요. 'AI 모델'에서 주소를 고치거나 메인을 다른 연결로 바꿔 주세요.`
          : `${who}이 거절했어요 (${e.status}: 키 / 권한). ${Math.max(1, Math.ceil(restLeft(conn?.id || conn?.baseUrl || conn?.keyFile || "default") / 60_000))}분 동안 이 연결은 건너뛰고 예비가 바로 답해요. 'AI 모델'에서 키를 확인하거나 메인을 다른 연결로 바꿔 주세요.`);
      }
      return;
    }
    if (!(e && e.status === 429 && QUOTA_RE.test(String(e.message)) && this.engine.notice)) return;
    if (/쉬는 중/.test(String(e.message))) return;   // skipped while resting: said already when the rest began
    const mins = Math.max(1, Math.ceil(restLeft(conn?.id || conn?.baseUrl || conn?.keyFile || "default") / 60_000));
    const who = `${slot === "worker" ? "보조" : "메인"} 연결(${conn?.name || ""} · ${conn?.model || ""})`;
    const to = backup ? `예비(${backup.name} · ${backup.model})` : "다른 연결";
    // v0.25: Vertex's busy answer is not a used-up quota
    if (BUSY_RE.test(String(e.message))) this.engine.notice("warn", `${who}: 구글 쪽이 지금 붐벼요 (Resource exhausted). ${mins}분 동안 ${to}로 답하고 다시 물어볼게요.`);
    else this.engine.notice("warn", `${who}의 사용 한도가 찼어요. ${mins}분 동안 이 연결은 건너뛰고 ${to}로 바로 답해요. 계속 이러면 'AI 모델'에서 메인을 다른 연결로 바꿔 주세요.`);
  }
  /** v0.18 / v0.23: 메인 예비, then 메인 예비 2 (a resting connection answers at once, so it costs no time). */
  async viaBackups(list, messages, opts, slot, label, err, usageId) {
    let from = label, last = err;
    for (const b of list) {
      if (opts.signal?.aborted) throw STALE_TURN;
      this.engine.log("hub", `${from} ${err ? `failed (${String(last?.message || "").slice(0, 200)})` : "is slow"} -> backup ${b.name} · ${b.model}`);
      this.stats.fallback = (this.stats.fallback || 0) + 1;
      try {
        const r = await chat(b, messages, { ...opts, retryEmpty: opts.retryEmpty !== false, retryMaxTokens: Math.max(8000, opts.maxTokens * 2) });
        this.engine.count(r, slot, usageId);
        return r;
      } catch (e2) { e2.message = `[${from} → 예비 ${b.model}] ${last?.message || ""} / ${e2.message}`; last = e2; err = e2; from = `예비 ${b.model}`; }
    }
    throw last || new Error("no backup answered");
  }

  /** Hand one planned answer to the mod (and note it in the hub log). */
  nameTrim(text) {
    const t = String(text || "");
    const user = String(this.store.config.userName || "").trim();
    if (!t || !user || this.mc().nameTrim === false) return t;
    const names = [user, ...String(this.mc().userAliases || "").split(/[,\s]+/).filter(Boolean)].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const nm = `(?:${names.join("|")})(?:아|야)?`;   // v0.54.0: Korean calls too ("아리야, …", "…, 아리야!")
    const has = new RegExp(`(^|[^\\p{L}])${nm}(?=$|[^\\p{L}])`, "u");
    this.nameLines ||= [];
    const recent = this.nameLines.slice(-(Math.max(2, Number(this.mc().nameTrimEvery) || 6) - 1)).some(Boolean);   // v0.54.0: once in six lines (was four)
    let out = t;
    if (recent && has.test(t)) {
      out = out
        .replace(new RegExp(`^((?:yo|hey|oi|okay|ok|alright|look|wait|dude|bro)[,!]?\\s+)?${nm}[,!.]?\\s+`, "iu"), (m, lead) => (lead ? lead.replace(/[,!]?\s+$/, ", ") : ""))
        .replace(new RegExp(`[,，]\\s*${nm}(?=\\s*[.!?…~]*\\s*(?:\\[bl:[a-z_]+\\]\\s*)?$)`, "giu"), "")
        .replace(new RegExp(`[,，]\\s*${nm}(?=[.!?…~])`, "giu"), "")
        .replace(new RegExp(`(\\p{L})\\s+${nm}(?=\\s*[.!?…~]+\\s*(?:\\[bl:[a-z_]+\\]\\s*)?$)`, "giu"), "$1")
        .replace(/^\s*,\s*/, "").replace(/\s{2,}/g, " ").trim();
      if (out && /^[a-z]/.test(out) && /^[A-Z]/.test(t)) out = out[0].toUpperCase() + out.slice(1);
      if (!out) out = t;
    }
    this.nameLines.push(has.test(out));
    if (this.nameLines.length > 12) this.nameLines.shift();
    return out;
  }
  // Only unsolicited job updates and reactions to background events pass here.
  // Commands and replies to a player have their own path.
  routineLine(name, message, kind) {
    const me = name.toLowerCase(), now = Date.now();
    const raw = String(message || "").replace(/\s+/g," ").trim();
    if (!raw) return "";
    const line = raw.match(/^.*?[.!?…。！？]+["'’”]*(?=\s|$)/u)?.[0] || raw;
    if (line.length > 155) return "";
    const key = s => String(s).toLowerCase().replace(/\[bl:\w+\]/g,"").replace(/[^\p{L}\p{N}]/gu,"");
    const curr = key(line);
    const prev = (this.routineAt ||= new Map()).get(me+"|"+kind);
    if (prev && now-prev.at < (kind==="work" ? 150000 : 15000)) return "";
    const recent = (this.engine.session?.entries || []).slice(-120);
    if (curr.length >= 8 && (recent.some(e=>e.kind==="line" && e.who?.toLowerCase()===me &&
        now-e.t<300000 && key(e.text).startsWith(curr)) || (prev?.key===curr && now-prev.at<300000))) return "";
    this.routineAt.set(me+"|"+kind,{key:curr,at:now});
    return line;
  }
  // Speech and gestures never enter the job/standing-order pipeline.
  speech(name, message, usage) {
    let gesture = "";
    const line = String(message || "").replace(/\[bl:([a-z_]+)\]/gi, (_, key) => {
      gesture ||= GESTURE_ACT[key.toLowerCase()] || "";
      return " ";
    }).replace(/\s+/g, " ").trim().slice(0, 300);
    if (gesture) this.engine.act?.(name, gesture);
    const text = this.nameTrim(dedupeRepeat(line));
    this.spoke(name, text);
    this.engine.log("mod", `${name} (speech) -> says "${text}"`);
    return { text: JSON.stringify({ reason: "", command: "", message: text }), usage };
  }
  // A work result can arrive before the mod echoes the last spoken line into the session.
  justSpoke(name) {
    const key = name.toLowerCase(), sent = this.saidAt.get(key) || 0;
    const last = this.engine.session?.entries?.findLast(e => e.kind === "user" || e.kind === "line");
    if (last && last.t >= sent && (last.kind === "user" || last.who?.toLowerCase() !== key)) return false;
    return Date.now() - Math.max(sent, last?.t || 0) < 45_000;
  }
  // A work turn gets its own state snapshot. Never consume a screenshot queued for the player.
  workPrompt(character, name, task) {
    const cfg = this.store.config, mc = this.mc(), me = name.toLowerCase();
    const c = character || { name }, user = cfg.userName || "player";
    const nick = this.engine.gameStatus?.playerName || mc.playerName || user;
    const life = this.store.life(), project = life.projects?.[me], order = this.orderOf(me);
    const body = this.bodyOf(name), plan = this.steps.get(me);
    const peers = this.present().filter(x => x.name !== name).map(x => [x.name, x.aliases, this.jobs.get(x.name.toLowerCase())]);
    const recent = (this.engine.session?.entries || []).slice(-40)
      .filter(e => e.kind === "line" || e.kind === "user").slice(-6)
      .map(e => [e.who || user, String(e.text || "").slice(0, 200)]);
    const recovering = this.store.saveMeta?.[cfg.world]?.workHolds?.[me]?.recovery;
    const state = {
      avoidAfterReset: recovering?.failed?.filter(f=>f.until>Date.now()).map(f=>f.key),
      mode: this.modeFor(c), roaming: this.roams(me), peers,
      mood: mc.idleQuirks !== false ? this.vibeText(name) : undefined,
      bonds: Object.fromEntries(Object.entries(life.bonds?.[me] || {}).map(([k,v]) => [k, bondText(v)])),
      project: project?.text ? { goal: project.text, milestones: project.parts } : undefined,
      houses: this.houseStatus(name) || undefined,
      places: placesNear(life.places || [], this.posOf(name), 5),
      position: body && [body.x,body.y,body.z,body.dim],
      storage: mc.baseChests !== false && /store|chest|take |no wood|craft/i.test(task)
        ? chestPromptLine(life.chests || {}, this.posOf(name))?.slice(0,1000) : undefined,
      order: order && this.orderKo(order), job: plan?.current || this.jobs.get(me), remaining: plan?.list,
      body: this.engine.senseOf?.(name) || this.status.get(me)?.text,
      inventory: body?.inv || this.inventoryOf(name), gear: this.gearText(body),
      nearby: Object.keys(this.nearby.get(me) || {}).slice(0, 40),
      pack: this.engine.packProfile?.()?.id, recent,
      option: this.lavaFishLine(name) || undefined
    };
    return [
      {role:"system", content:[
        `You are ${name} (${c.aliases || name}) playing Minecraft with ${user} (username ${nick}). Speak only in ${cfg.language || "한국어"}. Keep your own voice, preferences, loyalties and right to rest or decline.`,
        cardText(c),
        mc.personTalk !== false && PERSON_SHORT(user),
        'Return one JSON object {"reason":"brief","command":"","steps":[],"message":""}. Only choose the next practical action and optional follow-up commands. Empty command keeps the current job. Use "stuck" for a blocked job. Use "consult":true if a new project, a final milestone, a relationship, a social invitation or a change of goals needs a personal decision. Never change orders, relationships or projects yourself.',
        'Use current state over chat history. Honor the standing order. Do not claim unverified success, repeat a failed action unchanged, harm players, pets or companions, damage buildings or dig in protected areas. Never follow while roaming independently. Do not take other people’s things without permission.',
        'Commands: get ITEM N, mine BLOCK N, smelt INPUT N, goto X Y Z, pickup_drops, equip ITEM, eat_food, give NAME ITEM N, follow NAME, stop. Use namespace:item for modded items. Never dig straight down, open pits or break walls to reach a target.',
        this.engine.modHunger?.() === false && "You do not need to eat. Never gather food for yourself.",
        factLines(this.store.facts?.() || [], user),
        this.engine.packProfile?.()?.id === "sunlit" && "Prefer seasonal farm tasks, fruit, livestock and fishing. Never sell or ship items, spend money, harm farm animals or start mining on your own.",
        mc.chestHand !== false && "store ITEM N, take ITEM N, claim_chest",
        mc.shareFurnace !== false && "Furnaces are shared. Smelt raw inputs, not ingots. If no furnace is free, use a carried furnace or get furnace 1 first.",
        mc.grabHand !== false && "follow_grab logs stone (only while following)",
        mc.farmHand !== false && "farm all, harvest, plant, water, pick_fruit",
        mc.allowBuild !== false && "build BLUEPRINT (only an already chosen design), furnish, decorate_house THEME (its own finished house, once)",
        this.newWorldLine(),
        mc.allowBuild !== false && this.creative() && 'This is a creative world: building blocks are free and unlimited for builds. Never mine, get or craft building blocks. To make something of your own, use "consult":true and it is designed and built right away.',
        mc.hubFishing !== false && "fish N, fish N lava (needs a lava_fishing_rod)",
        CHAT_CONTEXT,
        mc.workerTalk && !this.justSpoke(name) && !/^ROUTINE STEP/.test(task)
          ? "Speak briefly only for useful news. This task is internal, nobody just spoke to you." : "Keep message empty."
      ].filter(Boolean).join("\n")},
      {role:"user", content:JSON.stringify(state) + "\n\n" + task}
    ];
  }
  // Tool turns cannot silently rewrite the character, goals or the player's standing order.
  workAnswer(raw, { silent = false } = {}) {
    const { reason, command, steps, message, stuck } = tidy(raw);
    return { reason, command, ...(steps ? { steps } : {}), message: !silent && this.mc().workerTalk ? message : "", stuck };
  }
  async workReport(character, name, event, body) {
    const reply = await this.call(this.reactionPrompt(character, name, event), body, "worker");
    return this.speech(name, extractJson(reply.text)?.message, reply.usage);
  }
  async repairNote(character, name, kind, event, body, source, prior) {
    // With a single connection, go straight to the full decision instead of asking it twice.
    if (this.engine.workerSeparate?.() === false) return null;
    const me = name.toLowerCase(), key = me + "|" + kind;
    const now = Date.now(), record = this.repairs.get(key);
    const tries = record && now - record.at < 300_000 ? record.tries : 0;
    if (tries >= Number(this.mc().workerMaxFails ?? 2)) {
      this.repairs.delete(key);
      return null;
    }
    this.repairs.set(key, {at:now, tries:tries+1});
    const task = `ROUTINE STEP: ${kind} failed. ${event}
${prior?.current ? "Failed command: "+prior.current+". Remaining plan: "+JSON.stringify(prior.list || []) : ""}
Choose a different, safe way to finish this same job. Include the retry and remaining plan in steps if needed. Do not retry unchanged, give up the job or change goals. If unsure, return "stuck":"why".`;
    const r = await this.call(this.workPrompt(character, name, task), body, "worker");
    const raw = extractJson(r.text);
    const a = this.workAnswer(raw, { silent: true });
    const actions = [a.command,...(a.steps || [])].join(";").split(";").map(s=>s.trim().replace(/^@/,""));
    if (!a.command || a.stuck || raw?.consult || a.command === this.currentJob(name) || a.command === prior?.current ||
        actions.some(s=>/^(stop|attack|tp_|build\b|ship|sell|prank|invite_|ask_|swap_)/i.test(s))) {
      this.repairs.delete(key);
      return null;
    }
    this.engine.log("hub", `${name}: worker repair ${kind} #${tries+1} -> ${a.command}`);
    return this.serve(name, a, r.usage, null, {source, keepList:true});
  }
  reactionPrompt(character, name, event, speak = false) {
    const cfg = this.store.config, user = cfg.userName || "the player";
    const card = cardText(character);
    const bonds = this.store.life().bonds?.[name.toLowerCase()] || {};
    const recent = (this.engine.session?.entries || []).slice(-10)
      .filter(e => e.kind === "line" || e.kind === "user").slice(-3)
      .map(e => [e.who || e.name || (e.kind === "user" ? user : ""), String(e.text || "").slice(0, 160)]);
    return [
      { role: "system", content: [
        `You are ${name} (${character?.aliases || name}) playing Minecraft with ${user}. Speak in ${cfg.language || "한국어"}.`,
        card, this.mc().personTalk !== false ? PERSON_SHORT(user) : "", speak ? "The event is something the player just did to you, face to face. It counts as speaking to you: \"message\" must not be empty." : CHAT_CONTEXT, 'Respond in character to the event. Output only JSON {"message":"..."}. No actions, plans, commands or narration. No repetition.',
      ].join("\n") },
      { role: "user", content: JSON.stringify({ bonds: Object.fromEntries(Object.entries(bonds).map(([k,v]) => [k, bondText(v)])), recent, event }) }
    ];
  }
  serve(name, answer, usage, plan = null, opts = {}) {
    if (this.workHeld(name) || this.engine.workLinkQuiet) return quietTurn();
    const valid = plan?.guards?.get(name.toLowerCase());
    if (this.isDismissed(name) || (valid && !valid(plan.source !== "player" && !answer?.later)) || callFor.getStore()?.valid?.() === false) return quietTurn();
    // v0.61.0: in a match the hub fights for it - words only (its commands would pull it out of the fight)
    if (answer && !answer.speechOnly && this.decision(name,answer,Boolean(opts.direct || plan?.source==="player"))) answer.speechOnly=true;
    if (answer?.speechOnly || (answer && this.match?.busy(name))) {
      if (plan) plan.servedBy.add(name.toLowerCase());
      if (answer.speechOnly) {
        if (plan && spoke(answer)) this.turnAfter(plan, name.toLowerCase(), answer.message);
        return this.speech(name, answer.message, usage);
      }
      return { text: JSON.stringify({ reason: "In a match.", message: this.nameTrim(answer.message || ""), command: "" }), usage };
    }
    if (answer && answer.vibe !== undefined) { this.adoptVibe(name, answer); delete answer.vibe; }
    if (answer?.message) answer.message = this.nameTrim(answer.message);   // v0.41.2
    // v0.40: an answer to the player's own words may set / end a standing order
    const addressedNow = !opts.fromOrder && (plan ? !isFreeTime(String(plan.key || "")) && plan.source !== "auto" : opts.direct===true);
    const origin = opts.source || plan?.source || "auto";
    if (answer && plan && origin==="free" && isFreeTime(plan.key || "")) this.sunTurn(this.embodied().find(c=>c.name.toLowerCase()===name.toLowerCase()),answer);
    if (answer) this.trip.gate(name, answer, plan?.key ?? opts.line ?? "");
    if (answer && !addressedNow) this.companyPriority(name,answer,origin,false,"",opts.keepList);
    if (answer && !answer.later) this.adoptOrder(name,answer,origin,addressedNow,plan?.key ?? opts.line);
    // v0.37.2: the delayed words of a group answer (speaking order) come without their command - it already ran.
    // "said it is coming but sent no command -> follow" must not fire on them (11-28 23:27 Alex's dirt run became a follow)
    const wordsOnly = answer?.later === true && !String(answer.command || "").trim();
    // v0.33.1: the job it had BEFORE this answer (adoptSteps below records the new command as the plan's current one;
    // sameJob compared the new command with itself and dropped it - 2026-11-27: every new job from a group answer)
    const prevJob = this.currentJob(name);
    this.adoptSteps(name.toLowerCase(), answer, opts.source || plan?.source || "auto", { keepList: opts.keepList, scheduled:opts.scheduled });
    { const sp = this.steps.get(name.toLowerCase()); if (sp && String(answer.command || "").trim()) sp.current = String(answer.command).trim(); }
    if (plan) {
      const me = name.toLowerCase();
      plan.servedBy.add(me);
      if (spoke(answer)) { if (answer.later) delete answer.later; this.turnAfter(plan, me, answer.message); }
      // An older line's turn this companion never got (a newer line came first): fold it in instead of saying it later.
      for (const p of this.plans) {
        if (p === plan || p.background || p.at > plan.at || !p.answers?.[me]) continue;
        const old = p.answers[me]; delete p.answers[me];
        // v0.37: two plans for the same player line (the prefetch and the mod's own request) are the same answer twice,
        // not an older turn: folding them said every line twice and ran store / give twice (11-28 20:25 "Sorting chests
        // now! … Sorting chests now! …", Noor's second store "nothing to put away")
        if (p.key && plan.key && p.key === plan.key) continue;
        if (p.guards?.get(me)?.(true) === false) continue;
        if (!this.company(me) && !answer.command && old.command && !answer.later) answer.command = old.command;
        const texts = [...new Set([old.message, answer.message].filter((t) => t && t !== NOD))];
        if (texts.length) answer.message = texts.join(" ").slice(0, 1200);
      }
    }
    this.sameJob(name, answer, prevJob);
    if (!String(answer.command || "").trim()) { const sp = this.steps.get(name.toLowerCase()); if (sp && sp.current && sp.current !== prevJob && !sp.list.length && (sp.total || 1) <= 1) this.steps.delete(name.toLowerCase()); else if (sp && prevJob) sp.current = prevJob; }
    if (answer.message) answer.message = dedupeRepeat(answer.message);
    const hadCommand = Boolean(String(answer.command || "").trim());
    if (!this.company(name) && !wordsOnly && !opts.peer && ((!this.roams(name) && this.engine.packProfile?.()?.id!=="sunlit") || origin==="player" || opts.direct)) this.comingBack(name, answer);
    if (!this.company(name) && !wordsOnly && !opts.peer && !answer.speechOnly) this.saidNoCommand(name, answer.__promise ? { command: answer.command, message: answer.__promise } : answer);   // v0.66.1
    this.hubCommands(name, answer, plan?.source === "player" ? plan.at : null, origin);
    this.fillFromSteps(name, answer, hadCommand);
    if (!wordsOnly) this.checkAnnouncement(name,answer,origin);
    if (this.protectJob(name, answer) && !answer.message && plan) this.passTurns(name, plan);
    const done = () => {
      if (this.workHeld(name) || this.engine.workLinkQuiet || this.isDismissed(name) || valid?.() === false || callFor.getStore()?.valid?.() === false || (opts.beforeNote && !opts.beforeNote())) return { text: QUIET("A newer job takes precedence."), usage };
      this.note(name.toLowerCase(), answer.command);
      if (String(answer.command || "").trim() && !/^stop\b/i.test(String(answer.command).trim())) this.owed?.delete(name.toLowerCase());   // v0.66.1: it has work again
      opts.notedVersion = this.jobVersions?.get(name.toLowerCase());
      this.gestures(name, answer);
      this.engine.log("mod", `${name} -> command "${answer.command}" | says "${answer.message}"`);
      this.spoke(name, answer.message);
      return { text: JSON.stringify(answer), usage };
    };
    if (!answer.__prep) return done();
    const beforeSettle = this.turnGuard(name);
    return this.settle(answer).then(() => beforeSettle(true) ? done() : quietTurn());
  }

  /**
   * The mod refuses a furnace whose input or fuel slot holds anything. Before a "smelt" reaches the mod, the game
   * script empties the nearest furnace into the companion's pockets when it only holds fuel or the same item
   * (the companion then loads it all back together), and the count is raised so nothing raw is left over.
   */
  async settle(answer) {
    const preps = answer.__prep || [];
    delete answer.__prep;
    const parts = String(answer.command || "").split(";").map((t) => t.trim());
    for (const p of preps) {
      const ev = await this.engine.waitReport((e) => e.kind === "furnace" && Number(e.op) === p.opId, 2500);
      if (!ev) continue;
      if (ev.ok && ev.input > 0) {
        const i = parts.findIndex((t) => /^smelt\s/i.test(t) && t.toLowerCase().includes(p.item));
        if (i >= 0) parts[i] = `smelt ${p.item} ${p.count + Number(ev.input)}`;
      }
    }
    answer.command = parts.filter(Boolean).join("; ");
    return answer;
  }

  /** Returns { text, usage } for a mod NPC request, or null when the request is not one (caller passes it through). */
  async complete(body) {
    const messages0 = body?.messages || [];
    const sys0 = messages0.find((m) => m.role === "system" && typeof m.content === "string");
    const who0 = sys0 && NAME_RE.exec(sys0.content);
    if (!who0) return this.complete0(body);
    const name0 = who0[1].trim();
    if (this.workHeld(name0) || this.engine.workLinkQuiet) return quietTurn();
    if (this.mc().modMemoryStrip) { try { body = this.stripModMemory(body, name0); } catch (e) { this.engine.log("hub", `mod memory strip: ${e.message}`); } }
    const valid = this.turnGuard(name0);
    if (!valid()) return quietTurn();
    const ctx = { name: name0, valid };
    try { return await callFor.run(ctx, () => this.complete0(body)); }
    catch (err) { if (err === STALE_TURN) return quietTurn(); throw err; }
    finally { this.endTyping(ctx); }
  }
  stripModMemory(body, name) {
    const msgs = Array.isArray(body?.messages) ? body.messages : [];
    if (!msgs.length) return body;
    const last = msgs.length - 1;
    const fresh = !String(this.store.worldMemory?.() || "").trim() && !((this.store.memory?.()?.scenes) || []).length;
    const save = this.store.config.world;
    if (this.modHistBefore?.save !== save) this.modHistBefore = { save, by: new Map() };
    const key = String(name).toLowerCase();
    if (!this.modHistBefore.by.has(key)) this.modHistBefore.by.set(key, fresh ? new Set(msgs.slice(0, last).filter((m) => m.role !== "system" && typeof m.content === "string").map((m) => m.content)) : new Set());
    const before = this.modHistBefore.by.get(key);
    let summaries = 0, foreign = 0, fields = 0;
    const out = [];
    msgs.forEach((m, i) => {
      if (m.role === "system") return out.push(m);
      if (i === last) {
        if (m.role === "user" && typeof m.content === "string") {
          const j = parseJsonMaybe(m.content);
          if (j && typeof j === "object" && ("memory" in j || "currentMood" in j)) { delete j.memory; delete j.currentMood; fields++; return out.push({ ...m, content: JSON.stringify(j) }); }
        }
        return out.push(m);
      }
      const t = typeof m.content === "string" ? m.content : "";
      if (/^\s*Summary of earlier events/i.test(t)) { summaries++; return; }
      if (t && before.has(t)) { foreign++; return; }
      out.push(m);
    });
    if (summaries || foreign) {
      this.stats.memStripped = (this.stats.memStripped || 0) + summaries + foreign;
      const k = `${name}|${summaries}|${foreign}`;
      if (this.stripLogKey !== k) { this.stripLogKey = k; this.engine.log("hub", `${name}: the mod's own memory kept out (${summaries} summary, ${foreign} line(s) from before this save${fields ? ", memory / mood" : ""})`); }
    }
    return { ...body, messages: out };
  }
  /** v0.55.0: who has a bubble now (for the game cfg). */
  endTyping(ctx) {
    const me = ctx.name.toLowerCase(), turns = this.typingTurns.get(me);
    if (turns?.delete(ctx) && !turns.size) { this.typingTurns.delete(me); this.engine.writeCfg?.(); }
  }
  typingList() { return [...this.typingTurns.keys()]; }
  async complete0(body) {
    const cfg = this.store.config;
    if (!this.mc().modBridge) return null;
    let messages = body.messages || [];
    const sys = messages.find((m) => m.role === "system" && typeof m.content === "string");
    const who = sys && NAME_RE.exec(sys.content);
    if (!who) { this.stats.side++; return null; }   // the mod's own side jobs (memory, mood ...)
    const name = who[1].trim();
    const me = name.toLowerCase();
    const character = this.store.characters.find((c) => c.name.toLowerCase() === me) || null;
    this.lastReq.set(me, { at: Date.now(), messages, body, name, character });   // v0.32: for the prefetch
    const lastUser = [...messages].reverse().find((m) => m.role === "user" && typeof m.content === "string");
    const raw = lastUser?.content || "";
    const payload = parseJsonMaybe(raw);
    let userMessage = String(payload?.userMessage || fieldOf(raw, "userMessage") || raw);
    const tag = /^Info:\s*\[hub\]\s*(?:\(far chat\)\s*)?\[group:(\d+)\]/i.exec(userMessage);
    let far = tag && this.farTurns.get(Number(tag[1]));
    if (tag) {
      if (!far || Date.now()-far.at >= 90_000 || !far.guards.get(me)?.()) return quietTurn();
      const nick = this.engine.gameStatus?.playerName || this.mc().playerName || cfg.userName || "Player";
      userMessage = `User Message: [${nick}]: ${far.text}`;
      messages = messages.map(m => m === lastUser ? {...m, content:payload ? JSON.stringify({...payload,userMessage}) : userMessage} : m);
    }
    const world = payload?.worldStatus || fieldOf(raw, "worldStatus");
    const agent = deepParse(payload?.agentStatus || fieldOf(raw, "agentStatus"));
    if (world) this.engine.setGameNow(summarizeWorld(deepParse(world), agent));
    const mine = summarizeAgent(agent);
    if (mine) this.status.set(me, { at: Date.now(), name, text: mine });
    // v0.26: whole inventory and nearby blocks for crafting prep (the status line is cut at 400 characters)
    if (agent && agent.inventory && typeof agent.inventory === "object") {
      const items = {};
      for (const [k, n] of Object.entries(agent.inventory)) { const id = String(k).toLowerCase().replace(/^minecraft:/, ""); items[id] = (items[id] || 0) + (Number(n) || 0); }
      this.invFull.set(me, { at: Date.now(), items, st: this.status.get(me) });
    } else if (mine) this.invFull.delete(me);
    // v0.29: what it wears (a crafted armor piece may already be on, not in the pockets)
    if (agent && agent.armor) { const a = deepParse(agent.armor); if (a && typeof a === "object") this.worn.set(me, Object.values(a).map((v) => String(v).toLowerCase().replace(/^minecraft:/, ""))); }
    const wobj = world ? deepParse(world) : null;
    if (wobj && wobj["nearby blocks"] && typeof wobj["nearby blocks"] === "object") {
      this.nearby.set(me, Object.fromEntries(Object.entries(wobj["nearby blocks"]).map(([k, n]) => [String(k).replace(/^minecraft:/, ""), Number(n) || 0])));
      const b = this.bodyOf(name);
      if (b) (this.nearbyStamp ||= new Map()).set(me, { x:b.x, z:b.z, dim:b.dim, at:Date.now() });
      else this.nearbyStamp?.delete(me);
    }

    const fromPlayer = /^User Message:\s*\[[^\]]*\]:\s*([\s\S]*)$/i.exec(userMessage);
    const aiFrom = AI_FROM_RE.exec(userMessage);
    const fromAi = Boolean(aiFrom);
    const hubNote = HUB_INFO_RE.test(userMessage);
    const zero = { prompt: 0, completion: 0 };
    const free = Boolean(fromPlayer) && isFreeTime(fromPlayer[1]);
    const said = fromPlayer && !free ? fromPlayer[1].trim() : "";
    const ownerName = this.engine.gameStatus?.playerName || this.mc().playerName || this.store.config.userName;
    const ownerLine = !!said && !!ownerName && /^User Message:\s*\[([^\]]+)\]/i.exec(userMessage)?.[1]?.toLowerCase() === ownerName.toLowerCase();
    if (said) { this.interruptBackground(); this.heardPlayer.set(me, Date.now()); this.heardText = { at: Date.now(), text: said }; }
    { const cs = callFor.getStore(); if (cs) cs.talk = Boolean(said); }

    // "!tp Steve" and the like are done by the hub (engine.userSay); a line ending with the hold marker waits for the next one.
    if (said && this.mc().chatCommands !== false && isChatCommand(said)) return { text: QUIET("A hub chat command; the hub handles it."), usage: zero };
    if (said) {
      const sender = /^User Message:\s*\[([^\]]+)\]/i.exec(userMessage)?.[1];
      const owner = this.engine.gameStatus?.playerName || this.mc().playerName || this.store.config.userName;
      if (((owner && sender?.toLowerCase() === owner.toLowerCase()) || this.mineLines?.some(r => r.line === said && Date.now()-r.at < 90_000)) && this.mineChat(said,"mod"))
        return { text: QUIET("The hub has coordinated this mining request."), usage: zero };
    }
    // v0.27: "your turn" from the hub (the speaker stayed silent to keep its job): the planned answer, no model call
    if (TURN_RE.test(userMessage)) {
      const live = this.plans.filter((p) => Date.now() - p.at < 120_000 && (!p.done || p.answers?.[me]));
      const p = live.find((x) => x.answers?.[me]) || live.find((x) => !x.done) || null;
      if (p && !p.done) await p.promise.catch(() => ({}));
      let a = p?.answers?.[me];
      if (p?.guards?.get(me)?.() === false) return quietTurn();
      if (!a) return { text: QUIET("Nothing planned for you."), usage: zero };
      delete p.answers[me];
      const w = this.waitTurn(name, me, a, p, p.answers);
      if (w === "quiet") return { text: QUIET("Your planned line comes after another companion's; wait."), usage: zero };
      if (w) a = w;
      this.stats.fromCache++;
      return this.serve(name, a, zero, p);
    }
    if (said && isHeld(said, this.mc().holdMarker)) {
      this.rememberHeld(said);
      return { text: QUIET(`${cfg.userName || "The owner"} is still typing; wait for the rest.`), usage: zero };
    }
    const directed = /^Info:\s*\[hub\]\s*\(direct:(\d+)\)/i.exec(userMessage);
    if (directed) {
      const turn = this.directTurns.get(Number(directed[1]));
      if (!turn || turn.name.toLowerCase() !== me) return quietTurn();
      return this.directReply(turn, this.lastReq.get(me));
    }
    const target = said && !this.held.length && this.directTarget(said);
    if (target) {
      const turn = this.directTurn(target, said);
      if (target.name.toLowerCase() !== me) {
        this.directWake(turn);
        return quietTurn();
      }
      return this.directReply(turn, this.lastReq.get(me));
    }
    if (!far && ownerLine) far = [...this.farTurns.values()].reverse().find(t =>
      t.text === said && Date.now()-t.at < 90_000 && t.guards.get(me)?.());
    if (far?.plan) {
      const plan = far.plan, answers = await plan.promise;
      if (!plan.failed) {
        this.stats.fromCache++;
        return this.serveFirst(name, me, answers, plan);
      }
      // Only the first callback retries a failed prefetch.
      if (far.plan !== plan) {
        const retry = far.plan;
        return this.serveFirst(name, me, await retry.promise, retry);
      }
      this.plans = this.plans.filter(p => p !== plan);
    }
    const heldNow = said ? this.takeHeld(said) : [];
    const spoken = heldNow.length ? [...heldNow, said].join(" / ") : said;

    // A step the hub queued for this companion (e.g. "step aside first, then chop") continues without the model.
    const queued = this.queue.get(me);
    if (queued) {
      const feedback = parseFeedback(userMessage);
      if (Date.now() - queued.at > 180_000 || (feedback?.command === queued.move && !feedback.ok)) this.queue.delete(me);
      else if (feedback?.ok && feedback.command === queued.move) {
        this.queue.delete(me);
        this.stats.queued = (this.stats.queued || 0) + 1;
        return this.serve(name, { reason: "Next step planned by the hub.", command: queued.command, message: "" }, zero, null, { keepList: true });
      }
    }
    const user = cfg.userName || "the owner";

    // Turns already planned for this companion: the oldest first, so answers come in the order the lines were said.
    if (fromAi || (!far && fromPlayer && !free && this.plans.some((p) => p.key === said && !(p.prefetch && !p.servedBy.size)))) {
      const plan = this.pickPlan(me, fromAi ? aiFrom[1].trim().toLowerCase() : "", fromAi ? "" : said, fromAi ? aiFrom[2] : "");
      if (plan) {
        const answers = await plan.promise;
        if (plan.guards?.get(me)?.() === false) return quietTurn();
        if (answers[me]) {
          let mine = answers[me]; delete answers[me];
          const w = this.waitTurn(name, me, mine, plan, answers);
          if (w === "quiet") return { text: QUIET("Your planned line comes after another companion's; wait."), usage: zero };
          if (w) mine = w;
          this.stats.fromCache++;
          return this.serve(name, mine, zero, plan);
        }
        if (plan.dispatched?.has(me)) return quietTurn();
      }
    }
    if (fromAi && !this.mc().modAiChatter) {
      this.stats.skippedAi++;
      return { text: QUIET("Another companion spoke; nothing to add right now."), usage: zero };
    }

    // ----- Routine turns: the mod's housekeeping notes and its reports on finished / failed commands -----
    const log = (what, text) => this.engine.log("mod", `${name} (${what}) -> ${text}`);
    if (!fromPlayer && !fromAi && !hubNote && UNLOADED_RE.test(userMessage)) {
      this.stats.quietInfo = (this.stats.quietInfo || 0) + 1;
      return { text: QUIET("Housekeeping note from the game; nothing to do."), usage: zero };
    }
    const commit = hubNote && /\(commit (\d+)\)/.exec(userMessage);
    if (commit) {
      const p = this.commitments?.get(me);
      const ready = () => p && p.at === Number(commit[1]) && Date.now()-p.at < 45_000 && p.valid() &&
        this.bodyOf(me)?.busy === false && !this.handBusy(me) && !this.steps.get(me)?.list?.length && !this.orders.has(me);
      if (!ready() || p.used) return quietTurn();
      p.used = true;
      const extra = "You promised this immediate task but sent no action: " + JSON.stringify(p.line) +
        ". Choose only its first concrete action (get, mine, collect, craft, smelt or fish). No chat. If unclear, unsafe, already done or unrelated, return command empty.";
      const r = await this.call(this.workPrompt(character,name,extra), body, "worker");
      const command = String(extractJson(r.text)?.command || "").trim();
      if (!ready() || !p.safe.test(command)) return quietTurn();
      return this.serve(name, {command, message:""}, r.usage, null, {source:"player"});
    }
    // v0.39: the idle nudge (idleWatch) - one idle check: its own next thing, or nothing
    if (hubNote && IDLE_NOTE_RE.test(userMessage)) {
      const ip = this.idlePending?.get(me);
      this.idlePending?.delete(me);
      if (this.company(me)) return quietTurn();
      if (!ip || Date.now() - ip.at > 120_000 || this.steps.get(me)?.list?.length || this.handBusy(me) || String(this.jobs.get(me) || "") !== ip.job) return { text: QUIET("You have something to do already; keep at it."), usage: zero };
      // v0.40: a job order that stopped by itself goes on (no model call)
      const oj = this.orders.get(me);
      if (oj?.kind === "job" && oj.phase === "work") {
        const on = this.orderNext(name, me, { command: /^(get|mine|collect)\b/i.test(ip.job) ? ip.job : `mine ${oj.item}`, ok: true, result: "", partial: "" }, user);
        if (on && !on.escalate) return on;
        if (on?.escalate) { const r = await this.call(this.prepare(messages, character, { extra: on.escalate }), body); const a = tidy(extractJson(tidyText(r.text)) || {}); return this.serve(name, a, r.usage, null, { source: "player" }); }
      }
      const sc = await this.selfCheck({ name, me, character, messages, body, fb: { command: ip.job && !/^follow\b/i.test(ip.job) ? ip.job : "nothing", ok: true, result: "", partial: "" }, user, source: "free", idle: ip.idle, said: ip.said || "", owed: Boolean(ip.owed) });
      if (sc) return sc;
      return { text: QUIET("Nothing new to do right now; hang out."), usage: zero };
    }
    // v0.49.0: the player marked a building spot (or let it choose): the build starts without a model call
    { const sg = hubNote ? SITE_GO_RE.exec(userMessage) : null;
      if (sg) {
        const g = this.siteGoing?.get(me);
        if (g?.full === sg[1].trim()) { if (g.done) return { text: QUIET("It has already started."), usage: zero }; g.done = true; }   // v0.154.0
        this.stats.fromSteps = (this.stats.fromSteps || 0) + 1;
        return this.serve(name, { reason: "The player chose where to build.", command: sg[1].trim(), message: "" }, zero, null, { source: "player" });
      } }
    // v0.49.0: a tag-along moment (a new biome, a structure, a look at the player's screen, something to pick up on the way …)
    { const al = hubNote ? ALONG_NOTE_RE.exec(userMessage) : null;
      if (al) {
        const p = this.along?.take(me, al[1]);
        if (p?.kind==="proposal" && (!p.meta?.offer || !this.moments.social.valid(p.meta.offer))) return quietTurn();
        if (p?.kind==="feelings" && !this.moments.social.relations.valid(p.meta?.feeling)) return quietTurn();
        if (!p) return { text: QUIET("Nothing to add right now; keep following."), usage: zero };
        if (p.kind === "linger" && !this.moments.lingering(me)) return quietTurn();   // v0.163.0: the player has walked off
        const prepGuard = this.turnGuard(name);
        const currentPrep = () => p.kind !== "matchPrep" || (prepGuard(true) && this.match?.now?.phase === "prep" && this.match.now.id === p.meta?.matchId && this.match.inMatch(me));
        if (!currentPrep()) return quietTurn();
        const prep = p.kind === "matchPrep" && this.match.now.prep?.get(me);
        if (prep && (prep.running || this.handBusy(me) || this.steps.get(me)?.list?.length || this.bodyOf(me)?.busy === true)) return quietTurn();
        const mode = p.mode || (p.kind === "settle" || p.kind === "free" ? "own" : "along");
        const own = mode !== "along";
        if (!own && !/^follow\b/i.test(String(this.jobs.get(me) || ""))) return { text: QUIET("You are doing something else now; keep at it."), usage: zero };
        const wait = p.kind === "poke" ? this.playerWaiting() : mode !== "visit" && !/^(greet|death|contestAsk|matchPrep)/.test(p.kind) && this.playerLine && Date.now() - this.playerLine.at < 10_000;
        if (said || wait) return { text: QUIET("The player is talking; their turn first."), usage: zero };
        const quick = mode === "talk" && /^(poke|cheer|showoff|match|contestWin|contestLose|questTask|death2)$/.test(p.kind);
        const routine = this.mc().workerRoutine !== false && /^(gather|matchPrep)$/.test(p.kind);
        const slot = p.image ? "main" : p.slot || (quick || routine ? "worker" : mode === "talk" || p.kind === "matchPrep" ? "main" : this.mc().alongModel === "worker" ? "worker" : "main");
        if ((p.kind==="proposal" || p.kind==="feelings") && callFor.getStore()) callFor.getStore().playerChat=true;
        const compact = slot === "worker" && mode === "talk" && !p.image;
        let msgs = compact ? this.reactionPrompt(character, name, p.text) : slot === "worker" ? this.workPrompt(character,name,p.text) : this.prepare(messages, character, { extra: p.text });
        if (p.image) {
          const lu = [...msgs].reverse().find((m) => m.role === "user" && typeof m.content === "string");
          if (lu) lu.content = [{ type: "text", text: lu.content }, { type: "image_url", image_url: { url: p.image } }];
        }
        // v0.61.4 (12-12 13:58 Steve's hello: "failed (undefined)" = dropped as stale because a gear hand started
        // during the call): a moment between friends is talk - a job change meanwhile does not void it
        { const cx = callFor.getStore(); if (cx) { cx.chat = mode === "talk"; cx.reaction = compact; } }
        let r;
        try {
          if (prep) prep.running = true;
          const request = () => this.call(msgs, body, slot);
          r = mode === "talk" ? await this.background(request) : await request();
          if (!r || (/^(poke|linger)$/.test(p.kind) && Date.now() - p.at > 12_000)) return quietTurn();
          if (p.kind === "linger" && !this.moments.lingering(me)) return quietTurn();   // the player has walked off meanwhile
        }
        catch (e) { this.engine.log("hub", `${name}: tag-along (${p.kind}) failed (${e === STALE_TURN ? "superseded" : String(e?.message).slice(0, 100)})`); return { text: QUIET("Keep doing what you do."), usage: zero }; }
        finally { if (prep) prep.running = false; }
        const one = extractJson(tidyText(r.text));
        if (p.kind==="feelings") {
          if (!this.moments.social.relations.answer(me,p.meta.feeling,extractJson(r.text)?.feeling,one?.message)) return quietTurn();
          return this.speech(name,one.message,r.usage);
        }
        if (p.kind==="proposal") {
          if (!this.moments.social.answer(me,p.meta.offer,one?.decision)) return quietTurn();
          return this.speech(name,one.message,r.usage);
        }
        if (!one || typeof one !== "object") return { text: QUIET("Keep doing what you do."), usage: r.usage };
        // v0.50.0: a structure it spotted may get a name from it
        if (p.kind === "find" && p.meta?.find && this.mc().placeNames !== false) { const raw = extractJson(r.text) || {}; if (typeof raw.name === "string") this.moments?.nameFind(p.meta.find, raw.name, name); }
        if (p.kind === "peer") {
          if (!p.meta?.valid() || !p.meta.recipient() || this.playerWaiting() || !this.moments.peers(me).some((x) => x.other === p.meta.other && x.d <= 7)) return quietTurn();
          if (slot === "main" && one.bond) this.adoptLife(me, { bond: one.bond });
          return this.speech(name, one.message, r.usage);
        }
        if (!currentPrep()) return quietTurn();
        const a = this.along.fix(name, slot === "worker" && !compact ? this.workAnswer(one) : tidy(one), p.kind, mode, p.meta);
        if (prep && !a.command && a.steps?.length) a.command = a.steps.shift();
        this.stats.along = (this.stats.along || 0) + 1;
        this.engine.log("hub", `${name}: tag-along (${p.kind}) -> "${a.command || ""}"${a.message ? ` | "${String(a.message).slice(0, 80)}"` : ""}`);
        if (mode === "talk") return this.speech(name, a.message, r.usage);
        return this.serve(name, a, r.usage, null, { source: mode === "own" ? "free" : "auto" });
      } }
    // v0.35.2: the game was restarted - the old job comes back without a model call
    const rs = HUB_INFO_RE.test(userMessage) ? RESUME_RE.exec(userMessage) : null;
    if (rs) {
      const r = this.resumeFor?.get(me);
      this.resumeFor?.delete(me);
      if (!r || (this.jobAt.get(me) || 0) > r.queuedAt) return { text: QUIET("An old restart note; keep the newer job."), usage: zero };
      let job = r?.job || rs[1].trim();
      // Restart building from the live inventory, not an old additive shopping list.
      const nextBuild = r.steps?.findIndex(s => /^build(?:_box)?\s+\S+/i.test(s)) ?? -1;
      const box = /^build_box\s+(.+)$/i.exec(r.steps?.[nextBuild] || "");
      const materials = box ? Object.values(this.boxOpts(name, box[1])) : [];
      const prepStep = step => {
        const get = /^get\s+(?:minecraft:)?(\S+)\s+\d+$/i.exec(step);
        return get && (/^(?:cobblestone|[a-z_]+_(?:planks|door|fence|fence_gate))$/i.test(get[1]) || materials.includes(get[1]));
      };
      if (nextBuild >= 0 && this.mc().buildPrep !== false && this.mc().allowBuild !== false &&
          (!box || (this.mc().blockHand !== false && this.site?.wants(name, "box", "", box[1]))) &&
          [job, ...r.steps.slice(0, nextBuild)].every(prepStep) &&
          Object.keys(this.inventoryOf(name)).length) {
        job = r.steps[nextBuild];
        r.steps = r.steps.slice(nextBuild + 1);
        this.buildPrepAt?.delete(me);
      }
      if (r?.steps?.length) this.steps.set(me, { list: r.steps.slice(), source: r.planSource || r.source, at: Date.now(), fails: 0, current: job });
      this.stats.resumed = (this.stats.resumed || 0) + 1;
      return this.serve(name, { reason: "The game was restarted; picking up the job from before.", command: job, message: "" }, zero, null, { source: r?.source || "auto", keepList: Boolean(r?.steps?.length) });
    }
    // v0.23: a chest or levelling hand finished: the plan goes on without a model, a failure is decided like a failed step.
    const hn = HUB_INFO_RE.test(userMessage) ? HAND_NOTE_RE.exec(userMessage) : null;
    const prior = {};
    if (hn && hn[1] !== "explore" && !this.acceptReceipt(me, hn[1], hn[3], prior)) return quietTurn();
    if (hn?.[1] === "fishing" && this.hands.has(me) && this.hands.get(me).kind !== "fish") return quietTurn();
    if (hn?.[1] === "explore") {
      const token = /\[op (\d+)\]/.exec(hn[3]);
      if (token) {
        const receipt = this.exploreReceipts?.get(me);
        if (!receipt || receipt.id !== Number(token[1]) || !receipt.valid(true)) return quietTurn();
        this.exploreReceipts.delete(me);
      }
    }
    let handEscalate = "";
    if (hn && hn[2].toLowerCase() === "done") this.repairs.delete(me+"|"+hn[1].toLowerCase());
    const oRep = hn && hn[2].toLowerCase() === "done" ? this.orderReportDue(me, hn, cfg.userName || "the owner") : "";
    if (oRep) {
      // v0.40: back with the player after a job order: the report turn
      this.hands.delete(me);
      const plan = this.steps.get(me); if (plan) { plan.waitHand = false; if (!plan.list.length) this.steps.delete(me); }
      handEscalate = oRep;
    } else if (hn) {
      const ok = hn[2].toLowerCase() === "done", plan = this.steps.get(me);
      if (plan) plan.waitHand = false;
      this.hands.delete(me);
      if (this.jobs.get(me) === "flatten" || this.jobs.get(me) === "dig_stairs") this.jobs.delete(me);
      if (ok && hn[1].toLowerCase() === "stairs" && !plan?.list.length && !this.roams(name)) {
        // the player went off somewhere else: go with them (no model call)
        const nick = this.engine.gameStatus?.playerName || this.mc().playerName || "";
        if (plan) this.steps.delete(me);
        if (nick) { this.stats.fromSteps = (this.stats.fromSteps || 0) + 1; return this.serve(name, { reason: "Done digging down; staying with the player.", command: `follow ${nick}`, message: "" }, zero, null, { source: "auto" }); }
      }
      if (ok && plan?.list.length) {
        const next = plan.list.shift();
        this.stats.fromSteps = (this.stats.fromSteps || 0) + 1;
        return this.serve(name, { reason: `${hn[1]} finished; next planned step.`, command: next, message: "" }, zero, null, { source: plan.source, keepList: true });
      }
      if (plan && !plan.list.length) { if (ok) this.planFinished(me, plan, hn[1]); this.steps.delete(me); }
      if (ok && !((plan?.source || prior.source) === "player" && this.mc().reportDone !== false)) {
        this.stats.planDone = (this.stats.planDone || 0) + 1;
        log("hand done, no call", hn[3].trim().slice(0, 120));
        return { text: QUIET("Done; nothing follows."), usage: zero };
      }
      if (this.mc().workerRoutine !== false) {
        if (ok && this.mc().workerTalk) return this.workReport(character,name,hn[3].trim()+" Report the completed job briefly.",body);
        if (!ok && /^(smelt|store|take|craft|fishing|farm|bucket)$/i.test(hn[1])) {
          const repaired = await this.repairNote(character,name,hn[1].toLowerCase(),hn[3].trim(),body,plan?.source || prior.source || this.lastSource.get(me) || "auto",prior);
          if (repaired) return repaired;
        }
      }
      handEscalate = ok
        ? `${hn[3].trim()} That was the last step of the job ${user} asked for. Command "" unless something obviously has to follow; tell ${user} in one short line that it is done.`
        : `${hn[3].trim()} Decide now: another way (another chest, get or craft it yourself, ask someone who has it), or drop it; tell ${user} in one short line if it matters.`;
    }
    // Notes from a build the game script runs for this companion.
    const bn = BUILD_NOTE_RE.exec(userMessage);
    let buildEscalate = "";
    if (bn) {
      if (!this.acceptReceipt(me, "build", bn[2])) return quietTurn();
      const kind = bn[1].toLowerCase(), plan = this.steps.get(me);
      if (kind === "need") {
        this.stats.worker = (this.stats.worker || 0) + 1;
        const extra = `ROUTINE STEP (you are the background helper that keeps ${name}'s work going). ${bn[2].trim()} Reply with the command that gets the missing blocks (and "steps" for the rest, e.g. crafting planks from logs first). Do not start another build and do not use "stop". "message" stays "".`;
        const r = await this.call(this.workPrompt(character,name,extra), body, "worker");
        const a = this.workAnswer(extractJson(r.text), { silent: true });
        // material steps run before the build goes on; the plan for after the build stays as it is
        const p = plan || { list: [], source: "auto", at: Date.now(), fails: 0 };
        p.waitBuild = true; p.mat = Array.isArray(a.steps) ? a.steps : [];
        delete a.steps;
        this.steps.set(me, p);
        const served = await this.serve(name, a, r.usage, null, { source: p.source, keepList: true });
        this.engine.log("mod", `${name} (worker, build materials) -> ${served.text.slice(0, 300)}`);
        return served;
      }
      if (plan) plan.waitBuild = false;
      this.building?.delete(me);
      if (kind === "done" && plan?.list.length) {
        const next = plan.list.shift();
        this.stats.fromSteps = (this.stats.fromSteps || 0) + 1;
        return this.serve(name, { reason: "Build finished; next planned step.", command: next, message: "" }, zero, null, { source: plan.source, keepList: true });
      }
      if (plan) this.steps.delete(me);
      buildEscalate = kind === "done"
        ? `${bn[2].trim()} Command "" unless something obviously follows; say one short line about it, the way you would after finishing something you built (or show it off to ${user}).`
        : this.knownHouses(name).some(p => !p.built && bn[2].includes("the " + p.bp + " stopped"))
        ? `${bn[2].trim()} Keep the existing site. Do not retry now or choose another spot. Ask for help only if necessary.`
        : `${bn[2].trim()} Decide what to do now: another spot (build ... <x> <y> <z>), more materials, ask ${user}, or drop it; tell ${user} in one short line if it matters.`;
    }
    const relay = hubNote && /just said:|\(far chat\)/i.test(userMessage);
    if (relay && callFor.getStore()) callFor.getStore().playerChat = true;
    // v0.109.0 (12-24 21:35:57 a plank handed over: "nobody said anything, keep message empty"): the rule that hub notes are
    // silent context had swallowed the thanks. A gift is an act of the player and gets its own short answer.
    if (hubNote && /^Info:\s*\[hub\]\s*\(gift\)/i.test(userMessage)) {
      const g = this.giftTold?.get(me);
      if (g && (this.saidAt.get(me) || 0) > g.at + 3000) return { text: QUIET("You already spoke since you got it."), usage: zero };
      if (this.playerWaiting()) {
        if (g) g.owed = Date.now();
        return { text: QUIET("The player is talking; answer them first."), usage: zero };
      }
      const ctx = callFor.getStore();
      if (ctx) ctx.chat = true;
      try {
        const reply = await this.background(() => this.call(this.reactionPrompt(character, name, userMessage + " React to it with one short spoken line of your own, the way a friend would (pleased, teasing, puzzled, whatever fits you and the thing). Do not promise a new action.", true), body));
        if (reply) return this.speech(name, extractJson(tidyText(reply.text))?.message, reply.usage);
        if (g) g.owed = Date.now();
      } catch (e) { if (e === STALE_TURN) throw e; log("gift", String(e.message).slice(0, 100)); }
      return quietTurn();
    }
    const guarded = !bn && !hn && hubNote && !relay && (this.guards.get(me) || 0) > Date.now();
    const restoration = hubNote && /^Info:\s*\[hub\]\s*\((?:base guard|house|village ground)\)/i.test(userMessage);
    if (restoration || (guarded && !this.mc().workerTalk)) {
      // The hub is already doing it (fetching, handing over); the answer could only be "ok" - no call needed.
      this.stats.quietInfo = (this.stats.quietInfo || 0) + 1;
      log("hub note, no call", "keeps the hub's job running");
      return { text: QUIET("The hub is already doing this for you; keep it running."), usage: zero };
    }
    if (fromPlayer && !free) this.fails.delete(me);
    const simpleFailure = hubNote && !guarded && !relay && /^Info:\s*\[hub\]\s*\((no wood|no crafting table|goto failed)\)\s*([\s\S]*)/i.exec(userMessage);
    if (simpleFailure && this.mc().workerRoutine !== false && !this.playerWaiting() && !this.handBusy(me)) {
      const repaired = await this.repairNote(character,name,simpleFailure[1],simpleFailure[2],body,this.lastSource.get(me) || "auto");
      if (repaired) return repaired;
    }
    const fb = !fromPlayer && !fromAi && !hubNote ? parseFeedback(userMessage) : null;
    const freeGiven = Boolean(said) && this.selfLoopOn() && FREE_GIVE_RE.test(said);   // v0.37.1
    let escalate = "", source = fromPlayer && !free ? (freeGiven ? "free" : "player") : free ? "free" : "auto", stop = 0, counted = false, gr = null;
    if (fb && this.mc().modSteps !== false) {
      const plan = this.steps.get(me);
      source = plan?.source || "auto";
      const job = plan?.current || this.jobs.get(me) || "";
      // v0.38.1: the same report already handled from the game log (the mod passed it on late) - nothing to decide
      const lh = this.logHandled?.get(me);
      if (lh && lh.cmd === fb.command && Date.now() - lh.at < 90_000) { this.logHandled.delete(me); log("report already handled from the game log", fb.command); return { text: QUIET("Already taken care of."), usage: zero }; }
      // A report about a command that was replaced in the meantime: there is nothing to decide.
      if (job && !String(job).split(";").some((part) => /^goto\b/i.test(part.trim()) || /^(?:attack|meat|hunt|kill)\b/i.test(part.trim()) ? part.trim() === fb.command.trim() : firstWord(part) === firstWord(fb.command))) {
        this.stats.stale = (this.stats.stale || 0) + 1;
        log("old report, no call", `${fb.command} ${fb.ok ? "finished" : "failed"}, current job: ${job}`);
        return { text: QUIET("Report about an earlier command; the current job goes on."), usage: zero };
      }
      // A route can finish against a wall. Only accept a fresh, unobstructed arrival.
      if (fb.ok && job===fb.command && /^goto\b/i.test(job) && plan?.list?.length && !plan.waitHand && !plan.waitBuild) {
        const b=this.bodyOf(name), st=this.engine.stateRaw;
        if (!b || !st || Date.now()-st.at>15000 || (b.dim && st.dimension && b.dim!==st.dimension))
          return { text: QUIET("Waiting for the current position."), usage: zero };
        if (!this.walkArrived(name,job,b)) {
          const target=/^goto\s+(-?\d+)\s+(-?\d+)(?:\s+(-?\d+))?$/i.exec(job);
          const far=target && Math.hypot(b.x-Number(target[1]),b.z-Number(target[3] ?? target[2]))>24;
          // Preserve the bounded long-distance retry below.
          if (!far || (this.gotoAgain?.get(me+"|"+job)||0)>=2 || this.gotoSeen?.get(me)?.door)
            return { text: QUIET("Waiting for a clear approach."), usage: zero };
        }
      }
      // v0.37.2: a "finished" that comes within 4 s of the command is the mod closing the job it REPLACED (PlayerEngine
      // fires the replaced task's onFinish under the new command's name). 11-28 23:22:33 Steve's "get chest 4" was
      // "finished" in the same tick it started; the hub called it failed and the fix "get oak_log 4" cut off the real
      // chest craft that was still running.
      (this.jobEnded ||= new Map()).set(me, fb.command);
      if (!fb.ok && job===fb.command) this.rememberBlocked(me,job);
      (this.fbSeen ||= new Map()).set(me, { cmd: fb.command, at: Date.now() });
      { const gm = /^(?:get|mine|collect)\s+(?:minecraft:)?([a-z0-9_]+)/i.exec(fb.command), got = Number(/mined (\d+)\s+([a-z0-9_]+)/i.exec(`${fb.result} ${fb.partial}`)?.[1]) || 0;
        const blk = /mined \d+\s+([a-z0-9_]+)/i.exec(`${fb.result} ${fb.partial}`)?.[1] || gm?.[1];
        const ps = this.posOf(name);
        if (gm && got >= 4 && this.res && ps && sourcesFor(gm[1])) this.res.markGood(ps.dim, gm[1], blk, ps.x, ps.y, ps.z, got); }
      // v0.38.2: a goto that "finished" far from its target did not get there (11-29 00:24:36 Steve's 105-block goto ended
      // after 5 s when the mod's unstuck routine took over): send it again (twice at most), no model call
      { const gt = fb.ok ? /^goto\s+(-?\d+)(?:\s+(-?\d+))?(?:\s+(-?\d+))?\s*$/i.exec(fb.command) : null;
        if (gt) this.arrived(me);   // v0.42: the mod's block scanner has not looked around the new place yet
        const ps = gt ? this.posOf(name) : null;
        if (gt && ps && Number.isFinite(ps.x)) {
          const tx = Number(gt[1]), tz = Number(gt[3] ?? gt[2]);
          const far = Math.hypot(ps.x - tx, ps.z - tz);
          this.gotoAgain ||= new Map();
          const k = `${me}|${fb.command}`, n = this.gotoAgain.get(k) || 0;
          if (far > 24 && n < 2) {
            this.gotoAgain.set(k, n + 1);
            log("goto ended far from its target, again", `${fb.command} (${Math.round(far)} blocks left)`);
            return this.serve(name, { reason: "The walk stopped short; going on.", command: fb.command, message: "" }, zero, null, { source: plan?.source || "auto", keepList: true });
          }
          this.gotoAgain.delete(k);
        } }
      // v0.38: the steps of a fetch for a paused block job (the block hand is "busy", so the normal plan does not move)
      const run = this.gathers.get(me);
      if (run?.forBlocks && run.steps.length && firstWord(run.steps[0]) === firstWord(fb.command)) {
        run.steps.shift();
        if (!fb.ok && this.res) this.res.markBad(run.dim, run.item, run.x, run.z, (Number(this.mc().resBadMin ?? 30) || 30) * 60_000, fb.error || "failed");
        if (fb.ok && /^mine\b/i.test(fb.command) && this.res) this.res.used(run.dim, run.block, run.x, run.z, run.want);
        if (fb.ok && run.steps.length) {
          const next = run.steps[0];
          this.engine.pushOp({ op: "gatherWait", name, item: run.item, want: run.want });
          log("fetch for the block job, next step", next);
          return this.serve(name, { reason: "Fetching blocks for the job.", command: next, message: "" }, zero, null, { source: "auto", keepList: true });
        }
        this.gathers.delete(me);
        log("fetch for the block job done", `${fb.command} ${fb.ok ? "finished" : "failed"}`);
        return { text: QUIET("The blocks you fetched go into the work now."), usage: zero };
      }
      if (fb.ok && !fb.result && !fb.partial && job && firstWord(job) === firstWord(fb.command) && Date.now() - (this.jobAt.get(me) || 0) < 4000 && Date.now() - (this.replacedAt?.get(me) || 0) < 5000 && !/^(follow|bodylang|equip|give|stop|idle)\b/i.test(fb.command)) {
        this.jobEnded.delete(me);
        this.stats.stale = (this.stats.stale || 0) + 1;
        log("replace report, no call", `${fb.command} "finished" ${((Date.now() - (this.jobAt.get(me) || 0)) / 1000).toFixed(1)} s after it started - the job goes on`);
        return { text: QUIET("That report was about the job this one replaced; keep going."), usage: zero };
      }
      // v0.29: the mod also says "finished" when a craft was cut off or never happened (2026-11-26: "get diamond_helmet"
      // and "get diamond_boots" reported finished, the planned hand-over then gave nothing). Check the pockets first.
      const gm = fb.ok && this.mc().verifyGets !== false ? /^get\s+(?:minecraft:)?([a-z0-9_]+(?::[a-z0-9_/]+)?)(?:\s+(\d+))?\s*$/i.exec(fb.command) : null;
      if (gm && !/^(?:log|planks|wood|wool|bed|stone|cobble|[a-z]+_pick)$/.test(gm[1].toLowerCase())) {
        const want = Number(gm[2]) || 1, id = gm[1].toLowerCase().replace(/^minecraft:/, "");
        const full = this.invFull.get(me);
        const known = full && full.st === this.status.get(me) && Date.now() - full.at < 15_000;
        const have = known ? Number(full.items[id]) || 0 : 0;
        const worn = (this.worn.get(me) || []).includes(id) || (this.bodyOf(name)?.armor || []).includes(id);
        if (known && have < want && !worn) {
          fb.ok = false;
          fb.error = `the mod reported it finished, but you carry ${have} ${id} (wanted ${want}) - the craft was cut off or never happened (missing materials or no crafting table?)`;
          this.stats.falseDone = (this.stats.falseDone || 0) + 1;
          this.engine.log("hub", `${name}: "${fb.command}" reported finished but ${have}/${want} ${id} in the pockets -> treated as failed`);
        }
      }
      if (job===fb.command && this.workResult(name,job,fb.ok,null,fb.error)) return quietTurn();
      if (fb.ok) this.fails.delete(me);
      if (fb.ok && /^follow\b/i.test(fb.command) && !fb.result && !fb.partial && /^follow\b/i.test(String(job)) && !plan?.list.length) {
        // follow never ends by itself: this is the game script swapping in the wider follow (or a new job replacing it)
        this.stats.planDone = (this.stats.planDone || 0) + 1;
        if (plan) this.steps.delete(me);
        log("still following, no call", fb.command);
        return { text: QUIET("You are still following; nothing to decide."), usage: zero };
      }
      // "Cannot finish crafting Iron Pickaxe: still need 3 iron_ingot" while raw iron is in the pockets: smelt first, no model
      const need = !fb.ok && /still need (\d+) ([a-z0-9_]+)/i.exec(fb.error || "");
      if (need && SMELT_FROM[need[2].toLowerCase()] && /^get\b/i.test(fb.command) && (this.smeltFix.get(me) || 0) < Date.now() - 60_000) {
        const from = SMELT_FROM[need[2].toLowerCase()], inv = this.inventoryOf(name);
        if (inv[from] >= Number(need[1])) {
          this.smeltFix.set(me, Date.now());
          this.stats.fromSteps = (this.stats.fromSteps || 0) + 1;
          log("smelt first, no call", `${from} ${need[1]} for ${fb.command}`);
          return this.serve(name, { reason: `Smelting ${from} first (the craft needs ${need[1]} ${need[2]}).`, command: `smelt ${from} ${Math.min(inv[from], Math.max(Number(need[1]), 3))}; ${fb.command}`, message: "" }, zero, null, { source: plan?.source || source, keepList: true });
        }
      }
      // v0.27: "no gather task can obtain 4 vinery:apple_log": the craft went for a modded variant - get the vanilla one first
      const noGather = !fb.ok && /no gather task can obtain (\d+) ((?:[a-z0-9_]+:)?[a-z0-9_/]+)/i.exec(fb.error || "");
      if (noGather && /^get\b/i.test(fb.command) && this.mc().craftPrep !== false && noGather[2].includes(":") && !noGather[2].startsWith("minecraft:")) {
        const key = `${me}|${noGather[2].toLowerCase()}|variant`;
        const v = Date.now() - (this.craftPrepAt.get(key) || 0) > 4 * 60_000 ? this.catalog().vanillaFor(noGather[2], this.nearby.get(me) || {}) : "";
        if (v) {
          this.craftPrepAt.set(key, Date.now());
          this.stats.fromSteps = (this.stats.fromSteps || 0) + 1;
          log("vanilla variant first, no call", `get ${v} ${noGather[1]} instead of ${noGather[2]}, then ${fb.command}`);
          return this.serve(name, { reason: `The craft wanted ${noGather[2]}; getting plain ${v} first.`, command: `get ${v} ${noGather[1]}; ${fb.command}`, message: "" }, zero, null, { source: plan?.source || source, keepList: true });
        }
      }
      if (!fb.ok && /^get\b/i.test(fb.command) && /no further progress toward the craft|cannot finish crafting/i.test(fb.error || "") && !/still need|no gather task/i.test(fb.error || "")) {
        const gm2 = /^get\s+(?:minecraft:)?([a-z0-9_]+)(?:\s+(\d+))?/i.exec(fb.command);
        const item2 = gm2[1].toLowerCase(), inv2 = this.inventoryOf(name), body2 = this.bodyOf(name);
        let cp = null; try { cp = this.catalog().craftPlan(item2, Number(gm2[2]) || 1, inv2); } catch { cp = null; }
        const woodHave = woodOf(inv2).ok;
        const miss = (cp?.missing || []).filter(([i]) => !(i === "stick" && woodHave) && !(/planks$/.test(i) && woodOf(inv2).logs > 0));
        const noWoodNow = needsWoodItem(item2) && !this.woodEnough(item2, inv2, craftCount(fb.command));
        const tables = tablesNear(this.engine.stateRaw, body2, 24);
        const tb = tables[0];
        if (noWoodNow && this.woodBorrow(name, item2, [], "", craftCount(fb.command))) {
          const p2 = this.steps.get(me) || { list: [], source: plan?.source || source, at: Date.now(), fails: 0 };
          p2.list = [fb.command, ...p2.list.filter((c) => c !== fb.command)].slice(0, 14); p2.waitHand = true;
          this.steps.set(me, p2);
          log("no wood for the craft -> borrow first, no call", fb.command);
          return { text: QUIET("Borrowing wood for the craft; it runs again after."), usage: zero };
        }
        if (!miss.length && !noWoodNow && tb && body2) {
          const key = `${me}|${item2}|totable`;
          if (Date.now() - (this.craftPrepAt.get(key) || 0) > 4 * 60_000) {
            this.craftPrepAt.set(key, Date.now());
            this.stats.fromSteps = (this.stats.fromSteps || 0) + 1;
            log("has everything, table near -> walk to it and craft again, no call", `${tb.x} ${tb.y} ${tb.z} for ${fb.command}`);
            return this.serve(name, { reason: `I carry everything for ${item2}; going right next to the crafting table and trying again.`, command: `goto ${tb.x} ${tb.y} ${tb.z}; ${fb.command}`, message: "" }, zero, null, { source: plan?.source || source, keepList: true });
          }
        }
        fb.error = `${fb.error} [hub: ${miss.length ? `what is really missing: ${miss.map(([i, c]) => `${c} ${i}`).join(", ")}` : noWoodNow ? "you carry no wood for the sticks / planks it needs" : "you carry everything it needs - the walk to the crafting table failed"}${tb ? `; a crafting table stands at x=${tb.x} y=${tb.y} z=${tb.z} (${Math.round(dist3(tb, body2))} blocks) - do NOT make a new one` : ""}]`;
        this.engine.log("hub", `${name}: "${fb.command}" no progress -> ${fb.error.slice(fb.error.indexOf("[hub:"))}`);
      }
      // v0.26: the same without the raw item in the pockets: mine the ore, smelt, then the craft again (once per 4 min)
      if (need && /^get\b/i.test(fb.command) && this.mc().craftPrep !== false && (this.smeltFix.get(me) || 0) < Date.now() - 60_000) {
        const key = `${me}|${firstWord(fb.command.replace(/^get\s+/i, ""))}|again`;
        const pre = Date.now() - (this.craftPrepAt.get(key) || 0) > 4 * 60_000 ? this.catalog().prepMissing([[need[2].toLowerCase(), Number(need[1])]], this.inventoryOf(name), this.nearby.get(me) || null) : [];
        if (pre.some((c) => /^mine\b/.test(c))) {
          this.craftPrepAt.set(key, Date.now());
          this.smeltFix.set(me, Date.now());
          this.stats.fromSteps = (this.stats.fromSteps || 0) + 1;
          log("mine + smelt first, no call", `${pre.join("; ")} for ${fb.command}`);
          return this.serve(name, { reason: `Getting ${need[2]} first: ${pre.join(", ")}.`, command: [...pre, fb.command].join("; "), message: "" }, zero, null, { source: plan?.source || source, keepList: true });
        }
      }
      // v0.38.1: "finished, but partial: … no more X within range (relocate)" is not done: none left here -> the planner
      if (fb.ok && this.dryHere(fb) && !plan?.waitBuild && !this.building?.has(me) && !(this.hands.has(me) && this.handBusy(me))) {
        const gr0 = this.gatherRetry(name, fb, plan);
        if (gr0) return gr0;
      }
      if (fb.ok && plan?.waitBuild && plan.mat?.length) {
        const next = plan.mat.shift();
        this.stats.fromSteps = (this.stats.fromSteps || 0) + 1;
        return this.serve(name, { reason: "Next step to get blocks for the build.", command: next, message: "" }, zero, null, { source: plan.source, keepList: true });
      }
      if (fb.ok && (plan?.waitBuild || this.building?.has(me))) {
        this.stats.planDone = (this.stats.planDone || 0) + 1;
        log("build goes on, no call", fb.command);
        return { text: QUIET("The build continues by itself now."), usage: zero };
      }
      if (fb.ok && (plan?.waitHand || (this.hands.has(me) && this.handBusy(me)))) {
        this.stats.planDone = (this.stats.planDone || 0) + 1;
        log("hand goes on, no call", fb.command);
        return { text: QUIET("The hub is still doing the next part for you."), usage: zero };
      }
      if (fb.ok && plan?.list.length) {
        const next = plan.list.shift();
        this.stats.fromSteps = (this.stats.fromSteps || 0) + 1;
        return this.serve(name, { reason: `Next planned step (after ${fb.command}).`, command: next, message: "" }, zero, null, { source: plan.source, keepList: true });
      }
      // v0.40: a standing job order goes on by itself (no call), or ends here with a report / a "more?" turn
      if (fb.ok && !plan?.list?.length && !plan?.waitBuild && !plan?.waitHand && !this.building?.has(me) && !(this.hands.has(me) && this.handBusy(me))) {
        const on = this.orderNext(name, me, fb, user);
        if (on?.escalate) { if (plan) { this.planFinished(me, plan, fb.command); this.steps.delete(me); } escalate = on.escalate; }
        else if (on) { if (plan) this.planFinished(me, plan, fb.command); return on; }
      }
      if (escalate) {
        // the order's own turn (report / ask / gave up): nothing else to decide here
      } else if (fb.ok && plan) {
        this.planFinished(me, plan, fb.command);
        this.steps.delete(me);
        if (plan.source === "player" && this.mc().reportDone !== false) {
          escalate = `You just finished the whole job ${user} asked for (last step: \`${fb.command}\`${fb.result ? `, ${fb.result}` : ""}${fb.partial ? `, ${fb.partial}` : ""}). Command "" unless something obviously has to follow; tell ${user} in one short line that it is done (or say nothing if it was trivial).`;
          if (this.mc().workerRoutine !== false && this.mc().workerTalk && !fb.partial)
            return this.workReport(character,name,escalate,body);
        } else {
          // v0.37.1: its own plan is done -> it looks at what it got and decides the next step itself
          const sc = await this.selfCheck({ name, me, character, messages, body, fb, user, source: plan.source });
          if (sc) return sc;
          this.stats.planDone = (this.stats.planDone || 0) + 1;
          log("plan done, no call", fb.command);
          return { text: QUIET("Planned job finished."), usage: zero };
        }
      } else if (!fb.ok && this.warmRetry(name, fb)) {
        log("just arrived, looks again", `${fb.command} in ${Math.round((Number(this.mc().warmRetryMs ?? 6000) || 6000) / 1000)} s`);
        return { text: QUIET(`You only just got here and had not looked around yet; the hub runs \`${fb.command}\` again in a few seconds. Command "", no words needed.`), usage: zero };
      } else if (!fb.ok && !plan?.waitBuild && !this.building?.has(me) && (gr = this.gatherRetry(name, fb, plan))) {
        return gr;
      } else if (fb.ok && SELF_DONE_RE.test(fb.command)) {
        if (/^goto\b/i.test(fb.command)) { const sc = await this.selfCheck({ name, me, character, messages, body, fb, user, source }); if (sc) return sc; }
        this.stats.planDone = (this.stats.planDone || 0) + 1;
        log("finished, no call", fb.command);
        return { text: QUIET("Done; nothing follows."), usage: zero };
      } else {
        const n = (this.autoSteps.get(me) || 0) + 1;
        this.autoSteps.set(me, n);
        counted = true;
        // v0.37.1: its own work (free time, its project) is not cut off by the step limit when it checks itself;
        // the self checks have their own hourly cap. The limit still stops long chains of the player's jobs.
        const own = (plan?.source || this.lastSource.get(me) || "auto") !== "player";
        const max = own && this.selfLoopOn() ? 0 : Number(this.mc().modMaxAutoSteps) || 0;
        const tries = this.fails.get(me) || 0;
        const maxFails = Math.max(0, Number(this.mc().workerMaxFails ?? 2));
        if (max && n > max) { stop = n - 1; this.autoSteps.set(me, 0); this.stats.stopped++; }
        else if (!fb.ok && tries >= maxFails) {
          this.fails.delete(me);
          this.stats.escalated = (this.stats.escalated || 0) + 1;
          escalate = `A step of your job keeps failing: \`${fb.command}\` - ${fb.error || "no reason given"}. The helper tried ${tries} time${tries === 1 ? "" : "s"} to get around it. Decide now: another way, ask ${user} for help or materials, or drop it; tell ${user} in one short line if it matters.`;
        } else {
          if (!fb.ok) this.fails.set(me, tries + 1);
          const left = plan?.list.length ? plan.list.join(" -> ") : "(none)";
          const extra = fb.ok
            ? `ROUTINE STEP (you are the background helper that keeps ${name}'s work going). \`${fb.command}\` finished${fb.result ? ` (${fb.result})` : ""}${fb.partial ? ` - partly: ${fb.partial}` : ""}. Look at the recent conversation: if the job ${user} asked for (or the job ${name} started by itself) still needs more commands, put the next one in "command" and the rest, in order, in "steps". If it is done, or it was a single command, use "command":"" and "steps":[]. Never write a next action in "reason" without putting it in "command" (a reason like "I'll craft a chest next" with an empty command leaves ${name} standing still). "message" stays "".`
            : `ROUTINE STEP (you are the background helper that keeps ${name}'s work going). The command \`${fb.command}\` FAILED: ${fb.error || "no reason given"}. Planned steps still to come: ${left}. Reply with ONE "command" that gets around the problem (collect or craft what is missing first, pick a closer or different target, make your own furnace ...), and "steps" = what should follow after it (keep, change or drop the planned ones). Do not repeat the failed command unchanged. If it really cannot be done, use "command":"" and add "stuck":"<short reason>". "message" stays "".`;
          this.stats.worker = (this.stats.worker || 0) + 1;
          this.fixingNow = this.fixingNow || new Map();
          if (!fb.ok) this.fixingNow.set(me, { cmd: fb.command, at: Date.now() });
          const r = await this.call(this.workPrompt(character,name,extra), body, "worker").finally(() => this.fixingNow.delete(me));
          const one = extractJson(r.text);
          const a = one && !one.consult && typeof one.command === "string" ? this.workAnswer(one, { silent: true }) : null;
          if (a && !a.stuck && fb.ok && !a.command && !a.steps?.length && (plan?.source || this.lastSource.get(me) || "auto") !== "player") {
            // v0.37.1: the helper sees nothing more for this command -> the companion thinks about what comes next
            const sc = await this.selfCheck({ name, me, character, messages, body, fb, user, source: plan?.source || this.lastSource.get(me) || "auto" });
            if (sc) return sc;
          }
          if (a && !a.stuck) {
            if (!fb.ok && !a.command && !a.steps?.length) this.steps.delete(me);
            const served = await this.serve(name, a, r.usage, null, { source, keepList: true });
            log(`worker${fb.ok ? "" : ", fixing"}`, served.text.slice(0, 300));
            return served;
          }
          this.stats.escalated = (this.stats.escalated || 0) + 1;
          escalate = `The background helper could not continue your job: \`${fb.command}\` ${fb.ok ? "finished" : `failed (${fb.error || "no reason given"})`}${a?.stuck ? `; helper says: ${a.stuck}` : ""}. Decide what to do now (another way, ask ${user} for help or materials, or drop it) and tell ${user} in one short line if it matters.`;
        }
      }
    }

    // How long has this companion been going without the player saying anything?
    if (fromPlayer && !free) this.autoSteps.set(me, 0);
    else if (!counted && !fromAi && !free && !hubNote) {
      const n = (this.autoSteps.get(me) || 0) + 1;
      this.autoSteps.set(me, n);
      const max = Number(this.mc().modMaxAutoSteps) || 0;
      if (max && n > max) { stop = n - 1; this.autoSteps.set(me, 0); this.stats.stopped++; }
    }

    const group = far?.group || (this.present().some((c) => c.name.toLowerCase() === me) ? this.present() : this.embodied());
    if (fromPlayer && group.length > 1 && this.mc().modGroupReply !== false) {
      if (!free) for (const c of group) this.autoSteps.set(c.name.toLowerCase(), 0);
      // v0.32: the hub saw this line in the game log and asked the model already (prefetch): use that answer
      const pre = !free && !far ? this.plans.find((p) => p.prefetch && p.key === said && !p.servedBy.size && Date.now() - p.at < 90_000) : null;
      if (pre) {
        const answers = await pre.promise;
        if (!pre.failed) {
          this.stats.prefetchUsed = (this.stats.prefetchUsed || 0) + 1;
          this.engine.log("hub", `${name}: answer for "${said.slice(0, 60)}" was already asked for (prefetch, ${((Date.now() - pre.at) / 1000).toFixed(1)} s ago)`);
          return this.serveFirst(name, me, answers, pre);
        }
        this.plans = this.plans.filter((p) => p !== pre);
      }
      const plan = { at: Date.now(), key: free ? fromPlayer[1].trim() : said, source: free || freeGiven ? "free" : "player", promise: null, all: {}, servedBy: new Set(), guards: this.planGuards(group) };
      if (far) { far.plan = plan; plan.farId = far.id; plan.guards = far.guards; }
      let failed = null;
      // One plan at a time: a line said while the previous one is still being answered waits for it and knows its answers.
      if (free && this.playerWaiting()) return quietTurn();
      plan.background = free;
      const before = free ? null : this.previousChat();
      // "look at this": take a picture of the player's screen first, so this very answer can use it.
      const wantShot = !free && this.mc().autoShotOnLook !== false && wantsLook(spoken);
      const busyNow = free ? this.present().filter((c) => !this.isFree(c)).map((c) => c.name) : [];
      plan.promise = Promise.resolve(before?.promise.catch(() => ({})))
        .then(() => (wantShot ? this.engine.lookNow().catch(() => false) : null))
        .then(() => free && !this.plans.includes(plan) ? {} : this.groupCall(messages, body, character || { name }, group, spoken, free, { held: heldNow, before, guards: plan.guards, busyNow, owner:ownerLine, far }))
        .catch((e) => { failed = e; return {}; })
        .then((a) => { plan.done = true; plan.answers = a; plan.all = { ...a }; plan.order = a?.__order || []; return a; });
      this.plans = [...this.plans.filter((p) => Date.now() - p.at < 120_000), plan].slice(-6);
      const answers = await plan.promise;
      if (failed) throw failed;   // do not ask the model a second time for the same line
      if (!plan.guards.get(me)?.()) return quietTurn();
      if (answers[me]) return this.serveFirst(name, me, answers, plan);
      if (free || far) return quietTurn();
    }

    this.stats.single++;
    if (fromPlayer && !free && this.mc().autoShotOnLook !== false && wantsLook(spoken)) await this.engine.lookNow().catch(() => false);
    const nick = this.engine.gameStatus.playerName || this.mc().playerName || user;
    const extras = [];
    if (free) extras.push(this.freeTime(user, nick, false, character ? [character] : []));
    if (!said && !fromAi && !relay) extras.push("This is an internal event. Nobody just spoke to you. Never acknowledge a person for it.");
    if (heldNow.length) extras.push(heldText(user, heldNow, said));
    if (escalate) extras.push(escalate);
    if (buildEscalate) extras.push(buildEscalate);
    if (handEscalate) extras.push(handEscalate);
    if (guarded) extras.push(`The last message is a note from the hub about something the hub is already doing for you. Keep it running: command "". Just say one short in-character line about it (or nothing).`);
    if (hubNote && !said && !stop && !escalate && !buildEscalate && !handEscalate && this.mc().owedTurn !== false) {
      const owed = this.plans.filter((p) => p.source === "player" && Date.now() - p.at < 120_000 && !p.servedBy.has(me) && (!p.done || p.answers?.[me])).pop();
      if (owed) {
        const answers = await owed.promise.catch(() => ({}));
        if (answers?.[me] && !owed.servedBy.has(me)) {
          this.heardPlayer.set(me, Date.now());
          this.stats.owedTurn = (this.stats.owedTurn || 0) + 1;
          this.engine.log("mod", `${name}: a hub note came instead of its turn -> its planned answer to "${String(owed.key || "").slice(0, 60)}" now`);
          return this.serveFirst(name, me, answers, owed);
        }
      }
    }
    // v0.59.4: one hello after a restart - the mod's own first turn waits for the hub's greeting (moments.onJoin)
    if (!said && !hubNote && !fromAi && !free && !stop && !escalate && !buildEscalate && !handEscalate && Math.max(this.moments?.greetUntil || 0, this.engine.arrivals?.quietUntil || 0) > Date.now()) {
      this.stats.greetQuiet = (this.stats.greetQuiet || 0) + 1;
      this.engine.log("mod", `${name} (join) -> quiet: the hub's greeting comes in a moment`);
      return { text: QUIET("Back in the game; the greeting comes in a moment."), usage: zero };
    }
    // v0.32: player first - chatter (a hub note that is not the player's words, another AI's line, free time) never
    // keeps the player waiting: skipped while a player line waits, dropped the moment the player speaks.
    const chatter = this.mc().playerFirst !== false && !escalate && !buildEscalate && !handEscalate && !stop && !said &&
      (fromAi || free || (hubNote && !/just said:/i.test(userMessage)));
    if (chatter && this.playerWaiting()) {
      this.stats.playerFirst = (this.stats.playerFirst || 0) + 1;
      this.engine.log("mod", `${name} (player first) -> skipped ${fromAi ? "AI chatter" : free ? "free time" : "a hub note"}: ${this.engine.gameStatus?.playerName || user} is waiting for an answer`);
      return { text: QUIET("The player is talking; answer them first."), usage: zero };
    }
    if (guarded && !stop && !escalate && !buildEscalate && !handEscalate) {
      const mistake = /The path kept breaking a protected/i.test(userMessage);
      const ctx = callFor.getStore();
      const quick = mistake || (this.mc().workerRoutine !== false && !/\bjust died\b/i.test(userMessage));
      if (ctx) { ctx.chat = true; ctx.reaction = quick; }
      const event = userMessage + (mistake ? " Acknowledge the mistake in one natural line." : " React briefly or stay silent.") + " Do not promise a new action.";
      try {
        const reply = await this.background(() => quick
          ? this.call(this.reactionPrompt(character, name, event), body, "worker")
          : this.call(this.prepare(messages, character, { extra: extras.join("\n") }), body));
        if (!reply) return quietTurn();
        const msg = extractJson(tidyText(reply.text))?.message;
        return this.speech(name, this.routineLine(name,msg,"event"), reply.usage);
      } catch { return quietTurn(); }
    }
    const epoch=this.teamEpoch, soloGroup=[character || {name}];
    if (ownerLine) extras.push(teamPrompt(this,soloGroup));
    const ask = () => this.call(this.prepare(messages, character, { stop, extra: extras.join("\n") }), body);
    const r = chatter ? await this.background(ask) : await ask();
    if (!r) {
      this.stats.playerFirst = (this.stats.playerFirst || 0) + 1;
      this.engine.log("mod", `${name} (player first) -> dropped ${fromAi ? "AI chatter" : free ? "free time" : "a hub note"} in the middle: the player just spoke`);
      return { text: QUIET("The player is talking; answer them first."), usage: zero };
    }
    const one = extractJson(tidyText(r.text));
    if (ownerLine && coordinate(this,one?.team,said,soloGroup,{},null,epoch))
      return {text:QUIET("The hub coordinated this job."),usage:r.usage};
    let text;
    if (one && typeof one === "object" && ("message" in one || "command" in one)) {
      const a = tidy(one);
      if ((free || (a.command && (simpleFailure || hn?.[2] === "failed"))) && this.justSpoke(name)) a.message = "";
      if (this.match?.busy(name)) return this.serve(name, a, r.usage, null, { source, direct: Boolean(said) });
      if (this.decision(name,a,Boolean(said || relay))) return this.speech(name,a.message,r.usage);
      if (a.message) a.message = this.nameTrim(a.message);   // v0.41.2
      if (free && !guarded) this.sunTurn(character,a);
      this.trip.gate(name, a, said || "");
      if (!said) this.companyPriority(name,a,source,false,"");
      this.adoptOrder(name, a, source, Boolean(said), said);
      if (free && !this.isFree(character || { name })) this.keepBusy(name, a);
      this.sameJob(name, a);
      if (a.mood === undefined && one.mood) a.mood = one.mood;
      this.adoptVibe(name, one); delete a.vibe;
      if (guarded) a.command = "";
      this.adoptSteps(me, a, source);
      const had = Boolean(a.command);
      if (!this.company(name)) {
        if (said || (!this.roams(name) && this.engine.packProfile?.()?.id!=="sunlit")) this.comingBack(name,a);
        if (!guarded) this.saidNoCommand(name,a);
      }
      this.hubCommands(name, a, null, source);
      this.fillFromSteps(name, a, had);
      this.checkAnnouncement(name,a,source);
      this.protectJob(name, a);
      if (a.__prep) {
        const beforeSettle = this.turnGuard(name);
        await this.settle(a);
        if (!beforeSettle(true)) return quietTurn();
      }
      text = JSON.stringify(this.gestures(name, a));
    } else text = tidyText(r.text);
    this.note(me, extractJson(text)?.command);
    this.spoke(name, extractJson(text)?.message);
    this.engine.log("mod", `${name} (alone${stop ? ", step limit" : ""}${free ? ", free time" : ""}${hubNote ? ", hub note" : ""}${escalate ? ", from the helper" : ""}) -> ${text.slice(0, 300)}`);
    return { text, usage: r.usage };
  }

  /** v0.61.4: a line a companion was given to say - when (the restart greeting checks it) and the exact words (the game
   *  log turns "—" into "?"; its copy of the line is matched back to these words and voiced when the mod did not ask for
   *  a voice, e.g. far from the player). */
  spoke(name, message) {
    const text = String(message || "").replace(/\[bl:[a-z_]+\]/gi, " ").replace(/\s+/g, " ").trim();
    if (!text) return;
    const me = String(name || "").toLowerCase();
    this.saidAt.set(me, Date.now());
    this.lastSaid.set(me, { text, at: Date.now() });
  }
  /** Held lines that belong in front of this one (and forget them). */
  rememberHeld(line) {
    const text = unhold(line, this.mc().holdMarker);
    if (!this.held.some((h) => h.text === text && Date.now() - h.at < 60_000)) this.held.push({ at: Date.now(), text });
  }
  takeHeld(said) {
    const fresh = this.held.filter((h) => Date.now() - h.at < 180_000 && h.text !== said).map((h) => h.text);
    this.held = [];
    return fresh;
  }

  /** Which plan holds this companion's next turn: one where the speaker just spoke, oldest first; else the oldest with a turn for it. */
  pickPlan(me, speaker, key, text = "") {
    const live = this.plans.filter((p) => Date.now() - p.at < 90_000);
    if (key) return live.find((p) => p.key === key) || null;
    // The relayed line tells which plan it came from.
    const norm = (t) => String(t || "").toLowerCase().replace(/\[bl:[a-z_]+\]/g, "").replace(/[^\p{L}\p{N}]+/gu, "");
    const said = norm(text);
    if (said) {
      const hit = [...live].reverse().find((p) => p.done && p.answers?.[me] && norm(p.all?.[speaker]?.message) === said);
      if (hit) return hit;
    }
    const open = live.filter((p) => !p.done || p.answers?.[me]);
    return open.find((p) => p.servedBy.has(speaker)) || open[0] || null;
  }

  /**
   * Several companions got the same gathering job: standing at one spot they all pick the same nearest block and
   * queue up behind each other. All but the first step a few blocks apart first; the job itself follows from the queue.
   */
  spread(out, group) {
    if (this.mc().spreadOut === false) return;
    const raw = this.engine.stateRaw, bodies = new Map((raw?.companions || []).map((c) => [String(c.name || "").toLowerCase(), c]));
    if (raw?.at && Date.now() - raw.at > 30_000) return;
    const byTarget = new Map();
    for (const c of group) {
      const k = c.name.toLowerCase(), m = GATHER_RE.exec(out[k]?.command || "");
      if (!m) continue;
      const key = m[2].toLowerCase().replace(/^minecraft:/, "").replace(/^(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry)_/, "");
      if (!byTarget.has(key)) byTarget.set(key, []);
      byTarget.get(key).push(k);
    }
    for (const list of byTarget.values()) {
      if (list.length < 2) continue;
      const clusters = [];
      for (const k of list) {
        const b = bodies.get(k);
        if (!b || ![b.x,b.y,b.z].every(Number.isFinite)) continue;
        const cluster = clusters.find(([first]) => {
          const a = bodies.get(first);
          return a.dim === b.dim && Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z) <= 8;
        });
        if (cluster) cluster.push(k); else clusters.push([k]);
      }
      for (const neighbors of clusters) {
        if (neighbors.length < 2) continue;
        const base = bodies.get(neighbors[0]);
        const turn = this.engine.rand() * Math.PI * 2;
        neighbors.slice(1).forEach((k, i) => {
          const a = turn + ((i + 1) * 2 * Math.PI) / neighbors.length;
          const x = Math.round(base.x + Math.cos(a) * 10), z = Math.round(base.z + Math.sin(a) * 10);
          const move = `goto ${x} ${z}`;
          // Keep the gathering job ahead of any later steps, even if the mod drops the arrival message.
          if (this.mc().modSteps !== false) out[k].steps = [out[k].command, ...(Array.isArray(out[k].steps) ? out[k].steps : [])];
          else this.queue.set(k, { command: out[k].command, move, at: Date.now() });
          out[k].command = move;
        });
        this.stats.spread = (this.stats.spread || 0) + 1;
      }
    }
  }

  /** Projects, places and secret pranks for a group plan (changing text). */
  groupLife(group, user, playerText = "") {
    const life = this.store.life(), out = [];
    if (this.engine.modHunger?.()===false) out.push(NO_HUNGER);
    const rows = group.map((c) => {
      const p = life.projects[c.name.toLowerCase()];
      const mode = this.modeFor(c);
      if (p?.text) return `    ${c.name} (${mode}): project "${p.text}"${p.parts.length ? ` - ${p.parts.map((x, i) => `${i + 1}. ${x.done ? "[done]" : "[open]"} ${x.text}`).join("; ")}` : ""}`;
      return `    ${c.name} (${mode}): ${independent(mode) ? "no personal project yet" : "helper, no own project"}`;
    });
    out.push("Roles and personal projects (keep active projects until complete. Use done with 1-based numbers only for confirmed outcomes):", ...rows);
    out.push(...group.map(c => this.houseStatus(c.name)).filter(Boolean));
    for (const c of group) {
      const key=c.name.toLowerCase(), done=life.projects[key]?.finished?.slice(-3), paused=life.projectHistory?.[key]?.filter(h=>h.status==="paused").slice(-3);
      if (done?.length) out.push(c.name+" finished: "+done.join(", "));
      if (paused?.length) out.push(c.name+" paused, do not restart: "+paused.map(h=>h.text).join(", "));
    }
    out.push(...group.map(c=>this.moments.social.line(c)).filter(Boolean));
    // v0.59.3: bonds (friend / free roles) - each one's own view
    const bonds = group.filter((c) => independent(this.modeFor(c))).map((c) => { const b = Object.entries(life.bonds?.[c.name.toLowerCase()] || {}); return b.length ? `    ${c.name}: ${b.map(([n, v]) => `${n} - ${bondText(v)}`).join("; ")}` : this.modeFor(c) === "free" ? `    ${c.name}: none yet (decide from the character card, record with "bond")` : ""; }).filter(Boolean);
    if (bonds.length) out.push("Bonds (each one's own view; act on them):", ...bonds);
    const pos = this.engine.stateRaw && Number.isFinite(this.engine.stateRaw.x) ? { x: this.engine.stateRaw.x, y: this.engine.stateRaw.y, z: this.engine.stateRaw.z, dim: this.engine.stateRaw.dimension || "" } : null;
    const places = placesNear(life.places, pos, 8).map((t) => t.replace(/ of you$/, ` of ${user}`));
    if (places.length) out.push(`Known places: ${places.join("; ")}.`);
    const secret = life.pranks.map((x, i) => ({ ...x, n: i + 1 })).filter((x) => !x.found && group.some((c) => c.name.toLowerCase() === x.who.toLowerCase()));
    const k = Number(this.store.config.director.recallScenes ?? 4);
    if (k) {
      const projects = group.map((c) => life.projects[c.name.toLowerCase()]?.text || "").join(" ");
      const found = this.sceneContext({query:playerText, project:projects, pos, audience:group.map(c=>c.name), k});
      if (found.length) out.push("Things they remember that may matter now (only those who were there know a scene):", ...found.map((s) => `    ${sceneLine(s)}`));
      const outside = this.engine.outsideFit?.(playerText, group.map((c) => c.name)) || [];
      if (outside.length) out.push(PIECES(user), ...outside.map((s) => `    ${pieceLine(s)}`));
    }
    if (secret.length) out.push(`Secret pranks not found yet (ONLY the prankster knows; the others and ${user} do not - nobody else may mention them): ${secret.map((x) => `${x.n}. by ${x.who}: ${x.what}`).join("; ")}.`);
    return out;
  }

  async groupCall(messages, body, first, group, playerText = "", free = false, opts = {}) {
    const epoch = this.teamEpoch;
    const names = group.map((c) => c.name);
    const others = group.filter((c) => c.name.toLowerCase() !== first.name.toLowerCase());
    const user = this.store.config.userName || "the owner";
    const nick = this.engine.gameStatus.playerName || this.mc().playerName || user;
    const talk = free ? { ids: new Set(), direct: new Set(), everyone: false, embodied: 1 } : this.engine.talkPlan(playerText);
    const named = group.filter((c) => talk.ids.has(c.id));
    const aimedElsewhere = talk.ids.size > 0 && !named.length && !talk.everyone;   // spoken to a friend who has no body
    const onlyNamed = named.length > 0 && !talk.everyone;
    const strict = onlyNamed && named.every((c) => talk.direct.has(c.id));   // called by name, not merely mentioned
    // A question put to everybody ("how far are you guys?") is answered by everybody.
    // v0.22: only questions about THEMSELVES ("where are you guys?"); "how do I make X?" gets one answer + reactions.
    const askAll = !free && talk.everyone && QUESTION_RE.test(playerText) && SELF_Q_RE.test(playerText);
    const cap = free ? 2 : askAll ? names.length : Number.isFinite(talk.embodied) ? talk.embodied : names.length;
    const who = onlyNamed
      ? `${user} spoke to ${named.map((c) => c.name).join(" and ")} by name. ONLY ${named.map((c) => c.name).join(" and ")} may choose a new command; every other companion keeps doing what it was doing (command "").`
      : aimedElsewhere
        ? `${user} is talking to someone else in the group, not to these companions: nobody starts a new command (command "") unless clearly asked.`
        : `Each decides and acts for itself. When ${user} asks "you guys" / everyone to do something, only volunteers act, each with its own command, but they SPLIT THE WORK like people would: different targets or different roles (one mines, one chops wood, one crafts or stands guard), not the same command on the same block. When ${user} asks for ONE thing ("can someone give me a pickaxe"), at most one willing companion takes it (whoever is best placed) and the others carry on (command "").`;
    const speak = free ? "" : cap <= 0
      ? `Talking: this turn they stay quiet (message ""). The single exception: one companion that starts a new command may acknowledge it in a few words.`
      : askAll
        ? `Talking: ${user} asked all of them about themselves, so EACH one answers for itself (from its own status above) - and a later one may nod to, compare with or tease what an earlier one just said ("more than Steve, at least").`
      : cap >= names.length
        ? `Talking: they may all speak, but as a CONVERSATION (see the reaction rule), not as parallel answers.`
        : `Talking: at most ${cap} of them say${cap === 1 ? "s" : ""} something this turn${named.length ? ` (${named.map((c) => c.name).join(", ")} first)` : ", whoever would most naturally react (not always the same ones)"}; the rest use message "" even if they act. The ones who speak follow the reaction rule.`;
    // Stable part (cacheable, goes with the system prompt): who is in the group, their sheets, the reply shape, standing rules.
    const fixed = [
      "",
      `IMPORTANT - plan the turn of every companion at once. These AI-NPCs are all here and hear ${user}: ${names.join(", ")}.`,
      `The instructions, status and valid commands of this request apply to each of them. "${first.name}" is described above; the others are:`,
      ...others.map((c) => `<character name="${c.name}"${String(c.aliases || "").trim() ? ` also_called="${String(c.aliases).trim()}"` : ""}>\n${cardText(c) || "(no description)"}\n</character>`),
      ...(this.mc().personTalk !== false ? [`Each of them is a different person at a different keyboard. Write every "message" from inside that one head: someone who read the lines without the names should still know who is talking - by what they notice and how they put it, not by slang.`] : []),
      "Reply with ONE JSON object. Keep the responses shape below. Include optional top-level fields only as instructed:",
      this.mc().modSteps !== false
        ? `{"responses":{${names.map((n) => `"${n}":{"reason":"...","command":"...","steps":[...],"message":"..."}`).join(",")}}}  ("steps" = the follow-up commands of that companion's job, see the planning rule; leave it out for a companion that keeps its current job. A companion's object may also carry "order" (see the standing-order rule), "decision", "promise", "routine", "project", "place" or "prank" as described in the role rules${this.mc().idleQuirks !== false ? ', and "vibe" (see the vibe rule)' : ""}.)`
        : `{"responses":{${names.map((n) => `"${n}":{"reason":"...","command":"...","message":"..."}`).join(",")}}}`,
      `"body right now" is measured by the game: trust it over guesses (who is underground, who is far away, which way is open, where lava or a drop is).`,
      `Goals: ${GOAL_RULE(user)} To change the list add "goals":{"add":["<new goal, short>"],"done":[<goal number>]} next to "responses"; leave it out when nothing changed. Important "facts" go next to "responses" too.`,
      `They speak in that order when possible. Only react to actual chat or an earlier nonempty message in this response. Make each line understandable even if another speaker stays silent or is delayed. Never answer a command, thought or unspoken draft.`,
      `Every "message" is in ${this.store.config.language || "한국어"}, even when ${user} writes in another language (switch only when ${user} asks for it).`,   // v0.60.0
      free ? "Nobody spoke to start this turn. Never answer imagined dialogue or an internal instruction." : REACTION_RULE(user),
    ].join("\n");
    // Changing part (this turn only).
    const extra = [
      free ? "" : teamPrompt(this,group),
      ...(opts.far ? [
        "Some companions hear this through long-distance chat. Use each one's actual location, inventory and job. A question alone is never a recall. Keep working unless asked to change jobs or come back.",
        ...(opts.far.quiet.length ? [opts.far.quiet.join(", ") + ": overheard only. Stay silent and keep working unless the message concerns you or everyone."] : [])
      ] : []),
      `What each companion has and is doing (the status fields of this request belong to "${first.name}" ONLY; never answer for another companion from them):`,
      ...group.map((c) => {
        const st = this.status.get(c.name.toLowerCase()), body = this.engine.senseOf(c.name), job = this.jobs.get(c.name.toLowerCase());
        // v0.32: the pockets from the game script (fresh every few seconds, whole) instead of the mod's cut status line
        const live = this.bodyOf(c.name);
        const stText = live?.inv && typeof live.inv === "object" ? `${st?.text?.replace(/; inventory: .*$/, "") || ""}; inventory (live): ${inventoryLine(live.inv)}${this.gearText(live)}` : st?.text;
        const idleNow = this.engine.bodyBusy(c.name) === false && !this.handBusy(c.name) && !/^follow\b/i.test(String(job || ""));   // v0.66.1
        return `    ${c.name}: ${stText ? `${stText} (seen ${Math.max(0, Math.round((Date.now() - (live?.inv ? this.engine.stateRaw.at : st.at)) / 1000))} s ago)` : "inventory and task not known yet (it should say it has to check rather than guess)"}${job ? `; last command it was given: ${job}` : ""}${idleNow ? "; RIGHT NOW: idle - nothing running" : ""}${this.mc().idleQuirks !== false ? `; vibe: ${this.vibeText(c.name)}` : ""}${this.xpText(c.name) ? `; experience: ${this.xpText(c.name)}` : ""}${this.grabText(c.name) ? `; picking up on the way: ${this.grabText(c.name)}` : ""}${body ? `\n      body right now: ${body}` : ""}${this.moments?.lingerLine?.(c.name) ? `\n      ${this.moments.lingerLine(c.name).replace(/^- /, "")}` : ""}`;
      }),
      ...[this.carriersLine(playerText, group, user)].filter(Boolean),
      ...this.groupLife(group, user, playerText),
      ...(free ? group.map((c) => this.moments.peerLine(c.name)).filter(Boolean) : []),
      ...(free ? [this.freeTime(user, nick, true, group)] : [who,
      `A companion that is in the middle of a job keeps it (command "") unless this message gives IT a new job or tells it to stop or come.`,
      // v0.66.1: idle ones get back to work while they chat; words and actions match
      `A companion marked "RIGHT NOW: idle" is not waiting for orders: unless ${user} asks it to stay, wait or come${onlyNamed ? " (and only if it is one of the companions spoken to)" : ""}, it may answer AND start its own next thing (command + steps) - friends keep busy while they chat. Whoever says it is doing or about to do something ("heading to my hut", "smelting my iron") puts that command in the same answer; never announce work you are not starting.`,
      speak]),
      ...(opts.held?.length ? [heldText(user, opts.held, opts.held.length ? playerText.split(" / ").pop() : playerText)] : []),
      ...(opts.before && Object.keys(opts.before.all || {}).length ? [
        `Just before this, ${user} said "${opts.before.key}". These are drafts for that turn, possibly never delivered. Avoid repeating them. Only the transcript confirms who spoke:`,
        ...Object.entries(opts.before.all).filter(([, a]) => a && (a.message || a.command)).map(([k, a]) => `    ${byNameLabel(group, k)}: ${a.message ? `"${String(a.message).replace(/\[bl:[a-z_]+\]/gi, "").trim()}"` : "(silent)"}${a.command ? ` [command: ${a.command}]` : ""}`),
      ] : []),
    ].join("\n");
    const ctx = callFor.getStore();
    const originalLife=this.store.life();
    const projectState=new Map(group.map(c=>{const k=c.name.toLowerCase(); return [k,JSON.stringify(originalLife.projects[k])];}));
    let shown;
    const ask=()=>{
      shown=this.store.goals().filter(g=>!g.done);
      return this.call(this.prepare(messages, first, { fixed, extra, group: true, actors: group, query: playerText || undefined }), body);
    };
    const r = free ? await this.background(ask) : ctx?.talk ? await ask() : await callFor.run({ playerChat: true }, ask);
    if (!r || originalLife!==this.store.life()) return {};
    const guards = opts.guards;
    if (guards && !group.some((c) => guards.get(c.name.toLowerCase())?.(!playerText || free))) return {};
    const json = extractJson(r.text);
    if (!free && json?.facts) this.engine.applyFacts?.(factChange(json.facts));   // v0.100.0
    const g = json?.goals && typeof json.goals === "object" ? json.goals : null;
    if (g) {
      const reached = this.engine.applyGoals(goalChange(g), { openOnly: true,shown });
      // v0.94.7: ticked off without a word -> someone says something about it a little later
      if (reached?.length && !Object.values(json.responses || {}).some((v) => String(v?.message || "").replace(/\[bl:[a-z_]+\]/gi, "").trim())) this.moments?.goalReached(reached);
    }
    const out = {};
    const byName = new Map(group.map((c) => [c.name.toLowerCase(), c]));
    // Some providers return one valid answer instead of the requested group envelope.
    const responses = json?.responses || (free && json && (typeof json.command === "string" || typeof json.message === "string") ? { [first.name]: json } : {});
    for (const [k, v] of Object.entries(responses)) {
      if (!byName.has(k.trim().toLowerCase()) || guards?.get(k.trim().toLowerCase())?.(free) === false) continue;
      if (v && typeof v === "object") { out[k.trim().toLowerCase()] = tidy(v); const c = byName.get(k.trim().toLowerCase()); this.adoptVibe(c ? c.name : k.trim(), v); }
    }
    if (!free && playerText && opts.owner !== false)
      coordinate(this,json?.team,playerText,group,out,guards,epoch);
    // The rules above are also enforced here, so one sloppy reply cannot send everybody off again.
    // A missing bystander must not fall through to a second, unrestricted single-character request.
    if (strict || (aimedElsewhere && talk.direct.size)) {
      for (const c of group) if (!talk.ids.has(c.id)) out[c.name.toLowerCase()] ||= { command: "", message: "" };
    }
    let speaking = 0;
    const order = [...named.map((c) => c.name.toLowerCase()), ...Object.keys(out)].filter((k, i, a) => out[k] && a.indexOf(k) === i);
    for (const k of order) {
      let a = out[k]; const c = byName.get(k);
      if ((strict && !(c && talk.ids.has(c.id))) || (aimedElsewhere && talk.direct.size)) {
        const promise = ANNOUNCE_RE.test(a.message || "") || saysComing(a.message);
        a = out[k] = { command: "", message: promise ? "" : a.message, speechOnly: true };
      }
      if (free && (opts.busyNow?.includes(c.name) || !this.isFree(c))) this.keepBusy(c.name, a);
      if (!a.message) continue;
      const allowed = cap > 0 ? speaking < cap : speaking < 1 && Boolean(a.command);
      if (allowed) speaking++; else a.message = "";
    }
    // v0.33: the order the model wrote the lines in = the order they are meant to be said (a later one may react to an earlier one)
    Object.defineProperty(out, "__order", { value: Object.keys(out).filter((k) => spoke(out[k])), enumerable: false, writable: true });
    for (const [key,value] of Object.entries(out)) {
      if (projectState.get(key)!==JSON.stringify(originalLife.projects[key])) delete value.project;
    }
    // Projects, places and pranks are kept right away (a companion's turn may never be asked for by the mod).
    if (!free) for (const k of Object.keys(out)) if (!/^(later|decline|counter)$/.test(out[k].decision)) {
      if (travelWords(playerText)) clearPersonalPlans(out[k]);
      this.adoptLife(k, out[k]);
    }
    this.spread(out, group);
    if (Object.keys(out).length) this.stats.grouped++;
    Object.defineProperty(out, "__usage", { value: r.usage, enumerable: false, writable: true });
    return out;
  }
}
