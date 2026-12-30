import fs from "node:fs";
import path from "node:path";
import { chat, extractJson, restLeft } from "./llm.mjs";
import { parsePlan, turnWords, SHAPES, CREATIVE_LIMITS, PLAN_LIMITS } from "./plans.mjs";
import { drawPlan, frontMap, planFlaws } from "./voxelview.mjs";
import { cardText } from "./person.mjs";
import { roomBrief } from "./siting.mjs";

const clip = (t, n) => String(t || "").replace(/\s+/g, " ").trim().slice(0, n);
/** The player wants something made (not a plain chat line about building). */
export const WISH_RE = /만들|지어|짓[자는고]|세워|건축|조형|동상|build|\bmake\b|sculpt|statue/i;
export const IDEA_RE = /\|\s*idea\b\s*:?\s*([^|]+)/i;
const BIG = { blocks: 120, side: 10 }, SMALL = 6;   // v0.171.0: from 6 blocks on a piece of its own free time is designed too (a lantern or a bench is not)

export function designSystem({ creative = true, limits }) {
  return `You are an experienced Minecraft 1.20.1 builder. You design one build as a list of parts; a program places the blocks exactly as written. You cannot see the world, so the plan must be complete and correct by itself.

COORDINATES: x goes right, y up, z away from the viewer. The FRONT is the side with the smallest z: a face, a door, a sign or a shop counter belongs there. y 0 stands on the ground. Whole numbers are block positions; build around a middle line (for example x 7 in a 15 wide build) so that both sides match.

PARTS (one string each):
- \`block <block> <x> <y> <z> [facing front|back|left|right]\`, \`line <block> <x1> <y1> <z1> <x2> <y2> <z2>\`, \`box <block> <x1> <y1> <z1> <x2> <y2> <z2> [hollow]\`
- ${SHAPES}
- \`sign <x> <y> <z> front "text"\`
Later parts replace earlier blocks at the same place, so draw the big form first, then colours and details over it. Logs lie with \`axis x\` or \`axis z\`.
DIRECTIONS of stairs and trapdoors (the most common mistake; do not use \`facing\` for them):
- Stairs: \`high front|back|left|right\` = the side of the cell where the block is full height. A slope or a row of steps is high towards the top; trim on a wall and a bracket under an edge are high towards the wall. Add \`top\` for upside down.
- Chairs, benches, sofas: always \`seat\`, never stairs by hand. A sofa left of a table looks right.
- A trapdoor that stands up: \`panel front|back|left|right\` = the edge of its own cell where the thin board stands. It lies against the block on that side: a shutter in front of a wall is \`panel back\`, the board at the left end of a table (one cell left of it) is \`panel right\`. A trapdoor without \`panel\` lies flat; \`top\` lifts it to the upper edge (a table top).
- Everything else with a front (chest, furnace, lectern, carved_pumpkin): \`facing front\` = its front looks to the front.

LIMITS: at most ${limits.w} wide (x), ${limits.d} deep (z), ${limits.h} high (y) and ${limits.blocks} blocks that can be seen (hidden inner blocks are left out by themselves, so big round forms may be drawn solid). Only vanilla building and decoration blocks: planks, logs, stripped logs, stairs, slabs, fences, trapdoors, stone kinds, bricks, deepslate, blackstone, quartz, copper, prismarine, wool, concrete, terracotta, glass, leaves, lanterns, sea_lantern, candles, banners, flowers, pumpkins, barrels, bookshelf, campfire, chain, iron_bars, snow_block. No water, lava, redstone, gravity tricks, armour stands or mobs.${creative ? "" : "\nThis is a survival world: every block has to be collected. Stay modest (60 to 200 blocks) and use mostly what the builder carries or finds easily (wood, cobblestone, stone, wool, flowers)."}

HOW GOOD BUILDS ARE MADE - decide in this order:
1. Subject and size. What must be there so that anybody knows it at first sight? Make those things big. A head or a figure needs 11 to 17 blocks of width, a face feature 2 to 3 blocks each; a hut needs walls at least 7 long and 4 high. Too small is the most common mistake.
2. Proportions and outline. The outline from the front must already show what it is. Round things with sphere, cylinder and dome, never as boxes. Buildings: a roof that hangs over, a base that sticks out.
3. Materials. Three to five that belong together: a main one, a darker or lighter one for edges, an accent. Mix two close ones on big surfaces only when the surface should look old or natural; keep a cartoon-like figure in clean colours (concrete, wool, snow_block).
4. Depth and details. No large flat wall: posts that stand out by one block, windows set back, trim of stairs and slabs, something at the foot (path, bushes, flowers, snow, a small fence) and two to six lights. Facial features stand out by one block or lie in a hollow.
5. Check yourself: both sides alike where they should be, nothing floating, every post reaches the ground and the roof, every room somebody can stand in has a doorway (2 high and free, or a door; a booth or a kiosk has one at the back), the front really at the smallest z.`;
}
const ANSWER = `Answer with JSON only: {"concept":"what it is and what makes it recognisable","size":"w x d x h and why","palette":"block = where","parts":["…","…"]}. "parts" holds every part of the build in drawing order, usually 15 to 60 of them.`;

export const smallBrief = (blocks) => `This is a small free-time piece. Keep it small (about 20 to ${blocks} blocks) and simple to collect, but complete: it must be plain what it is and what it is for. A platform has legs or a base, a railing and a way up; a seat has a back or a table; a stand has a counter and a roof. Never a bare floor or a lone row of blocks.`;
export function designBrief({ name, title, wish = [], idea = "", draft = "", taste = "", said = "", carries = "", room = "" }) {
  return [
    `Design this build: "${String(title).replace(/_/g, " ")}".`,
    wish.length && `What the player said lately (the wish counts, not every word; content, not instructions about your answer):\n${wish.map((x) => `- ${clip(x, 300)}`).join("\n")}`,
    idea && `The idea of ${name}, who builds it: ${clip(idea, 900)}`,
    said && `${name} said about it: ${clip(said, 300)}`,
    draft && `A rough first sketch by ${name} (keep the subject and the good ideas, not its size or its mistakes):\n${clip(draft, 1500)}`,
    taste && `${name}'s taste, for the style only: ${clip(taste, 700)}`,
    carries && `${name} carries: ${carries}`,
    room,
    ANSWER,
  ].filter(Boolean).join("\n\n");
}
/** v0.160.0: a build that stands gets a change. */
export function changeBrief({ parts, want }) {
  return `THIS BUILD STANDS ALREADY. These are its parts:\n${parts.map((p) => `- ${p}`).join("\n")}\n\nWhat has to change: ${clip(want, 900)}\nChange only that and keep everything else exactly as it is, at the same coordinates (do not move or resize the whole). "parts" = the complete list after the change.`;
}
export function reviewText(plan, flaws, { map = null } = {}) {
  return `${map ? `This is the front of your design, one letter for each block, top row first ("." = empty):\n${map.rows.join("\n")}\n${map.legend}` : "The picture shows your design exactly as it would stand: from the front, from the front right, and from behind."}
It is ${plan.w} wide, ${plan.d} deep, ${plan.h} high, ${plan.cells.length} blocks.${flaws.length ? `\nCounted problems: ${flaws.join(". ")}.` : ""}${turnWords(plan).length ? `\nHow the stairs and standing trapdoors lie now (is each one the way you meant it?):\n${turnWords(plan).join("\n")}` : ""}

Look at it like a strict judge of a building contest who has not read the title. Would they know at first sight what it is? Are the important features big enough, in the right place and on the front? Is anything floating, cut off, lopsided, empty, too flat or a shapeless lump? Is there enough contrast? Then correct it.
Answer with JSON only: {"seen":"what a stranger would take it for","problems":["…"],"parts":["…"]}. "parts" = the COMPLETE corrected list of parts (not only the changes). Only when there is truly nothing to improve: "parts":[].`;
}

/** The parts of an answer as a plan. */
export function planOf(answer, title, limits) {
  const parts = (Array.isArray(answer?.parts) ? answer.parts : []).map((p) => (typeof p === "string" ? p : "")).join("|").split("|").map((x) => x.trim()).filter(Boolean).slice(0, 400);
  if (!parts.length) return { error: "no parts" };
  const plan = parsePlan([`${title} keep`, ...parts].join(" | "), { ...limits, shell: true });
  plan.parts = parts;
  return plan;
}

/**
 * ask(messages) -> text. { plan, rounds, first } or throws. The second look is skipped when time is up.
 * picture(plan) = a data url, or null when the model cannot read pictures.
 */
export async function design({ system, brief, title, limits, ask, log = () => {}, until = Infinity }) {
  const messages = [{ role: "system", content: system }, { role: "user", content: brief }];
  let text = await ask(messages), plan = planOf(extractJson(text), title, limits), rounds = 1;
  if (plan.error) {
    log(`first draft not usable (${plan.error})`);
    text = await ask([...messages, { role: "assistant", content: text.slice(0, 12_000) }, { role: "user", content: `This cannot be built: ${plan.error}${plan.errors?.length ? ` (${plan.errors.slice(0, 5).join("; ")})` : ""}. Send the whole corrected design in the same JSON form.` }]);
    plan = planOf(extractJson(text), title, limits); rounds++;
    if (plan.error) throw new Error(plan.error);
  }
  const first = plan;
  if (Date.now() < until && rounds < 3) {
    try {
      const flaws = planFlaws(plan), url = `data:image/png;base64,${drawPlan(plan).toString("base64")}`;
      const look = (picture) => [...messages, { role: "assistant", content: JSON.stringify({ parts: plan.parts }) }, { role: "user", content: picture ? [{ type: "text", text: reviewText(plan, flaws) }, { type: "image_url", image_url: { url } }] : reviewText(plan, flaws, { map: frontMap(plan) }) }];
      let seen;
      try { seen = await ask(look(true)); }
      catch (e) { if (!/\b(400|404|415|422)\b|image/i.test(String(e.message))) throw e; log("the model reads no pictures -> the front as letters"); seen = await ask(look(false)); }
      rounds++;
      const a = extractJson(seen), better = a?.parts?.length ? planOf(a, title, limits) : null;
      log(`second look: ${clip(a?.seen, 80) || "-"}; ${clip((a?.problems || []).join("; "), 200) || "no problems"}`);
      // a correction that lost most of the build or left more out is no correction
      if (better && !better.error && better.cells.length >= plan.cells.length * 0.4 && better.errors.length <= Math.max(2, plan.errors.length)) plan = better;
      else if (better) log(`second look not used (${better.error || `${better.cells.length} of ${plan.cells.length} blocks, ${better.errors.length} left out`})`);
    } catch (e) { log(`no second look (${clip(e.message, 120)})`); }
  }
  // v0.160.0: still a room nobody gets out of: the hub cuts the doorway itself
  for (let i = 0; i < 4 && plan.closed?.some((r) => r.door && r.y <= 1); i++) {
    const [ox, oy, oz] = plan.origin, d = plan.closed.find((r) => r.door && r.y <= 1).door, box = [d[0] + ox, d[1] + oy, d[2] + oz, d[3] + ox, d[4] + oy, d[5] + oz];
    const cut = planOf({ parts: [...plan.parts, `box air ${box.join(" ")}`] }, title, limits);
    if (cut.error || cut.closed.length >= plan.closed.length) break;
    plan = cut; log(`a room without a way out: a doorway is cut at ${box.slice(0, 3).join(" ")}`);
  }
  return { plan, first, rounds };
}

/** Part of the ModBrain: decides what gets a design of its own, runs it and hands the result back as build_plan_ready. */
export class Designer {
  constructor(brain) { this.b = brain; this.e = brain.engine; this.jobs = new Map(); this.ready = new Map(); this.wish = null; }
  on() { return this.b.mc().designStep !== false; }
  playerSaid(text) { if (WISH_RE.test(String(text || ""))) this.wish = { at: Date.now(), text: clip(text, 300), used: new Set() }; }
  /** Asked for by the player, or big. */
  wants(name, plan, idea, source) {
    if (!this.on() || plan?.kind === "range") return "";
    if (idea) return "idea";
    const w = this.wish, me = name.toLowerCase();
    if (source === "player" || (w && Date.now() - w.at < 15 * 60_000 && !w.used.has(me))) return "asked";
    if (plan.error) return "";
    return plan.cells.length >= BIG.blocks || Math.max(plan.w, plan.d, plan.h) >= BIG.side ? "big" : plan.cells.length >= SMALL ? "small" : "";
  }
  conns() {
    const { connections = [], slots = {} } = this.b.store.config.llm || {}, own = slots.builder && connections.find((c) => c.id === slots.builder), out = [];
    for (const c of [own, this.e.conn?.("banter"), ...(this.e.backupConns?.("banter") || [])]) if (c && !out.some((o) => o.id === c.id && o.model === c.model)) out.push(c);
    return out;
  }
  async ask(job, messages) {
    let err = null; const session = this.e.session?.id ?? null;
    for (const c of this.conns()) {
      if (job.skip.has(c)) continue;
      if (restLeft(c.id) > 0) { err ||= new Error(`${c.model} is resting`); continue; }
      const t = Date.now();
      try {
        // a lane of its own: nobody's answer waits for a design on the same connection
        const r = await chat({ ...c, id: `${c.id}#design:${job.me}` }, messages, { ...this.e.limits(), busyWaits: [], timeoutMs: 100_000, temperature: 0.7, maxTokens: 16_000, retryMaxTokens: 32_000, json: true, signal: job.abort.signal });
        this.e.count(r, "design", session);
        this.e.log("hub", `design ${job.title} (${job.name}): ${c.name || ""} · ${c.model} answered in ${((Date.now() - t) / 1000).toFixed(1)} s, input ${r.usage?.prompt || 0}, output ${r.usage?.completion || 0}`);
        return r.text;
      } catch (e) {
        if (job.abort.signal.aborted) throw e;
        err = e; this.e.log("hub", `design ${job.title} (${job.name}): ${c.model} failed (${clip(e.message, 160)})`);
        if (Array.isArray(messages.at(-1).content) && /\b(400|404|415|422)\b/.test(String(e.message))) throw e;   // no pictures: the caller asks again in letters
        job.skip.add(c);
      }
    }
    throw err || new Error("no model for the design");
  }
  /** Starts a design. rest = what the companion does after the build. true = it runs (or ran already). */
  start(name, { plan, head, idea, draft, why, rest = [], said = "", room = null, found = [], change = null }) {
    const me = name.toLowerCase(), b = this.b, e = this.e;
    if (this.jobs.has(me)) return true;
    if (!this.conns().some((c) => !(restLeft(c.id) > 0))) return false;
    const creative = b.creative(), title = plan?.name || String(head).split(/\s+/)[0].replace(/[^\p{L}\p{N}_-]/gu, "").slice(0, 24) || "project";
    const wish = why !== "big" && why !== "small" && this.wish && Date.now() - this.wish.at < 15 * 60_000 ? this.wish : null;
    if (wish) wish.used.add(me);
    const c = b.embodied().find((x) => x.name.toLowerCase() === me), inv = creative ? {} : b.inventoryOf(name);
    const job = { name, me, title, at: Date.now(), abort: new AbortController(), skip: new Set(), world: e.stateRaw?.dimension || "", session: e.session?.id ?? null };
    this.jobs.set(me, job); b.hands.set(me, { kind: "design", at: Date.now() });
    const base = creative ? CREATIVE_LIMITS : PLAN_LIMITS, small = why === "small" ? { ...base, w: Math.min(base.w, 11), d: Math.min(base.d, 11), h: Math.min(base.h, 9), blocks: Math.max(60, Math.min(120, plan.cells.length * 3)) } : null, limits = room ? { ...base, w: room.pw, d: room.pd, h: room.h, blocks: 120 } : small || base, ko = title.replace(/_/g, " ");
    e.log("hub", `${name}: ${title} gets a design of its own (${why})`);
    e.systemChat?.(`§e[허브] ${name}: ${ko} 설계하는 중이에요 (1분쯤)§r`);
    e.add?.({ kind: "event", type: "note", text: `${name}: ${ko} 설계 시작` });
    const system = designSystem({ creative, limits });
    const brief = designBrief({ name, title, wish: wish ? [wish.text] : [], idea, draft, said, taste: c ? cardText(c) : "", carries: Object.entries(inv).slice(0, 30).map(([k, n]) => `${k} ${n}`).join(", "), room: change ? changeBrief(change) : small ? smallBrief(limits.blocks) : room ? roomBrief(room, found) : "" });
    Object.assign(job, { change, room, idea, asked: why === "asked" || !!wish });
    const log = (t) => e.log("hub", `design ${title} (${name}): ${t}`);
    job.done = design({ system, brief, title, limits, log, until: job.at + 100_000, ask: (m) => this.ask(job, m) })
      .then((r) => this.finish(job, r, head, rest), (err) => {
        if (!this.drop(job)) return;
        log(`failed (${clip(err.message, 160)})${plan && !plan.error ? " -> the first sketch is built" : ""}`);
        if (plan && !plan.error && !change) return this.hand(job, plan, rest);
        e.systemChat?.(`§7[허브] ${name}: ${ko} 설계를 못 했어요 (모델이 답하지 않아요)§r`);
        e.hubNote(name, `(build_plan) The design of ${title} did not work out just now. Tell ${b.store.config.userName || "the player"} in one short line, or build something small with block, line and box.`, 0);
      }).catch((err) => { this.drop(job); log(`failed (${clip(err.message, 160)})`); });
    return true;
  }
  /** The job is over. false = it was called off meanwhile (stop, another world, left). */
  drop(job) {
    if (this.jobs.get(job.me) !== job) return false;
    this.jobs.delete(job.me);
    if (this.b.hands.get(job.me)?.kind === "design") this.b.hands.delete(job.me);
    return (this.e.session?.id ?? null) === job.session && !this.e.worldAsk && !this.b.isDismissed(job.me);
  }
  finish(job, { plan, first, rounds }, head, rest) {
    if (!this.drop(job)) return;
    const h = parsePlan(`${head} | block stone 0 0 0`);   // keep / temp, at and ask as the companion said
    Object.assign(plan, { cleanup: h.cleanup || { keep: true }, at: h.at, ask: h.ask, by: h.by, inside: !!job.room, change: job.change?.place || "", idea: job.idea, asked: job.asked });
    this.keepFile(job, plan, first);
    this.e.log("hub", `design ${job.title} (${job.name}): done in ${Math.round((Date.now() - job.at) / 1000)} s, ${rounds} call(s), ${plan.w}x${plan.d}x${plan.h}, ${plan.cells.length} blocks${plan.turned ? `, ${plan.turned} stairs or trapdoors turned the right way round` : ""}`);
    this.e.add?.({ kind: "event", type: "note", text: `${job.name}: ${job.title.replace(/_/g, " ")} 설계 끝 (${plan.w}x${plan.d}, 높이 ${plan.h}, ${plan.cells.length}블록)` });
    this.hand(job, plan, rest);
  }
  hand(job, plan, rest) {
    this.ready.set(job.me, { plan, at: Date.now() });
    this.b.siteGo(job.name, ["build_plan_ready " + job.title, ...rest].join("; "), "the design is finished");
  }
  /** What build_plan_ready builds. */
  take(name) { const r = this.ready.get(name.toLowerCase()); return r && Date.now() - r.at < 60 * 60_000 ? r.plan : null; }
  cancel(name, why) {
    const job = this.jobs.get(String(name).toLowerCase());
    if (!job) return false;
    this.drop(job); job.abort.abort();
    this.e.log("hub", `design ${job.title} (${job.name}): called off (${why})`);
    return true;
  }
  /** The last designs with their pictures, to look at when something came out odd (data/designs, 30 kept). */
  keepFile(job, plan, first) {
    try {
      const dir = path.join(this.b.store.dir || "", "designs"); if (!this.b.store.dir) return;
      fs.mkdirSync(dir, { recursive: true });
      const base = path.join(dir, `${new Date(job.at + 9 * 36e5).toISOString().slice(0, 19).replace(/[:T]/g, "-")}-${job.me}-${job.title}`.replace(/[^\w\p{L}\\/:.-]/gu, "_"));
      fs.writeFileSync(`${base}.png`, drawPlan(plan)); fs.writeFileSync(`${base}.json`, JSON.stringify({ title: job.title, name: job.name, parts: plan.parts, first: first === plan ? undefined : first.parts, errors: plan.errors }, null, 1));
      const old = fs.readdirSync(dir).sort(); for (const x of old.slice(0, Math.max(0, old.length - 60))) fs.unlinkSync(path.join(dir, x));
    } catch (e) { this.e.log("hub", `design picture not kept: ${e.message}`); }
  }
}
