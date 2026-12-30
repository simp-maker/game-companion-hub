// Forge 1.20.1, PlayerEngine 1.4.0. Build the optional kit from a local jar, never modify the source jar.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const hash=b=>createHash("sha256").update(b).digest("hex");
const name="com/player2/playerengine/automaton/utils/ToolSet.class";
const u2=n=>Buffer.from([n>>8,n&255]);
const words=(...ns)=>Buffer.concat(ns.map(u2));
const hex=s=>Buffer.from(s.replaceAll(" ",""),"hex");
const utf=s=>Buffer.concat([Buffer.from([1]),u2(s.length),Buffer.from(s,"ascii")]);

export function fixSnow(original) {
  // calculateSpeedVsBlock(ItemStack, BlockState) has no real world or position.
  // A simulated lookup must not pass null to block extensions (SnowVariant.getRaw).
  assert.equal(hash(original),"3494277f0ebbfa66452777a7a86668628a45270e8b97b0aa553b87067a3d5087");
  const poolEnd=5880, methodsAt=5938, methodsEnd=8227, call=7606;
  assert.equal(original.readUInt16BE(8),342);
  assert.equal(original.readUInt16BE(poolEnd+2),2);
  assert.equal(original.readUInt16BE(methodsAt),11);
  assert.deepEqual(original.subarray(call,call+7),hex("2b 01 01 b6 010e 45"));
  const pool=[];
  function add(...bs) { pool.push(Buffer.concat(bs)); return 341+pool.length; }
  const ref=(tag,...indices)=>add(Buffer.from([tag]),words(...indices));
  function field(owner,fieldName) {
    const cls=ref(7,add(utf(owner)));
    return ref(9,cls,ref(12,add(utf(fieldName)),add(utf("L"+owner+";"))));
  }
  const empty=field("net/minecraft/world/level/EmptyBlockGetter","INSTANCE");
  const zero=field("net/minecraft/core/BlockPos","f_121853_");
  const method=add(utf("companionHub$toolHardness"));
  const descriptor=add(utf("(Lnet/minecraft/world/level/block/state/BlockState;)F"));
  const invoke=ref(10,2,ref(12,method,descriptor));
  // private static float companionHub$toolHardness(BlockState state)
  // return state.getDestroySpeed(EmptyBlockGetter.INSTANCE, BlockPos.ZERO);
  // #270 is the original SRG BlockState.m_60800_ method reference. #333 is Code.
  const code=Buffer.concat([hex("2a b2"),u2(empty),hex("b2"),u2(zero),hex("b6 010e ae")]);
  const helper=Buffer.concat([words(0x000a,method,descriptor,1,333,0,12+code.length,3,1,0,code.length),code,words(0,0)]);
  // Equal-length replacement preserves existing branches, stack maps and debug tables.
  const replace=Buffer.concat([hex("2b b8"),u2(invoke),hex("00 00")]);
  return Buffer.concat([original.subarray(0,8),u2(342+pool.length),original.subarray(10,poolEnd),...pool,
    original.subarray(poolEnd,methodsAt),u2(12),original.subarray(methodsAt+2,call),replace,
    original.subarray(call+6,methodsEnd),helper,original.subarray(methodsEnd)]);
}
