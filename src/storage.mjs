// v0.31: the base's storage. The game script reads every chest inside (and a little around) a protected place when
// its chunks are loaded; the hub keeps what it saw per world (also after the chunks unload), sorts each chest into a
// kind (ore chest, junk chest ...), lets the player name it, and tells the companions in one line which chest holds
// what, so they put things away in the right one and know where to take them from.

const KINDS = [
  ["ores", "광물", /(?:_ore|^raw_[a-z_]+|_ingot|_nugget|^diamond|^emerald|^coal|^charcoal|^redstone|^lapis_lazuli|^quartz|^amethyst_shard|^netherite_[a-z]+|^ancient_debris|^(?:iron|gold|copper|diamond|emerald|coal|redstone|lapis|netherite|raw_iron|raw_gold|raw_copper)_block|^flint)$/],
  ["blocks", "블록", /^(?:cobblestone|cobbled_deepslate|deepslate|stone|smooth_stone|stone_bricks|mossy_cobblestone|dirt|coarse_dirt|rooted_dirt|grass_block|podzol|mud|gravel|sand|red_sand|sandstone|red_sandstone|clay|clay_ball|tuff|calcite|andesite|diorite|granite|polished_[a-z_]+|netherrack|blackstone|basalt|smooth_basalt|end_stone|dripstone_block|pointed_dripstone|terracotta|[a-z_]+_terracotta|snow_block|ice|packed_ice|glass|[a-z_]+_glass|bricks|brick|obsidian)$/],
  ["wood", "나무", /(?:_log|_wood|_stem|_hyphae|_planks|_sapling|^stick|^bamboo|_leaves|^mangrove_roots)$/],
  ["food", "음식", /^(?:cooked_[a-z_]+|bread|apple|golden_apple|carrot|golden_carrot|potato|baked_potato|beetroot|beef|porkchop|chicken|mutton|rabbit|cod|salmon|tropical_fish|melon_slice|sweet_berries|glow_berries|cookie|pumpkin_pie|cake|[a-z_]+_stew|beetroot_soup|honey_bottle|dried_kelp)$/],
  ["farm", "농사", /(?:_seeds|^wheat|^hay_block|^sugar_cane|^sugar|^bone_meal|^pumpkin|^melon|^cactus|^kelp|^egg|^cocoa_beans|^nether_wart|^[a-z_]+_mushroom|^moss_block|^[a-z_]+_flower|^dandelion|^poppy|^lily_pad)$/],
  ["mob", "몹 전리품", /^(?:rotten_flesh|bone|string|gunpowder|spider_eye|fermented_spider_eye|ender_pearl|leather|rabbit_hide|feather|slime_ball|blaze_rod|blaze_powder|ghast_tear|magma_cream|phantom_membrane|ink_sac|glow_ink_sac|prismarine_shard|prismarine_crystals|nautilus_shell|shulker_shell|wool|[a-z_]+_wool)$/],
  ["gear", "장비", /(?:_pickaxe|_axe|_shovel|_hoe|_sword|_helmet|_chestplate|_leggings|_boots|^bow|^crossbow|^arrow|^spectral_arrow|^tipped_arrow|^shield|^trident|^fishing_rod|_fishing_rod$|^shears|^flint_and_steel|^bucket|_bucket|^enchanted_book|^saddle|^elytra|^totem_of_undying|^torch|^lantern|^compass|^clock|^spyglass)$/],
];
const UNSTACKABLE = /(?:_pickaxe|_axe|_shovel|_hoe|_sword|_helmet|_chestplate|_leggings|_boots|^bow|^crossbow|^shield|^trident|^fishing_rod|_fishing_rod$|^shears|^flint_and_steel|_bucket|^enchanted_book|^saddle|^elytra|^totem_of_undying|^cake|[a-z_]+_stew|^beetroot_soup)$/;
const SIXTEEN = /^(?:ender_pearl|egg|snowball|bucket|honey_bottle|sign|[a-z_]+_sign|[a-z_]+_banner)$/;

export const KIND_LABEL = Object.fromEntries([...KINDS.map(([k, ko]) => [k, ko]), ["misc", "기타"], ["empty", "비어 있음"]]);

/** The kind one item belongs to. */
export function kindOf(item) {
  const id = String(item || "").toLowerCase().replace(/^minecraft:/, "");
  for (const [k, , re] of KINDS) if (re.test(id)) return k;
  return "misc";
}
/** How much room an item count takes, in stacks (a sword fills a slot, 64 stone fill a slot). */
const slots = (id, n) => (UNSTACKABLE.test(id) ? n : SIXTEEN.test(id) ? n / 16 : n / 64);

/**
 * What a chest is for, from what is in it: { kind, share, second } (kind "empty" for nothing in it, "mixed" when no kind
 * fills 60 % of the used room).
 */
export function classify(items) {
  const room = {};
  let all = 0;
  for (const [k, n] of Object.entries(items || {})) {
    const id = String(k).replace(/^minecraft:/, "");
    const w = slots(id, Number(n) || 0);
    const kind = kindOf(id);
    room[kind] = (room[kind] || 0) + w;
    all += w;
  }
  if (!all) return { kind: "empty", share: 0, second: "" };
  const order = Object.entries(room).sort((a, b) => b[1] - a[1]);
  const share = order[0][1] / all;
  return share >= 0.6 ? { kind: order[0][0], share, second: order[1]?.[0] || "" } : { kind: "mixed", share, second: order.slice(0, 2).map((x) => x[0]).join("+") };
}

/** A label for people: the name the player gave, else "광물 창고" / "섞임 (광물 · 나무)" / "빈 상자". */
export function chestTitle(c) {
  if (c.label) return c.label;
  if (c.sign) return c.sign;   // v0.36.6: the sign on the chest
  const k = c.auto?.kind || classify(c.items).kind;
  if (k === "empty") return "빈 상자";
  if (k === "mixed") return `섞임 (${String(c.auto?.second || "").split("+").map((x) => KIND_LABEL[x] || x).join(" · ")})`;
  return `${KIND_LABEL[k] || k} 창고`;
}

const keyOf = (c) => `${c.dim || ""}|${c.x},${c.y},${c.z}`;

/**
 * Merge a look-over from the game into the remembered chests (in place). Halves of a double chest (two chest block
 * entities side by side) are kept as one chest. Chests in the scanned area that were not seen again are dropped.
 * `scan` = { at, chests: [{ x, y, z, dim, items, free, size, id }] }. Returns { added, changed, removed }.
 */
export function mergeScan(mem, scan, zones = []) {
  const out = { added: 0, changed: 0, removed: 0 };
  if (!scan || !Array.isArray(scan.chests)) return out;
  // New relays report the actual other half. Only old scans need the proximity fallback.
  const list = scan.chests.map((c) => ({ ...c, items: { ...(c.items || {}) } }));
  const used = new Set();
  const joined = [];
  for (let i = 0; i < list.length; i++) {
    if (used.has(i)) continue;
    const a = list[i];
    for (let j = i + 1; j < list.length; j++) {
      const b = list[j];
      if (used.has(j) || a.y !== b.y || a.dim !== b.dim || a.id !== b.id || !/chest/.test(a.id || "chest")) continue;
      if (Math.abs(a.x - b.x) + Math.abs(a.z - b.z) !== 1) continue;
      if ((a.mate!==undefined && a.mate!==[b.x,b.y,b.z].join(",")) ||
          (b.mate!==undefined && b.mate!==[a.x,a.y,a.z].join(","))) continue;
      for (const [k, n] of Object.entries(b.items)) a.items[k] = (a.items[k] || 0) + n;
      if (!a.sign && b.sign) a.sign = b.sign;   // v0.58.0: the sign may hang on either half
      a.free = (a.free || 0) + (b.free || 0); a.size = (a.size || 0) + (b.size || 0); a.double = true;
      if (b.x < a.x || b.z < a.z) { a.x = Math.min(a.x, b.x); a.z = Math.min(a.z, b.z); }
      used.add(j);
      break;
    }
    joined.push(a);
  }
  const seen = new Set();
  for (const c of joined) {
    const k = keyOf(c);
    seen.add(k);
    const old = mem[k];
    const auto = classify(c.items);
    const row = { x: c.x, y: c.y, z: c.z, dim: c.dim || "", items: c.items, free: Number(c.free) || 0, size: Number(c.size) || 0, double: Boolean(c.double), at: scan.at || Date.now(), auto, label: old?.label || "", sign: String(c.sign || "").slice(0, 40), block: c.id || "chest", ...(old?.owner ? { owner: old.owner } : {}) };
    if (!old) out.added++;
    else if (JSON.stringify(old.items) !== JSON.stringify(row.items)) out.changed++;
    mem[k] = row;
  }
  // chests that should have been seen (inside a scanned zone, same dimension) but were not: gone.
  // v0.36.4: only zones the game really looked at (scan.zones). 11-28 18:32 the player went to the nether, the scan
  // there found nothing and all 4 base chests (with the player's labels) were dropped as "gone".
  if (Array.isArray(scan.zones)) zones = scan.zones;
  else if (!scan.chests.length) zones = [];
  for (const [k, c] of Object.entries(mem)) {
    if (seen.has(k)) continue;
    // v0.58.0: zones say how far they were read (sr); older scripts read r + 6
    const inZone = zones.some((z) => { const R = Number(z.sr) || (z.r || 10) + 6; return (!z.dim || !c.dim || z.dim === c.dim) && Math.abs(c.x - z.x) <= R && Math.abs(c.z - z.z) <= R && Math.abs(c.y - z.y) <= R; });
    const scannedDim = scan.dim || (scan.chests.length ? scan.chests[0].dim : c.dim);
    if (inZone && (!scannedDim || scannedDim === c.dim)) { delete mem[k]; out.removed++; }
  }
  return out;
}

/** The remembered chests as a list, nearest to `near` first. */
export function chestList(mem, near = null) {
  const list = Object.entries(mem || {}).map(([key, c]) => ({ key, ...c }));
  if (near) list.sort((a, b) => Math.hypot(a.x - near.x, a.z - near.z) - Math.hypot(b.x - near.x, b.z - near.z));
  return list;
}
const top = (items, n) => Object.entries(items || {}).sort((a, b) => b[1] - a[1]).slice(0, n);
const age = (at) => {
  const m = Math.round((Date.now() - (at || 0)) / 60_000);
  return m < 2 ? "" : m < 90 ? `, seen ${m} min ago` : `, seen ${Math.round(m / 60)} h ago`;
};

/** One prompt line for the companions (or ""): which chest at the base holds what. */
export function chestPromptLine(mem, near = null, max = 8) {
  const list = chestList(mem, near).slice(0, max);
  if (!list.length) return "";
  const rows = list.map((c) => {
    const kinds = Object.keys(c.items || {}).length;
    const what = top(c.items, 5).map(([k, n]) => `${k} ${n}`).join(", ");
    const name = c.label || c.sign ? `"${c.label || c.sign}"` : c.auto?.kind === "mixed" ? `mixed (${c.auto.second})` : `${c.auto?.kind || "?"} chest`;
    const tag = c.owner ? ` [${c.owner}'s own]` : isFreeChest(c) ? " [free: take anything]" : "";
    return `(${c.x} ${c.y} ${c.z}) ${name}${tag}: ${what || "empty"}${kinds > 5 ? ` (+${kinds - 5} more kinds)` : ""}; ${c.free} free slots${age(c.at)}`;
  });
  return `- Chests at the base (the hub remembers what is in them): ${rows.join(" | ")}. Use store <item> <n> for automatic routing. Use deposit_to_storage <x> <y> <z> <item> <n> only when the player explicitly chooses a chest.`;
}
/** v0.36.4: the player's junk / shared chest (by its name): anyone may take from it without asking. */
export function isFreeChest(c) {
  return !c.owner && /쓰레기|잡동사니|버릴|버리는|공용|아무나|자유|junk|trash|garbage|free|share|common|public/i.test(`${c.label || ""} ${c.sign || ""}`);
}
/** Ordinary base stock is available for actual jobs without asking. */
export function chestRuleLine(mem) {
  if (!Object.keys(mem || {}).length) return "";
  return "- Chest rules: take the amount you need for current work from ordinary base chests, including unsigned chests, without asking. Use take <item> <n>. Leave private, protected and other companions' chests alone. Never take goods to sell. Use the miscellaneous chest for items without a category.";
}

/** Lines for the game chat ("!창고"). */
export function chestChatLines(mem, near = null, max = 8) {
  const list = chestList(mem, near);
  if (!list.length) return ["기지에서 본 상자가 아직 없어요 (기지로 표시하고 🛡를 켠 장소 근처에 있을 때 상자를 읽어요)"];
  const lines = list.slice(0, max).map((c) => `${chestTitle(c)} (${c.x}, ${c.y}, ${c.z}): ${top(c.items, 4).map(([k, n]) => `${k} ${n}`).join(", ") || "비어 있음"}${Object.keys(c.items || {}).length > 4 ? " …" : ""} · 빈칸 ${c.free}`);
  if (list.length > max) lines.push(`… 상자 ${list.length - max}개 더 (허브 '채굴 · 제작 · 건축' → '기지 창고')`);
  return lines;
}

/**
 * v0.43: sorting by kind. The patterns of the kinds for the game script (op "sort" carries them, so there is one list:
 * the game script turns each source back into a RegExp; nothing outside these goes to "misc").
 */
export const KIND_PATTERNS = KINDS.map(([k, , re]) => [k, re.source]);
/** v0.43: the kind a chest's name means ("광물", "블럭", "잡동사니", "food" …), or "" when it names none. */
export function kindFromName(text) {
  const t = String(text || "").toLowerCase().replace(/\s+/g, "");
  if (!t) return "";
  const rows = [
    ["misc", /잡동사니|잡템|잡것|기타|그외|쓰레기|버릴|버리는|misc|junk|trash|garbage|other|etc|random/],
    ["ores", /광질|채굴|광물|광석|광산|원석|금속|철|구리|mining|raw|iron|copper|주괴|보석|ores?|mineral|ingot|gem/],
    ["gear", /장비|도구|무기|갑옷|방어구|gear|tools?|weapons?|armou?r/],
    ["wood", /나무|목재|원목|판자|wood|logs?|plank/],
    ["food", /음식|식량|먹을|요리|food|meals?|eat/],
    ["farm", /농사|농작|작물|씨앗|farm|crops?|seeds?/],
    ["mob", /몹|전리품|드랍|드롭|mobs?|loot|drops/],
    ["blocks", /블럭|블록|건축|건자재|돌|흙|blocks?|stones?|dirt|building/],
  ];
  for (const [k, re] of rows) if (re.test(t)) return k;
  return "";
}
/**
 * v0.43: what the game script needs to sort the base's chests by kind: the kinds' patterns and the chests the player
 * named - a name that means a kind keeps that kind, any other name (e.g. "포션", "스티브 꺼", "공용") keeps the chest as it is.
 */
export function sortPins(mem, signs = false) {
  const pins = [];
  for (const c of Object.values(mem || {})) {
    if (c.owner) continue;
    // v0.58.0: with chest signs on, the game reads each sign itself at sort time (any group the player made up);
    // a name typed in the hub goes along as "#name" and is read the same way
    if (signs) { if (c.label) pins.push([c.x, c.y, c.z, "#" + String(c.label).slice(0, 40)]); continue; }
    const name = c.label || c.sign || "";
    if (!name) continue;
    pins.push([c.x, c.y, c.z, kindFromName(name) || "keep"]);
  }
  return pins;
}

// an id whose path holds one of these words (any mod: "aquaculture:perch", "raw_cod_roe" …) / exactly one of these
const IDB = (body) => `(?:[a-z0-9_.-]+:)?(?:[a-z0-9_]*_)?(?:${body})(?:_[a-z0-9_]*)?$`;
const ID = (body) => `^${IDB(body)}`;
const IDX = (body) => `^(?:[a-z0-9_.-]+:)?(?:${body})$`;
const FISH = "cod|salmon|tropical_fish|pufferfish|fish|herring|perch|minnow|bluegill|gourami|carp|trout|bass|tuna|pike|catfish|eel|piranha|koi|guppy|sardine|anchovy|mackerel|snapper|grouper|halibut|sturgeon|walleye|tilapia|arapaima|arowana|tambaqui|boulti|capitaine|synodontis|bonefish|sunfish|hatchetfish|eyelash|gar|lamprey|squid|jellyfish|jelly|shrimp|prawn|crab|lobster|clam|mussel|oyster|scallop|urchin|blobfish|goldfish|mudfish|lionfish|swordfish|marlin|shark|ray|seahorse|cuttlefish|octopus|krill|roe|crayfish|loach|smelt|whitefish|darter|stonefish|angler|glowdine|soulsucker";
const FRUIT = "apple|berries|berry|grapes?|orange|banana|mango|lemon|lime|cherry|cherries|peach|pear|plum|coconut|pineapple|kiwi|fig|avocado|passion_fruit|strawberr(?:y|ies)|blueberr(?:y|ies)|melon_slice|melon|pomegranate|persimmon|apricot|dragonfruit|lychee|starfruit|papaya|guava|date|olive|cranberr(?:y|ies)|raspberr(?:y|ies)|blackberr(?:y|ies)|gooseberr(?:y|ies)|elderberr(?:y|ies)|chorus_fruit|fruit";
const VEG = "carrot|potato|beetroot|tomato|onion|cabbage|lettuce|corn|pepper|chili|cucumber|eggplant|garlic|ginger|leek|pumpkin|zucchini|squash|radish|turnip|spinach|broccoli|cauliflower|celery|pea|peas|bean|beans|soybean|rice|wheat|oat|barley|rye|sweet_potato|yam|asparagus|artichoke|kale|okra|vegetable";
const FLOWER = "flower|tulip|orchid|daisy|poppy|dandelion|allium|bluet|cornflower|lily_of_the_valley|lilac|peony|rose|rose_bush|sunflower|lavender|delphinium|hyacinth|iris|lotus|marigold|carnation|bellflower|aster|blossom|snapdragon|foxglove|hibiscus|bluebell|torchflower|pitcher_plant|wither_rose";
export const LABEL_RULES = [
  // the player's own: never sorted
  ["keep", "^(?:개인|개인용|내꺼|내거|내것|전용|보호|금지|잠금|private|protected|personal|mine|keep|보관용)$|[가-힣]+(?:꺼|거야|의것|전용)$|'s$", "", "", 0],
  ["misc", "^(?:잡동사니|잡템|잡것|기타|그외|그\s*외|나머지|아무거나|쓰레기|버릴것|버릴|misc|junk|trash|garbage|etc|other|others|rest)$", "", "", 99],
  // metals / gems: the most specific
  ["iron", "^(?:철|철광|아이언|iron)$", IDX("(?:deepslate_)?iron_ore|iron_ingot|iron_nugget|iron_block|raw_iron|raw_iron_block"), "forge:ingots/iron|forge:ores/iron|forge:raw_materials/iron|forge:nuggets/iron", 2],
  ["gold", "^(?:금|황금|골드|gold)$", IDX("(?:deepslate_)?(?:gold_ingot|gold_nugget|gold_ore|gold_block|raw_gold|raw_gold_block|nether_gold_ore)"), "forge:ingots/gold|forge:ores/gold|forge:raw_materials/gold|forge:nuggets/gold", 2],
  ["copper", "^(?:구리|동|카퍼|copper)$", IDX("(?:deepslate_)?(?:copper_ingot|copper_ore|copper_block|raw_copper|raw_copper_block|copper_nugget)"), "forge:ingots/copper|forge:ores/copper|forge:raw_materials/copper", 2],
  ["coal", "^(?:석탄|숯|목탄|coal|charcoal)$", IDX("(?:deepslate_)?(?:coal|charcoal|coal_ore|coal_block)"), "minecraft:coals", 2],
  ["diamond", "^(?:다이아|다이아몬드|다야|diamond|diamonds)$", IDX("(?:deepslate_)?(?:diamond|diamond_ore|diamond_block)"), "", 2],
  ["emerald", "^(?:에메랄드|emerald|emeralds)$", IDX("(?:deepslate_)?(?:emerald|emerald_ore|emerald_block)"), "", 2],
  ["redstone", "^(?:레드스톤|레드스톤가루|redstone)$", IDX("(?:deepslate_)?(?:redstone|redstone_ore|redstone_block)"), "", 2],
  ["lapis", "^(?:청금석|라피스|lapis)$", IDX("(?:deepslate_)?(?:lapis_lazuli|lapis_ore|lapis_block)"), "", 2],
  ["quartz", "^(?:석영|쿼츠|quartz)$", IDX("(?:deepslate_)?(?:quartz|nether_quartz_ore)"), "", 2],
  ["netherite", "^(?:네더라이트|고대잔해|netherite|debris)$", IDX("netherite_[a-z_]+|ancient_debris"), "", 2],
  ["amethyst", "^(?:자수정|아메시스트|amethyst)$", IDX("amethyst_shard|amethyst_block|amethyst_cluster"), "", 2],
  ["coin", "^(?:코인|동전|돈|화폐|coins?|money|spurs?|cogs?)$", IDX("[a-z_]*(?:coin|spur|bevel|sprocket|cog|crown)"), "", 2],
  ["enchanted", "^(?:마법부여책|마법책|인챈트|인챈트북|enchanted|enchants?)$", IDX("enchanted_book"), "", 2],
  ["disc", "^(?:음반|레코드|디스크|discs?|records?|music)$", IDX("music_disc_[a-z0-9_]+"), "", 2],
  // food and farming, finer groups
  ["fish", "^(?:물고기|생선|어류|해산물|수산물|낚시|fish|fishes|seafood|fishing)$", `^(?!.*cooked)(?!.*fishing_rod)(?!.*bucket)${IDB(FISH)}`, "minecraft:fishes|forge:raw_fishes|forge:fishes", 3],
  ["fruit", "^(?:과일|열매|베리|과실|fruits?|berr(?:y|ies))$", `^(?!.*(?:sapling|seed|leaves|_log|_wood|_planks|pie|jam|juice))(?:${IDB(FRUIT)}|pamhc2trees:[a-z_]+item$)`, "forge:fruits", 3],
  ["veg", "^(?:채소|야채|vegetables?|veggies?|greens)$", `^(?!.*(?:seed|soup|stew|pie|juice|sapling))${IDB(VEG)}`, "forge:vegetables", 3],
  ["seed", "^(?:씨앗|씨|종자|seeds?)$", "(?:^|:)[a-z0-9_]*seeds?$|_seeds?_[a-z_]+$|^(?:[a-z0-9_]+:)?(?:cocoa_beans|nether_wart|bean_seeds?)$", "forge:seeds", 3],
  ["sapling", "^(?:묘목|사플링|나무묘목|saplings?|sprouts?)$", "(?:^|:)[a-z0-9_]*(?:sapling|propagule)$", "minecraft:saplings", 3],
  ["flower", "^(?:꽃|꽃들|화초|flowers?)$", `^(?!.*(?:pot|banner|seed))${IDB(FLOWER)}`, "minecraft:flowers|minecraft:small_flowers|minecraft:tall_flowers", 3],
  ["mushroom", "^(?:버섯|mushrooms?|fungi|fungus)$", "(?:^|:)[a-z0-9_]*(?:mushroom|fungus)(?:_[a-z_]+)?$", "forge:mushrooms", 3],
  ["meat", "^(?:고기|육류|날고기|meat|meats)$", "^(?:[a-z0-9_]+:)?(?:cooked_)?(?:beef|porkchop|mutton|chicken|rabbit|venison|bacon|ham|steak)$|(?:^|:)[a-z0-9_]*(?:raw_|cooked_)?(?:beef|pork|mutton|chicken|venison|meat)(?:_[a-z_]+)?$", "forge:raw_meats|forge:cooked_meats", 3],
  ["egg", "^(?:달걀|계란|알|eggs?)$", "(?:^|:)[a-z0-9_]*egg$", "forge:eggs", 3],
  ["milk", "^(?:우유|유제품|치즈|dairy|milk|cheese)$", "(?:^|:)[a-z0-9_]*(?:milk|cheese|butter|cream)(?:_[a-z_]+)?$", "", 3],
  ["crop", "^(?:작물|농작물|수확물|곡물|crops?|harvest|grains?)$", `^(?!.*(?:seed|sapling|soup|stew|pie|juice))(?:${IDB(VEG)}|${IDB(FRUIT)}|pamhc2trees:[a-z_]+item$|(?:[a-z0-9_.-]+:)?(?:sugar_cane|cocoa_beans|nether_wart|wheat|hay_block|bamboo|cactus)$)`, "forge:crops", 4],
  ["dye", "^(?:염료|물감|dyes?|colou?rs?)$", "(?:^|:)[a-z0-9_]*_dye$", "forge:dyes", 3],
  ["potion", "^(?:포션|물약|약|양조|potions?|brews?)$", "(?:^|:)(?:[a-z0-9_]*potion|glass_bottle|dragon_breath|experience_bottle|honey_bottle)$", "", 3],
  ["book", "^(?:책|책들|도서|books?)$", "(?:^|:)(?:book|enchanted_book|writable_book|written_book|knowledge_book|[a-z0-9_]*_book)$", "", 3],
  ["wool", "^(?:양털|울|털|wool)$", "(?:^|:)[a-z0-9_]*_wool$|^(?:[a-z0-9_]+:)?(?:wool|string)$", "minecraft:wool", 3],
  ["glass", "^(?:유리|창문|glass)$", "(?:^|:)(?:[a-z0-9_]*_)?glass(?:_pane)?$", "forge:glass", 3],
  // building blocks / wood
  ["log", "^(?:원목|통나무|logs?)$", "(?:^|:)(?!stripped_)[a-z0-9_]*_(?:log|wood|stem|hyphae)$", "minecraft:logs", 3],
  ["plank", "^(?:판자|나무판자|목판|planks?)$", "(?:^|:)[a-z0-9_]*_planks$", "minecraft:planks", 3],
  ["stone", "^(?:돌|석재|암석|조약돌|stones?|cobble|cobblestone|rocks?)$", "^(?:[a-z0-9_]+:)?(?:cobblestone|cobbled_deepslate|stone|smooth_stone|deepslate|andesite|diorite|granite|tuff|calcite|blackstone|basalt|smooth_basalt|dripstone_block|mossy_cobblestone|[a-z0-9_]*stone_bricks)$", "forge:stone|forge:cobblestone", 4],
  ["dirt", "^(?:흙|토양|dirt|soil)$", "^(?:[a-z0-9_]+:)?(?:dirt|coarse_dirt|rooted_dirt|grass_block|podzol|mycelium|mud|muddy_mangrove_roots|farmland|clay|clay_ball)$", "", 4],
  ["sand", "^(?:모래|자갈|sand|gravel)$", "^(?:[a-z0-9_]+:)?(?:sand|red_sand|gravel|sandstone|red_sandstone|suspicious_sand|suspicious_gravel|flint)$", "forge:sand|forge:gravel", 4],
  ["nether", "^(?:네더|지옥|nether)$", "^(?:[a-z0-9_]+:)?(?:netherrack|soul_sand|soul_soil|nether_brick|nether_bricks|magma_block|glowstone|glowstone_dust|crimson_[a-z_]+|warped_[a-z_]+|blaze_rod|blaze_powder|ghast_tear|magma_cream|nether_wart|quartz|shroomlight|basalt|blackstone)$", "", 4],
  ["end", "^(?:엔드|end)$", "^(?:[a-z0-9_]+:)?(?:end_stone|end_stone_bricks|purpur_[a-z_]+|chorus_[a-z_]+|shulker_shell|ender_pearl|ender_eye|dragon_breath|elytra)$", "", 4],
  // gear
  ["tool", "^(?:도구|공구|연장|tools?)$", "(?:^|:)[a-z0-9_]*(?:_pickaxe|_axe|_shovel|_hoe|shears|fishing_rod|flint_and_steel|watering_can|brush|_hammer|_sickle|_scythe|_paxel|_excavator)$", "forge:tools", 4],
  ["weapon", "^(?:무기|칼|검|활|weapons?|swords?)$", "(?:^|:)[a-z0-9_]*(?:_sword|bow|crossbow|trident|arrow|_dagger|_spear|_mace|_katana|_rapier|_greatsword|_halberd)$", "forge:tools/swords|minecraft:arrows", 4],
  ["armor", "^(?:갑옷|방어구|armou?rs?)$", "(?:^|:)[a-z0-9_]*(?:_helmet|_chestplate|_leggings|_boots|shield|_horse_armor|_cap|_tunic|_pants|_hat)$", "forge:armors", 4],
  // the broad kinds (as before: the hub's own kinds)
  ["mob", "^(?:몹|몬스터|전리품|드랍|드롭|몹템|mobs?|loot|drops?|monster)$", "^(?:[a-z0-9_]+:)?(?:rotten_flesh|bone|bone_meal|string|gunpowder|spider_eye|fermented_spider_eye|ender_pearl|leather|rabbit_hide|rabbit_foot|feather|slime_ball|blaze_rod|blaze_powder|ghast_tear|magma_cream|phantom_membrane|ink_sac|glow_ink_sac|prismarine_shard|prismarine_crystals|nautilus_shell|shulker_shell|[a-z_]*_skull|[a-z_]*_head)$", "", 5],
  ["wood", "^(?:나무|목재|wood|timber|lumber)$", "(?:^|:)[a-z0-9_]*(?:_log|_wood|_stem|_hyphae|_planks|_sapling|_leaves)$|^(?:[a-z0-9_]+:)?(?:stick|bamboo|bamboo_block|mangrove_roots)$", "minecraft:logs|minecraft:planks|minecraft:saplings", 5],
  ["farm", "^(?:농사|농업|농장|farm|farming)$", "(?:^|:)[a-z0-9_]*(?:_seeds|seed)$|^(?:[a-z0-9_]+:)?(?:wheat|hay_block|sugar_cane|sugar|bone_meal|pumpkin|melon|cactus|kelp|egg|cocoa_beans|nether_wart|carrot|potato|beetroot|melon_slice|[a-z_]*_mushroom|lily_pad)$", "forge:crops|forge:seeds", 6],
  ["gear", "^(?:장비|무장|gear|equipment|equip)$", "(?:^|:)[a-z0-9_]*(?:_pickaxe|_axe|_shovel|_hoe|_sword|_helmet|_chestplate|_leggings|_boots|bow|crossbow|arrow|shield|trident|fishing_rod|shears|flint_and_steel|bucket|enchanted_book|saddle|elytra|totem_of_undying|torch|lantern|compass|clock|spyglass)$", "forge:tools|forge:armors", 6],
  ["raw", "^(?:원석|미제련|raw)$", IDX("raw_[a-z_]+"), "forge:raw_materials", 3],
  ["ingot", "^(?:주괴|괴|ingots?)$", "(?:^|:)[a-z0-9_]+_ingot$", "forge:ingots", 3],
  ["nugget", "^(?:조각|너겟|nuggets?)$", "(?:^|:)[a-z0-9_]+_nugget$", "forge:nuggets", 3],
  ["ore_block", "^(?:광석|ores?)$", "(?:^|:)[a-z0-9_]+_ore$", "forge:ores", 3],
  ["gem", "^(?:보석|gems?)$", IDX("diamond|emerald|lapis_lazuli|quartz|amethyst_shard|[a-z_]+_gem"), "forge:gems", 3],
  ["ores", "^(?:광물|금속|minerals?|metals?)$", "(?:^|:)[a-z0-9_]*(?:_ore|_ingot|_nugget|_gem)$|^(?:[a-z0-9_]+:)?(?:raw_[a-z_]+|diamond|emerald|coal|charcoal|redstone|lapis_lazuli|quartz|amethyst_shard|netherite_[a-z]+|ancient_debris|flint|(?:iron|gold|copper|diamond|emerald|coal|redstone|lapis|netherite|raw_iron|raw_gold|raw_copper)_block)$", "forge:ores|forge:ingots|forge:gems|forge:raw_materials|forge:nuggets", 5],
  ["mining", "^(?:광질|광산|채굴|mining|mines)$", "(?:^|:)[a-z0-9_]*(?:_ore|_ingot|_nugget|_gem)$|^(?:[a-z0-9_]+:)?(?:raw_[a-z_]+|(?:[a-z_]+_)?geode|[a-z_]+_crystal|diamond|emerald|coal|charcoal|redstone|lapis_lazuli|quartz|amethyst_shard|netherite_[a-z]+|ancient_debris|flint|(?:iron|gold|copper|diamond|emerald|coal|redstone|lapis|netherite|raw_iron|raw_gold|raw_copper)_block)$", "forge:ores|forge:ingots|forge:gems|forge:raw_materials|forge:nuggets", 7],
  ["food", "^(?:음식|식량|식료품|먹을것|먹을거|요리|간식|food|foods|meals?|snacks?|cooking)$", "", "", 8, "edible"],
  ["blocks", "^(?:블록|블럭|건축|건축자재|건자재|자재|blocks?|building)$", "^(?:[a-z0-9_]+:)?(?:cobblestone|cobbled_deepslate|deepslate|stone|smooth_stone|stone_bricks|mossy_cobblestone|dirt|coarse_dirt|rooted_dirt|grass_block|podzol|mud|gravel|sand|red_sand|sandstone|red_sandstone|clay|tuff|calcite|andesite|diorite|granite|polished_[a-z_]+|netherrack|blackstone|basalt|end_stone|terracotta|[a-z_]+_terracotta|[a-z_]+_concrete|glass|[a-z_]+_glass|bricks|obsidian|[a-z_]+_slab|[a-z_]+_stairs|[a-z_]+_wall)$", "", 7],
];
/** The contents of kubejs/companion_hub_labels.json. */
export function labelsFile() {
  return {
    v: 1,
    rules: LABEL_RULES.map((r) => [r[0], r[1], r[2] || "", r[3] || "", String(r[4] ?? 5), r[5] || ""]),
    // words on a sign that name no group ("상자", "창고 2"), and endings taken off a word ("물고기류" -> 물고기)
    stop: "^(?:상자|창고|보관|보관함|박스|칸|쪽|번|함|통|용|것|거|모음|모음집|전부|모두|그리고|및|chests?|box(?:es)?|storage|stuff|things|items?|the|and|of|for|\d+)$",
    strip: "(?:류|들|용|상자|창고|칸|모음|광석|주괴|괴|가루)$",
  };
}
/** v0.43: one line about a finished sort by kind, for the session notes ("광물 1 · 블록 2 · 새 상자 1"). */
export function sortLayoutText(layout) {
  const by = {};
  for (const row of layout || []) { const k = row[3]; if (!k || k === "empty") continue; by[k] = (by[k] || 0) + 1; }
  return Object.entries(by).map(([k, n]) => `${KIND_LABEL[k] || k} ${n}`).join(" · ");
}
