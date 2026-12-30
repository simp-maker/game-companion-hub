import { PLAN_BLOCK_RE, RICH_BLOCK_RE, ownProps } from "./plans.mjs";

export const DECOR_PARTS = ["light", "door", "beds", "edge", "floor", "inside"];
export const THEMES = {
  autumn: { ko: "가을", re: /autumn|\bfall\b|harvest|가을|단풍|추수/i, light: "lantern", door: "carved_pumpkin", beds: "orange_tulip,red_tulip,dandelion", edge: "pumpkin", floor: "orange_carpet,brown_carpet", inside: "orange_candle" },
  winter: { ko: "겨울", re: /winter|snow|겨울|눈\s*오/i, light: "soul_lantern", door: "light_blue_banner", beds: "white_tulip,lily_of_the_valley", edge: "spruce_leaves", floor: "white_carpet,light_blue_carpet", inside: "white_candle" },
  christmas: { ko: "크리스마스", re: /christmas|x-?mas|크리스마스|성탄/i, light: "lantern", door: "red_banner", beds: "red_tulip,white_tulip", edge: "spruce_leaves", floor: "red_carpet,green_carpet", inside: "red_candle" },
  halloween: { ko: "핼러윈", re: /halloween|spook|creepy|할로윈|핼러윈|으스스|무서운/i, light: "soul_lantern", door: "jack_o_lantern", beds: "dead_bush,orange_tulip", edge: "carved_pumpkin", floor: "black_carpet,orange_carpet", inside: "black_candle" },
  spring: { ko: "봄", re: /spring|flower|cherry|봄|꽃|벚/i, light: "lantern", door: "flowering_azalea", beds: "pink_tulip,oxeye_daisy,cornflower,dandelion", edge: "cherry_leaves", floor: "pink_carpet,white_carpet", inside: "pink_candle" },
  summer: { ko: "여름", re: /summer|beach|여름|바다/i, light: "lantern", door: "cyan_banner", beds: "cornflower,dandelion,blue_orchid", edge: "jungle_leaves", floor: "light_blue_carpet,yellow_carpet", inside: "cyan_candle" },
  cute: { ko: "귀여운", re: /cute|kawaii|pink|pastel|귀여|귀엽|분홍|파스텔/i, light: "lantern", door: "pink_banner", beds: "pink_tulip,allium,white_tulip", edge: "flowering_azalea", floor: "pink_carpet,white_carpet", inside: "pink_candle" },
  elegant: { ko: "우아한", re: /elegant|fancy|royal|luxur|우아|고급|세련|화려/i, light: "lantern", door: "white_banner", beds: "white_tulip,allium", edge: "azalea", floor: "black_carpet,white_carpet", inside: "white_candle" },
  nature: { ko: "자연스러운", re: /natur|forest|moss|wild|green|자연|숲|이끼|초록/i, light: "lantern", door: "azalea", beds: "fern,grass,oxeye_daisy", edge: "oak_leaves", floor: "moss_carpet", inside: "green_candle" },
  gothic: { ko: "고딕", re: /goth|dark|villain|vampire|고딕|어두|다크/i, light: "soul_lantern", door: "black_banner", beds: "red_tulip,allium", edge: "dark_oak_leaves", floor: "black_carpet,red_carpet", inside: "black_candle" },
  modern: { ko: "모던", re: /modern|minimal|sleek|모던|현대|미니멀/i, light: "lantern", door: "azalea", beds: "white_tulip,azure_bluet", edge: "azalea", floor: "gray_carpet,white_carpet", inside: "white_candle" },
  cozy: { ko: "아늑한", re: /cozy|cosy|warm|home|아늑|포근|따뜻/i, light: "lantern", door: "flowering_azalea", beds: "poppy,dandelion,oxeye_daisy", edge: "oak_leaves", floor: "red_carpet,white_carpet", inside: "candle" },
};
const FLOWER = /^(?:dandelion|poppy|blue_orchid|allium|azure_bluet|(?:red|orange|white|pink)_tulip|oxeye_daisy|cornflower|lily_of_the_valley|fern|grass|dead_bush|azalea|flowering_azalea|(?:oak|spruce|birch|jungle|acacia|dark_oak|cherry)_sapling)$/;
// nothing that hurts, opens, falls apart or needs a neighbour of its own
const NO = /_(?:door|trapdoor|sign|button|pressure_plate|fence_gate|pane|carpet|stairs|slab)$|campfire|scaffolding|cobweb|white_bed|^(?:dandelion|poppy|sunflower|lilac|rose_bush|peony|sand|gravel|chain|bell|torch|soul_torch|flower_pot)$/;
const FITS = {
  light: (id) => /lantern$|froglight$|candle$|^(?:glowstone|shroomlight|end_rod)$/.test(id),
  door: (id) => !NO.test(id), edge: (id) => !NO.test(id) && !/_banner$/.test(id),
  beds: (id) => FLOWER.test(id), floor: (id) => /_carpet$/.test(id),
  inside: (id) => /candle$|^(?:flower_pot|lantern|soul_lantern|decorated_pot|bookshelf|barrel|azalea|flowering_azalea)$/.test(id),
};
// what a survival world cannot simply collect (shears, honeycomb, six wool each)
const plain = (id) => /_leaves$|azalea$/.test(id) ? "barrel" : /candle$|_banner$/.test(id) ? "lantern" : id === "fern" || id === "grass" ? "oxeye_daisy" : id;
export const DECOR_WORDS_RE = /꾸며|꾸미|장식\s*(해|하|좀|달)|decorat/i;

/** "autumn of Kai light=lantern beds=poppy,dandelion" -> { theme, label, of, area, parts: { light: [ids] … }, errors }. */
export function parseDecor(rest, { free = false, hint = "" } = {}) {
  const text = String(rest || ""), given = {}, errors = [];
  let head = text.replace(/\b(light|door|beds|edge|floor|inside)\s*=\s*([a-z0-9_:]+(?:\s*,\s*[a-z0-9_:]+)*)/gi, (_, k, v) => { given[k.toLowerCase()] = v.toLowerCase().split(",").map((x) => x.trim().replace(/^minecraft:/, "")).filter(Boolean); return " "; });
  const of = /\b(?:of|for)\s+([\p{L}\p{N}_]+)/iu.exec(head)?.[1] || "";
  const area = /\barea\b|구역/i.test(head);
  head = head.replace(/\b(?:of|for)\s+[\p{L}\p{N}_]+/iu, " ").replace(/\barea\b|구역/gi, " ").trim();
  const find = (t) => t && Object.keys(THEMES).find((k) => THEMES[k].re.test(t));
  const theme = find(head) || find(hint) || "cozy", T = THEMES[theme], parts = {};
  for (const k of DECOR_PARTS) {
    const own = T[k].split(",").map((id) => (free ? id : plain(id)));
    const want = given[k];
    if (want && /^(none|no|off)$/.test(want[0])) { parts[k] = []; continue; }
    const ok = (want || []).filter((id) => { const good = (PLAN_BLOCK_RE.test(id) || (free && RICH_BLOCK_RE.test(id))) && FITS[k](id); if (!good) errors.push(`${k}=${id}`); return good; });
    parts[k] = ok.length ? ok.slice(0, 4) : own;
  }
  return { theme, label: `${T.ko} 장식`, of, area, parts, errors };
}
/** The parts as the game script reads them: { light: [[id, [[prop, value], …]], …], … }. */
export const decorOp = (parts) => Object.fromEntries(DECOR_PARTS.map((k) => [k, parts[k].map((id) => { const p = ownProps(id, null); if (p) delete p.rotation; return [id, Object.entries(p || {})]; })]));

export const decorSheet = () => `    decorate_house <theme> [of <friend>|area] [light=<block>] [door=<block>] [beds=<flower>,<flower>] [edge=<block>] [floor=<carpet>,<carpet>] [inside=<block>] - decorates a building that ALREADY stands: your OWN finished house whenever you feel like it (once), any other building ONLY when the player asks for it. You pick the mood and blocks to your own taste, the hub finds the places on the real building (light = under the eaves, door = both sides of the door, beds = flowers along the walls, edge = between the flowers, floor = a rug, inside = in the corners; none = leave out) and only fills empty spots. Themes: ${Object.keys(THEMES).join(", ")}. Without of/area it is the house next to the player; area = the building the player marked with !구역.`;
