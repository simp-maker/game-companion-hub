// Makes the fixed class from the one in the user's own PlayerEngine jar (used by src/modjar.mjs). No file of the mod is kept here.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const hash = b => createHash("sha256").update(b).digest("hex");
const name = "com/player2/playerengine/tasks/movement/GetOutOfWaterTask$EscapeFromWaterGoal.class";
const hex = s => Buffer.from(s.replaceAll(" ", ""), "hex");
const u2 = n => Buffer.from([n >> 8, n & 255]);
const utf = s => Buffer.concat([Buffer.from([1]), u2(s.length), Buffer.from(s, "ascii")]);

export function fixWater(original) {
  // All constant pool indices and offsets below are specific to this exact Forge build.
  assert.equal(hash(original), "ce713542d7b5ebef021775cb0297f2758d4339b9ba4baa752aa05123f828e815");
  const poolEnd = 1356;
  assert.equal(original.readUInt16BE(poolEnd), 0x20);
  assert.equal(original.readUInt16BE(8), 72);
  const extra = Buffer.concat([
    utf("m_7726_"), utf("()Lnet/minecraft/server/level/ServerChunkCache;"),
    hex("0c 0048 0049 0a 002b 004a"), // #75 ServerLevel.getChunkSource
    utf("com/player2/playerengine/automaton/utils/accessor/ServerChunkManagerAccessor"), hex("07 004c"),
    utf("automatone$getChunkNow"), utf("(II)Lnet/minecraft/world/level/chunk/LevelChunk;"),
    hex("0c 004e 004f 0b 004d 0050"), // #81 PlayerEngine's nonblocking ChunkHolder lookup
    utf("net/minecraft/world/level/chunk/LevelChunk"), hex("07 0052 0a 0053 002e"), // #84 LevelChunk.getBlockState
  ]);
  // Only replace isWater(III)Z's Code attribute. Keep the original water predicate,
  // 8-neighbour check and heuristic. Unknown chunks must not count as dry land.
  const code = Buffer.concat([
    hex("2a b40017 b60024 59 c70006 57 03 ac"), // world == null => false (as before)
    hex("b6004b c0004d 1b 07 7a 1d 07 7a b90051 03 00"), // chunkNow(x >> 4, z >> 4)
    hex("59 c70006 57 04 ac"), // chunk == null => true (unsafe)
    hex("bb0026 59 1b 1c 1d b70029 b60054 b80034 ac"), // MovementHelper.isWater(chunk.getBlockState(pos))
  ]);
  const start = original.indexOf(hex("0002 001a 001b 0002 0040 00000079"));
  assert(start > poolEnd);
  const attr = Buffer.concat([
    hex("0006 0004 0000"), u2(code.length), code, hex("0000 0002"),
    // Same locals, one stack item at offsets 14 (ServerLevel) and 38 (LevelChunk).
    hex("0043 0000000a 0002 4e 07 002b 57 07 0053"),
    hex("0041 00000006 0001 0000 005a"), // line 90
  ]);
  return Buffer.concat([original.subarray(0, 8), u2(85), original.subarray(10, poolEnd), extra,
    original.subarray(poolEnd, start + 10), u2(0), u2(attr.length), attr, original.subarray(start + 14 + 121)]);
}
