// v0.133.0: plain crafting by the hub. The mod's own crafting (PlayerEngine) stalls or loops on some ordinary recipes in
// modpacks (12-26 02:29 "get lantern 2" with everything in the pockets: 21 s, then "no progress"; also signs, planks,
// campfires). When everything is in the pockets the hub works the recipe out here (the game's own recipes, read by the
// game script) and the script swaps the ingredients for the result. Anything unusual is left to the mod: null.
const CRAFT = new Set(["minecraft:crafting", "crafting", "minecraft:crafting_shaped", "minecraft:crafting_shapeless"]);
const plain = (id) => !String(id).includes(":");
const short = (id) => String(id || "").toLowerCase().replace(/^minecraft:/, "");
// results that carry their own data, or that unpack / turn back something valuable
const NOT_OUT = /shulker_box|firework|_map$|^map$|suspicious|tipped|written|bundle|banner|_dye$|_ingot$|_nugget$|_wool$|_bed$|^(chest|trapped_chest|diamond|emerald|coal|redstone|lapis_lazuli|quartz|wheat|slime_ball|bone_meal|dried_kelp|honey_bottle|raw_[a-z]+)$/;
// ingredients that leave something behind (buckets, bottles, bowls), may be enchanted or named, or are worth keeping
const NOT_IN = /bucket|bottle|bowl|potion|stew|soup|shulker_box|banner|_(pickaxe|axe|shovel|hoe|sword|helmet|chestplate|leggings|boots|bed)$|^(bow|crossbow|shield|trident|elytra|shears|fishing_rod|flint_and_steel|book|enchanted_book|written_book|writable_book|filled_map|crafting_table|furnace|chest)$/;
const NEEDED_WHOLE = { book: /^(bookshelf|lectern|enchanting_table)$/, chest: /^(hopper|chest_minecart)$/, furnace: /^(blast_furnace|smoker|furnace_minecart)$/, crafting_table: /^$/ };
const SUB = /_planks$|^stick$|^(iron|gold)_nugget$/;

/** { n, take: [[id, count]], put: [[id, count]], size } to make at least n of item from inv, or null. size = items in the grid. */
export function handCraftPlan(cat, item, n, inv) {
  const want = short(item), count = Math.max(1, Math.floor(Number(n) || 1));
  if (!plain(want) || NOT_OUT.test(want) || count > 128 || !cat?.recipes?.size) return null;
  const start = {};
  for (const [k, v] of Object.entries(inv || {})) { const id = short(k); if (plain(id) && Number(v) > 0) start[id] = (start[id] || 0) + Number(v); }
  const usable = (id, out) => plain(id) && id !== out && (!NOT_IN.test(id) || Boolean(NEEDED_WHOLE[id]?.test(out)));
  let size = 0;
  const make = (out, need, bag0, depth) => {
    for (const r of cat.recipes.get(out) || []) {
      if (!CRAFT.has(r.type) || !(r.count > 0)) continue;
      const times = Math.ceil(need / r.count);
      if (times > 64) continue;
      // one block taken apart into many is unpacking, not making (planks out of a log are fine)
      if (!depth && r.ins.length === 1 && r.ins[0][1] === 1 && r.count >= 4 && !/_planks$/.test(out)) continue;
      let bag = { ...bag0 }, ok = true;
      for (const [alts, per] of r.ins) {
        let left = per * times;
        const ids = alts.map(short).filter((id) => usable(id, out)).sort((a, b) => (bag[b] || 0) - (bag[a] || 0));
        for (const id of ids) { const k = Math.min(left, bag[id] || 0); if (k > 0) { bag[id] -= k; left -= k; } if (!left) break; }
        if (left && depth < 2) for (const id of ids) {
          if (!SUB.test(id)) continue;
          const more = make(id, left, bag, depth + 1);
          if (more) { more[id] -= left; bag = more; left = 0; break; }
        }
        if (left) { ok = false; break; }
      }
      if (!ok) continue;
      bag[out] = (bag[out] || 0) + times * r.count;
      if (!depth) size = r.ins.reduce((a, x) => a + x[1], 0);
      return bag;
    }
    return null;
  };
  const end = make(want, count, start, 0);
  if (!end) return null;
  const take = [], put = [];
  for (const id of new Set([...Object.keys(start), ...Object.keys(end)])) {
    const d = (end[id] || 0) - (start[id] || 0);
    if (d < 0) take.push([id, -d]); else if (d > 0) put.push([id, d]);
  }
  const made = put.find(([id]) => id === want)?.[1] || 0;
  if (made < count || !take.length) return null;
  put.sort((a, b) => (a[0] === want ? -1 : 0) - (b[0] === want ? -1 : 0));
  return { n: made, take, put, size };
}
