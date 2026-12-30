// v0.26: item names, fuzzy matching and recipes.
// - The game script writes every registered item (id + the name shown in the game's language, Korean in this pack)
//   and the recipes to kubejs/companion_hub_items.json once after the world loads.
// - resolve(): a word from the model or the player ("iron_pick", "iron_ingots", "철곡갱이", "ㅊㄱㄱㅇ",
//   "item.create.andesite_alloy", "andesite_alloy") -> the registry id the mod understands.
// - prepFor(): what to do before "get <item>" so the craft does not fail (smelt the raw iron first, mine the ore).
// - mentions(): items named in a chat line, for a short hint in the prompt ("철 곡괭이" = iron_pickaxe, recipe).
// Without the exported file a built-in vanilla list + a small Korean dictionary is used (no English fuzzy fixes then:
// without the registry the hub cannot tell a typo from a real block it does not know).
import fs from "node:fs";
import path from "node:path";

export const ITEMS_NAME = "companion_hub_items.json";

// Names PlayerEngine's TaskCatalogue knows besides real ids (generic "log", "planks", "wooden_pick" ...), from the 1.4.0 jar.
const CATALOGUE = "stick fence trapdoor door slab stairs bed sign button planks boat wood leaves wool log dirt cobblestone cobbled_deepslate andesite granite diorite calcite tuff netherrack magma_block blackstone basalt soul_sand soul_soil glowstone_dust coal raw_iron raw_gold raw_copper diamond emerald redstone lapis_lazuli lapis amethyst_shard pointed_dripstone sand red_sand gravel clay_ball ancient_debris gilded_blackstone oak_sapling spruce_sapling birch_sapling jungle_sapling acacia_sapling dark_oak_sapling mangrove_propagule cherry_sapling sapling sandstone red_sandstone coarse_dirt amethyst_block dripstone_block flint obsidian egg bone gunpowder ender_pearl spider_eye leather feather rotten_flesh rabbit_foot rabbit_hide slime_ball wither_skeleton_skull ink_sac glow_ink_sac string sugar_cane brown_mushroom red_mushroom mushroom melon_slice pumpkin bell nether_wart crimson_fungus warped_fungus crimson_roots warped_roots weeping_vines twisting_vines nether_wart_block warped_wart_block shroomlight blaze_rod quartz cocoa_beans cobweb bamboo vine grass lily_pad tall_grass fern large_fern dead_bush glow_lichen flower allium azure_bluet blue_orchid cactus cornflower dandelion lilac lily_of_the_valley orange_tulip oxeye_daisy pink_tulip poppy peony red_tulip rose_bush sunflower white_tulip wheat carrot potato poisonous_potato beetroot wheat_seeds beetroot_seeds netherite_upgrade_smithing_template netherite_upgrade stripped_logs stone deepslate smooth_stone smooth_quartz quartz_block smooth_basalt glass iron_ingot copper_ingot charcoal brick nether_brick green_dye gold_ingot iron_block gold_block copper_block raw_iron_block raw_gold_block raw_copper_block diamond_block redstone_block coal_block emerald_block lapis_block slime_block melon glowstone clay netherite_scrap netherite_ingot gold_nugget glistering_melon_slice sugar bone_meal melon_seeds bamboo_planks bamboo_block hay_block polished_andesite polished_diorite polished_granite polished_blackstone polished_blackstone_bricks polished_basalt polished_deepslate deepslate_bricks deepslate_tiles cut_copper cut_sandstone cut_red_sandstone quartz_bricks quartz_pillar stone_bricks mossy_stone_bricks mossy_cobblestone nether_bricks red_nether_bricks cracked_stone_bricks cracked_nether_bricks cracked_polished_blackstone_bricks cracked_deepslate_bricks cracked_deepslate_tiles smooth_sandstone smooth_red_sandstone nether_brick_fence brush paper book writable_book book_and_quill bowl blaze_powder ender_eye eye_of_ender fermented_spider_eye fire_charge flower_banner_pattern magma_cream cobblestone_slab cobblestone_stairs cobblestone_wall stone_slab stone_stairs smooth_stone_slab stone_brick_slab stone_brick_stairs stone_brick_wall mossy_stone_brick_slab mossy_stone_brick_stairs mossy_stone_brick_wall mossy_cobblestone_slab mossy_cobblestone_stairs mossy_cobblestone_wall andesite_slab andesite_stairs andesite_wall granite_slab granite_stairs granite_wall diorite_slab diorite_stairs diorite_wall polished_andesite_slab polished_andesite_stairs polished_granite_slab polished_granite_stairs polished_diorite_slab polished_diorite_stairs sandstone_slab sandstone_stairs sandstone_wall cut_sandstone_slab smooth_sandstone_slab smooth_sandstone_stairs red_sandstone_slab red_sandstone_stairs red_sandstone_wall cut_red_sandstone_slab smooth_red_sandstone_slab smooth_red_sandstone_stairs nether_brick_slab nether_brick_stairs nether_brick_wall red_nether_brick_slab red_nether_brick_stairs red_nether_brick_wall quartz_slab quartz_stairs smooth_quartz_slab smooth_quartz_stairs blackstone_slab blackstone_stairs blackstone_wall polished_blackstone_slab polished_blackstone_stairs polished_blackstone_wall polished_blackstone_brick_slab polished_blackstone_brick_stairs polished_blackstone_brick_wall cut_copper_slab cut_copper_stairs cobbled_deepslate_slab cobbled_deepslate_stairs cobbled_deepslate_wall polished_deepslate_slab polished_deepslate_stairs polished_deepslate_wall deepslate_brick_slab deepslate_brick_stairs deepslate_brick_wall deepslate_tile_slab deepslate_tile_stairs deepslate_tile_wall chiseled_sandstone chiseled_red_sandstone chiseled_stone_bricks chiseled_nether_bricks chiseled_quartz_block chiseled_deepslate netherite_helmet diamond_helmet netherite_chestplate diamond_chestplate netherite_leggings diamond_leggings netherite_boots diamond_boots netherite_pickaxe diamond_pickaxe netherite_axe diamond_axe netherite_shovel diamond_shovel netherite_sword diamond_sword netherite_hoe diamond_hoe bow arrow bucket flint_and_steel shears iron_nugget compass shield clock water_bucket lava_bucket map fishing_rod carrot_on_a_stick warped_fungus_on_a_stick spyglass glass_bottle leather_horse_armor wooden_pick wooden_pickaxe stone_pick stone_pickaxe iron_pick iron_pickaxe gold_pick golden_pickaxe diamond_pick netherite_pick lead honeycomb honeycomb_block candle beehive crafting_table smithing_table grindstone wooden_pressure_plate pressure_plate wooden_button stone_pressure_plate stone_button polished_blackstone_pressure_plate polished_blackstone_button furnace dropper dispenser brewing_stand piston observer lever hanging_sign chest torch anvil cauldron minecart iron_door iron_bars blast_furnace iron_trapdoor armor_stand enchanting_table ender_chest decorated_pot flower_pot bricks brick_slab brick_stairs brick_wall ladder jukebox note_block redstone_lamp bookshelf loom glass_pane carved_pumpkin jack_o_lantern campfire soul_campfire soul_torch smoker lantern soul_lantern chain lodestone lightning_rod tinted_glass wooden_stairs wooden_slab wooden_door wooden_trapdoor wooden_fence wooden_fence_gate fence_gate chiseled_bookshelf barrel cartography_table composter fletching_table lectern heavy_weighted_pressure_plate light_weighted_pressure_plate daylight_detector tripwire_hook trapped_chest crossbow tnt sticky_piston redstone_torch repeater comparator rail powered_rail detector_rail activator_rail hopper painting item_frame glow_item_frame chest_minecart furnace_minecart hopper_minecart tnt_minecart minecart_with_chest minecart_with_furnace minecart_with_hopper minecart_with_tnt porkchop beef chicken mutton rabbit salmon cod milk apple baked_potato mushroom_stew suspicious_stew bread cookie pumpkin_pie cake golden_carrot golden_apple rabbit_stew cooked_rabbit beetroot_soup".split(" ");
const WOODS = ["oak", "spruce", "birch", "jungle", "acacia", "dark_oak", "mangrove", "cherry", "crimson", "warped"];
const COLORS = ["white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray", "light_gray", "cyan", "purple", "blue", "brown", "green", "red", "black"];
const ORE_METALS = ["coal", "iron", "copper", "gold", "redstone", "emerald", "lapis", "diamond"];
function builtinIds() {
  const s = new Set(CATALOGUE);
  for (const w of WOODS) for (const k of ["log", "planks", "stairs", "slab", "fence", "fence_gate", "door", "trapdoor", "sapling", "leaves", "boat", "sign", "hanging_sign", "button", "pressure_plate", "wood"]) s.add(`${w}_${k}`);
  for (const w of WOODS) s.add(`stripped_${w}_log`);
  for (const c of COLORS) for (const k of ["wool", "bed", "carpet", "concrete", "concrete_powder", "terracotta", "glazed_terracotta", "stained_glass", "stained_glass_pane", "dye", "banner", "candle", "shulker_box"]) s.add(`${c}_${k}`);
  for (const o of ORE_METALS) { s.add(`${o}_ore`); s.add(`deepslate_${o}_ore`); }
  s.add("nether_gold_ore"); s.add("nether_quartz_ore");
  for (const t of ["wooden", "stone", "iron", "golden", "diamond", "netherite"]) for (const k of ["pickaxe", "axe", "shovel", "hoe", "sword"]) s.add(`${t}_${k}`);
  for (const t of ["leather", "chainmail", "iron", "golden", "diamond", "netherite"]) for (const k of ["helmet", "chestplate", "leggings", "boots"]) s.add(`${t}_${k}`);
  for (const k of ["grass_block", "air", "water", "lava", "bedrock", "cooked_beef", "cooked_porkchop", "cooked_chicken", "cooked_mutton", "cooked_cod", "cooked_salmon", "milk_bucket", "iron_ore", "wheat_seeds", "pumpkin_seeds", "oak_log", "short_grass", "snow", "ice", "packed_ice", "moss_block", "mud", "terracotta"]) s.add(k);
  return s;
}
const BUILTIN = builtinIds();

/** Smelted result -> what goes in (also in modbrain for old callers). */
export const SMELT_IN = {
  iron_ingot: "raw_iron", gold_ingot: "raw_gold", copper_ingot: "raw_copper", cooked_beef: "beef", cooked_porkchop: "porkchop",
  cooked_chicken: "chicken", cooked_mutton: "mutton", cooked_rabbit: "rabbit", cooked_cod: "cod", cooked_salmon: "salmon",
  baked_potato: "potato", glass: "sand", smooth_stone: "stone", stone: "cobblestone", dried_kelp: "kelp", brick: "clay_ball", netherite_scrap: "ancient_debris", charcoal: "oak_log",
};
/** Things you get by mining an ore (raw item / drop -> the ore block, how many drops per block). */
export const ORE_FOR = {
  raw_iron: ["iron_ore", 1], raw_gold: ["gold_ore", 1], raw_copper: ["copper_ore", 3], diamond: ["diamond_ore", 1], coal: ["coal_ore", 1],
  redstone: ["redstone_ore", 4], lapis_lazuli: ["lapis_ore", 5], emerald: ["emerald_ore", 1], ancient_debris: ["ancient_debris", 1], quartz: ["nether_quartz_ore", 1],
};
// Vanilla tools / armor without the exported recipes: material and how many.
const TOOL_COST = { pickaxe: 3, axe: 3, sword: 2, shovel: 1, hoe: 2, helmet: 5, chestplate: 8, leggings: 7, boots: 4 };
const TOOL_MAT = { iron: "iron_ingot", golden: "gold_ingot", diamond: "diamond", stone: "cobblestone", wooden: "planks" };
const EXTRA_COST = { bucket: [["iron_ingot", 3]], shears: [["iron_ingot", 2]], compass: [["iron_ingot", 4], ["redstone", 1]], iron_bars: [["iron_ingot", 6]], iron_door: [["iron_ingot", 6]], clock: [["gold_ingot", 4], ["redstone", 1]], shield: [["iron_ingot", 1], ["planks", 6]], flint_and_steel: [["iron_ingot", 1], ["flint", 1]], anvil: [["iron_block", 3], ["iron_ingot", 4]], blast_furnace: [["iron_ingot", 5], ["furnace", 1], ["smooth_stone", 3]], hopper: [["iron_ingot", 5], ["chest", 1]], minecart: [["iron_ingot", 5]], rail: [["iron_ingot", 6], ["stick", 1]], iron_block: [["iron_ingot", 9]], gold_block: [["gold_ingot", 9]], lantern: [["iron_nugget", 8], ["torch", 1]] };

const SLIPS = [
  [/^wood_(pickaxe|axe|sword|shovel|hoe|door|stairs|slab|fence|fence_gate|trapdoor|button|pressure_plate)$/, "wooden_$1"],
  [/^gold_(pickaxe|axe|sword|shovel|hoe|helmet|chestplate|leggings|boots|apple|carrot)$/, "golden_$1"],
  [/^(wooden|stone|iron|golden|diamond|netherite)_pick$/, "$1_pickaxe"], [/^cobble$/, "cobblestone"], [/^(oak|spruce|birch)_wood_planks$/, "$1_planks"],
  [/^wood_planks?$/, "planks"], [/^wooden_planks?$/, "planks"], [/^logs?_of_(\w+)$/, "$1_log"], [/^(\w+)_ingots$/, "$1_ingot"], [/^raw_(iron|gold|copper)_ore$/, "$1_ore"],
  [/^iron_ores?$/, "iron_ore"], [/^craftingtable$|^crafting_bench$|^workbench$/, "crafting_table"],
];

/**
 * v0.27: which block runs a machine recipe type (the machine hand puts the inputs into its item slots). Other types are
 * matched by namespace + the start of the type name ("mekanism:enriching" -> mekanism:*enrich*).
 */
export const MACHINE_BLOCKS = {
  "create:mixing": ["create:basin"], "create:compacting": ["create:basin"], "create:pressing": ["create:depot"], "create:milling": ["create:millstone"],
  "create:crushing": ["create:crushing_wheel_controller"], "create:cutting": ["create:depot"], "create:deploying": ["create:depot"], "create:filling": ["create:depot"],
  "mekanism:enriching": ["mekanism:enrichment_chamber"], "mekanism:crushing": ["mekanism:crusher"], "mekanism:combining": ["mekanism:combiner"],
  "mekanism:purifying": ["mekanism:purification_chamber"], "mekanism:injecting": ["mekanism:chemical_injection_chamber"], "mekanism:sawing": ["mekanism:precision_sawmill"],
  "mekanism:metallurgic_infusing": ["mekanism:metallurgic_infuser"], "mekanism:compressing": ["mekanism:osmium_compressor"],
  "thermal:pulverizer": ["thermal:machine_pulverizer"], "thermal:smelter": ["thermal:machine_smelter"], "thermal:sawmill": ["thermal:machine_sawmill"], "thermal:press": ["thermal:machine_press"],
  "thermal:insolator": ["thermal:machine_insolator"], "thermal:centrifuge": ["thermal:machine_centrifuge"], "thermal:crucible": ["thermal:machine_crucible"], "thermal:furnace": ["thermal:machine_furnace"],
  "farmersdelight:cooking": ["farmersdelight:cooking_pot"],
};
export function machineMatch(type) {
  const [ns, path = ""] = String(type || "").toLowerCase().split(":");
  const stem = path.replace(/^machine_/, "").replace(/(ing|ion|er)$/, "").slice(0, 5);
  return { ids: MACHINE_BLOCKS[String(type || "").toLowerCase()] || [], ns: path ? ns : "", stem: stem.length >= 3 ? stem : "" };
}

// ---------- Korean helpers ----------
const CHO = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const JUNG = "ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ";
const JONG = ["", ..."ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ"];
const HANGUL_RE = /[가-힣ㄱ-ㆎ]/;
export const hasHangul = (s) => HANGUL_RE.test(String(s || ""));
/** "철곡" -> "ㅊㅓㄹㄱㅗㄱ": typos inside one syllable cost one letter instead of a whole syllable. */
export function jamo(s) {
  let out = "";
  for (const ch of String(s || "")) {
    const c = ch.codePointAt(0) - 0xac00;
    if (c >= 0 && c < 11172) out += CHO[Math.floor(c / 588)] + JUNG[Math.floor((c % 588) / 28)] + JONG[c % 28];
    else out += ch;
  }
  return out;
}
export function choseong(s) {
  let out = "";
  for (const ch of String(s || "")) {
    const c = ch.codePointAt(0) - 0xac00;
    out += c >= 0 && c < 11172 ? CHO[Math.floor(c / 588)] : ch;
  }
  return out;
}
const ONLY_CHO_RE = /^[ㄱ-ㅎ]{2,}$/;

/** Edit distance with adjacent swaps; stops early (returns max + 1) once it is clearly over `max`. */
export function lev(a, b, max = Infinity) {
  const s = Array.from(a), t = Array.from(b);
  if (Math.abs(s.length - t.length) > max) return max + 1;
  let prev2 = null, prev = Array.from({ length: t.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= t.length; j++) {
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1));
      if (prev2 && i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur.push(v);
      if (v < best) best = v;
    }
    if (best > max) return max + 1;
    prev2 = prev; prev = cur;
  }
  return prev[t.length];
}

/** "Iron_Pickaxe" / "iron pickaxe" / "minecraft:iron-pickaxe" -> "ironpickaxe" (Korean: letters, no spaces). */
export function normKey(s) { return jamo(String(s || "").toLowerCase().replace(/^minecraft:/, "").replace(/[\s_\-.'’:]+/g, "")); }

/** "item.create.andesite_alloy" / "block.iceandfire.podium_oak" (the lang key the mod shows) -> "create:andesite_alloy". */
export function langKeyToId(word) {
  const m = /^(?:item|block)\.([a-z0-9_]+)\.([a-z0-9_./]+)$/i.exec(String(word || "").trim());
  if (!m) return "";
  return m[1].toLowerCase() === "minecraft" ? m[2].toLowerCase() : `${m[1].toLowerCase()}:${m[2].toLowerCase()}`;
}
const canonical = (id) => String(id || "").toLowerCase().replace(/^minecraft:/, "");

// A small dictionary for when the game does not give Korean names (or for words the player uses that are not item names).
// kind m = material (with forms t = tools/armor, m = ingot/ore/block, alone = the material by itself), n = noun or template.
const KO = [
  ["나무", { k: "m", t: "wooden", w: "wooden", alone: "log" }], ["돌", { k: "m", t: "stone", m: "stone", alone: "cobblestone" }],
  ["철", { k: "m", t: "iron", m: "iron", w: "iron", alone: "iron_ingot" }], ["쇠", { k: "m", t: "iron", m: "iron", w: "iron", alone: "iron_ingot" }],
  ["금", { k: "m", t: "golden", m: "gold", alone: "gold_ingot" }], ["황금", { k: "m", t: "golden", m: "gold", alone: "gold_ingot" }],
  ["다이아몬드", { k: "m", t: "diamond", m: "diamond", alone: "diamond" }], ["다이아", { k: "m", t: "diamond", m: "diamond", alone: "diamond" }], ["다야", { k: "m", t: "diamond", m: "diamond", alone: "diamond" }],
  ["네더라이트", { k: "m", t: "netherite", m: "netherite", alone: "netherite_ingot" }], ["네더라잇", { k: "m", t: "netherite", m: "netherite", alone: "netherite_ingot" }],
  ["구리", { k: "m", m: "copper", alone: "copper_ingot" }], ["석탄", { k: "m", m: "coal", alone: "coal" }], ["레드스톤", { k: "m", m: "redstone", alone: "redstone" }],
  ["청금석", { k: "m", m: "lapis", alone: "lapis_lazuli" }], ["에메랄드", { k: "m", m: "emerald", alone: "emerald" }], ["가죽", { k: "m", t: "leather", alone: "leather" }], ["사슬", { k: "m", t: "chainmail", alone: "chain" }],
  ["익힌", { k: "p", pre: "cooked_" }], ["구운", { k: "p", pre: "cooked_" }],
  ["곡괭이", { k: "n", tpl: "{t}_pickaxe" }], ["곡갱이", { k: "n", tpl: "{t}_pickaxe" }], ["도끼", { k: "n", tpl: "{t}_axe" }], ["삽", { k: "n", tpl: "{t}_shovel" }], ["괭이", { k: "n", tpl: "{t}_hoe" }],
  ["검", { k: "n", tpl: "{t}_sword" }], ["칼", { k: "n", tpl: "{t}_sword" }], ["투구", { k: "n", tpl: "{t}_helmet" }], ["헬멧", { k: "n", tpl: "{t}_helmet" }],
  ["흉갑", { k: "n", tpl: "{t}_chestplate" }], ["갑옷", { k: "n", tpl: "{t}_chestplate" }], ["레깅스", { k: "n", tpl: "{t}_leggings" }], ["바지", { k: "n", tpl: "{t}_leggings" }],
  ["부츠", { k: "n", tpl: "{t}_boots" }], ["신발", { k: "n", tpl: "{t}_boots" }], ["장화", { k: "n", tpl: "{t}_boots" }],
  ["주괴", { k: "n", tpl: "{m}_ingot" }], ["원석", { k: "n", tpl: "raw_{m}" }], ["광석", { k: "n", tpl: "{m}_ore" }], ["광물", { k: "n", tpl: "{m}_ore" }], ["블록", { k: "n", tpl: "{m}_block" }], ["블럭", { k: "n", tpl: "{m}_block" }],
  ["조각", { k: "n", tpl: "{m}_nugget" }], ["너겟", { k: "n", tpl: "{m}_nugget" }], ["문", { k: "n", tpl: "{w}_door", alone: "wooden_door" }], ["사과", { k: "n", tpl: "{t}_apple", alone: "apple" }], ["당근", { k: "n", tpl: "{t}_carrot", alone: "carrot" }],
  ["구운감자", { k: "n", alone: "baked_potato" }], ["스테이크", { k: "n", alone: "cooked_beef" }],
  ["횃불", { k: "n", alone: "torch" }], ["화로", { k: "n", alone: "furnace" }], ["용광로", { k: "n", alone: "blast_furnace" }], ["훈연기", { k: "n", alone: "smoker" }],
  ["상자", { k: "n", alone: "chest" }], ["작업대", { k: "n", alone: "crafting_table" }], ["제작대", { k: "n", alone: "crafting_table" }], ["침대", { k: "n", alone: "bed" }], ["빵", { k: "n", alone: "bread" }],
  ["숯", { k: "n", alone: "charcoal" }], ["막대기", { k: "n", alone: "stick" }], ["판자", { k: "n", alone: "planks" }], ["원목", { k: "n", alone: "log" }], ["통나무", { k: "n", alone: "log" }],
  ["조약돌", { k: "n", alone: "cobblestone" }], ["유리", { k: "n", alone: "glass" }], ["양털", { k: "n", alone: "wool" }], ["사다리", { k: "n", alone: "ladder" }], ["활", { k: "n", alone: "bow" }],
  ["화살", { k: "n", alone: "arrow" }], ["방패", { k: "n", alone: "shield" }], ["양동이", { k: "n", alone: "bucket" }], ["물양동이", { k: "n", alone: "water_bucket" }], ["낚싯대", { k: "n", alone: "fishing_rod" }], ["낚시대", { k: "n", alone: "fishing_rod" }],
  ["가위", { k: "n", alone: "shears" }], ["모래", { k: "n", alone: "sand" }], ["자갈", { k: "n", alone: "gravel" }], ["흙", { k: "n", alone: "dirt" }], ["흑요석", { k: "n", alone: "obsidian" }],
  ["표지판", { k: "n", alone: "sign" }], ["보트", { k: "n", alone: "boat" }], ["사탕수수", { k: "n", alone: "sugar_cane" }], ["밀", { k: "n", alone: "wheat" }], ["감자", { k: "n", alone: "potato" }],
  ["소고기", { k: "n", alone: "beef" }], ["돼지고기", { k: "n", alone: "porkchop" }], ["닭고기", { k: "n", alone: "chicken" }], ["양고기", { k: "n", alone: "mutton" }], ["책", { k: "n", alone: "book" }],
  ["종이", { k: "n", alone: "paper" }], ["책장", { k: "n", alone: "bookshelf" }], ["모루", { k: "n", alone: "anvil" }], ["마법부여대", { k: "n", alone: "enchanting_table" }], ["인챈트테이블", { k: "n", alone: "enchanting_table" }],
  ["호퍼", { k: "n", alone: "hopper" }], ["레일", { k: "n", alone: "rail" }], ["광산수레", { k: "n", alone: "minecart" }], ["깃털", { k: "n", alone: "feather" }], ["실", { k: "n", alone: "string", whole: true }],
  ["뼈", { k: "n", alone: "bone" }], ["뼛가루", { k: "n", alone: "bone_meal" }], ["화약", { k: "n", alone: "gunpowder" }], ["엔더진주", { k: "n", alone: "ender_pearl" }], ["블레이즈막대", { k: "n", alone: "blaze_rod" }],
  ["랜턴", { k: "n", alone: "lantern" }], ["울타리문", { k: "n", alone: "fence_gate" }], ["울타리", { k: "n", alone: "fence" }], ["반블록", { k: "n", alone: "slab" }], ["석재벽돌", { k: "n", alone: "stone_bricks" }],
  ["벽돌", { k: "n", alone: "bricks" }], ["점토", { k: "n", alone: "clay_ball" }], ["부싯돌", { k: "n", alone: "flint" }], ["나침반", { k: "n", alone: "compass" }], ["케이크", { k: "n", alone: "cake" }],
  ["쿠키", { k: "n", alone: "cookie" }], ["호박", { k: "n", alone: "pumpkin" }], ["수박", { k: "n", alone: "melon_slice" }], ["씨앗", { k: "n", alone: "wheat_seeds" }], ["묘목", { k: "n", alone: "sapling" }],
  ["버섯", { k: "n", alone: "mushroom" }], ["우유", { k: "n", alone: "milk_bucket" }], ["철창", { k: "n", alone: "iron_bars" }], ["가마솥", { k: "n", alone: "cauldron" }], ["갑판", { k: "n", alone: "planks" }],
].sort((a, b) => b[0].length - a[0].length);
const PARTICLE_RE = /(을|를|이|가|은|는|도|만|좀|으로|로|랑|하고|이랑|에서|에|의|들)$/;

function fillTemplate(tpl, mat) {
  if (!mat) return "";
  const out = tpl.replace(/\{(t|m|w)\}/g, (_, k) => mat[k] || (k === "w" ? mat.t : "") || "\u0000");
  return out.includes("\u0000") ? "" : out;
}
/** Korean words -> item ids with the small dictionary, e.g. "철곡괭이 하나" -> ["iron_pickaxe"], "금 주괴" -> ["gold_ingot"]. */
export function koreanToIds(text) {
  const ids = [];
  // runs of Korean words; a material carries over a space ("철 곡괭이"), a word that is no item word ends it
  for (const run of String(text || "").split(/[^\uAC00-\uD7A3\s]+/)) {
    let mat = null, pre = "";
    const flush = () => { if (mat) ids.push(mat.alone); mat = null; pre = ""; };
    for (const word of run.split(/\s+/).filter(Boolean)) {
      const bare = word.replace(PARTICLE_RE, "");
      const toks = [];
      for (let i = 0; i < word.length;) {
        const hit = KO.find(([k, v]) => word.startsWith(k, i) && (!v.whole || word === k || bare === k));
        if (!hit) { i++; continue; }
        toks.push(hit[1]);
        i += hit[0].length;
      }
      if (!toks.length) { flush(); continue; }
      for (const t of toks) {
        if (t.k === "m") { if (mat) ids.push(mat.alone); mat = t; continue; }
        if (t.k === "p") { pre = t.pre; continue; }
        let id = t.tpl && mat ? fillTemplate(t.tpl, mat) : "";
        if (!t.tpl && mat) ids.push(mat.alone);   // "석탄 횃불": two things
        if (!id) id = t.alone || "";
        if (id && pre) id = pre + id;
        if (id) ids.push(id);
        mat = null; pre = "";
      }
    }
    flush();
  }
  return [...new Set(ids.filter(Boolean))];
}

// ---------- the catalog ----------
const CRAFT = new Set(["minecraft:crafting", "crafting", "minecraft:crafting_shaped", "minecraft:crafting_shapeless"]);
const SMELT = new Set(["minecraft:smelting", "minecraft:blasting", "minecraft:smoking", "minecraft:campfire_cooking", "smelting", "blasting", "smoking", "campfire_cooking"]);
const isVanilla = (id) => !String(id).includes(":") || String(id).startsWith("minecraft:");
const short = (id) => String(id).split(":").pop();
const cache = new Map();

export class Catalog {
  constructor(data = null) {
    this.items = new Map();       // canonical id -> { id, name, keys: [normalized], cho }
    this.byShort = new Map();     // path -> [canonical ids]
    this.recipes = new Map();     // canonical out -> [{ type, count, ins: [[alts[], n]] }]
    this.smeltFrom = new Map();   // canonical out -> [inputs]
    this.loaded = false;
    this.korean = false;
    if (data) this.load(data);
  }
  /** The catalog of a game instance (re-read when the game wrote a new file); a built-in one when there is none. */
  static forInstance(dir) {
    const file = dir ? path.join(dir, "kubejs", ITEMS_NAME) : "";
    let mtime = 0;
    try { mtime = file ? fs.statSync(file).mtimeMs : 0; } catch { mtime = 0; }
    const key = file || "(builtin)";
    const hit = cache.get(key);
    if (hit && hit.mtime === mtime) return hit.cat;
    let data = null;
    if (mtime) { try { data = JSON.parse(fs.readFileSync(file, "utf8")); } catch { data = null; } }
    const cat = new Catalog(data);
    cache.set(key, { mtime, cat });
    return cat;
  }
  load(data) {
    const items = Array.isArray(data?.items) ? data.items : [];
    for (const row of items) {
      const id = canonical(Array.isArray(row) ? row[0] : row?.id);
      if (!id || id === "air") continue;
      const name = String((Array.isArray(row) ? row[1] : row?.name) || "").trim();
      this.addItem(id, name);
    }
    for (const r of Array.isArray(data?.recipes) ? data.recipes : []) {
      if (!Array.isArray(r)) continue;
      const out = canonical(r[0]), count = Math.max(1, Number(r[1]) || 1), type = String(r[2] || "");
      const ins = (Array.isArray(r[3]) ? r[3] : []).map((x) => [String(x[0] || "").split("|").map(canonical).filter(Boolean), Math.max(1, Number(x[1]) || 1)]).filter((x) => x[0].length);
      if (!out || !ins.length) continue;
      if (!this.recipes.has(out)) this.recipes.set(out, []);
      this.recipes.get(out).push({ type, count, ins });
      if (SMELT.has(type)) { if (!this.smeltFrom.has(out)) this.smeltFrom.set(out, []); this.smeltFrom.get(out).push(...ins[0][0].filter((x) => !this.smeltFrom.get(out).includes(x))); }
    }
    this.loaded = this.items.size > 0;
    this.korean = [...this.items.values()].slice(0, 400).some((it) => hasHangul(it.name));
  }
  addItem(id, name = "") {
    const keys = [normKey(short(id))];
    if (name) keys.push(normKey(name));
    this.items.set(id, { id, name, keys, cho: name && hasHangul(name) ? choseong(name.replace(/\s+/g, "")) : "" });
    const p = short(id);
    if (!this.byShort.has(p)) this.byShort.set(p, []);
    if (!this.byShort.get(p).includes(id)) this.byShort.get(p).push(id);
  }
  /** Is this word something the mod takes as it is (a registered id, or one of PlayerEngine's own names)? */
  has(word) {
    const w = canonical(word);
    if (!w) return false;
    if (this.items.has(w) || CATALOGUE.includes(w)) return true;
    return !this.loaded && BUILTIN.has(w);
  }
  nameOf(id) { return this.items.get(canonical(id))?.name || ""; }

  /**
   * Best registry id for a word. { id, score 0..1, sure, alts: [{id, score}] } or null.
   * opts.inv = { id: count } (things the companion carries rank a little higher), opts.min = lowest score returned.
   */
  resolve(word, opts = {}) {
    const raw = String(word || "").trim().replace(/^["'`]+|["'`]+$/g, "");
    if (!raw) return null;
    const lower = raw.toLowerCase();
    const inv = opts.inv || {};
    const hit = (id, score, how) => ({ id, score, sure: score >= 0.8, how, alts: [] });
    const lk = langKeyToId(lower);
    if (lk && (this.has(lk) || !this.loaded)) return hit(lk, 1, "lang key");
    if (this.has(lower)) return hit(canonical(lower), 1, "exact");
    // a modded id written without its namespace (the mod needs "create:andesite_alloy", not "andesite_alloy")
    if (!lower.includes(":") && this.byShort.get(lower)?.length) {
      const ids = this.byShort.get(lower);
      const best = ids.find((x) => inv[x]) || ids.find(isVanilla) || ids[0];
      return { ...hit(best, ids.length === 1 ? 1 : 0.9, "namespace"), sure: ids.length === 1 || Boolean(inv[best]) };
    }
    // slips that need no registry ("wood_pickaxe", "gold_sword", "cobble")
    for (const [re, to] of SLIPS) { const c = lower.replace(re, to); if (c !== lower && this.has(c)) return hit(canonical(c), 0.96, "usual slip"); }
    // plurals the models like ("iron_ingots", "torches", "logs")
    for (const cut of [lower.replace(/ies$/, "y"), lower.replace(/es$/, ""), lower.replace(/s$/, "")]) if (cut !== lower && this.has(cut)) return hit(canonical(cut), 0.97, "plural");
    for (const cut of [lower.replace(/ies$/, "y"), lower.replace(/es$/, ""), lower.replace(/s$/, "")]) if (cut !== lower && this.byShort.get(cut)?.length === 1) return hit(this.byShort.get(cut)[0], 0.95, "plural");

    const korean = hasHangul(raw);
    const scored = new Map();
    const add = (id, score, how) => { const cur = scored.get(id); if (!cur || cur.score < score) scored.set(id, { id, score, how }); };
    if (korean) {
      const q = raw.replace(/\s+/g, "");
      // names the game shows (Korean pack): typo-tolerant on letters, and initial consonants ("ㅊㄱㄱㅇ")
      if (this.loaded) {
        const qj = normKey(q), onlyCho = ONLY_CHO_RE.test(q);
        for (const it of this.items.values()) {
          if (!it.name) continue;
          if (onlyCho) { if (it.cho === q) add(it.id, 0.9, "initials"); else if (it.cho.startsWith(q) && q.length >= 3) add(it.id, 0.82 - 0.02 * (it.cho.length - q.length), "initials"); continue; }
          const s = similarity(qj, it.keys[it.keys.length - 1]);
          if (s >= 0.6) add(it.id, s, "name");
        }
      }
      // the small dictionary ("철곡괭이" -> iron_pickaxe) - also for packs whose names are not Korean
      const ids = [...scored.values()].some((x) => x.score >= 0.85) ? [] : koreanToIds(q);
      if (ids.length === 1) {
        const id = ids[0];
        const real = this.has(id) ? canonical(id) : this.byShort.get(id)?.[0];
        if (real) add(real, 0.88, "dictionary");
        else if (!this.loaded) add(id, 0.85, "dictionary");
      }
    } else if (this.loaded) {
      // English typos only with the real registry ("iron_pickax", "cobble_stone", "stone_pick"...)
      const nsWanted = /^([a-z0-9_]+):/.exec(lower)?.[1];
      const qk = normKey(short(lower));
      for (const it of this.items.values()) {
        if (nsWanted && nsWanted !== "minecraft" && !it.id.startsWith(nsWanted + ":")) continue;
        let best = 0;
        for (const k of it.keys) { const s = similarity(qk, k); if (s > best) best = s; }
        if (best >= 0.6) add(it.id, best, "spelling");
      }
    } else return null;
    if (!scored.size) return null;
    const list = [...scored.values()].map((x) => ({ ...x, score: Math.min(0.99, x.score + (inv[x.id] ? 0.04 : 0) + (isVanilla(x.id) ? 0.01 : 0)) }))
      .sort((a, b) => b.score - a.score || a.id.length - b.id.length);
    const top = list[0], second = list[1];
    const sure = top.score >= 0.8 && (!second || top.score - second.score >= 0.05);
    if (top.score < (opts.min ?? 0.6)) return null;
    return { id: top.id, score: top.score, sure, how: top.how, alts: list.slice(1, 4).map((x) => ({ id: x.id, score: x.score })) };
  }

  /** Recipes that make an item, crafting first (then smelting, then machines). */
  /** v0.48.0: does this game have a crafting-table recipe for the item? */
  hasCraft(id) { return (this.recipes.get(canonical(id)) || []).some((r) => CRAFT.has(r.type)); }
  /** v0.48.0: the smithing upgrades that make the item: [{ template: [ids], base: [ids] }] (template [] = unknown). */
  smithingOf(id) {
    return (this.recipes.get(canonical(id)) || []).filter((r) => /smithing/.test(r.type)).map((r) => ({ template: (r.ins[0]?.[0] || []).filter((x) => x && x !== "air"), base: (r.ins[1]?.[0] || []).filter((x) => x && x !== "air") }));
  }
  recipesOf(id) {
    const rs = this.recipes.get(canonical(id)) || [];
    // 9 ingots out of one block is unpacking, not how you make ingots: smelting goes first then
    const unpack = (r) => CRAFT.has(r.type) && r.ins.length === 1 && r.ins[0][1] === 1 && r.count >= 4;
    const rank = (r) => (CRAFT.has(r.type) && !unpack(r) ? 0 : SMELT.has(r.type) ? 1 : unpack(r) ? 1.5 : 2) + (r.ins.every((x) => x[0].some(isVanilla)) ? 0 : 0.5);
    return [...rs].sort((a, b) => rank(a) - rank(b));
  }
  /** What goes into the furnace for this result (raw_iron for iron_ingot), or "". */
  smeltSource(id, inv = {}) {
    const k = canonical(id);
    const list = this.smeltFrom.get(k) || [];
    if (list.length) return list.find((x) => inv[x]) || list.find((x) => x.startsWith("raw_")) || list.find(isVanilla) || list[0];
    return SMELT_IN[k] || "";
  }
  /**
   * What a craft needs that the companion does not carry: { recipe, missing: [[item, n]], machine } or null (no recipe known).
   * machine = the recipe type when the item is only made in a machine (a modpack's press, mixer, ...).
   */
  craftPlan(id, n = 1, inv = {}) {
    const k = canonical(id);
    let ins = null, count = 1, type = "";
    const rs = this.recipesOf(k);
    if (rs.length) {
      const craft = CRAFT.has(rs[0].type) ? rs[0] : null;
      if (!craft) {
        const smelt = rs.find((r) => SMELT.has(r.type));
        return smelt ? { recipe: smelt, missing: [], machine: "", smelt: smelt.ins[0][0][0] } : { recipe: rs[0], missing: [], machine: rs[0].type };
      }
      ins = craft.ins; count = craft.count; type = craft.type;
    } else {
      // built-in vanilla costs (tools, armor, a few iron things)
      const m = /^(wooden|stone|iron|golden|diamond)_(pickaxe|axe|sword|shovel|hoe|helmet|chestplate|leggings|boots)$/.exec(k);
      const armor = m && /helmet|chestplate|leggings|boots/.test(m[2]);
      if (m && !(armor && (m[1] === "wooden" || m[1] === "stone"))) {
        const sticks = armor ? 0 : m[2] === "sword" ? 1 : 2;
        ins = [[[TOOL_MAT[m[1]]], TOOL_COST[m[2]]], ...(sticks ? [[["stick"], sticks]] : [])];
      } else if (EXTRA_COST[k]) ins = EXTRA_COST[k].map(([i, c]) => [[i], c]);
      if (!ins) return null;
      type = "minecraft:crafting";
    }
    const times = Math.ceil(Math.max(1, n) / count);
    const missing = [];
    for (const [alts, per] of ins) {
      const need = per * times;
      const have = Math.max(0, ...alts.map((a) => Number(inv[a]) || 0));
      if (have >= need) continue;
      const pick = alts.find((a) => inv[a]) || alts.find(isVanilla) || alts[0];
      missing.push([pick, need - have]);
    }
    return { recipe: { type, count, ins }, missing, machine: "" };
  }
  /**
   * Commands to run BEFORE "get <id> <n>" so the mod's crafting does not fail on ingots it cannot make itself
   * (2026-11-22: "Cannot finish crafting Iron Sword: still need 2 iron_ingot and no reachable source" while carrying raw iron).
   * nearby = { block: count } around the companion (picks deepslate_iron_ore when that is what is there).
   */
  prepFor(id, n = 1, inv = {}, nearby = {}) {
    const plan = this.craftPlan(id, n, inv);
    if (!plan || plan.machine) return [];
    return [...this.prepMissing(plan.missing, inv, nearby), ...this.variantPrep(id, n, inv, nearby, plan)];
  }
  /**
   * v0.27: an ingredient that may be a vanilla OR a modded item (a tag like #logs): the mod's crafting sometimes goes
   * for the modded one and cannot find it ("no gather task can obtain 4 vinery:apple_log"). When the companion has none
   * of them, get the vanilla one first (the kind growing nearby when it can tell).
   */
  variantPrep(id, n = 1, inv = {}, nearby = {}, plan = null) {
    plan = plan || this.craftPlan(id, n, inv);
    if (!plan || plan.machine || !plan.recipe?.ins) return [];
    const times = Math.ceil(Math.max(1, n) / (plan.recipe.count || 1));
    const out = [];
    for (const [alts, per] of plan.recipe.ins) {
      if (alts.length < 2 || alts.every(isVanilla) || !alts.some(isVanilla)) continue;
      const need = per * times, have = Math.max(0, ...alts.map((a) => Number(inv[a]) || 0));
      if (have >= need) continue;
      out.push(`get ${this.pickVanilla(alts, inv, nearby)} ${need - have}`);
    }
    return out;
  }
  /** The vanilla member of an ingredient's alternatives to go for: carried, growing nearby, or the first. */
  pickVanilla(alts, inv = {}, nearby = {}) {
    const v = alts.map(canonical).filter(isVanilla);
    const near = (a) => { const base = a.replace(/_(planks|log|wood|slab|stairs|fence|leaves|sapling)$/, ""); return nearby && (Number(nearby[`${base}_log`]) || Number(nearby[a])); };
    return v.find((a) => inv[a]) || v.find(near) || v[0] || "";
  }
  /** v0.27: a vanilla item that can stand in for a modded one (same ingredient slot in the recipes, or the same kind of thing). */
  vanillaFor(modId, nearby = {}) {
    const k = canonical(modId);
    if (isVanilla(k)) return k;
    const counts = new Map();
    for (const list of this.recipes.values()) for (const r of list) for (const [alts] of r.ins) {
      if (!alts.includes(k)) continue;
      for (const a of alts) if (isVanilla(a)) counts.set(a, (counts.get(a) || 0) + 1);
    }
    if (counts.size) {
      const best = [...counts.entries()].sort((a, b) => b[1] - a[1]);
      return this.pickVanilla(best.map((x) => x[0]), {}, nearby) || best[0][0];
    }
    const path = short(k);
    if (BUILTIN.has(path) || this.items.has(path)) return path;   // "crafting_on_a_stick:crafting_table" -> crafting_table
    const fam = /_(log|planks|wood|leaves|sapling|slab|stairs|fence|door|boat)$/.exec(path);
    return fam ? `oak_${fam[1]}` : "";
  }
  /** [[item, n]] the companion lacks -> mine / smelt commands for the ones the mod cannot get by itself (ingots, ore drops). */
  prepMissing(missing, inv = {}, nearby = null) {
    // nearby = { block: n } the companion sees, or null when unknown: ores are only mined when one is in sight
    // (otherwise "mine" walks off searching; the mod's own error is clearer then)
    const out = [];
    for (const [item, k] of missing) {
      const key = canonical(item);
      const src = (SMELT_IN[key] || this.smeltFrom.has(key)) ? this.smeltSource(key, inv) : "";
      if (src && !/log$|planks$|wood$/.test(src)) {
        const have = Number(inv[src]) || 0;
        const oreBlock = have < k ? this.oreOf(src) : "";
        const ore = oreBlock ? oreNear(oreBlock, nearby) : "";
        if (ore) out.push(`mine ${ore} ${Math.ceil((k - have) / (ORE_FOR[canonical(src)]?.[1] || 1))}`);
        if (have > 0 || ore) out.push(`smelt ${src} ${ore ? k : Math.min(k, have)}`);
        continue;
      }
      const oreBlock = this.oreOf(key);
      const ore = oreBlock ? oreNear(oreBlock, nearby) : "";
      if (ore) out.push(`mine ${ore} ${Math.ceil(k / (ORE_FOR[key]?.[1] || 1))}`);
    }
    return out;
  }
  /**
   * v0.27: how to make an item in a mod machine: { type, match, inputs: [[id, n]], missing: [[id, n]], want, n } or null
   * (no machine recipe). n = how many come out (whole batches).
   */
  machinePlan(id, n = 1, inv = {}) {
    const rs = this.recipesOf(id).filter((r) => r.type && !CRAFT.has(r.type) && !SMELT.has(r.type) && !/stonecutting|smithing/.test(r.type));
    if (!rs.length) return null;
    const rank = (r) => (MACHINE_BLOCKS[r.type] ? 0 : 1) + (r.ins.every(([alts]) => alts.some((a) => inv[a] || isVanilla(a))) ? 0 : 0.5);
    const r = [...rs].sort((a, b) => rank(a) - rank(b))[0];
    const times = Math.ceil(Math.max(1, n) / (r.count || 1));
    const inputs = r.ins.map(([alts, per]) => [alts.find((a) => inv[a]) || alts.find(isVanilla) || alts[0], per * times]);
    const missing = inputs.filter(([i, k]) => (Number(inv[i]) || 0) < k).map(([i, k]) => [i, k - (Number(inv[i]) || 0)]);
    return { type: r.type, match: machineMatch(r.type), inputs, missing, want: canonical(id), n: (r.count || 1) * times };
  }
  /** v0.27: recipe chain a few steps deep ("create:brass_ingot <- create:mixing of copper_ingot + create:zinc_ingot; create:zinc_ingot <- smelt create:raw_zinc ..."). */
  chain(id, depth = 3) {
    const out = [], seen = new Set();
    const walk = (k, d) => {
      k = canonical(k);
      if (d <= 0 || seen.has(k) || out.length >= 6) return;
      seen.add(k);
      const plan = this.craftPlan(k, 1, {});
      if (!plan) {
        const ore = this.oreOf(k);
        if (ore) out.push(`${k} <- mine ${ore}`);
        return;
      }
      if (plan.smelt) { out.push(`${k} <- smelt ${plan.smelt}`); walk(plan.smelt, d - 1); return; }
      const r = plan.recipe;
      const how = plan.machine ? `machine ${r.type}` : "crafting";
      out.push(`${k}${r.count > 1 ? ` x${r.count}` : ""} <- ${how}: ${r.ins.map(([a, c]) => `${c} ${a[0]}`).join(" + ")}`);
      // only modded ingredients are worth explaining further (the mod knows vanilla ones)
      for (const [alts] of r.ins) if (!alts.some(isVanilla)) walk(alts[0], d - 1);
    };
    walk(id, depth);
    return out;
  }
  /** "create:raw_zinc" -> "create:zinc_ore" (when the pack has that block), vanilla drops from ORE_FOR. */
  oreOf(id) {
    const k = canonical(id);
    if (ORE_FOR[k]) return ORE_FOR[k][0];
    const m = /^([a-z0-9_]+:)?raw_([a-z0-9_]+)$/.exec(k);
    if (!m) return "";
    const ns = m[1] || "";
    for (const c of [`${ns}${m[2]}_ore`, `${ns}deepslate_${m[2]}_ore`]) if (this.items.has(c)) return c;
    return "";
  }
  /** "3 iron_ingot + 2 stick (crafting table)" etc., for prompt hints. opts.machineHand: say how the machine hand does it. */
  describe(id, inv = {}, opts = {}) {
    const k = canonical(id);
    const plan = this.craftPlan(k, 1, {});
    if (!plan) {
      if (ORE_FOR[k]) return `mined from ${ORE_FOR[k][0]}`;
      return this.loaded && this.items.has(k) ? "no recipe: found, mined, dropped or traded" : "";
    }
    if (plan.machine) {
      const r = plan.recipe;
      const from = r.ins.map(([a, c]) => `${c} ${a[0]}`).join(" + ");
      if (opts.machineHand) {
        const ids = machineMatch(r.type).ids;
        return `made only in a machine (${r.type}${ids.length ? `, block ${ids.join(" / ")}` : ""}) from ${from} - \`machine_make ${canonical(id)} <n>\` puts the inputs into that machine near ${opts.user || "the player"} and takes the result out (the player builds it and gives it power / rotation / heat / fluid)`;
      }
      return `made only in a machine (${r.type}) from ${from} - the companions cannot run machines with commands; ${"the player"} has to do that step`;
    }
    if (plan.smelt) return `smelt ${plan.smelt}`;
    const r = plan.recipe;
    const text = r.ins.map(([alts, c]) => `${c} ${alts.length > 1 && !alts.some((a) => CATALOGUE.includes(a)) ? alts[0] + " (or similar)" : alts[0]}`).join(" + ");
    const carry = r.ins.map(([alts]) => alts.find((a) => inv[a])).filter(Boolean).map((a) => `${a} x${inv[a]}`);
    return `${text}${r.count > 1 ? ` -> ${r.count}` : ""} (crafting)${carry.length ? `; carrying ${carry.join(", ")}` : ""}`;
  }

  /** Items named in a chat line: [{ said, id }] (longest names first, at most `max`). */
  mentions(text, max = 4) {
    const t = String(text || "");
    if (!t.trim()) return [];
    const found = [];
    const compact = t.replace(/\s+/g, "");
    const lowerText = t.toLowerCase();
    if (this.loaded) {
      const used = [];
      const free = (a, b) => !used.some(([x, y]) => a < y && x < b);
      const cand = [];
      for (const it of this.items.values()) {
        const n = it.name;
        if (!n) continue;
        if (hasHangul(n)) {
          const c = n.replace(/\s+/g, "");
          if (c.length < 2) continue;
          const at = compact.indexOf(c);
          if (at >= 0) cand.push({ at, end: at + c.length, len: c.length, said: n, id: it.id, src: "c" });
        } else if (n.length >= 4 && lowerText.includes(it.lower || (it.lower = n.toLowerCase()))) {
          const m = new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "[\\s_]+")}\\b`, "i").exec(t);
          if (m) cand.push({ at: m.index, end: m.index + m[0].length, len: n.length, said: n, id: it.id, src: "t" });
        }
      }
      // English names also work with a localized client. Prefer the longest
      // unambiguous ID ("iron pickaxes" over "iron") at each word boundary.
      const tokens=[...lowerText.matchAll(/[a-z0-9_]+/g)];
      for(let i=0;i<tokens.length;i++) {
        const at=tokens[i].index;
        for(let j=i;j<Math.min(tokens.length,i+6);j++) {
          const end=tokens[j].index+tokens[j][0].length;
          const phrase=lowerText.slice(at,end);
          if (!/^[a-z0-9_ -]+$/.test(phrase)) break;
          const id=phrase.replace(/[ -]+/g,"_");
          if(id.length<3) continue;
          for(const key of new Set([id,id.replace(/s$/,""),id.replace(/ies$/,"y"),id.replace(/es$/,"")])) {
            const ids=this.byShort.get(key);
            if(!ids || (ids.length>1 && !ids.includes(key))) continue;
            cand.push({at,end,len:end-at,said:t.slice(at,end),id:ids.includes(key)?key:ids[0],src:"t"});
            break;
          }
        }
      }
      cand.sort((a, b) => b.len - a.len || isVanilla(b.id) - isVanilla(a.id));
      for (const c of cand) {
        if (found.length >= max) break;
        if (!free(c.at + (c.src === "t" ? 1e6 : 0), c.end + (c.src === "t" ? 1e6 : 0))) continue;
        used.push([c.at + (c.src === "t" ? 1e6 : 0), c.end + (c.src === "t" ? 1e6 : 0)]);
        if (!found.some((f) => f.id === c.id)) found.push({ said: c.said, id: c.id });
      }
    }
    if (found.length < max && hasHangul(t) && !this.korean) {
      for (const id of koreanToIds(t)) {
        const real = this.has(id) ? canonical(id) : this.byShort.get(id)?.[0] || (!this.loaded ? id : "");
        if (real && !found.some((f) => f.id === real) && found.length < max) found.push({ said: "", id: real });
      }
    }
    return found;
  }
}

/** 0..1: how alike two normalized strings are (prefix and contained parts count well). */
export function similarity(q, c) {
  if (!q || !c) return 0;
  if (q === c) return 1;
  const ql = Array.from(q).length, cl = Array.from(c).length;
  if (ql >= 3 && c.startsWith(q)) return 0.9 - 0.12 * (1 - ql / cl);
  if (ql >= 5 && c.includes(q)) return 0.84 - 0.15 * (1 - ql / cl);
  const max = Math.max(ql, cl);
  const d = lev(q, c, Math.ceil(max * 0.4));
  return d > max ? 0 : Math.max(0, 1 - d / max) * 0.95;
}

/** The ore block to mine (the deepslate one when that is what is around), or "" when none is in sight. */
function oreNear(ore, nearby) {
  if (!nearby || typeof nearby !== "object") return "";
  const ns = ore.includes(":") ? ore.split(":")[0] + ":" : "";
  const deep = ns ? `${ns}deepslate_${short(ore)}` : `deepslate_${ore}`;
  const n = (k) => Number(nearby[k] ?? nearby[`minecraft:${k}`]) || 0;
  if (!n(deep) && !n(ore)) return "";
  return n(deep) > n(ore) ? deep : ore;
}
