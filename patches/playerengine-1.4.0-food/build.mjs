// PlayerEngine 1.4.0 Forge only. Never change the source jar.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const hash = b => createHash("sha256").update(b).digest("hex");
const name = "com/player2/playerengine/automaton/api/entity/LivingEntityInteractionManager.class";
const words = (...values) => Buffer.from(values.flatMap(n => [n >> 8, n & 255]));
const hex = s => Buffer.from(s.replaceAll(" ", ""), "hex");

export function fixFood(original) {
  assert.equal(hash(original), "f782dbbfc16ee4620c376ed87e2773bce6d41c0ba70d8ee198a1c70a72237cc5");
  const poolEnd = 17030, methodsAt = 17178, methodsEnd = 24370;
  const count = original.readUInt16BE(8);
  assert.equal(count, 829);
  assert.equal(original.readUInt16BE(poolEnd + 2), 2);
  assert.equal(original.readUInt16BE(methodsAt), 28);
  const pool = [];
  const add = (...parts) => count - 1 + pool.push(Buffer.concat(parts));
  const utf = s => add(hex("01"), words(s.length), Buffer.from(s, "ascii"));
  const ref = (tag, ...indices) => add(Buffer.from([tag]), words(...indices));
  const cls = n => ref(7, utf(n));
  const pair = (n, d) => ref(12, utf(n), utf(d));
  const stack = "net/minecraft/world/item/ItemStack";
  const context = "net/minecraft/world/item/context/UseOnContext";
  const result = "net/minecraft/world/InteractionResult";
  const player = ref(10, cls(context), pair("m_43723_", "()Lnet/minecraft/world/entity/player/Player;"));
  const block = cls("net/minecraft/world/item/BlockItem");
  const edible = ref(10, 290, pair("m_41614_", "()Z"));
  const consumed = ref(9, cls(result), pair("CONSUME", "L" + result + ";"));
  const method = utf("companionHub$useOn"), desc = utf("(L" + stack + ";L" + context + ";)L" + result + ";");
  const invoke = ref(10, 2, ref(12, method, desc));

  // A failed BlockItem placement can call Item.use with a null player. Stop this
  // click before Forge starts placement. CONSUME stops the second hand / air-use
  // fallback in BlockPlaceHelper without consuming any item. Other clicks delegate.
  // Original references: #411 ItemStack.getItem, #781 ItemStack.useOn.
  const code = Buffer.concat([
    hex("2b b6"), words(player), hex("c7 0018"),        //  4 if player != null -> 28
    hex("2a b6 019b c1"), words(block), hex("99 000e"), // 14 if not BlockItem -> 28
    hex("2a b6"), words(edible), hex("99 0007"),        // 21 if not edible -> 28
    hex("b2"), words(consumed), hex("b0"),
    hex("2a 2b b6 030d b0"),                           // 28 original ItemStack.useOn
  ]);
  assert.equal(code.length, 34);
  // #818 Code, #822 StackMapTable with one same_frame at bytecode offset 28.
  const body = Buffer.concat([words(2, 2, 0, code.length), code, words(0, 1, 822, 0, 3, 1), hex("1c")]);
  const helper = Buffer.concat([words(0x000a, method, desc, 1, 818, 0, body.length), body]);
  const bytes = Buffer.from(original);
  // Both creative and survival use the same stack and context. Keep the existing
  // try/finally for LivingEntityPlacementContext.pop and the creative count reset.
  for (const at of [23122, 23139]) {
    assert.deepEqual(bytes.subarray(at - 3, at + 5), hex("2d 19 0d b6 030d 3a 0e"));
    bytes[at] = 0xb8;
    bytes.writeUInt16BE(invoke, at + 1);
  }
  return Buffer.concat([bytes.subarray(0, 8), words(count + pool.length), bytes.subarray(10, poolEnd), ...pool,
    bytes.subarray(poolEnd, methodsAt), words(29), bytes.subarray(methodsAt + 2, methodsEnd), helper, bytes.subarray(methodsEnd)]);
}
