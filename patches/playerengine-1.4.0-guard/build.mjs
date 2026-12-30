// Forge 1.20.1 PlayerEngine 1.4.0. Wrap only the per-entity controller, never the world tick.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const hash = b => createHash("sha256").update(b).digest("hex");
const owner = "com/player2/playerengine/PlayerEngineController", name = owner + ".class";
const api = "com/player2/playerengine/automaton/api/";
const cat = (...pieces) => Buffer.concat(pieces.flat());
const u2 = n => Buffer.from([n >> 8, n & 255]);
const words = (...ns) => cat(ns.map(u2));
const byte = (...ns) => Buffer.from(ns);

// Emit a small straight-line method and derive JVM branch offsets, exception
// table and StackMapTable from labels. No changes to the original tick's body.
export function guardParts(first) {
  let next = first;
  const pool = [], fields = [], methods = [];
  const add = (...bs) => { pool.push(cat(...bs)); return next++; };
  const utf = s => add(byte(1), u2(s.length), Buffer.from(s,"ascii"));
  const cls = s => add(byte(7),u2(utf(s)));
  const ref = (op,t,c,n,d) => {
    const pair = add(byte(12),words(utf(n),utf(d)));
    const idx = add(byte(t),words(cls(c),pair));
    return cat(byte(op),u2(idx),t === 11 ? byte(1,0) : byte());
  };
  const call = (n,d="()V") => ref(0xb6,10,owner,n,d);
  const iface = (c,n,d="()V") => ref(0xb9,11,api+c,n,d);
  const get = (n,d) => ref(0xb4,9,owner,n,d);
  const put = (n,d) => ref(0xb5,9,owner,n,d);
  const at = "companionHubFaultAt", delay = "companionHubWaitMs";
  for (const [n,d] of [[at,"J"],[delay,"I"]]) fields.push(words(0x81,utf(n),utf(d),0)); // public transient, per controller
  const run = "companionHub$originalTick", renamed = utf(run);
  const ex = cls("java/lang/RuntimeException");
  const now = ref(0xb8,10,"java/lang/System","currentTimeMillis","()J");
  const integer = n => cat(byte(0x13),u2(add(byte(3),words(n>>>16,n))));
  const self = byte(0x2a), ret = byte(0xb1);
  const code = [], jumps = [], labels = new Map(), frames = [], traps = [];
  let pc = 0;
  const emit = (...bs) => { const buf=cat(...bs); code.push(buf); pc += buf.length; };
  const label = (s, frame="") => { labels.set(s,pc); if(frame) frames.push([pc,frame]); };
  const jump = (op,s) => { jumps.push([pc,s]); emit(byte(op,0,0)); };
  const trace = ref(0xb6,10,"java/lang/Throwable","printStackTrace","()V");
  // An exception in any cleanup must not skip the remaining independent steps.
  function protect(key, ...ops) {
    label(key);
    emit(...ops);
    jump(0xa7,key+"Done");
    label(key+"Catch","catch");
    emit(trace);
    label(key+"Done","same");
    traps.push([key,key+"Catch",key+"Catch"]);
  }
  // Before a failure and after a successful recovery the normal path is one field check.
  emit(self,get(delay,"I"));
  jump(0x99,"tick");
  emit(now,self,get(at,"J"),byte(0x65,0x09,0x94)); // now - fault < 0 (clock changed)
  jump(0x9b,"tick");
  emit(now,self,get(at,"J"),byte(0x65),self,get(delay,"I"),byte(0x85,0x94));
  jump(0x9c,"tick");
  emit(ret);
  label("tick","same");
  emit(self,ref(0xb7,10,owner,run,"()V"));
  label("ok");
  emit(ret);
  label("fault","catch");
  traps.push(["tick","ok","fault"]);
  emit(trace);
  // Escalate for this body only. After three minutes without another exception
  // start back at five seconds. In particular no global stop() or respawn.
  emit(now,self,get(at,"J"),byte(0x65),integer(180000),byte(0x85,0x94));
  jump(0x9c,"first");
  emit(self,get(delay,"I"));
  jump(0x99,"first");
  emit(self,self,get(delay,"I"),byte(0x07,0x68),integer(120000),
    ref(0xb8,10,"java/lang/Math","min","(II)I"),put(delay,"I"));
  jump(0xa7,"reset");
  label("first","same");
  emit(self,integer(5000),put(delay,"I"));
  label("reset","same");
  emit(self,now,put(at,"J"));
  const task = "Lcom/player2/playerengine/tasks/base/Task;";
  emit(self,byte(1),put("storedTask",task),self,byte(1),put("observedUserTask",task));
  protect("cancel",self,call("cancelUserTask"));
  const baritone = call("getBaritone","()L"+api+"IBaritone;");
  protect("path",self,baritone,iface("IBaritone","getPathingBehavior","()L"+api+"behavior/IPathingBehavior;"),
    iface("behavior/IPathingBehavior","forceCancel"));
  protect("keys",self,baritone,iface("IBaritone","getInputOverrideHandler","()L"+api+"utils/IInputOverrideHandler;"),
    iface("utils/IInputOverrideHandler","clearAllKeys"));
  const controls = "com/player2/playerengine/control/InputControls";
  for (const fn of ["onTickPre","onTickPost"]) protect(fn,self,get("inputControls","L"+controls+";"),ref(0xb6,10,controls,fn,"()V"));
  emit(ret);
  const body = cat(code);
  for (const [from,to] of jumps) body.writeInt16BE(labels.get(to)-from,from+1);
  const except = traps.map(([a,b,h]) => words(labels.get(a),labels.get(b),labels.get(h),ex));
  let last = -1;
  const map = cat(u2(frames.length),frames.map(([pos,type]) => {
    const delta = pos-last-1; last=pos;
    return type==="catch" ? cat(byte(247),u2(delta),byte(7),u2(ex)) : cat(byte(251),u2(delta));
  }));
  const attr = cat(words(5,1,0,body.length),body,u2(except.length),except,words(1,utf("StackMapTable"),0,map.length),map);
  methods.push(cat(words(1,utf("serverTick"),utf("()V"),1,utf("Code"),0,attr.length),attr));
  return {next,pool,fields,methods,renamed};
}

export function fixGuard(original) {
  assert.equal(hash(original),"bad33e003780c0af7fafbaf9b41f9e95d56582d7bd8bf70d681efeebaf9cb56a");
  const bytes = Buffer.from(original), poolEnd=26996, fieldsAt=27004, methodsAt=27454, tick=28471, end=41656;
  assert.equal(bytes.readUInt16BE(8),1463);
  assert.equal(bytes.readUInt16BE(fieldsAt),52);
  assert.equal(bytes.readUInt16BE(methodsAt),97);
  assert.deepEqual(bytes.subarray(tick,tick+6),words(1,428,145));
  const g = guardParts(1463);
  words(2,g.renamed).copy(bytes,tick);
  return cat(bytes.subarray(0,8),u2(g.next),bytes.subarray(10,poolEnd),g.pool,
    bytes.subarray(poolEnd,fieldsAt),u2(52+g.fields.length),bytes.subarray(fieldsAt+2,methodsAt),g.fields,
    u2(97+g.methods.length),bytes.subarray(methodsAt+2,end),g.methods,bytes.subarray(end));
}
