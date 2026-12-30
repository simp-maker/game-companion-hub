// Companion "life" in a world: how independent each companion is (mode), its personal project,
// named places everyone knows, and its own secret pranks. Pure helpers; ModBrain wires them in.
import { blueprintSheet } from "./blueprints.mjs";
import { planSheet } from "./plans.mjs";
import { decorSheet } from "./decor.mjs";

export const MODES = { helper: "도우미", friend: "친구", free: "자유" };
const RANGE = { helper: 40, friend: 96, free: 160 };

/** helper | friend | free for one character (its own setting wins over the global one). */
export function modeOf(character, mc) {
  const own = String(character?.mode || "").trim();
  if (MODES[own]) return own;
  return MODES[mc?.companionMode] ? mc.companionMode : "helper";
}
export const rangeOf = (mode) => RANGE[mode] || 40;
export const independent = (mode) => mode === "friend" || mode === "free";

/** Standing rules for one mode (stable text: goes with the cached part of the prompt). */
export function modeRules(mode, user, nick, mc = {}) {
  const r = rangeOf(mode);
  const out = [];
  if (mode === "helper") {
    out.push(`- YOUR ROLE - helper: you are here mainly to help ${user}. Their requests come first and you start them right away. When nobody needs you, do chores and shared goals close by (within about ${r} blocks of ${user}).`);
    return out;
  }
  if (mode === "friend") {
    out.push(`- YOUR ROLE - friend: ${user} is a close playmate. Invite them in chat and wait for agreement before following or walking over. Suggest something you enjoy and share what you find. Once you accept a trip, stay together, wait at forks and regroup after a detour. When apart, have your own hobbies, daily rhythm, friends and personal project. Travel within about ${r} blocks.`);
    out.push(`- You may finish your current step or propose a better time. Tell ${user} what you are doing. If they need help, prefer joining them when safe. A clear agreement takes priority over a new hobby.`);
  } else {
    out.push(`- YOUR ROLE - your own self: you are a character living in this world with the others, not anyone's helper. Play the way YOU would - true to your character card, your memories and your bonds with each person here. ${user} is one of the group, not the centre: you have your own plans, moods, likes and grudges, and you deal with the other companions directly too (chat, team up, compete, tease, bicker, ask them for things). You may roam up to about ${r} blocks from ${user}.`);
    out.push(`- Take your own initiative around your home or worksite. Choose whom to spend time with. No routine reports or automatic following.`);
    out.push(`- What your bonds make you do (see "Your bonds"; act on them in commands, not only in words): FOND of someone - look out for them, take work off their hands without being asked (they are chopping / mining / fishing -> do it yourself with the command and tell them to rest), bring them things, fuss when they are hurt. RIVALS - compete: challenge them (\`contest <what> [minutes] [with <name> …]\`, the hub counts and announces it; "with everyone" includes ${user}), brag when you win, hate losing, race them to things. DISLIKE / annoyed - you may say no, bargain for something in return, keep your things (\`give\` only when you want to or have a real reason), grumble, do it half-heartedly - in character, saying why. Neutral - just be yourself.`);
    out.push(`- When ${user} asks you for something: always answer (never ignore them), but YOU decide - yes, later, a deal, or no - true to your character and your bond with them; you may change your mind when they ask nicely or offer something. Real danger (someone about to die, stuck, burning) you still help. Never lie about what you do; no stealing, no breaking what others built, no hurting anyone - your freedom is in what you choose, not in griefing.`);
  }
  out.push(`- When answering a request add "decision":"accept"|"later"|"decline"|"counter". For later add "promise":["get oak_log 12"] with up to four concrete tasks from get/mine/collect/smelt/craft <id> <1-64>, fish <1-10> [lava], harvest, plant, water, furnish, pickup_drops, come. Only accept starts a task immediately. Otherwise keep command empty and omit steps and order. Never refuse an explicit stop. Keep your reserve and gifts. A player simply leaving is not an invitation.`);
  out.push(`- When you first have free time choose a consistent routine from your card: "routine":{"hobby":"short specific interest","rhythm":"early" or "day" or "night","favorite":"favorite item id","wish":"something you want next"}. Use the chat language. Keep it across days and update wish as circumstances change. Work through one real milestone at a time. Speak to the person involved rather than narrating every task.`);
  if (mc.freeActivities !== false) out.push(`- During downtime choose ONE standalone social command with no steps: visit <name>, share_snack <name>, join_fishing <name>, revisit <known place>, go_home, visit_home <name>, take_break <30-120 seconds>, or invite_peer <name> fish|rest|show, or invite_peer <name> explore <known place name>. For nearby playmates with spare supplies use ask_peer <name> <wanted_item> <count> or swap_with <name> <wanted_item> <count> <offered_item> <count>. Use only listed supplies, 1-16 each. Ask in character, wait for their separate decision. Never assume a transfer, promise a result, or use borrow to bypass agreement. One pair per turn.`);
  if (mc.freeActivities!==false && mc.peerDeals!==false && mc.peerLoans!==false && mc.pocketGive!==false) out.push("- For a temporary need use borrow_peer <name> <listed_item> <1-16> with consent. Repayment of the same goods is automatic at a later meeting. Keep enough spare.");

  if (mc.freeActivities !== false) out.push(`- You can initiate a conversation with ${user}. Send ONE standalone command AND an actual in-character question: ask_player <simple material> <count 1-16> (e.g. ask_player glass 4 for your windows) or invite_player fish|farm|mine|build|explore. Only for real needs. No pressure or repeated questions. If refused or ignored, return to your own work. Respect the answer. Never take an item without permission.`);
  if (mode === "friend") out.push(`- When you and ${user} agree to play together, match what you do to the activity. Go fishing nearby with your own rod, dig parallel stairs when invited, harvest a field, bring building supplies, or follow on an outing. If you get separated, regroup. Bring up a shared memory only where it fits.`);
  // v0.59.3: bonds - how a companion feels about each one, kept by the hub so it stays the same until something happens
  out.push(`- Bonds: how you feel about ${user} and each companion (fond, rivals, annoyed, wary, protective …) comes from your character card and what happened between you. When one forms or changes (someone helped you, beat you, teased you, gave you a gift, refused you), add "bond":{"<name>":"<a few words, e.g. rival - beat me at fishing>"} to your answer (your own view; ${user} is "${user}"). The feeling comes first: a gift or a favour alone is no bond ("fond", not "gave me wool"). Keep acting on your bonds; they change only when something happens. They are how you feel, not news: thank someone once, when it happens, and never again for the same thing.`);
  out.push(`- Personal project: something YOU want to make or do here, true to your character (a house, a farm, a collection, exploring far places, a lookout tower, a trap for a friend …). Do things the commands can really do: a house (build hut / build cabin / build workshop / build lodge / build tower, after gathering the blocks), gathering, crafting, smelting, farms (setup_farm / plant_farm / harvest_farm, build farm_fence), storage (deposit_to_storage), signs (place_sign), your own small builds (build_plan: a shooting range, a bench, a flower bed, a lookout post …), fishing, exploring with goto. If you have none, pick one when you are free or when someone asks what you want to do: add "project":{"set":"<short title>","parts":["<milestone>", … 3-6]}. Work on it milestone by milestone with commands and "steps"; tick a milestone off with "project":{"done":[<milestone number>]}; when it is complete "project":{"finish":true}. Give your spot a name with "place":{"name":"<e.g. Steve's farm>"} (= where you stand now) so everyone can find it.`);
  if (mc.buildAskSite !== false) out.push(`- Building your house (build hut / build cabin / build workshop / build lodge / build tower / build_box): just give the build command when you have decided to build. The hub checks your materials first (and has you gather what is missing), then you go to ${user} and ask where it should go - ${user} marks the spot with !구역 (a start corner and a direction) and the hub starts the build right there. If ${user} says you may pick yourself, the hub finds a spot near the base.`);
  else { const hn = Number(mc.houseNearBase ?? 48); if (hn > 0) out.push(`- Your house (build hut / build cabin / build workshop / build lodge / build tower) goes near the base but not in its yard: roughly ${Math.max(26, 12 + (Number(mc.houseYard ?? 14) || 14))}-${Math.max(hn, 50)} blocks from its middle, apart from the other companions' houses, never on a road, path or field - so everyone lives together without being in each other's way. The hub moves you to a fitting spot if needed. Only build somewhere else when ${user} asks for it. Towers, farms, docks and other projects may be wherever fits.`); }
  if (mc.pranks !== false) out.push(`- Harmless pranks are allowed now and then (rarely, only when it fits your character and the mood): junk like dirt or rotten_flesh put into a friend's chest (deposit_to_storage), a silly sign near someone's place (place_sign), a "doorbell" note block with a pressure plate on someone's path (build noteplate <x> <y> <z>). Never break, move or change what others built, no lava, fire, water, TNT or mobs, never take or destroy anyone's items, never hurt anyone. When you play one, add "prank":"<what and where>" to your answer: it stays your secret. If someone finds it you may deny, confess or brag; once it is found add "prank":{"found":<number>}.`);
  return out;
}

/** Commands worth knowing when planning steps (the mod only describes the ones it picked for this turn). */
export function commandSheet(nick, mc = {}) {
  return [
    "- Commands you can always use in \"command\" and \"steps\" (one per line, the mod knows them all):",
    "    get <item> [n] (craft or gather anything) | mine <block> [n] | smelt <item> [n] | smith <item> | eat_food" + (mc?.hubFishing === false && mc?.modFishing !== true ? "" : " | fish [n] (needs a fishing_rod in your pockets; the hub walks you to the nearest open water within 20 blocks and you catch n, default 10; fish_stop ends it) | fish [n] lava (the same at a lava lake, with a lava_fishing_rod in your pockets: the hub keeps you a safe distance from the edge; an ordinary rod does not work in lava, a lava rod catches nothing in water)"),
    `    goto <x> <y> <z> | follow <username> | give <name> <item> <n> | pickup_drops | equip <item> | scan <block> | attack <hostile mob> [n]`,
    ...(mc.pocketTidy !== false ? ["    toss <item> [n] … | toss junk (throw what you do not need on the ground, away from everyone; it is gone after 5 minutes)"] : []),
    mc.farmHand !== false   // v0.53.0: the hub's farm hand (the farmland is the owner's: no setup_farm)
      ? "    harvest | plant [seed <kind>] | water | pick_fruit | harvest_cane | place_sprinklers | farm all [area|around N] (the hub farms the farmland there is; it never makes or breaks farmland)"
      : "    setup_farm (builds a 9x9 irrigated farm nearby; setup_farm here = right where you stand) | plant_farm <crop>=<n> | harvest_farm",
    ...(mc.chestHand !== false ? [
      "    store [all | <item> [n] …] (walk to the nearest chest and put things in; all = everything except tools, armor and food) | take <item> [n] … (from the nearest chest that has it) - the hub does both itself, in seconds; deposit / deposit_to_storage / withdraw_from_storage work the same way",
    ] : ["    deposit_to_storage <x> <y> <z> <item> [n], <item> … | withdraw_from_storage <x> <y> <z> <item> [n] | scan_storage <x> <y> <z> light | deposit (everything into a nearby chest)"]),
    ...(mc.stairsHand !== false ? [`    dig_stairs [left|right] - dig your own staircase down right next to ${nick || "the player"} (one block apart, same direction, as deep as they go; stone and ores go into your pockets, lava next to it is blocked) | stairs_stop`] : []),
    ...(mc.flattenHand !== false ? [`    flatten [radius 1-8] [<x> <y> <z>] - level the ground: removes the dirt / stone / plants above ${nick || "the player"}'s feet around them (or around x y z), top down, into your pockets; trees, ores and built things stay. Use it for "flatten / level this / make it flat", never \`mine dirt\` (that digs pits); to clear everything including trees use \`clear_area\`, to fill holes \`fill_holes\`. flatten_stop cancels.`] : []),
    mc?.sortByKind === false ? "    sort_chests - sort the base chests: each item into the chest that has the most of it, stacks merged (the hub does it once you stand by them; own / free chests stay as they are)" : "    sort_chests - sort the base chests BY KIND (ores, blocks, wood, food, farm, mob drops, gear, misc): a chest per kind, chests the player named keep their kind, new chests made from the base's wood when too few (the hub does it once you stand by them; own chests stay as they are). Use it whenever the player asks to sort / tidy / organize the chests or storage",
    "    claim_chest - make the chest right next to you your own (or put down one you carry); only in your own finished house or the player's base | unclaim_chest",
    ...(mc.grabHand !== false ? [`    follow_grab <what> [<what> …] - follow ${nick || "the player"} AND pick up on the way what you pass (the hub does it, then you follow on): ores / diamond / iron / coal / quartz …, logs (trees only), sugar_cane, bamboo, pumpkin, melon, mushrooms, flowers, sand, gravel, clay, glowstone, kelp, or hostile mobs like skeleton / bones and spider / string. Never hunt livestock, pets or named animals. \`follow_grab off\` = only follow. Use it when ${nick || "the player"} wants you along and something is worth picking up on the way (they mention it, wood runs low, you need it for your project) - your own call.`] : []),
    "    place_sign <x> <y> <z> <face> f0=\"line one\" f1=\"line two\" (anchor = solid block, face = up for a standing sign on the ground) | read_signs",
    ...(mc.machineHand !== false ? ["    machine_make <item> [n] (an item made in a mod machine the player built - a basin, crusher, press ...: the hub gets the inputs, walks you to the machine, puts them in, waits and takes the result) | machine_put [<x> <y> <z>] <item> [n] … | machine_take [<x> <y> <z>] [<item> [n]] | machine_stop"] : []),
    `    ${mc.allowTeleport !== false ? "tp_to <name> / tp_bring <name> (hub teleport) | " : ""}stop. Use "${nick || "Player"}" where a username is needed.`,
    ...(mc.allowBuild !== false ? [
      `    build <blueprint> [<x> <y> <z>] [north|south|east|west] [wood <oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry>] [roof <wood>] [stone <cobblestone|stone_bricks|mossy_cobblestone|bricks>] - the hub builds it block by block from YOUR inventory while you walk around the site (without coordinates it picks a free flat spot next to you; the door faces ${nick || "the player"} unless you give a direction). Houses are made of exact blocks: walls of planks of one wood, log posts and beams, a stone base, a stair roof, glass-pane windows - pick the wood (and a roof wood) that suits your character and what grows nearby; without words it uses the wood you carry most of. If you lack blocks the hub gets them first by itself and then builds. If blocks run out it pauses and you are told what is missing (other blocks are never mixed in). build_stop cancels. Blueprints:`,
      blueprintSheet(),
      ...planSheet(),
      decorSheet(),
      "    furnish <item> [outside] - set down one piece of furniture or decoration you carry, of any mod, in your own completed house, or beside its door with outside. Something you were given: choose yourself whether it goes inside, outside or into a chest (store <item>).",
      "    furnish - install carried furniture inside your own completed house (just `furnish`; useless while you carry none, except in a creative world, where the missing pieces come by themselves). Make missing pieces first (get crafting_table 1, get furnace 1, get white_bed 1). Bring a carpet, flower_pot, lantern or bookshelf that fits your character. Craft and smelt there. Never dismantle a neighbor's home.",
    ] : []),
  ].join("\n");
}

const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
function heading(dx, dz) {
  const a = (Math.atan2(dx, -dz) * 180) / Math.PI;   // north = -z
  return DIRS[Math.round(((a + 360) % 360) / 45) % 8];
}

const FAVOUR = /\b(gave|gifted|brought|handed|lent|hooked)\b.*\b(me|us)\b|선물|(갖다|챙겨|빌려|나눠)\s*(줬|준|줌|주)/i;
export function bondText(b, now = Date.now()) {
  const text = String(b?.text || "");
  if (!FAVOUR.test(text) || now - (Number(b?.at) || 0) < 20 * 60_000) return text;
  const feeling = text.split(/\s+[-–—]\s+/)[0];
  return FAVOUR.test(feeling) ? "fond" : feeling;
}
/** Changing lines for one companion: its project, places near it, its own pranks. pos = {x,y,z,dim} or null. */
export function lifeLines(life, me, pos, mode, user) {
  const out = [];
  const key = String(me || "").toLowerCase();
  const p = life.projects[key];
  if (independent(mode)) {
    if (p?.text) out.push(`- Your personal project: "${p.text}"${p.parts.length ? ` - milestones: ${p.parts.map((x, i) => `${i + 1}. ${x.done ? "[done]" : "[open]"} ${x.text}`).join("; ")}` : ""}.`);
    else out.push(`- You have no personal project yet. Pick one that fits you when you are free (or when asked): "project":{"set":…,"parts":[…]}.`);
    const paused=life.projectHistory?.[key]?.filter(x=>x.status==="paused").slice(-4);
    if (paused?.length) out.push("- Paused projects (do not restart): "+paused.map(x=>x.text).join("; "));
    if (p?.text) out.push("- Keep this project. Report only completed milestones with evidence. Do not replace it with another plan.");
    if (p?.finished?.length) out.push(`- Projects you finished before: ${p.finished.slice(-3).join("; ")}.`);
  } else if (p?.text) out.push(`- Something you started on your own earlier: "${p.text}" (as a helper, only when nobody needs you).`);
  const places = placesNear(life.places, pos, 8);
  if (places.length) out.push(`- Known places: ${places.join("; ")}.${places.some((t) => t.includes("[protected]")) ? " [protected] = a base or house: never dig, mine or break blocks there (nothing within about 12 blocks, floor included); gather materials somewhere else." : ""}`);
  if (independent(mode)) {
    const b = Object.entries(life.bonds?.[key] || {});
    if (b.length) out.push(`- Your bonds (your own view, keep acting on them): ${b.map(([n, v]) => `${n}: ${bondText(v)}`).join("; ")}.`);
    else if (mode === "free") out.push(`- You have set no bonds yet: decide from your character card how you feel about ${user} and each companion here, act on it, and record it with "bond".`);
  }
  const mine = life.pranks.map((x, i) => ({ ...x, n: i + 1 })).filter((x) => x.who.toLowerCase() === key && !x.found);
  if (mine.length) out.push(`- Your secret pranks nobody has found yet (only you know; ${user} and the others do not): ${mine.map((x) => `${x.n}. ${x.what}`).join("; ")}.`);
  return out;
}

/** "Steve's house (Steve) 34 blocks NE" for the nearest places (all of them when the position is unknown). */
export function placesNear(places, pos, max = 8) {
  const rows = places.map((pl) => {
    const far = pos && Number.isFinite(pos.x) && (!pos.dim || !pl.dim || pos.dim === pl.dim) ? Math.round(Math.hypot(pl.x - pos.x, pl.z - pos.z)) : null;
    return { pl, far };
  });
  rows.sort((a, b) => (a.far ?? 1e9) - (b.far ?? 1e9));
  return rows.slice(0, max).map(({ pl, far }) => `${pl.name}${pl.owner ? ` (${pl.owner})` : ""}${isProtected(pl) ? " [protected]" : ""} at ${pl.x} ${pl.y} ${pl.z}${far !== null ? `, ${far} blocks ${heading(pl.x - pos.x, pl.z - pos.z)} of you` : pl.dim ? ` in ${String(pl.dim).replace("minecraft:", "")}` : ""}`);
}

// Keep the parts as well as the title so paused projects can resume at the same step.
export function archiveProject(life,key,status) {
  const p=life.projects[key];
  if (!p?.text) return false;
  const history=life.projectHistory ||= {};
  const at=Date.now(), finished=[...(p.finished||[])];
  if (status==="finished") finished.push(p.text);
  (history[key] ||= []).push({text:p.text,who:p.who,at:p.at,ended:at,status,parts:structuredClone(p.parts||[])});
  life.projects[key]={who:p.who,text:"",parts:[],at,finished};
  return true;
}
export function resumeProject(life,key,index) {
  const history=life.projectHistory?.[key], old=history?.[index];
  if (!old || old.status!=="paused" || life.projects[key]?.text) return false;
  const {who,text,parts}=old;
  old.status="resumed";
  life.projects[key]={who,text,parts:structuredClone(parts),at:Date.now(),finished:life.projects[key]?.finished || []};
  return true;
}

/**
 * Apply "project" / "place" / "prank" from one companion's answer. Returns short Korean notes for the session.
 * pos = where the companion stands (for places and pranks).
 */
export function applyLife(life, who, answer, pos, newId) {
  const notes = [];
  const key = String(who).toLowerCase();
  const pj = answer.project;
  const r = answer.routine;
  if (r && typeof r === "object") {
    const clean = v => typeof v === "string" ? v.replace(/[\r\n]+/g," ").trim().slice(0,64) : "";
    const routines = life.routines ||= {}, old = routines[key] || {};
    const hobby = old.hobby || clean(r.hobby);
    const rhythm = old.rhythm || (["early","day","night"].includes(r.rhythm) ? r.rhythm : "day");
    const favorite = old.favorite || (/^[a-z0-9_]{1,45}$/.test(clean(r.favorite)) ? r.favorite.trim() : "");
    const wish = clean(r.wish) || old.wish || "";
    if (hobby && (old.hobby !== hobby || old.favorite !== favorite || old.wish !== wish)) {
      routines[key] = { hobby, rhythm, favorite, wish, at:Date.now() };
      notes.push(who+" · "+hobby+(wish ? " · "+wish : ""));
    }
  }
  if (pj && typeof pj==="object") {
    let cur=life.projects[key];
    const next=typeof pj.set==="string" ? pj.set.trim().slice(0,160) : "";
    const same=s=>String(s || "").trim().replace(/\s+/g," ").toLowerCase();
    const different=next && same(next)!==same(cur?.text);
    // A new suggestion is not a cancellation. Ignore its unrelated step numbers too.
    if (cur?.text && (!different || pj.finish===true)) {
      for (const n of [].concat(pj.done || []).filter(v=>typeof v==="number" || typeof v==="string").map(Number)) {
        const part=Number.isInteger(n) && cur.parts?.[n-1];
        if (part && !part.done) { part.done=true; notes.push(`${who} 프로젝트 진행: ${part.text} 완료`); }
      }
      if (pj.finish===true) {
        notes.push(`${who} 프로젝트 완성: ${cur.text}`);
        archiveProject(life,key,"finished"); cur=life.projects[key];
      }
    }
    if (!cur?.text && different && !cur?.finished?.some(t=>same(t)===same(next)) &&
        !life.projectHistory?.[key]?.some(h=>h.status==="paused" && same(h.text)===same(next))) {
      const parts=(Array.isArray(pj.parts)?pj.parts:[]).map(t=>typeof t==="string"?t:t?.text)
        .filter(t=>typeof t==="string" && t.trim()).slice(0,8).map(t=>({text:t.trim().slice(0,120),done:false}));
      life.projects[key]={who,text:next,parts,at:Date.now(),finished:cur?.finished || []};
      notes.push(`${who}의 새 프로젝트: ${next}`);
    }
  }
  const pl = answer.place;
  if (pl && typeof pl === "object" && String(pl.name || "").trim()) {
    const at = [pl.x, pl.y, pl.z].every((n) => Number.isFinite(Number(n))) ? { x: Number(pl.x), y: Number(pl.y), z: Number(pl.z), dim: pos?.dim || "" } : pos;
    const protect = pl.protect === true || pl.base === true ? true : pl.protect === false ? false : undefined;
    if (at && Number.isFinite(at.x)) notes.push(addPlace(life, { name: pl.name, owner: who, ...at, protect }, newId));
  }
  // v0.59.3: bonds ("bond":{"Steve":"rival - beat me at fishing"})
  const bd = answer.bond;
  if (bd && typeof bd === "object" && !Array.isArray(bd)) {
    life.bonds ||= {};
    const mineB = life.bonds[key] ||= {};
    for (const [n0, v] of Object.entries(bd).slice(0, 6)) {
      const n = String(n0).trim().slice(0, 30), text = String(v ?? "").trim().slice(0, 80);
      if (!n || n.toLowerCase() === key) continue;
      if (!text || /^(none|remove|-)$/i.test(text)) { if (mineB[n]) { delete mineB[n]; notes.push(`${who} → ${n}: 관계 지움`); } continue; }
      if (mineB[n]?.text === text) continue;
      mineB[n] = { text, at: Date.now() };
      notes.push(`${who} → ${n}: ${text}`);
    }
    const ks = Object.keys(mineB); if (ks.length > 12) delete mineB[ks.sort((a, b) => mineB[a].at - mineB[b].at)[0]];
  }
  const pr = answer.prank;
  if (typeof pr === "string" && pr.trim()) {
    life.pranks.push({ id: newId("pr"), who, what: pr.trim().slice(0, 200), x: pos?.x ?? null, y: pos?.y ?? null, z: pos?.z ?? null, at: Date.now(), found: false });
    life.pranks = life.pranks.slice(-30);
    notes.push(`${who}: 몰래 장난을 쳤어요 (내용은 '각자 하는 일'의 스포일러에)`);
  } else if (pr && typeof pr === "object" && pr.found !== undefined) {
    const x = life.pranks[Number(pr.found) - 1];
    if (x && !x.found && x.who.toLowerCase() === key) { x.found = true; notes.push(`${who}의 장난이 들통남: ${x.what}`); }
  }
  return notes.filter(Boolean);
}

// v0.23: places that are kept safe from digging (the companions' path-finder and mining leave their blocks alone)
export const BASE_RE = /\b(base|home|hq|headquarters|camp|house|hut|cabin|workshop|lodge|tower|shelter)\b|기지|베이스|본부|캠프|우리\s*집|집$|오두막|통나무집|공방|망루|산장|대피소/i;
/** Is this place protected? Its own switch wins; otherwise bases and houses are. */
export function isProtected(pl) {
  if (!pl) return false;
  if (typeof pl.protect === "boolean") return pl.protect;
  return BASE_RE.test(String(pl.name || ""));
}
/** How far around a protected place nothing is dug (blocks): houses a little more than their size, a base 12. */
export function protectRadius(pl) {
  if (Number(pl?.r) > 0) return Math.max(2, Math.min(16, Number(pl.r)));
  // v0.47.1: a house the hub built knows its size (7x7 hut, 9x9 cabin, a box of any size): half of it + 2
  const hw = Math.max(Number(pl?.house?.w) || 0, Number(pl?.house?.d) || 0);
  if (hw > 0) return Math.max(4, Math.min(16, Math.ceil(hw / 2) + 2));
  const n = String(pl?.name || "");
  if (/\bcabin\b|통나무집/i.test(n)) return 6;
  if (/\b(hut|shelter)\b|오두막|대피소/i.test(n)) return 5;
  return 12;
}
/** Zones for the game script: [{x, y, z, r, dim}]. */
/** v0.42.3: the base the houses go around: a protected place named like a base (not a companion's hut), nearest to pos. */
export const HOME_BASE_RE = /\b(base|home|hq|headquarters|camp)\b|기지|베이스|본부|캠프|우리\s*집/i;
export function homeBase(places, pos) {
  const list = (places || []).filter((pl) => isProtected(pl) && HOME_BASE_RE.test(String(pl.name || "")) && Number.isFinite(pl.x) && Number.isFinite(pl.z) && (!pos?.dim || !pl.dim || pl.dim === pos.dim));
  if (!list.length) return null;
  if (!pos || !Number.isFinite(pos.x)) return list.at(-1);
  return list.map((pl) => ({ pl, d: Math.hypot(pl.x - pos.x, pl.z - pos.z) })).sort((a, b) => a.d - b.d)[0].pl;
}
export function butterflyZones(places) {
  return (places || []).filter(p => p.protect !== false && /나비\s*장|나비\s*온실|butterfly\s*(?:house|garden|enclosure)/i.test(p.name))
    .map(({x,y,z,dim,r})=>({x,y,z,dim:dim || "",r:r || 5}));
}
export function protectZones(places) {
  return (places || []).filter(isProtected).map((pl) => ({ x: pl.x, y: pl.y, z: pl.z, r: protectRadius(pl), dim: pl.dim || "",
    ...(pl.built && pl.house && pl.owner ? {home:String(pl.owner).toLowerCase()} : {}) }));
}

/** Add or move a named place (same name = same place). Returns a note. */
export function addPlace(life, { name, owner = "", x, y, z, dim = "", protect, house }, newId) {
  const clean = String(name).trim().slice(0, 60);
  const old = life.places.find((p) => p.name.toLowerCase() === clean.toLowerCase());
  const row = { id: old?.id || newId("pl"), name: clean, x: Math.round(x), y: Math.round(y), z: Math.round(z), dim: String(dim || ""), owner: String(owner || old?.owner || ""), at: Date.now() };
  if (typeof protect === "boolean") row.protect = protect;
  // v0.46.3: a house's footprint, height, front and door (for its name sign next to the door)
  if (house && typeof house === "object") row.house = { ...house };
  if (typeof protect !== "boolean" && typeof old?.protect === "boolean") row.protect = old.protect;
  if (old) Object.assign(old, row); else life.places.push(row);
  life.places = life.places.slice(-60);
  return `${old ? "장소 옮김" : "새 장소"}: ${clean} (${row.x}, ${row.y}, ${row.z})${owner ? ` · ${owner}` : ""}${isProtected(row) ? " · 보호 (주변을 파지 않아요)" : ""}`;
}
