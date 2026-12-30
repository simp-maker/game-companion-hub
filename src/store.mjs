// Small JSON file store. Everything the hub remembers lives under data/.
import { MAX_FACTS, sameFact } from "./facts.mjs";
import { COORD_FIELDS, worldId, worldsOf, isEmptySet } from "./coords.mjs";
import { cleanPresets } from "./watch-presets.mjs";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { normalizeSections } from "./director.mjs";
import { normalizeMemory, toNames, indexSummaries } from "./memory.mjs";

// v0.54.0: where CurseForge keeps Minecraft instances on this PC (its default places), not one person's own drive.
export function defaultInstancesRoot() {
  const home = os.homedir();
  const tries = [path.join(home, "curseforge", "minecraft", "Instances"), path.join(home, "Documents", "curseforge", "minecraft", "Instances"), path.join(home, "OneDrive", "Documents", "curseforge", "minecraft", "Instances")];
  for (const t of tries) { try { if (fs.statSync(t).isDirectory()) return t; } catch {} }
  return tries[0];
}

// v0.33: the defaults are the user's own settings of 2026-11-27 (switches, timeouts, limits); connections stay empty.
export const DEFAULT_CONFIG = {
  port: 4317,
  setup: { done: false },    // v0.56.0: the first-run guide was finished or skipped
  userName: "",
  persona: "",
  personas: {},
  prompt: { sections: [], preset: "" },
  promptPresets: {},
  language: "한국어",
  world: "기본 월드",
  lastSave: {},              // v0.20: game mode -> the save (world) used last with it
  film: { lines: 60, talk: "normal", overlay: true, picture: "talk" },   // v0.119.0: films watched together (src/film.mjs): how many of the last subtitles go along, how often they speak up
  llm: { connections: [], slots: { banter: "", summary: "", worker: "", workerModel: "", banterBackup: "", banterBackup2: "", workerBackup: "", vision: "", translate: "", builder: "" } },   // *Backup (v0.18): asked once more when that slot fails   // worker = cheap helper model ("" = same as banter); workerModel overrides the model name of that connection
  translate: { auto: false },   // v0.145.0: the friends' lines in Korean by themselves (src/translate.mjs); off = a button on each line
  tts: { enabled: false, providers: [], defaultProvider: "", volume: 100, output: "browser" },   // v0.47.0: volume 0-100, output "browser" | "pc"
  game: {
    mode: "minecraft",
    // v0.95.0: canWork = does what it is asked; homeWork = finds work at home by itself; todayLife / personTalk as in Minecraft; ownEyes = looks through a screenshot of the game when asked
    zomboid: { autoSession: true, story: true, reactToEvents: true, canWork: true, homeWork: true, helpSelf: true, talkMinutes: 2, todayLife: true, personTalk: true, ownEyes: true },
    // v0.97.0: The Sims 3
    sims: { autoSession: true, reactToEvents: true, canWork: true, ownLife: true, doubleSelect4: true, lifeWide: true, lifeOut: true, lifeRomance: true, lifeTrouble: false, lifeMoney: false, lifeBaby: "no", lifeVows: "no", lifeWork: "no", lifeJob: true, lifeStory: true, lifeMove: "no", lifeSell: "no", lifeMinutes: 4, talkMinutes: 3, talkPicked: false, todayLife: true, showLines: true, simTalkMinutes: 4, simMoodLang: "", simTalkLang: "", simMoodlets: true, simFeelings: false, keepFeelings: false, scrapbook: true },
    context: { general: "", minecraft: "", zomboid: "", sims: "" },
    minecraft: {
      instancesRoot: defaultInstancesRoot(),
      extraGameDirs: [],         // v0.56.0: game folders added by hand (MultiMC / portable Prism / a launcher on another drive …)
      logPath: "",
      playerName: "",
      modBridge: true,
      modGroupReply: true,
      modAiChatter: false,
      modMemoryStrip: false,     // v0.60.0: the hub keeps the body mod's own memory out of the requests (summaries, memory, mood) and answers its summary calls itself
      modMemoryDefaulted: [],    // v0.60.0: games where the mod's own memory / mood were switched off once
      modMemoryDefault: true,
      todayLife: true,          // v0.94.0: what everybody's day was like, energy, what they feel like doing (today.mjs)
      staggerJoin: true,        // v0.94.0: after a real break the companions log on one by one (arrivals.mjs)
      personTalk: true,          // v0.90.0: the companions talk like people at a keyboard (person.mjs)
      modMaxAutoSteps: 6,
      packRules: {},             // v0.48.0: <instance folder> -> "auto" | "off" | a pack profile id (sunlit)
      freeActivities: true,
      peerDeals: true,
      peerLoans: true,
      peerConflict: true,
      ownGarden: false,
      ownPath: false,
      companionMode: "friend",   // helper | friend | free: how independent the companions with a body are (a character may override it)
      pranks: true,              // friend / free mode: harmless, reversible pranks (junk in a chest, a sign) are allowed
      modSteps: true,            // the main model may plan follow-up commands ("steps"); the hub runs them one by one without a model call
      workerTalk: true,          // answers made by the worker model may speak (off = they only act; the main model does the talking)
      workerMaxFails: 2,         // failed steps the worker may try to fix before the main model takes over
      workerRoutine: true,       // short checks and first repairs, keep personal decisions on main
      reportDone: true,          // when a job the player asked for is finished, the main model says so briefly
      cacheLayout: true,         // keep the prompt start identical between calls (changing parts go last) so the provider's cache discount applies
      modStayClose: true,
      clearLeaves: true,
      senses: true,              // game script measures each body's surroundings
      wander: true,              // idle companions stroll around on their own (game script, no model call)
      spreadOut: true,           // same gathering job for several companions -> they first step apart
      followBoost: true,         // speed effect for companions that follow and fall behind
      followTeleport: 48,        // blocks; farther than this while following -> brought to the player (0 = never)
      modAutonomyMinutes: 3,     // free time: idle companions pick something to do (0 = off)
      nameTrim: true,            // v0.41.2: the player's name as a call in at most one of the last N companion lines
      nameTrimEvery: 6,          // v0.54.0: N (was 4)
      userAliases: "",           // v0.54.0: other names the companions use for the player (comma separated; trimmed like the name)
      gpsGuard: true,            // v0.41.2: a get looping on an unreachable source (EllieGPS sufficiency=0 spam) is stopped at once
      getToMine: true,           // v0.41.2: "get <log/dirt/sand/gravel>" goes to the mod as "mine" (fails fast instead of looping)
      swimBoost: true,           // v0.41.1: companions in water get Dolphin's Grace (swim fast) and followers float up towards a higher player
      deafWatch: true,           // v0.41.1: a companion the mod stops asking (events pile up) is unstuck, then the player is told to rejoin
      tradeHand: true,           // v0.41: companions trade with villagers the player has traded with (payment from the base chests too)
      standingOrders: true,      // v0.40: what the player tells a companion (follow / free time / a job with an amount) holds until done or changed
      idleNudgeSec: 45,          // v0.39: a friend standing with nothing to do this long (or tagging along unasked, x2) picks its own next thing (one call; 0 = off)
      modAutonomyPerHour: 12,    // v0.33 default = the user's own setting (v0.22 had 20: 12 ran out after 36 min with a 3-minute gap on 11-21)
      modAutonomyShot: true,     // attach a fresh screenshot of the player's view to the free-time turn
      autoShotOnLook: true,      // "look at this" -> the hub takes the screenshot itself
      allowTeleport: true,       // companions may teleport to / bring someone when asked (tp_to / tp_bring, !tp, !bring)
      teleportCooldownSec: 10,
      pocketGive: true,          // "give" goes straight into the other one's inventory instead of being thrown
      giveRange: 6,              // blocks: closer than this the hand-over is instant, otherwise the giver walks over first
      giveTeleport: 0,           // blocks: farther than this the giver jumps over first (0 = always walk)
      deathFetch: true,          // the nearest companion fetches the player's dropped items; a companion fetches its own
      deathNotify: true,         // tell the companions with a body when someone dies (one short model call each)
      allowBuild: true,          // build from the companion's own blocks
      roomSetup: true,           // free role: visit, craft and furnish at home while idle
      designStep: true,          // v0.157.0: what the player asks for, big pieces and (v0.171.0) small free-time ones get a design call of their own, with a look at the picture
      buildPrep: true,           // v0.23: missing blocks are fetched (planks from logs, chopping / mining) before a build starts
      chestHand: true,           // v0.23: deposit / withdraw / store / take: the game script walks the companion to a real chest and moves the items
      flattenHand: true,         // v0.23: "flatten": the game script levels the ground (instead of "mine dirt" pits)
      protectPlaces: true,       // v0.23: bases and houses (places) are kept safe from digging
      stairsHand: true,
      caveMax: 2,                // v0.94.3: companions that go down to the Skull Cavern with the player (0 = any number)
      stairsWide: true,
      aiTeamwork: true,
      mineChat: true,
      tunnelWide: true,
      miningLead: 5,
      stairsLead: 3,
      tagAlongMin: 5,
      fenceGuard: true,          // v0.24: a fence a companion broke is put back, a block it put next to a fence is taken away (pens stay shut)
      itemNames: true,           // v0.26: fix command / item names (typos, Korean names, modded ids without namespace) + item hints in the prompt
      craftPrep: true,           // v0.26: before "get <tool>" that needs ingots: mine the ore in sight and smelt first
      protectJobs: true,
      machineHand: true,         // v0.27: machine_make / machine_put / machine_take: the game script uses mod machines (Forge item slots) near the player
      machineWaitSec: 90,        // v0.27: how long a machine_make waits for the result         // v0.27: no mod gestures while a companion does a job the mod cannot resume (they are played by the game script)
      gateHand: true,            // v0.31: companions open a fence gate to go through and close it right after (never break it)
      baseChests: true,          // v0.31: read the chests at protected places, remember what is in them, tell the companions
      preferStocked: true,
      chestSigns: true,          // v0.58.0: a chest's sign is the player's own group (물고기, 철, 꽃, 당근 …): sorting and putting away follow it
      sortByKind: true,          // v0.43: sort_chests / !창고정리 sorts the base chests by kind (ores, blocks, wood, food, farm, mob, gear, misc)
      sortMakeChests: true,      // v0.43: too few chests -> make new ones from the base's wood (else `get chest N`, then sort again)
      sortAuto: true,            // v0.43: the player asked in plain words and nobody started it within sortAutoSec -> the hub gives it to one
      sortAutoSec: 30,
      sortMinSlots: 3,           // v0.43: a kind of fewer stacks goes into the misc chest
      sortMaxNew: 4,             // v0.43: new chests per sort at most
      chatTidy: true,            // v0.44: the companions' status / error lines in the game chat: grey, short, repeats dropped
      chatShowProgress: false,   // v0.44: "mining / breaking / collecting …" lines: false = hidden (the line above the hotbar shows the jobs), true = grey
      chatDedupeSec: 20,         // v0.44: the same status line again within this many seconds is dropped
      chatNameColors: true,      // v0.44.1: a colour per character for its name in the game chat
      chatErrorsToBar: true,     // v0.44.1: failures go to the line above the hotbar for 8 s instead of the chat
      protectPets: true,         // v0.31: companions never hurt the player's tamed animals (and pets never hurt companions)
      guard: true,               // v0.32: a monster that hits the player (or that the player hits) is fought by free / following companions
      guardRange: 16,            // v0.32: …within this many blocks of the player
      freeLeash: true,           // v0.32: a companion that wanders too far on a job it picked itself is called back (role range + leashSlack)
      leashSlack: 40,
      leashHard: 0,              // v0.33.2: …or farther than this even while working (0 = no limit; PlayerEngine keeps the chunks around each companion loaded itself)
      gearTidy: true,            // v0.35: old armor / lower-tier tools go into a base chest at the base, thrown away first when pockets are full
      baseGuard: true,           // v0.35.1: a block of a protected place (and the fence footing around it) that a companion breaks is put back
      softWalk: true,            // v0.35.2: strolls and block-hand walks never break blocks on the way (allowBreak off for that walk)
      dryOut: true,              // v0.35.2: a companion that joins the world standing in water is put on dry land (PlayerEngine's water escape froze the server)
      keepSpots: true,           // v0.35.2: after a restart each companion goes back to where it was (Player2NPC puts them all next to the player)
      resumeJobs: true,          // v0.35.2: …and picks up the job it was doing (saved in data\\resume.json)
      swim: true,                // v0.35.2: companions may swim (PlayerEngine's allowSwimming, off by default)
      waterOut: true,            // v0.35.2: staying put in water -> onto dry ground (before the mod's water escape can freeze the game)
      drownSave: true,           // v0.38.3: air running out under water -> up at once (whatever it is doing)
      houseNearBase: 48,         // v0.42.3: a companion's house (build hut / cabin) goes within this many blocks of the base (0 = anywhere)
      swimAssist: true,          // v0.42.4: in water the game script swims a companion toward the player it follows or its goto target
      swimSpeed: 0.2,            // v0.42.4: blocks per tick it is pushed at (sprint-swim is about 0.2)
      giveWorn: true,            // v0.42.3: give may hand over what the companion wears (armor slots), when it does not carry another one
      unwall: true,              // v0.42.1: eyes inside a solid block for a second -> to the nearest free spot (they suffocated after summons / blocks put back)
      underwaterSave: true,      // v0.42: head under water and hardly moving 3 s (or the mod's unstuck routine starts in water) -> out (PlayerEngine's water escape froze the server)
      wetFetch: true,            // v0.38.3: death drops in water are pulled out, nobody dives for them
      waterStuckSec: 10,         // v0.37.1: …this long within 1.5 blocks of one spot (swimming after the player never counts)
      autoTorch: true,
      torchUnderOnly: true,      // v0.57.4: torches only underground (3+ blocks under the terrain), not in dark woods / under overhangs at night           // v0.36: dark underground -> a companion near the player puts a torch down (makes torches from coal + sticks); alone in the dark it lights its own spot
      feedPlayer: true,          // v0.36: the player is hungry and has no food -> the nearest companion hands some over
      supplyTorch: true,         // v0.36: the player runs out of torches underground -> a companion with 8+ shares half
      buildFromChest: true,      // v0.36.4: a build waiting for blocks takes them out of a chest first (own / free / base chest, never another's)
      grabLeash: 40,             // v0.36.4: how far a companion may get from the player while picking things up on the way
      compactCommands: true,     // v0.36.3: the mod's long command help (validCommands, ~6k tokens a call) cut down to the names
      grabHand: true,            // v0.36.3: follow_grab <what> - the AI decides what a follower picks up on the way (blocks or animals)
      grabAlong: false,          // v0.36.2: …and without being told: exposed ores (off since v0.36.3: the AI decides)
      giftForward: true,         // v0.36: what the player threw for companion B but A picked up is passed on to B (B named in the player's last words)
      ackNod: true,              // v0.36: nobody has answered the player's line after ackSec -> the companion it was for nods (no model call)
      ackSec: 3,
      failNotice: true,          // v0.36: every model failed for the player's line -> one gray line in the game chat says so
      autoSession: true,         // v0.36.1: the session starts by itself when the game is running / the mod asks
      autoStopMin: 15,           // v0.36.1: …and ends after the game is gone this many minutes (0 = never by itself)
      clearStore: true,          // v0.55.0: full pockets mid-clear -> a chest (near / made / the base), then on with the clear
      blockFx: true,             // v0.55.0: the hub's block work swings the arm and makes the block's break sound
      fallingTrees: true,        // v0.55.0: felled trees fall over when the pack has Falling Trees
      typingBubble: true,        // v0.55.0: a typing sign while a companion's answer is being written
      typingWhere: "chat",       // v0.55.1: "chat" = "Steve 입력 중..." above the chat box (like WATUT) | "head" = a bubble over it
      fullFix: true,             // v0.37: full pockets and nothing to throw away -> into a chest close by, or a chest made from its planks put down next to it
      gotoUnstick: true,         // v0.37: a long goto that has not got closer for gotoStallMin minutes -> moved to its target (needs allowTeleport), else stopped
      gotoStallMin: 1.5,         // v0.39: was 4 (11-29: six walks stood 4-6 minutes before the jump)
      gotoStuckSec: 30,          // v0.109.0: a goto that stays on one spot this long is stuck (half of it within 6 blocks of the goal); one that keeps moving gets gotoStallMin
      mineStuckSec: 45,          // v0.109.0: mining on one spot with nothing gained is stopped after this (the mod itself gives up after 2 min)
      gatherCall: true,          // v0.109.0: "모여" / "사진 찍자" bring everyone to the player at once, until the picture is taken
      villageGround: true,       // v0.42: near a village / protected place the open ground (top 3 layers under the sky) is not dug; mining starts from a cliff or wall
      pathGuard: true,           // v0.57.2: every companion's path-finder never breaks doors / fences / chests ... (any mod) and goes round built blocks (structure penalty 999999)
      builtGuard: true,          // v0.38.2: blocks of any building near a companion are on its "do not break" list; broken anyway -> put back
      scaffoldCleanup: true,     // v0.38.2: blocks the path-finder put down to climb / bridge are taken away again when nobody stands near
      resMap: true,              // v0.38: the game script samples the chunks around everyone (logs, sand, clay, dirt, ores, water, buildings) -> data\resources.json
      resPlanner: true,          // v0.38: materials the way a player gets them: pockets -> chest -> friend -> the best known spot (goto, mine), failed spots left out
      resMaxDist: 320,           // v0.38: how far a known spot may be (blocks)
      resBadMin: 30,             // v0.38: a spot that did not work is left out this long (minutes)
      selfCheck: true,           // v0.37.1: an own job (free time / project) finished -> the companion looks at what it got and picks the next step itself
      selfCheckPerHour: 20,      // …per companion
      selfCheckAfkMin: 45,       // …not while the player has been silent this long (away from the keyboard)
      selfCheckModel: "main",    // "main" | "worker"
      jobStallMin: 4,            // v0.37: a get / mine … job with no progress at all (same spot, same pockets) this long is stopped; 0 = never
      matchRadius: 150,          // v0.61.0: battle royale ring (blocks, about a biome), shrinking to matchEndRadius
      matchEndRadius: 8,
      matchPrepMin: 10,          // minutes to gear up before the fight
      matchShrinkMin: 10,        // minutes the ring takes to close
      sumoRadius: 5,
      matchJoin: false,          // the player fights too unless they say otherwise
      sessionRecap: true,        // v0.60.0: running notes of this session (worker model), for what fell out of the recent lines
      liveMoments: true,         // v0.91.0: the same call writes down moments worth keeping while the session still runs
      sessionRecapEvery: 30,     // v0.60.0: lines that fell out before the notes are brought up to date
      recentMinutes: 15,         // v0.60.0: how far back (minutes) those lines go
      recentLines: 16,           // v0.36: lines of recent talk (and hub reports) in every prompt; the mod drops most of its own history
      dimFollow: true,           // v0.35.1: through a portal the followers (and whoever stood by the player) go along
      dismissRespect: true,      // v0.46.1: a companion the player dismissed (Player2NPC) stays away until the player summons it
      lavaGuard: true,           // v0.46.2: no walking off lava edges, no mining blocks that hold lava back, no parkour near lava / in the nether
      fireResist: "off",
      p2nRepair: true,           // v0.46.4: fix Player2NPC state files it would refuse (a broken head_yaw blocked summons)
      houseYard: 14,             // v0.46.3: a house keeps this many blocks beyond the base's protected circle (out of its yard)
      houseSunk: true,           // v0.46.3: a house floor is laid into the ground (level with it), not on top of the grass
      hubBucket: true,           // v0.47.1: "get water_bucket / lava_bucket" filled by the hub, away from the base and houses
      houseSignFix: true,        // v0.46.3: a sign inside a house goes on the front wall beside the door (also the old ones, once)         // v0.46.2: fire resistance for companions: off | danger (on fire / lava near) | nether | always
      jobWatchMin: 12,           // v0.35.1: a mod job (get / mine / smelt …) running longer than this is stopped (player-given jobs: 3x); 0 = never
      blockHand: true,           // v0.34: fill_holes / clear_area / replace_blocks / build_box (game script places and breaks the blocks), !구역
      exploreMax: 400,           // v0.33.2: how far a companion walks off when exploring / splitting up (up to 1500)
      leashStallSec: 180,        // v0.33.1: busy but not moving / picking anything up this long = stuck
      giftNotice: true,          // v0.32: companions notice what the player hands them (dropped and picked up, or put in)
      progressBar: true,         // v0.32: plan progress ("Steve 2/4 …") above the hotbar
      progressAll: true,         // v0.66.1: a single job shows as 1/1 too (and hub hands: stairs, smelting, chests …)
      progressWidth: 110,        // v0.66.1: the hotbar line is kept to this many visible letters (job words shrink, then go)
      bedHand: true,             // v0.66.2: "get <colour>_bed" is made by the hub from 3 wool + 3 planks (the mod's planner picks dye recipes in packs)
      milestoneCheck: true,      // v0.66.2: a "craft / make / get X" project milestone counts only with X in the pockets (or the house)
      gotoStand: true,           // v0.66.2: a goto aimed at a house's floor block stands on the floor
      walkBlockedTp: true,       // v0.66.2: a walk that keeps stopping short after the two retries ends with a jump there
      owedWork: true,            // v0.66.1: a step skipped while the player talked / words without a command come back as soon as the player pauses
      initiative: true,          // v0.32: prompt rule "act without being asked when it obviously helps"
      prefetch: true,            // v0.32: start the group answer as soon as the hub sees the player's chat in the game log
      playerFirst: true,         // v0.32: notes and AI chatter never keep the player waiting (the mod has one answer thread)
      speakInOrder: true,        // v0.33: the lines of one group answer are said in the order the model wrote them
      companionXp: true,         // v0.33: companions earn experience (kills, ores, orbs) and have levels (game script)
      companionMending: true,    // v0.45: that experience repairs their Mending items first (held / worn, then pockets)
      companionArmorWear: true,  // v0.45: their armor loses durability when hit (startup script), as a player's does
      portalStrayReturn: true,   // v0.45: a companion that goes into another dimension alone is stopped and summoned back
      modFishing: false,         // v0.45: PlayerEngine's fishing bobber has no client renderer and crashes the game
      hubFishing: true,          // v0.45.1: "fish [n]" is done by the hub instead (vanilla loot, no bobber entity)
      woodCheck: true,           // v0.45.2: no "get <wooden-handled thing>" underground / after a crafting loop while carrying no wood
      farHearAll: true,          // v0.46: every player line reaches companions out of earshot (quiet note), not only named / group lines
      enchantHand: true,         // v0.33: "enchant <item>": a companion uses an enchanting table with its own levels and lapis
      tableHelp: true,           // v0.29: a craft with no crafting table / wood (or not enough diamonds ...): borrow from a friend / the player, or ask - no trip to the surface for logs
      borrowFromPlayer: true,    // v0.29: companions may take a crafting table, logs or planks (or what they name with "borrow") from the player's pockets
      verifyGets: true,          // v0.29: "get X finished" with no X in the pockets counts as failed (no hand-over of nothing)
      pocketTidy: true,          // v0.29: full pockets -> throw away plain blocks / junk (keepBuildBlocks of them stay), else ask
      junkItems: "cobblestone cobbled_deepslate deepslate dirt coarse_dirt gravel tuff diorite andesite granite calcite netherrack rotten_flesh poisonous_potato wheat_seeds beetroot_seeds stone",
      keepBuildBlocks: 64,       // v0.29: building blocks kept for pillaring
      lookAtPlayer: true,        // v0.28: companions face the player when they stand around, busy ones glance over (game script)
      idleQuirks: true,          // v0.28: little habits when there is nothing to do (bounce, hop, look around, doze); the AI sets each one's "vibe"
      quirkRate: 1,              // v0.28: how often those habits come (0.5 = fewer, 1.6 = more)
      perchWait: true,           // v0.28: when the player climbs up high (pillar, tree, tower) followers wait at the bottom; "올라와" lets them up
      softLanding: true,         // v0.28: companions take no fall damage (a fall is capped below 3 blocks)
      itemCatalog: true,         // v0.26: the game script writes every item + recipe once after the world loads (kubejs/companion_hub_items.json)
      buildSpeed: 2,             // blocks per second while building
      followDistance: 4,         // v0.17: how far behind the player a following companion stays (the mod's own follow is 2)
      companionRegen: true,      // v0.17: heal companions slowly while the mod's own hunger is off (then the mod never heals them)
      regenSec: 4,               // seconds per 1 health
      companionAutoEat: true,    // v0.17: a companion low on health eats food it carries (and "eat_food" works)
      autoEatHp: 8,              // health at or below which it eats
      placeFurnace: true,
      followLively: true,        // v0.49.0: followers are company: a word on a new biome / a structure / nightfall / the player's screen, small pick-ups on the way
      alongStructures: true,     // v0.49.0: …structures in sight (villages, temples, outposts …; game script, loaded chunks only)
      alongBiome: true,          // v0.49.0: …a new biome
      alongShots: true,          // v0.49.0: …with a screenshot of the player's view (image tokens)
      alongLookMin: 6,           // v0.49.0: now and then a look at the player's screen while walking (minutes; 0 = never)
      alongGatherMin: 4,         // v0.49.0: now and then "anything worth picking up on the way?" (minutes; 0 = never)
      alongGapSec: 75,           // v0.49.0: at least this long between two tag-along moments (one follower, one model call each)
      alongPerHour: 12,          // v0.49.0: …and at most this many an hour
      alongModel: "main",        // v0.49.0: "main" | "worker"
      followEnd: "both",         // v0.49.0: a follow order ends by itself: "home" (back at the base) | "settle" (the player stays put: own things near by, along again when they move on) | "both" | "off"
      followSettleMin: 3,        // v0.49.0: staying within 10 blocks this long = settled
      followPauseMax: 20,        // v0.49.0: a paused follow is over after this long (minutes)
      sneakFollow: true,         // v0.49.0: crouch twice looking at a companion = follow / stop following; three times = everyone near
      buildAskSite: true,        // v0.49.0: a house waits for the player's spot (!구역 start + direction) after the materials check
      joinGreet: true,           // v0.50.0: back in the world after joinGreetMin -> one says hello (only what the hub recorded: where you left off, goals)
      joinGreetMin: 20,
      campfire: true,            // v0.50.0: at night at the base / by a lit campfire, all calm -> they gather round and talk about the day
      campfireGapMin: 30,        // v0.50.0: …at most once per night and not again within this many minutes
      pingTalk: true,            // v0.50.0: "!여기봐" -> everyone looks, one says something
      pingOnLook: true,          // v0.50.0: "저기 봐" in chat -> everyone near turns to look where the player looks
      showOff: true,             // v0.50.0: a companion that gets something rare shows it off
      contestMin: 10,            // v0.50.0: "!내기" default length (minutes)
      cheer: true,               // v0.50.0: the player's advancements -> one cheers; a death -> one reacts, the others stay quiet
      buildVisit: true,          // v0.50.0: the player built something (40+ blocks, then a minute's pause) -> one comes to look
      afterFight: true,          // v0.50.0: a fight is over and someone is hurt -> one checks on them (food if it helps)
      placeNames: true,          // v0.50.0: a structure the companions spot gets a name from the one who announced it
      shipHand: true,            // v0.50.2: "ship <item>" / "ship_all" -> the hub puts things into the nearest shipping bin
      protectMobs: "",           // v0.50.2: mob ids / regexes the companions never hurt (space separated), besides the pack's livestock
      sunlitHelp: true,          // Sunlit Valley shared survey and free-time chores
      sunlitStock: true,
      sunlitStore: true,
      sunlitPantry: true,
      sunlitReserve: 1,
      sunlitReturn: true,
      sunlitSmelt: true,
      sunlitShip: false,         // explicit opt-in to shipping recent surplus
      farmHand: true,            // v0.53.0: harvest / plant / water / fruit / cane / sprinklers by the hub (farm commands)
      farmReplant: true,         // v0.53.0: harvested crops are replanted from their own seeds
      farmGuard: true,           // v0.53.0: companions never trample, break or clear farmland (and what grows on it)
      botSkills: true,           // v0.53.0: Sunlit skill books handed to a companion are read by it (its own bonuses)
      backpacks: true,           // v0.52.0: a backpack (Sophisticated Backpacks) a companion carries goes on its back (chest slot); full pockets go into it; its contents are in every prompt
      bankHand: true,            // v0.51.0: "bank" -> the companion puts its coins into the owner's account at the nearest bank terminal (Numismatics)
      hubChop: "pack",           // v0.51.0: the hub fells trees for the companions from the bottom log (pack = where the pack has TreeChop; on / off)
      packLivestock: true,       // v0.50.2: …and the pack's own livestock (Sunlit Valley: splendid slimes)
      servercoreFix: true,       // v0.50.2: ServerCore's activation range slowed companions far from the player -> the hub leaves them out of it
      quests: true,              // v0.59.0: read the player's FTB Quests book (open quests, progress, rewards) for the companions
      questReact: true,          // v0.59.0: a finished quest (or a step of one) gets a line from a companion
      questTaskCoolSec: 120,     // v0.59.0: at most one line about a quest step in this many seconds
      questHide: [],             // v0.59.2: quests the player hid ([{ id, title }]) - never told to the companions
      ownNotice: true,           // v0.59.3: a companion notices when the player takes from / puts into its own chest
      pokeReact: true,           // v0.58.0: a companion the player hits turns round and says something (ow / why?!)
      lingerReact: true,         // v0.163.0: the player hangs about right in front of a companion -> it notices (how near, how long)
      hitBackHits: 3,            // v0.94.7: this many hits by the player (not by accident in a fight) -> the companion hits back
      hitBackStrikes: 2,         // v0.94.7: at most this many strikes, never deadly (0 = never hits back)
      goalReact: true,           // v0.94.7: a companion says something when a shared goal is reached
      story: true,               // v0.98.0: the chronicle of the world (src/story.mjs)
      placeRecall: true,         // v0.98.0: back at an old place of the chronicle -> a companion may remember it
      nameReact: true,           // v0.95.6: the player names an animal with a name tag -> a companion says something
      pokeCoolSec: 8,            // v0.58.0: at most one such line per companion in this many seconds (hits in between: one line)
      shotZoom: true,            // v0.58.0: a screenshot goes with a close-up of the middle (small things stay visible)
      contestWords: true,        // v0.50.1: "누가 더 많이 캐나 내기하자" in chat starts a contest (no !내기 needed)
      contestPropose: true,      // v0.50.1: companions mining / gathering together challenge everyone; it starts when the player says yes
      contestGapMin: 60,         // v0.50.1: …not again within this many minutes of the last contest
      deathReactMax: 5,          // v0.50.1: the player's death -> this many companions react (the nearest on the main model)
      deathReactModel: "worker", // v0.50.1: …the others on "worker" (quick) or "main"
      momentsPerHour: 20,        // v0.50.0: all those moments together, at most this many model calls an hour
      followAfterCall: false,
      farHearing: true,          // v0.17: chat lines for a companion more than 62 blocks away reach it as a hub note (the mod drops them)        // v0.17: no free furnace near by but one in the pockets -> put it down before smelting
      chestHand: true,           // v0.57.1: "get chest" made by the hub from the pockets' wood (Quark packs: the mod's chest crafting loops)
      tableGuard: true,          // v0.46: no new crafting table when one stands within 16 blocks (unless the player asked)
      smeltGo: true,             // v0.46: smelt and go - the hub loads a free furnace and the companion does something else meanwhile
      shareFurnace: true,        // a furnace with only fuel / the same item is emptied into the companion first, so "smelt" works
      autoEquip: true,           // companions put on better armor they carry (game script, no model call)
      holdMarker: ">",           // a chat line ending with this waits for the next line (no answer yet)
      chatCommands: true,        // !tp, !bring, !where, !fetch in chat, no model call
      ignore: ["Starting Server backup", "Backup finished"],
    },
  },
  director: {
    maxLinesPerTurn: 5,
    chattiness: "lively",
    historyLines: 100,
    cooldownSec: 0,
    maxCallsPerHour: 0,
    idleMinutes: 5,
    idlePicked: false,         // v0.128.1: the player chose the number above: it holds while the screen is shared too
    autoDigest: true,          // when a session ends, write its memories (one or a few summary-model calls)
    markPast: true,            // v0.91.0: a session summary also says which older memories it made untrue (same call)
    autoArcs: true,            // v0.90.0: after that, one more call that rewrites the big threads over all sessions
    recallScenes: 4,           // remembered scenes added to each turn (0 = off)
    temperature: 0.9,
    maxTokens: 8000,
    retryEmpty: false,
    retryMaxTokens: 8000,
    summaryMaxTokens: 5000,
    timeoutSec: 300,
    hedgeSec: 12,             // v0.32: main quiet this long -> the backup is asked too, first answer wins (0 = off)
    quotaRest: true,          // v0.22: a connection that says "quota / resource exhausted" is skipped for 2 min (10 min the second time)
    acting: "",
    reactTo: { chat: true, death: true, advancement: true, join: true, other: false, state: true, screenshot: true },
    stateCooldownSec: 180,
    lookOnAsk: true,           // v0.116.0: "look at this" without a shared window -> one picture of the game window
    screenshotMaxSide: 768,
    extraRules: "",
  },
};

const SECRET_KEYS = new Set(["apiKey", "pass"]);
// v0.33: keys live in data/keys.json, not in config.json (config.json can be shown or shared without them).
// keyFile (the path of a Google service-account key) goes there too; it is not masked in the browser.
export const KEYS_FILE = "keys.json";
const KEY_FIELDS = ["apiKey", "keyFile"];
const KEYS_NOTE = "API 키 · 비밀번호 · 서비스 계정 키 파일 경로만 여기 모아 둬요 (config.json에는 안 들어가요). 연결 id별로 적혀 있고, label은 알아보기 쉽게 붙인 이름이라 바꿔도 상관없어요. 허브를 끄고 직접 고쳐도 되고, 허브 화면에서 고치면 여기로 저장돼요. 이 파일은 남에게 보내지 마세요.";

/** v0.33: config without its secrets + the secrets on their own (by connection id). */
export function splitSecrets(config) {
  const clean = JSON.parse(JSON.stringify(config || {}));
  const keys = { _안내: KEYS_NOTE, llm: {}, tts: {} };
  for (const c of clean.llm?.connections || []) {
    const k = {};
    for (const f of KEY_FIELDS) if (c[f]) { k[f] = c[f]; c[f] = ""; }
    if (Object.keys(k).length && c.id) keys.llm[c.id] = { label: [c.name, c.model].filter(Boolean).join(" · "), ...k };
  }
  for (const t of clean.tts?.providers || []) {
    if (t.apiKey && t.id) { keys.tts[t.id] = { label: t.name || t.type || t.id, apiKey: t.apiKey }; t.apiKey = ""; }
  }
  return { clean, keys };
}
/** v0.33: put the secrets from keys.json back (a value there wins over one left in config.json). */
export function mergeSecrets(config, keys) {
  if (!isObj(keys)) return config;
  for (const c of config.llm?.connections || []) {
    const k = isObj(keys.llm) && c.id ? keys.llm[c.id] : null;
    if (isObj(k)) for (const f of KEY_FIELDS) if (typeof k[f] === "string" && k[f]) c[f] = k[f];
  }
  for (const t of config.tts?.providers || []) {
    const k = isObj(keys.tts) && t.id ? keys.tts[t.id] : null;
    if (isObj(k) && typeof k.apiKey === "string" && k.apiKey) t.apiKey = k.apiKey;
  }
  return config;
}
export const MASK = "••••••••";

function isObj(v) {
  return v && typeof v === "object" && !Array.isArray(v);
}

/** Fill missing keys from defaults (arrays are taken as they are). */
export function withDefaults(value, defaults) {
  if (!isObj(defaults)) return value === undefined ? defaults : value;
  const out = isObj(value) ? { ...value } : {};
  for (const [k, d] of Object.entries(defaults)) out[k] = withDefaults(out[k], d);
  return out;
}

/** Copy for the browser: secrets replaced by a mask. */
export function maskSecrets(value) {
  if (Array.isArray(value)) return value.map(maskSecrets);
  if (!isObj(value)) return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEYS.has(k) ? (v ? MASK : "") : maskSecrets(v);
  return out;
}

/** Put real secrets back where the browser sent the mask. Lists are matched by id. */
export function restoreSecrets(incoming, current) {
  if (Array.isArray(incoming)) {
    const byId = new Map((Array.isArray(current) ? current : []).filter((x) => isObj(x) && x.id).map((x) => [x.id, x]));
    return incoming.map((item) => restoreSecrets(item, isObj(item) && item.id ? byId.get(item.id) : undefined));
  }
  if (!isObj(incoming)) return incoming;
  const out = {};
  for (const [k, v] of Object.entries(incoming)) {
    const cur = isObj(current) ? current[k] : undefined;
    out[k] = SECRET_KEYS.has(k) ? (v === MASK ? cur || "" : v) : restoreSecrets(v, cur);
  }
  return out;
}

const GLOBAL_MC = ["instancesRoot", "extraGameDirs", "packRules", "modMemoryDefaulted"];
const GLOBAL_DIRECTOR = ["maxTokens", "retryMaxTokens", "summaryMaxTokens", "timeoutSec", "hedgeSec", "quotaRest", "temperature", "retryEmpty"];
const omit = (o, keys) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => !keys.includes(k)));
export function saveSettingsOf(config) {
  return JSON.parse(JSON.stringify({ minecraft: omit(config.game?.minecraft, GLOBAL_MC), context: config.game?.context || {}, director: omit(config.director, GLOBAL_DIRECTOR), prompt: config.prompt || {} }));
}
export function applySaveSettings(config, s) {
  if (!s || typeof s !== "object") return;
  const c = JSON.parse(JSON.stringify(s));
  if (c.minecraft && typeof c.minecraft === "object") config.game.minecraft = { ...config.game.minecraft, ...omit(c.minecraft, GLOBAL_MC) };
  if (c.context && typeof c.context === "object") config.game.context = { ...config.game.context, ...c.context };
  if (c.director && typeof c.director === "object") c.director.idlePicked ??= false;   // v0.128.1: an older save has none, and must not get that of the save before
  if (c.director && typeof c.director === "object") config.director = { ...config.director, ...omit(c.director, GLOBAL_DIRECTOR) };
  if (c.prompt && typeof c.prompt === "object" && Array.isArray(c.prompt.sections)) config.prompt = { ...config.prompt, ...c.prompt };
}

export class Store {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(path.join(dir, "sessions"), { recursive: true });
    fs.mkdirSync(path.join(dir, "audio"), { recursive: true });
    const rawConfig = this.read("config.json", {});
    this.config = mergeSecrets(withDefaults(rawConfig, DEFAULT_CONFIG), this.read(KEYS_FILE, null));
    // v0.56.0: a hub that was already set up before the first-run guide existed does not get it pushed at it
    if (!rawConfig.setup && (this.config.llm.connections || []).length) this.config.setup = { done: true };
    // v0.56.0: the Marinara link is gone - its settings and voice connections are dropped from old configs
    if ("marinara" in this.config) delete this.config.marinara;
    if (Array.isArray(this.config.tts?.providers)) {
      const gone = new Set(this.config.tts.providers.filter((t) => t?.type === "marinara").map((t) => t.id));
      if (gone.size) {
        this.config.tts.providers = this.config.tts.providers.filter((t) => !gone.has(t.id));
        if (gone.has(this.config.tts.defaultProvider)) this.config.tts.defaultProvider = "";
      }
    }
    // v0.33: keys still written in config.json (older hubs) move to keys.json once
    if (JSON.stringify(rawConfig) !== JSON.stringify(splitSecrets(rawConfig).clean) || !fs.existsSync(this.file(KEYS_FILE))) this.saveConfig();
    this.config.prompt.sections = normalizeSections(this.config.prompt.sections, this.config.director);
    // v0.1.0 default was 500: too small for "thinking" models (empty replies). Move the old default up once.
    if (this.config.director.maxTokens === 500 && !this.config.migratedMaxTokens) { this.config.director.maxTokens = 2000; this.config.migratedMaxTokens = true; this.saveConfig(); }
    // v0.9.1: "companions answer each other" made every other companion call the model after each spoken line
    // (53 of 132 calls in one real session, almost all ending in silence). Switched off once; the user can turn it back on.
    // v0.39: a stuck walk waited 4 minutes before the hub moved it on (11-29: six times); the old default moves to 1.5 once
    if (!this.config.migratedGotoStall) { if (Number(this.config.game.minecraft.gotoStallMin) === 4) this.config.game.minecraft.gotoStallMin = 1.5; this.config.migratedGotoStall = true; this.saveConfig(); }
    if (!this.config.migratedAiChatter) { this.config.game.minecraft.modAiChatter = false; this.config.migratedAiChatter = true; this.saveConfig(); }
    this.characters = this.read("characters.json", []);
    this.loreByWorld = this.read("world-lore.json", {});
    this.barks = this.read("barks.json", {});            // ready-made voice lines per character (see barks.mjs)
    this.worlds = this.read("world-memory.json", {});
    this.goalsByWorld = this.read("goals.json", {});
    this.lifeByWorld = this.read("world-life.json", {});
    if (!this.config.migratedCallNoFollow) { this.config.game.minecraft.followAfterCall = false; this.config.migratedCallNoFollow = true; this.saveConfig(); }
    if (!this.config.migratedBondNames) {
      for (const l of Object.values(this.lifeByWorld || {})) if (l && typeof l === "object" && l.bonds) l.bonds = {};
      this.write("world-life.json", this.lifeByWorld);
      this.config.migratedBondNames = true; this.saveConfig();
    }
    this.memoryByWorld = this.read("memory.json", {});
    this.saveMeta = this.read("saves.json", {});            // v0.20: save name -> { game, createdAt, cast (v0.21), worldInfo (v0.21) }
    // v0.21: world info = sets of entries (like SillyTavern), kept apart from the saves; a save only remembers which
    // sets are switched on. The old per-save lore text becomes one set per save (once).
    this.worldInfoData = this.read("world-info.json", null);
    if (!this.worldInfoData) {
      this.worldInfoData = { sets: [] };
      for (const [save, text] of Object.entries(this.loreByWorld)) {
        if (!String(text || "").trim()) continue;
        const id = "wi_" + Math.random().toString(36).slice(2, 10);
        this.worldInfoData.sets.push({ id, name: `${save} 로어`, entries: [{ id: "we_" + Math.random().toString(36).slice(2, 10), name: "배경", keys: "", content: String(text), constant: true, enabled: true }] });
        (this.saveMeta[save] ||= { game: "minecraft", createdAt: Date.now() }).worldInfo = [id];
      }
      this.write("world-info.json", this.worldInfoData);
      this.write("saves.json", this.saveMeta);
    }
    // v0.60.0: every save gets its own copy of the settings once. "읽을 게임" fixed to another game than the one a save
    // is tied to becomes "자동" for that save (12-11 23:37: the hub still read "v"'s log while 귀농생활 was played in
    // Sunlit - the player's chat never reached the hub)
    {
      const base = saveSettingsOf(this.config);
      const lp = String(this.config.game.minecraft.logPath || "").trim();
      const lpInst = lp ? lp.split(/[\\/]+/).slice(-3)[0] : "";   // <instance>\\logs\\latest.log (either slash)
      const curHad = Boolean(this.saveMeta[this.config.world]?.settings);
      let added = 0;
      for (const name of this.saveNames()) {
        const meta = (this.saveMeta[name] ||= { game: "minecraft", createdAt: Date.now() });
        if (meta.settings) continue;
        const own = JSON.parse(JSON.stringify(base));
        const inst = String(meta.mcWorld?.key || "").split("/")[0];
        if (lp && inst && inst !== lpInst) own.minecraft.logPath = "";
        meta.settings = own; added++;
      }
      if (added) {
        this.write("saves.json", this.saveMeta);
        if (!curHad) { applySaveSettings(this.config, this.saveMeta[this.config.world]?.settings); this.saveConfig(); }
      }
    }
    // Older save profiles restored the old default after the global migration.
    if (!this.config.migratedCallProfiles) {
      for (const meta of Object.values(this.saveMeta)) {
        if (meta.settings?.minecraft) meta.settings.minecraft.followAfterCall = false;
      }
      this.writeSaveMeta();
      this.config.game.minecraft.followAfterCall = false;
      this.config.migratedCallProfiles = true;
      this.saveConfig();
    }
    // v0.139.0: spots are kept per Minecraft world. Spots from before belong to the world their save is tied to; a hub closed
    // while a save was only visiting another world shows the save's own world again.
    this.coordsBySave = this.read("world-coords.json", {}) || {};
    for (const [name, meta] of Object.entries(this.saveMeta)) {
      const l = this.lifeByWorld[name], home = worldId(meta.mcWorld);
      if (!home || !isObj(l)) continue;
      if (l.coordsOf === undefined) l.coordsOf = home;
      else if (l.coordsOf !== home) this.useCoords(home, { save: name });
    }
    // Session metadata is a second copy of the digest. Recover missing index entries in
    // memory only. A normal memory save will persist them. No model or log writes here.
    if (Object.values(this.saveMeta).some(m=>!m.saveId)) {
      for (const meta of Object.values(this.saveMeta)) meta.saveId ||= newId("world");
      this.writeSaveMeta();
    }
    const dirSessions=path.join(dir,"sessions");
    const rows=[];
    for (const file of fs.readdirSync(dirSessions)) if (/^[\w-]+\.json$/.test(file)) {
      try { rows.push(JSON.parse(fs.readFileSync(path.join(dirSessions,file),"utf8"))); } catch {}
    }
    this.reindexed=indexSummaries(this.memoryByWorld,this.saveMeta,rows.filter(Boolean));
  }
  file(name) {
    return path.join(this.dir, name);
  }
  read(name, fallback) {
    try {
      return JSON.parse(fs.readFileSync(this.file(name), "utf8"));
    } catch (e) {
      if (e.code !== "ENOENT") {
        // Keep the broken file so nothing is lost, then start from the fallback.
        try { fs.copyFileSync(this.file(name), this.file(name + ".broken-" + Date.now())); } catch {}
      }
      return fallback;
    }
  }
  write(name, value) {
    writeJson(this.file(name),value);
  }
  saveConfig() {
    const { clean, keys } = splitSecrets(this.config);
    this.write(KEYS_FILE, keys);     // keys first: config.json never loses a key that is not safe elsewhere yet
    this.write("config.json", clean);
    this.syncSettings();
  }
  /** v0.60.0: the settings in use are remembered for the current save. */
  syncSettings() {
    if (!this.saveMeta || !this.config.world) return;
    const meta = (this.saveMeta[this.config.world] ||= { game: this.config.game?.mode || "minecraft", createdAt: Date.now() });
    const snap = saveSettingsOf(this.config);
    if (JSON.stringify(meta.settings) === JSON.stringify(snap)) return;
    meta.settings = snap;
    this.write("saves.json", this.saveMeta);
  }

  // ---------- saves (v0.20) ----------
  // A save is what the hub has called a "world": goals, companion life, memory, lore, the running summary and the
  // sessions recorded in it all belong to one save. Each save belongs to one game (minecraft / general …).
  saveNames() {
    const names = new Set([this.config.world, ...Object.keys(this.saveMeta), ...Object.keys(this.worlds), ...Object.keys(this.loreByWorld), ...Object.keys(this.goalsByWorld), ...Object.keys(this.lifeByWorld), ...Object.keys(this.memoryByWorld)]);
    return [...names].filter((n) => n && typeof n === "string");
  }
  saveGame(name) { return this.saveMeta[name]?.game || "minecraft"; }
  isMinecraft(name) { return this.saveGame(name) === "minecraft"; }
  saves() { return this.saveNames().filter(name => this.isMinecraft(name)).map((name) => ({ name, game: this.saveGame(name), createdAt: this.saveMeta[name]?.createdAt || 0 })).sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name)); }
  writeSaveMeta() { this.write("saves.json", this.saveMeta); }
  /** Make `name` the current save (and its game the current game). */
  useSave(name) {
    if (!this.isMinecraft(name)) throw new Error("마인크래프트 세이브만 열 수 있어요.");
    this.syncPersona();
    const previous=this.saveMeta[this.config.world];
    if (previous && !previous.cast && ["zomboid","sims"].includes(this.saveGame(name))) {
      previous.cast=Object.fromEntries(this.characters.map(c=>[c.id,c.enabled!==false]));
      this.writeSaveMeta();
    }
    this.syncSettings();   // v0.60.0: the save being left keeps its settings
    const game = this.saveGame(name);
    if (!this.saveMeta[name]) { this.saveMeta[name] = { saveId:newId("world"), game, createdAt: Date.now() }; this.writeSaveMeta(); }
    applySaveSettings(this.config, this.saveMeta[name].settings);   // a save without its own yet starts with the current ones
    const per = this.saveMeta[name].persona;
    if (per && typeof per === "object") {
      const saved = per.preset && this.config.personas?.[per.preset];
      const src = saved || per;
      Object.assign(this.config, { personaPreset: saved ? per.preset : "", userName: src.userName ?? this.config.userName, persona: src.persona ?? this.config.persona, language: src.language || this.config.language });
    }
    const cast = this.saveMeta[name].cast;
    if (cast && typeof cast === "object") {
      for (const c of this.characters) if (c.id in cast) c.enabled = cast[c.id] !== false;
      this.write("characters.json", this.characters);
    }
    this.config.world = name;
    this.config.game.mode = game;
    (this.config.lastSave ||= {})[game] = name;
    this.saveConfig();
    this.onUseSave?.();
  }
  createSave(name, game, opts = {}) {
    if (game && game !== "minecraft") throw new Error("마인크래프트 세이브만 만들 수 있어요.");
    name = String(name || "").trim().slice(0, 60);
    if (!name) throw new Error("세이브 이름을 적어 주세요.");
    if (this.saveNames().includes(name)) throw new Error(`'${name}' 세이브가 이미 있어요.`);
    this.deletedSaves?.delete(name); this.renamedSaves?.delete(name);   // v0.60.0: a new save of an old name starts clean
    // the new save starts as a copy of the current choices (who takes part, which world info); after that they are separate
    this.saveMeta[name] = { saveId:newId("world"), game: game || this.config.game.mode, createdAt: Date.now(), cast: Object.fromEntries(this.characters.map((c) => [c.id, c.enabled !== false])), worldInfo: [...this.activeWorldInfo()], persona: { preset: this.config.personaPreset || "", userName: this.config.userName || "", persona: this.config.persona || "", language: this.config.language || "" } };
    if (this.saveMeta[name].game === "zomboid") {
      const c = this.characters.find(c=>c.name.toLowerCase()==="Steve") || this.characters.find(c=>c.enabled!==false);
      if (c) {
        this.saveMeta[name].pzId=c.id;
        this.saveMeta[name].cast=Object.fromEntries(this.characters.map(a=>[a.id,a===c]));
      }
    }
    this.writeSaveMeta();
    const outside = this.saveMeta[opts.bondFrom]?.outside;
    if (outside?.length) { this.saveMeta[name].outside = structuredClone(outside); this.writeSaveMeta(); }
    this.useSave(name);
  }
  renameSave(from, to) {
    to = String(to || "").trim().slice(0, 60);
    if (!to || to === from) return;
    if (this.saveNames().includes(to)) throw new Error(`'${to}' 세이브가 이미 있어요.`);
    this.renamedSaves?.delete(to);
    (this.renamedSaves ||= new Map()).set(from, to); this.deletedSaves?.delete(to);
    const move = (obj, file) => { if (from in obj) { obj[to] = obj[from]; delete obj[from]; this.write(file, obj); } };
    move(this.worlds, "world-memory.json"); move(this.loreByWorld, "world-lore.json"); move(this.goalsByWorld, "goals.json");
    move(this.lifeByWorld, "world-life.json"); move(this.memoryByWorld, "memory.json"); move(this.coordsBySave, "world-coords.json");
    this.saveMeta[to] = { ...(this.saveMeta[from] || { game: "minecraft", createdAt: Date.now() }) }; delete this.saveMeta[from]; this.writeSaveMeta();
    // recorded sessions carry the save name
    const dir = path.join(this.dir, "sessions");
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) {
      try { const meta = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); if ((meta.world || "기본 월드") === from && !meta.detached && (!meta.saveId || meta.saveId===this.saveMeta[to].saveId)) { meta.world = to; writeJson(path.join(dir,f),meta); } } catch {}
    }
    for (const [g, n] of Object.entries(this.config.lastSave || {})) if (n === from) this.config.lastSave[g] = to;
    if (this.config.world === from) this.config.world = to;
    // v0.47.3: the jobs to resume and the resource map (resources.json, kept by the body brain) follow the name
    try { const r = this.read("resume.json", null); if (r && r.world === from) { r.world = to; this.write("resume.json", r); } } catch {}
    try { this.onRename?.(from, to); } catch {}
    this.saveConfig();
  }
  liveSaveName(name) {
    let n = name, hops = 0;
    while (this.renamedSaves?.has(n) && hops++ < 20) n = this.renamedSaves.get(n);
    return this.deletedSaves?.has(n) ? null : n;
  }
  deleteSave(name) {
    if (name === this.config.world) throw new Error("지금 쓰는 세이브는 지울 수 없어요. 다른 세이브로 바꾼 뒤 지워 주세요.");
    // Legacy logs have no save id. Keep them in history without letting a new save of the same name inherit them.
    for (const f of fs.readdirSync(this.file("sessions")).filter(f=>/^[\w-]+\.json$/.test(f))) {
      const row=this.read("sessions/"+f,null);
      if (row?.world===name && !row.saveId && !row.detached) this.write("sessions/"+f,{...row,detached:true});
    }
    (this.deletedSaves ||= new Set()).add(name);
    for (const [obj, file] of [[this.worlds, "world-memory.json"], [this.loreByWorld, "world-lore.json"], [this.goalsByWorld, "goals.json"], [this.lifeByWorld, "world-life.json"], [this.memoryByWorld, "memory.json"], [this.coordsBySave, "world-coords.json"]]) if (name in obj) { delete obj[name]; this.write(file, obj); }
    delete this.saveMeta[name]; this.writeSaveMeta();
    try { this.onDelete?.(name); } catch {}
    for (const [g, n] of Object.entries(this.config.lastSave || {})) if (n === name) delete this.config.lastSave[g];
    this.saveConfig();
  }
  /** Switch game: back to the save last used with it, else its first save, else a new one. */
  switchGame(game, label) {
    const own = this.saves().filter((x) => x.game === game);
    const pick = own.find((x) => x.name === this.config.lastSave?.[game]) || own[0];
    if (pick) return this.useSave(pick.name);
    let name = `${label || game} 세이브`, n = 2;
    while (this.saveNames().includes(name)) name = `${label || game} 세이브 ${n++}`;
    this.createSave(name, game);
  }
  saveCharacters() {
    this.write("characters.json", this.characters);
    // v0.21: who takes part is remembered per save
    const meta = (this.saveMeta[this.config.world] ||= { game: this.config.game?.mode || "minecraft", createdAt: Date.now() });
    meta.cast = Object.fromEntries(this.characters.map((c) => [c.id, c.enabled !== false]));
    this.write("saves.json", this.saveMeta);
  }
  /** v0.21: the persona in use is remembered per save (its preset name and the text, for an unsaved one). */
  syncPersona() {
    const meta = (this.saveMeta[this.config.world] ||= { game: this.config.game?.mode || "minecraft", createdAt: Date.now() });
    const snap = { preset: this.config.personaPreset || "", userName: this.config.userName || "", persona: this.config.persona || "", language: this.config.language || "" };
    if (JSON.stringify(meta.persona) === JSON.stringify(snap)) return;
    meta.persona = snap;
    this.write("saves.json", this.saveMeta);
  }
  /** World info sets (v0.21). */
  worldInfoSets() { return this.worldInfoData.sets; }
  setWorldInfoSets(sets) {
    const clean = (Array.isArray(sets) ? sets : []).slice(0, 60).map((x, i) => ({
      id: String(x?.id || `wi_${Date.now().toString(36)}${i}`).slice(0, 40),
      name: String(x?.name || "이름 없는 월드").trim().slice(0, 60) || "이름 없는 월드",
      entries: (Array.isArray(x?.entries) ? x.entries : []).slice(0, 300).map((e, k) => ({
        id: String(e?.id || `we_${Date.now().toString(36)}${k}`).slice(0, 40),
        name: String(e?.name || "").slice(0, 80), keys: String(e?.keys || "").slice(0, 400),
        content: String(e?.content || "").slice(0, 20_000), constant: Boolean(e?.constant), enabled: e?.enabled !== false,
      })),
    }));
    this.worldInfoData = { sets: clean };
    this.write("world-info.json", this.worldInfoData);
    const ids = new Set(clean.map((x) => x.id));
    let changed = false;
    for (const m of Object.values(this.saveMeta)) if (Array.isArray(m.worldInfo) && m.worldInfo.some((id) => !ids.has(id))) { m.worldInfo = m.worldInfo.filter((id) => ids.has(id)); changed = true; }
    if (changed) this.writeSaveMeta();
    return clean;
  }
  activeWorldInfo() { return (this.saveMeta[this.config.world]?.worldInfo || []).filter((id) => this.worldInfoData.sets.some((x) => x.id === id)); }
  setActiveWorldInfo(ids) {
    const known = new Set(this.worldInfoData.sets.map((x) => x.id));
    (this.saveMeta[this.config.world] ||= { game: this.config.game.mode, createdAt: Date.now() }).worldInfo = [...new Set((ids || []).map(String))].filter((id) => known.has(id));
    this.writeSaveMeta();
    return this.activeWorldInfo();
  }
  /**
   * The world info that goes into prompts: entries marked "always" and entries whose keywords appear in `context`
   * (recent talk). { constant, triggered } as text blocks.
   */
  worldInfoParts(context = "") {
    const hay = String(context || "").toLowerCase();
    const constant = [], triggered = [];
    for (const id of this.activeWorldInfo()) {
      const set = this.worldInfoData.sets.find((x) => x.id === id);
      for (const e of set?.entries || []) {
        if (!e.enabled || !String(e.content || "").trim()) continue;
        const text = (e.name ? `[${e.name}] ` : "") + e.content.trim();
        if (e.constant) { constant.push(text); continue; }
        const keys = String(e.keys || "").split(/[,，\n]/).map((k) => k.trim().toLowerCase()).filter(Boolean);
        if (keys.length && hay && keys.some((k) => hay.includes(k))) triggered.push(text);
      }
    }
    return { constant: constant.join("\n"), triggered: triggered.join("\n") };
  }
  /** v0.100.0: lasting rules of the game the player told the characters (src/facts.mjs). A streaming save keeps them per game. */
  factGame() { const m = this.saveMeta[this.config.world]; return m?.game === "general" ? String(m.watch?.game || "").trim() : ""; }
  facts() { const g = this.factGame(); return (this.saveMeta[this.config.world]?.facts || []).filter((f) => (f.game || "") === g); }
  setFacts(list) {
    const meta = (this.saveMeta[this.config.world] ||= { game: this.config.game?.mode || "minecraft", createdAt: Date.now() }), g = this.factGame();
    const mine = (Array.isArray(list) ? list : []).map((f) => ({ text: String(f?.text || "").replace(/\s+/g, " ").trim().slice(0, 200), at: Number(f?.at) || Date.now(), ...(g ? { game: g } : {}) }))
      .filter((f, i, all) => f.text && all.findIndex((x) => sameFact(x.text, f.text)) === i).slice(-MAX_FACTS);
    meta.facts = [...(meta.facts || []).filter((f) => (f.game || "") !== g), ...mine];
    this.writeSaveMeta();
    return this.facts();
  }
  /** v0.100.0: the player's own descriptions of streamed games (src/watch-presets.mjs has the ready ones). */
  ownWatchPresets() { return this.watchPresets ||= cleanPresets(this.read("watch-presets.json", [])); }
  setOwnWatchPresets(list) { this.watchPresets = cleanPresets(list); this.write("watch-presets.json", this.watchPresets); return this.watchPresets; }
  saveWorlds() { this.write("world-memory.json", this.worlds); }
  goals() { return this.goalsByWorld[this.config.world] || []; }
  setGoals(list) {
    this.goalsByWorld[this.config.world] = (Array.isArray(list) ? list : []).map((g) => ({ text: String(g?.text || "").trim().slice(0, 200), done: Boolean(g?.done), ...(g?.keep && !g?.done ? { keep: true } : {}),
      // v0.94.6: how the game shows it is done (see zomboid.mjs goalFor)
      ...(["item", "place", "car", "heal", "other"].includes(g?.on) ? { on: g.on } : {}),
      ...(Number(g?.n) >= 1 ? { n: Math.min(9999, Math.round(Number(g.n))) } : {}),
      ...(Array.isArray(g?.words) && g.words.length ? { words: g.words.filter((w) => typeof w === "string" && w.trim().length > 1).map((w) => w.trim().slice(0, 40)).slice(0, 8) } : {}) })).filter((g) => g.text).slice(0, 30);
    this.write("goals.json", this.goalsByWorld);
    return this.goals();
  }
  /** Companion life in this world: personal projects, named places, secret pranks. */
  life() {
    const w = this.config.world;
    const l = (this.lifeByWorld[w] ||= {});
    if (!isObj(l.projects)) l.projects = {};
    for (const k of ["routines", "haunts", "encounters"]) if (!isObj(l[k])) l[k] = {};
    if (!isObj(l.chests)) l.chests = {};          // v0.31: chests at the base (what the game script last saw in them)
    if (!Array.isArray(l.places)) l.places = [];
    if (!Array.isArray(l.pranks)) l.pranks = [];
    if (!isObj(l.bonds)) l.bonds = {};            // v0.59.3: how each companion feels about the others (its own view)
    return l;
  }
  saveLife() { this.write("world-life.json", this.lifeByWorld); }
  /**
   * v0.139.0: the spots of one Minecraft world (id: coords.mjs worldId) become the ones in use; those of the world before
   * are put aside. carry: the new world is the same one under another name, so its spots come along.
   */
  useCoords(id, { save = this.config.world, carry = false } = {}) {
    const l = (this.lifeByWorld[save] ||= {}), from = l.coordsOf || "";
    if (!id || from === id) return false;
    const aside = (this.coordsBySave[save] ||= {}), set = {};
    for (const k of Object.keys(COORD_FIELDS)) if (l[k] !== undefined) set[k] = l[k];
    if (from || !carry) { if (!isEmptySet(set)) aside[from || "?"] = structuredClone(set); else delete aside[from || "?"]; }
    const back = aside[id];
    if (back || !carry) for (const [k, empty] of Object.entries(COORD_FIELDS)) l[k] = structuredClone(back?.[k] ?? empty());
    l.coordsOf = id;
    // put aside first: a stop between the two writes leaves a copy too many, never one too few
    this.write("world-coords.json", this.coordsBySave); this.saveLife();
    this.onCoords?.(save, from, id, carry && !back);
    return true;
  }
  /** v0.139.0: spots recorded in a world before the player chose its save go to that save. */
  giveCoords(from, to, id) {
    const set = this.coordsBySave[from]?.[id];
    if (!set || from === to) return;
    delete this.coordsBySave[from][id];
    const has = (this.coordsBySave[to] ||= {})[id];
    if (isEmptySet(has)) this.coordsBySave[to][id] = set;
    this.write("world-coords.json", this.coordsBySave);
  }
  /** v0.139.0: places and chests of this save that are in its other Minecraft worlds. */
  otherSpots() {
    const l = this.lifeByWorld[this.config.world], now = l?.coordsOf, out = [];
    // a copy of a world has the same houses: those are here too
    const key = (p) => `${p.dim || ""}|${p.x}|${p.y}|${p.z}`, here = new Set([...(l?.places || []), ...Object.values(l?.chests || {})].map(key));
    for (const [id, set] of Object.entries(this.coordsBySave?.[this.config.world] || {})) if (id !== now) out.push(...(set.places || []), ...Object.values(set.chests || {}).map((c) => ({ ...c, name: c.label || "a chest" })));
    return out.filter((p) => !here.has(key(p)));
  }
  /** v0.139.0: what the hub's page says about them: [{ label, places, chests }]. */
  asideView() {
    const now = this.lifeByWorld[this.config.world]?.coordsOf, known = worldsOf(this.saveMeta[this.config.world]);
    return Object.entries(this.coordsBySave?.[this.config.world] || {}).filter(([id, set]) => id !== now && !isEmptySet(set))
      .map(([id, set]) => ({ label: known.find((w) => worldId(w) === id)?.label || id.replace(/#[^#]*$/, "").replace(/^\?$/, ""), places: (set.places || []).length, chests: Object.keys(set.chests || {}).length }));
  }
  memory(world = this.config.world) {
    // Preserve identity across reads (status polling may interleave with a digest).
    const raw=this.memoryByWorld[world];
    this.normalized ||= new WeakSet();
    if (this.normalized.has(raw)) return raw;
    const mem=this.memoryByWorld[world]=normalizeMemory(raw), cast=this.saveMeta?.[world]?.cast;
    const here=(this.characters || []).filter(c=>(cast?.[c.id] ?? c.enabled)!==false);
    mem.core.people=toNames(mem.core.people,here); mem.core.relations=toNames(mem.core.relations,here);
    this.normalized.add(mem);
    return mem;
  }
  ownsSession(row) {
    const meta=this.saveMeta[row?.world];
    return !!meta && !row.detached && (!row.saveId || row.saveId===meta.saveId);
  }
  saveMemory() { this.write("memory.json", this.memoryByWorld); }
  /** Replace the life data of this world (from the UI), cleaned. */
  setLife(v) {
    const l = this.life();
    if (isObj(v?.projects)) {
      l.projects = {};
      for (const [k, p] of Object.entries(v.projects)) {
        if (!isObj(p) || (!String(p.text || "").trim() && !(Array.isArray(p.finished) && p.finished.length))) continue;
        l.projects[k.toLowerCase()] = { who: String(p.who || k), text: String(p.text || "").trim().slice(0, 160), parts: (Array.isArray(p.parts) ? p.parts : []).map((x) => ({ text: String(x?.text || "").trim().slice(0, 120), done: Boolean(x?.done) })).filter((x) => x.text).slice(0, 8), at: Number(p.at) || Date.now(), finished: (Array.isArray(p.finished) ? p.finished : []).map(String) };
      }
    }
    const homeMetadata = x => {
      const old=l.places.find(p=>p.id===x.id && p.owner===x.owner && p.dim===x.dim && ["x","y","z"].every(k=>p[k]===Number(x[k])));
      return old?.house ? {house:old.house,built:!!old.built} : {};
    };
    if (Array.isArray(v?.places)) l.places = v.places.filter((x) => isObj(x) && String(x.name || "").trim() && [x.x, x.y, x.z].every((n) => Number.isFinite(Number(n)))).map((x) => ({ ...homeMetadata(x), id: String(x.id || newId("pl")), name: String(x.name).trim().slice(0, 60), x: Math.round(x.x), y: Math.round(x.y), z: Math.round(x.z), dim: String(x.dim || ""), owner: String(x.owner || ""), at: Number(x.at) || Date.now(), ...(typeof x.protect === "boolean" ? { protect: x.protect } : {}), ...(Number(x.r) > 0 ? { r: Math.max(2, Math.min(16, Math.round(Number(x.r)))) } : {}) })).slice(0, 60);
    if (Array.isArray(v?.pranks)) l.pranks = v.pranks.filter((x) => isObj(x) && String(x.what || "").trim()).map((x) => ({ id: String(x.id || newId("pr")), who: String(x.who || ""), what: String(x.what).trim().slice(0, 200), x: Number.isFinite(x.x) ? x.x : null, y: Number.isFinite(x.y) ? x.y : null, z: Number.isFinite(x.z) ? x.z : null, at: Number(x.at) || Date.now(), found: Boolean(x.found) })).slice(-30);
 // v0.59.3: bonds ({ who: { other: { text, at } } }) - the UI can edit or remove them
    if (isObj(v?.bonds)) {
      l.bonds = {};
      for (const [k, row] of Object.entries(v.bonds)) {
        if (!isObj(row)) continue;
        const out = {};
        for (const [n, b] of Object.entries(row).slice(0, 12)) { const text = String(isObj(b) ? b.text : b || "").trim().slice(0, 80); if (text && String(n).trim()) out[String(n).trim().slice(0, 30)] = { text, at: Number(b?.at) || Date.now() }; }
        if (Object.keys(out).length) l.bonds[k.toLowerCase()] = out;
      }
    }
    this.saveLife();
    return l;
  }
  /** Lore = what the user wrote about the world (setting, rules, places). Memory = notes of what happened (kept up to date by session digests). */
  worldLore(context = "") { const p = this.worldInfoParts(context); return [p.constant, p.triggered].filter(Boolean).join("\n"); }
  setWorldLore(text) { this.loreByWorld[this.config.world] = String(text || ""); this.write("world-lore.json", this.loreByWorld); }
  worldMemory() { return this.worlds[this.config.world] || ""; }
  setWorldMemory(text) { this.worlds[this.config.world] = String(text || ""); this.saveWorlds(); }
}

export function writeJson(target,value) {
  const tmp=target+".tmp";
  fs.writeFileSync(tmp,JSON.stringify(value,null,2),"utf8");
  fs.renameSync(tmp,target);
}

export function newId(prefix) {
  return prefix + "_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
