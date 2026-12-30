// Bridges into the game:
//  1) chat bridge: a tiny KubeJS client script (already-installed mod in many packs) polls a JSON file
//     the hub writes and prints new character lines into the Minecraft chat. No new mod, file only.
//  2) mod link: PlayerEngine/Player2NPC 1.4.0 send every AI call to http://127.0.0.1:<port> when
//     %APPDATA%\game.player2.client\api.port holds a port number. Writing the hub's port there makes
//     the hub the "brain" of the in-game NPCs.
import fs from "node:fs";
import crypto from "node:crypto";
import { SUNLIT_RELAY } from "./sunlit-relay.mjs";
import { WAREHOUSE_RELAY } from "./warehouse-relay.mjs";
import { CHAT_HELP, CHAT_ARGS, CHAT_ALIAS } from "./chathelp.mjs";
import { Catalog, ITEMS_NAME } from "./catalog.mjs";
import { labelsFile } from "./storage.mjs";
import path from "node:path";

export const CHAT_PREFIX = "[AI] ";
const SCRIPT_NAME = "companion_hub.js";
const OUT_NAME = "companion_hub_out.json";
export const CFG_NAME = "companion_hub_cfg.json";

export const CHAT_SCRIPT = `// Companion Hub chat bridge (made by the hub's "게임 채팅창에 대사 표시" button).
// Shows the hub's character lines in the game chat. It only reads kubejs/${OUT_NAME}.
// Safe to delete: remove this file (or use the hub's remove button) and restart the game.
let companionHubLast = -1
let companionHubTick = 0
ClientEvents.tick(event => {
  companionHubTick++
  if (companionHubTick % 10 != 0) return
  let player = event.player
  if (!player) return
  let data = null
  try { data = JsonIO.read('kubejs/${OUT_NAME}') } catch (e) { data = null }
  if (!data || !data.lines) { if (companionHubLast < 0) companionHubLast = 0; return }
  let first = companionHubLast < 0
  if (first) companionHubLast = 0
  data.lines.forEach(line => {
    let id = Number(line.id)
    if (id <= companionHubLast) return
    companionHubLast = id
    if (!first) player.tell(Text.of(String(line.text)))
  })
})

// Screenshot on request: when the hub changes "shot" in kubejs/${CFG_NAME}, save a normal screenshot (same as F2,
// into the screenshots folder) so the characters can see what the player sees. Nothing is sent anywhere by this script.
let companionHubShot = -1
let companionHubShotTick = 0
ClientEvents.tick(event => {
  companionHubShotTick++
  if (companionHubShotTick % 10 != 0) return
  let cfg = null
  try { cfg = JsonIO.read('kubejs/${CFG_NAME}') } catch (e) { cfg = null }
  if (!cfg || cfg.shot == null) return
  let id = Number(cfg.shot)
  if (companionHubShot < 0) { companionHubShot = id; return }
  if (id == companionHubShot) return
  companionHubShot = id
  // Resetting the hub counter at startup is not a capture request.
  if (!(id > 0) || Math.abs(Date.now() - id) > 5000) return
  try {
    if (!Client.level || !Client.player || Client.screen || Client.getOverlay()) return
    let Screenshot = Java.loadClass('net.minecraft.client.Screenshot')
    Screenshot.grab(Client.gameDirectory, Client.getMainRenderTarget(), msg => {})
  } catch (err) { console.log('Companion Hub screenshot failed: ' + err) }
})

// Skins (v0.17): the hub lists each character's skin address in kubejs/${CFG_NAME}; a companion already standing in
// the world gets the new picture here without summoning it again.
let companionHubSkinTick = 0
let companionHubSkinCls = null
ClientEvents.tick(event => {
  companionHubSkinTick++
  if (companionHubSkinTick % 40 != 7) return
  let cfg = null
  try { cfg = JsonIO.read('kubejs/${CFG_NAME}') } catch (e) { cfg = null }
  if (!cfg || !cfg.skins) return
  try {
    if (!companionHubSkinCls) companionHubSkinCls = Java.loadClass('com.player2.playerengine.player2api.Character')
    let level = Client.level
    if (!level) return
    level.entitiesForRendering().forEach(e => {
      if (String(e.type) != 'player2npc:aicompanion') return
      let ch = e.getCharacter()
      if (!ch) return
      let want = cfg.skins[String(ch.name()).toLowerCase()]
      if (want === undefined || want === null) return
      want = String(want)
      if (String(ch.skinURL() || '') == want) return
      e.setCharacter(new companionHubSkinCls(ch.id(), ch.name(), ch.shortName(), ch.greetingInfo(), ch.description(), want, ch.voiceIds()))
      e.textureLocation = null
    })
  } catch (err) { if (companionHubSkinTick % 1200 == 7) console.log('Companion Hub skin failed: ' + err) }
})
`;

export const TIDY_NAME = "companion_hub_chat_tidy.js";
export const TIDY_SCRIPT = `// Companion Hub chat tidy (made by the hub). Greys out and shortens the AI companions' status / error lines in the
// game chat and drops repeats; chat typed by players is never touched. Safe to delete: remove this file, restart.
let companionHubTidyCfg = { at: 0, on: true, progress: 'hide', dedupe: 20, names: {}, bar: true }
let companionHubTidyBar = []   // v0.44.1: recent failures shown on the line above the hotbar: [{ text, until }]
let companionHubTidyMc = null
let companionHubTidySeen = {}
let companionHubTidyComp = null
function companionHubTidyConf() {
  let now = Date.now()
  if (now - companionHubTidyCfg.at < 5000) return companionHubTidyCfg
  companionHubTidyCfg.at = now
  try {
    let c = JsonIO.read('kubejs/__CFG__')
    if (c) {
      companionHubTidyCfg.on = c.chatTidy !== false
      companionHubTidyCfg.progress = String(c.chatProgress || 'hide')
      companionHubTidyCfg.dedupe = Math.max(0, Math.min(300, Number(c.chatDedupeSec === undefined ? 20 : c.chatDedupeSec)))
      companionHubTidyCfg.names = c.nameColors || {}
      companionHubTidyCfg.commands = c.chatCommands !== false
      companionHubTidyCfg.roster = String(c.matchNames || '').split(',').filter(n => n.length > 0)
      companionHubTidyCfg.places = String(c.chatPlaces || '').split('\\n').filter(n => n.length > 0)   // v0.174.0
      companionHubTidyCfg.undone = String(c.chatUndone || '').split('\\n').filter(n => n.length > 0)   // v0.175.0
      companionHubTidyCfg.works = String(c.chatWorks || '').split('\\n').filter(n => n.length > 0)
      companionHubTidyCfg.bar = c.chatErrorsToBar !== false
    }
  } catch (err) {}
  return companionHubTidyCfg
}
// true when the same key was shown within sec seconds (then the line is dropped)
function companionHubTidyRepeat(key, sec) {
  let now = Date.now()
  if (Object.keys(companionHubTidySeen).length > 300) companionHubTidySeen = {}
  let at = companionHubTidySeen[key] || 0
  if (sec > 0 && now - at < sec * 1000) return true
  companionHubTidySeen[key] = now
  return false
}
function companionHubTidyItem(t) { t = String(t).trim().replace('minecraft:', ''); return /[가-힣]/.test(t) ? t : t.toLowerCase().replace(/ /g, '_') }
function companionHubTidyWhy(r) {
  r = String(r || '').trim()
  if (/no_target_block_in_range|no matching block|no_target|not found nearby/i.test(r)) return '근처에 없음'
  if (/time ?out|timed_out/i.test(r)) return '시간 초과'
  if (/no_drops|tool too weak/i.test(r)) return '도구가 약함'
  if (/unreachable|cant_reach|can.t reach/i.test(r)) return '못 닿음'
  return r.length > 40 ? r.slice(0, 40) + '…' : r
}
const companionHubTidySteps = { mine_block: '캐기', follow_player: '따라가기', get_items: '구하기', goto: '이동', smelt: '굽기', craft: '만들기', deposit: '넣기', withdraw: '꺼내기', fish: '낚시' }
function companionHubTidyFail(short, chatText, cfg) {
  if (!cfg.bar) return chatText
  let now = Date.now()
  companionHubTidyBar = companionHubTidyBar.filter(b => b.until > now && b.text != short).slice(-1)
  companionHubTidyBar.push({ text: short, until: now + 8000 })
  return { bar: true }
}
function companionHubTidyBarText() {
  let now = Date.now()
  companionHubTidyBar = companionHubTidyBar.filter(b => b.until > now)
  return companionHubTidyBar.map(b => '§c⚠ §7' + b.text).join('  ')
}
function companionHubTidyComponent(text) {
  if (!companionHubTidyComp) companionHubTidyComp = Java.loadClass('net.minecraft.network.chat.Component')
  return companionHubTidyComp.literal(text)
}
function companionHubTidyShowBar() {
  try {
    if (!companionHubTidyMc) companionHubTidyMc = Java.loadClass('net.minecraft.client.Minecraft')
    companionHubTidyMc.getInstance().gui.setOverlayMessage(companionHubTidyComponent(companionHubTidyBarText()), false)
    return true
  } catch (err) { return false }
}
// v0.44.1: a companion's talk line "<name> …" gets its name in the colour the hub gave it (chatNameColors)
function companionHubTidyTalk(text, cfg) {
  let m = /^<([^>]{1,32})> ([\\s\\S]*)$/.exec(text)
  if (!m) return null
  let c = cfg.names[String(m[1]).toLowerCase()]
  if (!c) return null
  return '<' + c + m[1] + '§r> ' + m[2]
}
// -> null (leave it), '' (drop it), { bar: true } (shown above the hotbar) or the new text (grey)
function companionHubTidyLine(text, cfg) {
  let m = /^\\[PlayerEngine\\] Step '([^']+)' stopped unexpectedly/.exec(text) || /^\\[PlayerEngine\\] '([^']+)' 단계가 예기치 않게 중단됨/.exec(text)
  if (m) {
    if (companionHubTidyRepeat('step|' + m[1], Math.max(30, cfg.dedupe))) return ''
    return companionHubTidyFail('작업 멈춤: ' + (companionHubTidySteps[m[1]] || m[1]), '§8· 작업 멈춤: ' + (companionHubTidySteps[m[1]] || m[1]) + '§r', cfg)
  }
  m = /^(?:§7)?\\[허브\\] ([\\s\\S]*?)(?:§r)?$/.exec(text)
  if (m) {
    if (companionHubTidyRepeat('hub|' + m[1], cfg.dedupe)) return ''
    return '§8[허브]§7 ' + m[1] + '§r'
  }
  m = /^\\[([A-Za-z0-9_]{2,16})\\] ([\\s\\S]+)$/.exec(text)
  if (!m || m[1] == 'AI' || m[1] == 'PlayerEngine') return null
  let who = m[1], what = m[2].trim(), k
  if (who == 'Automatone' && /^failed/i.test(what)) {
    if (companionHubTidyRepeat('autofail', 300)) return ''
    return '§8· §7따라오던 동료 하나가 나한테 오는 길을 못 찾았어요 (높은 곳 · 물 건너 · 막힌 곳이면 잠깐 돌아다니다 다시 와요)§r'
  }
  if ((k = /^(mining|breaking) (\\S+)$/.exec(what)) || (k = /^collecting (\\S+) drop$/.exec(what))) {
    if (cfg.progress == 'hide') return ''
    let item = companionHubTidyItem(k[2] || k[1])
    if (companionHubTidyRepeat('prog|' + who + '|' + item, 60)) return ''
    return '§8· §7' + who + ': ' + item + ' 캐는 중§r'
  }
  if ((k = /^mined (\\d+) (\\S+)$/.exec(what)) || (k = /^Mined (\\d+) x (.+?)\\.?$/.exec(what)) || (k = /^(\\d+)개의 (.+?)을\\(를\\) 캤어요\\.?$/.exec(what))) {
    let item = companionHubTidyItem(k[2])
    if (companionHubTidyRepeat('mined|' + who + '|' + item + '|' + k[1], 15)) return ''
    return '§8· §7' + who + ': ' + item + ' ' + k[1] + '개 캠§r'
  }
  if ((k = /^couldn.t mine (\\S+): (\\S+)$/i.exec(what)) || (k = /^Couldn.t mine (.+?) \\((.+)\\)\\.?$/i.exec(what)) || (k = /^(.+?)을\\(를\\) 캘 수 없었어요 \\((.+)\\)\\.?$/.exec(what))) {
    let item = companionHubTidyItem(k[1])
    if (companionHubTidyRepeat('minefail|' + who + '|' + item, Math.max(30, cfg.dedupe))) return ''
    return companionHubTidyFail(who + ': ' + item + ' 못 캠 (' + companionHubTidyWhy(k[2]) + ')', '§8· §7' + who + ': ' + item + ' 못 캠 (' + companionHubTidyWhy(k[2]) + ')§r', cfg)
  }
  if (/^could not obtain the requested item/i.test(what)) {
    if (companionHubTidyRepeat('obtain|' + who, Math.max(30, cfg.dedupe))) return ''
    return companionHubTidyFail(who + ': 필요한 걸 못 구함', '§8· §7' + who + ': 필요한 걸 못 구함§r', cfg)
  }
  if (companionHubTidyRepeat('npc|' + who + '|' + what, cfg.dedupe)) return ''
  return '§8· §7' + who + ': ' + what + '§r'
}
try {
  ForgeEvents.onEvent('net.minecraftforge.client.event.ClientChatReceivedEvent$System', event => {
    try {
      let cfg = companionHubTidyConf()
      if (!cfg.on) return
      let msg = event.getMessage()
      let text = String(msg.getString())
      if (event.isOverlay && event.isOverlay()) {
        // the hub's line above the hotbar (plan progress): recent failures ride along at its end
        let extra = cfg.bar ? companionHubTidyBarText() : ''
        if (extra) event.setMessage(companionHubTidyComponent(text + '  ' + extra))
        return
      }
      // Sunlit formats player chat as a system line. Both corner commands must reach the log.
      if (/(?:^|\\s)[!！](?:구역|모서리|범위|area|corner)(?:\\s+[12])?\\s*$/i.test(text.replace(/§./g,''))) return
      let talk = companionHubTidyTalk(text, cfg)
      if (talk !== null) {
        if (companionHubTidyRepeat('raw|' + text, Math.min(cfg.dedupe, 8))) { event.setCanceled(true); return }
        event.setMessage(companionHubTidyComponent(talk))
        return
      }
      let out = companionHubTidyLine(text, cfg)
      if (out === null) {
        // anything else from the server (not typed by a player): only exact repeats are dropped
        if (!/^<[^>]+> /.test(text) && companionHubTidyRepeat('raw|' + text, cfg.dedupe)) event.setCanceled(true)
        return
      }
      if (out === '') { event.setCanceled(true); return }
      if (typeof out == 'object') { if (companionHubTidyShowBar()) event.setCanceled(true); else event.setMessage(companionHubTidyComponent('§8· §7' + companionHubTidyBar[companionHubTidyBar.length - 1].text + '§r')); return }
      event.setMessage(companionHubTidyComponent(out))
    } catch (err) {}
  })
} catch (err) { console.log('Companion Hub chat tidy: ' + err) }
// v0.55.1: "Steve 입력 중..." just above the chat box while a companion's answer is being written (like WATUT's "is
// typing" for players). The server script keeps global.companionHubTyping = the names; drawn every frame, nothing when empty.
// Only work on an open chat EditBox. Never handle vanilla slash commands or send a line.
let companionHubHints = ${JSON.stringify(CHAT_HELP.flatMap(([,rows]) => rows.filter(([cmd])=>cmd.startsWith("!")).map(([cmd,,desc])=>[cmd.split(" · ")[0],desc])))}
let companionHubHintArgs = ${JSON.stringify(CHAT_ARGS)}   // v0.174.0: what may follow each command
let companionHubHintAlias = ${JSON.stringify(CHAT_ALIAS)}
// The choices for what is typed after a command: [[text before it, choice, what it does], ...]
function companionHubHintChoices(head, arg, cfg) {
  let node = companionHubHintArgs[companionHubHintAlias[head] || head], base = head + ' ', rest = arg, used = []
  for (let i = 0; node && i < 12; i++) {
    let cut = rest.indexOf(' ')
    if (cut < 0) break
    let word = rest.slice(0, cut), next = node.s && node.s[word] ? node.s[word] : node.any ? node.any : node.again ? node : null
    if (!next) break   // a place's name may have spaces: compared as a whole
    if (next === node) used.push(word.toLowerCase())
    else if (node.any === next) used = [word.toLowerCase()]
    base += word + ' '; rest = rest.slice(cut + 1); node = next
  }
  let out = [], tail = rest.toLowerCase()
  if (!node || !node.l) return out
  node.l.forEach(entry => {
    let list = entry == ':names' ? cfg.roster : entry == ':places' ? cfg.places : entry == ':works' ? cfg.works : entry == ':undone' ? cfg.undone : null
    if (list) (list || []).forEach(n => out.push([base, String(n), '']))
    else { let p = entry.split('|'); out.push([base, p[0], p[1] || '']) }
  })
  return out.filter(o => { let w = o[1].toLowerCase(); return w.indexOf(tail) == 0 && w != tail && used.indexOf(w) < 0 })
}
let companionHubSuggest = { raw:'', index:0, options:[] }
// GUI drawString and Font.drawInBatch are ambiguous in Forge Rhino (String vs Component).
// drawWordWrap accepts just FormattedText. The measured width keeps this to a single line.
function companionHubHudLine(g, font, t, x, y, color, bg) {
  if (!g.drawWordWrap) return false
  let pose = g.pose()
  pose.pushPose()
  try {
    if (!companionHubTypeComp) companionHubTypeComp = Java.loadClass('net.minecraft.network.chat.Component')
    let line = companionHubTypeComp.literal(String(t)), width = font.width(String(t))
    let m = pose.last().pose()
    m.translate(0.0, 0.0, 399.0)
    g.fill(x-3,y-1,x+width+5,y+10,bg)
    m.translate(0.0, 0.0, 1.0)
    try { g.drawWordWrap(font, line, x, y, width+4, color) }
    catch (err) {
      // A visual sequence has a distinct Java type from both overloaded text arguments.
      g.drawString(font, line.getVisualOrderText(), x, y, color, true)
    }
    return true
  } finally { pose.popPose() }
}
function companionHubHintState(screen) {
  if (!screen) return null
  if (!companionHubTypeChat) companionHubTypeChat = Java.loadClass('net.minecraft.client.gui.screens.ChatScreen')
  if (!(screen instanceof companionHubTypeChat)) return null
  let box = screen.getFocused()
  if (!box) return null
  let raw = String(box.getValue())
  if (raw[0] != '!' && raw[0] != '！') return null
  let cfg = companionHubTidyConf()
  if (cfg.commands === false) return null
  let s = companionHubSuggest
  if (s.raw != raw || s.box !== box) {
    s.box = box; s.raw = raw; s.index = 0; s.options = []
    let line = '!' + raw.slice(1), cut = line.lastIndexOf(' '), head = line.split(' ')[0]
    if (cut < 0) {
      companionHubHints.forEach(row => {
        let word = row[0].split(' ')[0]
        if (row[0].indexOf(line) == 0 && !s.options.some(o => o.value == word + ' ')) s.options.push({ label:row[0], value:word + ' ', note:row[1] })
      })
      // v0.174.0: the English and other spellings too, once a letter is typed
      if (line.length > 1) Object.keys(companionHubHintAlias).forEach(a => {
        if (a.indexOf(line.toLowerCase()) != 0) return
        let row = companionHubHints.filter(r => r[0].split(' ')[0] == companionHubHintAlias[a])[0]
        if (row) s.options.push({ label:a + ' = ' + row[0], value:a + ' ', note:row[1] })
      })
    } else {
      head = head.toLowerCase()
      companionHubHintChoices(head, line.slice(head.length + 1), cfg).forEach(o => { s.options.push({label:o[0]+o[1], value:o[0]+o[1]+' ', note:o[2]}) })
      let usage = companionHubHints.filter(row => row[0].split(' ')[0] == (companionHubHintAlias[head] || head))[0]
      if (usage) s.usage = usage[0]
      else s.usage = ''
    }
    if (cut < 0) s.usage = ''
  }
  return s
}
try {
  ForgeEvents.onEvent('net.minecraftforge.client.event.ScreenEvent$Render$Post', event => {
    try {
      let s = companionHubHintState(event.getScreen())
      if (!s || (!s.options.length && !s.usage)) return
      let g = event.getGuiGraphics(), mc = Java.loadClass('net.minecraft.client.Minecraft').getInstance()
      let first = Math.max(0,s.index-4), end = Math.min(first+5,s.options.length)
      let y = g.guiHeight() - 18 - (end-first+1)*11
      let line = (text,active) => {
        let t = String(text)
        while (t.length && mc.font.width(t) > g.guiWidth()-18) t = t.slice(0,-1)
        if (!companionHubHudLine(g, mc.font, t, 6, y, active ? -256 : -1, active ? -14727878 : -553648128))
          g.drawString(mc.font,t,6,y,active ? -256 : -1,true)
        y += 11
      }
      for (let i=first; i<end; i++) line((i == s.index ? '> ' : '  ')+s.options[i].label, i == s.index)
      let current = s.options[s.index]
      line((current ? 'Tab 완성  ↑↓ 선택  ' : '')+((current && current.note) || s.usage || ''),false)
    } catch (err) { if (!companionHubSuggest.error) { companionHubSuggest.error = true; console.log('Companion Hub hints: '+err) } }
  })
} catch (err) { console.log('Companion Hub hint overlay: '+err) }
try {
  ForgeEvents.onEvent('net.minecraftforge.client.event.ScreenEvent$KeyPressed$Pre', event => {
    let handled = false
    try {
      let key = event.getKeyCode()
      if (key != 258 && key != 264 && key != 265) return
      let s = companionHubHintState(event.getScreen())
      if (!s || !s.options.length || Number(s.box.getCursorPosition()) != s.raw.length) return
      if (key == 258) { let value = s.options[s.index].value; s.box.setValue(value); s.box.setCursorPosition(value.length) }
      else s.index = (s.index + (key == 264 ? 1 : -1) + s.options.length) % s.options.length
      handled = true
    } catch (err) { console.log('Companion Hub hint key: '+err) }
    if (handled) event.setCanceled(true)
  })
} catch (err) { console.log('Companion Hub hint keys: '+err) }
// The small north-up arena display stays readable even when dust particles are hidden.
function companionHubArenaHud(event) {
  let value = global.companionHubArena
  if (!value) return
  let a = JSON.parse(String(value))
  if (a.until < Date.now()) return
  let mc = Java.loadClass('net.minecraft.client.Minecraft').getInstance()
  if (mc.screen || mc.options.hideGui) return
  let g = event.getGuiGraphics(), x = 37, y = 43, r = 29
  g.fill(x-34,y-34,x+35,y+35,-1593835520)
  for (let i=0; i<100; i++) {
    let angle = 6.283185307179586*i/100, px = x+Math.round(r*Math.cos(angle)), py = y+Math.round(r*Math.sin(angle))
    g.fill(px,py,px+2,py+2,-12288)
  }
  a.points.forEach(p => {
    let px = x+Math.round(r*p[0]), py = y+Math.round(r*p[1])
    g.fill(px-2,py-2,px+2,py+2,p[2] ? -11141121 : -1)
  })
}
let companionHubTypeFallback = false
let companionHubTypeMc = null, companionHubTypeChat = null, companionHubTypeComp = null, companionHubTypeErr = false
function companionHubTypeFontMode() { return Java.loadClass('net.minecraft.client.gui.Font$DisplayMode').NORMAL }
try {
  ForgeEvents.onEvent('net.minecraftforge.client.event.RenderGuiEvent$Post', event => {
    try {
      try { companionHubArenaHud(event) } catch (hudErr) {}
      let names = global.companionHubTyping
      if (!names || !names.length) return
      if (!companionHubTypeMc) companionHubTypeMc = Java.loadClass('net.minecraft.client.Minecraft')
      if (!companionHubTypeChat) companionHubTypeChat = Java.loadClass('net.minecraft.client.gui.screens.ChatScreen')
      let mc = companionHubTypeMc.getInstance()
      if (mc.options.hideGui) return
      let g = event.getGuiGraphics()
      let h = g.guiHeight()
      let chatOpen = mc.screen instanceof companionHubTypeChat
      if (mc.screen && !chatOpen) return
      let dots = ['.', '..', '...'][Math.floor(Date.now() / 400) % 3]
      let text = names.slice(0, 3).join(', ') + (names.length > 3 ? ' +' + (names.length - 3) : '') + ' 입력 중' + dots
      let y = chatOpen ? h - 39 : h - 52
      if (chatOpen && mc.screen.getFocused && companionHubHintState(mc.screen)) return
      if (companionHubHudLine(g, mc.font, text, 5, y, -1, -1610612736)) return
      if (!companionHubTypeComp) companionHubTypeComp = Java.loadClass('net.minecraft.network.chat.Component')
      let comp = companionHubTypeComp.literal(text)
      let pose = g.pose()
      pose.pushPose()
      let drew = false
      if (!companionHubTypeFallback) try {
        let m = pose.last().pose()
        try { m.translate(0.0, 0.0, 400.0) } catch (e3) {}
        // Prefer the exact String overload. Some Rhino mappings coerce both String and Component.
        let sig = 'drawInBatch(java.lang.String,float,float,int,boolean,org.joml.Matrix4f,net.minecraft.client.renderer.MultiBufferSource,net.minecraft.client.gui.Font$DisplayMode,int,int)'
        try {
          // Forge may only expose the mapped method name from the running client's error log.
          if (!mc.font[sig]) sig = 'm_271703_'
          mc.font[sig](String(text), 5.0, y * 1.0, -1, false, m, g.bufferSource(), companionHubTypeFontMode(), -1610612736, 15728880)
        } catch (missing) {
          mc.font.drawInBatch(comp, 5.0, y * 1.0, -1, false, m, g.bufferSource(), companionHubTypeFontMode(), -1610612736, 15728880)
        }
        drew = true
      } catch (e4) { companionHubTypeFallback = true; if (!companionHubTypeErr) { companionHubTypeErr = true; console.log('Companion Hub typing line: ' + e4) } }
      if (!drew) { try { g.drawString(mc.font, String(text), 5, y, -1, true) } catch (e5) {} }
      pose.popPose()
      try { g.flush() } catch (e2) {}
    } catch (err) { if (!companionHubTypeErr) { companionHubTypeErr = true; console.log('Companion Hub typing line: ' + err) } }
  })
} catch (err) { console.log('Companion Hub typing line: ' + err) }
`.replace(/__CFG__/g, CFG_NAME);

export const WEAR_NAME = "companion_hub_armor.js";
export const WEAR_SCRIPT = `// Companion Hub armor wear (made by the hub): the AI companions' armor loses durability when they are hit, as a
// player's does. Safe to delete: remove this file, restart the game.
let companionHubWearCfg = { at: 0, on: true }
let companionHubWearTags = null
let companionHubWearSlots = null
function companionHubWearOn() {
  let now = Date.now()
  if (now - companionHubWearCfg.at > 5000) {
    companionHubWearCfg.at = now
    try { let c = JsonIO.read('kubejs/__CFG__'); if (c) companionHubWearCfg.on = c.companionArmorWear !== false } catch (err) {}
  }
  return companionHubWearCfg.on
}
try {
  ForgeEvents.onEvent('net.minecraftforge.event.entity.living.LivingHurtEvent', event => {
    try {
      let e = event.getEntity()
      if (!e || String(e.getClass().getName()).indexOf('AutomatoneEntity') < 0) return
      if (!companionHubWearOn()) return
      let inv = e.inventory
      if (!inv) return
      let src = event.getSource()
      if (!companionHubWearTags) companionHubWearTags = Java.loadClass('net.minecraft.tags.DamageTypeTags')
      if (src.is(companionHubWearTags.BYPASSES_ARMOR)) return
      let amount = Number(event.getAmount())
      if (!(amount > 0)) return
      if (!companionHubWearSlots) companionHubWearSlots = Java.loadClass('com.player2.playerengine.automaton.api.entity.LivingEntityInventory').ARMOR_SLOTS
      inv.damageArmor(src, amount, companionHubWearSlots)
    } catch (err) {}
  })
} catch (err) { console.log('Companion Hub armor wear: ' + err) }
let companionHubFarmGuardCfg = { at: 0, on: true }
try {
  ForgeEvents.onEvent('net.minecraftforge.event.level.BlockEvent$FarmlandTrampleEvent', event => {
    try {
      let e = event.getEntity()
      if (!e || String(e.getClass().getName()).indexOf('AutomatoneEntity') < 0) return
      let now = Date.now()
      if (now - companionHubFarmGuardCfg.at > 5000) { companionHubFarmGuardCfg.at = now; try { let c = JsonIO.read('kubejs/__CFG__'); if (c) companionHubFarmGuardCfg.on = c.farmGuard !== false } catch (err) {} }
      if (companionHubFarmGuardCfg.on) event.setCanceled(true)
    } catch (err) {}
  })
} catch (err) { console.log('Companion Hub farmland guard: ' + err) }
`.replace(/__CFG__/g, CFG_NAME);

const RELAY_NAME = "companion_hub_relay.js";
export const STATE_NAME = "companion_hub_state.json";
export const IN_NAME = "companion_hub_in.json";
export const EV_NAME = "companion_hub_ev.json";
export const SPOTS_NAME = "companion_hub_spots.json";   // v0.35.2: where each companion was, per world (put back after a restart)
export const SKILL_NAME = "companion_hub_skills.json";   // v0.53.0: skill books the companions read, per world
export const XP_NAME = "companion_hub_xp.json";   // v0.33: companions' experience points per world (kept by the game script)
import { NAVIGATION } from "./navigation.mjs";
import { companionHubWoodPlan } from "./woodcraft.mjs";

const RELAY_RAW = `// priority: 1000
// Companion Hub chat relay (made by the hub). Safe to delete; restart the game afterwards.
// Some packs replace the normal chat with their own coloured chat (this pack: chatColors.js cancels the
// chat event), so the PlayerEngine / Player2NPC companions never hear the player. This passes each chat
// line on to them. It does nothing when that mod is not installed.
function companionHubTry(f) { try { return f() } catch (e) { return null } }
// The pack's Rhino exposes the trig functions but omits the Math constants.
const companionHubPi = 3.141592653589793
let companionHubCfg = { clearLeaves: true }
let companionHubCM = null
let companionHubUM = null
let companionHubGoXZ = null
// The companion's character name (the entity's own name is just "entity.player2npc.aicompanion").
function companionHubName(e) {
  let n = companionHubTry(() => String(e.getCharacter().name()))
  if (!n) n = companionHubTry(() => String(e.getCharacter().shortName()))
  if (!n) n = companionHubTry(() => String(e.name.getString()))
  return n || ''
}
// Is it doing a real job (given by the AI or the player)? null = unknown.
function companionHubBusy(e) {
  return companionHubTry(() => Boolean(e.controller.hasActiveNonIdleUserTask()))
}
try { companionHubGoXZ = Java.loadClass('com.player2.playerengine.tasks.movement.GetToXZTask') } catch (e) { companionHubGoXZ = null }
// Every companion in every loaded world. Invalidate on spawn, filter removed entities between scans.
let companionHubListTick = -1
let companionHubList = []
let companionHubTicks = 0
// v0.35.1: every tick handler runs inside this, so one bad line is logged once in a while with where it was, instead
// of "Error in 'ServerEvents.tick'" twenty times a second without a hint (11-27 23:07 .. 23:19: 616 of them).
// v0.35.2: walks the hub starts on its own (strolls, walking to a block-hand cell) never break blocks on the way.
// PlayerEngine keeps one Baritone Settings per companion (allowBreak is read when a path is planned); it is switched
// off for that walk and back on as soon as the companion does anything else.
let companionHubSoftWalks = {}
function companionHubSoftWalk(e, task, zone) {
  if (!zone && companionHubCfg.softWalk === false) return
  let key = companionHubUuid(e) || companionHubName(e)
  let st = companionHubTry(() => e.controller.getBaritoneSettings()) || companionHubTry(() => e.controller.getBaritone().settings())
  if (!st) return
  let old = companionHubSoftWalks[key]
  let was = old && old.st === st ? old.was : companionHubTry(() => st.allowBreak.get())
  if (was == null || companionHubTry(() => { st.allowBreak.set(false); return true }) !== true) return
  let parkour = old && old.st === st ? old.parkour : null
  let place = old && old.st === st ? old.place : null
  // Only suppress scaffolding near a structure. A route can continue outdoors.
  if (zone=='indoors' || zone=='boundary') {
    if (place==null) place=companionHubTry(()=>st.allowPlace.get())
    if (parkour==null) parkour=companionHubTry(()=>st.allowParkourPlace.get())
    if (place!=null) companionHubTry(()=>st.allowPlace.set(false))
    if (parkour!=null) companionHubTry(()=>st.allowParkourPlace.set(false))
  }
  let boundary=zone=='boundary' && (!old || old.boundary)
  companionHubSoftWalks[key] = { e:e, task:task || (old && old.task), was:was, st:st, place:place, parkour:parkour,
    boundary:boundary, zoneUntil:zone ? companionHubTicks+11 : (old && old.zoneUntil) }
  return true
}
function companionHubSoftWalkKeys() { for (let k in companionHubSoftWalks) return true; return false }
function companionHubSoftWalkTick() {
  Object.keys(companionHubSoftWalks).forEach(k => {
    let w = companionHubSoftWalks[k]
    let cur = companionHubTry(() => w.e.controller.getUserTaskChain().getCurrentTask())
    let alive = companionHubTry(() => w.e.isAlive()) !== false
    let same = cur && (cur === w.task || companionHubTry(() => cur.equals(w.task)) === true)
    if (alive && same && companionHubDim(w.e)==companionHubCavern && !w.boundary) return
    if (alive && (!cur || same) && w.zoneUntil >= companionHubTicks) return
    if (w.parkour!=null) { companionHubTry(()=>w.st.allowParkourPlace.set(w.parkour)); w.parkour=null }
    if (w.place!=null) { companionHubTry(()=>w.st.allowPlace.set(w.place)); w.place=null }
    if (alive && same && !w.boundary) return
    companionHubTry(() => w.st.allowBreak.set(w.was))
    delete companionHubSoftWalks[k]
  })
}
let companionHubTickErrs = {}
const companionHubCavern = 'society:skull_cavern'
// Sample only relay callbacks, not time spent in other mods or paused between ticks.
let companionHubCaveSample = null, companionHubRelaySample = null
function companionHubCaveTick(server) {
  let s = companionHubRelaySample, now = Date.now()
  if (s) {
    s.gap = Math.max(s.gap,now-s.last)
    s.last = now
    s.max = Math.max(s.max,s.tick)
    s.total += s.tick
    s.tick = 0
    s.n++
  }
  if (companionHubTicks % 10 != 1) return
  let active = companionHubDim(companionHubOwner(server)) == companionHubCavern
  if (s && (s.cave != active || s.n >= (s.cave ? 100 : 400))) {
    if (s.cave || s.max >= 50 || now-s.start>s.n*60) console.log('Companion Hub ' + (s.cave ? 'Skull Cavern' : 'performance') + ': ' + s.n + ' ticks, relay callbacks ' + s.total + 'ms total, peak tick ' + s.max + 'ms, slowest ' + s.label + ' ' + s.slow + 'ms, elapsed ' + (now-s.start) + 'ms including pauses, longest gap ' + s.gap + 'ms, loaded companions ' + companionHubList.length)
    companionHubRelaySample = null
  }
  if (!companionHubRelaySample) companionHubRelaySample = {cave:active,start:now,last:now,gap:0,n:0,total:0,max:0,tick:0,slow:0,label:'-'}
  companionHubCaveSample = active ? companionHubRelaySample : null
}
function companionHubOnTick(label, fn, every, at) {
  ServerEvents.tick(event => {
    if (every && companionHubHandsTick % every != at) return
    let s = companionHubRelaySample, start = s ? Date.now() : 0
    try { fn(event) } catch (err) {
      let msg = String(err)
      let line = companionHubTry(() => err.lineNumber) || ''
      let k = label + '|' + msg
      let rec = companionHubTickErrs[k] || (companionHubTickErrs[k] = { n: 0, at: 0 })
      rec.n++
      if (Date.now() - rec.at > 30000) { console.log('Companion Hub ' + label + (line ? ' (line ' + line + ')' : '') + ' failed x' + rec.n + ': ' + msg); rec.at = Date.now(); rec.n = 0 }
    } finally {
      if (s && s === companionHubRelaySample) {
        let ms = Date.now() - start
        s.tick += ms
        if (ms > s.slow) { s.slow = ms; s.label = label }
      }
    }
  })
}
companionHubOnTick('count tick', event => {
  companionHubTicks++
  companionHubCaveTick(event.server)
  if (companionHubSoftWalkKeys()) companionHubSoftWalkTick()
  if (companionHubTicks % 2 == 0 && companionHubSwimmers.length) companionHubSwimTick(event.server)
})
let companionHubSwimmers = []
// v0.95.1 (12-23 03:40:55, the whole game closed): some mod items take for granted that whoever uses them on a block is a
// real player - Steve's engine right-clicked at its tower door with a Vinery wine bottle in hand and DrinkBlockItem threw,
// which no script can catch. Such items stay in the pockets, never in the hotbar or the off hand of a companion.
let companionHubRiskyNames = ['net.satisfy.vinery.core.item.DrinkBlockItem', 'net.satisfy.brewery.item.DrinkBlockItem',
  'net.satisfy.nethervinery.core.block.NetherDrinkBlockItem', 'satisfy.beachparty.item.SandBucketItem',
  'com.starfish_studios.hamsters.item.HamsterItem', 'com.cicada.longwings.item.ButterflyItem',
  'com.teamabnormals.buzzier_bees.common.item.BeeBottleItem', 'com.teamabnormals.buzzier_bees.common.item.BugBottleItem']
let companionHubRiskyCls = null, companionHubRiskyIds = {}
function companionHubRisky(st) {
  if (!st || st.isEmpty()) return false
  let id = String(st.id)
  if (id.indexOf('minecraft:') == 0) return false
  if (companionHubRiskyIds[id] === undefined) {
    if (!companionHubRiskyCls) {
      companionHubRiskyCls = []
      companionHubRiskyNames.forEach(n => { let c = companionHubTry(() => Java.loadClass(n)); if (c) companionHubRiskyCls.push(c) })
      console.log('Companion Hub safe hands: ' + companionHubRiskyCls.length + ' item classes kept out of companion hands')
    }
    let item = st.getItem()
    companionHubRiskyIds[id] = /^(?:nether)?vinery:[a-z_]*wine/.test(id) || companionHubRiskyCls.some(c => companionHubTry(() => item instanceof c) === true)
  }
  return companionHubRiskyIds[id]
}
function companionHubSafeHands(e) {
  let inv = companionHubTry(() => e.getLivingInventory())
  if (!inv || !inv.main) return 0
  let size = Number(inv.main.size()), moved = 0
  let room = () => {
    let safe = -1
    for (let i = 9; i < size; i++) {
      let st = inv.main.get(i)
      if (!st || st.isEmpty()) return i
      if (safe < 0 && !companionHubRisky(st)) safe = i
    }
    return safe
  }
  let put = (list, i) => {
    let st = list.get(i)
    if (!companionHubRisky(st)) return
    let to = room()
    if (to < 0) return
    let other = inv.main.get(to)
    inv.main.set(to, st)
    list.set(i, other)
    moved++
  }
  for (let i = 0; i < Math.min(9, size); i++) put(inv.main, i)
  if (inv.offHand && Number(inv.offHand.size()) > 0) put(inv.offHand, 0)
  return moved
}
// the list the other ticks keep fresh; asking for a new one here would walk every entity more often
companionHubOnTick('safe hands', () => { companionHubList.forEach(e => companionHubTry(() => companionHubSafeHands(e))) })
function companionHubSwimTarget(server, e) {
  let n = companionHubName(e).toLowerCase()
  let t = (companionHubCfg.swimTo || {})[n]
  if (t && t.length >= 3) return [Number(t[0]), t[1] === null || t[1] === undefined ? null : Number(t[1]), Number(t[2])]
  if ((companionHubCfg.following || []).indexOf(n) >= 0) {
    let o = companionHubLeader(server,n)
    if (o && companionHubDim(o) == companionHubDim(e)) return [o.x, o.y, o.z]
  }
  return null
}
function companionHubSwimTick(server) {
  if (companionHubCfg.swimAssist === false) { companionHubSwimmers = []; return }
  let speed = Math.max(0.08, Math.min(0.4, Number(companionHubCfg.swimSpeed || 0.2)))
  companionHubSwimmers.forEach(s => {
    let e = s.e
    if (companionHubWorkHeld(companionHubName(e))) return
    if (!companionHubTry(() => e.isAlive())) return
    let t = s.t
    let dx = t[0] - e.x, dz = t[2] - e.z, d = Math.sqrt(dx * dx + dz * dz)
    if (d < 2.5) return
    let level = e.level, fx = Math.floor(e.x), fz = Math.floor(e.z)
    if (!companionHubWetAt(level, fx, Math.floor(e.y + 0.2), fz) && !companionHubWetAt(level, fx, Math.floor(e.y + 1.0), fz)) return
    let headWet = companionHubWetAt(level, fx, Math.floor(e.y + 1.6), fz)
    companionHubTry(() => {
      let v = e.getDeltaMovement()
      let vx = Number(v.x()), vy = Number(v.y()), vz = Number(v.z())
      let ux = dx / d, uz = dz / d
      let along = vx * ux + vz * uz
      if (along < speed) { vx += ux * (speed - along) * 0.6; vz += uz * (speed - along) * 0.6 }
      if (headWet && (t[1] === null || t[1] >= e.y - 0.5)) vy = Math.max(vy, 0.06)
      e.setDeltaMovement(vx, vy, vz)
      return true
    })
    let yaw = Math.atan2(-dx, dz) * 180 / companionHubPi
    if (companionHubAngleOk(yaw)) { companionHubTry(() => e.setYRot(yaw)); companionHubTry(() => e.setYBodyRot(yaw)) }
  })
}
function companionHubCompanions(server) {
  if (companionHubListTick == companionHubTicks) return companionHubList
  if (companionHubListTick >= 0 && companionHubTicks-companionHubListTick < (companionHubCaveSample ? 20 : 5))
    return companionHubList.filter(companionHubPresent)
  let out = []
  let ok = companionHubTry(() => {
    server.getAllLevels().forEach(level => {
      let it = level.getAllEntities().iterator()
      while (it.hasNext()) {
        let e = it.next()
        if (e && String(e.type) == 'player2npc:aicompanion' && companionHubTry(() => e.isAlive()) !== false) { out.push(e); companionHubRemember(e) }
      }
    })
    return true
  })
  if (!ok) {
    out = []
    companionHubTry(() => {
      let p = server.getPlayerList().getPlayers().get(0)
      p.level.getEntitiesWithin(p.boundingBox.inflate(160)).forEach(e => { if (String(e.type) == 'player2npc:aicompanion') out.push(e) })
    })
  }
  companionHubList = out
  companionHubListTick = companionHubTicks
  return out
}
function companionHubDim(e) { return companionHubTry(() => String(e.level.dimension)) || '' }
function companionHubDist(a, b) {
  if (companionHubDim(a) != companionHubDim(b)) return 1e9
  let dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z
  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}
// v0.23: a companion far away (often outside the loaded area) cannot be moved with /tp - the world does not hold it
// right now. Player2NPC's own summon (the same as its summon key) brings it next to the player wherever it is.
let companionHubCompMgr = null
try { companionHubCompMgr = Java.loadClass('com.goodbird.player2npc.companion.CompanionManager') } catch (e) {}
let companionHubCharCls2 = null
try { companionHubCharCls2 = Java.loadClass('com.player2.playerengine.player2api.Character') } catch (e) {}
let companionHubChars = {}
// v0.94.3: the mod's link to the hub went away for a moment (12-22 21:42) and it started a web login with player2.game;
// every companion's next line waited for that login, for ten minutes. The link is back: give the waiting login the
// hub's own key, so nobody has to approve anything and they talk again.
function companionHubModAuth(server) {
  let p = companionHubOwner(server)
  if (!p) return
  let ok = companionHubTry(() => {
    let auth = Java.loadClass('com.player2.playerengine.player2api.auth.AuthenticationManager').getInstance()
    auth.checkAuthAsync(p, 'player2-ai-npc-minecraft')
    auth.authenticate(p, 'player2-ai-npc-minecraft').complete('companion-hub-local')
    return true
  }) === true
  companionHubEvent({ kind: 'modAuth', ok: ok })
}
let companionHubSummonAt = {}
function companionHubRemember(e) {
  let n = companionHubName(e).toLowerCase()
  let ch = n ? companionHubTry(() => e.getCharacter()) : null
  if (ch) companionHubChars[n] = ch
}
// v0.131.2: the character by the hub's own id. One remembered from a stray copy (its id was an op number) is not used.
function companionHubCharOf(n, id, label, desc, skin) {
  let ch = companionHubChars[n]
  let real = String(id || (companionHubCfg.charIds || {})[n] || '')
  if (ch && (!real || companionHubTry(() => String(ch.id())) == real)) return ch
  if (!real || !companionHubCharCls2) return ch
  return companionHubTry(() => new companionHubCharCls2(real, label, label, '', desc, skin, [real])) || null
}
function companionHubSummon(server, name, why) {
  let n = String(name || '').toLowerCase()
  let ps = companionHubTry(() => server.getPlayerList().getPlayers())
  let o = ps && ps.size() > 0 ? ps.get(0) : null
  let ch = companionHubCharOf(n, '', String(name), '', String((companionHubCfg.skins || {})[n] || ''))
  if (!o || !ch || !companionHubCompMgr) return false
  let w = String(why || '')
  let asked = w == 'asked' || w == 'player'
  let label = companionHubTry(() => String(ch.name())) || String(name)
  let f = companionHubSummonFail[n]
  if (!asked && companionHubArr(companionHubCfg.arriving).some(x => String(x) == n)) return false   // v0.94.0: about to log on
  if (!asked && f && Date.now() < f.until) return false
  if (!asked && Date.now() - (companionHubAwayAt[n] || 0) < 60000) return false
  if (Date.now() - (companionHubSummonAt[n] || 0) < (asked ? 3000 : 20000)) return false
  // v0.46.1: a companion the player sent away (Player2NPC's dismiss) is not brought back by the hub (12-05 00:38-01:36
  // the follow summon tried every 20 s for an hour: "… couldn't return to you" + "[허브] … 불러옴" 409 times)
  if (!asked && companionHubSentAway(o, ch)) {
    companionHubAwayAt[n] = Date.now()   // (looks again in a minute)
    if (Date.now() - (companionHubDismissTold[n] || 0) > 300000) {
      companionHubDismissTold[n] = Date.now()
      companionHubEvent({ kind: 'summon', name: label, ok: false, dismissed: true, why: w })
    }
    return false
  }
  if (companionHubDim(o) == companionHubCavern) {
    if (!asked && !companionHubCaveRoom(n)) { companionHubCaveStay(label); return false }
    companionHubCaveCrew[n] = Date.now()
  }
  companionHubSummonAt[n] = Date.now()
  let ok = companionHubTry(() => { companionHubCompMgr.get(o).ensureCompanionExists(ch); return true }) === true
  // v0.46.1: whether it really came is looked at a few seconds later (the summon can fail inside Player2NPC without an
  // error: "couldn't return to you"); only then the chat line, and a failed summon waits longer each time
  if (ok) companionHubSummonCheck.push({ n: n, label: label, why: w, t: companionHubLeafTick, ch: ch, far: companionHubLeafTick + (Date.now() - companionHubDimAt < 15000 ? 160 : 40) })
  else companionHubEvent({ kind: 'summon', name: label, ok: false, why: w })
  return ok
}
// v0.94.0: one companion logs on. The mod packed it away when the player left (nothing was dismissed), so it comes back
// from that copy with everything it had; where it stood is read before the summon puts it next to the player.
function companionHubArrive(server, op) {
  let ps = companionHubTry(() => server.getPlayerList().getPlayers())
  let o = ps && ps.size() > 0 ? ps.get(0) : null
  if (!o || !companionHubCompMgr) return
  if (op.all === true) { companionHubTry(() => companionHubCompMgr.get(o).summonAllCompanionsAsync()); return }
  let label = String(op.name || ''), n = label.toLowerCase()
  if (!n) return
  if (companionHubByName(server, n)) { companionHubEvent({ kind: 'arrive', name: label, ok: true }); return }
  let ch = companionHubCharOf(n, String(op.charId || ''), label, String(op.desc || ''), String(op.skin || ''))   // (op.id is the op's number)
  let spot = companionHubSpotOf(companionHubSpotRow(server), n)
  let ok = ch && companionHubTry(() => { companionHubCompMgr.get(o).ensureCompanionExists(ch); return true }) === true
  if (!ok) { companionHubEvent({ kind: 'arrive', name: label, ok: false }); return }
  companionHubArrivals = companionHubArrivals.filter(a => a.n != n)
  companionHubArrivals.push({ n: n, label: label, t: companionHubLeafTick, spot: spot })
}
let companionHubArrivals = []
function companionHubArriveTick(server) {
  if (!companionHubArrivals.length) return
  companionHubArrivals = companionHubArrivals.filter(a => {
    let e = companionHubByName(server, a.n)
    if (e) {
      companionHubTell(server, '§e' + a.label + ' 님이 게임에 들어왔어요§r')
      let r = companionHubSpotBack(server, e, a.spot)
      companionHubEvent({ kind: 'arrive', name: a.label, ok: true, back: r == 'back' })
      return false
    }
    if (companionHubLeafTick - a.t < 160) return true
    companionHubEvent({ kind: 'arrive', name: a.label, ok: false })
    return false
  })
}
let companionHubSummonFail = {}
let companionHubSummonCheck = []
let companionHubDismissTold = {}
let companionHubAwayAt = {}
// v0.46.1: Player2NPC keeps a dismissed companion as a saved snapshot until the player summons it
// (classifySummon -> RESTORE_DESPAWNED; hasManualDismissIntent where the class lets the script see it)
function companionHubSentAway(o, ch) {
  if (companionHubCfg.dismissRespect === false) return false
  let mgr = companionHubTry(() => companionHubCompMgr.get(o))
  if (!mgr || !ch) return false
  if (companionHubTry(() => mgr.hasManualDismissIntent(ch)) === true) return true
  return String(companionHubTry(() => mgr.classifySummon(ch)) || '') == 'RESTORE_DESPAWNED'
}
function companionHubSummonTick(server) {
  if (!companionHubSummonCheck.length) return
  let o = companionHubOwner(server)
  companionHubSummonCheck = companionHubSummonCheck.filter(c => {
    if (companionHubLeafTick - c.t < 40) return true   // two seconds
    let e = companionHubByName(server, c.n)
    if (o && e && companionHubDist(e, o) <= 48) {
      delete companionHubSummonFail[c.n]
      companionHubResetStroll(e, 900)
      if (c.stay && (companionHubCfg.following || []).indexOf(c.n)<0 && companionHubFollowCls &&
          companionHubTry(()=>e.controller.getUserTaskChain().getCurrentTask() instanceof companionHubFollowCls))
        companionHubTry(()=>e.controller.cancelUserTask())
      companionHubEvent({ kind: 'summon', name: c.label, ok: true, why: c.why })
      companionHubTry(() => o.tell(Text.of('§7[허브] ' + c.label + ' 불러옴 (멀리 있어서)§r')))
      return false
    }
    if (companionHubLeafTick < c.far) return true   // (v0.172.0: right after a portal the new place is still loading)
    if (o && c.why != 'asked' && c.why != 'player' && companionHubSentAway(o, c.ch)) {
      companionHubDismissTold[c.n] = Date.now()
      companionHubEvent({ kind: 'summon', name: c.label, ok: false, dismissed: true, why: c.why })
      return false
    }
    let f = companionHubSummonFail[c.n] || { n: 0, until: 0 }
    f.n++
    let wait = Math.min(600, 20 * Math.pow(3, f.n))
    f.until = Date.now() + wait * 1000
    companionHubSummonFail[c.n] = f
    companionHubEvent({ kind: 'summon', name: c.label, ok: false, why: c.why, fails: f.n, wait: wait })
    return false
  })
}
try {
  companionHubCM =Java.loadClass('com.player2.playerengine.player2api.manager.ConversationManager')
  companionHubUM = Java.loadClass('com.player2.playerengine.player2api.Event$UserMessage')
} catch (e) { companionHubCM = null }
let companionHubLastChat=0
PlayerEvents.chat(e => {
  companionHubLastChat=Date.now()
  if (!companionHubCM || !global.enableChatColors) return
  try {
    companionHubCM.onUserChatMessage(new companionHubUM(String(e.message), String(e.player.username), false, e.player.uuid))
  } catch (err) { console.log('Companion Hub relay failed: ' + err) }
})

// Lines typed in the hub (or its "say something" arrow) reach the companions as if the player said them in chat.
let companionHubInLast = -1
let companionHubInTick = 0
companionHubOnTick('chat in tick', event => {
  companionHubInTick++
  if (companionHubInTick % 10 != 0 || !companionHubCM) return
  let data = null
  try { data = JsonIO.read('kubejs/${IN_NAME}') } catch (e) { data = null }
  if (!data || !data.lines) { if (companionHubInLast < 0) companionHubInLast = 0; return }
  if (companionHubInLast < 0) companionHubInLast = 0
  let players = event.server.getPlayerList().getPlayers()
  if (players.size() == 0) return
  data.lines.forEach(line => {
    let id = Number(line.id)
    if (id <= companionHubInLast) return
    companionHubInLast = id
    if (id <= companionHubRelayLoadedAt || Date.now() - id > 60000) return
    try {
      let p = players.get(0)
      companionHubLastChat=Date.now()
      companionHubCM.onUserChatMessage(new companionHubUM(String(line.text), String(p.username), false, p.uuid))
    } catch (err) { console.log('Companion Hub inbox failed: ' + err) }
  })
})

// Senses: what the ground around someone is like, so the characters know whether they are in a cave, which way is
// open, where a drop or lava is. Read-only block lookups (about 100 per direction).
let companionHubDirs = [['N', 0, -1], ['NE', 1, -1], ['E', 1, 0], ['SE', 1, 1], ['S', 0, 1], ['SW', -1, 1], ['W', -1, 0], ['NW', -1, -1]]
function companionHubShort(id) { return String(id).replace('minecraft:', '') }
// v0.35.2: water in any form (water, seagrass, kelp, waterlogged blocks)
function companionHubWetAt(level, x, y, z) {
  let b = companionHubTry(() => level.getBlock(x, y, z))
  if (!b) return false
  if (/water|seagrass|kelp|bubble_column/.test(String(b.id))) return true
  return companionHubTry(() => !b.blockState.getFluidState().isEmpty()) === true
}
${NAVIGATION}
// v0.133.0 (12-26 02:24-02:30 Zero sat in a boat at the pond all session: every walk ended where it began, "/tp" does not
// take a rider along either, and each job failed as "cannot reach"). A companion with work to do gets out of what it sits
// in. Idle ones stay seated, and so does one that rides together with a player or next to a riding player.
function companionHubGetOut(e) {
  if (companionHubTry(() => Boolean(e.isPassenger())) !== true) return ''
  let v = companionHubTry(() => e.getVehicle())
  let id = v ? String(companionHubTry(() => String(v.type)) || 'vehicle') : 'vehicle'
  if (companionHubTry(() => { e.stopRiding(); return true }) !== true) return ''
  return id
}
let companionHubSeatTry = {}
function companionHubSeatTick(server) {
  let now = Date.now()
  companionHubCompanions(server).forEach(e => {
    if (companionHubTry(() => Boolean(e.isPassenger())) !== true) return
    let name = companionHubName(e), key = name.toLowerCase()
    if (companionHubBusy(e) !== true && !companionHubHandsBusy(key)) { delete companionHubSeatTry[key]; return }
    let owner = companionHubOwner(server)
    if (owner && companionHubDim(owner) == companionHubDim(e) && companionHubTry(() => Boolean(owner.isPassenger())) === true && companionHubDist(owner, e) <= 24) return
    let v = companionHubTry(() => e.getVehicle()), withPlayer = false
    if (v) companionHubArr(companionHubTry(() => v.getPassengers())).forEach(p => { if (companionHubTry(() => Boolean(p.player)) === true) withPlayer = true })
    if (withPlayer) return
    // a job right after sitting down on purpose may only be ending: two looks in a row
    let seen = companionHubSeatTry[key]
    if (!seen || now - seen > 10000) { companionHubSeatTry[key] = now; return }
    delete companionHubSeatTry[key]
    let from = companionHubGetOut(e)
    if (!from) return
    let level = e.level, x = Math.floor(e.x), y = Math.floor(e.y + 0.2), z = Math.floor(e.z)
    let land = companionHubTry(() => companionHubDryLand(level, x, y, z, 12)), id = companionHubUuid(e)
    if (land && id) companionHubTry(() => server.runCommandSilent('execute in ' + companionHubDim(e) + ' run tp ' + id + ' ' + land.join(' ')))
    companionHubEvent({ kind: 'dismount', name: name, from: from, x: Math.floor(e.x), y: Math.floor(e.y), z: Math.floor(e.z) })
  })
}
// the nearest dry spot to stand on (solid ground, feet and head free and dry) within r blocks
function companionHubDryLand(level, x, y, z, r, exactY) {
  for (let d = 1; d <= r; d++) {
    for (let dx = -d; dx <= d; dx++) for (let dz = -d; dz <= d; dz++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) != d) continue
      for (let k = 0; k < (exactY ? 5 : 7); k++) {
        let fy = y + [0, 1, -1, 2, -2, 3, -3][k], nx = x + dx, nz = z + dz
        if (!companionHubStandable(level,nx,fy,nz)) continue
        if (exactY && companionHubBehindWall({level:level,x:nx+0.5,y:fy,z:nz+0.5},[x,y,z])) continue
        if (companionHubLavaNear(level, nx, fy, nz) || companionHubHotSpot(level,nx,fy,nz)) continue
        return [nx + 0.5, fy, nz + 0.5]
      }
    }
  }
  return null
}
// v0.38.3: straight up to the top of the water (head in the air) when there is no dry land near
function companionHubSurface(level, x, y, z) {
  for (let dy = 1; dy <= 32; dy++) {
    if (companionHubWetAt(level, x, y + dy, z)) continue
    if (companionHubFree(level, x, y + dy, z) != 'free') return null
    return [x + 0.5, y + dy - 0.8, z + 0.5]
  }
  return null
}
function companionHubFree(level, x, y, z) {
  let b = level.getBlock(x, y, z)
  let id = String(b.id)
  if (id == 'minecraft:lava') return 'lava'
  if (id == 'minecraft:water') return 'water'
  let st = b.blockState
  if (st.isAir()) return 'free'
  let empty = companionHubTry(() => st.getCollisionShape(level, b.pos).isEmpty())
  return empty === true ? 'free' : 'solid'
}
function companionHubWalk(level, x, y, z, dx, dz, max) {
  let cy = y
  for (let i = 1; i <= max; i++) {
    let nx = x + dx * i, nz = z + dz * i
    let feet = companionHubFree(level, nx, cy, nz)
    let head = companionHubFree(level, nx, cy + 1, nz)
    if (feet == 'lava' || head == 'lava') return [i - 1, 'lava']
    if (feet == 'water') return [i - 1, 'water']
    if (companionHubHotSpot(level,nx,cy,nz)) return [i - 1, 'danger']
    if (companionHubRoadblock(String(level.getBlock(nx,cy,nz).id)) || companionHubRoadblock(String(level.getBlock(nx,cy+1,nz).id))) return [i-1,'wall']
    if (feet == 'solid') {
      if (companionHubStandable(level,nx,cy+1,nz) && companionHubFree(level,nx-dx,cy+2,nz-dz)=='free') { cy++; continue }
      return [i - 1, 'wall']
    }
    if (head == 'solid') return [i - 1, 'wall']
    let drop = 0
    while (drop < 4 && companionHubFree(level, nx, cy - 1 - drop, nz) == 'free') drop++
    if (drop >= 4) return [i - 1, 'drop']
    let below = companionHubFree(level, nx, cy - 1 - drop, nz)
    if (below == 'lava') return [i - 1, 'lava']
    if (below == 'water' && drop > 0) return [i - 1, 'water']
    if (companionHubHotSpot(level,nx,cy-drop,nz)) return [i-1,'danger']
    if (below=='solid' && !companionHubStandable(level,nx,cy-drop,nz)) return [i-1,'wall']
    cy -= drop
  }
  return [max, 'open']
}
function companionHubSense(level, e, localOnly) {
  // v0.39: + 0.6 (was 0.2): on a slab, stair or path the feet are half a block up and the slab itself counted as the
  // feet cell, so "on" named the block under it and every direction read as a wall right away
  let x = Math.floor(e.x), y = Math.floor(e.y + 0.6), z = Math.floor(e.z)
  let s = { x: x, y: y, z: z }
  let head = level.getBlock(x, y + 1, z)
  s.sky = companionHubTry(() => Boolean(head.canSeeSky))
  s.light = companionHubTry(() => Number(head.light))
  s.on = companionHubTry(() => companionHubShort(level.getBlock(x, y - 1, z).id))
  let inside = companionHubFree(level, x, y, z)
  if (inside == 'water' || inside == 'lava') s.inside = inside
  if (s.sky === false) {
    let up = 0
    while (up < 24 && companionHubFree(level, x, y + 2 + up, z) != 'solid') up++
    s.roof = up
    if (up < 24) {
      s.roofBlock = companionHubShort(level.getBlock(x, y + 2 + up, z).id)
      // v0.162.0: how thick it is up to the open air (a dirt hut's roof is 1, a cave's many)
      let h = companionHubTry(() => {
        if (!companionHubHmType) companionHubHmType = Java.loadClass('net.minecraft.world.level.levelgen.Heightmap$Types').MOTION_BLOCKING_NO_LEAVES
        return Number(level.getHeight(companionHubHmType, x, z))
      })
      if (h > y + 2 + up) s.cover = h - (y + 2 + up)
    }
  }
  // The eight long rays are only prompt context. Movement and hazard checks run independently.
  if (!localOnly) s.open = companionHubOpenWays(level,x,y,z)
  return s
}
function companionHubOpenWays(level,x,y,z) {
  let open = {}
  companionHubDirs.forEach(d => {
    let r = companionHubWalk(level, x, y, z, d[1], d[2], 16)
    open[d[0]] = r[1] == 'open' ? '16+' : r[0] + ' ' + r[1]
  })
  return open
}
// Spread prompt-only rays over the ten ticks before publication. Live feet, inventory,
// hazards and navigation never use a previous position's readings.
let companionHubWays=[]
function companionHubSurveyWays(server,slot) {
  if (slot==9) companionHubWays=[]
  if (companionHubCfg.senses===false) return
  let p=companionHubOwner(server)
  if (!p || companionHubDim(p)==companionHubCavern) return
  companionHubCompanions(server).forEach((e,i)=>{
    if (i%10!=slot || companionHubDist(e,p)>160) return
    let x=Math.floor(e.x), y=Math.floor(e.y+0.6), z=Math.floor(e.z), dim=companionHubDim(e)
    let same=companionHubWays.find(q=>q.dim==dim && q.x==x && q.y==y && q.z==z)
    let open=same ? same.open : companionHubTry(()=>companionHubOpenWays(e.level,x,y,z))
    if (open) companionHubWays.push({e:e,dim:dim,x:x,y:y,z:z,open:open})
  })
}
// Wider look (once a minute): the surface in 8 directions at 32 / 64 / 112 blocks, loaded chunks only.
let companionHubWideLast = null, companionHubWideScan = null
function companionHubWideTick(server,part) {
  if (!part) companionHubWideScan=null
  if (companionHubCfg.senses===false || (part && !companionHubWideScan)) return
  let p=companionHubOwner(server), dim=companionHubDim(p)
  if (!p || dim==companionHubCavern) { companionHubWideScan=null; return }
  if (!part) {
    let old=companionHubWideLast
    if (old && old.dim==dim && Math.abs(p.x-old.x)+Math.abs(p.z-old.z)<=40 && companionHubStateTick-old.tick<1200) return
    companionHubWideScan={dim:dim,x:Math.floor(p.x),y:Math.floor(p.y),z:Math.floor(p.z),samples:[],tick:companionHubStateTick}
  }
  let q=companionHubWideScan
  if (!q || q.dim!=dim || Math.abs(p.x-q.x)+Math.abs(p.z-q.z)>40) { companionHubWideScan=null; return }
  companionHubWide(p.level,q,companionHubDirs[part])
  if (part==7) { q.at=Date.now(); companionHubWideLast=q; companionHubWideScan=null }
}
function companionHubWide(level,q,d) {
  let n = Math.sqrt(d[1] * d[1] + d[2] * d[2])
  let rings = [32, 64, 112]
  rings.forEach(r => {
    let x = q.x + Math.round(d[1] / n * r), z = q.z + Math.round(d[2] / n * r)
    if (companionHubTry(() => level.hasChunk(x >> 4, z >> 4)) !== true) return
    let y = Math.min(q.y + 96, 318)
    let low = Math.max(q.y - 64, -60)
    let id = 'minecraft:air'
    while (y > low) {
      id = String(level.getBlock(x, y, z).id)
      if (id != 'minecraft:air' && id != 'minecraft:cave_air' && id != 'minecraft:void_air') break
      y--
    }
    q.samples.push({ dir: d[0], r: r, y: y, top: companionHubShort(id), biome: companionHubTry(() => companionHubShort(level.getBlock(x, y, z).biomeId)) })
  })
}

// v0.49.0: structures around the player (villages, temples, ruins, outposts …) so a following companion can say "look,
// a village!". Only the structure starts kept in chunks that are already loaded (within 8 chunks; nothing is loaded or
// generated for it), every 15 s. Each: [id, x, y, z (middle of its box), inside (1/0), distance].
let companionHubStructLast = []
// v0.50.0: the nearest campfire within 6 blocks of the player: [x, y, z, lit (1/0)] or null
let companionHubFireLast = null
function companionHubCampfireNear(level, p) {
  let px = Math.floor(p.x), py = Math.floor(p.y), pz = Math.floor(p.z)
  let best = null, bd = 1e9
  for (let dx = -6; dx <= 6; dx++) for (let dz = -6; dz <= 6; dz++) for (let dy = -2; dy <= 3; dy++) {
    let b = companionHubTry(() => level.getBlock(px + dx, py + dy, pz + dz))
    let id = b ? String(b.id) : ''
    if (id != 'minecraft:campfire' && id != 'minecraft:soul_campfire') continue
    let d = dx * dx + dz * dz + dy * dy
    if (d < bd) { bd = d; best = [px + dx, py + dy, pz + dz, companionHubTry(() => String(b.properties.get('lit'))) == 'false' ? 0 : 1] }
  }
  return best
}
function companionHubStructuresNear(level, p) {
  let R = Java.loadClass('net.minecraft.core.registries.Registries')
  let reg = level.registryAccess().registryOrThrow(R.STRUCTURE)
  let px = Math.floor(p.x), py = Math.floor(p.y), pz = Math.floor(p.z)
  let pcx = px >> 4, pcz = pz >> 4
  let out = []
  for (let dx = -8; dx <= 8; dx++) for (let dz = -8; dz <= 8; dz++) {
    let cx = pcx + dx, cz = pcz + dz
    if (companionHubTry(() => level.hasChunk(cx, cz)) !== true) continue
    let starts = companionHubTry(() => level.getChunk(cx, cz).getAllStarts())
    if (!starts) continue
    let it = companionHubTry(() => starts.entrySet().iterator())
    while (it && companionHubTry(() => it.hasNext()) === true) {
      let en = it.next()
      let st = companionHubTry(() => en.getValue())
      if (!st || companionHubTry(() => Boolean(st.isValid())) !== true) continue
      let id = companionHubTry(() => String(reg.getKey(en.getKey()))) || ''
      if (!id || id == 'null') continue
      let bb = companionHubTry(() => st.getBoundingBox())
      if (!bb) continue
      let x0 = Number(bb.minX()), y0 = Number(bb.minY()), z0 = Number(bb.minZ()), x1 = Number(bb.maxX()), y1 = Number(bb.maxY()), z1 = Number(bb.maxZ())
      let mx = Math.round((x0 + x1) / 2), my = Math.round((y0 + y1) / 2), mz = Math.round((z0 + z1) / 2)
      let inside = px >= x0 - 2 && px <= x1 + 2 && pz >= z0 - 2 && pz <= z1 + 2 && py >= y0 - 4 && py <= y1 + 4 ? 1 : 0
      let d = Math.round(Math.sqrt((mx - px) * (mx - px) + (mz - pz) * (mz - pz)))
      out.push([id, mx, my, mz, inside, d])
    }
  }
  out.sort((a, b) => a[5] - b[5])
  return out.slice(0, 10)
}

// v0.47.3: the open world: its folder under saves (level names repeat: two worlds can both be "New World"), its name
// and seed. Worked out once per world (a new world = a new server object).
let companionHubWorldCache = null
function companionHubWorldInfo(server) {
  if (companionHubWorldCache && companionHubWorldCache.s === server) return companionHubWorldCache.v
  let v = { name: '', dir: '', seed: '' }
  v.name = companionHubTry(() => String(server.getWorldData().getLevelName())) || ''
  v.dir = companionHubTry(() => {
    let LR = Java.loadClass('net.minecraft.world.level.storage.LevelResource')
    let fp = server.getWorldPath(LR.ROOT).toAbsolutePath().normalize()
    return String(fp.getFileName())
  }) || ''
  v.seed = companionHubTry(() => String(server.getWorldData().worldGenOptions().seed())) || ''
  companionHubWorldCache = { s: server, v: v }
  return v
}
// v0.108.3: the name the per-world files (spots, experience, skill books) go by = the folder. The shown name repeats: a new
// "New World" took over the spots of the old one, and the companions were sent 2000 blocks away, out of the loaded world.
function companionHubWorldKey(server) {
  let v = companionHubWorldInfo(server)
  return v.dir || v.name || 'world'
}
let companionHubSneak = { t: 0, was: false, presses: [] }
function companionHubLookedAt(server, p, maxD) {
  let look = p.getLookAngle()
  let lx = Number(look.x()), ly = Number(look.y()), lz = Number(look.z())
  let ex = Number(p.x), ey = Number(p.getEyeY()), ez = Number(p.z)
  let pd = companionHubDim(p)
  let best = null
  companionHubCompanions(server).forEach(e => {
    if (companionHubDim(e) != pd) return
    let dx = Number(e.x) - ex, dy = Number(e.y) + 1.0 - ey, dz = Number(e.z) - ez
    let d = Math.sqrt(dx * dx + dy * dy + dz * dz)
    if (d < 0.5 || d > maxD) return
    let c = (dx * lx + dy * ly + dz * lz) / d
    let need = d < 4 ? 0.92 : 0.97   // a body close by fills more of the view (v0.61.7: narrower)
    if (c >= need && (!best || c - need > best.m)) best = { e: e, m: c - need }
  })
  return best ? companionHubName(best.e) : ''
}
companionHubOnTick('sneak signal', event => {
  if (companionHubCfg.sneakFollow === false) return
  let sn = companionHubSneak
  sn.t++
  if (sn.t % 2 != 0) return
  let p = companionHubOwner(event.server)
  if (!p) return
  let down = companionHubTry(() => Boolean(p.isShiftKeyDown())) === true
  if (down && !sn.was) {
    if (sn.presses.length && sn.t - sn.presses[sn.presses.length - 1] > 10) { sn.presses = []; sn.bad = false }
    if (!sn.presses.length) sn.at = [Number(p.x), Number(p.z)]
    sn.presses.push(sn.t)
  }
  if (!down && sn.was && sn.presses.length && sn.t - sn.presses[sn.presses.length - 1] > 6) sn.bad = true   // held too long = sneaking
  if (down && sn.presses.length && sn.t - sn.presses[sn.presses.length - 1] > 6) sn.bad = true
  sn.was = down
  if (!sn.presses.length || down || sn.t - sn.presses[sn.presses.length - 1] < 10) return
  let n = sn.presses.length, bad = sn.bad, from = sn.at || [p.x, p.z]
  sn.presses = []; sn.bad = false
  if (n < 2 || bad) return
  if (Math.abs(Number(p.x) - from[0]) + Math.abs(Number(p.z) - from[1]) > 0.8) return   // walking while sneaking
  let target = companionHubTry(() => companionHubLookedAt(event.server, p, 12)) || ''
  companionHubEvent({ kind: 'sneak', n: n, target: target, x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z), dim: companionHubDim(p) })
})
// Every 5 seconds: write what the player is doing to kubejs/${STATE_NAME} so the hub's characters
// know the situation (position, biome, health, inventory, nearby mobs). Nothing else reads or changes the game.
let companionHubStateTick = 0
companionHubOnTick('state tick', event => {
  companionHubStateTick++
  let slot=companionHubStateTick%100
  if (slot>=90) return companionHubSurveyWays(event.server,99-slot)
  if (slot>=61 && slot<=68) return companionHubWideTick(event.server,slot-61)
  if (slot) return
  try {
    let players = event.server.getPlayerList().getPlayers()
    if (players.size() == 0) return
    let p = players.get(0)
    let level = p.level
    let state = { at: Date.now() }
    state.name = companionHubTry(() => String(p.username))
    state.x = companionHubTry(() => Math.floor(p.x))
    state.y = companionHubTry(() => Math.floor(p.y))
    state.z = companionHubTry(() => Math.floor(p.z))
    state.dimension = companionHubTry(() => String(level.dimension))
    let cavern = state.dimension == companionHubCavern
    state.biome = companionHubTry(() => String(p.block.biomeId))
    state.sky = companionHubTry(() => Boolean(level.canSeeSky(p.blockPosition())))
    state.health = companionHubTry(() => Math.ceil(p.health))
    state.maxHealth = companionHubTry(() => Math.ceil(p.maxHealth))
    state.food = companionHubTry(() => Number(p.foodData.foodLevel))
    state.xp = companionHubTry(() => Number(p.xpLevel))
    state.held = companionHubTry(() => String(p.mainHandItem.id))
    state.looking = companionHubTry(() => String(p.rayTrace(6).block.id))
    // v0.38.3: where the player looks (up to 24 blocks), for "내가 보고 있는 블럭 캐줘" (11-29 00:50 nobody could)
    state.lookAt = companionHubTry(() => { let b = p.rayTrace(24).block; if (!b || /air$/.test(String(b.id))) return null; return [Number(b.x), Number(b.y), Number(b.z), companionHubShort(String(b.id))] })
    state.time = companionHubTry(() => Number(level.getDayTime() % 24000))
    state.peerDeals = true
    state.peerLoans = true
    state.yard = true
    state.raining = companionHubTry(() => Boolean(level.isRaining()))
    state.thunder = companionHubTry(() => Boolean(level.isThundering()))
    state.inventory = companionHubTry(() => {
      let inv = {}
      p.inventory.allItems.forEach(stack => {
        let id = String(stack.id)
        inv[id] = (inv[id] || 0) + Number(stack.count)
      })
      return inv
    })
    companionHubTry(() => {
      let mobs = {}
      let hostile = 0
      level.getEntitiesWithin(p.boundingBox.inflate(16)).forEach(e => {
        if (!e.living || e.player) return
        let id = String(e.type)
        mobs[id] = (mobs[id] || 0) + 1
        if (e.monster) hostile++
      })
      state.mobs = mobs
      state.hostile = hostile
    })
    state.facing = companionHubFacingYaw(p)
    if (state.facing != null) state.facing = Math.round(state.facing)
    if (companionHubCfg.senses !== false) {
      state.terrain = companionHubTry(() => companionHubSense(level, p))
    }
    // Every companion (also far away or in another dimension): where it is; ground senses only within 160 blocks.
    companionHubTry(() => {
      let list = []
      companionHubCompanions(event.server).forEach(e => {
        let dist = companionHubDist(e, p)
        let sense=companionHubCfg.senses !== false && dist <= 160
        let c = (sense ? companionHubTry(() => companionHubSense(e.level, e, true)) : null) || { x: Math.floor(e.x), y: Math.floor(e.y + 0.2), z: Math.floor(e.z) }
        c.name = companionHubName(e)
        c.dim = companionHubDim(e)
        if (sense && !cavern) {
          let ways=companionHubWays.find(q=>q.e===e && q.dim==c.dim && q.x==c.x && q.y==c.y && q.z==c.z)
          if (ways) c.open=ways.open
        }
        c.busy = companionHubBusy(e)
        let goal=(companionHubCfg.swimTo || {})[c.name.toLowerCase()]
        if (goal && companionHubTry(() => companionHubBehindWall(e,goal))) c.blockedGoal=goal
        let nav=companionHubRoutes[companionHubUuid(e) || c.name.toLowerCase()]
        if (goal && nav && nav.e===e && nav.blocked && companionHubTicks-nav.last<=10 &&
            nav.t[0]==goal[0] && nav.t[1]==goal[1] && nav.t[2]==goal[2]) c.noRoute=goal
        // v0.166.0: the goal stands inside a building nobody can walk into
        if (goal && nav && nav.e===e && nav.sealed && companionHubTicks-nav.last<=10 &&
            nav.t[0]==goal[0] && nav.t[1]==goal[1] && nav.t[2]==goal[2]) c.sealed=goal
        c.settlement = companionHubSettlement(e)
        if (companionHubPerchWait[companionHubUuid(e) || c.name.toLowerCase()]) c.waitBelow = true
        c.health = companionHubTry(() => Math.ceil(e.health))
        if (companionHubTry(() => e.isOnFire())) c.burning = true
        if (companionHubTry(() => e.isInWater())) c.inWater = true
        c.held = companionHubTry(() => String(e.mainHandItem.id))
        c.armor = companionHubTry(() => { let a = []; e.getArmorSlots().forEach(s => { if (!s.isEmpty()) a.push(companionHubShort(s.id)) }); return a })
        // v0.35: what it holds, and gear it has outgrown (for the prompt and the hub's gear tidy)
        let hd = companionHubTry(() => e.mainHandItem)
        if (hd && !hd.isEmpty()) c.toolLeft = companionHubTry(() => hd.isDamageableItem() ? Number(hd.getMaxDamage())-Number(hd.getDamageValue()) : null)
        if (hd && !hd.isEmpty()) c.hand = companionHubShort(hd.id)
        let og = companionHubTry(() => companionHubOutgrown(e))
        if (og && og.length) c.outgrown = og
        // v0.29: its pockets (what it can lend, whether it is full) - fresher than the mod's own status
        c.inv = companionHubTry(() => companionHubCounts(e)) || {}
        if (companionHubCfg.packSkills && (c.inv['society:magic_shears'] || c.inv['society:milk_pail']))
          c.farmLoans=companionHubTry(()=>companionHubSunLoans(e).map(r=>r.origin)) || []
        if (Object.keys(c.inv).some(k => /_pickaxe$/.test(k))) c.mining = companionHubTry(() => {
          let pick = companionHubMiningPick(e)
          return {tier:pick.tier,speed:pick.speed,fortune:companionHubEnchantLevel(pick.stack,'BLOCK_FORTUNE')}
        })
        if (dist <= 160 && Object.keys(c.inv).some(k => /(^|:)lava_fishing_rod$/.test(k)) && companionHubTry(() => companionHubLavaFish(e, Date.now()))) c.lavaFish = true
        let fr = companionHubTry(() => companionHubFreeSlots(e))
        if (fr !== null) c.free = fr
        // v0.52.0: the backpack on its back (Sophisticated Backpacks) - what is in it, slots used / all
        let pk = companionHubTry(() => companionHubPackView(e))
        if (pk) c.pack = pk
        let sl = companionHubTry(() => companionHubSellOf([c.inv, pk ? pk.items : null]))
        if (sl) c.sell = sl
        // v0.53.0: skill books it has read
        let sk = companionHubTry(() => companionHubSkillsOf(event.server, c.name))
        if (sk && sk.length) c.skills = sk
        // v0.33: experience level (kept by the script)
        if (companionHubCfg.companionXp !== false) { let xv = companionHubTry(() => companionHubXpOf(event.server, c.name)); if (xv) { c.level = xv.level; c.xpInto = xv.into; c.xpNeed = xv.need } }
        list.push(c)
      })
      state.companions = list
    })
    companionHubWays=[]
    // v0.23: chests close to the player and what is in them
    state.storage = cavern ? [] : companionHubTry(() => companionHubStorageNear(level, p)) || []
    // v0.31: chests at the base (last look-over)
    if (!cavern && companionHubBaseChests) state.baseChests = companionHubBaseChests
    if (!cavern && companionHubCfg.packSkills && companionHubSunView && Date.now()-companionHubSunView.at<40000) {
      state.sunlit=companionHubSunView
      state.sunFields=Object.keys(companionHubSunFields).map(k=>companionHubSunFields[k]).filter(v=>Date.now()-v.at<60000)
    }
    if (companionHubQuestState) state.quests = companionHubQuestState   // v0.59.0
    // v0.29: crafting tables placed around (the mod reuses one within 48 blocks instead of making its own)
    state.tables = cavern ? [] : companionHubTry(() => companionHubTablesNear(level, p)) || []
    // v0.27: mod machines close to the player (anything with Forge item slots that is not a plain storage block)
    if (!cavern && companionHubCfg.machineHand !== false) state.machines = companionHubTry(() => companionHubMachinesNear(level, p)) || []
    let wide=companionHubWideLast
    if (!cavern && companionHubCfg.senses !== false && wide && wide.dim==state.dimension &&
        Math.abs(p.x-wide.x)+Math.abs(p.z-wide.z)<=40) state.wide=wide
    // v0.41: villagers the player has traded with (profession locked) and their offers
    if (!cavern && companionHubCfg.tradeHand !== false) {
      if (!companionHubVillagerLast.length || companionHubStateTick % 300 == 0) companionHubVillagerLast = companionHubTry(() => companionHubVillagersNear(level, p)) || []
      state.villagers = companionHubVillagerLast
    }
    // v0.50.0: asleep in a bed; a campfire close by (every 15 s) - the evening campfire gathers there
    state.sleeping = companionHubTry(() => Boolean(p.isSleeping())) === true
    if (!cavern && companionHubCfg.campfire !== false) {
      if (companionHubStateTick % 300 == 0) companionHubFireLast = companionHubTry(() => companionHubCampfireNear(level, p)) || null
      if (companionHubFireLast) state.campfire = companionHubFireLast
    }
    // v0.49.0: structures around (every 15 s)
    if (!cavern && companionHubCfg.structures !== false) {
      if (companionHubStateTick % 300 == 0) companionHubStructLast = companionHubTry(() => companionHubStructuresNear(level, p)) || []
      state.structures = companionHubStructLast
    }
    // v0.47.3: which Minecraft world this is (folder name, level name, seed) - the hub ties its saves to it
    state.world = companionHubTry(() => companionHubWorldInfo(event.server))
    state.script = '__HUB_SCRIPT_STAMP__'
    state.resumeHouse = true
    state.creative = companionHubCreative(event.server)   // v0.134.0
    state.opsRead = companionHubOpLast
    state.opsReadAt = companionHubOpReadAt
    state.work = companionHubTry(() => companionHubWorkState())
    state.linesRead = companionHubInLast
    JsonIO.write('kubejs/${STATE_NAME}', state)
  } catch (err) {}
})

// Leaves: this pack lets everyone walk through leaves (Passable Foliage), but nobody can break another block
// while standing inside a leaf block, so companions got stuck inside trees. Twice a second, any leaf block a
// companion is standing in (feet or head) is broken, like it would do by hand. Only companions, only leaves.
// Switch: "clearLeaves" in kubejs/${CFG_NAME} (written by the hub; re-read every 5 seconds).
let companionHubLeafTick = 0
let companionHubWander = {}
// A stroll is relative to the place the companion became idle. Never walk back to
// that place after a teleport. Cancel only our own pending idle path, not a real task.
function companionHubResetStroll(e, delay) {
  if (!e || companionHubTry(() => Boolean(e.player))) return
  let key = companionHubUuid(e) || companionHubName(e).toLowerCase()
  let w = companionHubWander[key]
  companionHubWander[key] = { next: companionHubLeafTick + delay, arrivalUntil: companionHubLeafTick + delay }
  if (!w || !w.stroll || companionHubBusy(e) !== false) return
  let current = companionHubTry(() => e.controller.getUserTaskChain().getCurrentTask())
  if (current && (current === w.stroll || companionHubTry(() => current.equals(w.stroll)) === true))
    companionHubTry(() => e.controller.cancelUserTask())
}
// Small gestures the AI can ask for (crouch, bow = crouch twice): the hub lists them in "acts" of the cfg file.
let companionHubActLast = -1
let companionHubActQueue = {}
function companionHubActs(server) {
  let players = server.getPlayerList().getPlayers()
  if (players.size() == 0) return
  let p = players.get(0)
  let acts = companionHubCfg.acts || []
  let fresh = companionHubActLast >= 0
  let byName = n => companionHubByName(server, n)
  acts.forEach(a => {
    let id = Number(a.id)
    if (id <= companionHubActLast) return
    companionHubActLast = id
    if (!fresh) return
    let n = String(a.name).toLowerCase()
    // v0.27: nod / shake / wave / victory too, played here instead of by the mod: the mod runs a gesture as a task
    // and drops a job it cannot resume (2026-11-22: a nod cancelled a deposit half way through)
    let kind = String(a.act)
    let steps = kind == 'bow' ? [1, 1, 0, 0, 1, 1, 0] : kind == 'nod' ? ['p30', 'p30', 'p0', 'p30', 'p30', 'p0'] : kind == 'shake' ? ['y35', 'y35', 'y-35', 'y-35', 'y35', 'y0'] : kind == 'wave' ? [1, 0, 'y15', 'y-15', 'y15', 'y0'] : kind == 'victory' ? [1, 0, 1, 0, 1, 0] : [1, 1, 1, 0]
    companionHubActQueue[n] = (companionHubActQueue[n] || []).concat(steps)
  })
  if (!fresh && companionHubActLast < 0) companionHubActLast = 0
  Object.keys(companionHubActQueue).forEach(n => {
    let q = companionHubActQueue[n]
    if (!q || q.length == 0) { delete companionHubActQueue[n]; return }
    let st = q.shift()
    let e = byName(n)
    if (!e) return
    if (typeof st == 'string') {
      let v = Number(st.slice(1))
      if (!companionHubAngleOk(v)) v = 0
      if (st[0] == 'p') companionHubTry(() => e.setXRot(v))
      else if (st[0] == 'y') {
        if (companionHubActYaw[n] === undefined) companionHubActYaw[n] = companionHubTry(() => Number(e.getYRot())) || 0
        if (!companionHubAngleOk(companionHubActYaw[n])) companionHubActYaw[n] = 0
        // v0.28: the whole body turns - the companion copies its body yaw into its head yaw every tick
        companionHubTry(() => e.setYRot(companionHubActYaw[n] + v))
        companionHubTry(() => e.setYHeadRot(companionHubActYaw[n] + v))
        if (v == 0) delete companionHubActYaw[n]
      }
      // (v0.32: no arm swings any more - in the game a swing could break the block the companion was facing)
      return
    }
    let down = st == 1
    companionHubTry(() => e.setShiftKeyDown(down))
    companionHubTry(() => e.setPose(down ? 'crouching' : 'standing'))
  })
}
let companionHubActYaw = {}
let companionHubRopeWait = {}   // v0.61.0: followers waiting above a rope shaft (Skull Cavern)
// Never put a whole party on the player's coordinates. Only use a free, walkable cell on
// this floor. If a narrow landing is full, recheck on the next pass as the player moves.
function companionHubRopeLanding(p,party) {
  let level=p.level, x=Math.floor(p.x), y=Math.floor(p.y+0.1), z=Math.floor(p.z)
  let cell=companionHubFloorTest(level)
  for (let i=0;i<8;i++) {
    let d=companionHubDirs[i], a=x+d[1], c=z+d[2]
    if (Math.abs(p.x-a-0.5)<0.8 && Math.abs(p.z-c-0.5)<0.8) continue
    if (party.some(o=>companionHubDim(o)==companionHubCavern && Math.abs(o.y-y)<2 && Math.abs(o.x-a-0.5)<0.8 && Math.abs(o.z-c-0.5)<0.8)) continue
    if (!companionHubStandable(level,a,y,c,cell)) continue
    if (d[1] && d[2] && !companionHubStandable(level,a,y,z,cell) && !companionHubStandable(level,x,y,c,cell)) continue
    if (!companionHubLavaNear(level,a,y,c) && !companionHubHotSpot(level,a,y,c)) return [a+0.5,y,c+0.5]
  }
  return null
}
function companionHubAboveRope(e,p) {
  return companionHubDim(p)==companionHubCavern && e.y-p.y>=3.5 && Math.hypot(e.x-p.x,e.z-p.z)<=16
}
companionHubOnTick('follow and config tick', event => {
  companionHubLeafTick++
  if (companionHubLeafTick % 20 == 1) {
    let cfg = companionHubTry(() => JsonIO.read('kubejs/${CFG_NAME}'))
    if (cfg) companionHubCfg = cfg
    companionHubTry(() => companionHubReadStops(event.server, (cfg || companionHubCfg).workStops || []))
  }
  if (companionHubLeafTick % 4 == 0) companionHubTry(() => companionHubActs(event.server))
  if (companionHubLeafTick % 10 != 0) return
  companionHubTry(() => companionHubSummonTick(event.server))
  companionHubTry(() => companionHubArriveTick(event.server))
  try {
    let players = event.server.getPlayerList().getPlayers()
    if (players.size() == 0) return
    let p = players.get(0)
    let level = p.level
    let following = companionHubCfg.following || []
    if (companionHubDim(p)==companionHubCavern) {
      following=companionHubStrs(following)
      companionHubStairs.forEach(j=>{
        let n=j.name.toLowerCase()
        if (j.mode=='cavern' && following.indexOf(n)<0) following.push(n)
      })
    }
    let boost = companionHubCfg.followBoost !== false && following.length > 0
    let tp = Number(companionHubCfg.followTeleport || 0)
    // v0.23: a follower that is very far (or not loaded at all) never got the help below; it said "coming" and stood
    // still out there. Now it is summoned next to the player (Player2NPC's summon; once every 20 s at most).
    // (v0.172.0: not while a trip through a portal is being handled; two summons of one companion at once lost it, 12-29 16:05)
    if (boost && tp > 0 && companionHubLeafTick % 40 == 0 && !companionHubDimPending && companionHubDim(p) == companionHubDimWas && Date.now() - companionHubDimAt > 5000) following.forEach(n => {
      if (companionHubHandsBusy(n)) return
      let e = companionHubByName(event.server,n)
      if (companionHubLeader(event.server,n)!==p || (e && companionHubCompanyBusy(e,n))) return
      if (e && companionHubCompany(n) && companionHubBusy(e) && !companionHubTry(()=>e.controller.getUserTaskChain().getCurrentTask() instanceof companionHubFollowCls)) return
      if (!e || companionHubDist(e,p)>Math.max(tp,160)) companionHubSummon(event.server,n,'follow')
    })
    let party=companionHubCompanions(event.server), landingChecked=false
    party.forEach(e => {
      if (companionHubDist(e, p) > 160) return
      if (companionHubWorkHeld(companionHubName(e))) return
      if (companionHubCfg.clearLeaves !== false && !companionHubButterfly(companionHubDim(e),e.x,e.y,e.z,2)) {
        let feet = e.block
        let spots = [feet, feet.up]
        spots.forEach(b => {
          if (!b || !b.hasTag('minecraft:leaves')) return
          try { level.destroyBlock(b.pos, true) } catch (err) { b.set('minecraft:air') }
        })
      }
      // Following the player: companions only walk, so give a short speed effect while they are behind,
      // and bring them next to the player when they are hopelessly far.
      let name = companionHubName(e).toLowerCase()
      let dist = companionHubDist(e, p)
      if (companionHubHandsBusy(name)) return
      if (companionHubDim(p)==companionHubCavern && (companionHubGuards.some(g=>g.name.toLowerCase()==name) ||
          companionHubCaveWorking(name))) return
      // v0.28: waiting at the foot of the player's pillar - no speed-up, no teleport up there, no follow swap
      if (companionHubPerchWait[companionHubUuid(e) || name]) return
      if (companionHubCompany(name)) {
        if (following.indexOf(name)<0 || companionHubCompanyBusy(e,name)) return
        let leader=companionHubLeader(event.server,name)
        if (!leader || companionHubDim(leader)!=companionHubDim(e)) return
        if (leader!==p) return
        let cur=companionHubTry(()=>e.controller.getUserTaskChain().getCurrentTask())
        if ((cur || companionHubBusy(e)) && !(cur && companionHubFollowCls && cur instanceof companionHubFollowCls)) return
        if (Date.now()-(companionHubEscapes[companionHubName(e)]||0)<1600) return
      }
      if (name && following.indexOf(name) >= 0) companionHubTry(() => companionHubFollowGap(e, name))
      if (boost && name && following.indexOf(name) >= 0) {
        // (v0.28: not onto the top of a pillar the player stands on - it walks over and waits at the foot instead)
        if (tp > 0 && dist > tp && companionHubTry(() => p.onGround()) !== false && !(companionHubUp.on && companionHubCfg.perchWait !== false)) {
          if (companionHubDim(p)!=companionHubCavern) companionHubTry(() => e.setPosition(p.x,p.y,p.z))
          else if (!landingChecked) {
            landingChecked=true
            let pos=companionHubTry(()=>companionHubRopeLanding(p,party))
            if (pos) companionHubTry(()=>e.setPosition(pos[0],pos[1],pos[2]))
          }
          return
        }
        if (tp > 0 && companionHubAboveRope(e,p)) {
          let k = companionHubUuid(e) || name
          let w = companionHubRopeWait[k] || (companionHubRopeWait[k] = { at: Date.now(), d: dist })
          if (dist < w.d - 1) { w.d = dist; w.at = Date.now() }
          if (Date.now() - w.at > 5000 && companionHubTry(() => p.onGround()) !== false) {
            if (landingChecked) return
            landingChecked=true
            let pos=companionHubTry(()=>companionHubRopeLanding(p,party))
            if (!pos) return
            if (!companionHubTry(()=>{ e.setPosition(pos[0],pos[1],pos[2]); return true })) return
            delete companionHubRopeWait[k]
            companionHubTell(event.server, '§7[허브] ' + companionHubName(e) + ': 줄 타고 따라 내려왔어요§r')
            companionHubEvent({ kind: 'ropeDown', name: companionHubName(e), y: Math.floor(p.y) })
            return
          }
        } else if (companionHubRopeWait[companionHubUuid(e) || name]) delete companionHubRopeWait[companionHubUuid(e) || name]
        if (dist > 5) companionHubTry(() => e.potionEffects.add('minecraft:speed', 30, dist > 12 ? 2 : 1, false, false))
        return
      }
      if (companionHubCompany(name)) return
      // Nothing to do: stroll around like a villager instead of standing still (no AI call). A real job always
      // replaces this at once. Only helpers head back toward the player on a stroll.
      if (companionHubCfg.wander === false || !companionHubGoXZ) return   // (strolls only walk: softWalk, no breaking)
      let key = companionHubUuid(e) || name
      let w = companionHubWander[key]
      if (!w) { w = { next: companionHubLeafTick + 100 }; companionHubWander[key] = w }
      if (companionHubBusy(e) !== false) { w.next = Math.max(w.arrivalUntil || 0, companionHubLeafTick + 200); w.home = null; return }
      let roam = (companionHubCfg.roam || []).indexOf(name) >= 0 || (companionHubCfg.roles || {})[name]=='friend'
      if (Number((companionHubCfg.restUntil || {})[name]) > Date.now() || companionHubRoomRest[name] > Date.now()) return
      if (roam && (!w.home || companionHubDim(e) != w.home.dim)) w.home = { x: Math.floor(e.x), z: Math.floor(e.z), dim: companionHubDim(e) }
      if (!roam) w.home = null
      // v0.28: the player is standing right here - stay and look at them instead of wandering off
      if (!roam && dist <= 5 && companionHubCfg.lookAtPlayer !== false) { w.next = Math.max(w.next, companionHubLeafTick + 100); return }
      if (companionHubLeafTick < w.next) return
      w.next = companionHubLeafTick + 160 + Math.floor(Math.random() * 400)
      let x = Math.floor(e.x), y = Math.floor(e.y + 0.2), z = Math.floor(e.z)
      let tx = null, tz = null
      let homeD = roam ? Math.sqrt((x - w.home.x) * (x - w.home.x) + (z - w.home.z) * (z - w.home.z)) : 0
      if (roam && homeD > 12) {
        let a = Math.random() * 6.283, r = 2 + Math.random() * 4
        tx = Math.floor(w.home.x + Math.cos(a) * r); tz = Math.floor(w.home.z + Math.sin(a) * r)
      } else if (!roam && dist > 14) {
        let a = Math.random() * 6.283, r = 3 + Math.random() * 3
        tx = Math.floor(p.x + Math.cos(a) * r); tz = Math.floor(p.z + Math.sin(a) * r)
      } else if (Math.random() < 0.7) {
        let start = Math.floor(Math.random() * 8)
        for (let i = 0; i < 8 && tx === null; i++) {
          let d = companionHubDirs[(start + i) % 8]
          let r = companionHubWalk(level, x, y, z, d[1], d[2], 7)
          if (r[0] < 3) continue
          let step = 3 + Math.floor(Math.random() * (r[0] - 2))
          tx = x + d[1] * step; tz = z + d[2] * step
        }
      }
      if (tx === null || (roam && Math.hypot(tx+0.5-p.x,tz+0.5-p.z)<Math.min(8,dist+1)) ||
          companionHubButterfly(companionHubDim(e),tx,y,tz,1)) return
      let ctl = e.controller
      // v0.35.2: a stroll only walks - the path-finder may not dig its way (11-28 16:31 Alex dug dirt on a stroll)
      let task = new companionHubGoXZ(tx, tz)
      if (!companionHubSoftWalk(e, task)) return
      if (companionHubTry(() => { ctl.runIdleUserTask(task); return true })) w.stroll = task
    })
  } catch (err) {}
})
// Following distance (v0.17): the mod's "follow" always walks up to 2 blocks from the player. When the hub asks for
// more room, the mod's follow task is swapped for the same task with a bigger distance (same behaviour otherwise).
let companionHubFollowCls = null
try { companionHubFollowCls = Java.loadClass('com.player2.playerengine.tasks.movement.FollowPlayerTask') } catch (e) {}
let companionHubFollowMine = {}
// Re-arm a lost follow only from fresh hub state, while the *live* controller is free.
// A standing order can survive a short errand, but the errand owns movement until done.
let companionHubCompanyState={}, companionHubDropSites=[]
function companionHubCompany(name) {
  return Number(companionHubCfg.companyUntil || 0)>Date.now() && (companionHubCfg.company || {})[name]
}
function companionHubLeader(server,n) {
  let target=(companionHubCfg.followTo || {})[n] || companionHubCompany(n)
  if (!target) return companionHubOwner(server)
  return companionHubTry(() => server.getPlayerList().getPlayerByName(String(target))) || companionHubByName(server,target)
}
function companionHubCompanyBusy(e,n) {
  let mine=j=>String(j.name).toLowerCase()==n
  return companionHubHandsBusy(n) || companionHubGuards.some(mine) || companionHubHunts.some(mine) ||
    companionHubAlongDigs.some(mine) || companionHubFarms.some(mine) || companionHubBuckets.some(mine) ||
    companionHubChops.some(mine) || companionHubPerchWait[companionHubUuid(e)||n] ||
    companionHubTry(()=>e.isPassenger()) || companionHubTry(()=>e.isSleeping()) ||
    companionHubTry(()=>e.isUsingItem()) || companionHubTry(()=>e.isAlive())===false
}
// Pick up only a loose, unclaimed stack already within reach. No path task and no mining.
function companionHubPassingItem(e) {
  if (companionHubFreeSlots(e)<=0) return
  companionHubDropSites=companionHubDropSites.filter(s=>s.until>Date.now())
  if (companionHubDropSites.some(s=>s.dim===companionHubDim(e) && Math.hypot(e.x-s.x,e.y-s.y,e.z-s.z)<9)) return
  let got=false
  e.level.getEntitiesWithin(e.boundingBox.inflate(1.5)).forEach(it=>{
    if (got || String(it.type)!='minecraft:item' || companionHubDist(e,it)>1.5 || Math.abs(it.y-e.y)>1) return
    let stack=it.item
    if (!stack || stack.isEmpty() || stack.hasTag() || it.hasPickUpDelay()) return
    if (companionHubTry(()=>it.getOwner()) || companionHubTry(()=>it.getThrower())) return
    let nbt=companionHubTry(()=>it.nbt)
    if (nbt && (nbt.contains('Thrower') || nbt.contains('Owner'))) return
    if (companionHubTry(()=>e.hasLineOfSight(it))!==true) return
    let before=Number(stack.count)
    e.getLivingInventory().insertStack(stack)
    got=Number(stack.count)<before
    if (stack.isEmpty()) it.discard()
    else if (got) it.setItem(stack)
  })
}
function companionHubCompanyTick(server) {
  let now=Date.now(), active=companionHubCfg.company || {}, issued=false
  Object.keys(companionHubCompanyState).forEach(k=>{
    if (!companionHubCompany(k) || companionHubCompanyState[k].to!=active[k]) delete companionHubCompanyState[k]
  })
  Object.keys(active).forEach(n=>{
    let who=companionHubCompany(n)
    if (!who || (companionHubCfg.following || []).indexOf(n)<0 || (companionHubCfg.followTo || {})[n]!=who) {
      delete companionHubCompanyState[n]; return
    }
    let e=companionHubByName(server,n), p=companionHubLeader(server,n)
    if (!e || !p || e===p || companionHubDim(e)!=companionHubDim(p)) { delete companionHubCompanyState[n]; return }
    let s=companionHubCompanyState[n] || (companionHubCompanyState[n]={to:who,free:0,next:0,pick:0})
    if (companionHubCompanyBusy(e,n) || companionHubCaveWorking(n) ||
        now-(companionHubEscapes[companionHubName(e)]||0)<1600 ||
        companionHubHotSpot(e.level,Math.floor(e.x),Math.floor(e.y),Math.floor(e.z))) { s.free=0; return }
    let d=companionHubDist(e,p), gap=Number(companionHubCfg.followDistance || 2)
    let cur=companionHubTry(()=>e.controller.getUserTaskChain().getCurrentTask())
    let running=cur && companionHubFollowCls && cur instanceof companionHubFollowCls
    if (!running && companionHubBusy(e)!==false) { s.free=0; return }
    if (companionHubCfg.companyPickup && now>=s.pick && d<=gap+3 && !companionHubWet(e)) {
      s.pick=now+2000
      companionHubTry(()=>companionHubPassingItem(e))
    }
    if (running || d<=gap+1 || now<s.next) { s.free=0; return }
    // A follower above a rope is about to be moved down. Do not launch a path search through
    // the intervening floor. Resume ordinary follow if no safe landing becomes available.
    let wait=companionHubRopeWait[companionHubUuid(e)||n]
    if (wait && now-wait.at<12000 && companionHubCfg.followBoost!==false &&
        Number(companionHubCfg.followTeleport)>0 && companionHubAboveRope(e,p)) { s.free=0; return }
    // Three samples 10 ticks apart span at least one 20-tick config refresh.
    if (++s.free<3 || issued) return
    issued=true
    s.free=0; s.next=now+5000
    let ok=companionHubTry(()=>{
      if (!companionHubFollowCls || companionHubTry(()=>server.getPlayerList().getPlayerByName(String(who)))==null) return false
      let task=new companionHubFollowCls(String(who),Math.max(2,gap))
      e.controller.runUserTask(task)
      companionHubFollowMine[companionHubUuid(e)||n]=task
      return true
    }) || companionHubFollowAgain(e,who)
    companionHubEvent({kind:'rejoin',name:companionHubName(e),to:who,ok:!!ok,distance:Math.round(d)})
  })
}
companionHubOnTick('company',event=>{ if (companionHubTicks%10==7) companionHubCompanyTick(event.server) })
function companionHubFollowGap(e, name) {
  let gap = Number(companionHubCfg.followDistance || 0)
  let target = (companionHubCfg.followTo || {})[name]
  if (!companionHubFollowCls || !(gap > 2.5) || !target) return
  let cur = companionHubTry(() => e.controller.getUserTaskChain().getCurrentTask())
  if (!cur || !(cur instanceof companionHubFollowCls)) return
  let key = companionHubUuid(e) || name
  let mine = companionHubFollowMine[key]
  if (mine && (cur === mine || companionHubTry(() => cur.equals(mine)) === true)) return
  let t = new companionHubFollowCls(String(target), gap)
  if (companionHubTry(() => { e.controller.runUserTask(t); return true }) === true) companionHubFollowMine[key] = t
}

// Health (v0.17): with the mod's hunger switched off (its default here) a companion never heals. The script gives
// back 1 health every few seconds while it is not being hurt, and lets it eat food it carries when asked or when low.
let companionHubRegen = {}
let companionHubFoodValue = { cooked_beef: 8, cooked_porkchop: 8, rabbit_stew: 10, mushroom_stew: 6, beetroot_soup: 6, cooked_mutton: 6, cooked_salmon: 6, golden_carrot: 6, cooked_chicken: 6, baked_potato: 5, bread: 5, cooked_rabbit: 5, cooked_cod: 5, pumpkin_pie: 8, apple: 4, carrot: 3, potato: 1, beef: 3, porkchop: 3, mutton: 2, chicken: 2, rabbit: 3, cod: 2, salmon: 2, melon_slice: 2, sweet_berries: 2, glow_berries: 2, cookie: 2, dried_kelp: 1, beetroot: 1, tropical_fish: 1, honey_bottle: 6 }
let companionHubFoodNever = /^(golden_apple|enchanted_golden_apple|rotten_flesh|spider_eye|poisonous_potato|pufferfish|chorus_fruit|suspicious_stew)$/
function companionHubHp(e) {
  let h = companionHubTry(() => Number(e.getHealth()))
  if (h === null || isNaN(h)) h = Number(e.health)
  let m = companionHubTry(() => Number(e.getMaxHealth()))
  if (m === null || isNaN(m) || !m) m = Number(e.maxHealth) || 20
  return [h, m]
}
function companionHubHeal(e, n) {
  if (companionHubTry(() => { e.heal(n); return true }) === true) return
  let hm = companionHubHp(e)
  companionHubTry(() => e.setHealth(Math.min(hm[1], hm[0] + n)))
}
function companionHubFoodOf(st) {
  if (!st || st.isEmpty()) return 0
  let id = companionHubShort(st.id)
  if (companionHubFoodNever.test(id)) return 0
  let n = companionHubTry(() => st.getItem().isEdible() ? Number(st.getItem().getFoodProperties().getNutrition()) : 0)
  if (n === null || isNaN(n)) n = 0
  return n || companionHubFoodValue[id] || 0
}
function companionHubEat(server, e, why) {
  let name = companionHubName(e)
  let hm = companionHubHp(e)
  let best = null, bestN = 0
  companionHubStacks(e).forEach(st => {
    let n = companionHubFoodOf(st)
    if (n > bestN) { best = st; bestN = n }
  })
  if (!best) { companionHubEvent({ kind: 'eat', name: name, ok: false, reason: 'no food', why: String(why || '') }); return false }
  let item = companionHubShort(best.id)
  best.split(1)
  let gain = Math.max(1, Math.min(bestN, hm[1] - hm[0]))
  companionHubHeal(e, gain)
  let r = companionHubRegen[companionHubUuid(e) || name]
  if (r) { r.eatAt = Date.now(); r.last = companionHubHp(e)[0] }
  companionHubTry(() => server.runCommandSilent('execute in ' + companionHubDim(e) + ' run playsound minecraft:entity.generic.eat neutral @a ' + Number(e.x).toFixed(1) + ' ' + Number(e.y).toFixed(1) + ' ' + Number(e.z).toFixed(1)))
  companionHubEvent({ kind: 'eat', name: name, ok: true, item: item, healed: gain, health: Math.round(companionHubHp(e)[0]), why: String(why || '') })
  companionHubTell(server, '§7[허브] ' + name + ': ' + item + ' 먹음 (체력 +' + gain + ')§r')
  return true
}
function companionHubRegenTick(server) {
  let every = Number(companionHubCfg.regenSec || 0) * 1000
  let low = Number(companionHubCfg.autoEatHp || 0)
  if (!every && !low) return
  let now = Date.now()
  companionHubCompanions(server).forEach(e => {
    let key = companionHubUuid(e) || companionHubName(e)
    let hm = companionHubHp(e)
    if (!(hm[0] > 0)) return
    let r = companionHubRegen[key]
    if (!r) { r = { last: hm[0], calm: 0, healAt: now, eatAt: 0 }; companionHubRegen[key] = r }
    if (hm[0] < r.last - 0.01) r.calm = now + 6000          // just got hurt: wait a little before healing
    if (low && hm[0] <= low && now - r.eatAt > 30000) { r.eatAt = now; companionHubEat(server, e, 'low') }
    else if (every && hm[0] < hm[1] && now >= r.calm && now - r.healAt >= every) { companionHubHeal(e, 1); r.healAt = now }
    r.last = companionHubHp(e)[0]
  })
}

// Skins (v0.17): the hub tells the skin address of each character; a companion that was summoned before keeps the
// old one in its saved data, so it is changed here (the client script swaps the picture at once).
let companionHubCharCls = null
try { companionHubCharCls = Java.loadClass('com.player2.playerengine.player2api.Character') } catch (e) {}
function companionHubSkinTick(server) {
  let skins = companionHubCfg.skins
  if (!skins || !companionHubCharCls) return
  companionHubCompanions(server).forEach(e => {
    let ch = companionHubTry(() => e.getCharacter())
    if (!ch) return
    let want = skins[String(ch.name()).toLowerCase()]
    if (want === undefined || want === null) return
    want = String(want)
    if (String(ch.skinURL() || '') == want) return
    let n = companionHubTry(() => new companionHubCharCls(ch.id(), ch.name(), ch.shortName(), ch.greetingInfo(), ch.description(), want, ch.voiceIds()))
    if (n) companionHubTry(() => e.setCharacter(n))
  })
}

// ---------- hands: teleport, handing items over, fetching dropped items, putting armor on (v0.12) ----------
// The hub asks for these in "ops" of kubejs/${IN_NAME}; what happened is written to kubejs/${EV_NAME}.
let companionHubInfoMsg = null, companionHubToEntity = null, companionHubArmorItem = null, companionHubBlockCls = null, companionHubEmpty = null
try { companionHubInfoMsg = Java.loadClass('com.player2.playerengine.player2api.Event$InfoMessage') } catch (e) {}
try { companionHubToEntity = Java.loadClass('com.player2.playerengine.tasks.movement.GetToEntityTask') } catch (e) {}
try { companionHubArmorItem = Java.loadClass('net.minecraft.world.item.ArmorItem') } catch (e) {}
try { companionHubBlockCls = Java.loadClass('net.minecraft.world.level.block.Block') } catch (e) {}
try { companionHubEmpty = Java.loadClass('net.minecraft.world.item.ItemStack').EMPTY } catch (e) {}
// Keep the last results independently of the event file. Only plain JSON ever goes in the state.
let companionHubResults = []
function companionHubWorkState() {
  let active = []
  let queues = [companionHubStores, companionHubBuilds, companionHubFlats, companionHubStairs,
    companionHubMachineJobs, companionHubEnchJobs, companionHubExplores, companionHubBlockJobs, companionHubComes,
    companionHubSorts, companionHubFishers, companionHubSmelts, companionHubTradeJobs, companionHubFarms,
    companionHubChops, companionHubBanks, companionHubBuckets]
  queues.forEach(q => q.forEach(j => {
    if (!j.id || j.state == 'loaded') return
    let n = j.n && typeof j.n == 'object' ? Object.keys(j.n).map(k => j.n[k]).join(',') : ''
    let progress = [j.state, j.i, j.placed, j.logs, j.count, j.sx, n].join('|')
    active.push({name:String(j.name),op:Number(j.id),progress:progress})
  }))
  companionHubGives.forEach(g => { if (g.op) active.push({name:String(g.from),op:Number(g.op),progress:'give'}) })
  companionHubResults = companionHubResults.filter(r => Date.now()-r.at < 90000)
  return { active:active, results:companionHubResults }
}
let companionHubEvents = []
let companionHubEvSeq = 0
let companionHubDispatch = 0
function companionHubEvent(ev) {
  companionHubEvSeq = Math.max(Date.now(), companionHubEvSeq + 1)
  ev = companionHubJsonSafe(ev, 0) || {}
  if (companionHubDispatch && !ev.op) ev.op = companionHubDispatch
  ev.id = companionHubEvSeq
  ev.at = Date.now()
  if (ev.kind == 'give' && ev.op && !ev.name) ev.name = ev.from
  if (ev.op && ev.name && !(ev.kind=='smelt' && ev.state=='loaded' && ev.wait) && /^(craft|take|store|give|bucket|borrow|come|machine|farm|chop|fish|trade|bank|sort|smelt|enchant|explore|backpack|blocks|build|flatten|stairs|dispatchFailed|commandDone)$/.test(ev.kind) &&
      !/^(start|resume|need|walk|fetch|ready|progress|lost)$/.test(ev.state) && !ev.auto && ev.why != 'full') {
    // Cap both size and count. A malformed result must not stop state exports.
    companionHubTry(() => {
      let s = JSON.stringify(ev)
      if (s.length <= 4096) companionHubResults.push(JSON.parse(s))
      if (companionHubResults.length > 64) companionHubResults.shift()
    })
  }
  companionHubEvents.push(ev)
  if (companionHubEvents.length > 20) {
    let recent = companionHubEvents.length - 20, ack = companionHubCfg.evRead
    companionHubEvents = companionHubEvents.filter((e, i) => i >= recent || (ack != null && e.id > ack && ev.at - e.at < 60000))
  }
  // v0.46.6 (12-05 04:44-04:48 nothing reached the hub, a give never happened): one event that cannot be written must not
  // block every later one - it is dropped and the rest written again
  if (companionHubTry(() => { JsonIO.write('kubejs/${EV_NAME}', { events: companionHubEvents }); return true }) !== true) {
    companionHubEvents.pop()
    if (Date.now() - companionHubEvBadAt > 30000) { companionHubEvBadAt = Date.now(); console.log('Companion Hub: an event could not be written and was dropped: ' + String(ev.kind)) }
    companionHubTry(() => JsonIO.write('kubejs/${EV_NAME}', { events: companionHubEvents }))
  }
}
let companionHubEvBadAt = 0
// v0.46.6: events hold plain JSON only (no NaN / Infinity, no Java objects)
function companionHubJsonSafe(v, d) {
  if (d > 6) return null
  if (v === null || v === undefined) return null
  let t = typeof v
  if (t == 'number') return isNaN(v) || v === Infinity || v === -Infinity ? 0 : v
  if (t == 'string' || t == 'boolean') return v
  if (t == 'function') return null
  if (Array.isArray(v)) return v.map(x => companionHubJsonSafe(x, d + 1))
  if (t == 'object' && (v.constructor === Object || companionHubTry(() => v.constructor && String(v.constructor.name) == 'Object') === true)) {
    let o = {}
    Object.keys(v).forEach(k => { o[k] = companionHubJsonSafe(v[k], d + 1) })
    return o
  }
  if (companionHubTry(() => typeof v.keySet == 'function') === true) {
    let o = {}
    companionHubTry(() => { let it = v.keySet().iterator(); while (it.hasNext()) { let k = it.next(); o[String(k)] = companionHubJsonSafe(v.get(k), d + 1) } })
    return o
  }
  if (companionHubTry(() => typeof v.size == 'function' && typeof v.get == 'function') === true) {
    let a = [], sz = companionHubTry(() => Number(v.size())) || 0
    for (let i = 0; i < sz; i++) a.push(companionHubJsonSafe(companionHubTry(() => v.get(i)), d + 1))
    return a
  }
  let str = companionHubTry(() => String(v))
  if (str !== null && /^-?[0-9]+(\\.[0-9]+)?([eE][-+]?[0-9]+)?$/.test(str)) { let n = Number(str); return isNaN(n) ? 0 : n }
  if (str === 'NaN' || str === 'Infinity' || str === '-Infinity') return 0
  return str
}
function companionHubOwner(server) {
  return companionHubTry(() => { let ps = server.getPlayerList().getPlayers(); return ps.size() > 0 ? ps.get(0) : null })
}
function companionHubByName(server, n) {
  n = String(n || '').toLowerCase()
  let all = companionHubCompanions(server).filter(e => companionHubName(e).toLowerCase() == n)
  if (all.length < 2) return all[0] || null
  // v0.45: two bodies of one companion (12-04 17:47 Noor: the old one was left in the nether, the summon made a new
  // one): the one in the player's dimension, nearest to the player
  let o = companionHubOwner(server)
  if (!o) return all[0]
  let od = companionHubDim(o)
  all.sort((a, b) => ((companionHubDim(a) == od ? 0 : 1e9) + companionHubDist(a, o)) - ((companionHubDim(b) == od ? 0 : 1e9) + companionHubDist(b, o)))
  return all[0]
}
// A name the hub sent: a player (username) or a companion (character name).
function companionHubWho(server, n) {
  let c = companionHubByName(server, n)
  if (c) return c
  let p = companionHubTry(() => server.getPlayerList().getPlayerByName(String(n)))
  if (p) return p
  let o = companionHubOwner(server)
  return o && String(o.username).toLowerCase() == String(n).toLowerCase() ? o : null
}
function companionHubLabel(e) { return companionHubTry(() => Boolean(e.player)) ? String(e.username) : companionHubName(e) }
function companionHubTell(server, text) { companionHubTry(() => { let o = companionHubOwner(server); if (o) o.tell(Text.of(String(text))) }) }
function companionHubSay(e, text) {
  if (!companionHubInfoMsg || !companionHubCM) return false
  return companionHubTry(() => { companionHubCM.getOrCreateEventQueueData(e.controller).onEvent(new companionHubInfoMsg(String(text))); return true }) === true
}
// v0.26: the companion has no getStringUUID() in the real game (2026-11-22 log: "Cannot find function getStringUUID",
// every companion teleport threw before the command ran). Try the names that exist, then move it directly.
function companionHubUuid(e) {
  let tries = [() => e.uuid, () => e.getUUID(), () => e.getUuid(), () => e.stringUUID, () => e.getStringUUID()]
  for (let i = 0; i < tries.length; i++) {
    let v = companionHubTry(tries[i])
    if (v !== null && v !== undefined && String(v).length >= 8 && !/^(undefined|null)$/.test(String(v))) return String(v)
  }
  return ''
}
// v0.36.2: a companion is NEVER moved to another dimension with /tp. Vanilla moves a non-player entity across
// dimensions by making a copy; PlayerEngine's brain (chat delivery, its task loop) stays with the removed original, so
// the copy walks and fights for the game script but hears nothing and never answers (11-28 18:25-18:35: Alex and Steve
// went deaf in the nether after !불러 / tp_to; the mod logged "message not delivered … nearby=[]"). Across dimensions
// Player2NPC's own summon is used: it despawns the companion and spawns it fresh next to the player
// ("Relocated companion across dimension"), brain included.
function companionHubTp(server, who, to, asked) {
  if (companionHubTry(() => Boolean(who.player)) !== true) companionHubGetOut(who)
  let x = Number(to.x).toFixed(2), y = Number(to.y).toFixed(2), z = Number(to.z).toFixed(2)
  let isPlayer = companionHubTry(() => Boolean(who.player)) === true
  if (!isPlayer && companionHubDim(who) != companionHubDim(to)) {
    if (companionHubTry(() => Boolean(to.player)) !== true) return false
    let n = companionHubName(who)
    companionHubSummonAt[n.toLowerCase()] = 0
    // (v0.172.0: the player's own call is not held back by summons that failed before)
    return companionHubSummon(server, n, asked ? 'player' : 'dimension')
  }
  let id = isPlayer ? String(who.username) : companionHubUuid(who)
  if (id) {
    let cmd = 'execute in ' + companionHubDim(to) + ' run tp ' + id + ' ' + x + ' ' + y + ' ' + z
    if (companionHubTry(() => {
      let result = server.runCommandSilent(cmd)
      return result == null || Number(result) > 0 || companionHubDist(who, to) < 2
    }) === true) {
      if (!isPlayer) companionHubResetStroll(who, companionHubTry(() => Boolean(to.player)) ? 900 : 100)
      return true
    }
  }
  if (isPlayer) return false
  let sameDim = companionHubDim(who) == companionHubDim(to)
  if (sameDim && (companionHubTry(() => { who.teleportTo(Number(x), Number(y), Number(z)); return true }) === true ||
                  companionHubTry(() => { who.setPos(Number(x), Number(y), Number(z)); return true }) === true)) {
    companionHubResetStroll(who, companionHubTry(() => Boolean(to.player)) ? 900 : 100)
    return true
  }
  return false
}
// Items: what a companion carries (main + off hand), taking some out, putting stacks into someone.
function companionHubStacks(e) {
  let inv = companionHubTry(() => e.getLivingInventory())
  if (!inv) return []
  let out = []
  // v0.26: a slot can come back as Java null in the real game; Rhino then throws on list.get(i) (2026-11-22: 929
  // "Error in 'ServerEvents.tick'" while Steve's hut was being built - the build never got a block). Read each slot safely.
  ;[inv.main, inv.offHand].forEach(list => {
    let n = list ? (companionHubTry(() => Number(list.size())) || 0) : 0
    for (let i = 0; i < n; i++) { let st = companionHubTry(() => list.get(i)); if (st) out.push(st) }
  })
  return out
}
function companionHubCounts(e) {
  let c = {}
  companionHubStacks(e).forEach(st => { if (st && !st.isEmpty()) { let id = companionHubShort(st.id); c[id] = (c[id] || 0) + Number(st.count) } })
  return c
}
let companionHubPackCap = null
try { companionHubPackCap = Java.loadClass('net.p3pp3rf1y.sophisticatedbackpacks.api.CapabilityBackpackWrapper').BACKPACK_WRAPPER_CAPABILITY } catch (e) {}
function companionHubIsPack(st) { return Boolean(st) && companionHubTry(() => st.isEmpty()) === false && /^sophisticatedbackpacks:.*backpack$/.test(String(st.id)) }
function companionHubPackWorn(e) {
  let inv = companionHubTry(() => e.getLivingInventory())
  let st = inv ? companionHubTry(() => inv.armor.get(2)) : null
  return companionHubIsPack(st) ? st : null
}
function companionHubPackInv(e) {
  if (companionHubCfg.backpacks === false || !companionHubPackCap) return null
  let st = companionHubPackWorn(e)
  if (!st) return null
  let w = companionHubTry(() => st.getCapability(companionHubPackCap).orElse(null))
  let h = w ? companionHubTry(() => w.getInventoryHandler()) : null
  return h && (companionHubTry(() => Number(h.getSlots())) || 0) > 0 ? h : null
}
function companionHubPackView(e) {
  let h = companionHubPackInv(e)
  if (!h) return null
  let n = companionHubTry(() => Number(h.getSlots())) || 0, used = 0, items = {}
  for (let i = 0; i < n; i++) {
    let st = companionHubTry(() => h.getStackInSlot(i))
    if (!st || st.isEmpty()) continue
    used++
    let id = companionHubShort(st.id)
    items[id] = (items[id] || 0) + Number(st.count)
  }
  return { id: companionHubShort(companionHubPackWorn(e).id), slots: n, used: used, items: items }
}
// a stack into the backpack: what did not fit comes back (empty = all in)
function companionHubPackStore(e, st) {
  let h = companionHubPackInv(e)
  if (!h || !st || st.isEmpty()) return st
  let n = companionHubTry(() => Number(h.getSlots())) || 0
  let rest = st
  for (let pass = 0; pass < 2 && !rest.isEmpty(); pass++) for (let i = 0; i < n && !rest.isEmpty(); i++) {
    let cur = companionHubTry(() => h.getStackInSlot(i))
    let empty = !cur || cur.isEmpty()
    if (pass == 0 && (empty || String(cur.id) != String(rest.id))) continue   // same kind first, then empty slots
    let r = companionHubTry(() => h.insertItem(i, rest, false))
    if (r) rest = r
  }
  return rest
}
// out of the backpack: stacks matching want (same matching as the pockets), up to count
function companionHubPackTake(e, want, count) {
  let h = companionHubPackInv(e)
  let out = [], got = 0
  if (!h || count <= 0) return out
  let n = companionHubTry(() => Number(h.getSlots())) || 0
  ;[0, 1].forEach(pass => {
    for (let i = 0; i < n && got < count; i++) {
      let st = companionHubTry(() => h.getStackInSlot(i))
      if (!st || st.isEmpty()) continue
      let id = companionHubShort(st.id)
      let hit = typeof want == 'function' ? pass == 0 && want(st) : pass == 0 ? id == want : companionHubItemHit(id, want)
      if (!hit) continue
      let x = companionHubTry(() => h.extractItem(i, Math.min(count - got, Number(st.count)), false))
      if (x && !x.isEmpty()) { out.push(x); got += Number(x.count) }
    }
  })
  return out
}
function companionHubTake(e, want, count) {
  want = String(want || '').toLowerCase().replace('minecraft:', '')
  let all = want == 'all' || want == 'everything'
  let taken = [], got = 0
  ;[0, 1].forEach(pass => {
    companionHubStacks(e).forEach(st => {
      if (got >= count || !st || st.isEmpty()) return
      let id = companionHubShort(st.id)
      let hit = all ? pass == 0 : pass == 0 ? id == want : companionHubItemHit(id, want)
      if (!hit) return
      let n = Math.min(count - got, Number(st.count))
      taken.push(st.split(n))
      got += n
    })
  })
  // v0.52.0: the rest out of the backpack on its back
  if (!all && got < count && want) companionHubTry(() => companionHubPackTake(e, want, count - got).forEach(x => { taken.push(x); got += Number(x.count) }))
  return taken
}
// v0.42.3: what a companion wears can be handed over too (12-04 13:19 "give me all your diamond gear": the boots,
// leggings and chestplate they wore failed "not carrying it", only the pickaxe in the pockets went). Only items asked
// for by name, never for "all"; the slot is left empty (auto equip may put on something else it carries).
function companionHubTakeWorn(e, want, count) {
  want = String(want || '').toLowerCase().replace('minecraft:', '')
  let taken = []
  if (!want || want == 'all' || want == 'everything' || count <= 0) return taken
  let inv = companionHubTry(() => e.getLivingInventory())
  let list = inv ? companionHubTry(() => inv.armor) : null
  let n = list ? (companionHubTry(() => Number(list.size())) || 0) : 0
  for (let pass = 0; pass < 2; pass++) for (let i = 0; i < n && taken.length < count; i++) {
    let st = companionHubTry(() => list.get(i))
    if (!st || st.isEmpty()) continue
    let id = companionHubShort(st.id)
    let hit = pass == 0 ? id == want : id.endsWith('_' + want) || id.startsWith(want + '_')
    if (!hit) continue
    let one = st.copy()
    let slot = companionHubTry(() => st.getItem().getEquipmentSlot())
    let ok = slot ? companionHubTry(() => { e.setItemSlot(slot, companionHubEmpty); return true }) === true : false
    if (!ok) ok = companionHubTry(() => { list.set(i, companionHubEmpty); return true }) === true
    if (ok) taken.push(one)
  }
  return taken
}
function companionHubPut(to, stacks) {
  stacks.forEach(st => {
    if (st.isEmpty()) return
    if (companionHubTry(() => Boolean(to.player))) {
      if (companionHubTry(() => { to.inventory.add(st); return true }) !== true) companionHubTry(() => to.give(st))
    } else companionHubTry(() => to.getLivingInventory().insertStack(st))
    if (!st.isEmpty() && companionHubBlockCls) companionHubTry(() => companionHubBlockCls.popResource(to.level, to.blockPosition(), st))
  })
}
function companionHubDiff(before, after) {
  let d = {}
  Object.keys(after).forEach(k => { let n = after[k] - (before[k] || 0); if (n > 0) d[k] = n })
  return d
}
function companionHubList2(items) { return Object.keys(items).map(k => k + ' x' + items[k]).join(', ') }

// Handing over: straight into the other one's pockets when close; otherwise walk there first
// (or jump there when very far, if allowed). Nothing is thrown on the ground, so nobody picks it back up.
let companionHubGives = []
function companionHubGiveNow(server, g, from, to) {
  let moved = {}
  let fromPlayer = companionHubTry(() => Boolean(from.player)) === true
  g.items.forEach(it => {
    let want = Number(it[1]) || 1
    let stacks = companionHubTake(from, it[0], want)
    let got = 0
    stacks.forEach(st => { got += Number(st.count) })
    if (got < want && !fromPlayer && companionHubCfg.giveWorn !== false) companionHubTakeWorn(from, it[0], want - got).forEach(st => stacks.push(st))
    stacks.forEach(st => { let id = companionHubShort(st.id); moved[id] = (moved[id] || 0) + Number(st.count) })
    companionHubPut(to, stacks)
  })
  let ok = Object.keys(moved).length > 0
  companionHubEvent({ kind: 'give', op: g.op, from: companionHubLabel(from), to: companionHubLabel(to), items: moved, want: g.items, ok: ok, reason: ok ? '' : 'not carrying it', tag: g.tag || '' })
  if (ok) companionHubTell(server, '§7[허브] ' + companionHubLabel(from) + ' → ' + companionHubLabel(to) + ': ' + companionHubList2(moved) + '§r')
  return ok
}
function companionHubGiveTick(server) {
  let range = Number(companionHubCfg.giveRange || 6)
  let jump = Number(companionHubCfg.giveTeleport || 0)
  companionHubGives = companionHubGives.filter(g => {
    let from = companionHubByName(server, g.from), to = companionHubWho(server, g.to)
    if (!from || !to) { companionHubEvent({ kind: 'give', op: g.op, from: g.from, to: g.to, items: {}, want: g.items, ok: false, reason: 'not found', tag: g.tag || '' }); return false }
    let dist = companionHubDist(from, to)
    if (g.tag == 'snack') {
      let food = g.items[0]
      if (companionHubDim(from) != companionHubDim(to) || dist > Math.min(range, 6) || !food || food[1] != 1 || !(companionHubCounts(from)[food[0]] >= 4)) {
        companionHubEvent({ kind: 'give', op: g.op, from: g.from, to: g.to, items: {}, ok: false, reason: 'no longer nearby or no spare snack', tag: g.tag })
        return false
      }
    }
    if (dist <= range) {
      if (g.walking) companionHubTry(() => from.controller.cancelUserTask())
      companionHubGiveNow(server, g, from, to)
      return false
    }
    if (Date.now() > g.until) {
      if (g.walking) companionHubTry(() => from.controller.cancelUserTask())
      companionHubEvent({ kind: 'give', op: g.op, from: g.from, to: g.to, items: {}, want: g.items, ok: false, reason: 'could not reach (' + Math.round(dist) + ' blocks)', tag: g.tag || '' })
      return false
    }
    if (jump > 0 && dist > jump && !g.jumped) { g.jumped = true; companionHubTp(server, from, to); return true }
    // (start walking; walk again when the walk ended by itself, but never fight a real job someone gave it)
    if (companionHubToEntity && (!g.walking || (companionHubBusy(from) === false && Date.now() - (g.walkAt || 0) > 4000))) {
      g.walking = true; g.walkAt = Date.now()
      companionHubTry(() => from.controller.runUserTask(new companionHubToEntity(to, 2.0)))
    }
    return true
  })
}

// Fetching dropped items: walk to a spot, pick up the drops, and (for the player's death) bring them back.
let companionHubFetches = []
function companionHubFetch(server, f) {
  let e = companionHubByName(server, f.name)
  if (!e) return false
  let ex = companionHubTry(() => e.controller.getCommandExecutor())
  if (!ex) return false
  if (companionHubDim(e) != f.dim) return false
  f.before = companionHubCounts(e)
  f.until = Date.now() + 360000
  f.done = false
  companionHubFetches.push(f)
  // v0.38.3: things lying in water are pulled out, nobody dives for them (11-29 00:36-00:44 Noor drowned four times
  // in a row going back for its own things at the sea floor, and lost the obsidian). The drops within 12 of the spot go
  // straight into its pockets; when none are found (not loaded yet), it walks only to the dry shore next to the spot and
  // they are pulled once it is within 24.
  f.wet = companionHubCfg.wetFetch !== false && (companionHubWetAt(e.level, f.x, f.y, f.z) || companionHubWetAt(e.level, f.x, f.y + 1, f.z))
  if (f.wet) {
    let got = companionHubPullDrops(e, f.x, f.y, f.z, 12)
    companionHubEvent({ kind: 'fetchStart', name: f.name, owner: f.owner || '', back: f.back || '', x: f.x, y: f.y, z: f.z, wet: true, pulled: Object.keys(got).length > 0 })
    if (Object.keys(got).length) { f.finished = true; return true }
    let dry = companionHubDryLand(e.level, f.x, f.y, f.z, 12) || companionHubDryLand(e.level, f.x, f.y + 6, f.z, 12)
    if (!dry) { f.finished = true; f.why = 'under water, no shore near'; return true }
    f.shore = dry
    let wl = String(ex.getCommandPrefix()) + 'goto ' + Math.floor(dry[0]) + ' ' + Math.floor(dry[1]) + ' ' + Math.floor(dry[2])
    companionHubTry(() => { ex.execute(wl, () => {}, () => {}); return true })
    return true
  }
  let line = String(ex.getCommandPrefix()) + 'goto ' + f.x + ' ' + f.y + ' ' + f.z + ';pickup_drops'
  let fin = () => { f.finished = true }
  if (companionHubTry(() => { ex.execute(line, fin, err => { f.finished = true }); return true }) !== true) companionHubTry(() => { ex.executeWithPrefix('goto ' + f.x + ' ' + f.y + ' ' + f.z + ';pickup_drops'); return true })
  companionHubEvent({ kind: 'fetchStart', name: f.name, owner: f.owner || '', back: f.back || '', x: f.x, y: f.y, z: f.z })
  return true
}
// v0.38.3: the item entities within r of a spot straight into the companion's pockets
function companionHubPullDrops(e, x, y, z, r) {
  let got = {}
  let cx = x + 0.5, cy = y + 0.5, cz = z + 0.5
  let box = companionHubTry(() => e.boundingBox.move(cx - e.x, cy - e.y, cz - e.z).inflate(r))
  if (!box) box = companionHubTry(() => e.boundingBox.inflate(Math.min(200, Math.sqrt((cx - e.x) * (cx - e.x) + (cy - e.y) * (cy - e.y) + (cz - e.z) * (cz - e.z)) + r)))
  if (!box) return got
  companionHubTry(() => e.level.getEntitiesWithin(box).forEach(it => {
    if (String(it.type) != 'minecraft:item' || companionHubIsJunk(it)) return
    let dx = it.x - cx, dy = it.y - cy, dz = it.z - cz
    if (dx * dx + dy * dy + dz * dz > r * r) return
    let st = companionHubTry(() => it.item)
    if (!st || st.isEmpty()) return
    let id = companionHubShort(st.id), n = Number(st.count)
    companionHubPut(e, [st.copy()])
    companionHubTry(() => it.discard())
    got[id] = (got[id] || 0) + n
  }))
  return got
}
function companionHubFetchTick(server) {
  companionHubFetches = companionHubFetches.filter(f => {
    if (f.wet && !f.finished && Date.now() < f.until) {
      let w = companionHubByName(server, f.name)
      if (w && companionHubDim(w) == f.dim && Math.abs(w.x - f.x) <= 24 && Math.abs(w.z - f.z) <= 24 && Object.keys(companionHubPullDrops(w, f.x, f.y, f.z, 12)).length) f.finished = true
      if (w && !f.finished && f.shore && Math.abs(w.x - f.shore[0]) < 3 && Math.abs(w.z - f.shore[2]) < 3) f.atShore = (f.atShore || 0) + 1
      if (f.atShore > 20) { f.finished = true; f.why = 'nothing found in the water' }
    }
    if (!f.finished && Date.now() < f.until) return true
    let e = companionHubByName(server, f.name)
    let got = e ? companionHubDiff(f.before, companionHubCounts(e)) : {}
    let ok = Object.keys(got).length > 0
    companionHubEvent({ kind: 'fetch', name: f.name, owner: f.owner || '', back: f.back || '', got: got, ok: ok, wet: Boolean(f.wet), why: f.why || '' })
    if (ok && f.back) companionHubGives.push({ from: f.name, to: f.back, items: Object.keys(got).map(k => [k, got[k]]), until: Date.now() + 240000, tag: 'fetch' })
    return false
  })
}

// Deaths: where and why (shown in chat, sent to the hub); the player's things are fetched by the nearest companion,
// a companion fetches its own things after it comes back.
let companionHubDeaths = {}
function companionHubInventoryKept(server,level) {
  let keep = companionHubTry(() => {
    let rules = Java.loadClass('net.minecraft.world.level.GameRules')
    return level.getGameRules().getBoolean(rules.RULE_KEEPINVENTORY)
  })
  if (keep === true || keep === false) return keep
  return companionHubTry(() => Number(server.runCommandSilent('gamerule keepInventory'))) === 1
}
EntityEvents.death(event => {
  try {
    let e = event.entity
    let isP = companionHubTry(() => Boolean(e.player)) === true
    let isC = !isP && String(e.type) == 'player2npc:aicompanion'
    if (!isP && !isC) return
    let server = e.server || event.server
    let who = isP ? String(e.username) : companionHubName(e)
    let cause = companionHubTry(() => String(event.source.getLocalizedDeathMessage(e).getString())) || companionHubTry(() => String(event.source.getType())) || ''
    let d = { kind: 'death', who: who, player: isP, x: Math.floor(e.x), y: Math.floor(e.y + 0.2), z: Math.floor(e.z), dim: companionHubDim(e), cause: cause }
    // v0.61.6: a fighter that died anyway is out of the match (it comes back revived - it must not fight on)
    let mm = companionHubMatchNow
    if (mm && mm.alive[who.toLowerCase()]) companionHubTry(() => companionHubMatchOut(server, mm, who.toLowerCase(), mm.by[who.toLowerCase()] || '', 'died'))
    companionHubDropSites.push({x:d.x,y:d.y,z:d.z,dim:d.dim,until:Date.now()+300000})
    if (companionHubDropSites.length>64) companionHubDropSites.shift()
    companionHubEvent(d)
    companionHubTell(server, '§7[허브] ' + (isP ? '사망 위치' : who + ' 사망') + ': ' + d.x + ', ' + d.y + ', ' + d.z + (cause && !isP ? ' (' + cause + ')' : '') + '§r')
    if (companionHubCfg.deathFetch === false) return
    let box = companionHubTry(() => e.boundingBox.inflate(6))
    let lv = companionHubTry(() => e.level)
    if (companionHubInventoryKept(server,lv)) {
      if (isC) delete companionHubDeaths[who.toLowerCase()]
      companionHubEvent({kind:'deathKept',who:who,player:isP})
      return
    }
    let before = companionHubDropsIn(lv,box)
    if (isC) {
      // v0.38.3: it died on the way to fetch something: that fetch is over (its own death spot is fetched next)
      companionHubFetches.forEach(f => { if (String(f.name).toLowerCase() == who.toLowerCase() && !f.finished) { f.finished = true; f.why = 'died on the way' } })
      companionHubDeaths[who.toLowerCase()] = { d:d, at:Date.now(), box:box, lv:lv, before:before }
      return
    }
    companionHubDeathChecks.push({ d:d, who:who, at:Date.now(), box:box, lv:lv, before:before })
  } catch (err) { console.log('Companion Hub death handler failed: ' + err) }
})
let companionHubDeathChecks = []
// v0.47.2: item entities in a box (-1 = cannot tell)
function companionHubDropsIn(lv, box) {
  if (!lv || !box) return -1
  let n = 0
  let ok = companionHubTry(() => { lv.getEntitiesWithin(box).forEach(it => { if (String(it.type) == 'minecraft:item' && !companionHubIsJunk(it)) n++ }); return true })
  return ok === true ? n : -1
}

// Armor: a companion that carries a better piece than it wears puts it on (no AI call).
function companionHubArmorScore(st) {
  if (!st || st.isEmpty()) return -1
  let it = st.getItem()
  let s = companionHubTry(() => Number(it.getDefense()) * 10 + Number(it.getToughness()))
  if (s !== null && !isNaN(s)) {
    let bonus = companionHubEnchantLevel(st,'ALL_DAMAGE_PROTECTION') * 3
    for (let id of ['FIRE_PROTECTION','FALL_PROTECTION','BLAST_PROTECTION','PROJECTILE_PROTECTION','UNBREAKING','MENDING','RESPIRATION','AQUA_AFFINITY','DEPTH_STRIDER','FROST_WALKER','SOUL_SPEED','SWIFT_SNEAK','THORNS']) bonus += companionHubEnchantLevel(st,id)
    return s + bonus
  }
  let id = String(st.id)
  let tiers = ['leather', 'golden', 'chainmail', 'iron', 'diamond', 'netherite']
  for (let i = tiers.length - 1; i >= 0; i--) if (id.indexOf(tiers[i]) >= 0) return i * 10
  return 0
}
function companionHubEquip(server, e) {
  let inv = companionHubTry(() => e.getLivingInventory())
  if (!inv) return
  let put = []
  // v0.52.0: a backpack it carries goes on (chest slot; a chestplate worn there goes into the pockets)
  if (companionHubCfg.backpacks !== false && !companionHubPackWorn(e)) {
    for (let i = 0; i < inv.main.size(); i++) {
      let st = companionHubTry(() => inv.main.get(i))
      if (!companionHubIsPack(st)) continue
      let cur = companionHubTry(() => inv.armor.get(2))
      if (cur && companionHubEnchantLevel(cur,'BINDING_CURSE')) break
      let on = st.copy(), off = cur && !cur.isEmpty() ? cur.copy() : companionHubEmpty
      if (companionHubTry(() => { inv.armor.set(2, on); return true }) !== true) break
      inv.main.set(i, off)
      put.push(companionHubShort(on.id))
      companionHubEvent({ kind: 'backpack', name: companionHubName(e), state: 'on', pack: companionHubShort(on.id), off: off && !off.isEmpty() ? companionHubShort(off.id) : '' })
      break
    }
  }
  let packOn = Boolean(companionHubPackWorn(e))
  if (!companionHubArmorItem) { if (put.length) companionHubTell(server, '§7[허브] ' + companionHubName(e) + ' 착용: ' + put.join(', ') + '§r'); return }
  for (let i = 0; i < inv.main.size(); i++) {
    let st = companionHubTry(() => inv.main.get(i))
    if (!st || st.isEmpty() || !(st.getItem() instanceof companionHubArmorItem)) continue
    let slot = companionHubTry(() => st.getItem().getEquipmentSlot())
    if (!slot) continue
    if (packOn && companionHubTry(() => Number(slot.getIndex())) == 2) continue   // v0.52.0: the backpack stays on
    let cur = companionHubTry(() => e.getItemBySlot(slot))
    if (cur && !cur.isEmpty() && (companionHubEnchantLevel(cur,'BINDING_CURSE') || companionHubArmorScore(cur) >= companionHubArmorScore(st))) continue
    let on = st.copy(), off = cur && !cur.isEmpty() ? cur.copy() : companionHubEmpty
    let ok = companionHubTry(() => { e.setItemSlot(slot, on); return true }) === true
    if (!ok) ok = companionHubTry(() => { inv.armor.set(slot.getIndex(), on); return true }) === true
    if (!ok) continue
    inv.main.set(i, off)
    put.push(companionHubShort(on.id))
  }
  if (put.length) {
    companionHubEvent({ kind: 'equip', name: companionHubName(e), items: put })
    companionHubTell(server, '§7[허브] ' + companionHubName(e) + ' 착용: ' + put.join(', ') + '§r')
  }
}

// v0.109.0 (12-24 21:31 two flowers the player threw were in Steve's pockets, but nobody noticed): what the player
// throws is followed until a companion has it. Comparing the pockets every few seconds missed a flower that was picked
// and thrown between two looks.
let companionHubThrown = []
companionHubTry(() => ItemEvents.dropped(event => {
  companionHubTry(() => {
    let p = event.player || event.entity, it = event.itemEntity, owner = companionHubOwner(p.server)
    if (!it || !owner || companionHubUuid(p) != companionHubUuid(owner) || companionHubThrown.length >= 40) return
    let st = it.item
    if (!st || st.isEmpty()) return
    companionHubThrown.push({ it: it, id: companionHubShort(st.id), n: Number(st.count), at: Date.now(), dim: companionHubDim(p), x: p.x, y: p.y, z: p.z, had: null, mine: null })
  })
}))
function companionHubThrownTick(server) {
  if (!companionHubThrown.length) return
  let owner = companionHubOwner(server), now = Date.now()
  if (!owner) { companionHubThrown = []; return }
  let bots = companionHubCompanions(server).map(e => ({ e: e, name: companionHubName(e), dim: companionHubDim(e), c: companionHubCounts(e) }))
  let pocket = {}
  companionHubTry(() => owner.inventory.allItems.forEach(st => { let id = companionHubShort(st.id); pocket[id] = (pocket[id] || 0) + Number(st.count) }))
  let taken = {}
  companionHubThrown = companionHubThrown.filter(t => {
    if (t.it) {
      if (companionHubTry(() => Boolean(t.it.isRemoved())) === true) { t.it = null; t.gone = now }
      else { t.x = Number(t.it.x); t.y = Number(t.it.y); t.z = Number(t.it.z) }
    }
    let mine = pocket[t.id] || 0
    if (!t.it && t.mine != null && mine > t.mine) return false   // the player picked it up again
    t.mine = mine
    let had = t.had || {}, next = {}
    bots.filter(b => b.dim == t.dim).sort((a, b) => Math.hypot(a.e.x - t.x, a.e.z - t.z) - Math.hypot(b.e.x - t.x, b.e.z - t.z)).forEach(b => {
      let k = b.name.toLowerCase(), have = b.c[t.id] || 0, key = k + '|' + t.id
      next[k] = have
      if (t.n <= 0 || had[k] === undefined || Math.sqrt(Math.pow(b.e.x - t.x, 2) + Math.pow(b.e.y - t.y, 2) + Math.pow(b.e.z - t.z, 2)) > 8) return
      let got = Math.min(t.n, have - had[k] - (taken[key] || 0))
      if (!(got > 0)) return
      taken[key] = (taken[key] || 0) + got
      t.n -= got
      companionHubEvent({ kind: 'gift', name: b.name, item: t.id, n: got })
    })
    t.had = next
    return t.n > 0 && now - t.at < 90000 && (t.it || now - t.gone < 5000)
  })
}

// Furnaces: the mod only uses a furnace whose input and fuel slots are empty. Before a "smelt", the nearest furnace
// (24 blocks) that holds only fuel, or the same item, is emptied into the companion; it then loads it all back itself.
let companionHubFurnaceCls = null
try { companionHubFurnaceCls = Java.loadClass('net.minecraft.world.level.block.entity.AbstractFurnaceBlockEntity') } catch (e) {}
// v0.109.0 (12-24 21:36 Noor put raw iron into a furnace that still held a finished result and waited there for two
// minutes): what is finished comes out first. Someone else's things go into a chest near the furnace, else the pockets.
function companionHubSmeltAt3(e, be) {
  let p = be.getBlockPos(), dim = companionHubDim(e)
  return companionHubSmelts.find(j => j.state != 'walk' && j.dim == dim && j.x == p.getX() && j.y == p.getY() && j.z == p.getZ())
}
function companionHubFurnaceOut(e, be) {
  let out = be.getItem(2)
  if (out.isEmpty()) return true
  let name = companionHubName(e), p = be.getBlockPos(), x = p.getX(), y = p.getY(), z = p.getZ()
  let job = companionHubSmeltAt3(e, be), mine = Boolean(job && job.name.toLowerCase() == name.toLowerCase())
  if (job && !mine) return false
  let id = companionHubShort(out.id), n = Number(out.count), left = out.copy()
  if (!mine) companionHubTry(() => {
    let own = companionHubArr(companionHubCfg.ownChests), j = { name: name }
    let boxes = companionHubChests(e.level, x + 0.5, y + 0.5, z + 0.5, 10).filter(c =>
      !own.some(o => Math.abs(o[0] - c.x) <= 1 && o[1] == c.y && Math.abs(o[2] - c.z) <= 1) && !(companionHubChestLab(e.level, c, j) || {}).keep)
    if (boxes.length) companionHubStoreStack(e, j, left, id, companionHubChestGroups(e.level, boxes))
  })
  let kept = left.isEmpty() ? 0 : Number(left.count)
  if (kept && companionHubFreeSlots(e) === 0) { be.setItem(2, left); companionHubTry(() => be.setChanged()); if (kept == n) return false }
  else {
    be.setItem(2, companionHubEmpty)
    companionHubTry(() => be.setChanged())
    if (kept) companionHubPut(e, [left])
  }
  if (mine) return true
  companionHubEvent({ kind: 'furnaceOut', name: name, item: id, n: n, chest: n - kept, kept: kept, x: x, y: y, z: z })
  companionHubTell(e.server, '§7[허브] ' + name + ': 화로에 남아 있던 ' + id + ' ' + n + '개를 ' + (kept ? '챙겨 뒀어요' : '근처 상자에 넣었어요') + '§r')
  return be.getItem(2).isEmpty()
}
function companionHubFurnace(e, item) {
  item = String(item).toLowerCase().replace('minecraft:', '')
  let level = e.level, best = null, bestD = 1e9, me = companionHubName(e).toLowerCase()
  let cx = Math.floor(e.x) >> 4, cz = Math.floor(e.z) >> 4
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
    if (companionHubTry(()=>level.hasChunk(cx+dx,cz+dz))===false) continue
    let chunk = companionHubTry(() => level.getChunk(cx + dx, cz + dz))
    if (!chunk) continue
    companionHubTry(() => chunk.getBlockEntities().values().forEach(be => {
      if (companionHubFurnaceCls && !(be instanceof companionHubFurnaceCls)) return
      let id = companionHubTry(() => String(level.getBlock(be.getBlockPos()).id)) || ''
      if (id != 'minecraft:furnace') return
      let p = be.getBlockPos()
      let ddx = p.getX() + 0.5 - e.x, ddy = p.getY() + 0.5 - e.y, ddz = p.getZ() + 0.5 - e.z
      let d = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz)
      let job = companionHubSmeltAt3(e, be)
      if (job && job.name.toLowerCase() != me) return
      if (d < bestD && d <= 24) { bestD = d; best = be }
    }))
  }
  if (!best) return companionHubOwnFurnace(e) || { ok: false, reason: 'no furnace nearby' }
  let input = best.getItem(0), fuel = best.getItem(1)
  let pos = best.getBlockPos()
  let where = { x: pos.getX(), y: pos.getY(), z: pos.getZ() }
  if (!input.isEmpty() && companionHubShort(input.id) != item) return companionHubOwnFurnace(e) || { ok: false, reason: 'busy with ' + companionHubShort(input.id), x: where.x, y: where.y, z: where.z }
  if (!companionHubFurnaceOut(e, best)) return companionHubOwnFurnace(e) || { ok: false, reason: 'the finished items could not be taken out', x: where.x, y: where.y, z: where.z }
  let nIn = input.isEmpty() ? 0 : Number(input.count), nFuel = fuel.isEmpty() ? 0 : Number(fuel.count)
  if (nIn) { companionHubPut(e, [input.copy()]); best.setItem(0, companionHubEmpty) }
  if (nFuel) { companionHubPut(e, [fuel.copy()]); best.setItem(1, companionHubEmpty) }
  companionHubTry(() => best.setChanged())
  return { ok: true, input: nIn, fuel: nFuel, fuelItem: nFuel ? companionHubShort(fuel.id) : '', x: where.x, y: where.y, z: where.z }
}

// No free furnace near by, but the companion carries one: put it down right next to it (v0.17), so the mod's
// "smelt" (which takes the nearest furnace) uses that one instead of walking to a far or busy one.
function companionHubOwnFurnace(e) {
  if (companionHubCfg.placeFurnace === false) return null
  if (!(companionHubCounts(e)['furnace'] > 0)) return null
  let level = e.level
  let x = Math.floor(e.x), y = Math.floor(e.y + 0.2), z = Math.floor(e.z)
  let spots = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1], [2, 0], [-2, 0], [0, 2], [0, -2]]
  for (let i = 0; i < spots.length; i++) {
    for (let dy = 0; dy >= -1; dy--) {
      let fx = x + spots[i][0], fy = y + dy, fz = z + spots[i][1]
      if (!companionHubCanPlace(level, fx, fy, fz) || companionHubFree(level, fx, fy - 1, fz) != 'solid') continue
      let taken = companionHubTake(e, 'furnace', 1)
      if (!taken.length) return null
      let ok = companionHubTry(() => { level.getBlock(fx, fy, fz).set('minecraft:furnace'); return true }) === true
      if (!ok) { companionHubPut(e, taken); return null }
      return { ok: true, input: 0, fuel: 0, fuelItem: '', placed: true, x: fx, y: fy, z: fz }
    }
  }
  return null
}

let companionHubSmelts = []
let companionHubSmeltAt = 0
const companionHubFuelTicks = [['charcoal', 1600], ['coal', 1600], ['dried_kelp_block', 4001], ['coal_block', 16000], ['_planks', 300], ['stick', 100], ['_log', 300], ['_stem', 300]]
function companionHubFuelOf(id) {
  id = companionHubShort(id)
  // A suffix alone cannot establish that a modded stem is fuel.
  if (id.indexOf(':')>=0 || /^(crimson|warped)_/.test(id)) return 0
  for (let i = 0; i < companionHubFuelTicks.length; i++) {
    let f = companionHubFuelTicks[i][0]
    if (f.charAt(0) == '_' ? id.endsWith(f) : id == f) return companionHubFuelTicks[i][1]
  }
  return 0
}
// Query the pack's current recipe manager before moving either fuel or ingredients.
function companionHubCookRecipe(server,e,item) {
  let Container=Java.loadClass('net.minecraft.world.SimpleContainer')
  let inv=new Container(1)
  inv.setItem(0,Item.of(companionHubFullId(item)))
  let types=Java.loadClass('net.minecraft.world.item.crafting.RecipeType')
  let recipe=server.getRecipeManager().getRecipeFor(types.SMELTING,inv,e.level)
  return recipe.isPresent() ? Number(recipe.get().getCookingTime()) : 0
}
// One job owns the result slot until it is collected.

function companionHubFreeFurnace(e, item, homeOnly) {
  let level = e.level, best = null, bestD = 1e9
  let cx = Math.floor(e.x) >> 4, cz = Math.floor(e.z) >> 4
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
    if (companionHubTry(()=>level.hasChunk(cx+dx,cz+dz))===false) continue
    let chunk = companionHubTry(() => level.getChunk(cx + dx, cz + dz))
    if (!chunk) continue
    companionHubTry(() => chunk.getBlockEntities().values().forEach(be => {
      if (companionHubFurnaceCls && !(be instanceof companionHubFurnaceCls)) return
      let id = companionHubTry(() => String(level.getBlock(be.getBlockPos()).id)) || ''
      if (id != 'minecraft:furnace') return
      let input = be.getItem(0), out = be.getItem(2)
      if (!input.isEmpty() || (homeOnly && !out.isEmpty())) return
      let p = be.getBlockPos()
      let ddx = p.getX() + 0.5 - e.x, ddy = p.getY() + 0.5 - e.y, ddz = p.getZ() + 0.5 - e.z
      let d = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz)
      if (homeOnly && (d>8 || !companionHubSunBase(companionHubDim(e),p.getX(),p.getY(),p.getZ()))) return
      if (companionHubSmelts.some(j=>j.dim==companionHubDim(e) && j.x==p.getX() && j.y==p.getY() && j.z==p.getZ())) return
      // an empty one is better; a finished result left in it is taken out on arrival (v0.109.0)
      let cost = d + (out.isEmpty() ? 0 : 12)
      if (cost < bestD && d <= 24) { bestD = cost; best = be }
    }))
  }
  return best
}
function companionHubSmeltStand(level, x, y, z) {
  let sides = [[1, 0], [-1, 0], [0, 1], [0, -1]]
  for (let dy = 0; dy >= -1; dy--) for (let i = 0; i < sides.length; i++) {
    let sx = x + sides[i][0], sy = y + dy, sz = z + sides[i][1]
    if (companionHubStandable(level,sx,sy,sz) && !companionHubLavaNear(level,sx,sy,sz)) return [sx, sy, sz]
  }
  return [x, y, z]
}
function companionHubSmeltBe(server, j) {
  let level = companionHubLevelOf(server, j.dim)
  if (!level) return null
  let block=companionHubTry(()=>level.getBlock(j.x,j.y,j.z))
  if (!block || String(block.id)!='minecraft:furnace') return null
  let be = companionHubTry(() => block.entity)
  if (!be || (companionHubFurnaceCls && !(be instanceof companionHubFurnaceCls))) return null
  return be
}
function companionHubFuelFromChests(e, item, n, only) {
  let need = n
  let pocket=companionHubCounts(e)
  let own = companionHubArr(companionHubCfg.ownChests), me = companionHubName(e).toLowerCase()
  let chests = (companionHubTry(() => companionHubChests(e.level, e.x, e.y, e.z, 24)) || []).filter(c => !own.some(o => Math.abs(o[0] - c.x) <= 1 && o[1] == c.y && Math.abs(o[2] - c.z) <= 1 && String(o[3]).toLowerCase() != me))
  let available={}, slots=[]
  chests.forEach(c=>{
    if ((companionHubChestLab(e.level,c,{})||{}).keep) return
    for (let i=0;i<c.be.getContainerSize();i++) {
      let st=companionHubTry(()=>c.be.getItem(i))
      if (!st || st.isEmpty() || st.nbt) continue
      let id=companionHubShort(st.id)
      if (id==item || id=='stick' || (only && id!=only) || !companionHubFuelOf(id)) continue
      available[id]=(available[id]||0)+Number(st.count)
      slots.push({id:id,st:st,be:c.be})
    }
  })
  let best='', ticks=0
  let rank=id=>/^(coal|charcoal)$/.test(id)?0:/_planks$/.test(id)?1:2
  Object.keys(available).sort((a,b)=>rank(a)-rank(b)).forEach(id=>{
    let total=Math.min(64,(pocket[id]||0)+available[id])*companionHubFuelOf(id)
    if (ticks<need && total>ticks) {best=id; ticks=total}
  })
  if (!best) return null
  let amount=Math.ceil(need/companionHubFuelOf(best))-(pocket[best]||0), took={}
  slots.forEach(s=>{
    if (amount<=0 || s.id!=best) return
    let k=Math.min(amount,Number(s.st.count))
    companionHubPut(e,[s.st.split(k)])
    took[best]=(took[best]||0)+k; amount-=k
    s.be.setChanged()
  })
  return took[best]?took:null
}
function companionHubSmeltStart(server, op) {
  let e = companionHubByName(server, op.name)
  let item = String(op.item || '').toLowerCase().replace('minecraft:', '')
  let allowMod=op.recipeOnly!==true && !op.wait && item.indexOf(':')<0
  let fail = (r, fb) => companionHubEvent({ kind:'smelt', name:String(op.name), state:'failed', ok:false, item:item, n:Number(op.n)||0, reason:r, fallback:fb===true && allowMod })
  if (!e) return fail('not found', false)
  let name = companionHubName(e)
  let have = companionHubCounts(e)[item] || 0
  if (!have) return fail('not carrying ' + item, false)
  let cook=companionHubTry(()=>companionHubCookRecipe(server,e,item))
  if (companionHubTry(()=>Item.of(companionHubFullId(item)).getItem().isEdible())) allowMod=false
  if (!(cook>0)) return fail(cook===null ? 'could not check furnace recipe' : 'no furnace recipe for '+item,false)
  let n = Math.max(1, Math.min(64, Number(Item.of(companionHubFullId(item)).getMaxStackSize()), Math.floor(Number(op.n) || have), have))
  let fuelHave = 0
  let c = companionHubCounts(e)
  Object.keys(c).forEach(k => { if (k != item) fuelHave = Math.max(fuelHave,companionHubFuelOf(k) * c[k]) })
  let be = companionHubFreeFurnace(e, item), placed = false
  if (!be) {
    let own = companionHubOwnFurnace(e)
    if (own && own.ok) { placed = true; be = companionHubTry(() => e.level.getBlock(own.x, own.y, own.z).entity) }
  }
  if (!be) return fail('no free furnace within 24 blocks', true)
  let fuelIn = be.getItem(1)
  let fromChest = null
  let burning = fuelIn.isEmpty() ? 0 : companionHubFuelOf(fuelIn.id) * Number(fuelIn.count)
  if (!fuelIn.isEmpty()) fuelHave=companionHubFuelOf(fuelIn.id)*(c[companionHubShort(fuelIn.id)]||0)
  if (fuelHave + burning < n*cook && companionHubCfg.fuelFromChests !== false) fromChest = companionHubTry(() => companionHubFuelFromChests(e,item,n*cook-burning,fuelIn.isEmpty()?'':companionHubShort(fuelIn.id)))
  if (fromChest) Object.keys(fromChest).forEach(k => { fuelHave += companionHubFuelOf(k) * fromChest[k] })
  if (!fuelHave && (fuelIn.isEmpty() || !companionHubFuelOf(fuelIn.id))) return fail('no fuel (coal, charcoal, planks) in the pockets or in a chest within 24 blocks', true)
  let p = be.getBlockPos()
  let x = p.getX(), y = p.getY(), z = p.getZ()
  companionHubSmelts = companionHubSmelts.filter(j => !(j.name.toLowerCase() == name.toLowerCase() && j.state == 'walk'))
  let j = { cook:cook, wait:op.wait===true, id: Number(op.id), name: name, item: item, n: n, x: x, y: y, z: z, dim: companionHubDim(e), stand: companionHubSmeltStand(e.level, x, y, z), state: 'walk', at: Date.now(), walking: false, walkAt: 0, placed: placed, out: '', loaded: 0, ready: false, checkAt: 0 }
  companionHubSmelts.push(j)
  companionHubEvent({ kind: 'smelt', name: name, state: 'walk', ok: true, item: item, n: n, x: x, y: y, z: z, placed: placed, fuelFromChest: fromChest || undefined })
  if (fromChest) companionHubTell(server, '§7[허브] ' + name + ': 근처 상자에서 연료 꺼냄 (' + companionHubList2(fromChest) + ')§r')
}
// Into the furnace: the item (up to a stack) and fuel for all of it (what already burns there counts).
function companionHubSmeltLoad(server, e, j, be) {
  let block=e.level.getBlock(j.x,j.y,j.z), fuelIn=be.getItem(1)
  if (String(block.id)!='minecraft:furnace' || !be.getItem(0).isEmpty() || !companionHubFurnaceOut(e,be))
    return {ok:false,reason:'furnace changed or busy'}
  let cook=companionHubTry(()=>companionHubCookRecipe(server,e,j.item))
  if (!(cook>0)) return {ok:false,reason:'no verified furnace recipe for '+j.item}
  let stacks=companionHubStacks(e).filter(s=>!s.isEmpty() && !s.nbt)
  let counts={}
  stacks.forEach(s=>{ let id=companionHubShort(s.id); counts[id]=(counts[id]||0)+Number(s.count) })
  let want=Math.min(j.n,counts[j.item]||0)
  if (!want) return {ok:false,reason:'not carrying plain '+j.item+' any more'}
  // The fuel slot holds only one item type. Do not add the burn times of incompatible fuels.
  let existing=fuelIn.isEmpty()?'':companionHubShort(fuelIn.id)
  let already=existing?Number(fuelIn.count):0
  let best=existing, capacity=already*companionHubFuelOf(existing)
  companionHubFuelTicks.forEach(pair=>Object.keys(counts).forEach(id=>{
    if (capacity>=want*cook || id==j.item || (existing && id!=existing) || !companionHubFuelOf(id)) return
    if (id!=pair[0] && !(pair[0].charAt(0)=='_' && id.endsWith(pair[0]))) return
    let available=Math.min(64,already+counts[id])*pair[1]
    if (available>capacity) { best=id; capacity=available }
  }))
  let n=Math.min(want,Math.floor(capacity/cook))
  if (!n || (j.wait && n<want)) return {ok:false,reason:'not enough compatible fuel'}
  let need=Math.max(0,Math.ceil(n*cook/companionHubFuelOf(best))-already)
  let extract=(id,amount)=>{
    let out=null
    stacks.forEach(s=>{
      if (!amount || s.isEmpty() || companionHubShort(s.id)!=id) return
      let k=Math.min(amount,Number(s.count)), piece=s.split(k)
      if (out) out.grow(k)
      else out=piece
      amount-=k
    })
    return out
  }
  let fuelUsed={}
  if (need) {
    let fuel=extract(best,need)
    if (!existing) be.setItem(1,fuel)
    else fuelIn.grow(need)
    fuelUsed[best]=need
  }
  be.setItem(0,extract(j.item,n))
  j.cook=cook
  companionHubTry(() => be.setChanged())
  companionHubTry(() => server.runCommandSilent('execute in ' + j.dim + ' run playsound minecraft:block.furnace.fire_crackle block @a ' + (j.x + 0.5) + ' ' + (j.y + 0.5) + ' ' + (j.z + 0.5) + ' 0.6 1'))
  return { ok: true, n:n, fuel:fuelUsed, remaining:want-n }
}
function companionHubSmeltTake(server, e, j, be) {
  let out = be.getItem(2)
  if (out.isEmpty()) return null
  let got = {}, id = companionHubShort(out.id), n = Number(out.count)
  let result=out.copy()
  be.setItem(2, companionHubEmpty)
  if (j.fromCavern && companionHubCfg.sunReturn && !result.nbt && id==j.item.slice(4)+'_ingot') {
    companionHubTry(()=>{
      let keep=(companionHubCfg.jobItems || {})[j.name.toLowerCase()] || []
      if (keep.indexOf(id)>=0 || !companionHubSunBase(j.dim,e.x,e.y,e.z)) return
      let delivery={name:j.name}
      let boxes=companionHubSunShared(e,delivery,companionHubCfg.chestSigns===false?10:32,'delivery')
      if (boxes.length) companionHubStoreStack(e,delivery,result,id,companionHubChestGroups(e.level,boxes))
      if (delivery.nextChest && !result.isEmpty()) companionHubSunTrips[j.name.toLowerCase()]={at:Date.now(),goods:true}
    })
  }
  if (!result.isEmpty()) companionHubPut(e,[result])
  companionHubTry(() => be.setChanged())
  got[id] = n
  // Only the ServerPlayer overload clears recipesUsed after vanilla pays out.
  // Use Forge's level-local player, restoring its position and leaving old orbs alone.
  try {
    let fp=Java.loadClass('net.minecraftforge.common.util.FakePlayerFactory').getMinecraft(e.level)
    let ox=fp.getX(), oy=fp.getY(), oz=fp.getZ()
    let box=(e.boundingBox || e.getBoundingBox()).inflate(1.5)
    let before={}
    let orbs=()=>e.level.getEntitiesWithin(box)
    orbs().forEach(o=>{ if (String(o.type)=='minecraft:experience_orb') before[String(o.getUUID())]=true })
    try {
      fp.setPos(e.x,e.y+0.5,e.z)
      be.awardUsedRecipesAndPopExperience(fp)
      be.setChanged()
    } finally { fp.setPos(ox,oy,oz) }
    if (companionHubCfg.companionXp!==false) orbs().forEach(o=>{
      if (String(o.type)!='minecraft:experience_orb' || before[String(o.getUUID())]) return
      let xp=Number(o.getValue())
      if (xp>0) { o.discard(); companionHubXpAdd(server,e,xp,'smelting') }
    })
  } catch (err) { console.log('Companion Hub furnace XP: '+err) }
  companionHubTry(() => server.runCommandSilent('execute in ' + j.dim + ' run playsound minecraft:entity.item.pickup neutral @a ' + e.x.toFixed(1) + ' ' + e.y.toFixed(1) + ' ' + e.z.toFixed(1) + ' 0.4 1.2'))
  return got
}
function companionHubSmeltCollect(server, op) {
  let e = companionHubByName(server, op.name)
  let name = e ? companionHubName(e) : String(op.name)
  let mine = companionHubSmelts.filter(j => !j.wait && j.name.toLowerCase() == name.toLowerCase() && j.state == 'loaded')
  if (!e || !mine.length) return companionHubEvent({ kind: 'smelt', name: name, state: 'failed', ok: false, collect: true, reason: !e ? 'not found' : 'no furnace of yours is smelting', fallback: false })
  mine.sort((a, b) => (b.ready ? 1 : 0) - (a.ready ? 1 : 0) || Math.hypot(a.x - e.x, a.z - e.z) - Math.hypot(b.x - e.x, b.z - e.z))
  let j = mine[0]
  j.id = Number(op.id); j.state = 'collect'; j.collectAt = Date.now(); j.walking = false; j.walkAt = 0
  companionHubEvent({ kind: 'smelt', name: name, state: 'fetch', ok: true, item: j.item, x: j.x, y: j.y, z: j.z, ready: j.ready })
}
function companionHubSmeltTick(server) {
  if (!companionHubSmelts.length) return
  let now = Date.now()
  let slow = now - companionHubSmeltAt > 2000
  if (slow) companionHubSmeltAt = now
  companionHubSmelts = companionHubSmelts.filter(j => {
    let e = companionHubByName(server, j.name)
    let near = e && companionHubDim(e) == j.dim ? Math.sqrt(Math.pow(e.x - j.x - 0.5, 2) + Math.pow(e.y - j.y - 0.5, 2) + Math.pow(e.z - j.z - 0.5, 2)) : 1e9
    if (j.state == 'walk' || j.state == 'collect') {
      if (!e) { companionHubEvent({ kind: 'smelt', op: j.id, name: j.name, state: 'failed', ok: false, item: j.item, reason: 'not found', fallback: false }); return j.state == 'collect' ? ((j.state = 'loaded'), true) : false }
      let be = companionHubSmeltBe(server, j)
      if (!be) { companionHubEvent({ kind: 'smelt', op: j.id, name: j.name, state: 'failed', ok: false, item: j.item, reason: 'the furnace is gone or changed', fallback: false }); return false }
      if (near <= 3.3) {
        if (j.walking) companionHubTry(() => e.controller.cancelUserTask())
        if (j.state == 'collect') {
          let got = companionHubSmeltTake(server, e, j, be)
          let left = be.getItem(0).isEmpty() ? 0 : Number(be.getItem(0).count)
          companionHubEvent({ kind: 'smelt', op: j.id, name: j.name, state: 'collected', ok: Boolean(got), got: got || {}, left: left, x: j.x, y: j.y, z: j.z, reason: got ? '' : 'nothing done yet' })
          if (left > 0) { j.state = 'loaded'; j.ready = false; return true }
          return false
        }
        let r = companionHubSmeltLoad(server, e, j, be)
        if (!r.ok) { companionHubEvent({ kind: 'smelt', op: j.id, name: j.name, state: 'failed', ok: false, item: j.item, reason: r.reason, fallback: false }); return false }
        j.state = 'loaded'; j.loaded = r.n; j.loadedAt = now; j.ready = false
        companionHubEvent({ kind: 'smelt', op: j.id, name: j.name, state: 'loaded', ok: true, item: j.item, n: r.n, fuel: r.fuel, remaining:r.remaining, wait:j.wait, secs: r.n*j.cook/20, x: j.x, y: j.y, z: j.z, placed: j.placed })
        companionHubTell(server, '§7[허브] ' + j.name + ': 화로에 ' + j.item + ' ' + r.n + '개 넣었어요 (약 ' + Math.ceil(r.n*j.cook/1200) + '분) · 그동안 다른 일§r')
        return true
      }
      if (now - j.at > 90000 && j.state == 'walk') { companionHubEvent({ kind: 'smelt', op: j.id, name: j.name, state: 'failed', ok: false, item: j.item, reason: 'could not get to the furnace', fallback: false }); return false }
      if (j.state == 'collect' && now - j.collectAt > 90000) { companionHubEvent({ kind: 'smelt', op: j.id, name: j.name, state: 'failed', ok: false, collect: true, reason: 'could not get to the furnace', fallback: false }); j.state = 'loaded'; return true }
      if (companionHubGoXZ && (!j.walking || (companionHubBusy(e) === false && now - j.walkAt > 4000))) {
        j.walking = true; j.walkAt = now
        companionHubTry(() => companionHubWalkTo(e,j,j.stand))
      }
      return true
    }
    // loaded: watch the furnace now and then
    if (!slow) return true
    let be = companionHubSmeltBe(server, j)
    if (!be) {
      let lv = companionHubLevelOf(server, j.dim)
      if (lv && companionHubTry(() => Boolean(lv.isLoaded(lv.getBlock(j.x, j.y, j.z).pos))) === false) return now - j.loadedAt < 60 * 60000
      if (j.wait) companionHubEvent({kind:'smelt',op:j.id,name:j.name,state:'failed',collect:true,ok:false,reason:'the furnace changed'})
      else companionHubEvent({ kind: 'smelt', name: j.name, state: 'lost', ok: false, item: j.item, x: j.x, y: j.y, z: j.z }); return false
    }
    let input = be.getItem(0), out = be.getItem(2), fuel = be.getItem(1)
    if ((input.isEmpty() && out.isEmpty()) || (!input.isEmpty() && companionHubShort(input.id)!=j.item)) {
      if (j.wait) companionHubEvent({kind:'smelt',op:j.id,name:j.name,state:'failed',collect:true,ok:false,reason:'the furnace contents changed'})
      return false
    }
    let canTake=e && near <= (j.fromCavern ? 8 : 4.5) && companionHubFreeSlots(e)!==0
    if (!j.ready && input.isEmpty() && !out.isEmpty()) {
      if (j.wait) { j.state='collect'; j.collectAt=now; j.walking=false; return true }
      j.ready = true
      if (!canTake) companionHubEvent({ kind: 'smelt', name: j.name, state: 'ready', ok: true, item: j.item, out: companionHubShort(out.id), n: Number(out.count), x: j.x, y: j.y, z: j.z, near: near < 16 })
    }
    if (!j.ready && !input.isEmpty() && fuel.isEmpty() && !j.stalled) {
      let lit = companionHubTry(() => String(companionHubLevelOf(server, j.dim).getBlock(j.x, j.y, j.z).properties.get('lit'))) || ''
      if (lit=='false' && j.wait) {
        companionHubEvent({kind:'smelt',op:j.id,name:j.name,state:'failed',ok:false,reason:'out of fuel before collection'})
        j.wait=false; j.stalled=true
      }
      if (lit == 'false' && !j.stalled) { j.stalled = true; companionHubEvent({ kind: 'smelt', name: j.name, state: 'stalled', ok: false, item: j.item, left: Number(input.count), x: j.x, y: j.y, z: j.z }) }
    }
    // passing by: the result goes into the pockets (when the smelting is done, or what is ready when it stands right there)
    if (canTake && !j.wait && !out.isEmpty() && (j.ready || (!j.fromCavern && near <= 2.5))) {
      let got = companionHubSmeltTake(server, e, j, be)
      let left = input.isEmpty() ? 0 : Number(input.count)
      companionHubEvent({ kind: 'smelt', name: j.name, state: 'collected', ok: true, got: got || {}, left: left, auto: true, x: j.x, y: j.y, z: j.z })
      if (left > 0) { j.ready = false; return true }
      return false
    }
    if (now - j.loadedAt > 60 * 60000) { companionHubEvent({ kind: 'smelt', name: j.name, state: 'lost', ok: false, item: j.item, old: true, x: j.x, y: j.y, z: j.z }); return false }
    return true
  })
}

// Chests (v0.23): the mod's deposit / withdraw often timed out ("could not resolve chest") or used made-up
// coordinates, so the companion now walks to a real chest and the script moves the items itself.
let companionHubStackCls = null
try { companionHubStackCls = Java.loadClass('net.minecraft.world.item.ItemStack') } catch (e) {}
function companionHubIsChest(level, be) {
  let id = companionHubTry(() => String(level.getBlock(be.getBlockPos()).id)) || ''
  // v0.58.0: any mod's wooden chest / barrel too (Quark's oak_chest …); never an ender chest
  return /^[a-z0-9_.-]+:(?:[a-z0-9_]+_)?(chest|barrel)$/.test(id) && !/ender_chest$/.test(id) && companionHubTry(() => Number(be.getContainerSize())) > 0
}
function companionHubChests(level, x, y, z, range) {
  let out = [], seenPos = {}
  let cx = Math.floor(x) >> 4, cz = Math.floor(z) >> 4, k = Math.ceil(range / 16)
  for (let dx = -k; dx <= k; dx++) for (let dz = -k; dz <= k; dz++) {
    if (companionHubTry(()=>level.hasChunk(cx+dx,cz+dz))===false) continue
    let chunk = companionHubTry(() => level.getChunk(cx + dx, cz + dz))
    if (!chunk) continue
    companionHubTry(() => chunk.getBlockEntities().values().forEach(be => {
      if (!companionHubIsChest(level, be)) return
      let p = be.getBlockPos()
      let pk = p.getX() + ',' + p.getY() + ',' + p.getZ()
      if (seenPos[pk]) return
      seenPos[pk] = 1
      let ddx = p.getX() + 0.5 - x, ddy = p.getY() + 0.5 - y, ddz = p.getZ() + 0.5 - z
      let d = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz)
      if (d <= range) out.push({ be: be, x: p.getX(), y: p.getY(), z: p.getZ(), d: d })
    }))
  }
  out.sort((a, b) => a.d - b.d)
  return out
}
function companionHubChestCounts(be) {
  let c = {}, free = 0
  let n = companionHubTry(() => Number(be.getContainerSize())) || 0
  for (let i = 0; i < n; i++) {
    let st = companionHubTry(() => be.getItem(i))
    if (!st || st.isEmpty()) { free++; continue }
    let id = companionHubShort(st.id)
    c[id] = (c[id] || 0) + Number(st.count)
  }
  return { items: c, free: free }
}
// v0.133.0: these name one item, never a family (12-26 02:28 "take stone 32" came back with 32 end_stone)
let companionHubPlainRe = /^(stone|cobblestone|dirt|sand|gravel|clay|andesite|diorite|granite|deepslate|cobbled_deepslate|obsidian|netherrack|sandstone|glass|bricks?)$/
function companionHubItemHit(id, want) {
  want = String(want || '').toLowerCase().replace('minecraft:', '')
  if (companionHubPlainRe.test(want)) return id == want
  return id == want || id.endsWith('_' + want) || id.startsWith(want + '_')
}
// What a companion keeps when it empties its pockets: tools, weapons, armor, food, torches, a table and a furnace.
function companionHubKeep(st) {
  let id = companionHubShort(st.id)
  if (id=='society:magic_shears' || id=='society:milk_pail') return true
  if (/_(pickaxe|axe|shovel|hoe|sword)$|^(bow|crossbow|shield|trident|fishing_rod|flint_and_steel|shears|torch|bucket|water_bucket|crafting_table|furnace|arrow)$|_fishing_rod$/.test(id)) return true
  if (companionHubFoodValue[id] && !/^(beef|porkchop|mutton|chicken|rabbit|cod|salmon|potato)$/.test(id)) return true
  return Boolean(companionHubArmorItem && companionHubTry(() => st.getItem() instanceof companionHubArmorItem))
}
function companionHubSameItem(a, b) {
  if (String(a.id) != String(b.id)) return false
  let same = companionHubStackCls ? companionHubTry(() => Boolean(companionHubStackCls.isSameItemSameTags(a, b))) : null
  if (same !== null) return same
  return companionHubTry(() => {
    let left = a.getTag(), right = b.getTag()
    return left == null ? right == null : left.equals(right)
  }) === true
}
// Both halves get the merge pass before either opens a slot.
function companionHubChestPass(be, st, merge) {
  let n = companionHubTry(() => Number(be.getContainerSize())) || 0, moved = 0
  let limit = Math.min(Number(st.getMaxStackSize()), companionHubTry(() => Number(be.getMaxStackSize())) || 64)
  for (let i = 0; i < n && !st.isEmpty(); i++) {
    let cur = be.getItem(i)
    if (merge) {
      if (cur.isEmpty() || !companionHubSameItem(cur, st)) continue
      let room = Math.min(limit,Number(cur.getMaxStackSize())) - Number(cur.count)
      if (room <= 0) continue
      let k = Math.min(room, Number(st.count))
      cur.grow(k); st.shrink(k); moved += k
    } else if (cur.isEmpty()) {
      let k = Math.min(limit,Number(st.count))
      be.setItem(i, st.split(k)); moved += k
    }
  }
  if (moved) companionHubTry(() => be.setChanged())
  return moved
}
function companionHubIntoChest(be, st) {
  let n = companionHubChestPass(be,st,true)
  return st.isEmpty() ? n : n + companionHubChestPass(be,st,false)
}
function companionHubChestMate(level,x,y,z) {
  let b = level.getBlock(x,y,z)
  if (!/chest$/.test(String(b.id))) return null
  let type = String(b.properties.get('type')), facing = String(b.properties.get('facing'))
  let v = companionHubFaceVec[facing]
  if (!v || (type != 'left' && type != 'right')) return null
  let side = type == 'left' ? 1 : -1
  let nx = x - side*v[1], nz = z + side*v[0]
  if (!level.hasChunk(nx>>4,nz>>4)) return null
  let o = level.getBlock(nx,y,nz)
  if (String(o.id) != String(b.id) || String(o.properties.get('facing')) != facing ||
      String(o.properties.get('type')) != (type == 'left' ? 'right' : 'left')) return null
  return [nx,y,nz]
}
function companionHubChestMatches(level,c,p) {
  if (companionHubAtBox(c,p)) return true
  if (p[1]!=c.y || Math.abs(c.x-p[0])+Math.abs(c.z-p[2])!=1) return false
  let mate=companionHubTry(()=>companionHubChestMate(level,c.x,c.y,c.z))
  return !!mate && p[0]==mate[0] && p[2]==mate[2]
}
function companionHubChestGroups(level,list) {
  let at = {}, seen = {}, groups = []
  list.forEach(c => { at[[c.x,c.y,c.z].join(',')] = c })
  list.forEach(c => {
    let k = [c.x,c.y,c.z].join(',')
    if (seen[k]) return
    seen[k] = true
    let mate = companionHubTry(() => companionHubChestMate(level,c.x,c.y,c.z))
    let other = mate && mate.join(',')
    // v0.95.4: the half the chest screen shows on top (type right) first, so new stacks land beside the old ones
    if (other && at[other] && !seen[other]) { seen[other] = true; groups.push(companionHubChestTop(level,c) ? [c,at[other]] : [at[other],c]) }
    else groups.push([c])
  })
  return groups
}
${WAREHOUSE_RELAY}
let companionHubStores = []
function companionHubStoreEnd(server, j, ok, reason, moved) {
  let e = companionHubByName(server, j.name)
  if (e && j.walking) companionHubTry(() => e.controller.cancelUserTask())
  if (j.mine) {
    let stored=j.stored+Object.keys(moved||{}).reduce((s,k)=>s+moved[k],0)
    companionHubSunReturnReport(server,j.name,j.smelt,stored)
    return false
  }
  if (j.unstored || (!ok && j.routed)) companionHubTell(server,'§7[허브] '+j.name+' · '+(j.storeNone?j.storeReason:j.storeReason?j.storeReason+', 넣지 못한 물품은 가지고 있어요':'넣지 못한 물품은 가지고 있어요')+'§r')
  companionHubEvent({ kind: j.mode, name: j.name, ok: ok, items: moved || {}, want: j.items, reason: reason || '', x: j.chest ? j.chest.x : null, y: j.chest ? j.chest.y : null, z: j.chest ? j.chest.z : null, op: j.id, why: j.why || '', fromPack: j.fromPack || 0 })
  if (ok) companionHubTell(server, '§7[허브] ' + j.name + (j.mode == 'store' ? ' → 상자: ' : ' ← 상자: ') + companionHubList2(moved) + '§r')
  return false
}
function companionHubUseStock(j) {
  return companionHubCfg.preferStocked!==false && !j.nearPlayer && (!j.at || j.why=='full' || j.why=='auto')
}
// Choose the walk destination by compatible stock, before sign and distance scores.
function companionHubStockDestination(e,j,list) {
  let all=!j.items.length || j.items.some(it=>it[0]=='all' || it[0]=='everything')
  let wanted={}
  let add=st=>{
    if (!st || st.isEmpty()) return
    let id=companionHubShort(st.id)
    if (j.mine && (st.nbt || !j.left[id])) return
    if (all ? (companionHubKeep(st) || (j.keepIds && j.keepIds.indexOf(id)>=0)) : !j.items.some(it=>companionHubItemHit(id,it[0]))) return
    let variants=wanted[id] || (wanted[id]=[])
    if (!variants.some(v=>companionHubSameItem(v.st,st))) variants.push({st:st.copy(),n:0})
  }
  companionHubStacks(e).forEach(add)
  if (!all || j.pack) companionHubTry(()=>{
    let h=companionHubPackInv(e)
    if (h) for (let i=0;i<h.getSlots();i++) add(h.getStackInSlot(i))
  })
  let best=null, most=0
  let groups=companionHubChestGroups(e.level,list)
  let room=companionHubWarehouse(e.level,j,groups)
  j.routed=room.active
  j.room=room.active?room:null
  if (room.active) {
    if (!Object.keys(wanted).length) j.storeNone=true, j.storeReason=all?'도구와 식량 등 남겨 둘 물품 외에 보관할 게 없어요':'요청한 물품을 소지하고 있지 않아요'
    Object.keys(wanted).forEach(id=>wanted[id].forEach(v=>{
      let route=companionHubWarehouseRoutes(room,j,v.st,false)[0]
      if (!route) return
      v.cells=route.box.cells
      if (!best || v.cells[0].d<best.d) best=v.cells[0]
    }))
    if (j.origin) j.stockTargets=wanted
    return best
  }
  if (!companionHubUseStock(j)) return null
  groups.forEach(cells=>{
    if (cells.some(c=>companionHubOtherOwned(c,j.name,e.level) || (companionHubCfg.chestSigns!==false && (companionHubChestLab(e.level,c,j)||{}).keep))) return
    let ids={}
    cells.forEach(c=>Object.keys(companionHubChestCounts(c.be).items).forEach(id=>{ if (wanted[id]) ids[id]=true }))
    Object.keys(ids).forEach(id=>wanted[id].forEach(v=>{
      let n=companionHubStockCount(cells,v.st)
      if (n<=v.n || !cells.some(c=>companionHubChestRoom(c.be,v.st))) return
      v.n=n; v.cells=cells
      if (n>most) { most=n; best=cells[0] }
    }))
  })
  if (j.origin) j.stockTargets=wanted
  return best
}
// A hint is a remembered position, never permission to use a chest or load a chunk.
function companionHubHintChests(e,j) {
  let level=e.level, out=[], seen={}, o=j.origin || e
  if (!j.hints || j.hintDim!=companionHubDim(e)) return out
  let add = (x,y,z) => {
    let key=[x,y,z].join(','), d=Math.hypot(x+0.5-o.x,y+0.5-o.y,z+0.5-o.z)
    if (seen[key] || !(d<=97) || !level.hasChunk(x>>4,z>>4)) return false
    seen[key]=true
    let be=level.getBlock(x,y,z).entity
    if (!be || !companionHubIsChest(level,be)) return false
    out.push({be:be,x:x,y:y,z:z,d:d})
    return true
  }
  j.hints.forEach(p=>companionHubTry(()=>{
    let x=Number(p[0]),y=Number(p[1]),z=Number(p[2])
    if (!add(x,y,z)) return
    let mate=companionHubChestMate(level,x,y,z)
    if (mate) add(mate[0],mate[1],mate[2])
  }))
  return out
}
function companionHubPickChest(e, j, server) {
  let list = j.usingHints ? companionHubHintChests(e,j) : companionHubChests(e.level, e.x, e.y, e.z, 32)
  // v0.37: "I made a chest here, empty your pockets" - the chest by the player, not the nearest one to the companion
  // (11-28 21:18 Alex, 80 blocks off, put 56 clay into a village chest)
  if (j.nearPlayer && server && !j.at) {
    let p = companionHubOwner(server)
    if (p && companionHubDim(p) == companionHubDim(e)) {
      let byP = (companionHubTry(() => companionHubChests(p.level, p.x, p.y, p.z, 6)) || []).filter(c => companionHubChestCounts(c.be).free > 0)
      if (byP.length) { let c = byP[0]; let dx = c.x + 0.5 - e.x, dy = c.y + 0.5 - e.y, dz = c.z + 0.5 - e.z; c.d = Math.sqrt(dx * dx + dy * dy + dz * dz); return c }
    }
  }
  if (j.mode=='store' && !j.nearPlayer && (!j.at || j.why=='full' || j.why=='auto')) {
    j.origin={x:e.x,y:e.y,z:e.z,dim:companionHubDim(e)}
    let stocked=companionHubStockDestination(e,j,list)
    if (!stocked && j.routed && !j.storeNone && j.hints) {
      let extra=companionHubHintChests(e,j)
      if (extra.length) {
        j.usingHints=true
        return companionHubStockDestination(e,j,extra)
      }
    }
    if (stocked || j.routed) return stocked
  }
  if (j.at) list = list.filter(c => Math.abs(c.x - j.at[0]) <= 1 && Math.abs(c.y - j.at[1]) <= 1 && Math.abs(c.z - j.at[2]) <= 1).concat(list.filter(c => !(Math.abs(c.x - j.at[0]) <= 1 && Math.abs(c.y - j.at[1]) <= 1 && Math.abs(c.z - j.at[2]) <= 1)))
  if (j.at) list.sort((a,b)=>Number(b.x==j.at[0] && b.y==j.at[1] && b.z==j.at[2])-Number(a.x==j.at[0] && a.y==j.at[1] && a.z==j.at[2]))
  let best = null, bestScore = -1e9
  let me = String(j.name || '').toLowerCase(), owned = companionHubArr(companionHubCfg.ownChests)
  list.forEach((c, i) => {
    // v0.36.4: another companion's own chest is not used unless it was named
    let named = j.at && i == 0 && Math.abs(c.x - j.at[0]) <= 1 && Math.abs(c.z - j.at[2]) <= 1
    let own = owned.find(o => companionHubChestMatches(e.level,c,o))
    if (own && String(own[3]).toLowerCase() != me && (!named || j.mode=='take')) return
    if (j.mode=='take' && (companionHubChestLab(e.level,c,j)||{}).keep) return
    let info = companionHubChestCounts(c.be)
    let hits = 0
    if (j.mode == 'take') j.items.forEach(it => Object.keys(info.items).forEach(id => { if (companionHubItemHit(id, it[0])) hits += info.items[id] }))
    else {
      if (info.free == 0 && !Object.keys(info.items).length) return
      companionHubStacks(e).forEach(st => { if (st && !st.isEmpty() && info.items[companionHubShort(st.id)]) hits++ })
    }
    if (j.mode == 'take' && hits == 0) return
    if (j.mode == 'store' && info.free == 0 && hits == 0) return
    // v0.58.0: a chest whose sign is for these items counts a lot, one signed for something else is a poor pick
    let lb = 0
    if (j.mode == 'store' && companionHubCfg.chestSigns !== false) {
      let lab = companionHubChestLab(e.level, c, j)
      if (lab && !lab.keep) {
        let m = 0
        companionHubStacks(e).forEach(st => { if (st && !st.isEmpty() && companionHubLabelHit(lab, companionHubShort(st.id), st) > 0) m++ })
        lb = m ? m * 6 : lab.misc ? 0 : -15
      }
    }
    // the named chest first, then chests that already hold these items, then the nearest
    if (j.mode=='store' && !j.at && companionHubCfg.chestSigns!==false && (companionHubChestLab(e.level,c,j)||{}).keep) return
    let score = (j.at && i == 0 && Math.abs(c.x - j.at[0]) <= 1 && Math.abs(c.z - j.at[2]) <= 1 ? 1000 : 0) + Math.min(hits, 50) * 2 + lb - c.d
    if (score > bestScore) { bestScore = score; best = c }
  })
  if (!best && j.mode=='take' && j.hints && !j.usingHints) {
    j.usingHints=true
    j.origin={x:e.x,y:e.y,z:e.z,dim:companionHubDim(e)}
    return companionHubPickChest(e,j,server)
  }
  return best
}
function companionHubOtherOwned(c, name, level) {
  let o = companionHubArr(companionHubCfg.ownChests).find(o => companionHubChestMatches(level,c,o))
  return Boolean(o) && String(o[3]).toLowerCase() != String(name || '').toLowerCase()
}
function companionHubChestHas(be, id) {
  let n = companionHubTry(() => Number(be.getContainerSize())) || 0
  for (let i = 0; i < n; i++) { let cur = companionHubTry(() => be.getItem(i)); if (cur && !cur.isEmpty() && companionHubShort(cur.id) == id) return true }
  return false
}
// v0.58.0: room in a chest for this stack (an empty slot or a stack of it that is not full)
function companionHubChestRoom(be, st) {
  let n = companionHubTry(() => Number(be.getContainerSize())) || 0
  for (let i = 0; i < n; i++) {
    let cur = companionHubTry(() => be.getItem(i))
    if (!cur || cur.isEmpty()) return true
    if (companionHubSameItem(cur, st) && Number(cur.count) < Math.min(Number(cur.getMaxStackSize()),companionHubTry(()=>Number(be.getMaxStackSize())) || 64)) return true
  }
  return false
}
// Count even a single compatible item, including the other half of a double chest.
function companionHubStockCount(cells,part) {
  let n=0
  cells.forEach(c=>{
    let size=Number(c.be.getContainerSize())
    for (let i=0;i<size;i++) {
      let st=companionHubTry(()=>c.be.getItem(i))
      if (st && !st.isEmpty() && companionHubSameItem(st,part)) n+=Number(st.count)
    }
  })
  return n
}
// the upper half of a double chest on screen: vanilla puts the type=right block first
function companionHubChestTop(level,c) {
  return companionHubTry(()=>String(level.getBlock(c.x,c.y,c.z).properties.get('type')))!='left'
}
function companionHubChestFillNear(cells,part) {
  let slots=[], last=-1, moved=0
  cells.forEach(c=>{
    let n=companionHubTry(()=>Number(c.be.getContainerSize())) || 0
    for (let i=0;i<n;i++) {
      let cur=companionHubTry(()=>c.be.getItem(i))
      if (cur && !cur.isEmpty() && companionHubSameItem(cur,part)) last=slots.length
      slots.push({be:c.be,i:i})
    }
  })
  for (let k=0;k<slots.length && !part.isEmpty();k++) {
    let s=slots[(last+1+k)%slots.length], cur=s.be.getItem(s.i)
    if (!cur.isEmpty()) continue
    let limit=Math.min(Number(part.getMaxStackSize()),companionHubTry(()=>Number(s.be.getMaxStackSize())) || 64)
    let q=Math.min(limit,Number(part.count))
    s.be.setItem(s.i,part.split(q)); moved+=q
    companionHubTry(()=>s.be.setChanged())
  }
  return moved
}
function companionHubChestFill(choices,part,merge) {
  let n=0
  for (let i=0; i<choices.length && !part.isEmpty(); i++) {
    let cells = choices[i]
    if (!merge && cells.length>1) { n += companionHubChestFillNear(cells,part); continue }
    for (let k=0; k<cells.length && !part.isEmpty(); k++) n += companionHubChestPass(cells[k].be,part,merge)
  }
  return n
}
function companionHubStoreStack(e, j, part, id, groups) {
  if (!groups.length) return 0
  let room=j.room || companionHubWarehouse(e.level,j,groups)
  if (j.nearPlayer || (j.at && !j.why)) {
    if (groups[0].some(c=>(companionHubChestLab(e.level,c,j)||{}).keep)) return 0
    return companionHubWarehousePut([{box:{cells:groups[0]}}],part)
  }
  if (room.active) return companionHubWarehousePut(companionHubWarehouseRoutes(room,j,part,false),part,e,j)
  let signed = [], rank = 1e9, plain = [], misc = [], home = groups[0]
  let homeLabel = null, moved = 0, stocked=[]
  groups.forEach(cells => {
    let lab = companionHubCfg.chestSigns === false ? null : companionHubChestLab(e.level,cells[0],j)
    if (cells === home) homeLabel = lab
    if (lab && lab.keep) return
    if (companionHubUseStock(j)) {
      let n=companionHubStockCount(cells,part)
      if (n>0) stocked.push({cells:cells,n:n})
    }
    if (!lab) { plain.push(cells); return }
    if (lab.misc) misc.push(cells)
    let r = companionHubLabelHit(lab,id,part)
    if (r <= 0 || r > rank || !cells.some(c => companionHubChestRoom(c.be,part))) return
    if (r < rank) { rank = r; signed = [] }
    signed.push(cells)
  })
  let pass = (choices,merge) => { moved+=companionHubChestFill(choices,part,merge) }
  if ((j.nearPlayer || (j.at && !j.why)) && !(homeLabel && homeLabel.keep)) {
    pass([home],true)
    if (!part.isEmpty()) pass([home],false)
    if (part.isEmpty()) return moved
  }
  if (stocked.length) {
    let order=stocked.sort((a,b)=>b.n-a.n).map(o=>o.cells)
    for (let i=0;i<order.length && !part.isEmpty();i++) {
      pass([order[i]],true)
      if (!part.isEmpty()) pass([order[i]],false)
    }
    if (part.isEmpty()) return moved
  }
  let fill = choices => {
    pass(choices,true)
    if (part.isEmpty()) return
    let same = choices.filter(cells => cells.some(c => companionHubChestHas(c.be,id)))
    pass(same,false)
    if (!part.isEmpty()) pass(choices,false)
  }
  if (signed.length) fill(signed)
  if (part.isEmpty()) return moved
  if (homeLabel && !homeLabel.misc) {
    if (!signed.length) fill(misc.concat(plain))
  } else if (!j.at && !j.nearPlayer) {
    pass(plain,true)
    if (!part.isEmpty()) pass(plain.filter(cells => cells.some(c => companionHubChestHas(c.be,id))),false)
  }
  if (!part.isEmpty() && !(homeLabel && homeLabel.keep)) fill([home])
  if (!part.isEmpty() && !j.at && !j.nearPlayer) fill(misc.concat(plain))
  return moved
}
function companionHubStoreNow(e, j) {
  let moved = {}, be = j.chest.be
  // chests close by (other companions' own chests left out): the same item's chest, the chests signed for things
  let near = j.mode == 'store' ? (companionHubTry(() => companionHubChests(e.level, e.x, e.y, e.z, 10)) || []).filter(c => !companionHubOtherOwned(c, j.name, e.level) && c.be !== be) : []
  if (j.mode == 'store') {
    let groups = companionHubChestGroups(e.level,[j.chest].concat(near))
    let all = !j.items.length || j.items.some(it => it[0] == 'all' || it[0] == 'everything')
    let left = j.left || {}
    if (!j.left) j.items.forEach(it => { left[it[0]] = Number(it[1]) || 9999 })
    j.left=left
    // A mixed load can have established stacks in different aisles. Remain
    // within the original search area and defer distant items until we arrive.
    if (j.origin && (j.walkAt || j.moved)) {
      let o=j.origin
      j.labAt={}
      companionHubStockDestination(e,j,j.usingHints?companionHubHintChests(e,j):j.mine?companionHubSunShared(e,j,32,'delivery',o):companionHubChests(e.level,o.x,o.y,o.z,32))
    }
    let want = (st, id) => {
      if (j.mine && (st.nbt || !left[id] || ((companionHubCfg.jobItems||{})[j.name.toLowerCase()]||[]).indexOf(id)>=0)) return 0
      if (all && (companionHubKeep(st) || (j.keepIds && j.keepIds.indexOf(id) >= 0))) return 0
      let take = all ? Number(st.count) : 0
      if (j.mine) take=Math.min(Number(st.count),left[id])
      else if (!all) j.items.forEach(it => { if (!take && left[it[0]] > 0 && companionHubItemHit(id, it[0])) take = Math.min(Number(st.count), left[it[0]]) })
      let target=take && j.stockTargets && (j.stockTargets[id]||[]).find(v=>v.cells && companionHubSameItem(v.st,st))
      if (target && !target.cells.some(c=>Math.hypot(e.x-c.x-0.5,e.y-c.y-0.5,e.z-c.z-0.5)<=10)) {
        if (!j.nextChest) j.nextChest=target.cells[0]
        return 0
      }
      return take
    }
    let done = (id, n) => {
      if (n <= 0) return
      moved[id] = (moved[id] || 0) + n
      if (j.mine) left[id]-=n
      else if (!all) j.items.forEach(it => { if (companionHubItemHit(id, it[0])) left[it[0]] -= n })
    }
    companionHubStacks(e).forEach(st => {
      if (!st || st.isEmpty()) return
      let id = companionHubShort(st.id)
      let take = want(st, id)
      if (!take) return
      let part=st.copy()
      part.setCount(take)
      try { companionHubStoreStack(e,j,part,id,groups) }
      finally {
        let n=take-Number(part.count)
        if (n) { st.shrink(n); companionHubForgetHarvest(e,id); done(id,n) }
        if (!part.isEmpty() && !j.nextChest) j.unstored=true
      }
    })
    let h = companionHubTry(() => companionHubPackInv(e))
    if (h && (!all || j.pack)) {
      let ns = companionHubTry(() => Number(h.getSlots())) || 0
      for (let i = 0; i < ns; i++) {
        let st = companionHubTry(() => h.getStackInSlot(i))
        if (!st || st.isEmpty()) continue
        let id = companionHubShort(st.id)
        let take = want(st, id)
        if (!take) continue
        let part = companionHubTry(() => h.extractItem(i, take, false))
        if (!part || part.isEmpty()) continue
        let n=0
        try { n=companionHubStoreStack(e,j,part,id,groups) }
        finally {
          if (!part.isEmpty()) {
            if (!j.nextChest) j.unstored=true
            let back=companionHubTry(()=>h.insertItem(i,part,false))
            if (back && !back.isEmpty()) companionHubPut(e,[back])
          }
        }
        done(id, n)
        if (n > 0) { companionHubForgetHarvest(e,id); j.fromPack = (j.fromPack || 0) + n }
      }
    }
  } else {
    let n = companionHubTry(() => Number(be.getContainerSize())) || 0
    j.items.forEach(it => {
      let want = Number(it[1]) || 64
      for (let i = 0; i < n && want > 0; i++) {
        let cur = be.getItem(i)
        if (cur.isEmpty() || !companionHubItemHit(companionHubShort(cur.id), it[0])) continue
        let k = Math.min(want, Number(cur.count))
        let part = cur.split(k)
        let id = companionHubShort(part.id)
        companionHubForgetHarvest(e,id)
        companionHubPut(e, [part])
        moved[id] = (moved[id] || 0) + k
        want -= k
      }
    })
    companionHubTry(() => be.setChanged())
  }
  return moved
}
function companionHubStoreTick(server) {
  companionHubStores = companionHubStores.filter(j => {
    let e = companionHubByName(server, j.name)
    if (!e) return companionHubStoreEnd(server, j, false, 'not found',j.moved)
    if (j.mine && (!companionHubCfg.sunReturn || (!j.follower && (companionHubCfg.following||[]).indexOf(j.name.toLowerCase())>=0)))
      return companionHubStoreEnd(server,j,false,'stopped',j.moved)
    if (j.origin && j.origin.dim!=companionHubDim(e)) return companionHubStoreEnd(server,j,false,'dimension changed',j.moved)
    if (!j.chest) {
      j.chest = j.preset || companionHubPickChest(e, j, server)
      if (!j.chest) return companionHubStoreEnd(server, j, false, j.mode == 'take' ? 'no chest within 32 blocks holds ' + j.items.map(it => it[0]).join(', ') : j.storeReason || 'no chest with room within 32 blocks')
    }
    let dx = e.x - (j.chest.x + 0.5), dy = e.y - (j.chest.y + 0.5), dz = e.z - (j.chest.z + 0.5)
    let dist = Math.sqrt(dx * dx + dy * dy + dz * dz)
    // v0.36: a chest in a wall / up a step is often not reachable to 4.5 (11-28 16:41 Steve stood 5 blocks off for 90 s
    // and gave up): 5.5 always, up to 7 once the walk has stopped for a few seconds
    if (!j.startAt) j.startAt = Date.now()
    if (j.best === undefined || dist < j.best - 0.5) { j.best = dist; j.bestAt = Date.now() }
    let stuck = Date.now() - j.bestAt > 5000   // not getting any closer
    if (dist <= 5.5 || (dist <= 7 && (stuck || Date.now() - j.startAt > 30000))) {
      if (j.walking) { companionHubTry(() => e.controller.cancelUserTask()); j.walking = false }
      if (j.origin && (j.usingHints || j.walkAt || j.moved)) {
        let c=j.chest
        let live=companionHubChests(e.level,c.x+0.5,c.y+0.5,c.z+0.5,1).find(t=>t.x==c.x && t.y==c.y && t.z==c.z)
        if (!live || companionHubOtherOwned(live,j.name,e.level)) return companionHubStoreEnd(server,j,false,'chest unavailable',j.moved)
        j.chest=live
      }
      if (j.mode=='take') {
        j.labAt={}
        if (companionHubOtherOwned(j.chest,j.name,e.level) || (companionHubChestLab(e.level,j.chest,j)||{}).keep)
          return companionHubStoreEnd(server,j,false,'private chest')
      }
      let batch = companionHubTry(() => companionHubStoreNow(e, j)) || {}
      let moved=j.moved || {}
      Object.keys(batch).forEach(id=>{moved[id]=(moved[id]||0)+batch[id]})
      if (j.nextChest && Date.now()<j.until) {
        j.moved=moved; j.chest=j.nextChest; j.nextChest=null
        j.best=undefined; j.startAt=0; j.triedFeet={}; j.routeTo=null
        return true
      }
      let ok = Object.keys(moved).length > 0
      if (ok && j.mode == 'store' && j.at && j.items.length > 1 && j.items.some(it => Number(it[1]) > 0 && Object.keys(moved).filter(k => companionHubItemHit(k, it[0])).reduce((sum, k) => sum + moved[k], 0) < Number(it[1]))) {
        return companionHubStoreEnd(server, j, false, 'only part of the requested items was stored', moved)
      }
      return companionHubStoreEnd(server, j, ok, ok ? '' : (j.mode == 'take' ? 'the chest did not have it any more' : 'nothing to put away (tools, armor and food are kept)'), moved)
    }
    if (Date.now() > j.until) return companionHubStoreEnd(server, j, false, 'could not reach the chest (' + Math.round(dist) + ' blocks)',j.moved)
    let strayed = j.follower && companionHubFollowCls && companionHubTry(() => e.controller.getUserTaskChain().getCurrentTask() instanceof companionHubFollowCls) === true
    if (companionHubGoXZ && (!j.walking || ((strayed || companionHubBusy(e) === false) && Date.now() - (j.walkAt || 0) > 4000))) {
      j.walking = true; j.walkAt = Date.now()
      companionHubTry(() => companionHubApproach(e,j,j.chest.x,j.chest.y,j.chest.z))
    }
    return true
  })
}
// What the player has in the chests close by (sent with the state, so the companions know what is where).
function companionHubStorageNear(level, p) {
  return companionHubChests(level, p.x, p.y, p.z, 24).slice(0, 6).map(c => {
    let info = companionHubChestCounts(c.be)
    let top = Object.keys(info.items).sort((a, b) => info.items[b] - info.items[a]).slice(0, 10)
    let items = {}
    top.forEach(k => { items[k] = info.items[k] })
    return { x: c.x, y: c.y, z: c.z, items: items, free: info.free }
  })
}

// Machines (v0.27): Create's basin / depot / millstone, Mekanism and Thermal machines ... - anything whose block entity
// offers Forge's item handler. The companion walks there, the script puts the inputs in, waits for the result and takes
// it out. The player builds the machine and gives it what it needs besides items (rotation, power, heat, fluid).
let companionHubCaps = null
try { companionHubCaps = Java.loadClass('net.minecraftforge.common.capabilities.ForgeCapabilities') } catch (e) {}
let companionHubNotMachine = /^minecraft:|chest|barrel|drawer|crate|storage|shulker|backpack|vault|cabinet|locker|trash|hopper|pipe|conveyor|belt|funnel|tunnel|chute|tank|cable|duct|deployer|controller|interface|bin$/
function companionHubHandler(be) {
  if (!companionHubCaps) return null
  let cap = companionHubTry(() => companionHubCaps.ITEM_HANDLER)
  if (!cap) return null
  let h = companionHubTry(() => be.getCapability(cap).orElse(null))
  return h && (companionHubTry(() => Number(h.getSlots())) || 0) > 0 ? h : null
}
function companionHubMachines(level, x, y, z, range) {
  let out = [], seen = {}
  let cx = Math.floor(x) >> 4, cz = Math.floor(z) >> 4, k = Math.ceil(range / 16)
  for (let dx = -k; dx <= k; dx++) for (let dz = -k; dz <= k; dz++) {
    if (companionHubTry(()=>level.hasChunk(cx+dx,cz+dz))===false) continue
    let chunk = companionHubTry(() => level.getChunk(cx + dx, cz + dz))
    if (!chunk) continue
    companionHubTry(() => chunk.getBlockEntities().values().forEach(be => {
      let p = be.getBlockPos()
      let key = p.getX() + ',' + p.getY() + ',' + p.getZ()
      if (seen[key]) return
      seen[key] = 1
      let id = companionHubTry(() => String(level.getBlock(p).id)) || ''
      if (!id || (companionHubNotMachine.test(id) && !/shipping_bin/.test(id))) return   // v0.50.2: the shipping bin takes items like a machine
      let ddx = p.getX() + 0.5 - x, ddy = p.getY() + 0.5 - y, ddz = p.getZ() + 0.5 - z
      let d = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz)
      if (d > range) return
      let h = companionHubHandler(be)
      if (h) out.push({ be: be, h: h, id: id, x: p.getX(), y: p.getY(), z: p.getZ(), d: d })
    }))
  }
  out.sort((a, b) => a.d - b.d)
  return out
}
function companionHubHandlerCounts(h) {
  let c = {}
  let n = companionHubTry(() => Number(h.getSlots())) || 0
  for (let i = 0; i < n; i++) {
    let st = companionHubTry(() => h.getStackInSlot(i))
    if (!st || companionHubTry(() => st.isEmpty()) !== false) continue
    let id = companionHubShort(st.id)
    c[id] = (c[id] || 0) + Number(st.count)
  }
  return c
}
function companionHubMachinesNear(level, p) {
  return companionHubMachines(level, p.x, p.y, p.z, 16).slice(0, 6).map(m => ({ id: m.id, x: m.x, y: m.y, z: m.z, items: companionHubHandlerCounts(m.h) }))
}
let companionHubMachineJobs = []
function companionHubMachineEnd(server, j, ok, reason, put, got) {
  let e = companionHubByName(server, j.name)
  if (e && j.walking) companionHubTry(() => e.controller.cancelUserTask())
  companionHubEvent({ kind: 'machine', mode: j.mode, name: j.name, ok: ok, put: put || j.put || {}, got: got || j.got || {}, want: j.want || '', reason: reason || '', block: j.m ? j.m.id : '', x: j.m ? j.m.x : null, y: j.m ? j.m.y : null, z: j.m ? j.m.z : null, op: j.id })
  if (ok) companionHubTell(server, '§7[허브] ' + j.name + ' ' + (j.m ? j.m.id.split(':').pop() : '기계') + (Object.keys(j.put || {}).length ? ' ← ' + companionHubList2(j.put) : '') + (Object.keys(got || j.got || {}).length ? ' → ' + companionHubList2(got || j.got) : '') + '§r')
  return false
}
function companionHubPickMachine(e, j) {
  let list = companionHubMachines(e.level, e.x, e.y, e.z, 32)
  if (j.at) {
    let hit = list.find(m => Math.abs(m.x - j.at[0]) <= 1 && Math.abs(m.y - j.at[1]) <= 1 && Math.abs(m.z - j.at[2]) <= 1)
    if (hit) return hit
  }
  let mt = j.match || {}
  let ids = (mt.ids || []).map(String)
  let byId = list.find(m => ids.indexOf(m.id) >= 0)
  if (byId) return byId
  if (mt.ns && mt.stem) { let s = list.find(m => m.id.split(':')[0] == mt.ns && m.id.split(':')[1].indexOf(mt.stem) >= 0); if (s) return s }
  if (mt.contains) { let s = list.find(m => m.id.indexOf(String(mt.contains)) >= 0); return s || null }   // v0.50.2 (shipping bins)
  if (mt.ns) { let s = list.find(m => m.id.split(':')[0] == mt.ns); if (s) return s }
  if (j.mode == 'take' && j.want) { let s = list.find(m => Object.keys(companionHubHandlerCounts(m.h)).some(id => companionHubItemHit(id, j.want))); if (s) return s }
  return ids.length || mt.ns ? null : (list[0] || null)
}
function companionHubMachinePut(e, j) {
  let put = {}, h = j.m.h
  if (/shipping_bin$/.test(j.m.id) && !j.manualShip && !j.sunShip) return put
  let slots = companionHubTry(() => Number(h.getSlots())) || 0
  j.items.forEach(it => {
    let taken=[]
    if (j.sunShip) {
      // Recheck after walking. Never use fuzzy ids, tagged gifts or backpack contents here.
      if (!companionHubCfg.sunShip || !/shipping_bin$/.test(j.m.id) || companionHubPrice(it[0])<=0) return
      let n=Math.min(Number(it[1]),(companionHubCounts(e)[it[0]]||0)-2)
      taken=companionHubHarvestTake(e,j.harvestOp,it[0],n)
    } else taken=companionHubTake(e, it[0], Number(it[1]) || 1)
    taken.forEach(st => {
      let id = companionHubShort(st.id), before = Number(st.count)
      for (let i = 0; i < slots && !st.isEmpty(); i++) { let rest = companionHubTry(() => h.insertItem(i, st, false)); if (rest) st = rest }
      let n = before - Number(st.count)
      if (n > 0) put[id] = (put[id] || 0) + n
      if (!st.isEmpty()) companionHubPut(e, [st])   // the machine is full / does not take it: back into the pockets
    })
  })
  return put
}
function companionHubMachineTake(e, j, want, count) {
  let got = {}, h = j.m.h
  let slots = companionHubTry(() => Number(h.getSlots())) || 0
  let left = count || 9999
  for (let i = 0; i < slots && left > 0; i++) {
    let cur = companionHubTry(() => h.getStackInSlot(i))
    if (!cur || cur.isEmpty()) continue
    let id = companionHubShort(cur.id)
    if (want && !companionHubItemHit(id, want)) continue
    if (!want && j.put && j.put[id]) continue   // without a name: what came out, not the inputs that are still in
    let st = companionHubTry(() => h.extractItem(i, Math.min(left, Number(cur.count)), false))
    if (!st || st.isEmpty()) continue
    got[id] = (got[id] || 0) + Number(st.count)
    left -= Number(st.count)
    companionHubPut(e, [st])
  }
  return got
}
function companionHubMachineStart(server, op) {
  let e = companionHubByName(server, op.name)
  if (!e) { companionHubEvent({ kind: 'machine', mode: String(op.mode || 'run'), name: String(op.name), ok: false, reason: 'not found', op: Number(op.id) }); return }
  let name = companionHubName(e)
  companionHubMachineJobs = companionHubMachineJobs.filter(j => j.name.toLowerCase() != name.toLowerCase())
  let at = op.x !== undefined && op.x !== null && op.z !== undefined && op.z !== null ? [Math.floor(Number(op.x)), Math.floor(Number(op.y)), Math.floor(Number(op.z))] : null
  let items = (op.items || []).map(it => [String(it[0]).toLowerCase().replace('minecraft:', ''), Number(it[1]) || 1])
  let wait = Math.max(10, Math.min(300, Number(op.wait) || 90))
  companionHubMachineJobs.push({ sunShip:op.sunShip===true, harvestOp:Number(op.harvestOp), manualShip:op.manualShip===true, id: Number(op.id), name: name, mode: String(op.mode || 'run'), items: items, want: String(op.want || '').toLowerCase().replace('minecraft:', ''), n: Math.max(1, Number(op.n) || 1), match: op.match || {}, at: at, wait: wait, until: Date.now() + 90000, walking: false, put: null, got: {} })
}
function companionHubMachineTick(server) {
  companionHubMachineJobs = companionHubMachineJobs.filter(j => {
    let e = companionHubByName(server, j.name)
    if (!e) return companionHubMachineEnd(server, j, false, 'not found')
    if (!j.m) {
      j.m = companionHubPickMachine(e, j)
      if (!j.m) return companionHubMachineEnd(server, j, false, 'no fitting machine within 32 blocks' + (j.match && j.match.ids && j.match.ids.length ? ' (looked for ' + j.match.ids.join(' / ') + ')' : ''))
    }
    let dx = e.x - (j.m.x + 0.5), dy = e.y - (j.m.y + 0.5), dz = e.z - (j.m.z + 0.5)
    let dist = Math.sqrt(dx * dx + dy * dy + dz * dz)
    if (dist > 4.5) {
      if (Date.now() > j.until) return companionHubMachineEnd(server, j, false, 'could not reach the machine (' + Math.round(dist) + ' blocks)')
      if (companionHubGoXZ && (!j.walking || (companionHubBusy(e) === false && Date.now() - (j.walkAt || 0) > 4000))) {
        j.walking = true; j.walkAt = Date.now()
        companionHubTry(() => companionHubApproach(e,j,j.m.x,j.m.y,j.m.z))
      }
      return true
    }
    if (j.walking) { companionHubTry(() => e.controller.cancelUserTask()); j.walking = false }
    if (j.mode == 'take') {
      let got = companionHubTry(() => companionHubMachineTake(e, j, j.want, j.want ? j.n : 0)) || {}
      let ok = Object.keys(got).length > 0
      return companionHubMachineEnd(server, j, ok, ok ? '' : (j.want ? 'the machine has no ' + j.want : 'nothing to take out'), {}, got)
    }
    if (!j.put) {
      j.put = companionHubTry(() => companionHubMachinePut(e, j)) || {}
      if (!Object.keys(j.put).length) return companionHubMachineEnd(server, j, false, 'nothing went in (not carried, or the machine does not take ' + j.items.map(it => it[0]).join(', ') + ')', {}, {})
      if (j.mode == 'put') return companionHubMachineEnd(server, j, true, '', j.put, {})
      j.waitUntil = Date.now() + j.wait * 1000
    }
    // run: wait for the result, take it as it comes
    let got = companionHubTry(() => companionHubMachineTake(e, j, j.want, j.n - (Object.keys(j.got).reduce((a, k) => a + j.got[k], 0)))) || {}
    Object.keys(got).forEach(k => { j.got[k] = (j.got[k] || 0) + got[k] })
    let total = Object.keys(j.got).reduce((a, k) => a + j.got[k], 0)
    if (total >= j.n) return companionHubMachineEnd(server, j, true, '', j.put, j.got)
    if (Date.now() > j.waitUntil) return companionHubMachineEnd(server, j, total > 0, total > 0 ? 'only ' + total + ' of ' + j.n + ' came out in ' + j.wait + ' s' : 'nothing came out in ' + j.wait + ' s (is it powered / turning / heated, does it need a fluid?)', j.put, j.got)
    return true
  })
}

// Levelling ground (v0.23): "flatten this hill" used to be "mine dirt 32" (a pit). The script removes the natural
// blocks above a level, top down, around a centre, putting what drops into the companion's pockets. Never breaks
// what someone placed, never ores, logs or leaves (trees stay), never inside a protected place.
let companionHubFlats = []
let companionHubNatural = /^(grass_block|dirt|coarse_dirt|rooted_dirt|podzol|mycelium|dirt_path|mud|clay|sand|red_sand|gravel|stone|granite|diorite|andesite|tuff|calcite|deepslate|cobblestone|mossy_cobblestone|sandstone|red_sandstone|terracotta|[a-z_]+_terracotta|snow|snow_block|powder_snow|ice|packed_ice|moss_block|moss_carpet|short_grass|grass|tall_grass|fern|large_fern|dead_bush|dandelion|poppy|blue_orchid|allium|azure_bluet|[a-z]+_tulip|oxeye_daisy|cornflower|lily_of_the_valley|sunflower|lilac|rose_bush|peony|sweet_berry_bush|brown_mushroom|red_mushroom|pointed_dripstone|dripstone_block|smooth_basalt)$/
let companionHubDropOf = { grass_block: 'dirt', podzol: 'dirt', mycelium: 'dirt', dirt_path: 'dirt', stone: 'cobblestone', deepslate: 'cobbled_deepslate', clay: 'clay_ball', snow: '', powder_snow: '', ice: '', short_grass: '', grass: '', tall_grass: '', fern: '', large_fern: '', dead_bush: '', moss_carpet: '', sweet_berry_bush: '' }
function companionHubFlatStart(server, op) {
  let e = companionHubByName(server, op.name)
  if (!e) { companionHubEvent({ kind: 'flatten', name: String(op.name), ok: false, removed: 0, reason: 'not found', op: Number(op.id) }); return }
  let name = companionHubName(e)
  companionHubFlats = companionHubFlats.filter(j => j.name.toLowerCase() != name.toLowerCase())
  companionHubTry(() => e.controller.cancelUserTask())
  let r = Math.max(1, Math.min(8, Math.floor(Number(op.r) || 5))), h = Math.max(1, Math.min(10, Math.floor(Number(op.h) || 6)))
  let cx = Number.isFinite(Number(op.x)) && op.x !== null ? Math.floor(Number(op.x)) : Math.floor(e.x)
  let cz = Number.isFinite(Number(op.z)) && op.z !== null ? Math.floor(Number(op.z)) : Math.floor(e.z)
  let gy = Number.isFinite(Number(op.y)) && op.y !== null ? Math.floor(Number(op.y)) : Math.floor(e.y + 0.2)
  let cells = []
  for (let y = gy + h - 1; y >= gy; y--) for (let d = 0; d <= r; d++) for (let x = cx - d; x <= cx + d; x++) for (let z = cz - d; z <= cz + d; z++) {
    if (Math.max(Math.abs(x - cx), Math.abs(z - cz)) == d) cells.push([x, y, z])
  }
  companionHubFlats.push({ id: Number(op.id), name: name, cx: cx, cz: cz, gy: gy, r: r, h: h, cells: cells, i: 0, removed: 0, skipped: 0, got: {}, walking: false, progressAt: Date.now() })
  companionHubEvent({ kind: 'flatten', state: 'start', name: name, x: cx, y: gy, z: cz, r: r, op: Number(op.id) })
}
function companionHubFlatEnd(server, j, state, reason) {
  companionHubBaseHandEnd[String(j.name).toLowerCase()] = Date.now()   // v0.35.1: the base guard lets its work stand
  let e = companionHubByName(server, j.name)
  if (e && j.walking) companionHubTry(() => e.controller.cancelUserTask())
  companionHubEvent({ kind: 'flatten', state: state, name: j.name, ok: state == 'done', removed: j.removed, skipped: j.skipped, got: j.got, x: j.cx, y: j.gy, z: j.cz, r: j.r, reason: reason || '', op: j.id })
  companionHubTell(server, '§7[허브] ' + j.name + ': 땅 고르기 ' + (state == 'done' ? '끝 (' + j.removed + '블록)' : '중단 (' + (reason || state) + ')') + '§r')
  return false
}
function companionHubFlatTick(server) {
  let perStep = Math.max(1, Math.min(6, Math.round(Number(companionHubCfg.buildSpeed || 2))))
  companionHubFlats = companionHubFlats.filter(j => {
    let e = companionHubByName(server, j.name)
    if (!e) return companionHubFlatEnd(server, j, 'failed', 'companion not found')
    let level = e.level, dim = companionHubDim(e)
    if (Date.now() - j.progressAt > 300000) return companionHubFlatEnd(server, j, 'stalled', 'no progress for 5 minutes')
    let done = 0
    while (done < perStep && j.i < j.cells.length) {
      let c = j.cells[j.i]
      let b = level.getBlock(c[0], c[1], c[2])
      let id = companionHubShort(b.id)
      if (id == 'air' || id == 'cave_air' || !companionHubNatural.test(id) || companionHubProtected(dim, c[0], c[1], c[2])) { if (id != 'air' && id != 'cave_air') j.skipped++; j.i++; continue }
      let dx = e.x - (c[0] + 0.5), dy = e.y - (c[1] + 0.5), dz = e.z - (c[2] + 0.5)
      if (Math.sqrt(dx * dx + dy * dy + dz * dz) > 6) {
        if (!j.walking || (companionHubBusy(e) === false && Date.now() - (j.walkAt || 0) > 4000)) {
          if (j.walking && j.walkCell == j.i && Date.now() - (j.walkFrom || 0) > 20000) { j.skipped++; j.i++; j.walking = false; continue }
          if (j.walkCell != j.i) { j.walkCell = j.i; j.walkFrom = Date.now() }
          j.walking = true; j.walkAt = Date.now()
          if (companionHubGoXZ) companionHubTry(() => e.controller.runUserTask(new companionHubGoXZ(c[0], c[2])))
        }
        return true
      }
      if (companionHubHarvestBlock(e, b, id, j.got)) j.removed++
      else j.skipped++
      j.i++; done++; j.progressAt = Date.now()
    }
    if (j.i >= j.cells.length) return companionHubFlatEnd(server, j, 'done', '')
    return true
  })
}

// Mining down side by side (v0.24): "let's go down together". The companion digs its own 1-wide staircase in the
// same direction as the player. Lanes may touch or have a wall between them. Its own blocks go into its pockets
// (stone -> cobblestone, ores -> what they drop with its pickaxe). Liquids next to the steps are sealed with a
// block from its pockets; built / protected blocks, a cave below with nothing to fill it, or no pickaxe stop it.
let companionHubStairs = []
let companionHubOreDrop = { coal_ore: ['coal', 0], iron_ore: ['raw_iron', 1], copper_ore: ['raw_copper', 1], gold_ore: ['raw_gold', 2], redstone_ore: ['redstone', 2], lapis_ore: ['lapis_lazuli', 1], diamond_ore: ['diamond', 2], emerald_ore: ['emerald', 2] }
let companionHubSoft = /^(air|cave_air|short_grass|grass|tall_grass|fern|large_fern|dead_bush|glow_lichen|vine|moss_carpet|snow|dandelion|poppy|brown_mushroom|red_mushroom|hanging_roots|small_dripleaf|cave_vines|cave_vines_plant|torch|wall_torch)$/
let companionHubDiggable = /^(stone|deepslate|cobblestone|cobbled_deepslate|mossy_cobblestone|granite|diorite|andesite|tuff|calcite|dripstone_block|pointed_dripstone|smooth_basalt|basalt|blackstone|netherrack|dirt|grass_block|coarse_dirt|rooted_dirt|podzol|mycelium|mud|clay|gravel|sand|red_sand|sandstone|red_sandstone|terracotta|[a-z_]+_terracotta|moss_block|amethyst_block|infested_stone|infested_deepslate|obsidian|(deepslate_)?[a-z]+_ore)$/
let companionHubNeedsPick = /stone|deepslate|granite|diorite|andesite|tuff|calcite|dripstone|basalt|blackstone|netherrack|terracotta|amethyst|obsidian|_ore$/
let companionHubFillers = ['cobblestone', 'cobbled_deepslate', 'dirt', 'stone', 'andesite', 'diorite', 'granite', 'tuff', 'netherrack', 'deepslate']
function companionHubTool(e, kind, need) {
  let best = { tier:-1, speed:1, stack:null, slot:-1 }
  let inv = companionHubTry(() => e.getLivingInventory())
  if (!inv) return best
  let held = companionHubTry(() => inv.getMainHandStack()) || companionHubTry(() => e.mainHandItem)
  function consider(st, slot) {
    if (!st || st.isEmpty()) return
    let id = companionHubShort(st.id)
    if (!id.endsWith('_' + kind)) return
    let tier = /^(wooden|golden)_/.test(id) ? 0 : /^stone_/.test(id) ? 1 : /^iron_/.test(id) ? 2 : /^(diamond|netherite)_/.test(id) ? 3 : companionHubTry(() => Number(st.getItem().getTier().getLevel()))
    if (tier == null || isNaN(tier)) tier = 0
    let speed = companionHubTry(() => Number(st.getItem().getTier().getSpeed())) || companionHubToolSpeed(id,kind)
    let eff = companionHubEnchantLevel(st, 'BLOCK_EFFICIENCY')
    if (eff > 0) speed += 1 + eff * eff
    // Honour a deliberately equipped Silk Touch or Fortune tool if it can harvest the block.
    if (tier > best.tier || (tier == best.tier && speed > best.speed)) best = { tier:tier, speed:speed, stack:st, slot:slot, held:slot == -2 }
  }
  consider(held,-2)
  if (best.held && best.tier >= need) return best
  for (let i=0; i<inv.main.size(); i++) consider(companionHubTry(() => inv.main.get(i)),i)
  return best
}
function companionHubMiningPick(e, need) { return companionHubTool(e, 'pickaxe', need || 0) }
function companionHubSelectTool(e, tool) {
  if (!tool.stack || tool.slot < 0) return
  let inv = e.getLivingInventory()
  if (tool.slot < 9) companionHubTry(() => { inv.selectedSlot = tool.slot })
  else companionHubTry(() => inv.swapSlotWithHotbar(tool.slot))
}
function companionHubWearTool(e, st, n) {
  if (!st || st.isEmpty() || n <= 0 || companionHubTry(() => st.isDamageableItem()) === false) return
  // Vanilla/Forge handles Unbreaking and the item's own wear hooks once.
  if (companionHubTry(() => { st.hurtAndBreak(n, e, a => {}); return true }) === true) return
  let max = companionHubTry(() => Number(st.getMaxDamage())) || 0
  if (!max) return
  let unb = companionHubEnchantLevel(st, 'UNBREAKING'), dmg = Number(st.getDamageValue())
  for (let i=0; i<n; i++) if (!unb || Math.random() < 1/(1+unb)) dmg++
  if (dmg >= max) st.shrink(1)
  else st.setDamageValue(dmg)
}
// Ask the game's loot table while the original state still exists. An empty
// loot roll is valid. Only a missing API uses the compatibility drops.
function companionHubLootRoll(e, b, tool) {
  return companionHubTry(() => {
    let pos = companionHubBlockPosCls2 ? new companionHubBlockPosCls2(b.x,b.y,b.z) : b.pos
    let out = [], list = companionHubBlockCls.getDrops(b.blockState, e.level, pos, b.entity || null, e, tool || companionHubEmpty)
    let it = list.iterator()
    while (it.hasNext()) { let s = it.next(); if (s && !s.isEmpty()) out.push(s) }
    return out
  })
}
function companionHubHarvestBlock(e, b, id, got, pick, marker) {
  let base = id.replace(/^deepslate_/, ''), ore = companionHubOreDrop[base]
  let need = ore ? ore[1] : companionHubHardPick.test(id) ? 3 : 0
  let kind = companionHubToolFor(id)
  let tool = kind == 'pickaxe' && pick && pick.stack && !pick.stack.isEmpty() && pick.tier >= need ? pick : companionHubTool(e,kind,need)
  if ((ore || need || (pick && companionHubNeedsPick.test(id))) && tool.tier < need) return false
  let st = tool.stack
  if (st && companionHubTry(() => b.blockState.requiresCorrectToolForDrops() && !st.isCorrectToolForDrops(b.blockState)) === true) return false
  let silk = companionHubEnchantLevel(st,'SILK_TOUCH') > 0
  let drops = companionHubLootRoll(e,b,st)
  if (drops==null && companionHubDim(e)==companionHubCavern && id.indexOf(':')>=0) return false
  if (drops == null) {
    let d = companionHubDropFor(e,id)
    if (silk && (ore || /^(stone|deepslate|grass_block|podzol|mycelium|clay|gravel|glass|glass_pane|ice|nether_quartz_ore|nether_gold_ore)$|_leaves$/.test(id))) d = [id,1]
    if (!silk && ore) {
      let fortune = companionHubEnchantLevel(st,'BLOCK_FORTUNE')
      if (fortune > 0) d[1] = base == 'redstone_ore' ? 4 + Math.floor(Math.random()*(fortune+2)) : d[1] * Math.max(1,Math.floor(Math.random()*(fortune+2)))
    }
    let item = d[0] && !/^infested_/.test(id) && companionHubItemOk(companionHubFullId(d[0]),d[1])
    drops = item ? [item] : []
  }
  let xp = !silk && /_ore$/.test(id) ? companionHubTry(() => Number(b.blockState.getExpDrop(e.level, e.getRandom(), b.pos, companionHubEnchantLevel(st,'BLOCK_FORTUNE'), 0))) : 0
  if (xp == null || isNaN(xp)) xp = ({coal_ore:1,diamond_ore:5,emerald_ore:5,lapis_ore:3,redstone_ore:3,nether_quartz_ore:3,nether_gold_ore:1})[base] || 0
  let x = b.x, y = b.y, z = b.z
  if (companionHubTry(() => {
    if (marker) b.set('society:cavern_air',marker)
    else b.set('minecraft:air')
    return String(e.level.getBlock(x,y,z).id)==(marker?'society:cavern_air':'minecraft:air')
  }) !== true) return false
  if (st) companionHubTry(() => companionHubWearTool(e,st,1))
  let key = companionHubName(e).toLowerCase()
  drops.forEach(s => {
    let k = companionHubShort(s.id), n = Number(s.count)
    if (companionHubOreXp[k] && companionHubXpLast[key]) companionHubXpLast[key][k] = (companionHubXpLast[key][k] || 0) + n
    companionHubPut(e,[s])
    if (got) got[k] = (got[k] || 0) + n
  })
  if (xp > 0) companionHubTry(() => companionHubXpAdd(e.server,e,xp,'mining'))
  return true
}
function companionHubPickTier(e) { return companionHubMiningPick(e, 99).tier }
// Mining is tick-driven: work on one specific block, then walk on the cleared
// floor. Use Entity.move so collisions and falling are resolved by the game.
let companionHubMineMover = companionHubTry(() => Java.loadClass('net.minecraft.world.entity.MoverType').SELF)
let companionHubMineVec = companionHubTry(() => Java.loadClass('net.minecraft.world.phys.Vec3'))
function companionHubMineFace(e,j) {
  companionHubTurn(e, Math.atan2(-j.dx,j.dz)*180/companionHubPi, j.mode=='tunnel'?0:24, 35)
}
function companionHubMineWalk(j,x,y,z) {
  j.walk={x:x+0.5,y:y,z:z+0.5,age:0,fall:0}
}
function companionHubMineStride(e,j,w) {
  let dx=w.x-e.x, dz=w.z-e.z, dy=w.y-e.y, d=Math.sqrt(dx*dx+dz*dz)
  if (d<0.001 && Math.abs(dy)<0.015) {
    if (w.path) companionHubTry(()=>e.controller.cancelUserTask())
    companionHubMineFace(e,j)
    return true
  }
  w.age++
  if (d>0.05) companionHubTurn(e,Math.atan2(-dx,dz)*180/companionHubPi,dy< -0.3?24:6,38)
  else companionHubMineFace(e,j)
  let step=Math.min(0.205,d), vx=d>0.001?step*dx/d:0, vz=d>0.001?step*dz/d:0
  let x=Math.floor(e.x+vx), y=Math.floor(e.y+0.05), z=Math.floor(e.z+vz)
  let level=e.level
  if (companionHubTry(()=>level.hasChunk(x>>4,z>>4))!==true) return false
  let safe=companionHubHopOk(level,x,y,z,true)
  if (!safe || dy>0.55 || (d>3 && companionHubMineMover) || w.age%60==0) {
    // A detour around a wall, never a jump to the destination.
    if (companionHubGoXZ && (!w.path || w.age%60==0)) companionHubTry(()=>{
      let t=new companionHubGoXZ(Math.floor(w.x),Math.floor(w.z))
      companionHubSoftWalk(e,t); e.controller.runUserTask(t); w.path=true
    })
    return false
  }
  if (w.path) { companionHubTry(()=>e.controller.cancelUserTask()); w.path=false }
  // The back of the bounding box must clear the old tread before descending.
  let fall=dy< -0.01 && d-step<0.2 && companionHubFree(level,Math.floor(w.x),Math.floor(w.y)-1,Math.floor(w.z))=='solid'
  w.fall=fall?Math.min(0.38,w.fall+0.08):0
  let vy=fall?Math.max(dy,-w.fall):0
  if (companionHubMineMover && companionHubMineVec && companionHubTry(()=>{
    e.move(companionHubMineMover,new companionHubMineVec(vx,vy,vz))
    return true
  })===true) return false
  // Compatibility with mapped bodies without Entity.move. Same bounded stride.
  if (Math.abs(vx)+Math.abs(vz)+Math.abs(vy)>0) e.setPosition(e.x+vx,e.y+vy,e.z+vz)
  return false
}
function companionHubMineClear(j) {
  let h=j.hit
  if (!h) return
  if (h.stage>=0) companionHubTry(()=>h.level.destroyBlockProgress(h.entityId,h.pos,-1))
  if (h.driver) h.driver.waiting=false
  j.hit=null
}
function companionHubMineBegin(level,e,j,x,y,z,id,vein) {
  let kind=companionHubToolFor(id), tool=kind=='pickaxe'?j.pick:companionHubTool(e,kind,0)
  companionHubSelectTool(e,tool)
  let ms=companionHubDigMs(level,x,y,z,id,tool,kind)
  let ticks=Math.max(4,Math.ceil(ms/50*2/Math.max(1,Number(companionHubCfg.buildSpeed)||2)))
  j.hit={level:level,entityId:Number(companionHubTry(()=>e.getId())),pos:new companionHubBlockPos(x,y,z),
    x:x,y:y,z:z,id:id,ticks:ticks,t:0,stage:-1,tool:tool,driver:vein && vein.driver,fill:vein && vein.fill}
  return 'working'
}
function companionHubMineHit(server,e,j,p) {
  let h=j.hit, level=e.level, b=level.getBlock(h.x,h.y,h.z)
  let cancel=companionHubShort(b.id)!=h.id || companionHubProtected(j.dim,h.x,h.y,h.z) ||
    (h.driver && (h.driver.ended || h.driver.awayAt)) || (h.tool.stack && h.tool.stack.isEmpty())
  if (cancel) { companionHubMineClear(j); return true }
  let a=companionHubFaceAngles(e,h.x+0.5,h.y+0.5,h.z+0.5)
  companionHubTurn(e,a[0],a[1],42)
  let yaw=companionHubTry(()=>Number(e.getYRot()))
  if (yaw!=null && Math.abs(companionHubWrap(a[0]-yaw))>40 && (h.turns=(h.turns||0)+1)<6) return true
  if (companionHubCfg.blockFx!==false) {
    if (h.t%5==0) {
      if (!companionHubHandEnum) companionHubHandEnum=companionHubTry(()=>Java.loadClass('net.minecraft.world.InteractionHand'))
      if (companionHubHandEnum) companionHubTry(()=>e.swing(companionHubHandEnum.MAIN_HAND,true))
    }
    let stage=Math.min(9,Math.floor(9*h.t/Math.max(1,h.ticks-1)))
    if (stage!=h.stage) {
      h.stage=stage
      companionHubTry(()=>level.destroyBlockProgress(h.entityId,h.pos,stage))
    }
  }
  if (++h.t<h.ticks) return true
  companionHubMineClear(j)
  // Re-check the target at impact. A player may have placed a block or
  // uncovered water since the arm started moving.
  if (Math.floor(p.x)==h.x && Math.floor(p.z)==h.z && Math.floor(p.y)==h.y+1) return true
  if ((j.team || h.driver) && companionHubFaces.some(d=>/^(water|lava)$/.test(companionHubShort(level.getBlock(h.x+d[0],h.y+d[1],h.z+d[2]).id)))) {
    if (h.driver) return true
    return companionHubStairsEnd(server,j,'failed','물이나 용암 앞이에요')
  }
  if (j.mode=='cavern') {
    if (!companionHubCaveAllowed(e,p,h)) return true
    let marker=companionHubTry(()=>companionHubCaveRegen(level,b))
    if (!marker) { j.retry=companionHubTicks+100; return true }
    let one={}
    if (companionHubHarvestBlock(e,b,h.id,one,h.tool,marker)) {
      j.dug++
      Object.keys(one).forEach(k=>{j.got[k]=(j.got[k]||0)+one[k]})
      companionHubTry(()=>companionHubCaveGot(server,e,one))
    }
    return true
  }
  if (h.fill && !companionHubFiller(e)) return true
  let work=h.driver ? {pick:j.pick,got:j.got,dug:0,vein:h.driver.vein}:j
  let r=companionHubDigCell(level,e,work,h.x,h.y,h.z,j.dim,null,true)
  if (r) return h.driver?true:companionHubStairsEnd(server,j,'failed',r)
  if (h.driver) {
    j.dug+=work.dug; j.ores++
    if (h.fill) companionHubFill(level,e,h.x,h.y,h.z)
  }
  return true
}
function companionHubFiller(e) {
  let c = companionHubCounts(e)
  for (let i = 0; i < companionHubFillers.length; i++) if (c[companionHubFillers[i]] > 0) return companionHubFillers[i]
  return null
}
function companionHubFill(level, e, x, y, z) {
  if (companionHubProtected(companionHubDim(e), x, y, z)) return false
  let f = companionHubFiller(e)
  if (!f || !companionHubTake(e, f, 1).length) return false
  if (companionHubTry(() => { level.getBlock(x, y, z).set('minecraft:' + f); return String(level.getBlock(x, y, z).id) == 'minecraft:' + f }) === true) return true
  companionHubPut(e, [Item.of('minecraft:' + f, 1)])
  return false
}
// Dig one cell out for the staircase: '' = done, else why it cannot be dug.
function companionHubDigCell(level, e, j, x, y, z, dim, vein, impact) {
  let b = level.getBlock(x, y, z)
  let id = companionHubShort(b.id)
  if (id == 'air' || id == 'cave_air') return ''
  if (companionHubProtected(dim, x, y, z)) return 'a protected place is in the way'
  let store = companionHubPlacedCls ? companionHubTry(() => companionHubPlacedCls.get()) : null
  if (store && companionHubPosCls && companionHubTry(() => store.contains(dim, new companionHubPosCls(x, y, z))) === true) return 'something someone built is in the way (' + id + ')'
  if (companionHubSoft.test(id)) { if (id != 'air' && id != 'cave_air') companionHubTry(() => b.set('minecraft:air')); return '' }
  if (id == 'water' || id == 'lava') {
    // a liquid in the way: a block is put in and taken out again (what a player does), which uses up one block
    let f = companionHubFiller(e)
    if (!f || !companionHubTake(e, f, 1).length) return id + ' ahead and nothing to block it with'
    companionHubTry(() => b.set('minecraft:air'))
    return ''
  }
  if (!companionHubDiggable.test(id)) return 'something in the way (' + id + ')'
  let base = id.replace(/^deepslate_/, '')
  let need = id == 'obsidian' ? 3 : companionHubOreDrop[base] ? companionHubOreDrop[base][1] : 0
  if (j.pick.tier < need || (j.pick.stack && j.pick.stack.isEmpty())) j.pick = companionHubMiningPick(e,need)
  let tier = j.pick.tier
  if (companionHubNeedsPick.test(id) && tier < 0) return 'no pickaxe'
  if (need > 0 && tier < need) return 'better pickaxe needed for ' + id
  if (!impact) return companionHubMineBegin(level,e,j,x,y,z,id,vein)
  if (companionHubCfg.blockFx!==false) companionHubTry(()=>companionHubBreakFx(e,level,x,y,z,b,false))
  if (!companionHubHarvestBlock(e,b,id,j.got,j.pick)) return 'could not dig ' + id
  if (companionHubOreDrop[base]) companionHubVeinNeighbors(j, level, x, y, z, base)
  j.dug++
  return ''
}
// One queue per step. Only follow connected ore of the same type (including its
// deepslate variant). Never scan through stone for disconnected deposits.
let companionHubFaces = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]]
function companionHubVeinAdd(j, level, x, y, z, base) {
  let v = j.vein, k = x + ',' + y + ',' + z
  if (v.queue.length >= 64 || v.seen[k] || Math.abs(x-v.x) > 6 || Math.abs(y-v.y) > 6 || Math.abs(z-v.z) > 6) return
  if (companionHubTry(() => level.hasChunk(x >> 4,z >> 4)) !== true) return
  let ore = companionHubShort(level.getBlock(x,y,z).id).replace(/^deepslate_/, '')
  if (!companionHubOreDrop[ore] || (base && ore != base)) return
  v.seen[k] = true
  v.queue.push({ x:x, y:y, z:z, ore:ore })
}
function companionHubVeinNeighbors(j, level, x, y, z, base) {
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
    if (a || b || c) companionHubVeinAdd(j, level, x+a, y+b, z+c, base)
  }
}
function companionHubVeinScan(j, level) {
  let v = j.vein, h = j.mode == 'tunnel' ? 2 : 3
  for (let k = 0; k < h; k++) companionHubFaces.forEach(d => companionHubVeinAdd(j, level, v.x+d[0], v.y+k+d[1], v.z+d[2], ''))
}
function companionHubVeinTick(j, level, e, p, dim) {
  let v = j.vein
  while (v.index < v.queue.length) {
    let q = v.queue[v.index++], x = q.x, y = q.y, z = q.z
    if (companionHubProtected(dim,x,y,z) || companionHubTry(() => level.hasChunk(x >> 4,z >> 4)) !== true) continue
    if (companionHubShort(level.getBlock(x,y,z).id).replace(/^deepslate_/, '') != q.ore) continue
    // Do not open fluid pockets, drop gravel or leave holes under the party.
    if (companionHubFaces.some(d => {
      let ax = x+d[0], az = z+d[2]
      if (companionHubTry(() => level.hasChunk(ax >> 4,az >> 4)) !== true) return true
      let id = companionHubShort(level.getBlock(ax,y+d[1],az).id)
      return /^(water|lava)$/.test(id) || (d[1] == 1 && /^(sand|red_sand|gravel|.*_concrete_powder|torch|rail)$/.test(id))
    })) continue
    let floor = j.mode == 'tunnel' ? v.y - 1 : v.y - 1 - (x-v.x)*j.dx - (z-v.z)*j.dz
    let fill = y == floor || (Math.floor(p.x) == x && Math.floor(p.z) == z && Math.floor(p.y) == y+1)
    // A nearby vein specialist may take this block, spending its own work
    // interval and using its actual tool. Keep the frontier with the discoverer.
    let worker = j, actor = e
    let helper = j.team && companionHubStairs.find(o => o.team == j.team && o.role == 'ore' && !o.ended && o.i >= 0 && !o.awayAt)
    if (helper && helper !== j) {
      let bot = companionHubByName(e.server, helper.name)
      if (bot && companionHubDim(bot) == dim && Math.abs(bot.x-x-0.5) <= 4 && Math.abs(bot.z-z-0.5) <= 4 && Math.abs(bot.y-y) <= 4) {
        let pick = companionHubMiningPick(bot,companionHubOreDrop[q.ore][1])
        if (pick.tier >= companionHubOreDrop[q.ore][1] && (!fill || companionHubFiller(bot))) {
          if (helper.hit || helper.walk || Date.now() < helper.nextAt) { v.index--; return true }
          helper.pick = pick
          worker = helper; actor = bot
        }
      }
    }
    if (fill && !companionHubFiller(actor)) continue
    let r=companionHubDigCell(level,actor,worker,x,y,z,dim,{driver:j,fill:fill})
    if (r!='working') continue
    j.waiting=true
    return true
  }
  return false
}
function companionHubFacingYaw(p) {
  let yaw = companionHubTry(() => { let l = p.getLookAngle(); let lx = Number(l.x()), lz = Number(l.z()); if (Math.abs(lx) + Math.abs(lz) < 0.01) return null; return Math.atan2(-lx, lz) * 180 / companionHubPi })
  if (yaw == null || !isFinite(yaw)) yaw = companionHubTry(() => p.getYRot())
  if (yaw == null || !isFinite(yaw)) yaw = companionHubTry(() => p.yaw)
  return yaw == null || !isFinite(yaw) ? null : Number(yaw)
}
function companionHubStairsStart(server, op) {
  let e = companionHubByName(server, op.name)
  let p = companionHubWho(server, op.follow) || companionHubOwner(server)
  if (!e || !p) { companionHubEvent({ kind: 'stairs', state: 'failed', name: String(op.name), ok: false, reason: !e ? 'not found' : 'player not found', op: Number(op.id) }); return }
  let name = companionHubName(e)
  if (companionHubDim(e) != companionHubDim(p)) { companionHubEvent({ kind: 'stairs', state: 'failed', name: name, ok: false, reason: 'in another dimension', op: Number(op.id) }); return }
  if (op.nearbyOnly && (e.x-p.x)*(e.x-p.x)+(e.y-p.y)*(e.y-p.y)+(e.z-p.z)*(e.z-p.z)>1024) {
    companionHubStairsEnd(server,{name:name,id:Number(op.id),mode:op.mode,i:0,y0:p.y,got:{},dug:0},'failed','플레이어와 너무 멀어요')
    return
  }
  companionHubStairs = companionHubStairs.filter(j => j.name.toLowerCase() != name.toLowerCase() || companionHubStairsEnd(server,j,'stopped','작업 전환'))
  if (companionHubDim(e)==companionHubCavern) {
    delete companionHubCavePaused[name.toLowerCase()]
    if (!companionHubCaveFloor(p) || companionHubCfg.caveMining===false)
      return companionHubStairsEnd(server,{name:name,id:Number(op.id),mode:'cavern',i:0,y0:p.y,got:{},dug:0},'stopped','입구 층이거나 같이 파기가 꺼져 있어요')
    let j={id:Number(op.id),name:name,mode:'cavern',follow:companionHubLabel(p),dim:companionHubCavern,
      y0:Math.floor(p.y),got:{},dug:0,i:0}
    companionHubStairs.push(j)
    companionHubEvent({kind:'stairs',mode:j.mode,state:'start',name:name,dir:'현재 층',offset:0,op:j.id})
    return
  }
  // the player's facing, to the nearest of north / south / east / west (yaw 0 = south, 90 = west)
  let yaw = companionHubFacingYaw(p)
  let dirs = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] }
  let d = dirs[String(op.dir || '')] || null
  if (!d && yaw == null) { companionHubStairsEnd(server, { name:name, id:Number(op.id), i:0, y0:p.y, mode:op.mode, dug:0, got:{} }, 'failed', '파는 방향을 확인할 수 없어요. 정면을 보고 다시 시도해 주세요'); return }
  if (!d) { let a = ((yaw % 360) + 360) % 360; d = a >= 315 || a < 45 ? [0, 1] : a < 135 ? [-1, 0] : a < 225 ? [0, -1] : [1, 0] }
  let tunnel = op.mode == 'tunnel'
  let role = String(op.role || 'side'), team = String(op.team || '')
  let first = team && companionHubStairs.find(o => o.team == team && o.role == 'lead')
  let support = /^(light|haul|scout)$/.test(role)
  let off = role == 'lead' || support ? 0 : Number(op.offset) || (tunnel ? 3 : 1)
  let target = !tunnel && op.targetY != null ? Math.max(-58,Math.floor(Number(op.targetY))) : null
  if ((team && role != 'lead' && !first) || (target != null && (!isFinite(target) || target >= Math.floor(p.y+0.2)))) {
    companionHubStairsEnd(server,{name:name,id:Number(op.id),mode:op.mode,i:0,y0:p.y,got:{},dug:0},'failed', first || role == 'lead' ? '현재보다 낮은 목표 높이가 필요해요' : '선두 광부가 없어요')
    return
  }
  let lead = Math.max(0, Math.min(6, Math.floor(Number(op.lead == null ? (tunnel ? 1 : 0) : op.lead) || 0)))
  // right of someone facing d is (-dz, dx)
  let px = Math.floor(p.x), pz = Math.floor(p.z), y0 = Math.floor(p.y + 0.2)
  if (first) { px = first.px0-0.5; pz = first.pz0-0.5; y0 = first.y0; d = [first.dx,first.dz] }
  let x0 = px + (-d[1]) * off, z0 = pz + d[0] * off
  companionHubTry(() => e.controller.cancelUserTask())
  companionHubStairs.push({ id: Number(op.id), name: name, role:role, team:team, offset:off, support:support, carried:0, found:0, sent:{}, torch:Boolean(op.torch), torches:0, ores:0, target:target, follow: companionHubLabel(p), dim:companionHubDim(p), lead:lead, dx: d[0], dz: d[1], x0: x0, z0: z0, y0: y0, i: -1, dug: 0, got: {}, nextAt: 0, awayAt: 0, startAt: Date.now(), bottom: Number(op.bottom) || -58, mode: tunnel ? 'tunnel' : 'stairs', px0: px + 0.5, pz0: pz + 0.5, max: Number(op.max) || 96 })
  companionHubEvent({ kind: 'stairs', mode: tunnel ? 'tunnel' : 'stairs', state: 'start', role:role, name: name, x: x0, y: y0, z: z0, dir: d[0] == 1 ? 'east' : d[0] == -1 ? 'west' : d[1] == 1 ? 'south' : 'north', offset: off, op: Number(op.id) })
}
function companionHubMineReport(server, j, state, reason) {
  let valuable = Object.keys(j.got).filter(k => /_ore$|^raw_|^(diamond|emerald|redstone|lapis_lazuli|coal|quartz|gold_nugget)$/.test(k))
  let role = companionHubMineRole(j.role)
  let text = j.name + ' (' + role + ') · ' + state + ' · ' + Math.max(0,j.i) + '칸 진행 · ' + j.dug + '블록 채굴'
  if (j.mode=='cavern') {
    text=j.name+' (해골광산) · '+state+' · 노출 광석 '+j.dug+'개 채굴'
    valuable=Object.keys(j.got)
  }
  if (j.carried) text += ' · 운반 ' + j.carried + '개'
  if (j.found) text += ' · 샛길 ' + j.found + '곳'
  if (j.torches) text += ' · 횃불 ' + j.torches + '개'
  if (valuable.length) text += ' · ' + valuable.map(k => k + ' ×' + j.got[k]).join(', ')
  if (reason) text += ' · ' + reason
  companionHubTell(server, '§7[허브] ' + text + '§r')
  if (state == '진행 중') companionHubEvent({kind:'mineReport',name:j.name,text:text,dug:j.dug,got:j.got,torches:j.torches,steps:Math.max(0,j.i)})
}
function companionHubStairsEnd(server, j, state, reason) {
  if (reason=='no pickaxe' && j.team && j.i>=0) {
    let who=j.name
    companionHubMineRelief(server,j)
    if (who!=j.name) return true
  }
  if (j.mode=='cavern') {
    companionHubCaveRelease(j,companionHubByName(server,j.name),true)
    if (j.auto) return false
  }
  companionHubMineClear(j)
  if (j.walk && j.walk.path) companionHubTry(()=>companionHubByName(server,j.name).controller.cancelUserTask())
  j.ended = true
  if (state == 'done' && j.team && (j.mode == 'tunnel' ? j.i >= j.max : j.y0-j.i <= (j.target == null ? j.bottom : j.target))) {
    companionHubStairs.forEach(o => { if (o.team == j.team && o.offset-Math.sign(o.offset) == j.offset) o.innerDone = true })
  }
  companionHubBaseHandEnd[String(j.name).toLowerCase()] = Date.now()
  let tunnel = j.mode == 'tunnel'
  companionHubEvent({ kind:'stairs', mode:j.mode || 'stairs', role:j.role, state:state, name:j.name, ok:state == 'done', steps:Math.max(0,j.i), dug:j.dug, got:j.got, torches:j.torches || 0, carried:j.carried||0, found:j.found||0, ores:j.ores || 0, y:tunnel ? j.y0 : j.y0 - Math.max(0,j.i), reason:reason || '', op:j.id })
  companionHubMineReport(server,j,state == 'done' ? '완료' : state == 'stopped' ? '멈춤' : '중단',reason)
  return false
}
function companionHubMineLight(j,e,level,x,y,z,n) {
  if (n % 8 != 0) return
  let light = j.team && companionHubStairs.find(o => o.team == j.team && o.torch && !o.ended)
  if (light && light !== j) return
  if (companionHubProtected(j.dim,x,y,z) || !/^(air|cave_air)$/.test(companionHubShort(level.getBlock(x,y,z).id))) return
  if (companionHubFree(level,x,y-1,z) != 'solid') return
  let taken = companionHubTake(e,'torch',1)
  if (!taken.length && j.team) {
    // The designated light carrier can use a nearby teammate's spare torch.
    for (let k=0;k<companionHubStairs.length;k++) {
      let o=companionHubStairs[k]
      if (o===j || o.ended || o.team!=j.team) continue
      let bot=companionHubByName(e.server,o.name)
      if (!bot || companionHubDist(e,bot)>5 || !(companionHubCounts(bot).torch>0)) continue
      taken=companionHubTake(bot,'torch',1)
      if (taken.length) break
    }
  }
  if (!taken.length) return
  if (companionHubTry(() => { level.getBlock(x,y,z).set('minecraft:torch'); return String(level.getBlock(x,y,z).id) == 'minecraft:torch' }) === true) j.torches++
  else companionHubPut(e,taken)
}
function companionHubMineRole(role) {
  return ({lead:'선두',ore:'광맥',side:'옆줄',haul:'운반',light:'조명',scout:'정찰'})[role] || '옆줄'
}
function companionHubMineNotice(server,j,text) {
  companionHubTell(server,'§7[허브] '+text+'§r')
  companionHubEvent({kind:'mineReport',name:j.name,text:text,role:j.role,op:j.id})
}
// Only hand over output of this job, leaving filler for a damaged floor.
function companionHubMineCarry(from,j,to,h) {
  if (companionHubDist(from,to)>6 || !(companionHubFreeSlots(to)>0)) return false
  let stacks = companionHubStacks(from)
  for (let i=0;i<stacks.length;i++) {
    let st=stacks[i], k=companionHubShort(st.id)
    if (st.isEmpty() || !j.got[k] || companionHubTry(() => st.hasTag()) === true) continue
    let n=Math.min(Number(st.count), j.got[k]-(j.sent[k]||0))
    if (companionHubFillers.indexOf(k)>=0) n=Math.min(n,(companionHubCounts(from)[k]||0)-4)
    if (!(n>0)) continue
    let part=st.split(n)
    companionHubTry(() => to.getLivingInventory().insertStack(part))
    let moved=n-Number(part.count)
    if (!part.isEmpty()) st.grow(Number(part.count))
    if (moved>0) {
      j.sent[k]=(j.sent[k]||0)+moved
      h.carried+=moved
      return true
    }
  }
  return false
}
// A lane keeps its route, pending vein and pace. Personal counters, tool use
// and operation IDs stay with the person who actually did the work.
function companionHubMineRelief(server,urgent) {
  companionHubStairs.forEach(j => {
    if (urgent && j!==urgent) return
    if (!j.team || j.support || j.hit || j.waiting || j.walk || j.ended || j.awayAt || j.i<0 || (!urgent && Date.now()<(j.checkAt||0))) return
    j.checkAt=Date.now()+1500
    let e=companionHubByName(server,j.name)
    if (!e || companionHubDim(e)!=j.dim) return
    let full=companionHubFreeSlots(e)===0, broken=companionHubMiningPick(e).tier<0
    if (!full && !broken) return
    let crew=companionHubStairs.filter(o=>o!==j && o.team==j.team && !o.ended && !o.hit && !o.waiting && !o.awayAt && o.i>=0)
    if (full) {
      let carrier=crew.find(o=>o.role=='haul')
      let h=carrier && companionHubByName(server,carrier.name)
      if (h && companionHubMineCarry(e,j,h,carrier) && !broken && companionHubFreeSlots(e)>0) return
    }
    let relief=crew.filter(o=>o.support || (j.role=='lead' && Math.abs(o.offset)==1)).sort((a,b)=>Number(b.support)-Number(a.support)).find(o=>{
      let r=companionHubByName(server,o.name)
      return r && companionHubDist(e,r)<=10 && companionHubFreeSlots(r)>0 && companionHubMiningPick(r).tier>=0
    })
    if (!relief) return
    let old=j.name
    if (relief.walk && relief.walk.path) companionHubTry(()=>companionHubByName(server,relief.name).controller.cancelUserTask())
    relief.walk=null; relief.trail=[]
    ;['name','id','dug','got','sent','carried','found','ores','torches'].forEach(k=>{
      let tmp=j[k]; j[k]=relief[k]; relief[k]=tmp
    })
    j.pick=null; relief.pick=null
    companionHubMineWalk(j,j.x0+j.dx*j.i,j.mode=='tunnel'?j.y0:j.y0-j.i,j.z0+j.dz*j.i)
    j.checkAt=relief.checkAt=Date.now()+2000
    if (!relief.support) {
      relief.role='haul'; relief.support=true
      relief.x0=relief.px0-0.5; relief.z0=relief.pz0-0.5; relief.offset=0
    }
    companionHubMineNotice(server,j,old+(broken?' 곡괭이 소진':' 인벤토리 가득 참')+' · '+j.name+' → '+companionHubMineRole(j.role)+', '+old+' → '+companionHubMineRole(relief.role))
    companionHubEvent({kind:'mineRole',name:relief.name,role:relief.role,op:relief.id})
  })
}
function companionHubMineSupport(server,j,e,leader,level) {
  let i=Math.max(0,leader.i)
  if (i<=0) { j.i=0; return true }
  let n=Math.max(0,i-(j.role=='haul'?2:1))
  let x=leader.x0+n*j.dx, z=leader.z0+n*j.dz, y=j.mode=='tunnel'?j.y0:j.y0-n
  let safe=(a,b,c)=>companionHubTry(()=>level.hasChunk(a>>4,c>>4))===true &&
    !companionHubProtected(j.dim,a,b,c) && companionHubFree(level,a,b,c)=='free' &&
    companionHubFree(level,a,b+1,c)=='free' && companionHubFree(level,a,b-1,c)=='solid'
  if (n>0 && i!=j.i && safe(x,y,z)) {
    // Queue the actual treads so a late carrier cannot cut across the rock.
    if (!j.trail) j.trail=[]
    if (j.trail.length<12) j.trail.push([x,y,z])
  }
  if (j.role=='light' && i!=j.i && i%8==0 && j.torch) j.lightAt=[x,y,z,i]
  if (j.lightAt && Math.hypot(e.x-j.lightAt[0]-0.5,e.y-j.lightAt[1],e.z-j.lightAt[2]-0.5)<3) {
    companionHubMineLight(j,e,level,j.lightAt[0],j.lightAt[1],j.lightAt[2],j.lightAt[3])
    j.lightAt=null
  }
  if (j.role=='scout' && n>0 && i!=j.i && i%3==0 && y<60) {
    // Check both openings from the finished passage, never cut a new branch.
    for (let s=-1;s<=1;s+=2) {
      let reach=0
      for (let k=1;k<=6;k++) {
        if (!safe(x-j.dz*k*s,y,z+j.dx*k*s)) break
        reach=k
      }
      if (reach<4) continue
      let a=x-j.dz*s*reach, c=z+j.dx*s*reach
      if (j.trail && j.trail.length<=2) {
        let span=Math.min(2,reach)
        j.trail.push([x-j.dz*s*span,y,z+j.dx*s*span],[x,y,z])
      }
      if (!j.lastFound || i-j.lastFound>=9) {
        j.lastFound=i; j.found++
        companionHubMineNotice(server,j,j.name+' · 옆으로 열린 통로 ('+a+', '+y+', '+c+')')
      }
      break
    }
  }
  if (!j.walk && j.trail && j.trail.length) {
    let next=j.trail.shift()
    companionHubMineWalk(j,next[0],next[1],next[2])
  }
  if (j.walk && (companionHubMineStride(e,j,j.walk) || j.walk.age>160)) {
    if (j.walk.path) companionHubTry(()=>e.controller.cancelUserTask())
    j.walk=null
  }
  if (j.role=='haul' && n>0 && Date.now()>=(j.collectAt||0)) {
    j.collectAt=Date.now()+2000
    let workers=companionHubStairs.filter(o=>o.team==j.team && !o.support && !o.ended)
    for (let k=0;k<workers.length;k++) {
      let worker=workers[k], bot=companionHubByName(server,worker.name)
      if (bot && companionHubMineCarry(bot,worker,e,j)) break
    }
    // Only loose mining materials close to the carrier, never unrelated gear.
    if (companionHubFreeSlots(e)>0) companionHubTry(()=>level.getEntitiesWithin(e.boundingBox.inflate(2)).forEach(it=>{
      if (String(it.type)!='minecraft:item' || companionHubDist(e,it)>2 || companionHubFreeSlots(e)<=0) return
      let st=it.item
      if (!st || st.isEmpty() || companionHubTry(()=>st.hasTag())===true || companionHubTry(()=>it.hasPickUpDelay())===true || companionHubTry(()=>it.getOwner()) || companionHubTry(()=>it.getThrower())) return
      let id=companionHubShort(st.id)
      if (!workers.some(w=>w.got[id]>0)) return
      let n=Number(st.count)
      e.getLivingInventory().insertStack(st)
      j.carried+=n-Number(st.count)
      if (st.isEmpty()) it.discard()
    }))
  }
  j.i=i
  return true
}
function companionHubStairsTick(server) {
  if (companionHubStairs.length && companionHubTicks%10==0) companionHubMineRelief(server)
  // Continue a shared survey between idle checks without polling every controller every tick.
  if (companionHubCaveScan && companionHubCaveScan.scan<900 && companionHubStairs.some(j=>j.mode=='cavern')) {
    let owner=companionHubOwner(server)
    if (companionHubCaveFloor(owner)) companionHubCaveSurvey(owner)
  }
  companionHubStairs = companionHubStairs.filter(j => {
    if (j.mode=='cavern' && !j.hit && !j.q && companionHubTicks%5!=0) return true
    let e = companionHubByName(server, j.name)
    if (!e) return companionHubStairsEnd(server, j, 'failed', 'companion not found')
    let p = j.auto ? companionHubOwner(server) : companionHubWho(server, j.follow) || companionHubOwner(server)
    let level = e.level, dim = companionHubDim(e)
    if (j.mode=='cavern') return companionHubCaveMine(server,j,e,p)
    let leader = j.team && j.role != 'lead' ? companionHubStairs.find(o => o.team == j.team && o.role == 'lead' && !o.ended) : null
    if (j.team && j.role != 'lead' && !leader) return companionHubStairsEnd(server,j,j.support?'done':'stopped','선두 작업 종료')
    if (j.i > 0 && j.i % 16 == 0 && j.lastReport != j.i) { j.lastReport = j.i; companionHubMineReport(server,j,'진행 중','') }
    // the player went somewhere else (up, away): the job ends after 30 s
    let along = p ? (p.x - (j.x0 + 0.5)) * j.dx + (p.z - (j.z0 + 0.5)) * j.dz : 0
    let side = p ? Math.abs((p.x - (j.x0 + 0.5)) * j.dz - (p.z - (j.z0 + 0.5)) * j.dx) : 999
    let near = p && dim == j.dim && companionHubDim(p) == dim && side < 12 && along > -8 && along < Math.max(0, j.i) + 16
    if (!near) { companionHubMineClear(j); if (!j.awayAt) j.awayAt = Date.now(); if (Date.now() - j.awayAt > 30000) return companionHubStairsEnd(server, j, 'done', ''); return true }
    j.awayAt = 0
    if (j.support) return companionHubMineSupport(server,j,e,leader,level)
    if (j.hit) return companionHubMineHit(server,e,j,p)
    if (j.waiting) return true
    if (j.walk) {
      if (companionHubMineStride(e,j,j.walk)) j.walk=null
      else if (j.walk.age>240) return companionHubStairsEnd(server,j,'failed','열린 길까지 걸어갈 수 없어요')
      return true
    }
    if (j.i < 0) {
      // Walk to the gathering point before attempting a lane from far away.
      if (Math.hypot(e.x-j.px0,e.z-j.pz0)>4 && Math.hypot(e.x-j.x0-0.5,e.z-j.z0-0.5)>4) {
        companionHubMineWalk(j,j.px0-0.5,j.y0,j.pz0-0.5)
        return true
      }
      // The leader starts by opening the first cell in front, never the player's own cell.
      if (j.role == 'lead') {
        j.i = 0; j.nextAt = 0
        if (Math.hypot(e.x-j.x0-0.5,e.z-j.z0-0.5)>1.45 || Math.abs(e.y-j.y0)>1) companionHubMineWalk(j,j.x0,j.y0,j.z0)
        j.vein = {x:j.x0,y:j.y0,z:j.z0,queue:[],seen:{},index:0}
        return true
      }
      // the top of its staircase, next to the player
      if (companionHubTry(() => level.hasChunk(j.x0 >> 4,j.z0 >> 4)) !== true) return companionHubStairsEnd(server,j,'failed','unloaded starting point')
      j.pick = companionHubMiningPick(e)
      if (!j.vein) j.vein = { x:j.x0, y:j.y0, z:j.z0, queue:[], seen:{}, index:0 }
      let r = companionHubDigCell(level, e, j, j.x0, j.y0 + 1, j.z0, dim) || companionHubDigCell(level, e, j, j.x0, j.y0, j.z0, dim)
      if (r) return r=='working' || companionHubStairsEnd(server, j, 'failed', r)
      if (companionHubFree(level, j.x0, j.y0 - 1, j.z0) != 'solid' && !companionHubFill(level, e, j.x0, j.y0 - 1, j.z0)) return companionHubStairsEnd(server, j, 'failed', 'no ground to start on')
      companionHubTry(() => e.controller.cancelUserTask())
      companionHubMineWalk(j,j.x0,j.y0,j.z0)
      companionHubVeinScan(j, level)
      j.i = 0; j.nextAt = 0
      return true
    }
    let tunnel = j.mode == 'tunnel'
    let ready = Date.now() >= j.nextAt
    if (!j.opening && ready && j.vein.index < j.vein.queue.length) {
      j.pick = companionHubMiningPick(e)
      if (companionHubVeinTick(j, level, e, p, dim)) return true
    }
    // Wait for a slower teammate, unless the player is already pulling away.
    let progress = tunnel ? Math.floor((p.x-j.px0)*j.dx + (p.z-j.pz0)*j.dz) : j.y0 - Math.floor(p.y + 0.2)
    let want = progress + j.lead
    const limit = tunnel ? j.i >= j.max : j.y0-j.i <= (j.target == null ? j.bottom : j.target)
    if (limit) {
      if (j.vein.index < j.vein.queue.length) return true
      if (j.role == 'lead' && companionHubStairs.some(o => o !== j && o.team == j.team && !o.ended && !o.support)) return true
      return companionHubStairsEnd(server,j,'done',tunnel ? '터널 끝' : 'Y'+(j.y0-j.i)+' 도착')
    }
    if (leader) want = Math.min(want,leader.i)
    // For a shared route, adjacent columns must stay contiguous even with several diggers.
    if (j.team && Math.abs(j.offset) > 1) {
      let inner = companionHubStairs.find(o => o.team == j.team && o.offset == j.offset-Math.sign(j.offset) && !o.ended)
      if (!inner && !j.innerDone) return companionHubStairsEnd(server,j,'stopped','안쪽 줄 작업 중단')
      if (inner) want = Math.min(want,inner.i)
    }
    if ((!tunnel || j.team) && j.lead > 0) companionHubStairs.forEach(o => {
      if (o != j && !o.ended && !o.support && o.team == j.team && !o.awayAt && o.mode == j.mode && o.dim == dim && o.follow == j.follow && o.dx == j.dx && o.dz == j.dz && o.y0 == j.y0 && o.px0 == j.px0 && o.pz0 == j.pz0)
        want = Math.min(want, Math.max(progress - 2, Math.max(0, o.i) + 2))
    })

    if (j.i >= want || !ready) {
      // keep it on its step (a fight or a stroll may have moved it)
      let fy = tunnel ? j.y0 : j.y0 - j.i, cx = j.x0 + j.dx * j.i, cz = j.z0 + j.dz * j.i
      companionHubMineFace(e,j)
      if (j.role == 'lead' && !j.i) return true
      if (Math.abs(e.x - (cx + 0.5)) > 1.5 || Math.abs(e.z - (cz + 0.5)) > 1.5 || Math.abs(e.y - fy) > 2) companionHubMineWalk(j,cx,fy,cz)
      return true
    }
    let n = j.i + 1, cx = j.x0 + j.dx * n, cz = j.z0 + j.dz * n, fy = tunnel ? j.y0 : j.y0 - n
    if (companionHubTry(() => level.hasChunk(cx >> 4,cz >> 4)) !== true) return companionHubStairsEnd(server,j,'failed','unloaded chunk ahead')
    if (Math.abs(p.x-cx-0.5) < 0.85 && Math.abs(p.z-cz-0.5) < 0.85 && p.y >= fy && p.y < fy+4) return true
    if (j.team) {
      // Never bridge a void or cut into fluid when leading the player.
      let h = tunnel ? 2 : 3
      if (j.role == 'lead' && !j.opening) {
        let open = [0,1].every(k => /^(air|cave_air)$/.test(companionHubShort(level.getBlock(cx,fy+k,cz).id)))
        if (open && j.wasSolid) {
          let msg = j.name+' · 앞에 빈 공간이 있어요 ('+cx+', '+fy+', '+cz+')'
          companionHubTell(server,'§7[허브] '+msg+'§r')
          companionHubEvent({kind:'mineReport',name:j.name,text:msg})
        }
        j.wasSolid = !open
      }
      let floor = companionHubShort(level.getBlock(cx,fy-1,cz).id)
      if (companionHubSoft.test(floor) || /^(water|lava|void_air)$/.test(floor)) return companionHubStairsEnd(server,j,'failed','앞에 낭떠러지나 물이 있어요')
      for (let k=0; k<h; k++) {
        if (companionHubProtected(dim,cx,fy+k,cz)) return companionHubStairsEnd(server,j,'failed','보호 구역 앞이에요')
        if (companionHubFaces.some(a => /^(water|lava)$/.test(companionHubShort(level.getBlock(cx+a[0],fy+k+a[1],cz+a[2]).id)))) return companionHubStairsEnd(server,j,'failed','물이나 용암 앞이에요')
      }
    }
    j.pick = companionHubMiningPick(e)
    if (!j.opening) j.vein = { x:cx, y:fy, z:cz, queue:[], seen:{}, index:0 }
    j.opening=true
    if (tunnel) return companionHubTunnelStep(server, e, j, level, dim, n, cx, cz, fy)
    if (fy < j.bottom) return companionHubStairsEnd(server, j, 'done', 'reached y ' + fy)
    // lava or water right next to the new step: seal it first
    let around = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]
    for (let k = 0; k < 4; k++) for (let a = 0; a < around.length; a++) {
      let ax = cx + around[a][0], ay = fy + k + around[a][1], az = cz + around[a][2]
      if (ax == cx && az == cz && ay >= fy && ay <= fy + 2) continue
      if (ax == cx - j.dx && az == cz - j.dz) continue   // the step it comes from
      let id = companionHubTry(() => companionHubShort(level.getBlock(ax, ay, az).id)) || ''
      if (id != 'lava' && id != 'water') continue
      if (!companionHubFill(level, e, ax, ay, az)) return companionHubStairsEnd(server, j, 'failed', id + ' right next to the steps and nothing to block it with')
    }
    // falling gravel / sand above the step comes down first
    for (let k = 6; k >= 3; k--) {
      let id = companionHubTry(() => companionHubShort(level.getBlock(cx, fy + k, cz).id)) || ''
      if (/^(gravel|sand|red_sand)$/.test(id)) { let r = companionHubDigCell(level, e, j, cx, fy + k, cz, dim); if (r) return r=='working' || companionHubStairsEnd(server, j, 'failed', r) }
    }
    for (let k = 2; k >= 0; k--) {
      let r = companionHubDigCell(level, e, j, cx, fy + k, cz, dim)
      if (r) return r=='working' || companionHubStairsEnd(server, j, 'failed', r)
    }
    let below = companionHubTry(() => companionHubShort(level.getBlock(cx, fy - 1, cz).id)) || 'air'
    if (companionHubSoft.test(below) || below == 'water' || below == 'lava') {
      if (!companionHubFill(level, e, cx, fy - 1, cz)) return companionHubStairsEnd(server, j, 'failed', 'an open cave below and no blocks to step on')
    }
    companionHubMineLight(j,e,level,cx-j.dx,fy+1,cz-j.dz,n)
    companionHubMineWalk(j,cx,fy,cz)
    j.opening=false
    j.i = n
    companionHubVeinScan(j, level)
    return true
  })
}
// v0.30: side by side on the same level ("내 옆에서 일자로 파자"): the companion digs its own straight 1x2 tunnel,
// parallel to the player's, 3 blocks to the side (two blocks of wall between - strip mining lanes), as far along as the
// player has got. Ores showing in its tunnel's walls, floor or ceiling are mined too. 2026-11-27: asked for this,
// the model sent "mine deepslate 16", which digs any deepslate block anywhere around.
function companionHubTunnelStep(server, e, j, level, dim, n, cx, cz, fy) {
  let px = -j.dz, pz = j.dx   // sideways
  // lava or water next to the two new cells (or in front): seal it first
  let around = [[px, 0, pz], [-px, 0, -pz], [j.dx, 0, j.dz], [0, 1, 0], [0, -1, 0]]
  for (let k = 0; k < 2; k++) for (let a = 0; a < around.length; a++) {
    if (around[a][1] == 1 && k == 0) continue      // above the feet cell is the head cell
    if (around[a][1] == -1 && k == 1) continue     // below the head cell is the feet cell
    let ax = cx + around[a][0], ay = fy + k + around[a][1], az = cz + around[a][2]
    let id = companionHubTry(() => companionHubShort(level.getBlock(ax, ay, az).id)) || ''
    if (id != 'lava' && id != 'water') continue
    if (!companionHubFill(level, e, ax, ay, az)) return companionHubStairsEnd(server, j, 'failed', id + ' next to the tunnel and nothing to block it with')
  }
  // falling gravel / sand above comes down first
  for (let k = 5; k >= 2; k--) {
    let id = companionHubTry(() => companionHubShort(level.getBlock(cx, fy + k, cz).id)) || ''
    if (/^(gravel|sand|red_sand)$/.test(id)) { let r = companionHubDigCell(level, e, j, cx, fy + k, cz, dim); if (r) return r=='working' || companionHubStairsEnd(server, j, 'failed', r) }
  }
  for (let k = 1; k >= 0; k--) {
    let r = companionHubDigCell(level, e, j, cx, fy + k, cz, dim)
    if (r) return r=='working' || companionHubStairsEnd(server, j, 'failed', r)
  }
  let below = companionHubTry(() => companionHubShort(level.getBlock(cx, fy - 1, cz).id)) || 'air'
  if (companionHubSoft.test(below) || below == 'water' || below == 'lava') {
    if (!companionHubFill(level, e, cx, fy - 1, cz)) return companionHubStairsEnd(server, j, 'failed', 'an open cave under the tunnel and no blocks to bridge it')
  }
  companionHubVeinScan(j, level)
  companionHubMineLight(j,e,level,cx-j.dx,fy,cz-j.dz,n)
  companionHubMineWalk(j,cx,fy,cz)
  j.opening=false
  j.i = n
  return true
}
// Cavern work yields to the guard, rope landing, and explicit jobs.
function companionHubStairsBusy(name) { name = String(name || '').toLowerCase(); return companionHubStairs.some(j => j.mode!='cavern' && j.name.toLowerCase() == name) }

// Fences (v0.24): a companion stuck in an animal pen got out by putting a block next to the fence (or breaking the
// fence), and the animals walked out after it. The script remembers fences near companions; a fence that a
// companion broke is put back after it passes. Scaffold cleanup owns all temporary placements, including by fences.
let companionHubFenceMem = {}
let companionHubFenceFix = []
let companionHubThrowaway = /^(dirt|cobblestone|cobbled_deepslate|stone|andesite|diorite|granite|tuff|netherrack|deepslate|sand|gravel|grass_block|coarse_dirt|[a-z_]+_planks)$/
function companionHubFenceTick(server) {
  if (companionHubCfg.fenceGuard === false) return
  let owner = companionHubOwner(server)
  let people=companionHubCompanions(server).slice()
  server.getPlayerList().getPlayers().forEach(p => people.push(p))
  let seen = {}
  companionHubCompanions(server).forEach(e => {
    if (owner && companionHubDist(e, owner) > 160) return
    let level = e.level, dim = companionHubDim(e)
    let ex = Math.floor(e.x), ey = Math.floor(e.y + 0.2), ez = Math.floor(e.z)
    for (let x = ex - 3; x <= ex + 3; x++) for (let z = ez - 3; z <= ez + 3; z++) for (let y = ey - 1; y <= ey + 2; y++) {
      let key = dim + '|' + x + ',' + y + ',' + z
      if (seen[key]) continue
      seen[key] = true
      let b = level.getBlock(x, y, z)
      let id = companionHubShort(b.id)
      let fence = /_(fence|fence_gate|wall)$/.test(id)
      let was = companionHubFenceMem[key]
      if (fence) {
        if (!was || was.id != id) companionHubFenceMem[key] = { id: id, props: companionHubTry(() => { let o = {}; let pr = b.properties; if (pr) pr.forEach((k, v) => { o[String(k)] = String(v) }); return o }) || null, at: Date.now(), dim: dim }
        else was.at = Date.now()
        // v0.35.1: the ground under a fence and beside it (11-27 23:44: dirt next to the pen was dug and the pen was open again)
        ;[[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].forEach(d => {
          let gk = dim + '|' + (x + d[0]) + ',' + (y - 1) + ',' + (z + d[1])
          let gm = companionHubFenceMem[gk]
          if (gm && gm.ground) { gm.at = Date.now(); return }
          if (gm && gm.id) return
          let gid = companionHubTry(() => companionHubShort(level.getBlock(x + d[0], y - 1, z + d[1]).id)) || 'air'
          if (companionHubThrowaway.test(gid) || /^(farmland|dirt_path|rooted_dirt|podzol|mud|clay|[a-z_]+_terracotta)$/.test(gid)) companionHubFenceMem[gk] = { id: '', ground: gid, at: Date.now(), dim: dim }
        })
        continue
      }
      if (was && was.ground) {
        if (id == 'air' || id == 'cave_air') {
          let playerNear = owner && companionHubDim(owner) == dim && companionHubDist({ x: x + 0.5, y: y, z: z + 0.5, level: level }, owner) < 6
          if (!playerNear && !companionHubFenceFix.some(f => f.key == key)) companionHubFenceFix.push({ key: key, kind: 'ground', id: was.ground, x: x, y: y, z: z, dim: dim, name: companionHubName(e), at: Date.now() })
          delete companionHubFenceMem[key]
        } else if (id != was.ground && !/^(dirt|grass_block|farmland|dirt_path|coarse_dirt|rooted_dirt|podzol)$/.test(id)) delete companionHubFenceMem[key]
        continue
      }
      // a remembered fence is gone while a companion stands right there and the player does not
      if (was && was.id && (id == 'air' || id == 'cave_air') && !(owner && companionHubDist({ x: x + 0.5, y: y, z: z + 0.5, level: level }, owner) < 5 && companionHubDim(owner) == dim)) {
        if (!companionHubFenceFix.some(f => f.key == key)) companionHubFenceFix.push({ key: key, kind: 'restore', id: was.id, props: was.props, x: x, y: y, z: z, dim: dim, name: companionHubName(e), at: Date.now() })
        delete companionHubFenceMem[key]
        continue
      }
      // Never infer ownership from proximity to a fence.
    }
  })
  // fix it once the companion has moved on (it is through the gap / off the block)
  companionHubFenceFix = companionHubFenceFix.filter(f => {
    let e = companionHubByName(server, f.name)
    let level = companionHubLevelOf(server,f.dim)
    if (!level || companionHubTry(() => level.hasChunk(f.x>>4,f.z>>4))!==true) return Date.now()-f.at<60000
    if (companionHubCellTaken(people,null,f.dim,f.x,f.y,f.z)) return true
    if (e && companionHubDim(e)==f.dim && Math.abs(e.x-f.x-0.5)<=1.8 && Math.abs(e.z-f.z-0.5)<=1.8 && Math.abs(e.y-f.y)<=2.5 && Date.now()-f.at<20000) return true
    let b = level.getBlock(f.x, f.y, f.z)
    let id = companionHubShort(b.id)
    if (f.kind == 'ground') {
      if (id != 'air' && id != 'cave_air') return false
      let ok = companionHubTry(() => { b.set('minecraft:' + f.id); return true }) === true
      if (ok && e) companionHubTake(e, f.id == 'grass_block' ? 'dirt' : f.id, 1)
      if (ok) companionHubEvent({ kind: 'fence', fix: 'ground', id: f.id, name: f.name, x: f.x, y: f.y, z: f.z })
      return false
    }
    if (f.kind == 'restore') {
      if (id != 'air' && id != 'cave_air') return false
      let full=f.id.indexOf(':')<0 ? 'minecraft:'+f.id : f.id
      let ok = companionHubTry(() => { if (f.props && Object.keys(f.props).length) b.set(full,f.props); else b.set(full); return String(level.getBlock(f.x,f.y,f.z).id)==full }) === true
      if (ok && companionHubBlockCls) companionHubTry(() => { let st = b.blockState; let ns = companionHubBlockCls.updateFromNeighbourShapes(st, level, b.pos); if (ns && ns != st) level.setBlock(b.pos, ns, 3) })
      if (ok && e) companionHubTake(e, f.id, 1)   // the fence it picked up goes back into the fence
      if (ok) companionHubEvent({ kind: 'fence', fix: 'restored', id: f.id, name: f.name, x: f.x, y: f.y, z: f.z })
    }
    return false
  })
  // forget what is far from everybody
  let now = Date.now()
  Object.keys(companionHubFenceMem).forEach(k => { if (now - companionHubFenceMem[k].at > 600000) delete companionHubFenceMem[k] })
}

// Protected places (v0.23): the base. Every block in the zone counts as "placed by the player" for PlayerEngine's
// own structure protection (its path-finder then does not dig or break through it), and companions close to a zone
// are told not to pick those blocks when they mine (the mod's own "avoid breaking" list).
let companionHubPlacedCls = null, companionHubPosCls = null
try { companionHubPlacedCls = Java.loadClass('com.player2.playerengine.structureprotection.PlayerPlacedBlockStore') } catch (e) {}
try { companionHubPosCls = Java.loadClass('net.minecraft.core.BlockPos') } catch (e) {}
let companionHubZones = {}
// v0.35.1: blocks the script itself marked as "placed by a player" for a protected place (not really built by anyone)
let companionHubMarks = {}
// v0.35.1: the base guard. Every block of a protected place (and the fences around it with the ground under them) is
// remembered when the place is scanned; a companion that breaks or swaps one (the mod's own jobs: 11-27 Noor's
// "get arrow" dug gravel under the base for flint for an hour, the path-finder broke a door, dirt next to the pen) gets
// it put back at once. The player's own changes (the player within 6 blocks), the hub's block / build hands and
// changes with no companion near (explosions, fire) are taken as the new state.
let companionHubBaseGuardSeen = 0
let companionHubBaseHandEnd = {}   // lowercase name -> when its last hub block job ended
let companionHubBaseGuardTrail = []   // where companions and the player were in the last 30 s: a break is found a few seconds late
function companionHubBaseGuardAdd(zone, level, x, y, z, id) {
  let st = companionHubTry(() => level.getBlock(x, y, z).blockState)
  let k = x + ',' + y + ',' + z
  if (!zone.cells) zone.cells = {}
  if (zone.cells[k]) return
  let g = { x: x, y: y, z: z, id: id, st: st }
  zone.guard.push(g)
  zone.cells[k] = g
}
// changes that are not damage: ground turning into ground (grass spreading, a hoe, a path), leaves falling, ice melting
function companionHubBaseGuardSame(a, b) {
  let ground = /^(dirt|grass_block|farmland|dirt_path|coarse_dirt|rooted_dirt|podzol|mycelium)$/
  if (ground.test(a) && ground.test(b)) return true
  if (/_leaves$|^(ice|snow|snow_block|fire|soul_fire)$/.test(a)) return true
  return false
}
// hub hands that break or place on purpose (a marked area, a build, flattening, stairs)
function companionHubBaseGuardHand(name) {
  name = String(name || '').toLowerCase()
  if (Date.now() - (companionHubBaseHandEnd[name] || 0) < 30000) return true
  return companionHubBuildBusy(name) || companionHubStairsBusy(name) || companionHubFlats.some(j => j.name.toLowerCase() == name) || companionHubBlockJobs.some(j => j.name.toLowerCase() == name)
}
// v0.35.1: going through a portal. The followers (and whoever stood right by the player) go along to the other
// dimension; the others stay and wait there (11-27 23:25 .. 23:33 everybody stood still in the overworld while the
// player was in the nether). Coming back works the same way.
let companionHubDimAt = 0
let companionHubDimWas = '', companionHubDimSpot = null, companionHubDimPending = null
function companionHubDimTick(server) {
  let owner = companionHubOwner(server)
  if (!owner) return
  let dim = companionHubDim(owner)
  if (!dim) return
  if (companionHubDimWas && dim != companionHubDimWas && companionHubCfg.dimFollow !== false) companionHubDimPending = { from: companionHubDimWas, to: dim, spot: companionHubDimSpot, ticks: 0 }
  if (companionHubDimWas && dim != companionHubDimWas) companionHubDimAt = Date.now()
  companionHubDimWas = dim
  companionHubCaveCrewTick(server, dim)
  if (dim != companionHubCavern && !companionHubDimPending) companionHubCaveHaulReport(server)
  if (companionHubDimPending) {
    let pd = companionHubDimPending
    if (pd.to != dim) { companionHubDimPending = null; return }
    if (++pd.ticks < 3) return   // let the player land first (1.5 s)
    companionHubDimPending = null
    // v0.172.0: only the party crosses (whoever follows when nobody was picked), not whoever stands by the portal; on
    // the way home everybody comes. Whom the player picked goes past caveMax.
    let following = companionHubStrs(companionHubCfg.tripNames || []).map(x => String(x).toLowerCase())
    if (!following.length) following = companionHubStrs(companionHubCfg.following || [])
    if (pd.to == companionHubCavern) companionHubStrs(companionHubCfg.tripPicked || []).forEach(x => { companionHubCaveCrew[String(x).toLowerCase()] = Date.now() })
    let home = pd.to == 'minecraft:overworld'
    let went = [], left = [], full = []
    let party = companionHubCompanions(server).filter(e => companionHubDim(e) == pd.from)
    if (pd.to == companionHubCavern) {
      let rank = e => (following.indexOf(companionHubName(e).toLowerCase()) >= 0 ? 0 : 1e6) + (pd.spot ? Math.hypot(e.x - pd.spot.x, e.z - pd.spot.z) : 0)
      party = party.slice().sort((a, b) => rank(a) - rank(b))
    }
    party.forEach(e => {
      let name = companionHubName(e)
      let follower = following.indexOf(name.toLowerCase()) >= 0
      // v0.94.3: nobody is left alone down in the cavern, wherever they stood when the player left or died
      if (home || pd.from == companionHubCavern || (follower && !companionHubHandsBusy(name.toLowerCase()))) {
        if (pd.to == companionHubCavern && !companionHubCaveRoom(name.toLowerCase())) { full.push(name); if (follower) companionHubCaveStay(name); return }
        let ok = companionHubTp(server, e, owner)
        if (ok) went.push(name); else left.push(name)
      } else left.push(name)
    })
    companionHubEvent({ kind: 'dimFollow', from: pd.from, to: pd.to, went: went, left: left, full: full })
    return
  }
  companionHubDimSpot = { x: owner.x, y: owner.y, z: owner.z }
}
// v0.35.2: where the companions were. Player2NPC brings every companion next to the player when the player joins
// ("Teleported existing companion"), so after a restart they all stood around the player. The script remembers each
// one's spot (per world, every 10 s) and, a few seconds after the join, puts each one back where it was (on dry
// ground). Followers stay with the player. Nothing is saved until that is done, so the join itself never overwrites.
// v0.35.2: water. Swimming is allowed in the companion's own path-finder settings (PlayerEngine's default is off, so
// paths went around water or got stuck in it), and a companion that stays put in water for waterStuckSec (v0.37.1: 10 s) is put on dry
// ground before the mod's "get out of water" search starts (that search froze the server on 11-28 16:43).
let companionHubWater = {}
// v0.37: lava counts too (11-28 20:23 Alex stood in a nether lava lake: "물속" note, then burned to death)
function companionHubLavaAt(level, x, y, z) {
  return /lava/.test(companionHubTry(() => String(level.getBlock(x, y, z).id)) || '')
}
function companionHubLavaNear(level, x, y, z) {
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) if (companionHubLavaAt(level, x + dx, y + dy, z + dz)) return true
  return false
}
let companionHubLavaHot = {}, companionHubLavaTurn = 0
function companionHubLavaBelow(level, x, y, z, depth) {
  for (let k = 0; k < depth; k++) {
    let id = companionHubTry(() => companionHubShort(String(level.getBlock(x, y - k, z).id))) || ''
    if (id == 'lava') return true
    if (!(id == 'air' || id == 'cave_air' || id == 'void_air' || id == 'fire' || id == 'soul_fire')) return false
  }
  return false
}
function companionHubLavaRec(e) {
  let key = companionHubName(e).toLowerCase()
  return companionHubLavaHot[key] || (companionHubLavaHot[key] = { until: 0, avoid: [], seen: {}, dim: '', parkour: null, stops: [], told: 0 })
}
function companionHubLavaScan(server) {
  let on = companionHubCfg.lavaGuard !== false
  let list = companionHubNearby(server)
  if (!list.length) return
  let now = Date.now()
  let e = list[companionHubLavaTurn++ % list.length]
  let h = companionHubLavaRec(e)
  let level = e.level, dim = companionHubDim(e)
  let nether = /the_nether/.test(dim)
  if (h.dim != dim) { h.avoid = []; h.seen = {}; h.dim = dim }
  let x0 = Math.floor(e.x), y0 = Math.floor(e.y + 0.2), z0 = Math.floor(e.z), found = 0
  let solid = id => !(id == 'air' || id == 'cave_air' || id == 'void_air' || id == 'lava' || id == 'water' || id == 'fire' || id == 'soul_fire' || companionHubSoft.test(id))
  let near = 99
  if (on || String(companionHubCfg.fireResist || 'off') != 'off') {
    for (let dx = -5; dx <= 5 && found < 300; dx++) for (let dz = -5; dz <= 5 && found < 300; dz++) for (let dy = -3; dy <= 1; dy++) {
      let x = x0 + dx, y = y0 + dy, z = z0 + dz
      if (!companionHubLavaAt(level, x, y, z)) continue
      found++
      near = Math.min(near, Math.max(Math.abs(dx), Math.abs(dz), Math.abs(dy)))
      if (!on || !companionHubPosCls) continue
      ;[[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].forEach(d => {
        let nx = x + d[0], ny = y + d[1], nz = z + d[2], k = nx + ',' + ny + ',' + nz
        if (h.seen[k]) return
        let id = companionHubTry(() => companionHubShort(String(level.getBlock(nx, ny, nz).id))) || ''
        if (!id || !solid(id)) return
        h.seen[k] = 1
        h.avoid.push(new companionHubPosCls(nx, ny, nz))
      })
    }
  }
  if (found) h.until = now + 8000
  if (h.avoid.length > 1500) { h.avoid = h.avoid.slice(-1500); h.seen = {}; h.avoid.forEach(q => { h.seen[q.getX() + ',' + q.getY() + ',' + q.getZ()] = 1 }) }
  // the mod refills its "avoid breaking" list whenever a task starts or ends: put ours back when it is gone
  let extra = on && h.avoid.length ? companionHubTry(() => e.controller.getExtraBaritoneSettings()) : null
  if (extra && !companionHubTry(() => Boolean(extra.getBlocksToAvoidBreaking().contains(h.avoid[h.avoid.length - 1])))) h.avoid.forEach(q => companionHubTry(() => extra.avoidBlockBreak(q)))
  // no parkour jumps in the nether or near lava (put back as it was afterwards)
  let st = companionHubTry(() => e.controller.getBaritoneSettings())
  if (st) {
    let want = on && (nether || now < h.until)
    if (want && h.parkour === null) {
      let was = companionHubTry(() => st.allowParkour.value)
      if (was === null || was === undefined) was = companionHubTry(() => st.allowParkour.get())
      if (was !== null && was !== undefined && companionHubTry(() => { st.allowParkour.set(false); return true }) === true) h.parkour = Boolean(was)
    } else if (!want && h.parkour !== null) {
      let was = h.parkour
      h.parkour = null
      companionHubTry(() => st.allowParkour.set(was))
    }
  }
  // fire resistance (an option, off by default)
  let mode = String(companionHubCfg.fireResist || 'off')
  if (mode != 'off') {
    let burning = (companionHubTry(() => Number(e.getRemainingFireTicks())) || 0) > 0 || companionHubTry(() => Boolean(e.isOnFire())) === true
    let want = mode == 'always' || (mode == 'nether' && nether) || burning || (found > 0 && near <= 4)
    if (want) {
      let left = companionHubTry(() => Number(e.potionEffects.getDuration('minecraft:fire_resistance'))) || 0
      if (left < 300) companionHubTry(() => e.potionEffects.add('minecraft:fire_resistance', 700, 0, false, false))
    }
  }
}
function companionHubLavaEdgeTick(server) {
  if (companionHubCfg.lavaGuard === false) return
  let now = Date.now()
  companionHubNearby(server).forEach(e => {
    let dim = companionHubDim(e)
    let h = companionHubLavaRec(e)
    if (!/the_nether/.test(dim) && now >= h.until) return
    if (companionHubTry(() => Boolean(e.isInLava())) === true || companionHubTry(() => e.onGround()) !== true) return
    if (companionHubTry(() => Boolean(e.isPassenger())) === true) return
    let v = companionHubTry(() => e.getDeltaMovement())
    if (!v) return
    // v0.46.6: Vec3 has a field and a method x / y / z: Number(v.x) threw an NPE that no catch stops (12-05 03:52-04:48
    // "Error in 'ServerEvents.tick': null" 28 000 times, every tick in the nether) - always call the methods
    let vx = companionHubTry(() => Number(v.x())) || 0, vz = companionHubTry(() => Number(v.z())) || 0, vy = companionHubTry(() => Number(v.y())) || 0
    let sp = Math.sqrt(vx * vx + vz * vz)
    if (sp < 0.03) return
    let nx = vx / sp, nz = vz / sp
    let level = e.level
    let fy = Math.floor(e.y + 0.2), cx = Math.floor(e.x), cz = Math.floor(e.z)
    let ax = Math.floor(e.x + nx * 0.75), az = Math.floor(e.z + nz * 0.75)
    if (ax == cx && az == cz) return
    let danger = companionHubLavaAt(level, ax, fy, az) || companionHubLavaAt(level, ax, fy + 1, az) || companionHubLavaBelow(level, ax, fy - 1, az, 5)
    if (!danger) return
    companionHubTry(() => e.setDeltaMovement(0, vy, 0))
    let floor = companionHubTry(() => companionHubShort(String(level.getBlock(cx, fy - 1, cz).id))) || ''
    if (floor && !/^(air|cave_air|void_air|lava|fire|soul_fire)$/.test(floor)) companionHubTry(() => e.setPosition(cx + 0.5, e.y, cz + 0.5))
    h.stops = h.stops.filter(t => now - t[0] < 6000)
    h.stops.push([now, ax, fy, az])
    if (h.stops.length >= 20 && now - h.stops[0][0] >= 3500 && now - h.told > 60000) {
      h.told = now
      h.stops = []
      companionHubEvent({ kind: 'lavaEdge', name: companionHubName(e), x: ax, y: fy, z: az, dim: dim })
    }
  })
}
let companionHubWall = {}
function companionHubInWall(e) {
  let w = companionHubTry(() => e.isInWall())
  if (w === true || w === false) return w
  let level = e.level, x = Math.floor(e.x), y = Math.floor(e.y + 1.62), z = Math.floor(e.z)
  let id = companionHubTry(() => companionHubShort(String(level.getBlock(x, y, z).id))) || ''
  if (/_slab$|_stairs$|_fence|_wall$|_door$|_trapdoor$|_pane$|bars$|ladder|scaffolding|_leaves$/.test(id)) return false
  return companionHubTry(() => companionHubFree(level, x, y, z)) === 'solid'
}
function companionHubUnwall(level, x, y, z) {
  let ok = (nx, fy, nz) => companionHubStandable(level,nx,fy,nz) && !companionHubLavaNear(level,nx,fy,nz)
  for (let dy = 1; dy <= 4; dy++) if (companionHubTry(() => ok(x, y + dy, z)) === true) return [x + 0.5, y + dy, z + 0.5]
  for (let d = 1; d <= 6; d++) {
    for (let dx = -d; dx <= d; dx++) for (let dz = -d; dz <= d; dz++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) != d) continue
      for (let k = 0; k < 9; k++) {
        let fy = y + [0, 1, 2, -1, 3, -2, 4, 5, -3][k]
        if (companionHubTry(() => ok(x + dx, fy, z + dz)) === true) return [x + dx + 0.5, fy, z + dz + 0.5]
      }
    }
  }
  return null
}
function companionHubWallTick(server) {
  if (companionHubCfg.unwall === false) return
  let now = Date.now()
  companionHubCompanions(server).forEach(e => {
    let key = companionHubUuid(e) || companionHubName(e)
    if (companionHubTry(() => Boolean(e.isPassenger())) === true) return
    if (!companionHubInWall(e)) { delete companionHubWall[key]; return }
    let w = companionHubWall[key] || (companionHubWall[key] = { since: now, last: 0 })
    if (now - w.since < 900 || now - w.last < 2000) return
    let level = e.level, fx = Math.floor(e.x), fy = Math.floor(e.y + 0.2), fz = Math.floor(e.z)
    let to = companionHubUnwall(level, fx, fy, fz)
    if (!to) return
    companionHubTry(() => e.setPosition(to[0], to[1], to[2]))
    w.last = now; w.since = now
    companionHubEvent({ kind: 'unwall', name: companionHubName(e), from: [fx, fy, fz], to: to })
  })
}
// v0.47.1 (12-05 17:18:24, 13 s after the player joined: Noor had been saved in water; the mod's "get out of water"
// path search read a chunk not loaded yet and waited for the server thread, which waited for that search - the game
// froze for good, chat and quitting included). For the first 40 s after the player joins, a companion standing in
// water (in the player's dimension) is stopped and brought next to the player at once, where the ground is loaded.
let companionHubJoinPlayers = 0, companionHubJoinAt = 0, companionHubJoinMoved = {}
companionHubOnTick('join water', event => {
  if (companionHubTicks % 5 != 2 || companionHubCfg.joinDry === false) return
  let server = event.server
  let n = companionHubTry(() => Number(server.getPlayerList().getPlayers().size())) || 0
  if (n > companionHubJoinPlayers) { companionHubJoinAt = Date.now(); companionHubJoinMoved = {} }
  companionHubJoinPlayers = n
  if (!n || Date.now() - companionHubJoinAt > 40000) return
  let o = companionHubOwner(server)
  if (!o) return
  companionHubCompanions(server).forEach(e => {
    let name = companionHubName(e), key = name.toLowerCase()
    if (companionHubJoinMoved[key] || companionHubDim(e) != companionHubDim(o)) return
    let fx = Math.floor(e.x), fz = Math.floor(e.z)
    if (!(companionHubWetAt(e.level, fx, Math.floor(e.y + 0.2), fz) || companionHubWetAt(e.level, fx, Math.floor(e.y + 1.0), fz))) return
    companionHubJoinMoved[key] = true
    companionHubTry(() => e.controller.cancelUserTask())
    if (companionHubTp(server, e, o)) {
      companionHubEvent({ kind: 'joinDry', name: name, x: Math.floor(o.x), y: Math.floor(o.y), z: Math.floor(o.z) })
      companionHubTell(server, '§7[허브] ' + name + ': 물속에서 접속해서 옆으로 데려왔어요 (게임 멈춤 방지)§r')
    }
  })
})
function companionHubWaterTick(server) {
  companionHubSwimmers = []
  companionHubCompanions(server).forEach(e => {
    if (companionHubCfg.swimAssist !== false && !companionHubBaseGuardHand(companionHubName(e)) && companionHubTry(() => Boolean(e.isPassenger())) !== true) {
      let sx = Math.floor(e.x), sz = Math.floor(e.z)
      if (companionHubWetAt(e.level, sx, Math.floor(e.y + 0.2), sz) || companionHubWetAt(e.level, sx, Math.floor(e.y + 1.0), sz)) {
        let st = companionHubSwimTarget(server, e)
        if (st) companionHubSwimmers.push({ e: e, t: st })
      }
    }
    let key = companionHubUuid(e) || companionHubName(e)
    let w = companionHubWater[key] || (companionHubWater[key] = { swimSet: false, wetFrom: 0, x: e.x, y: e.y, z: e.z, outs: [], pauseUntil: 0 })
    if (!w.outs) { w.outs = []; w.pauseUntil = 0 }
    if (companionHubCfg.swim !== false && !w.swimSet) {
      let st = companionHubTry(() => e.controller.getBaritoneSettings())
      if (st && companionHubTry(() => { st.allowSwimming.set(true); return true }) === true) w.swimSet = true
    }
    if (companionHubCfg.waterOut === false) return
    // v0.37: sitting in a boat is not being stuck in water (11-28 20:30 the player asked them to ride along: they were
    // pulled out every 3 s, and the boat kept them, so the same note came again and again)
    if (companionHubTry(() => Boolean(e.isPassenger())) === true || companionHubTry(() => e.getVehicle()) ) { w.wetFrom = 0; w.x = e.x; w.y = e.y; w.z = e.z; return }
    let level = e.level
    let fx = Math.floor(e.x), fy = Math.floor(e.y + 0.2), fz = Math.floor(e.z)
    let lava = companionHubLavaAt(level, fx, fy, fz) || companionHubLavaAt(level, fx, fy + 1, fz)
    let wet = lava || companionHubWetAt(level, fx, fy, fz) || companionHubWetAt(level, fx, fy + 1, fz)
    if (!lava && wet && companionHubCfg.swimBoost !== false) {
      companionHubTry(() => e.potionEffects.add('minecraft:dolphins_grace', 60, 0, false, false))
      let fol = (companionHubCfg.following || []).some(n => String(n).toLowerCase() == companionHubName(e).toLowerCase())
      let o = fol ? companionHubOwner(server) : null
      if (o && companionHubDim(o) == companionHubDim(e) && o.y > e.y + 1 && companionHubDist(o, e) < 48 && companionHubWetAt(level, fx, Math.floor(e.y + 1.6), fz)) {
        companionHubTry(() => { let v = e.getDeltaMovement(); e.setDeltaMovement(v.x(), Math.max(Number(v.y()), 0.12), v.z()); return true })
      }
    }
    // v0.38.3: drowning - the air runs out with the head under water: up at once, whatever it is doing or following
    // (11-29 00:40 Noor drowned four times in a row diving for its own things, Alex drowned in the sea; the stuck rule
    // never fired because they kept moving)
    if (!lava && companionHubCfg.drownSave !== false) {
      let eyeY = Math.floor(e.y + 1.6)
      let air = companionHubWetAt(level, fx, eyeY, fz) ? companionHubTry(() => Number(e.getAirSupply())) : null
      let maxAir = companionHubTry(() => Number(e.getMaxAirSupply())) || 300
      if (air !== null && !isNaN(air) && air < maxAir * 0.4) {
        let now = Date.now()
        if (now - (w.drownAt || 0) < 2500) return
        w.drownAt = now
        let dry = companionHubDryLand(level, fx, fy, fz, 10), onLand = Boolean(dry)
        if (!dry) dry = companionHubSurface(level, fx, fy, fz)
        if (!dry) return
        companionHubTry(() => e.setPosition(dry[0], dry[1], dry[2]))
        companionHubTry(() => e.setAirSupply(maxAir))
        w.wetFrom = 0; w.x = dry[0]; w.y = dry[1]; w.z = dry[2]
        companionHubEvent({ kind: 'dryOut', name: companionHubName(e), from: [fx, fy, fz], to: dry, why: 'drown', air: air, dry: onLand, pause: false })
        return
      }
    }
    // v0.42: treading water in one spot for 3 s -> onto dry land at once. PlayerEngine's own check (UnstuckChain
    // checkStuckInWater, read in the 1.4.0 jar: feet block is water, not on the ground, air full = head above the
    // water, < 0.75 blocks in x and in z over its last 100 positions) starts GetOutOfWaterTask, whose shore search reads
    // unloaded chunks off the server thread and froze the game for good (12-03 18:40:30 Noor after 3 min of going in
    // and out of the water by the base; 11-27 and 11-28 the same). This runs first: no pause, no follower exception.
    if (!lava && companionHubCfg.underwaterSave !== false) {
      let feetWet = companionHubWetAt(level, fx, Math.floor(e.y), fz)
      let air2 = feetWet ? companionHubTry(() => Number(e.getAirSupply())) : null
      let max2 = companionHubTry(() => Number(e.getMaxAirSupply())) || 300
      let floating = feetWet && !companionHubOnGround(e) && air2 !== null && !isNaN(air2) && air2 >= max2
      if (floating) {
        let now = Date.now()
        if (!w.uFrom || Math.abs(e.x - w.ux) > 0.6 || Math.abs(e.z - w.uz) > 0.6) { w.uFrom = now; w.ux = e.x; w.uz = e.z }
        else if (now - w.uFrom >= Math.max(1500, Math.min(4500, Number(companionHubCfg.underwaterSec || 3) * 1000))) {
          w.uFrom = 0
          let dry2 = companionHubDryLand(level, fx, fy, fz, 12)
          if (dry2) {
            companionHubTry(() => e.setPosition(dry2[0], dry2[1], dry2[2]))
            w.wetFrom = 0; w.x = dry2[0]; w.y = dry2[1]; w.z = dry2[2]
            w.uOuts = (w.uOuts || []).filter(t => now - t < 90000)
            w.uOuts.push(now)
            companionHubEvent({ kind: 'dryOut', name: companionHubName(e), from: [fx, fy, fz], to: dry2, why: 'under', dry: true, again: w.uOuts.length >= 3, pause: false })
            if (w.uOuts.length >= 3) w.uOuts = []
            return
          }
        }
      } else w.uFrom = 0
    }
    let far = Math.sqrt((e.x - w.x) * (e.x - w.x) + (e.z - w.z) * (e.z - w.z) + (e.y - w.y) * (e.y - w.y))
    if (!lava && (!wet || far > 1.5)) { w.wetFrom = wet ? Date.now() : 0; w.x = e.x; w.y = e.y; w.z = e.z; return }
    // v0.37.1: following a player who is in the water / in a boat close by: it is with the player, not stuck
    if (!lava) {
      let p = companionHubOwner(server)
      let fol = (companionHubCfg.following || []).indexOf(companionHubName(e).toLowerCase()) >= 0
      if (p && fol && companionHubDist(e, p) <= 10) {
        let pw = companionHubTry(() => Boolean(p.isPassenger())) === true || companionHubWetAt(level, Math.floor(p.x), Math.floor(p.y + 0.2), Math.floor(p.z)) || companionHubWetAt(level, Math.floor(p.x), Math.floor(p.y) - 1, Math.floor(p.z))
        if (pw) { w.wetFrom = Date.now(); w.x = e.x; w.y = e.y; w.z = e.z; return }
      }
    }
    // v0.37: a companion that goes straight back into the same water (its job is there, or it swims after the player)
    // is left alone for 3 minutes after the third time within a minute (11-28 20:42 Steve was moved 20 times in 2 min)
    if (!lava && Date.now() < w.pauseUntil) return
    if (!w.wetFrom) { w.wetFrom = Date.now(); w.x = e.x; w.y = e.y; w.z = e.z; if (!lava) return }
    let stuckMs = Math.max(3, Math.min(120, Number(companionHubCfg.waterStuckSec || 10))) * 1000
    if (Date.now() - w.wetFrom < (lava ? (companionHubCfg.lavaGuard !== false ? 0 : 400) : stuckMs)) return
    w.wetFrom = 0
    let dry = companionHubDryLand(level, fx, fy, fz, lava ? 12 : 8)
    if (!dry) return
    companionHubTry(() => e.setPosition(dry[0], dry[1], dry[2]))
    if (lava) { companionHubTry(() => e.clearFire()); companionHubTry(() => e.setRemainingFireTicks(0)) }
    w.x = dry[0]; w.y = dry[1]; w.z = dry[2]
    let now = Date.now()
    w.outs = w.outs.filter(o => now - o[0] < 60000 && Math.abs(o[1] - fx) <= 6 && Math.abs(o[2] - fz) <= 6)
    w.outs.push([now, fx, fz])
    let pause = !lava && w.outs.length >= 3
    if (pause) { w.pauseUntil = now + 180000; w.outs = [] }
    companionHubEvent({ kind: 'dryOut', name: companionHubName(e), from: [fx, fy, fz], to: dry, why: lava ? 'lava' : 'stuck', pause: pause })
  })
}
// v0.36: looking after each other without being asked (no model call). 11-27 they kept asking Ari for torches in the
// dark; nobody noticed when the player ran out of food. Every 2 s:
//  - torch: the player stands in the dark underground (no sky, light <= 3) and a companion within 6 blocks carries
//    torches (or coal / charcoal + a stick: it makes 4) -> it puts one on the floor right next to the player
//    (every 6 s at most; never in a protected place, never on a block that is not solid). A companion working alone in
//    pitch dark (light <= 1) lights its own spot every 20 s.
//  - food: the player is hungry (food <= 6) and carries nothing to eat -> the nearest companion within 8 with food gives
//    some of its best (every 2 min).
//  - torches for the player: underground, the player has none left, a companion within 8 has 8+ -> half of them
//    (at most 16, every 5 min).
// Switches autoTorch / feedPlayer / supplyTorch.
// v0.36.2 / v0.36.3: picking things up along the way. The AI decides (hub command follow_grab <what …>, op 'grab'
// {name, to, blocks: [regex sources], mobs: [entity ids], label}); grabAlong (off by default) adds exposed ores by itself.
// A follower within 10 blocks of the player, not on another hub hand, looks every 6 s:
//  - blocks within 6 (exposed to air / water; logs only from trees, never a log wall; sugar cane / bamboo / cactus
//    only above the bottom block; never in a protected place or what a player placed; ores only with a good enough
//    pickaxe) -> the block hand takes that one cell (quiet) and it follows again; the next one 2 s later
//  - animals within 10 (adult, not a pet / named, not in a protected place, at least 2 of that kind left within 16)
//    -> KillEntityTask, the drops lying around the spot go into its pockets, then it follows again (20 s at most)
// The player more than 16 blocks away -> it stops and catches up. A companion that stops following stops picking.
let companionHubAlong = {}
let companionHubGrabs = {}
let companionHubHunts = []
let companionHubAlongOre = '^(deepslate_)?(coal|iron|copper|gold|redstone|lapis|diamond|emerald)_ore$|^nether_(quartz|gold)_ore$|^ancient_debris$'
function companionHubGrabSpec(key) {
  let g = companionHubGrabs[key]
  if (g && !g.res) g.res = (g.blocks || []).map(src => companionHubTry(() => new RegExp(String(src)))).filter(Boolean)
  if (g) return g
  if (companionHubCompany(key)) return null
  if (companionHubCfg.grabAlong !== true) return null
  return { res: [new RegExp(companionHubAlongOre)], mobs: [], label: 'ores', auto: true }
}
function companionHubGrabBlockOk(level, dim, x, y, z, id, e) {
  let open = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(o => {
    let n = companionHubTry(() => companionHubShort(String(level.getBlock(x + o[0], y + o[1], z + o[2]).id))) || ''
    return n == 'air' || n == 'cave_air' || n == 'water' || companionHubSoft.test(n)
  })
  if (!open || companionHubProtected(dim, x, y, z) || companionHubBuilt(dim, x, y, z)) return false
  if (/_(log|stem|wood|hyphae)$/.test(id) && !companionHubTreeLog(level, x, y, z, id, null)) return false
  if (/^(sugar_cane|bamboo|cactus|kelp_plant|kelp)$/.test(id)) {
    let below = companionHubTry(() => companionHubShort(String(level.getBlock(x, y - 1, z).id))) || ''
    let above = companionHubTry(() => companionHubShort(String(level.getBlock(x, y + 1, z).id))) || ''
    if (below != id && !(id == 'kelp' && below == 'kelp_plant')) return false   // leave the bottom so it grows back
    if (above == id || (id == 'kelp_plant' && above == 'kelp')) return false   // from the top down (nothing pops off)
  }
  if (/_ore$|^ancient_debris$/.test(id) && !companionHubDropFor(e, id)[0]) return false
  return true
}
let companionHubAlongDigs = []
function companionHubToolFor(id) {
  if (/_leaves$|_wart_block$|^hay_block$/.test(id)) return 'hoe'
  if (companionHubLogRe.test(id) || /_planks$|^(bamboo_block|mushroom_stem)$/.test(id)) return 'axe'
  if (/^(dirt|coarse_dirt|grass_block|sand|red_sand|gravel|clay|mud|soul_sand|soul_soil|snow_block|snow|podzol|mycelium|rooted_dirt|farmland)$/.test(id)) return 'shovel'
  return 'pickaxe'
}
function companionHubToolSpeed(id, kind) {
  if (!id || !new RegExp('_' + kind + '$').test(id)) return 1
  return /^golden_/.test(id) ? 12 : /^wooden_/.test(id) ? 2 : /^stone_/.test(id) ? 4 : /^iron_/.test(id) ? 6 : /^diamond_/.test(id) ? 8 : /^netherite_/.test(id) ? 9 : 6
}
// vanilla: hardness x 1.5 s with the right tool / its speed, x 5 s with a wrong tool on blocks that need one
function companionHubDigMs(level, x, y, z, id, tool, kind) {
  if (!companionHubBlockPos) companionHubBlockPos = Java.loadClass('net.minecraft.core.BlockPos')
  let pos = new companionHubBlockPos(x, y, z)
  let hard = companionHubTry(() => Number(level.getBlockState(pos).getDestroySpeed(level, pos)))
  if (hard === null || isNaN(hard) || hard < 0) hard = kind=='shovel'?0.5:1.5
  let sp = tool.speed
  let needs = kind == 'pickaxe'
  let ms = sp > 1 ? hard * 1500 / sp : hard * (needs ? 5000 : 1500)
  return Math.max(250, Math.min(9000, Math.round(ms)))
}
function companionHubAlongDigEnd(server, j, state, reason) {
  let e = companionHubByName(server, j.name)
  if (e) {
    if (!companionHubBlockPos) companionHubBlockPos = Java.loadClass('net.minecraft.core.BlockPos')
    companionHubTry(() => e.level.destroyBlockProgress(Number(e.getId()), new companionHubBlockPos(j.x, j.y, j.z), -1))
    if (j.walking) companionHubTry(() => e.controller.cancelUserTask())
    companionHubFollowAgain(e, j.to)
  }
  let a = companionHubAlong[j.name.toLowerCase()]
  if (a) a.at = Date.now()
  companionHubEvent({ kind: 'along', name: j.name, state: state, block: j.id, got: j.got || {}, reason: reason || '' })
  return false
}
function companionHubAlongDigTick(server) {
  if (!companionHubAlongDigs.length) return
  let owner = companionHubOwner(server)
  let leash = Math.max(12, Number(companionHubCfg.grabLeash || 40))
  companionHubAlongDigs = companionHubAlongDigs.filter(j => {
    let e = companionHubByName(server, j.name)
    if (!e) return false
    if (!owner || companionHubDim(e) != companionHubDim(owner) || companionHubDist(e, owner) > leash) return companionHubAlongDigEnd(server, j, 'stopped', 'the player went on')
    let level = e.level
    let b = companionHubTry(() => level.getBlock(j.x, j.y, j.z))
    let now = companionHubTry(() => companionHubShort(String(b.id))) || ''
    if (now != j.id) return companionHubAlongDigEnd(server, j, 'stopped', 'the block is gone')
    let dx = e.x - (j.x + 0.5), dz = e.z - (j.z + 0.5), side = Math.sqrt(dx * dx + dz * dz), up = j.y + 0.5 - e.y
    if (j.state == 'walk') {
      if (side <= 4.2 && up >= -2.5 && up <= 3.2) {   // a player's reach
        if (j.walking) { companionHubTry(() => e.controller.cancelUserTask()); j.walking = false }
        let kind = companionHubToolFor(j.id)
        let ore = companionHubOreDrop[j.id.replace(/^deepslate_/, '')]
        let tool = companionHubTool(e,kind,ore ? ore[1] : 0)
        companionHubSelectTool(e,tool)
        j.ms = companionHubDigMs(level, j.x, j.y, j.z, j.id, tool, kind)
        j.state = 'dig'; j.from = Date.now(); j.hitAt = 0; j.stage = -1
        return true
      }
      if (Date.now() - j.started > 20000) return companionHubAlongDigEnd(server, j, 'stopped', 'could not get to it')
      if (!j.walking || (companionHubBusy(e) === false && Date.now() - (j.walkAt || 0) > 3000)) {
        let al = side || 1, sx = Math.round(dx / al), sz = Math.round(dz / al)
        if (!sx && !sz) sx = 1
        j.walking = true; j.walkAt = Date.now()
        if (companionHubGoXZ) companionHubTry(() => { let t = new companionHubGoXZ(j.x + sx, j.z + sz); companionHubSoftWalk(e, t); e.controller.runUserTask(t) })
      }
      return true
    }
    // digging: face it, swing, the cracks grow with the time
    let a = companionHubFaceAngles(e, j.x + 0.5, j.y + 0.5, j.z + 0.5)
    companionHubTurn(e, a[0], a[1], 40)
    let t = Date.now() - j.from
    if (!companionHubHandEnum) companionHubHandEnum = companionHubTry(() => Java.loadClass('net.minecraft.world.InteractionHand')) || null
    if (Date.now() - j.hitAt > 280 && companionHubHandEnum) { j.hitAt = Date.now(); companionHubTry(() => e.swing(companionHubHandEnum.MAIN_HAND, true)) }
    let stage = Math.min(9, Math.floor(10 * t / j.ms))
    if (stage != j.stage) {
      j.stage = stage
      if (!companionHubBlockPos) companionHubBlockPos = Java.loadClass('net.minecraft.core.BlockPos')
      companionHubTry(() => level.destroyBlockProgress(Number(e.getId()), new companionHubBlockPos(j.x, j.y, j.z), stage))
    }
    if (t < j.ms) return true
    if (companionHubCfg.blockFx !== false) companionHubTry(() => companionHubBreakFx(e, level, j.x, j.y, j.z, b, false))
    j.got = {}
    if (!companionHubHarvestBlock(e,b,j.id,j.got)) return companionHubAlongDigEnd(server, j, 'stopped', 'could not harvest this block')
    return companionHubAlongDigEnd(server, j, 'done', '')
  })
}
companionHubOnTick('along dig', event => {
  if (!companionHubAlongDigs.length || companionHubTicks % 4 != 1) return
  companionHubAlongDigTick(event.server)
})
function companionHubAlongTick(server) {
  let owner = companionHubOwner(server)
  if (!owner) return
  let now = Date.now(), pdim = companionHubDim(owner)
  // v0.36.4: how far it may get from the player while picking (cfg grabLeash, 40; it starts within half of that)
  let leash = Math.max(12, Number(companionHubCfg.grabLeash || 40)), reach = Math.max(10, Math.floor(leash / 2))
  // jobs whose player went on: stop, catch up
  companionHubBlockJobs = companionHubBlockJobs.filter(j => {
    if (!j.along) return true
    let e = companionHubByName(server, j.name)
    if (e && companionHubDim(e) == pdim && companionHubDist(e, owner) <= leash) return true
    return companionHubBlocksEnd(server, j, 'stopped', 'the player went on')
  })
  // v0.61.0: a tree felled on the way stops when the player went on
  companionHubChops = companionHubChops.filter(j => {
    if (!j.along) return true
    let e = companionHubByName(server, j.name)
    if (e && companionHubDim(e) == pdim && companionHubDist(e, owner) <= leash) return true
    return companionHubChopEnd(server, j, 'the player went on')
  })
  companionHubHunts = companionHubHunts.filter(h => {
    let e = companionHubByName(server, h.name)
    if (!e) return false
    let dead = companionHubTry(() => h.mob.isAlive()) === false || companionHubTry(() => h.mob.isRemoved()) === true
    if (dead && !h.deadAt) { h.deadAt = now; return true }   // the drops land this tick: take them on the next one
    let far = companionHubDim(e) != pdim || companionHubDist(e, owner) > leash
    if (!h.deadAt && !far && now < h.until) return true
    let got = {}
    if (h.deadAt) companionHubTry(() => e.level.getEntitiesWithin(h.box).forEach(it => {
      if (String(it.type) != 'minecraft:item' || companionHubIsJunk(it)) return
      let st = companionHubTry(() => it.item)
      if (!st || st.isEmpty()) return
      let id = companionHubShort(st.id), n = Number(st.count)
      companionHubPut(e, [st.copy()])
      companionHubTry(() => it.discard())
      got[id] = (got[id] || 0) + n
    }))
    let cur = companionHubTry(() => e.controller.getUserTaskChain().getCurrentTask())
    if (cur && (cur === h.task || (companionHubKillCls && companionHubTry(() => cur instanceof companionHubKillCls) === true))) companionHubTry(() => e.controller.cancelUserTask())
    companionHubFollowAgain(e, h.to)
    let a = companionHubAlong[h.name.toLowerCase()]
    if (a && h.deadAt) a.at = now - 4000
    companionHubEvent({ kind: 'along', name: h.name, state: h.deadAt ? 'done' : 'stopped', block: h.mobId, mob: true, got: got, reason: h.deadAt ? '' : far ? 'the player went on' : 'took too long' })
    return false
  })
  let following = companionHubCfg.following || []
  companionHubCompanions(server).forEach(e => {
    let name = companionHubName(e), key = name.toLowerCase()
    if (pdim==companionHubCavern) return
    let spec = companionHubGrabSpec(key)
    if (!spec || following.indexOf(key) < 0 || companionHubHandsBusy(key) || companionHubHunts.some(h => h.name == name) || companionHubAlongDigs.some(j => j.name == name) || companionHubChops.some(j => j.name.toLowerCase() == key)) return
    if (companionHubDim(e) != pdim || companionHubDist(e, owner) > reach) return
    let a = companionHubAlong[key] || (companionHubAlong[key] = { at: 0 })
    if (now - a.at < 6000) return
    a.at = now
    let level = e.level, ex = Math.floor(e.x), ey = Math.floor(e.y + 0.2), ez = Math.floor(e.z)
    // animals first (they walk off), then blocks
    if (spec.mobs && spec.mobs.length && companionHubKillCls) {
      let all = [], best = null, bd = 99
      companionHubTry(() => level.getEntitiesWithin(e.boundingBox.inflate(20)).forEach(m => { if (m.living && !m.player) all.push(m) }))
      all.forEach(m => {
        let id = String(m.type)
        if (companionHubShort(id) == 'phantom') return
        if (spec.mobs.indexOf(id) < 0 && spec.mobs.indexOf(companionHubShort(id)) < 0) return
        if (companionHubTry(() => Boolean(m.isBaby())) === true || companionHubIsPet(m) || companionHubFarmAnimal(m)) return
        if (companionHubProtected(pdim, Math.floor(m.x), Math.floor(m.y), Math.floor(m.z))) return
        let d = companionHubDist(e, m)
        if (d > 14 || d >= bd) return
        let same = all.filter(o => String(o.type) == id && o !== m && companionHubTry(() => Boolean(o.isBaby())) !== true).length
        if (same < 2) return   // never the last two of a kind around here
        best = m; bd = d
      })
      if (best) {
        let t = new companionHubKillCls(best)
        if (companionHubTry(() => { e.controller.runUserTask(t); return true }) === true) {
          companionHubHunts.push({ name: name, mob: best, mobId: companionHubShort(String(best.type)), task: t, to: String(owner.username), until: now + 30000, box: companionHubTry(() => best.boundingBox.inflate(4)) })
          return
        }
      }
    }
    if (!spec.res || !spec.res.length) return
    let best = null, bd = 99
    for (let dx = -8; dx <= 8; dx++) for (let dy = -3; dy <= 6; dy++) for (let dz = -8; dz <= 8; dz++) {
      let d = Math.abs(dx) + Math.abs(dy) + Math.abs(dz)
      if (d >= bd) continue
      let x = ex + dx, y = ey + dy, z = ez + dz
      let id = companionHubTry(() => companionHubShort(String(level.getBlock(x, y, z).id))) || ''
      if (!id || id == 'air' || id == 'cave_air' || !spec.res.some(r => r.test(id))) continue
      if (!companionHubGrabBlockOk(level, pdim, x, y, z, id, e)) continue
      best = [x, y, z, id]; bd = d
    }
    if (!best) return
    // v0.61.0: a log = the whole tree from its bottom log (the felling hand); anything else is dug like a player digs
    if (companionHubLogRe.test(best[3]) && companionHubCfg.hubChop !== false) {
      let sp = best[3].replace(/^stripped_/, '')
      companionHubChops = companionHubChops.filter(j => j.name.toLowerCase() != key)
      companionHubChops.push({ id: now, name: name, re: new RegExp('^' + sp + '$'), n: 1, force: false, state: 'find', got: {}, logs: 0, trees: 0, skip: {}, tree: null, walking: false, walkFrom: 0, chopUntil: 0, started: now, along: String(owner.username) })
      return
    }
    companionHubTry(() => e.controller.cancelUserTask())
    companionHubAlongDigs.push({ name: name, x: best[0], y: best[1], z: best[2], id: best[3], to: String(owner.username), state: 'walk', started: now, walking: false })
  })
}
// v0.36.5: sorting the base chests (창고 정리, op 'sort' / model sort_chests / chat !창고정리): a companion walks to the
// base's chests, then every item goes into the chest that already holds the most of it (stacks merged, each chest's
// partial stacks put together). Companions' own chests and the free / junk chests are left as they are.
let companionHubSorts = []
function companionHubSortStart(server, op) {
  let e = companionHubByName(server, op.name)
  let fail = r => companionHubEvent({ kind: 'sort', op: Number(op.id), name: String(op.name), ok: false, reason: r })
  if (!e) return fail('not found')
  let dim = companionHubDim(e), best = null, bd = 1e9
  ;(companionHubCfg.protect || []).forEach(z => {
    if (z.dim && z.dim != dim) return
    let d = Math.hypot(e.x - z.x, e.z - z.z)
    if (d < bd) { bd = d; best = z }
  })
  let center = best && bd < 96 ? { x: best.x + 0.5, y: best.y, z: best.z + 0.5, r: Number(best.r || 10) + 6 } : { x: e.x, y: e.y, z: e.z, r: 12 }
  // v0.58.0: asked while the player stands among chests (the storage room): those chests, wherever the base marker is
  let owner = companionHubOwner(server)
  if (owner && companionHubDim(owner) == dim && Math.hypot(owner.x - e.x, owner.z - e.z) < 64 && (companionHubChests(owner.level, owner.x, owner.y, owner.z, 8) || []).length >= 2) center = { x: owner.x, y: owner.y, z: owner.z, r: 12 }
  // v0.43: by kind (op.byKind from the hub, with the kinds' patterns and the chests named by sign / label)
  let kinds=companionHubArr(op.kinds).map(pair=>companionHubStrs(pair))
  let byKind = Boolean(op.reclass) || (Boolean(op.byKind) && companionHubCfg.sortByKind !== false && kinds.length > 0)
  let jo = { id: Number(op.id), name: companionHubName(e), center: center, until: Date.now() + 120000, walking: false, walkAt: 0, byKind: byKind,
    kinds: kinds, pins: companionHubArr(op.pins).map(p=>companionHubArr(p)), minSlots: Number(op.minSlots || 3), make: op.make !== false, maxNew: Math.max(0, Math.min(8, Number(op.maxNew === undefined ? 4 : op.maxNew))) }
  jo.reclass=op.reclass===true
  let list = companionHubSortable(e.level, center, String(op.name), jo)
  if (list.length < (byKind ? 1 : 2)) return fail(byKind ? 'no chest to sort here' : 'fewer than two chests to sort here')
  jo.tx = list[0].x; jo.tz = list[0].z
  companionHubSorts = companionHubSorts.filter(j => j.name.toLowerCase() != String(op.name).toLowerCase())
  companionHubSorts.push(jo)
  companionHubTell(server, '§7[허브] ' + companionHubName(e) + ': 창고 정리하러 가요 (상자 ' + list.length + '개' + (byKind ? ' · 종류별' : '') + ')§r')
}
function companionHubSortable(level, center, name, j) {
  let free=companionHubArr(companionHubCfg.freeChests), own=companionHubArr(companionHubCfg.ownChests)
  let signed=companionHubArr(companionHubCfg.sunDeposit)
  let homes=j && j.byKind && !j.reclass?companionHubHomeBoxes(String(level.dimension)):{}
  let expand=Object.keys(homes).length || (signed.length && String(level.dimension)=='minecraft:overworld')
  let range=expand?Math.max(24,center.r):center.r
  return (companionHubChests(level, center.x, center.y, center.z, range) || []).filter(c => {
    if (c.d>center.r && !companionHubProtected(String(level.dimension),c.x,c.y,c.z)) {
      let mate=companionHubTry(()=>companionHubChestMate(level,c.x,c.y,c.z))
      let matches=p=>companionHubAtBox(c,p) || (mate && p[0]==mate[0] && p[1]==mate[1] && p[2]==mate[2])
      let lab=companionHubChestLab(level,c,j||{})
      if (!companionHubIsHome(homes,c,mate,lab) && !companionHubArr(companionHubCfg.sunGeneral).some(matches) &&
          !(signed.some(matches) && lab)) return false
    }
    if (own.some(o => companionHubChestMatches(level,c,o))) return false
    // v0.43: a chest the player named for something that is not a kind ("포션", "스티브 꺼") stays as it is; a junk / free
    // chest named "잡동사니" is the misc chest when sorting by kind
    let pin = j && j.byKind ? companionHubUnitPin(level, j, c) : ''
    if (pin == 'keep') return false
    if (!pin && free.some(o => companionHubChestMatches(level,c,o))) return false
    return true
  })
}
// v0.43: the kind the hub pinned to a chest (from its sign or the name typed in the hub): the remembered chest of a
// double chest sits on one half, so the half next to it counts too (an exact hit wins)
function companionHubSortPin(j, c, level) {
  let pins = j.pins || [], near = ''
  for (let i = 0; i < pins.length; i++) {
    let p = pins[i]
    if (Number(p[1]) != c.y) continue
    let d = Math.abs(Number(p[0]) - c.x) + Math.abs(Number(p[2]) - c.z)
    if (d == 0) return String(p[3] || '')
    if (d == 1 && !near && companionHubChestMatches(level,c,p)) near = String(p[3] || '')
  }
  return near
}
// v0.58.0: a chest's group for the sort: the hub's pin (a kind, "keep", or "#name" typed in the hub), else its sign
// read now (a name the hub's list knows, or item names); the groups met are kept in j.labs
function companionHubUnitPin(level, j, c) {
  let p = companionHubSortPin(j, c, level)
  if (p && p.charAt(0) != '#') return p
  if (!p && companionHubCfg.chestSigns === false) return ''
  let lab = p ? companionHubLabelOf(p.slice(1)) : companionHubChestLab(level, c, j)
  if (p && lab && lab.nameOnly && companionHubLabelKeeps(lab, c.be)) return 'keep'
  if (!lab) return p ? 'keep' : (companionHubChestSign(level, c.x, c.y, c.z) ? 'keep' : '')
  if (lab.keep) return 'keep'
  if (lab.misc && !lab.ms.length) return 'misc'
  j.labs = j.labs || {}
  j.labs[lab.key] = lab
  return lab.key
}
function companionHubSortNow(e, j) {
  let list = companionHubSortable(e.level, j.center, j.name)
  let size = c => companionHubTry(() => Number(c.be.getContainerSize())) || 0
  // how much of each item each chest holds
  let most = {}
  list.forEach((c, ci) => {
    let n = size(c), cnt = {}
    for (let i = 0; i < n; i++) { let st = companionHubTry(() => c.be.getItem(i)); if (st && !st.isEmpty()) { let id = companionHubShort(st.id); cnt[id] = (cnt[id] || 0) + Number(st.count) } }
    Object.keys(cnt).forEach(id => { if (!most[id] || cnt[id] > most[id].n) most[id] = { ci: ci, n: cnt[id] } })
  })
  let moved = {}, total = 0
  list.forEach((c, ci) => {
    let n = size(c)
    for (let i = 0; i < n; i++) {
      let st = companionHubTry(() => c.be.getItem(i))
      if (!st || st.isEmpty()) continue
      let id = companionHubShort(st.id), t = most[id]
      if (!t || t.ci == ci) continue
      let part = st.copy()
      let k = companionHubIntoChest(list[t.ci].be, part)
      if (k <= 0) continue
      st.shrink(k)
      if (st.isEmpty()) companionHubTry(() => c.be.setItem(i, companionHubEmpty))
      moved[id] = (moved[id] || 0) + k; total += k
    }
    companionHubTry(() => c.be.setChanged())
  })
  // each chest: partial stacks of the same item put together, sorted by name
  list.forEach(c => {
    let n = size(c), stacks = []
    for (let i = 0; i < n; i++) { let st = companionHubTry(() => c.be.getItem(i)); if (st && !st.isEmpty()) { stacks.push(st.copy()); companionHubTry(() => c.be.setItem(i, companionHubEmpty)) } }
    stacks.sort((a, b) => companionHubShort(a.id) < companionHubShort(b.id) ? -1 : 1)
    stacks.forEach(st => {
      companionHubIntoChest(c.be, st)
      if (!st.isEmpty() && companionHubBlockCls) companionHubTry(() => companionHubBlockCls.popResource(e.level, c.be.getBlockPos().above(), st))
    })
    companionHubTry(() => c.be.setChanged())
  })
  return { moved: moved, total: total, chests: list.length }
}
function companionHubSortKinds(e, j) {
  let level = e.level
  j.labAt={}; j.labs={}
  let list = companionHubSortable(level, j.center, j.name, j)
  let room=companionHubWarehouse(level,j,companionHubChestGroups(level,list))
  if (room.active || j.reclass) return companionHubWarehouseSort(room,j)
  let size = c => companionHubTry(() => Number(c.be.getContainerSize())) || 0
  let units = companionHubChestGroups(level,list).map(cells => ({ cells: cells, pin: '', kind: '', cap: 0, before: {}, has: {} }))
  let res = (j.kinds || []).map(k => [String(k[0]), new RegExp(String(k[1]))])
  let kindOf0 = id => { for (let i = 0; i < res.length; i++) if (res[i][1].test(id)) return res[i][0]; return 'misc' }
  // v0.58.0: an item goes to the chest whose sign fits it best (most specific), else to its kind
  let kindMemo = {}
  let kindOf = (id, st) => {
    if (kindMemo[id] !== undefined) return kindMemo[id]
    let best = '', br = 1e9
    Object.keys(j.labs || {}).forEach(k => { let r = companionHubLabelHit(j.labs[k], id, st); if (r > 0 && r < br) { br = r; best = k } })
    return (kindMemo[id] = best || kindOf0(id))
  }
  let pool = []
  units.forEach((u, ui) => {
    u.cells.forEach(c => {
      u.cap += size(c)
      let p = companionHubUnitPin(level, j, c)
      if (p && !u.pin) u.pin = p
      let n = size(c)
      for (let i = 0; i < n; i++) {
        let st = companionHubTry(() => c.be.getItem(i))
        if (!st || st.isEmpty()) continue
        let id = companionHubShort(st.id), k = kindOf(id, st)
        pool.push({ st: st.copy(), id: id, kind: k, origin:ui })
        u.before[id] = (u.before[id] || 0) + Number(st.count)
        u.has[k] = (u.has[k] || 0) + Number(st.count)
        companionHubTry(() => c.be.setItem(i, companionHubEmpty))
      }
    })
    if (u.pin == 'keep') u.pin = ''
    u.kind = u.pin
  })
  let made = 0, folded = [], lackLeft = 0, mixed = 0, woodUsed = {}
  try {
    pool.sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    // how many slots each kind needs (stacks merged)
    let need = {}, sum = {}
    pool.forEach(p => {
      if (p.st.isEmpty()) return
      let max = companionHubTry(() => Number(p.st.getMaxStackSize())) || 64
      if (max <= 1) { need[p.kind] = (need[p.kind] || 0) + 1; return }
      let s0 = sum[p.id] || (sum[p.id] = { n: 0, max: max, kind: p.kind })
      s0.n += Number(p.st.count)
    })
    Object.keys(sum).forEach(id => { let s0 = sum[id]; need[s0.kind] = (need[s0.kind] || 0) + Math.ceil(s0.n / s0.max) })
    let pinned = {}
    units.forEach(u => { if (u.pin) pinned[u.pin] = true })
    // v0.58.0: chests signed by the player with a "기타" one among them: everything without a sign of its own goes there
    let signMisc = pinned.misc && Object.keys(j.labs || {}).length > 0
    // small kinds go with misc (a whole chest for 5 feathers is no help)
    Object.keys(need).forEach(k => {
      if (k == 'misc' || pinned[k] || (need[k] >= j.minSlots && !signMisc)) return
      need.misc = (need.misc || 0) + need[k]; folded.push(k); delete need[k]
    })
    let fold = k => folded.indexOf(k) >= 0 ? 'misc' : k
    let target = {}
    units.forEach((u, ui) => { if (u.kind) (target[u.kind] = target[u.kind] || []).push(ui) })
    let capOf = k => (target[k] || []).reduce((s1, ui) => s1 + units[ui].cap, 0)
    let order = Object.keys(need).sort((a, b) => (a == 'misc' ? 1 : 0) - (b == 'misc' ? 1 : 0) || need[b] - need[a])
    let lack = {}
    order.forEach(k => {
      while (capOf(k) < need[k]) {
        let left = need[k] - capOf(k), best = -1, bs = -1e9
        units.forEach((u, ui) => {
          if (u.kind) return
          let sc = (u.has[k] || 0) * 1000 + (left > 27 ? u.cap : -u.cap)
          if (sc > bs) { bs = sc; best = ui }
        })
        if (best < 0) { lack[k] = left; break }
        units[best].kind = k
        ;(target[k] = target[k] || []).push(best)
      }
    })
    // new chests for the kinds that are short
    let want = []
    order.forEach(k => { if (lack[k]) for (let n = Math.ceil(lack[k] / 27); n > 0; n--) want.push(k) })
    if (want.length && j.make) {
      let can = companionHubSortWood(e, pool, Math.min(want.length, j.maxNew), woodUsed)
      for (let i = 0; i < can; i++) {
        let spot = companionHubSortSpot(e, units)
        if (!spot) { companionHubSortWoodBack(e, pool, can - i); break }
        if (companionHubTry(() => { level.getBlock(spot[0], spot[1], spot[2]).set('minecraft:chest', { facing: spot[3] }); return true }) !== true) { companionHubSortWoodBack(e, pool, can - i); break }
        let be = null
        ;(companionHubChests(level, spot[0] + 0.5, spot[1] + 0.5, spot[2] + 0.5, 1.5) || []).forEach(c => { if (c.x == spot[0] && c.y == spot[1] && c.z == spot[2]) be = c.be })
        if (!be) be = companionHubTry(() => level.getBlock(spot[0], spot[1], spot[2]).entity)
        if (!be) { companionHubTry(() => level.getBlock(spot[0], spot[1], spot[2]).set('minecraft:air')); companionHubSortWoodBack(e, pool, can - i); break }
        let k = want[i]
        units.push({ cells: [{ be: be, x: spot[0], y: spot[1], z: spot[2], bid: 'chest' }], pin: '', kind: k, cap: 27, before: {}, has: {}, made: true })
        ;(target[k] = target[k] || []).push(units.length - 1)
        made++
      }
      if (made) companionHubBaseHandEnd[String(j.name).toLowerCase()] = Date.now()   // the base guard lets the new chests stand
    }
    lackLeft = Math.max(0, want.length - made)
    // put everything back: kind by kind, sorted by name
    pool.forEach(p => {
      if (p.st.isEmpty()) return
      let choices=(target[fold(p.kind)] || []).map(ui=>units[ui].cells)
      companionHubChestFill(choices,p.st,true)
      companionHubChestFill(choices,p.st,false)
      if (!p.st.isEmpty()) mixed += Number(p.st.count)
    })
  } catch (err) {}
  // whatever is left: misc chests, any chest with room, the pockets, above the chest
  let rest = pool.filter(p => !p.st.isEmpty())
  let order2 = units.map((u, ui) => ui).sort((a, b) => (units[a].kind == 'misc' ? 0 : 1) - (units[b].kind == 'misc' ? 0 : 1))
  rest.forEach(p => {
    order2.forEach(ui => units[ui].cells.forEach(c => { if (!p.st.isEmpty()) companionHubTry(() => companionHubIntoChest(c.be, p.st)) }))
    if (!p.st.isEmpty()) companionHubPut(e, [p.st])
  })
  // what moved: items that ended in another chest than before
  let moved = {}, total = 0, layout = []
  units.forEach(u => {
    let after = {}, used = 0
    u.cells.forEach(c => {
      let n = size(c)
      for (let i = 0; i < n; i++) { let st = companionHubTry(() => c.be.getItem(i)); if (st && !st.isEmpty()) { used++; let id = companionHubShort(st.id); after[id] = (after[id] || 0) + Number(st.count) } }
      companionHubTry(() => c.be.setChanged())
    })
    Object.keys(after).forEach(id => { let d = after[id] - (u.before[id] || 0); if (d > 0) { moved[id] = (moved[id] || 0) + d; total += d } })
    layout.push([u.cells[0].x, u.cells[0].y, u.cells[0].z, u.kind || 'empty', used, u.cap, u.made ? 1 : 0])
  })
  return { moved: moved, total: total, chests: units.length, made: made, lack: lackLeft, folded: folded, mixed: mixed, wood: woodUsed, layout: layout }
}
// v0.43: wood for new chests: chest items first (the chests' own, then the pockets), then planks, then logs (one log =
// 4 planks; what is left over of a log goes back as planks). Returns how many chests it has the wood for (all taken).
function companionHubSortWood(e, pool, n, used) {
  let planksOf = id => id.replace(/^stripped_/, '').replace(/_(log|wood|stem|hyphae)$/, '_planks')
  let isLog = id => /_(log|wood|stem|hyphae)$/.test(id) && id.indexOf(':') < 0
  let isPlank = id => /_planks$/.test(id)
  let pocket = companionHubCounts(e)
  let cnt = (f) => pool.reduce((s1, p) => s1 + (!p.st.isEmpty() && f(p.id) ? Number(p.st.count) : 0), 0) + Object.keys(pocket).reduce((s1, k) => s1 + (f(k) ? pocket[k] : 0), 0)
  let chests = cnt(id => id == 'chest'), planks = cnt(isPlank), logs = cnt(isLog)
  let can = Math.min(n, chests + Math.floor((planks + logs * 4) / 8))
  if (can <= 0) return 0
  let take = (f, k) => {
    let got = 0, from = ''
    pool.forEach(p => { if (got >= k || p.st.isEmpty() || !f(p.id)) return; let m = Math.min(k - got, Number(p.st.count)); p.st.shrink(m); got += m; from = p.id; used[p.id] = (used[p.id] || 0) + m })
    Object.keys(pocket).forEach(id => { if (got >= k || !f(id)) return; let m = companionHubTake(e, id, k - got).reduce((s1, st) => s1 + Number(st.count), 0); got += m; if (m) { from = id; used[id] = (used[id] || 0) + m } })
    return [got, from]
  }
  let fromChests = Math.min(can, chests)
  if (fromChests) take(id => id == 'chest', fromChests)
  let plankNeed = (can - fromChests) * 8
  if (plankNeed > 0) {
    let got = take(isPlank, plankNeed)[0]
    let left = plankNeed - got
    if (left > 0) {
      let t = take(isLog, Math.ceil(left / 4))
      let spare = t[0] * 4 - left
      if (spare > 0 && t[1]) pool.push({ st: Item.of('minecraft:' + planksOf(t[1]), spare), id: planksOf(t[1]), kind: 'wood' })
    }
  }
  return can
}
// a chest it had the wood for but could not set down: give it back as a chest item (into the pool: it lands in a chest)
function companionHubSortWoodBack(e, pool, n) {
  if (n > 0) pool.push({ st: Item.of('minecraft:chest', n), id: 'chest', kind: 'misc' })
}
// v0.43: where a new chest goes: on top of one of the base's chests (at most three high), else two blocks beside one
// (never right next to another chest: it would look like a double chest), on solid ground, not where someone stands.
function companionHubSortSpot(e, units) {
  let level = e.level
  let cells = []
  units.forEach(u => u.cells.forEach(c => cells.push(c)))
  if (!cells.length) return null
  let minY = cells.reduce((m, c) => Math.min(m, c.y), 1e9)
  let idAt = (x, y, z) => companionHubTry(() => companionHubShort(String(level.getBlock(x, y, z).id))) || ''
  let isAir = (x, y, z) => { let id = idAt(x, y, z); return id == 'air' || id == 'cave_air' }
  let isBox = (x, y, z) => /chest|barrel|shulker_box/.test(idAt(x, y, z))
  let people = []
  companionHubTry(() => e.server.getPlayerList().getPlayers().forEach(p => people.push(p)))
  people.push(e)
  let taken = (x, y, z) => people.some(p => Math.floor(p.x) == x && Math.floor(p.z) == z && (Math.floor(p.y) == y || Math.floor(p.y) + 1 == y))
  let ok = (x, y, z) => {
    if (!isAir(x, y, z) || taken(x, y, z)) return false
    if ([[1, 0], [-1, 0], [0, 1], [0, -1]].some(o => isBox(x + o[0], y, z + o[1]))) return false
    return isBox(x, y - 1, z) || companionHubFree(level, x, y - 1, z) == 'solid'
  }
  let facing = c => { let f = String((companionHubGateProps(level.getBlock(c.x, c.y, c.z)) || {}).facing || ''); return /^(north|south|east|west)$/.test(f) ? f : 'north' }
  for (let i = 0; i < cells.length; i++) {
    let c = cells[i]
    if (c.y + 1 <= minY + 2 && ok(c.x, c.y + 1, c.z)) return [c.x, c.y + 1, c.z, facing(c)]
  }
  for (let i = 0; i < cells.length; i++) {
    let c = cells[i]
    let sides = [[2, 0], [-2, 0], [0, 2], [0, -2]]
    for (let k = 0; k < sides.length; k++) {
      let x = c.x + sides[k][0], z = c.z + sides[k][1]
      for (let dy = 0; dy >= -1; dy--) if (ok(x, c.y + dy, z)) return [x, c.y + dy, z, facing(c)]
    }
  }
  return null
}
let companionHubFishers = []
let companionHubFishCls = null
function companionHubFishRod(e, lava) {
  let best = null
  // v0.170.0: only a lava fishing rod (Nether Depths Upgrade) works in lava, and it catches nothing in water
  if (lava) {
    companionHubStacks(e).forEach(st => { if (!best && !st.isEmpty() && /(^|:)lava_fishing_rod$/.test(String(st.id))) best = st })
    return best
  }
  companionHubStacks(e).forEach(st => { if (!best && !st.isEmpty() && (companionHubShort(st.id) == 'fishing_rod' || (companionHubCfg.packSkills && /^aquaculture:(iron|gold|diamond|neptunium)_fishing_rod$/.test(String(st.id))))) best = st })
  return best
}
function companionHubEnchantLevel(st, id) {
  if (!companionHubEnchHelper || !st) return 0
  let en = companionHubTry(() => Java.loadClass('net.minecraft.world.item.enchantment.Enchantments')[id])
  if (en) return companionHubTry(() => Number(companionHubEnchHelper.getItemEnchantmentLevel(en, st))) || 0
  // Some mappings expose only registry names on the server.
  let key = ({BLOCK_FORTUNE:'fortune',BLOCK_EFFICIENCY:'efficiency',FALL_PROTECTION:'feather_falling',ALL_DAMAGE_PROTECTION:'protection',FISHING_LUCK:'luck_of_the_sea',FISHING_SPEED:'lure'})[id] || id.toLowerCase()
  return companionHubTry(() => Number(st.getEnchantmentLevel('minecraft:'+key))) || 0
}
// the nearest bank: a water block with air above, at least 6 water around it (not a puddle), and a dry cell next to it
// to stand on (solid below, air for feet and head)
function companionHubFishSpot(level, e, failed) {
  let ex = Math.floor(e.x), ey = Math.floor(e.y), ez = Math.floor(e.z), best = null, bd = 1e9
  let idAt = (x, y, z) => companionHubTry(() => String(level.getBlock(x, y, z).id)) || ''
  for (let dx = -20; dx <= 20; dx++) for (let dz = -20; dz <= 20; dz++) {
    let d0 = dx * dx + dz * dz
    if (d0 > 400 || d0 >= bd) continue
    for (let dy = -5; dy <= 3; dy++) {
      let x = ex + dx, y = ey + dy, z = ez + dz
      if (idAt(x, y, z) != 'minecraft:water' || companionHubFree(level, x, y + 1, z) != 'free') continue
      let wet = 0
      for (let ax = -2; ax <= 2; ax++) for (let az = -2; az <= 2; az++) if (idAt(x + ax, y, z + az) == 'minecraft:water') wet++
      if (wet < 6) continue
      let sides = [[1, 0], [-1, 0], [0, 1], [0, -1]]
      for (let k = 0; k < sides.length; k++) {
        let sx = x + sides[k][0], sz = z + sides[k][1]
        for (let sy = y + 1; sy >= y; sy--) {
          if (failed && failed.some(pos => Math.hypot(pos[0]-sx,pos[2]-sz)<3)) continue
          if (companionHubStandable(level,sx,sy,sz) && !companionHubLavaNear(level,sx,sy,sz)) {
            let d = (sx - ex) * (sx - ex) + (sz - ez) * (sz - ez) + Math.abs(sy - ey) * 4
            if (d < bd) { bd = d; best = { water: [x, y, z], stand: [sx, sy, sz] } }
            break
          }
        }
      }
      break
    }
  }
  return best
}
function companionHubLavaSpot(level, e, failed) {
  let ex = Math.floor(e.x), ey = Math.floor(e.y), ez = Math.floor(e.z), surf = {}, any = false
  for (let dx = -25; dx <= 25; dx++) for (let dz = -25; dz <= 25; dz++) {
    if (dx * dx + dz * dz > 625) continue
    for (let dy = 3; dy >= -8; dy--) {
      if (!companionHubLavaAt(level, ex + dx, ey + dy, ez + dz)) continue
      if (companionHubFree(level, ex + dx, ey + dy + 1, ez + dz) == 'free') { surf[(ex + dx) + ',' + (ez + dz)] = ey + dy; any = true }
      break
    }
  }
  if (!any) return null
  let cell = companionHubFloorTest(level)
  let aim = (sx, sy, sz) => {
    for (let r = 2; r <= 5; r++) for (let k = 0; k < 4; k++) {
      let ax = companionHubAxes[k][0], az = companionHubAxes[k][1], x = sx + ax * r, z = sz + az * r, y = surf[x + ',' + z]
      if (y === undefined || sy <= y || sy > y + 5) continue
      let pool = 0
      for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) if (surf[(x + a) + ',' + (z + b)] === y) pool++
      if (pool < 6) continue
      let clear = true
      for (let i = 1; i < r && clear; i++) if (companionHubFree(level, sx + ax * i, Math.floor(sy + 1.6 + (y + 1 - sy - 1.6) * i / r), sz + az * i) == 'solid') clear = false
      if (clear) return [x, y, z]
    }
    return null
  }
  let cols = []
  for (let dx = -20; dx <= 20; dx++) for (let dz = -20; dz <= 20; dz++) if (dx * dx + dz * dz <= 400) cols.push([dx, dz, dx * dx + dz * dz])
  cols.sort((a, b) => a[2] - b[2])
  let best = null, bd = 1e9
  for (let i = 0; i < cols.length && cols[i][2] < bd; i++) {
    let sx = ex + cols[i][0], sz = ez + cols[i][1]
    for (let dy = -7; dy <= 5; dy++) {
      let sy = ey + dy, d = cols[i][2] + Math.abs(dy) * 4
      if (d >= bd || (failed && failed.some(q => Math.hypot(q[0] - sx, q[2] - sz) < 3))) continue
      if (!companionHubStandable(level, sx, sy, sz, cell) || companionHubLavaNear(level, sx, sy, sz)) continue
      let at = aim(sx, sy, sz)
      if (at) { bd = d; best = { water: at, stand: [sx, sy, sz], lava: true } }
    }
  }
  return best
}
let companionHubLavaSeen = {}
let companionHubLavaLook = 0
function companionHubLavaFish(e, now) {
  let k = companionHubName(e).toLowerCase(), s = companionHubLavaSeen[k], dim = companionHubDim(e)
  let same = s && s.dim == dim && Math.hypot(s.x - e.x, s.y - e.y, s.z - e.z) < 8
  if ((!same || now - s.at > 30000) && now - companionHubLavaLook >= 3000) {
    companionHubLavaLook = now
    s = companionHubLavaSeen[k] = { at: now, dim: dim, x: e.x, y: e.y, z: e.z, ok: companionHubTry(() => Boolean(companionHubLavaSpot(e.level, e))) === true }
    same = true
  }
  return Boolean(same && s.ok)
}
// Which rod and where: asked for (want lava / water), else lava first in the nether and water first anywhere else.
function companionHubFishPlan(e, want) {
  let order = want == 'lava' || want == 'water' ? [want] : /the_nether$/.test(companionHubDim(e)) ? ['lava', 'water'] : ['water', 'lava']
  let have = order.filter(k => companionHubFishRod(e, k == 'lava'))
  if (!have.length) return { reason: want == 'lava' ? 'no lava fishing rod (an ordinary rod does not work in lava)' :
    want == 'water' && companionHubFishRod(e, true) ? 'no ordinary fishing rod (a lava fishing rod catches nothing in water)' : 'no fishing rod (get fishing_rod 1 first)' }
  for (let i = 0; i < have.length; i++) {
    let spot = have[i] == 'lava' ? companionHubLavaSpot(e.level, e) : companionHubFishSpot(e.level, e)
    if (spot) return { spot: spot }
  }
  return { reason: have[0] == 'lava' ? 'no open lava with a safe place to stand within 20 blocks (go to a lava lake first)' : 'no open water within 20 blocks (go to a lake, river or the sea first)' }
}
// v0.47.1 (12-05 17:12 Alex "get water_bucket 1" took the water under the base floor: the mod's bucket task breaks
// the blocks over the water it picked, protected or not). The hub fills buckets instead: the nearest water (or lava)
// outside every protected place and house, the companion walks to its shore and fills an empty bucket there (or one
// made from 3 iron ingots). The block itself is left alone, the floors stay.
let companionHubBuckets = []
function companionHubBucketSpot(level, e, liquid) {
  let ex = Math.floor(e.x), ey = Math.floor(e.y), ez = Math.floor(e.z), best = null, bd = 1e9, dim = companionHubDim(e)
  let want = 'minecraft:' + liquid
  let idAt = (x, y, z) => companionHubTry(() => String(level.getBlock(x, y, z).id)) || ''
  let src = (x, y, z) => { let a = companionHubTry(() => Number(level.getBlock(x, y, z).blockState.getFluidState().getAmount())); return a === null || isNaN(a) ? 8 : a }
  for (let dx = -24; dx <= 24; dx++) for (let dz = -24; dz <= 24; dz++) {
    let d0 = dx * dx + dz * dz
    if (d0 > 576 || d0 >= bd) continue
    for (let dy = -6; dy <= 4; dy++) {
      let x = ex + dx, y = ey + dy, z = ez + dz
      if (idAt(x, y, z) != want || companionHubFree(level, x, y + 1, z) != 'free') continue
      if (src(x, y, z) < 8 || companionHubProtected(dim, x, y, z)) break
      let sides = [[1, 0], [-1, 0], [0, 1], [0, -1]]
      for (let k = 0; k < sides.length; k++) {
        let sx = x + sides[k][0], sz = z + sides[k][1]
        for (let sy = y + 1; sy >= y; sy--) {
          if (companionHubFree(level, sx, sy - 1, sz) == 'solid' && companionHubFree(level, sx, sy, sz) == 'free' && companionHubFree(level, sx, sy + 1, sz) == 'free') {
            let d = (sx - ex) * (sx - ex) + (sz - ez) * (sz - ez) + Math.abs(sy - ey) * 4
            if (d < bd && !companionHubProtected(dim, sx, sy, sz)) { bd = d; best = { liquid: [x, y, z], stand: [sx, sy, sz] } }
            break
          }
        }
      }
      break
    }
  }
  return best
}
function companionHubBucketStart(server, op) {
  let liquid = String(op.liquid || 'water') == 'lava' ? 'lava' : 'water'
  let n = Math.max(1, Math.min(4, Math.floor(Number(op.n) || 1)))
  let fail = r => companionHubEvent({ kind: 'bucket', name: String(op.name), liquid: liquid, ok: false, got: 0, reason: r })
  let e = companionHubByName(server, op.name)
  if (!e) return fail('not found')
  let c = companionHubCounts(e)
  if (!(c.bucket > 0) && !((c.iron_ingot || 0) >= 3)) return fail('no empty bucket (and fewer than 3 iron ingots to make one)')
  let spot = companionHubBucketSpot(e.level, e, liquid)
  if (!spot) return fail('no ' + liquid + ' within 24 blocks outside the base and the houses')
  let name = companionHubName(e)
  companionHubBuckets = companionHubBuckets.filter(j => j.name.toLowerCase() != name.toLowerCase())
  companionHubBuckets.push({ id: Number(op.id), name: name, liquid: liquid, n: n, got: 0, spot: spot, until: Date.now() + 120000, walking: false, walkAt: 0 })
  companionHubEvent({ kind: 'bucket', name: name, liquid: liquid, state: 'start', liquidAt: spot.liquid, stand: spot.stand })
}
function companionHubBucketTick(server) {
  if (!companionHubBuckets.length) return
  let now = Date.now()
  companionHubBuckets = companionHubBuckets.filter(j => {
    let end = (ok, r) => { companionHubEvent({ kind: 'bucket', op: j.id, name: j.name, liquid: j.liquid, ok: ok, got: j.got, reason: r }); return false }
    let e = companionHubByName(server, j.name)
    if (!e) return end(false, 'not found')
    if (now > j.until) return end(j.got > 0, j.got > 0 ? 'done' : 'could not get to the ' + j.liquid)
    let st = j.stand || j.spot.stand, l = j.spot.liquid
    let d = Math.hypot(e.x - (l[0] + 0.5), e.z - (l[2] + 0.5))
    if (d <= 3.2 && Math.abs(e.y - l[1]) <= 3) {
      if (j.walking) companionHubTry(() => e.controller.cancelUserTask())
      j.walking = false
      while (j.got < j.n) {
        let c = companionHubCounts(e)
        if (!(c.bucket > 0)) {
          if ((c.iron_ingot || 0) < 3) break
          companionHubTake(e, 'iron_ingot', 3)
        } else companionHubTake(e, 'bucket', 1)
        let full = companionHubTry(() => Item.of('minecraft:' + j.liquid + '_bucket', 1))
        if (!full) break
        companionHubPut(e, [full])
        j.got++
      }
      let a = companionHubFaceAngles(e, l[0] + 0.5, l[1] + 0.5, l[2] + 0.5)
      companionHubTurn(e, a[0], a[1], 60)
      companionHubTry(() => server.runCommandSilent('execute in ' + companionHubDim(e) + ' run playsound minecraft:item.bucket.fill' + (j.liquid == 'lava' ? '_lava' : '') + ' neutral @a ' + (l[0] + 0.5) + ' ' + (l[1] + 1) + ' ' + (l[2] + 0.5) + ' 0.7 1'))
      return end(j.got > 0, j.got >= j.n ? 'done' : 'ran out of empty buckets')
    }
    if (companionHubGoXZ && (!j.walking || (companionHubBusy(e) === false && now - j.walkAt > 4000))) {
      j.walking = true; j.walkAt = now
      companionHubTry(() => companionHubWalkTo(e,j,st))
    }
    return true
  })
}
function companionHubFishStart(server, op, spot) {
  let e = companionHubByName(server, op.name)
  let fail = r => companionHubEvent({ kind: 'fish', op: Number(op.id), name: String(op.name), ok: false, state: 'end', reason: r, caught: {}, count: 0 })
  if (!e) return fail('not found')
  let plan = spot ? { spot: spot } : companionHubFishPlan(e, String(op.liquid || ''))
  if (!plan.spot) return fail(plan.reason)
  let w = plan.spot, lava = w.lava === true
  let name = companionHubName(e)
  companionHubFishers = companionHubFishers.filter(j => j.name.toLowerCase() != name.toLowerCase())
  let n = Math.max(1, Math.min(64, Math.floor(Number(op.n) || 10)))
  companionHubFishers.push({ id: Number(op.id), name: name, dim:companionHubDim(e), n: n, caught: {}, count: 0, until: Date.now() + Math.max(20 * 60000, 120000 + n * 30000), water: w.water, stand: w.stand, lava: lava, walking: false, walkAt: 0, next: 0, there: false, xp: 0 })
  companionHubEvent({ kind: 'fish', op: Number(op.id), name: name, ok: true, state: 'start', n: n, water: w.water, stand: w.stand, lava: lava })
  companionHubTell(server, '§7[허브] ' + name + ': ' + (lava ? '용암 ' : '') + '낚시하러 가요 (' + n + '마리)§r')
}
function companionHubFishLoot(e, j, rod) {
  let level = e.level, w = j.water, luck = companionHubEnchantLevel(rod, 'FISHING_LUCK')
  let out = companionHubTry(() => {
    if (!companionHubFishCls) companionHubFishCls = {
      B: Java.loadClass('net.minecraft.world.level.storage.loot.LootParams$Builder'),
      P: Java.loadClass('net.minecraft.world.level.storage.loot.parameters.LootContextParams'),
      S: Java.loadClass('net.minecraft.world.level.storage.loot.parameters.LootContextParamSets'),
      R: Java.loadClass('net.minecraft.resources.ResourceLocation'),
      V: Java.loadClass('net.minecraft.world.phys.Vec3')
    }
    let C = companionHubFishCls
    // v0.170.0: lava has the mod's own tables, one for the nether and one for lava anywhere else (as its bobber does)
    let id = !j.lava ? new C.R('minecraft', 'gameplay/fishing') : new C.R('netherdepthsupgrade', /the_nether$/.test(companionHubDim(e)) ? 'gameplay/nether_fishing' : 'gameplay/lava_fishing')
    let table = e.server.getLootData().getLootTable(id)
    let at = new C.V(w[0] + 0.5, w[1] + 0.9, w[2] + 0.5)
    let owner = companionHubTry(() => level.getNearestPlayer(e, 256)) || companionHubTry(() => e.server.players[0]) || null
    let hook = null
    if (owner) hook = companionHubTry(() => {
      if (!C.H) C.H = Java.loadClass('net.minecraft.world.entity.projectile.FishingHook')
      // the hook's constructor marks itself as the player's cast line (player.fishing): put the real one back at once,
      // or the player's own rod would think it is out
      let before = owner.fishing
      let h = null
      try { h = new C.H(owner, level, luck, companionHubEnchantLevel(rod, 'FISHING_SPEED')) } finally { owner.fishing = before }
      h.setPos(at.x(), at.y(), at.z())
      return h
    })
    let build = (withHook, withOwner) => {
      let b = new C.B(level).withParameter(C.P.ORIGIN, at).withParameter(C.P.TOOL, rod)
      if (withHook) b = b.withParameter(C.P.THIS_ENTITY, withHook)
      if (withOwner) b = b.withParameter(C.P.KILLER_ENTITY, withOwner)
      return b.withLuck(luck).create(C.S.FISHING)
    }
    let params = (hook && owner && companionHubTry(() => build(hook, owner))) || (hook && companionHubTry(() => build(hook, null))) || (owner && companionHubTry(() => build(owner, null))) || build(null, null)
    let list = table.getRandomItems(params)
    let arr = []
    for (let i = 0; i < list.size(); i++) arr.push(list.get(i))
    return arr
  })
  if (out && out.length) return out
  if (j.lava) return [Item.of(/the_nether$/.test(companionHubDim(e)) ? 'netherdepthsupgrade:searing_cod' : 'minecraft:cooked_cod', 1)]
  // fallback: vanilla odds (fish 85 %, junk 10 %, treasure 5 %; Luck of the Sea moves 2 % / 1 % per level)
  let r = Math.random() * 100, tre = 5 + luck * 2, junk = Math.max(0, 10 - luck * 2)
  let pick = r < tre ? ['name_tag', 'saddle', 'nautilus_shell', 'bow', 'enchanted_book'] : r < tre + junk ? ['bowl', 'leather', 'leather_boots', 'rotten_flesh', 'stick', 'string', 'bone', 'ink_sac', 'tripwire_hook', 'lily_pad'] : null
  let id = pick ? pick[Math.floor(Math.random() * pick.length)] : (function () { let f = Math.random() * 100; return f < 60 ? 'cod' : f < 85 ? 'salmon' : f < 87 ? 'tropical_fish' : 'pufferfish' })()
  return [Item.of('minecraft:' + id, 1)]
}
function companionHubFishEnd(server, j, why) {
  if (j.walking && !j.there && j.routeTask) companionHubTry(() => {
    let e=companionHubByName(server,j.name), cur=e.controller.getUserTaskChain().getCurrentTask()
    if (cur && (cur===j.routeTask || cur.equals(j.routeTask))) e.controller.cancelUserTask()
  })
  companionHubEvent({ kind: 'fish', op: j.id, name: j.name, ok: j.count > 0, state: 'end', reason: why, caught: j.caught, count: j.count, xp: Math.round(j.xp), lava: j.lava === true })
  let list = Object.keys(j.caught).map(k => k + ' ' + j.caught[k]).join(', ')
  companionHubTell(server, '§7[허브] ' + j.name + ': ' + (j.lava ? '용암 ' : '') + '낚시 끝 (' + j.count + '마리' + (list ? ' · ' + list : '') + (why && why != 'done' ? ' · ' + why : '') + ')§r')
  return false
}
// Count active game ticks for every cast. A pause or a stalled server must not award a catch.
// Lure shortens the range instead of collapsing many random rolls to the same one-second delay.
function companionHubBiteTicks(lure, roll) {
  let lv = Math.min(3, Math.max(0, lure || 0))
  return 200 - 10 * lv + Math.floor(roll * (400 - 70 * lv))
}
function companionHubCast(e,j) {
  let lure = companionHubEnchantLevel(companionHubFishRod(e, j.lava), 'FISHING_SPEED')
  j.next = companionHubTicks + companionHubBiteTicks(lure,Math.random())
}
function companionHubFishTick(server) {
  if (!companionHubFishers.length) return
  let now = Date.now()
  companionHubFishers = companionHubFishers.filter(j => {
    let e = companionHubByName(server, j.name)
    if (!e) return companionHubFishEnd(server, j, 'not found')
    if (j.dim && j.dim != companionHubDim(e)) return companionHubFishEnd(server,j,'left the dimension')
    if (now > j.until) return companionHubFishEnd(server, j, 'time is up')
    let st = j.stand, w = j.water, what = j.lava ? 'lava' : 'water'
    let d = Math.hypot(e.x - (st[0] + 0.5), e.z - (st[2] + 0.5))
    // v0.170.0: beside lava it stops as soon as it burns or is badly hurt, and goes back to its place when pushed off it
    if (j.lava && (companionHubTry(() => Boolean(e.isInLava() || e.isOnFire())) === true || Number(e.health) <= 6)) return companionHubFishEnd(server, j, 'too dangerous at the lava')
    if (j.lava && j.there && d > 1.2 && d <= 4) { j.there = false; j.walking = false; j.startAt = now; j.progressAt = 0 }
    if (!j.there) {
      if (d <= (j.lava ? 0.8 : 1.6) && Math.abs(e.y-st[1])<1.5 && companionHubStandable(e.level,st[0],st[1],st[2])) {
        j.there = true
        if (j.walking) companionHubTry(() => e.controller.cancelUserTask())
        companionHubTry(() => server.runCommandSilent('execute in ' + companionHubDim(e) + ' run playsound minecraft:entity.fishing_bobber.throw neutral @a ' + (w[0] + 0.5) + ' ' + (w[1] + 1) + ' ' + (w[2] + 0.5) + ' 0.5 0.6'))
        companionHubCast(e,j)
        return true
      }
      if (now - (j.startAt || (j.startAt = now)) > 120000) return companionHubFishEnd(server, j, 'could not get to the ' + what)
      let left = Math.hypot(d,e.y-st[1])
      if (!j.progressAt || left < j.best-1) { j.best=left; j.progressAt=now }
      if (now-j.progressAt>12000) {
        if (!j.failedBanks) j.failedBanks=[]
        if (j.failedBanks.length>=2) return companionHubFishEnd(server,j,'could not get to the ' + what)
        j.failedBanks.push(st)
        let alt = j.lava ? companionHubLavaSpot(e.level,e,j.failedBanks) : companionHubFishSpot(e.level,e,j.failedBanks)
        if (!alt) return companionHubFishEnd(server,j,'could not get to the ' + what)
        j.stand=alt.stand; j.water=alt.water; st=j.stand; j.walking=false; j.progressAt=0
      }
      if (companionHubGoXZ && (!j.walking || (companionHubBusy(e) === false && now - j.walkAt > 4000))) {
        j.walking = true; j.walkAt = now
        companionHubTry(() => companionHubWalkTo(e,j,st))
      }
      return true
    }
    // pulled away (the mod gave it another job, it was moved): the fishing ends
    if (d > 4) return companionHubFishEnd(server, j, 'left the ' + what)
    let a = companionHubFaceAngles(e, w[0] + 0.5, w[1] + 1, w[2] + 0.5)
    companionHubTurn(e, a[0], a[1], 30)
    if (companionHubTicks < j.next) {
      if (Math.random() < 0.15) companionHubTry(() => server.runCommandSilent('execute in ' + companionHubDim(e) + ' run particle minecraft:' + (j.lava ? 'smoke' : 'fishing') + ' ' + (w[0] + 0.5) + ' ' + (w[1] + 0.95) + ' ' + (w[2] + 0.5) + ' 0.1 0 0.1 0 2'))
      return true
    }
    // a bite
    let rod = companionHubFishRod(e, j.lava)
    if (!rod) return companionHubFishEnd(server, j, 'no rod left')
    if (companionHubFreeSlots(e) <= 0) return companionHubFishEnd(server, j, 'pockets are full')
    let got = companionHubFishLoot(e, j, rod) || []
    got.forEach(it => {
      if (!it || it.isEmpty()) return
      let id = companionHubShort(it.id)
      j.caught[id] = (j.caught[id] || 0) + Number(it.count)
    })
    companionHubXpQuiet[j.name.toLowerCase()] = Date.now() + 3000   // the catch is not "ore in the pockets"
    companionHubHarvestPut(e,j,got,companionHubPut)
    j.count++
    companionHubTry(() => server.runCommandSilent('execute in ' + companionHubDim(e) + ' run playsound minecraft:' + (j.lava ? 'block.lava.pop' : 'entity.fishing_bobber.splash') + ' neutral @a ' + (w[0] + 0.5) + ' ' + (w[1] + 1) + ' ' + (w[2] + 0.5) + ' 0.6 1'))
    companionHubTry(() => server.runCommandSilent('execute in ' + companionHubDim(e) + ' run particle minecraft:' + (j.lava ? 'lava' : 'splash') + ' ' + (w[0] + 0.5) + ' ' + (w[1] + 1) + ' ' + (w[2] + 0.5) + ' 0.2 0.1 0.2 0 ' + (j.lava ? 5 : 12)))
    let xp = 1 + Math.floor(Math.random() * 6)
    j.xp += xp
    companionHubXpAdd(server, e, xp, 'fishing')
    // the rod wears (Unbreaking: a chance to be spared), and breaks at its end
    let unb = companionHubEnchantLevel(rod, 'UNBREAKING')
    if (Math.random() < 1 / (unb + 1)) {
      let dmg = (companionHubTry(() => Number(rod.getDamageValue())) || 0) + 1
      let max = companionHubTry(() => Number(rod.getMaxDamage())) || 64
      if (dmg >= max) {
        companionHubTry(() => rod.shrink(1))
        companionHubTry(() => server.runCommandSilent('execute in ' + companionHubDim(e) + ' run playsound minecraft:entity.item.break neutral @a ' + e.x.toFixed(1) + ' ' + e.y.toFixed(1) + ' ' + e.z.toFixed(1) + ' 0.6 1'))
      } else companionHubTry(() => rod.setDamageValue(dmg))
    }
    if (j.count >= j.n) return companionHubFishEnd(server, j, 'done')
    companionHubCast(e,j)
    return true
  })
}
function companionHubSortTick(server) {
  if (!companionHubSorts.length) return
  companionHubSorts = companionHubSorts.filter(j => {
    let e = companionHubByName(server, j.name)
    if (!e) { companionHubEvent({ kind: 'sort', op:j.id, name: j.name, ok: false, reason: 'not found' }); return false }
    let d = Math.hypot(e.x - (j.tx + 0.5), e.z - (j.tz + 0.5))
    if (d <= 6) {
      if (j.walking) companionHubTry(() => e.controller.cancelUserTask())
      let r = companionHubTry(() => j.byKind ? companionHubSortKinds(e, j) : companionHubSortNow(e, j))
      if (!r) { companionHubEvent({kind:'sort',op:j.id,name:j.name,ok:false,reason:'창고 정리 상태 확인 실패'}); return false }
      if (r.pending) companionHubTell(server,'§7[허브] 보관할 곳이 없어 '+r.pending+'개는 원래 상자에 남겼어요§r')
      companionHubEvent({ kind: 'sort', op:j.id, name: j.name, ok: true, moved: r.moved, total: r.total, chests: r.chests, byKind: j.byKind, made: r.made || 0, lack: r.lack || 0, folded: r.folded || [], mixed: r.mixed || 0, wood: r.wood || {}, layout: r.layout || [] })
      companionHubTell(server, '§7[허브] ' + j.name + ': 창고 정리 끝 (' + (j.byKind ? '종류별 · ' : '') + '상자 ' + r.chests + '개 · ' + r.total + '개 옮김' + (r.made ? ' · 새 상자 ' + r.made + '개' : '') + (r.lack ? ' · 상자 ' + r.lack + '개 모자람' : '') + ')§r')
      companionHubBaseHandEnd[j.name.toLowerCase()] = Date.now()
      return false
    }
    if (Date.now() > j.until) { companionHubEvent({ kind: 'sort', op:j.id, name: j.name, ok: false, reason: 'could not get to the chests' }); return false }
    if (companionHubGoXZ && (!j.walking || (companionHubBusy(e) === false && Date.now() - j.walkAt > 4000))) {
      j.walking = true; j.walkAt = Date.now()
      let t = new companionHubGoXZ(j.tx, j.tz)
      companionHubTry(() => e.controller.runUserTask(t))
      companionHubSoftWalk(e, t)
    }
    return true
  })
}
function companionHubPlaceChest(server, op) {
  let e = companionHubByName(server, op.name)
  let fail = r => companionHubEvent({ kind: 'chestPlaced', name: String(op.name), ok: false, reason: r, why: String(op.why || '') })
  if (!e) return fail('not found')
  // op.made: the script just made it from planks (v0.37 full pockets; there was no room to put it in the pockets)
  if (!op.made && !((companionHubCounts(e)['chest'] || 0) > 0)) return fail('no chest in the pockets (get chest 1 first)')
  let level = e.level, dim = companionHubDim(e)
  let x0 = Math.floor(e.x), y0 = Math.floor(e.y + 0.2), z0 = Math.floor(e.z)
  let offs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]
  for (let i = 0; i < offs.length; i++) {
    let x = x0 + offs[i][0], z = z0 + offs[i][1]
    for (let dy = 0; dy >= -1; dy--) {
      let y = y0 + dy
      let id = companionHubTry(() => companionHubShort(String(level.getBlock(x, y, z).id))) || ''
      let up = companionHubTry(() => companionHubShort(String(level.getBlock(x, y + 1, z).id))) || ''
      if (!(id == 'air' || id == 'cave_air' || companionHubSoft.test(id)) || !(up == 'air' || up == 'cave_air' || companionHubSoft.test(up))) continue
      if (companionHubFree(level, x, y - 1, z) != 'solid') continue
      // not next to another chest (it would join it into a double chest)
      let near = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(o => /chest/.test(companionHubTry(() => String(level.getBlock(x + o[0], y, z + o[1]).id)) || ''))
      if (near) continue
      if (!op.made && !companionHubTake(e, 'chest', 1).length) return fail('no chest in the pockets')
      if (companionHubTry(() => { level.getBlock(x, y, z).set('minecraft:chest'); return true }) !== true) { companionHubPut(e, [Item.of('minecraft:chest', 1)]); return fail('could not place it') }
      companionHubBaseHandEnd[companionHubName(e).toLowerCase()] = Date.now()
      companionHubFullPlaced = [x, y, z]
      companionHubEvent({ kind: 'chestPlaced', name: companionHubName(e), ok: true, x: x, y: y, z: z, dim: dim, why: String(op.why || '') })
      return true
    }
  }
  return fail('no free spot next to it')
}
let companionHubCare = { torchAt: 0, feedAt: 0, supplyAt: 0, self: {}, placed: {}, reportAt: 0 }
let companionHubHmType = null
function companionHubUnderground(level, x, y, z) {
  let h = companionHubTry(() => {
    if (!companionHubHmType) companionHubHmType = Java.loadClass('net.minecraft.world.level.levelgen.Heightmap$Types').MOTION_BLOCKING_NO_LEAVES
    return Number(level.getHeight(companionHubHmType, x, z))
  })
  if (h === null || h === undefined || isNaN(h)) return true   // unknown: as before (dark and no sky)
  return y < h - 3
}
function companionHubDarkAt(level, x, y, z, max) {
  let b = level.getBlock(x, y, z)
  if (companionHubTry(() => Boolean(b.canSeeSky)) === true) return false
  if (companionHubCfg.torchUnderOnly !== false && !companionHubUnderground(level, x, y, z)) return false
  let l = companionHubTry(() => Number(b.light))
  return l !== null && l !== undefined && !isNaN(l) && l <= max
}
function companionHubTorchCount(e) {
  let c = companionHubCounts(e)
  let n = c['torch'] || 0
  if (n > 0) return n
  // make some: 1 coal / charcoal + 1 stick = 4 torches (2 planks = 4 sticks first)
  let coal = (c['coal'] || 0) > 0 ? 'coal' : (c['charcoal'] || 0) > 0 ? 'charcoal' : ''
  if (!coal) return 0
  if (!(c['stick'] > 0)) {
    let plank = Object.keys(c).find(k => /_planks$/.test(k) && c[k] >= 2)
    if (!plank) return 0
    if (companionHubTake(e, plank, 2).length) companionHubPut(e, [Item.of('minecraft:stick', 4)])
  }
  if (!companionHubTake(e, coal, 1).length) return 0
  if (!companionHubTake(e, 'stick', 1).length) { companionHubPut(e, [Item.of('minecraft:' + coal, 1)]); return 0 }
  companionHubPut(e, [Item.of('minecraft:torch', 4)])
  return 4
}
function companionHubTorchSpot(level, dim, x, y, z, near) {
  let offs = near ? [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1], [2, 0], [-2, 0], [0, 2], [0, -2]] : [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]
  for (let i = 0; i < offs.length; i++) {
    let tx = x + offs[i][0], tz = z + offs[i][1]
    for (let dy = 0; dy >= -1; dy--) {
      let ty = y + dy
      let id = companionHubTry(() => companionHubShort(String(level.getBlock(tx, ty, tz).id))) || ''
      if (id != 'air' && id != 'cave_air') continue
      if (companionHubFree(level, tx, ty - 1, tz) != 'solid') continue
      let under = companionHubTry(() => companionHubShort(String(level.getBlock(tx, ty - 1, tz).id))) || ''
      if (/_leaves$|glass|ice$|^(torch|wall_torch|lantern|chest|barrel|furnace|crafting_table|[a-z_]+_slab|[a-z_]+_stairs|[a-z_]+_door|[a-z_]+_trapdoor|[a-z_]+_bed|farmland|dirt_path|hopper|cactus|magma_block|bedrock)$/.test(under)) continue
      if (companionHubProtected(dim, tx, ty, tz)) continue
      return [tx, ty, tz]
    }
  }
  return null
}
function companionHubPutTorch(server, e, spot, why) {
  if (companionHubTorchCount(e) <= 0) return false
  if (!companionHubTake(e, 'torch', 1).length) return false
  let ok = companionHubTry(() => { e.level.getBlock(spot[0], spot[1], spot[2]).set('minecraft:torch'); return true }) === true
  if (!ok) { companionHubPut(e, [Item.of('minecraft:torch', 1)]); return false }
  let name = companionHubName(e)
  companionHubBaseHandEnd[name.toLowerCase()] = Date.now()   // the base guard lets it stand
  let p = companionHubCare.placed[name] || (companionHubCare.placed[name] = { n: 0, why: why })
  p.n++
  return true
}
function companionHubCareTick(server) {
  let owner = companionHubOwner(server)
  if (!owner) return
  let now = Date.now(), level = owner.level, dim = companionHubDim(owner)
  let px = Math.floor(owner.x), py = Math.floor(owner.y + 0.2), pz = Math.floor(owner.z)
  let under = companionHubTry(() => Boolean(level.canSeeSky(owner.blockPosition()))) === false
  let mates = companionHubCompanions(server).filter(e => companionHubDim(e) == dim && !companionHubHandsBusy(companionHubName(e).toLowerCase()) && companionHubTry(() => Boolean(e.isAlive())) !== false)
  let byDist = r => mates.map(e => [e, companionHubDist(e, owner)]).filter(a => a[1] <= r).sort((a, b) => a[1] - b[1]).map(a => a[0])
  let role = e => (companionHubCfg.roles || {})[companionHubName(e).toLowerCase()] || 'helper'
  let keeps = (e,id) => ((companionHubCfg.jobItems || {})[companionHubName(e).toLowerCase()] || []).indexOf(id) >= 0
  let torchSpare = e => role(e) == 'helper' || (role(e) == 'friend' && !keeps(e,'torch') && companionHubTorchCount(e) > 4)
  // torches next to the player
  if (companionHubCfg.autoTorch !== false && now - companionHubCare.torchAt > 6000 && companionHubDarkAt(level, px, py, pz, 3) && companionHubDarkAt(level, px, py + 1, pz, 3)) {
    let spot = companionHubTorchSpot(level, dim, px, py, pz, true)
    let who = spot ? byDist(6).find(e => torchSpare(e) && companionHubTorchCount(e) > 0) : null
    if (who && companionHubPutTorch(server, who, spot, 'player')) companionHubCare.torchAt = now
  }
  // a companion alone in pitch dark lights its own spot
  if (companionHubCfg.autoTorch !== false) mates.forEach(e => {
    let name = companionHubName(e)
    if (companionHubDist(e, owner) < 10 || now - (companionHubCare.self[name] || 0) < 20000) return
    let ex = Math.floor(e.x), ey = Math.floor(e.y + 0.2), ez = Math.floor(e.z)
    if (!companionHubDarkAt(e.level, ex, ey + 1, ez, 1)) return
    companionHubCare.self[name] = now
    let spot = companionHubTorchSpot(e.level, companionHubDim(e), ex, ey, ez, false)
    if (spot) companionHubPutTorch(server, e, spot, 'self')
  })
  // what the player carries
  let food = 0, torches = 0
  companionHubTry(() => owner.inventory.allItems.forEach(st => {
    if (!st || st.isEmpty()) return
    if (companionHubFoodOf(st) > 0) food += Number(st.count)
    if (companionHubShort(st.id) == 'torch') torches += Number(st.count)
  }))
  let give = (e, items, what) => {
    let moved = {}
    items.forEach(it => {
      let stacks = companionHubTake(e, it[0], it[1])
      stacks.forEach(st => { let id = companionHubShort(st.id); moved[id] = (moved[id] || 0) + Number(st.count) })
      companionHubPut(owner, stacks)
    })
    if (!Object.keys(moved).length) return false
    let name = companionHubName(e)
    companionHubEvent({ kind: 'care', what: what, name: name, to: String(owner.username), items: moved })
    companionHubTell(server, '§7[허브] ' + name + ' → ' + String(owner.username) + ': ' + companionHubList2(moved) + (what == 'food' ? ' (배고파 보여서)' : ' (횃불이 떨어져서)') + '§r')
    return true
  }
  let hunger = companionHubTry(() => Number(owner.foodData.foodLevel))
  if (companionHubCfg.feedPlayer !== false && hunger !== null && hunger <= 6 && food == 0 && now - companionHubCare.feedAt > 120000) {
    let best = null
    byDist(8).forEach(e => {
      if (best) return
      let top = null, topN = 0
      let emergency = hunger <= 2 || Number(owner.health) <= 5
      if (role(e) == 'free' && !emergency) return
      let keep = role(e) == 'helper' ? 0 : emergency ? 1 : 3
      companionHubStacks(e).forEach(st => {
        if (!st || st.isEmpty() || Number(st.count) <= keep || (role(e) != 'helper' && keeps(e,companionHubShort(st.id)))) return
        let n = companionHubFoodOf(st); if (n > topN) { top = st; topN = n }
      })
      if (top) best = [e, companionHubShort(top.id), Math.min(Number(top.count)-keep, topN >= 6 ? 3 : 5)]
    })
    if (best && give(best[0], [[best[1], best[2]]], 'food')) companionHubCare.feedAt = now
  }
  if (companionHubCfg.supplyTorch !== false && under && torches == 0 && now - companionHubCare.supplyAt > 300000) {
    let who = byDist(8).find(e => torchSpare(e) && (companionHubCounts(e)['torch'] || 0) >= 8)
    if (who && give(who, [['torch', Math.min(16, Math.floor((companionHubCounts(who)['torch'] || 0) / 2))]], 'torch')) companionHubCare.supplyAt = now
  }
  // torch report (one event a minute at most)
  if (now - companionHubCare.reportAt > 60000 && Object.keys(companionHubCare.placed).length) {
    companionHubCare.reportAt = now
    Object.keys(companionHubCare.placed).forEach(n => { let p = companionHubCare.placed[n]; companionHubEvent({ kind: 'torch', name: n, n: p.n, why: p.why }) })
    companionHubCare.placed = {}
  }
}
/** The saved spots of the open world (null = none). */
function companionHubSpotRow(server) {
  if (companionHubCfg.keepSpots === false) return null
  let world = companionHubWorldKey(server), row = null
  let data = companionHubTry(() => JsonIO.read('kubejs/${SPOTS_NAME}'))
  companionHubTry(() => (data && data.worlds ? data.worlds : []).forEach(r => { if (String(r.world) == world) row = r }))
  return row
}
function companionHubSpotOf(row, name) {
  let spot = null
  if (row && row.spots) companionHubTry(() => row.spots.forEach(sp => { if (String(sp[0]).toLowerCase() == String(name).toLowerCase()) spot = sp }))
  return spot
}
// v0.108.3: a spot out of the part of the world that runs around the player: a body put there is unloaded at once and
// hears nothing, so the companion stays next to the player.
function companionHubSpotFar(server, x, z) {
  let owner = companionHubOwner(server)
  if (!owner) return false
  let chunks = Number(companionHubTry(() => server.getPlayerList().getSimulationDistance())) || 8
  let dx = Number(owner.x) - x, dz = Number(owner.z) - z
  return Math.sqrt(dx * dx + dz * dz) > Math.max(48, (chunks - 1) * 16)
}
/** Puts one companion back where it stood: 'back', 'stay' (follows the player, other dimension), 'far' (too far off: by the player) or '' (nothing to do). */
function companionHubSpotBack(server, e, spot) {
  if (!spot) return ''
  if (companionHubStrs(companionHubCfg.following).indexOf(companionHubName(e).toLowerCase()) >= 0) return 'stay'
  let dim = String(spot[1]), x = Number(spot[2]), y = Number(spot[3]), z = Number(spot[4])
  // v0.36.2: a spot in another dimension is left alone (no /tp across dimensions)
  if (companionHubDim(e) != dim) return 'stay'
  if (Math.abs(e.x - x) <= 2 && Math.abs(e.z - z) <= 2 && Math.abs(e.y - y) <= 2) return ''
  if (companionHubSpotFar(server, x, z)) return 'far'
  let uuid = companionHubUuid(e)
  if (!uuid) return ''
  let ok = companionHubTry(() => { server.runCommandSilent('execute in ' + dim + ' run tp ' + uuid + ' ' + x + ' ' + y + ' ' + z); return true }) === true
  if (!ok) return ''
  // landed in water (or the spot changed): onto dry ground right there
  let lv = companionHubLevelOf(server, dim)
  let fx = Math.floor(x), fy = Math.floor(y + 0.2), fz = Math.floor(z)
  if (lv && (companionHubWetAt(lv, fx, fy, fz) || companionHubWetAt(lv, fx, fy + 1, fz))) {
    let dry = companionHubDryLand(lv, fx, fy, fz, 10)
    if (dry) companionHubTry(() => server.runCommandSilent('execute in ' + dim + ' run tp ' + uuid + ' ' + dry[0] + ' ' + dry[1] + ' ' + dry[2]))
  }
  return 'back'
}
let companionHubSpots = { phase: 'wait', seenAt: 0, saveAt: 0, world: '' }
function companionHubSpotsTick(server) {
  if (companionHubCfg.keepSpots === false) companionHubSpots.phase = 'save'
  let owner = companionHubOwner(server)
  // the player left (back to the title screen, or a server): the mod brings everyone over again on the next join
  if (!owner) { companionHubSpots.seenAt = 0; companionHubSpots.restore = null; if (companionHubCfg.keepSpots !== false) companionHubSpots.phase = 'wait'; return }
  let list = companionHubCompanions(server)
  let world = companionHubWorldKey(server)
  companionHubSpots.world = world
  if (companionHubSpots.phase == 'wait') {
    if (!list.length) return
    if (!companionHubSpots.seenAt) { companionHubSpots.seenAt = Date.now(); return }
    let later = companionHubStrs(companionHubCfg.arriving)   // v0.94.0: those who log on in a moment are not waited for
    let expected = Object.keys(companionHubCfg.charIds || {}).filter(n => later.indexOf(String(n).toLowerCase()) < 0)
    let ready = expected.every(n => list.some(e => companionHubName(e).toLowerCase() == n.toLowerCase()))
    let restore = companionHubSpots.restore
    if (!restore) {
      restore = companionHubSpots.restore = { row: companionHubSpotRow(server), seen: {}, back: [], stay: [], far: [] }
    }
    let row = restore.row
    if (!row || !row.spots) { companionHubSpots.phase = 'save'; companionHubSpots.restore = null; return }
    let back = restore.back, stay = restore.stay
    list.forEach(e => {
      let name = companionHubName(e)
      if (!row || !row.spots || restore.seen[name]) return
      restore.seen[name] = true
      let r = companionHubSpotBack(server, e, companionHubSpotOf(row, name))
      if (r == 'stay') stay.push(name)
      else if (r == 'back') back.push(name)
      else if (r == 'far') restore.far.push(name)
    })
    if (!ready && Date.now() - companionHubSpots.seenAt < 6000) return
    companionHubSpots.phase = 'save'
    companionHubSpots.restore = null
    companionHubEvent({ kind: 'spotsBack', back: back, stay: stay, far: restore.far, world: world })
    return
  }
  if (Date.now() - companionHubSpots.saveAt < 10000 || !list.length) return
  companionHubSpots.saveAt = Date.now()
  let data = companionHubTry(() => JsonIO.read('kubejs/${SPOTS_NAME}'))
  let out = [], mine = {}
  companionHubTry(() => (data && data.worlds ? data.worlds : []).forEach(r => {
    if (String(r.world) == world) { companionHubTry(() => r.spots.forEach(sp => { mine[String(sp[0]).toLowerCase()] = [String(sp[0]), String(sp[1]), Number(sp[2]), Number(sp[3]), Number(sp[4])] })); return }
    let sp = []
    companionHubTry(() => r.spots.forEach(q => sp.push([String(q[0]), String(q[1]), Number(q[2]), Number(q[3]), Number(q[4])])))
    out.push({ world: String(r.world), spots: sp })
  }))
  list.forEach(e => {
    let name = companionHubName(e)
    if (!name || companionHubTry(() => e.isAlive()) === false) return
    mine[name.toLowerCase()] = [name, companionHubDim(e), Math.round(e.x * 10) / 10, Math.round(e.y * 10) / 10, Math.round(e.z * 10) / 10]
  })
  out.push({ world: world, at: Date.now(), spots: Object.keys(mine).map(k => mine[k]) })
  companionHubTry(() => JsonIO.write('kubejs/${SPOTS_NAME}', { worlds: out }))
}
function companionHubBaseGuardTick(server) {
  if (companionHubCfg.baseGuard === false) return
  let zones = Object.keys(companionHubZones).map(k => companionHubZones[k]).filter(z => z.marked && z.guard.length)
  if (!zones.length) return
  let now = Date.now()
  let owner = companionHubOwner(server)
  let all = companionHubCompanions(server)
  all.forEach(e => companionHubBaseGuardTrail.push({ t: now, dim: companionHubDim(e), x: e.x, y: e.y, z: e.z, name: companionHubName(e), npc: true, hand: companionHubBaseGuardHand(companionHubName(e)) }))
  if (owner) companionHubBaseGuardTrail.push({ t: now, dim: companionHubDim(owner), x: owner.x, y: owner.y, z: owner.z, npc: false })
  companionHubBaseGuardTrail = companionHubBaseGuardTrail.filter(p => now - p.t < 30000)
  zones.forEach(zone => {
    let level = companionHubLevelOf(server, zone.dim)
    if (!level) return
    let trail = companionHubBaseGuardTrail.filter(p => p.dim == zone.dim && Math.abs(p.x - zone.x) <= zone.r + 16 && Math.abs(p.z - zone.z) <= zone.r + 16)
    if (!trail.some(p => p.npc)) return
    let n = Math.min(zone.guard.length, 500)
    for (let i = 0; i < n; i++) {
      zone.gi = (zone.gi + 1) % zone.guard.length
      let g = zone.guard[zone.gi]
      let b = companionHubTry(() => level.getBlock(g.x, g.y, g.z))
      if (!b) continue
      let id = companionHubShort(String(b.id))
      // Never erase something new to restore an empty snapshot. Player edits win even
      // if the zone wasn't scanned until long after the player left.
      if (g.playerEdit || g.id == 'air' || g.id == 'cave_air') {
        if (id) { g.id = id; g.st = companionHubTry(() => b.blockState); delete g.playerEdit }
        continue
      }
      if (id == g.id) continue
      let close = (p, d) => { let dx = p.x - (g.x + 0.5), dy = p.y - (g.y + 0.5), dz = p.z - (g.z + 0.5); return dx * dx + dy * dy + dz * dz <= d * d }
      let byNames = {}
      trail.forEach(p => { if (p.npc && close(p, 7)) byNames[p.name] = true })
      let by = Object.keys(byNames)
      // v0.38.2: the player only when within reach (5.5); 7 let companions take walls apart while the player stood inside
      // v0.47.1 (12-05 17:12 Alex broke the base floor for water with the player 5 blocks away - taken for the
      // player's doing): the player only when nearer to the block than every companion that was there
      let d2 = p => { let dx = p.x - (g.x + 0.5), dy = p.y - (g.y + 0.5), dz = p.z - (g.z + 0.5); return dx * dx + dy * dy + dz * dz }
      let npcNear = 1e9
      trail.forEach(p => { if (p.npc && close(p, 5.5)) npcNear = Math.min(npcNear, d2(p)) })
      let player = trail.some(p => !p.npc && close(p, 5.5) && d2(p) < npcNear)
      let hand = trail.some(p => p.npc && p.hand && close(p, 9))
      if (!by.length || player || hand || companionHubBaseGuardSame(g.id, id)) { g.id = id; g.st = companionHubTry(() => b.blockState); continue }
      if (companionHubCellTaken(all, owner, zone.dim, g.x, g.y, g.z)) continue
      let ok = g.st && companionHubPosCls ? companionHubTry(() => { level.setBlockAndUpdate(new companionHubPosCls(g.x, g.y, g.z), g.st); return true }) === true : false
      if (!ok) ok = companionHubTry(() => { b.set('minecraft:' + g.id); return true }) === true
      if (ok) {
        companionHubGuardNotice(server, '기지', g)
        companionHubGuardRepeat(g, zone.dim, all, g.id)
        companionHubBaseGuardSeen++
        companionHubEvent({ kind: 'baseGuard', name: by[0], block: g.id, was: id, x: g.x, y: g.y, z: g.z })
      } else { g.id = id; g.st = companionHubTry(() => b.blockState) }
    }
  })
}
function companionHubProtected(dim, x, y, z) {
  let hit = false
  ;(companionHubCfg.protect || []).forEach(p => {
    if (hit || (p.dim && dim && p.dim != dim)) return
    let r = Number(p.r) || 10
    if (Math.abs(x - p.x) <= r && Math.abs(z - p.z) <= r && y >= p.y - 6 && y <= p.y + 12) hit = true
  })
  return hit
}
function companionHubSettlement(e) {
  let dim = companionHubDim(e), near = false
  ;(companionHubCfg.protect || []).forEach(p => {
    if ((p.dim || 'minecraft:overworld') == dim && Math.abs(e.x - p.x) <= Number(p.r || 10) + 32 && Math.abs(e.z - p.z) <= Number(p.r || 10) + 32) near = true
  })
  return near || (dim!=companionHubCavern && companionHubTry(() => e.level.isCloseToVillage(e.blockPosition(), 2)) === true)
}
function companionHubLevelOf(server, dim) {
  let found = null
  companionHubTry(() => server.getAllLevels().forEach(l => { if (!found && String(l.dimension) == String(dim || 'minecraft:overworld')) found = l }))
  return found
}
function companionHubProtectTick(server) {
  let want = companionHubCfg.protect || []
  let keys = {}
  let store = companionHubPlacedCls ? companionHubTry(() => companionHubPlacedCls.get()) : null
  let owner = companionHubOwner(server)
  want.forEach(p => {
    let r = Math.max(2, Math.min(16, Math.floor(Number(p.r) || 10)))
    let dim = String(p.dim || 'minecraft:overworld')
    let key = [dim, Math.floor(p.x), Math.floor(p.y), Math.floor(p.z), r].join(',')
    keys[key] = true
    let zone = companionHubZones[key]
    if (!zone) zone = companionHubZones[key] = { key: key, dim: dim, x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z), r: r, layer: 0, positions: [], added: [], marked: false, guard: [], gi: 0 }
    if (zone.marked || !companionHubPosCls) return
    // the blocks are read layer by layer (one per half second), only while the player is near enough for them to be loaded
    if (!owner || companionHubDim(owner) != dim || Math.abs(owner.x - zone.x) > 96 || Math.abs(owner.z - zone.z) > 96) return
    let level = companionHubLevelOf(server, dim)
    if (!level) return
    let y = zone.y - 6 + zone.layer   // v0.35.1: from 6 under the place (floors, cellars; 11-27 23:39 gravel at y-4 under the base was dug)
    let ring = r + 8
    for (let x = zone.x - ring; x <= zone.x + ring; x++) for (let z = zone.z - ring; z <= zone.z + ring; z++) {
      let id = companionHubTry(() => companionHubShort(level.getBlock(x, y, z).id)) || 'air'
      let inside = Math.abs(x - zone.x) <= r && Math.abs(z - zone.z) <= r
      if (!inside) {
        // v0.35.1: just outside the place only fences / walls / gates and the ground they stand on (pens next to the base)
        if (!/_fence$|_fence_gate$|_wall$/.test(id)) continue
        ;[[0, 0, 0], [0, -1, 0], [1, -1, 0], [-1, -1, 0], [0, -1, 1], [0, -1, -1], [0, -2, 0]].forEach(d => {
          let fx = x + d[0], fy = y + d[1], fz = z + d[2]
          let fid = companionHubTry(() => companionHubShort(level.getBlock(fx, fy, fz).id)) || 'air'
          if (/^(air|cave_air|water|lava)$/.test(fid)) return
          let fp = new companionHubPosCls(fx, fy, fz)
          zone.positions.push(fp)
          companionHubBaseGuardAdd(zone, level, fx, fy, fz, fid)
        })
        continue
      }
      // crops and plants stay free: harvesting the base's farm is fine
      if (/^(air|cave_air|void_air|water|lava|wheat|carrots|potatoes|beetroots|melon|pumpkin|(attached_)?(melon|pumpkin)_stem|sugar_cane|sweet_berry_bush|cocoa|nether_wart|bamboo|kelp|kelp_plant|seagrass|tall_seagrass|short_grass|grass|tall_grass|fern|large_fern|dead_bush|[a-z_]+_sapling|dandelion|poppy|[a-z_]+_tulip|cornflower|oxeye_daisy|azure_bluet|allium|blue_orchid|lily_of_the_valley|sunflower|lilac|rose_bush|peony|snow|torch|wall_torch)$/.test(id)) continue
      let pos = new companionHubPosCls(x, y, z)
      zone.positions.push(pos)
      companionHubBaseGuardAdd(zone, level, x, y, z, id)
      if (store && companionHubTry(() => store.contains(dim, pos)) === false) { companionHubTry(() => store.add(dim, pos)); zone.added.push(pos); companionHubMarks[dim + '|' + x + ',' + y + ',' + z] = true }
    }
    zone.layer++
    if (zone.layer > 18) { zone.marked = true; companionHubEvent({ kind: 'protect', x: zone.x, y: zone.y, z: zone.z, r: r, blocks: zone.positions.length }) }
  })
  Object.keys(companionHubZones).forEach(k => {
    if (keys[k]) return
    let zone = companionHubZones[k]
    if (store) zone.added.forEach(pos => companionHubTry(() => { store.remove(zone.dim, pos); delete companionHubMarks[zone.dim + '|' + pos.getX() + ',' + pos.getY() + ',' + pos.getZ()] }))
    delete companionHubZones[k]
  })
  // the mod refills its own "avoid breaking" list whenever a task starts or ends: put ours back when it is gone
  companionHubCompanions(server).forEach(e => {
    let dim = companionHubDim(e)
    Object.keys(companionHubZones).forEach(k => {
      let zone = companionHubZones[k]
      if (!zone.marked || !zone.positions.length || zone.dim != dim || Math.abs(e.x - zone.x) > zone.r + 48 || Math.abs(e.z - zone.z) > zone.r + 48) return
      let extra = companionHubTry(() => e.controller.getExtraBaritoneSettings())
      if (!extra) return
      if (companionHubTry(() => Boolean(extra.getBlocksToAvoidBreaking().contains(zone.positions[0])))) return
      zone.positions.forEach(pos => companionHubTry(() => extra.avoidBlockBreak(pos)))
    })
  })
}

// Building (v0.16): the hub sends a blueprint as a list of cells [dx, dy, dz, slots, props, flags]. The script finds
// a free spot (or checks the one given), walks the companion around the site and places each block from the
// companion's OWN inventory, bottom up. Only empty / replaceable cells are filled; nothing is ever broken.
let companionHubBuilds = []
// v0.134.0: a world made in creative (its own default game mode, not what a player switched to with /gamemode): there
// the hub's builders place blocks without having them. A survival world never answers true.
function companionHubCreative(server) {
  return companionHubTry(() => String(server.getDefaultGameType().getName()) == 'creative') === true
}
// the block for a slot nobody has to carry: what the builder holds, the named block, else a plain one of that kind
let companionHubFreeBlocks = { planks: 'oak_planks', log: 'oak_log', stone: 'cobblestone', dirt: 'dirt', glass: 'glass', door: 'oak_door', torch: 'torch', fence: 'oak_fence', gate: 'oak_fence_gate', note: 'note_block', plate: 'oak_pressure_plate', any: 'oak_planks' }
function companionHubFreeItem(e, slots, prefer) {
  if (prefer) return prefer
  let first = String(slots[0])
  if (first.charAt(0) == '=') return companionHubShort(first.slice(1))
  return companionHubPick(e, slots, null) || companionHubFreeBlocks[first] || null
}
let companionHubGroups = {
  planks: id => /_planks$/.test(id),
  log: id => /_(log|wood|stem|hyphae)$/.test(id),
  stone: id => /^(cobblestone|cobbled_deepslate|stone|stone_bricks|mossy_cobblestone|bricks|sandstone|deepslate_bricks|andesite|diorite|granite|polished_andesite|polished_diorite|polished_granite|blackstone|tuff|mud_bricks)$/.test(id),
  dirt: id => /^(dirt|coarse_dirt|rooted_dirt|mud)$/.test(id),
  glass: id => /^(glass|tinted_glass|[a-z_]+_stained_glass)$/.test(id),
  door: id => /_door$/.test(id) && id != 'iron_door',
  torch: id => id == 'torch',
  fence: id => /_fence$/.test(id),
  gate: id => /_fence_gate$/.test(id),
  note: id => id == 'note_block',
  plate: id => /_pressure_plate$/.test(id)
}
companionHubGroups.any = id => companionHubGroups.planks(id) || companionHubGroups.log(id) || companionHubGroups.stone(id) || companionHubGroups.dirt(id)
// v0.34: a slot "=oak_planks" is that exact item (the box builder's chosen material)
function companionHubSlot(g) { g = String(g); return companionHubGroups[g] || (g.charAt(0) == '=' ? (id => id == g.slice(1)) : null) }
function companionHubCanPlace(level, x, y, z, block) {
  let b = block || level.getBlock(x, y, z)
  let id = String(b.id)
  if (id == 'minecraft:lava') return false
  let st = b.blockState
  if (st.isAir()) return true
  return companionHubTry(() => st.canBeReplaced()) === true
}
function companionHubPick(e, slots, prefer) {
  let counts = companionHubCounts(e)
  let fits = id => slots.some(g => companionHubSlot(g) && companionHubSlot(g)(id))
  if (prefer && counts[prefer] > 0 && fits(prefer)) return prefer
  for (let gi = 0; gi < slots.length; gi++) {
    let g = companionHubSlot(slots[gi])
    if (!g) continue
    let best = null
    Object.keys(counts).forEach(id => { if (counts[id] > 0 && g(id) && (!best || counts[id] > counts[best])) best = id })
    if (best) return best
  }
  return null
}
// Ground level near y: the first air cell (with air above) that stands on something solid.
function companionHubGround(level, x, y, z) {
  for (let yy = y + 3; yy >= y - 8; yy--) if (companionHubFree(level, x, yy - 1, z) == 'solid' && companionHubCanPlace(level, x, yy, z) && companionHubCanPlace(level, x, yy + 1, z)) return yy
  return null
}
// Only the floor layer of a player-marked footprint may replace plain construction blocks.
function companionHubFloorAllowed(level,x,y,z,job) {
  if (companionHubFloorGround(level,x,y,z)) return true
  if (!job.marked) return false
  let b=level.getBlock(x,y,z), id=companionHubShort(b.id)
  return !b.entity && id.indexOf(':')<0 && (companionHubGroups.any(id) || companionHubGroups.glass(id) ||
    /^(?:smooth_stone|polished_deepslate|deepslate_tiles|quartz_block|terracotta|[a-z_]+_(?:terracotta|concrete|wool))$/.test(id))
}
function companionHubSiteOk(level, ox, oy, oz, job) {
  let ground = 0, cells = 0
  for (let x = 0; x < job.w; x++) for (let z = 0; z < job.d; z++) {
    let bx=ox+x,bz=oz+z
    if (job.bp=='farm_fence' && x>0 && x<job.w-1 && z>0 && z<job.d-1) continue
    for (let y=0;y<job.h;y++) {
      let b=level.getBlock(bx,oy+y,bz), water=String(b.id)=='minecraft:water'
      if (water) {
        if (y!=0 || !job.marked) return false
      } else if (!companionHubCanPlace(level,bx,oy+y,bz,b) && !(y==0 && job.sunk && companionHubFloorAllowed(level,bx,oy,bz,job)) && !companionHubSiteSoft(level,bx,oy+y,bz,job)) return false
    }
    cells++
    let support=companionHubFree(level,bx,job.sunk?oy:oy-1,bz)
    if (job.bp=='farm_fence' && support!='solid') return false
    if (job.marked && support=='water') { ground++; job.overWater=true }
    else if (job.sunk ? companionHubFloorAllowed(level,bx,oy,bz,job) : support=='solid') ground++
  }
  return ground >= cells * (job.sunk ? 0.75 : 0.6)
}
// v0.46.3: natural ground a house floor may replace (the block comes back into the builder's pockets as its drop)
let companionHubNaturalRe = /^(grass_block|dirt|coarse_dirt|podzol|mycelium|rooted_dirt|mud|sand|red_sand|gravel|clay|stone|andesite|diorite|granite|tuff|deepslate|calcite|snow_block|moss_block|netherrack|soul_sand|soul_soil|end_stone)$/
let companionHubNaturalDrop = { grass_block: 'dirt', podzol: 'dirt', mycelium: 'dirt', rooted_dirt: 'dirt', stone: 'cobblestone', deepslate: 'cobbled_deepslate', snow_block: 'snowball', clay: 'clay_ball' }
function companionHubFloorGround(level, x, y, z) {
  return companionHubNaturalRe.test(companionHubTry(() => companionHubShort(String(level.getBlock(x, y, z).id))) || '')
}
let companionHubBuiltRe = /^(dirt_path|farmland|wheat|carrots|potatoes|beetroots|melon_stem|pumpkin_stem|sugar_cane|bell|hay_block|composter|crafting_table|furnace|chest|barrel|lectern|smoker|blast_furnace|cartography_table|fletching_table|smithing_table|loom|stonecutter|grindstone|cobblestone|mossy_cobblestone|bricks|glass|glass_pane|torch|wall_torch|lantern|ladder|bookshelf|[a-z_]+_(planks|slab|stairs|door|trapdoor|fence|fence_gate|bed|wool|carpet|terracotta|concrete|glass|glass_pane|wall|sign|wall_sign|pressure_plate|button)|stripped_[a-z_]+|smooth_[a-z_]+|polished_[a-z_]+)$/
function companionHubSiteClear(level, ox, oy, oz, job) {
  let avoid = job.avoid || []
  let m = 2
  for (let i = 0; i < avoid.length; i++) {
    let a = avoid[i]
    if (a.length == 4) {   // v0.160.0: a building's own outline, two blocks around it stay free
      if (ox <= a[2] + 2 && ox + job.w - 1 >= a[0] - 2 && oz <= a[3] + 2 && oz + job.d - 1 >= a[1] - 2) return false
      continue
    }
    let nx = Math.max(ox - 1, Math.min(Number(a[0]), ox + job.w)), nz = Math.max(oz - 1, Math.min(Number(a[1]), oz + job.d))
    if (Math.hypot(nx - Number(a[0]), nz - Number(a[1])) < Number(a[2])) return false
  }
  // v0.92.0: a plan built on its own (no marked spot) keeps one block off anything built too
  if (job.plan) m = 1
  else if (!job.house) return true
  for (let x = -m; x < job.w + m; x++) for (let z = -m; z < job.d + m; z++) for (let y = -1; y <= 1; y++) {
    let id = companionHubTry(() => companionHubShort(String(level.getBlock(ox + x, oy + y, oz + z).id))) || ''
    if (companionHubBuiltRe.test(id)) return false
  }
  return true
}
let companionHubSoftRe = /^(short_grass|grass|tall_grass|fern|large_fern|dead_bush|dandelion|poppy|blue_orchid|allium|azure_bluet|[a-z]+_tulip|oxeye_daisy|cornflower|lily_of_the_valley|torchflower|sunflower|lilac|rose_bush|peony|pink_petals|brown_mushroom|red_mushroom|snow|moss_carpet|vine|glow_lichen|hanging_roots|[a-z_]+_sapling|azalea|flowering_azalea|cobweb|seagrass|tall_seagrass)$/
let companionHubSoftKeep = /^(dandelion|poppy|blue_orchid|allium|azure_bluet|[a-z]+_tulip|oxeye_daisy|cornflower|lily_of_the_valley|torchflower|sunflower|lilac|rose_bush|peony|[a-z_]+_sapling|azalea|flowering_azalea|brown_mushroom|red_mushroom)$/
function companionHubSiteSoft(level, x, y, z, job) {
  let b = companionHubTry(() => level.getBlock(x, y, z))
  if (!b) return ''
  let id = companionHubShort(String(b.id)), dim = job.dim || String(level.dimension)
  if (companionHubSoftRe.test(id)) return companionHubBuilt(dim, x, y, z) ? '' : 'plant'
  if (/_leaves$/.test(id)) return companionHubTry(() => String(b.properties.get('persistent'))) == 'true' ? '' : 'leaves'
  if (!companionHubLogRe.test(id) || /^stripped_/.test(id) || companionHubBuilt(dim, x, y, z)) return ''
  if (!job.treeOk) job.treeOk = {}
  let k = x + ',' + y + ',' + z
  if (job.treeOk[k] === undefined) {
    let by = y
    while (by > y - 30 && companionHubLogRe.test(companionHubTry(() => companionHubShort(String(level.getBlock(x, by - 1, z).id))) || '')) by--
    let logs = companionHubTreeLogsAt(level, x, by, z, dim)
    let tree = logs.length > 0 && logs.length < 160 && (companionHubTry(() => companionHubTreeLeaves(level, logs)) || []).length >= 3
    logs.forEach(c => { job.treeOk[c[0] + ',' + c[1] + ',' + c[2]] = tree })
    job.treeOk[k] = tree
  }
  return job.treeOk[k] ? 'tree' : ''
}
function companionHubClearSoft(server, e, level, x, y, z, kind, job) {
  if (!job.cleared) job.cleared = { plants: 0, trees: 0, logs: 0, i: 0 }
  let give = (id, n) => { while (n > 0) { let k = Math.min(64, n); n -= k; let st = companionHubTry(() => Item.of(companionHubFullId(id), k)); if (st && e) companionHubPut(e, [st]) } }
  if (kind == 'tree') {
    let by = y, dim = job.dim || String(level.dimension)
    while (by > y - 30 && companionHubLogRe.test(companionHubTry(() => companionHubShort(String(level.getBlock(x, by - 1, z).id))) || '')) by--
    let logs = companionHubTreeLogsAt(level, x, by, z, dim)
    let leaves = companionHubTry(() => companionHubTreeLeaves(level, logs)) || []
    leaves.concat(logs).forEach(c => companionHubTry(() => level.getBlock(c[0], c[1], c[2]).set('minecraft:air')))
    let got = {}
    logs.forEach(c => { got[c[3]] = (got[c[3]] || 0) + 1 })
    Object.keys(got).forEach(id => give(id, got[id]))
    if (logs.length) { job.cleared.trees++; job.cleared.logs += logs.length }
    companionHubTry(() => server.runCommandSilent('execute in ' + String(level.dimension) + ' run playsound minecraft:block.wood.break block @a ' + (x + 0.5) + ' ' + y + ' ' + (z + 0.5) + ' 1 0.8'))
    return
  }
  let id = companionHubTry(() => companionHubShort(String(level.getBlock(x, y, z).id))) || ''
  companionHubTry(() => level.getBlock(x, y, z).set('minecraft:air'))
  if (kind == 'plant' && companionHubSoftKeep.test(id)) give(id, 1)
  job.cleared.plants++
}
// v0.89.0: a planned project (build_plan) follows the ground: each column's first free cell above solid ground,
// looked up once before anything is placed (what the companion builds must not lift the next column)
// v0.89.0: the ground of a site's middle column, looking through plants and a tree standing there
function companionHubSiteGround(level, x, y, z, job) {
  let free = yy => companionHubCanPlace(level, x, yy, z) || !!companionHubSiteSoft(level, x, yy, z, job)
  for (let yy = y + 3; yy >= y - 8; yy--) if (companionHubFree(level, x, yy - 1, z) == 'solid' && !companionHubSiteSoft(level, x, yy - 1, z, job) && free(yy) && free(yy + 1)) return yy
  return null
}
function companionHubPlanGround(level, x, y0, z, job) {
  let own = (yy) => job.clean ? companionHubPlanOwn(level, x, yy, z, job) : false   // v0.171.0: its own unfinished blocks are no ground
  for (let y = y0 + 6; y >= y0 - 8; y--) {
    if (companionHubFree(level, x, y - 1, z) != 'solid' || companionHubSiteSoft(level, x, y - 1, z, job) || own(y - 1)) continue
    if (companionHubCanPlace(level, x, y, z) || companionHubSiteSoft(level, x, y, z, job) || own(y)) return y
    return null
  }
  return null
}
// v0.171.0: is that one of the blocks this plan is made of? (op.clean: an unfinished build is drawn again at its old place)
function companionHubPlanOwn(level, x, y, z, job) {
  if (!job.ids) { job.ids = {}; companionHubArr(job.cells).forEach(c => { companionHubArr(c[3]).forEach(g => { if (String(g).charAt(0) == '=') job.ids[String(g).slice(1)] = true }) }) }
  return job.ids[companionHubShort(String(level.getBlock(x, y, z).id))] === true
}
let companionHubBaseSlots = ['=cobblestone', '=stone', '=cobbled_deepslate', '=dirt']
function companionHubPlanLevel(level, ox, oy, oz, job) {
  let cols = {}, groups = {}, miss = 0, bad = 0, limit = Math.max(2, Math.floor(job.cells.length / 10)), spread = 0
  for (let i = 0; i < job.cells.length; i++) {
    let c = job.cells[i], k = (ox + Number(c[0])) + ',' + (oz + Number(c[2]))
    if (!cols[k]) {
      cols[k] = { x: ox + Number(c[0]), z: oz + Number(c[2]), low: 99, g: companionHubPlanGround(level, ox + Number(c[0]), oy, oz + Number(c[2]), job), n: -1, own: '' }
      if (cols[k].g === null && ++miss > limit) return false
    }
    cols[k].low = Math.min(cols[k].low, Number(c[1]))
  }
  for (let i = 0; i < job.level.length; i++) {
    let q = job.level[i], col = cols[(ox + q[0]) + ',' + (oz + q[1])]
    if (!col) continue
    col.n = q[2]; col.own = q[3]
    if (!groups[q[2]]) groups[q[2]] = { top: null, bottom: null }
    if (col.g === null) continue
    let G = groups[q[2]], t = col.g - col.low
    if (G.top === null || t > G.top) G.top = t
    if (col.low == 0 && (G.bottom === null || t < G.bottom)) G.bottom = t
  }
  let ks = Object.keys(cols), sup = [], base = null
  for (let i = 0; i < ks.length; i++) {
    let col = cols[ks[i]], G = col.n >= 0 ? groups[col.n] : null
    if (G && G.top !== null) {
      job.gy[ks[i]] = G.top
      if (base === null || G.top > base) base = G.top
      if (G.bottom !== null) spread = Math.max(spread, G.top - G.bottom)
      if (col.low == 0 && col.g !== null && col.g < G.top) {
        let edge = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(d => { let o = cols[(col.x + d[0]) + ',' + (col.z + d[1])]; return !o || o.n != col.n || o.low > 0 })
        if (edge) for (let y = col.g; y < G.top; y++) sup.push([col.x, y, col.z, col.own ? [col.own].concat(companionHubBaseSlots) : companionHubBaseSlots])
      }
    } else job.gy[ks[i]] = col.g
  }
  for (let i = 0; i < job.cells.length; i++) {
    let c = job.cells[i], x = ox + Number(c[0]), z = oz + Number(c[2]), g = job.gy[x + ',' + z]
    if (g === null || g === undefined) { if (++bad > limit) return false; continue }
    let y = g + Number(c[1])
    if (!companionHubCanPlace(level, x, y, z) && !companionHubSiteSoft(level, x, y, z, job) && !(job.clean && companionHubPlanOwn(level, x, y, z, job)) && ++bad > limit) return false
  }
  // gentle ground first; a steeper spot is remembered in case there is nothing else near
  if (spread > (job.fixed ? 8 : job.steep || (job.wide ? 4 : 2))) {
    if (!job.fixed && !job.wide && spread <= 6 && (!job.slope || spread < job.slope[2])) job.slope = [ox + Math.floor(job.w / 2), oz + Math.floor(job.d / 2), spread]
    return false
  }
  job.sup = sup; job.baseY = base
  return true
}
// v0.171.0: an unfinished build goes on: '' = it may, else why not. Counts what of it stands.
function companionHubFillCheck(level, job) {
  let hit = 0, first = 0
  for (let cx = job.ox >> 4; cx <= (job.ox + job.w - 1) >> 4; cx++) for (let cz = job.oz >> 4; cz <= (job.oz + job.d - 1) >> 4; cz++)
    if (companionHubTry(() => level.hasChunk(cx, cz)) !== true) return 'too far away'
  for (let i = 0; i < job.cells.length; i++) {
    let c=job.cells[i], same=companionHubFillHas(level, job, c)
    if (job.deckDim) {
      // Extend only an intact recorded deck. Do not claim or clear later player additions.
      if (i<job.had ? !same : !companionHubRoomFloor(level,job.ox+Number(c[0]),job.oy+Number(c[1]),job.oz+Number(c[2]))) return 'platform changed'
    }
    if (!same) continue
    hit++
    if (i < job.had) first++
  }
  job.left = job.cells.length - hit
  return job.had >= 4 && first < job.had * 0.4 ? 'it was taken down' : ''
}
function companionHubFillHas(level, job, c) {
  let id = companionHubShort(String(level.getBlock(job.ox + Number(c[0]), job.oy + Number(c[1]), job.oz + Number(c[2])).id))
  return companionHubArr(c[3]).some(g => String(g) == '=' + id) ? id : ''
}
function companionHubPlanSiteOk(level, ox, oy, oz, job) {
  job.gy = {}
  if (job.level) return companionHubPlanLevel(level, ox, oy, oz, job)
  if (job.room) { job.cells.forEach(c => { job.gy[(ox + Number(c[0])) + ',' + (oz + Number(c[2]))] = oy }); return true }
  let bad = 0, limit = Math.max(2, Math.floor(job.cells.length / 10))   // v0.160.0: gives up on a spot early, so more spots can be looked at
  for (let i = 0; i < job.cells.length; i++) {
    let c = job.cells[i], x = ox + Number(c[0]), z = oz + Number(c[2]), k = x + ',' + z
    if (job.gy[k] === undefined) job.gy[k] = companionHubPlanGround(level, x, oy, z, job)
    let g = job.gy[k]
    if (g === null) { if (++bad > limit) return false; continue }
    let y = g + Number(c[1])
    if (!companionHubCanPlace(level, x, y, z) && !companionHubSiteSoft(level, x, y, z, job) && !(job.clean && companionHubPlanOwn(level, x, y, z, job)) && ++bad > limit) return false
  }
  // a few cells in the way (a stone, a fence post) are skipped; more means it is not the spot
  return bad <= limit
}
function companionHubRing(r) {
  if (r == 0) return [[0, 0]]
  let out = []
  for (let a = -r; a <= r; a += 2) { out.push([a, -r]); out.push([a, r]) }
  for (let a = -r + 2; a <= r - 2; a += 2) { out.push([-r, a]); out.push([r, a]) }
  return out
}
// Nearest point on a ring 2 blocks outside the footprint (where the companion stands while placing).
function companionHubStand(job, x, z) {
  if (job.overWater && job.placedPos.length) {
    let best=null, d=1e9
    job.placedPos.forEach(p=>{
      let dist=Math.hypot(x-p[0],z-p[2])
      if (p[1]==job.oy && dist>=1 && dist<d && p[0]>job.ox && p[0]<job.ox+job.w-1 && p[2]>job.oz && p[2]<job.oz+job.d-1) {
        best=[p[0],p[2]]; d=dist
      }
    })
    if (best) return best
  }
  let x0 = job.ox - 2, x1 = job.ox + job.w + 1, z0 = job.oz - 2, z1 = job.oz + job.d + 1
  let sx = Math.min(Math.max(x, x0), x1), sz = Math.min(Math.max(z, z0), z1)
  let dl = sx - x0, dr = x1 - sx, dt = sz - z0, db = z1 - sz
  let m = Math.min(dl, dr, dt, db)
  if (m == dl) sx = x0; else if (m == dr) sx = x1; else if (m == dt) sz = z0; else sz = z1
  return [sx, sz]
}
function companionHubOccupied(server, x, y, z) {
  let hit = false
  let all = companionHubCompanions(server).slice()
  let o = companionHubOwner(server)
  if (o) all.push(o)
  all.forEach(e => { if (!hit && e.x > x - 0.3 && e.x < x + 1.3 && e.z > z - 0.3 && e.z < z + 1.3 && e.y < y + 1 && e.y + 1.8 > y) hit = true })
  return hit
}
// Work only inside the verified footprint supplied by the hub. Never replace a block.
let companionHubRoomRest = {}
// One removable decoration, immediately outside the recorded entrance. Never cut or replace terrain.
function companionHubYard(server, op) {
  let cfg=companionHubCfg, name=String(op.name), key=name.toLowerCase(), role=(cfg.roles||{})[key]
  if (!(op.until>Date.now()) || cfg.allowBuild===false || cfg.freeActivities===false || (role!='friend' && role!='free') ||
      String(op.owner).toLowerCase()!=key || (!cfg.ownPath && !cfg.ownGarden)) return
  let e=companionHubByName(server,name), b=op.box, d=op.door, dim=String(op.dim)
  if (!e || !(Number(e.health)>8) || companionHubDim(e)!=dim || companionHubHandsBusy(name) || companionHubBusy(e)!==false ||
      companionHubTry(()=>e.isInWater()) || companionHubTry(()=>e.isOnFire()) || !b || !d || b.length!=6 || d.length!=3) return
  let x0=Number(b[0]),z0=Number(b[2]),x1=Number(b[3]),z1=Number(b[5]),x=Number(d[0]),y=Number(d[1]),z=Number(d[2])
  if (![x0,z0,x1,z1,x,y,z].every(v=>isFinite(v) && v==Math.floor(v)) || x1-x0<4 || x1-x0>12 || z1-z0<4 || z1-z0>12 ||
      y!=Number(b[1])+1 || Math.abs(e.y-y)>2) return
  let dx=z>z0 && z<z1 ? (x==x0?-1:x==x1?1:0) : 0, dz=x>x0 && x<x1 ? (z==z0?-1:z==z1?1:0) : 0
  let level=e.level, block=(a,h,c)=>level.getBlock(a,h,c)
  if ((!dx && !dz) || !level.hasChunk(x>>4,z>>4) || !/_door$/.test(String(block(x,y,z).id))) return
  let taken=companionHubCompanions(server).slice(), keep=(cfg.jobItems||{})[key]||[]
  server.getPlayerList().getPlayers().forEach(p=>taken.push(p))
  let carpet=/^minecraft:(moss|white|orange|magenta|light_blue|yellow|lime|pink|gray|light_gray|cyan|purple|blue|brown|green|red|black)_carpet$/
  let garden=/^minecraft:(poppy|dandelion|azure_bluet|cornflower|oxeye_daisy|red_tulip|white_tulip|pink_tulip|orange_tulip|lantern)$/
  let stacks=companionHubStacks(e).filter(st=>st && !st.isEmpty() && keep.indexOf(companionHubShort(st.id))<0 && companionHubTry(()=>st.hasTag())!==true)
  let pathOpen=cfg.ownPath===true
  for (let i=0;i<8;i++) {
    let path=i<4
    if (path ? !pathOpen : cfg.ownGarden!==true) continue
    let ahead=path?i+1:i<6?1:3, side=path?0:i%2?2:-2, a=x+dx*ahead+dz*side,c=z+dz*ahead-dx*side
    if (path) pathOpen=false
    if (!level.hasChunk(a>>4,c>>4) || Math.pow(e.x-a-0.5,2)+Math.pow(e.z-c-0.5,2)>25) continue
    let reserved=(cfg.protect||[]).some(p=>(!p.dim || p.dim==dim) && Math.abs(a-p.x)<=p.r && Math.abs(c-p.z)<=p.r && y>=p.y-6 && y<=p.y+12 &&
      !(p.home==key && p.x==Math.floor((x0+x1)/2) && p.z==Math.floor((z0+z1)/2) && p.y==y-1))
    if (reserved || companionHubBuilt(dim,a,y-1,c) || !/^minecraft:(grass_block|dirt)$/.test(String(block(a,y-1,c).id))) continue
    let spot=block(a,y,c)
    if (path && carpet.test(String(spot.id))) { pathOpen=true; continue }
    if (!spot.blockState.isAir() || !block(a,y+1,c).blockState.isAir() || companionHubCellTaken(taken,null,dim,a,y,c)) continue
    let st=stacks.find(t=>(path?carpet:garden).test(String(t.id)))
    if (!st) continue
    let id=String(st.id), item=st.split(1)
    if (companionHubTry(()=>{spot.set(id);return String(block(a,y,c).id)==id})!==true) {
      if (String(block(a,y,c).id)==id) block(a,y,c).set('minecraft:air')
      companionHubPut(e,[item])
      return
    }
    companionHubEvent({kind:'yard',name:name,item:companionHubShort(id),path:path})
    return
  }
}
// Only loose vanilla snow on the floor is replaceable. Keep snow blocks,
// carpets, plants, containers and all other occupied cells intact.
function companionHubRoomFloor(level,x,y,z) {
  let b=level.getBlock(x,y,z)
  return b.blockState.isAir() || String(b.id)=='minecraft:snow'
}
// Vanilla single flowers with an actual pot variant. Leave named items and existing plants alone.
function companionHubPotFlower(e,p) {
  let level=e.level
  if (String(level.getBlock(p[0],p[1],p[2]).id)!='minecraft:flower_pot') return ''
  let st=companionHubStacks(e).find(s=>s && !s.isEmpty() && !s.nbt && !companionHubTry(()=>s.hasCustomHoverName()) &&
    /^minecraft:(dandelion|poppy|blue_orchid|allium|azure_bluet|red_tulip|orange_tulip|white_tulip|pink_tulip|oxeye_daisy|cornflower|lily_of_the_valley|torchflower)$/.test(String(s.id)))
  if (!st) return ''
  let id='potted_'+companionHubShort(st.id), one=st.split(1)
  let ok=companionHubTry(()=>{
    level.getBlock(p[0],p[1],p[2]).set('minecraft:'+id)
    return String(level.getBlock(p[0],p[1],p[2]).id)=='minecraft:'+id
  })
  if (ok) return id
  companionHubTry(()=>{
    let b=level.getBlock(p[0],p[1],p[2])
    if (b.blockState.isAir() || String(b.id)=='minecraft:'+id) b.set('minecraft:flower_pot')
  })
  companionHubPut(e,[one])
  return ''
}
function companionHubRoom(server, op) {
  let name = String(op.name), e = companionHubByName(server,name)
  if (!e || companionHubCfg.allowBuild === false || companionHubHandsBusy(name) || companionHubBusy(e)) return
  let level = e.level, dim = companionHubDim(e), b = op.box
  if (!b || b.length != 6 || dim != String(op.dim) || String(op.owner).toLowerCase() != name.toLowerCase()) return
  let x0=Number(b[0]), y=Number(b[1])+1, z0=Number(b[2]), x1=Number(b[3]), z1=Number(b[5])
  if (![x0,y,z0,x1,z1].every(v => isFinite(v) && v == Math.floor(v)) || x1-x0 < 4 || x1-x0 > 12 || z1-z0 < 4 || z1-z0 > 12) return
  let cx=Math.floor((x0+x1)/2), cz=Math.floor((z0+z1)/2)
  if (Math.abs(e.y-y)>3 || Math.pow(e.x-cx-0.5,2)+Math.pow(e.z-cz-0.5,2)>24*24) return
  for (let a=x0>>4; a<=(x1>>4); a++) for (let c=z0>>4; c<=(z1>>4); c++) if (!level.hasChunk(a,c)) return
  let category = id => {
    if (/^[a-z_]+_bed$/.test(id)) return 'bed'
    if (/^[a-z_]+_carpet$/.test(id)) return 'carpet'
    if (/^potted_/.test(id)) return 'flower_pot'
    return /^(furnace|crafting_table|lantern|flower_pot|bookshelf)$/.test(id) ? id : ''
  }
  let placed=[], found={}, spots=[], skipped={}, taken=companionHubCompanions(server).slice()
  let storage=0, chestSpace=false, pots=[]
  server.getPlayerList().getPlayers().forEach(p => taken.push(p))
  let air = (x,h,z) => level.getBlock(x,h,z).blockState.isAir()
  let free = (x,z) => x>x0 && x<x1 && z>z0 && z<z1 && x!=cx && z!=cz &&
    companionHubRoomFloor(level,x,y,z) && air(x,y+1,z) && !companionHubCellTaken(taken,null,dim,x,y,z) &&
    companionHubFree(level,x,y-1,z)=='solid' && !/magma|cactus|campfire/.test(String(level.getBlock(x,y-1,z).id))
  let walls = 0
  for (let x=x0; x<=x1; x++) for (let z=z0; z<=z1; z++) {
    if (x==x0 || x==x1 || z==z0 || z==z1) { if (!air(x,y,z)) walls++; continue }
    let floorId=String(level.getBlock(x,y,z).id)
    for (let h=y;h<=Math.min(y+2,Number(b[4]));h++) {
      let pot=h==y ? floorId : String(level.getBlock(x,h,z).id)
      if (pot=='minecraft:flower_pot') pots.push([x,h,z])
      if (pot=='minecraft:flower_pot' || /^minecraft:potted_/.test(pot)) found.flower_pot=true
    }
    if (/:(?:[a-z0-9_]+_)?(chest|barrel)$/.test(floorId) && !/ender_chest$/.test(floorId)) storage++
    let cat = category(companionHubShort(floorId))
    if (cat) found[cat]=true
    if ((x==x0+1 || x==x1-1 || z==z0+1 || z==z1-1) && free(x,z)) spots.push([x,z])
  }
  if (walls < (x1-x0+z1-z0)*1.5) return
  let missing = () => ['crafting_table','furnace','bed'].filter(k => !found[k] && (k!='furnace' || companionHubCfg.placeFurnace !== false) && (k!='bed' || dim=='minecraft:overworld'))
  let report = state => companionHubEvent({kind:'room',name:name,place:String(op.place),dim:dim,x:x0,y:y-1,z:z0,state:state,placed:placed,found:Object.keys(found),missing:missing(),storage:storage,chestSpace:chestSpace,emptyPots:pots.length,skipped:skipped})
  let items = {}
  companionHubStacks(e).forEach(st => {
    if (!st || st.isEmpty() || !/^minecraft:/.test(String(st.id))) return
    let id = companionHubShort(st.id), cat = category(id)
    if (id=='chest' && op.homeStorage && storage<2 && !st.nbt) cat='chest'
    if (!cat || found[cat] || /^potted_/.test(id) || items[cat]) return
    if (cat=='bed' && dim!='minecraft:overworld' || cat=='furnace' && companionHubCfg.placeFurnace === false) return
    // v0.66.2: only a renamed one is kept back (12-14 Zero's white bed, made and handed over by the player, was never
    // placed: extra item data alone made the old hasTag check skip it)
    if (companionHubTry(() => Boolean(st.hasCustomHoverName())) === true) { skipped[cat] = 'named'; return }
    items[cat] = st
  })
  if (e.x<=x0+1 || e.x>=x1 || e.z<=z0+1 || e.z>=z1 || Math.abs(e.y-y)>1.2) {
    if ((op.visit || Object.keys(items).length) && companionHubGoXZ && companionHubRoomFloor(level,cx,y,cz) && air(cx,y+1,cz) && companionHubFree(level,cx,y-1,cz)=='solid') {
      let task = new companionHubGoXZ(cx,cz)
      if (companionHubSoftWalk(e,task,true)) { e.controller.runUserTask(task); report('walking'); return }
    }
    report('outside'); return
  }
  let facing = (dx,dz) => dx>0 ? 'east' : dx<0 ? 'west' : dz>0 ? 'south' : 'north'
  let near = (x,z) => Math.pow(e.x-x-0.5,2)+Math.pow(e.z-z-0.5,2)<=25
  let seed = 0
  for (let i=0; i<name.length; i++) seed+=name.codePointAt(i)   // v0.93.1: the char-code method gives a java.lang.Character in Rhino (NaN)
  if (spots.length) spots=spots.slice(seed%spots.length).concat(spots.slice(0,seed%spots.length))
  // v0.66.2: when the wall cells are used up (table, furnace, lantern, chest …) a bed may go on any free interior cell
  // that is not on the walk from the door to the middle of the room
  let door = op.door && op.door.length == 3 ? [Number(op.door[0]), Number(op.door[2])] : null
  let walkway = (x,z) => door && ((door[0]==x0 || door[0]==x1) ? z==door[1] && Math.abs(x-cx)<=Math.abs(door[0]-cx) : x==door[0] && Math.abs(z-cz)<=Math.abs(door[1]-cz))
  let loose = (x,z) => x>x0 && x<x1 && z>z0 && z<z1 && !(x==cx && z==cz) && !walkway(x,z) &&
    companionHubRoomFloor(level,x,y,z) && air(x,y+1,z) && !companionHubCellTaken(taken,null,dim,x,y,z) &&
    companionHubFree(level,x,y-1,z)=='solid' && !/magma|cactus|campfire/.test(String(level.getBlock(x,y-1,z).id))
  let chestFits = (x,z) => !walkway(x,z) && ![[1,0],[-1,0],[0,1],[0,-1]].some(t=>/chest$/.test(String(level.getBlock(x+t[0],y,z+t[1]).id)))
  let looseSpots = []
  for (let x=x0+1; x<x1; x++) for (let z=z0+1; z<z1; z++) if (loose(x,z) && !spots.some(t => t[0]==x && t[1]==z)) looseSpots.push([x,z])
  ;['bed','crafting_table','furnace','chest','lantern','bookshelf','flower_pot','carpet'].forEach(cat => {
    let st=items[cat]
    if (!st || st.isEmpty() || placed.length>=3) return
    let id=String(st.id)
    let list = cat=='bed' ? spots.concat(looseSpots) : spots
    let tried = false
    for (let i=0; i<list.length; i++) {
      let x=list[i][0], z=list[i][1], extra=i>=spots.length
      let ok1 = extra ? loose : free
      if (!ok1(x,z) || !near(x,z)) continue
      if (cat=='chest' && !chestFits(x,z)) continue
      let wallX=x==x0+1 || x==x1-1
      let face=wallX ? facing(cx-x,0) : facing(0,cz-z)
      let head=null
      if (cat=='bed') {
        let dirs=[[0,-1],[0,1],[1,0],[-1,0]]
        let d=dirs.find(t => (extra || (wallX ? !t[0] : !t[1])) && (free(x+t[0],z+t[1]) || loose(x+t[0],z+t[1])) && near(x+t[0],z+t[1]))
        if (!d) continue
        tried = true
        face=facing(d[0],d[1]); head=level.getBlock(x+d[0],y,z+d[1])
      }
      let foot=level.getBlock(x,y,z), item=st.split(1)
      let before=[foot,head].map(p=>p && p.blockState)
      let ok=companionHubTry(() => {
        if (head) {
          foot.set(id,{part:'foot',facing:face})
          head.set(id,{part:'head',facing:face})
        } else if (cat=='furnace') foot.set(id,{facing:face})
        else foot.set(id)
        return String(level.getBlock(x,y,z).id)==id && (!head || String(level.getBlock(head.x,y,head.z).id)==id)
      })
      if (!ok) {
        ;[foot,head].forEach((p,k) => {
          if (!p || String(level.getBlock(p.x,y,p.z).id)!=id) return
          if (companionHubTry(()=>before[k].isAir())) level.getBlock(p.x,y,p.z).set('minecraft:air')
          else companionHubTry(()=>level.setBlock(p.pos,before[k],50))
        })
        companionHubPut(e,[item])
        skipped[cat] = 'could not set the block'
        return
      }
      if (cat=='crafting_table') companionHubTableAdd(dim,x,y,z)
      if (cat=='flower_pot') pots.push([x,y,z])
      if (cat=='chest') {
        storage++
        companionHubEvent({kind:'chestPlaced',name:name,ok:true,x:x,y:y,z:z,dim:dim,why:'room'})
      }
      found[cat]=true; placed.push(companionHubShort(id))
      break
    }
    if (!found[cat] && !skipped[cat]) skipped[cat] = cat=='bed' && !tried ? 'no two free floor cells side by side' : 'no free spot'
  })
  pots=pots.filter(p=>{
    if (placed.length>=3 || !near(p[0],p[2])) return true
    let planted=companionHubPotFlower(e,p)
    if (!planted) return true
    placed.push(planted)
    return false
  })
  if (op.homeStorage && storage<2) chestSpace=spots.some(t=>free(t[0],t[1]) && near(t[0],t[1]) && chestFits(t[0],t[1]))
  if (op.rest && found.bed) companionHubRoomRest[name.toLowerCase()]=Date.now()+45000
  report('inside')
}
let companionHubPutCls = null
function companionHubPutClasses() {
  if (!companionHubPutCls) companionHubPutCls = {
    item: Java.loadClass('net.minecraft.world.item.BlockItem'), ctx: Java.loadClass('net.minecraft.world.item.context.BlockPlaceContext'),
    hit: Java.loadClass('net.minecraft.world.phys.BlockHitResult'), vec: Java.loadClass('net.minecraft.world.phys.Vec3'),
    pos: Java.loadClass('net.minecraft.core.BlockPos'), dir: Java.loadClass('net.minecraft.core.Direction'),
    hand: Java.loadClass('net.minecraft.world.InteractionHand'), fake: Java.loadClass('net.minecraftforge.common.util.FakePlayerFactory')
  }
  return companionHubPutCls
}
// the piece goes to x y z, clicked against the block on its side (on = [dx,dy,dz]); it is looked at along (lx, lz)
function companionHubPutPiece(e, st, x, y, z, on, lx, lz, fits) {
  let C = companionHubPutClasses(), level = e.level, was = [], item = st.split(1), back = item.copy(), why = ''
  for (let a = x - 3; a <= x + 3; a++) for (let c = z - 3; c <= z + 3; c++) for (let h = y - 2; h <= y + 3; h++) {
    let b = level.getBlock(a, h, c)
    was.push([a, h, c, String(b.id), b.blockState])
  }
  let ok = false
  try {
    let fp = C.fake.getMinecraft(level), ox = fp.getX(), oy = fp.getY(), oz = fp.getZ()
    let face = on[1] < 0 ? C.dir.UP : on[1] > 0 ? C.dir.DOWN : on[0] > 0 ? C.dir.WEST : on[0] < 0 ? C.dir.EAST : on[2] > 0 ? C.dir.NORTH : C.dir.SOUTH
    let yaw = lx > 0 ? -90 : lx < 0 ? 90 : lz > 0 ? 0 : 180
    try {
      fp.setPos(x + 0.5 - lx * 1.5, y, z + 0.5 - lz * 1.5)
      fp.setYRot(yaw); fp.setYHeadRot(yaw); fp.setXRot(on[1] < 0 ? 35 : on[1] > 0 ? -60 : 0)
      let at = new C.vec(x + 0.5 + on[0] * 0.5, y + 0.5 + on[1] * 0.5, z + 0.5 + on[2] * 0.5)
      let hit = new C.hit(at, face, new C.pos(x + on[0], y + on[1], z + on[2]), false)
      if (String(level.getBlock(x,y,z).id)=='minecraft:snow') level.getBlock(x,y,z).set('minecraft:air')
      let res = item.getItem().place(new C.ctx(fp, C.hand.MAIN_HAND, item, hit))
      ok = res.consumesAction() === true
      if (!ok) why = 'does not go there'
    } finally { fp.setPos(ox, oy, oz) }
  } catch (err) { ok = false; why = 'error'; console.log('Companion Hub set out ' + String(back.id) + ': ' + err) }
  let mine = [], bad = false
  was.forEach(w => {
    let id = String(level.getBlock(w[0], w[1], w[2]).id)
    if (id == w[3]) return
    mine.push(w)
    if ((!/:(air|cave_air|void_air)$/.test(w[3]) && !(w[1]==y && w[3]=='minecraft:snow')) || !fits(w[0], w[1], w[2])) bad = true
  })
  if (ok && !bad && mine.some(w=>!level.getBlock(w[0],w[1],w[2]).blockState.isAir())) return ''
  // 2 tell the clients, 16 no neighbour reacts, 32 nothing drops
  mine.forEach(w => companionHubTry(() => level.setBlock(new C.pos(w[0], w[1], w[2]), w[4], 50)))
  companionHubPut(e, [back])
  return bad ? 'no room' : why || 'does not go there'
}
let companionHubHangs = /(^|[^a-z0-9])(clock|mirror|painting(_small|_wide|_large)?|sconce|crest|banner|streamer|dial|curtain|shelf|shelves|poster|flag|wall_[a-z_]+)$/, companionHubStands = /grandfather|mantle|alarm|carriage|lantern_clock|table|desk|floor|bookshel|standing/
let companionHubCeils = /chandelier|ceiling|hanging|pendant|string_lights/
function companionHubSetOut(server, op) {
  let name = String(op.name), key = name.toLowerCase(), e = companionHubByName(server, name), b = op.box, d = op.door, outside = op.where == 'out'
  let ev = { kind: 'setout', op: Number(op.id), name: name, item: String(op.item), where: outside ? 'out' : 'in', ok: false, reason: '' }
  let end = why => { ev.reason = why; companionHubEvent(ev) }
  if (!e) return end('companion not found')
  if (companionHubCfg.allowBuild === false || companionHubHandsBusy(name) || companionHubBusy(e)) return end('busy')
  let level = e.level, dim = companionHubDim(e)
  if (!b || b.length != 6 || dim != String(op.dim) || String(op.owner).toLowerCase() != key) return end('not its house')
  let x0 = Number(b[0]), y = Number(b[1]) + 1, z0 = Number(b[2]), x1 = Number(b[3]), z1 = Number(b[5])
  if (![x0, y, z0, x1, z1].every(v => isFinite(v) && v == Math.floor(v)) || x1 - x0 < 4 || x1 - x0 > 12 || z1 - z0 < 4 || z1 - z0 > 12) return end('not its house')
  for (let a = (x0 - 6) >> 4; a <= ((x1 + 6) >> 4); a++) for (let c = (z0 - 6) >> 4; c <= ((z1 + 6) >> 4); c++) if (!level.hasChunk(a, c)) return end('far')
  let want = String(op.item).replace('minecraft:', '')
  let st = companionHubStacks(e).find(t => t && !t.isEmpty() && companionHubShort(t.id) == want)
  if (!st) return end('not carrying it')
  let C = companionHubTry(() => companionHubPutClasses())
  if (!C) return end('not possible here')
  let item = st.getItem()
  if (companionHubRisky(st) || !(item instanceof C.item)) return end('not a block')
  let inn = (x, z) => x > x0 && x < x1 && z > z0 && z < z1
  if (outside ? !d || d.length != 3 : !(inn(Math.floor(e.x), Math.floor(e.z)) && Math.abs(e.y - y) <= 1.2)) return end(outside ? 'no room' : 'outside')
  let cx = Math.floor((x0 + x1) / 2), cz = Math.floor((z0 + z1) / 2), dx = d ? Number(d[0]) : cx, dz = d ? Number(d[2]) : cz
  // pieces of more than one block: seen by the properties of the block, or by the name
  let wide = /(^|_)(bed|sofa|couch|bench|piano|wardrobe|armoire|dresser|fireplace|bathtub|bath)(_|$)|wide|large|double|big_/.test(want)
  companionHubTry(() => item.getBlock().defaultBlockState().getProperties().forEach(p => { if (/part|half|multi|index|pattern/.test(String(p.getName()))) wide = true }))
  let people = companionHubCompanions(server).slice()
  server.getPlayerList().getPlayers().forEach(p => people.push(p))
  let air = (x, h, z) => level.getBlock(x, h, z).blockState.isAir(), solid = (x, h, z) => companionHubFree(level, x, h, z) == 'solid'
  let taken = (x, h, z) => companionHubCellTaken(people, null, dim, x, h, z)
  let way = (x, z) => (dx == x0 || dx == x1) ? z == dz && Math.abs(x - cx) <= Math.abs(dx - cx) : (dz == z0 || dz == z1) ? x == dx && Math.abs(z - cz) <= Math.abs(dz - cz) : false
  let near = (x, z) => Math.pow(e.x - x - 0.5, 2) + Math.pow(e.z - z - 0.5, 2) <= 81
  let holds = (x, h, z) => companionHubTry(() => level.getBlock(x, h, z).entity) ? true : false   // a chest, a furnace, a sign …
  let tight = (x, h, z) => { for (let a = -1; a <= 1; a++) for (let c = -1; c <= 1; c++) if ((a || c) && (holds(x + a, h, z + c) || holds(x + a, h + 1, z + c))) return true; return false }
  let room = (x, h, z) => { let n = 0; [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(t => { if (companionHubRoomFloor(level,x+t[0],h,z+t[1]) && air(x + t[0], h + 1, z + t[1])) n++ }); return n }
  let spots = []   // [x, y, z, clicked side, look x, look z, score]
  let seed = 0
  for (let i = 0; i < name.length; i++) seed += name.codePointAt(i)
  if (!outside) {
    let hangs = companionHubHangs.test(want) && !companionHubStands.test(want), ceils = companionHubCeils.test(want)
    for (let x = x0 + 1; x < x1; x++) for (let z = z0 + 1; z < z1; z++) {
      if (!near(x, z)) continue
      let sides = []
      if (x == x0 + 1) sides.push([-1, 0]); if (x == x1 - 1) sides.push([1, 0]); if (z == z0 + 1) sides.push([0, -1]); if (z == z1 - 1) sides.push([0, 1])
      let look = sides.length ? sides[Math.abs(seed + x + z) % sides.length] : Math.abs(x - cx) >= Math.abs(z - cz) ? [x >= cx ? 1 : -1, 0] : [0, z >= cz ? 1 : -1]
      let mix = ((seed + x * 7 + z * 13) % 5) * 0.1
      if (ceils) {
        let h = y + 2
        while (h < y + 6 && air(x, h, z) && air(x, h + 1, z)) h++
        if (air(x, h, z) && solid(x, h + 1, z)) spots.push([x, h, z, [0, 1, 0], look[0], look[1], 20 - Math.abs(x - cx) - Math.abs(z - cz)])
        continue
      }
      if (hangs) {
        sides.forEach(t => { if (air(x, y + 1, z) && solid(x + t[0], y + 1, z + t[1]) && !/_door$|glass/.test(String(level.getBlock(x + t[0], y + 1, z + t[1]).id)) && !(x + t[0] == dx && z + t[1] == dz))
          spots.push([x, y + 1, z, [t[0], 0, t[1]], t[0], t[1], 20 + mix]) })
        if (!/clock|shelf|shelves|wall_/.test(want)) continue
      }
      if (!companionHubRoomFloor(level,x,y,z) || !air(x, y + 1, z) || taken(x, y, z) || !solid(x, y - 1, z) || way(x, z) || (x == cx && z == cz) || /magma|cactus|campfire/.test(String(level.getBlock(x, y - 1, z).id))) continue
      let close = tight(x, y, z)
      if (wide && close) continue
      spots.push([x, y, z, [0, -1, 0], look[0], look[1], (sides.length ? 6 : 0) + (x == cx || z == cz ? -2 : 0) + (wide ? room(x, y, z) * 2 : 0) + (close ? -3 : 0) + mix])
    }
  } else {
    let ox = dx == x0 ? -1 : dx == x1 ? 1 : 0, oz = ox ? 0 : dz == z0 ? -1 : 1
    for (let a = 1; a <= 4; a++) for (let s = -5; s <= 5; s++) {
      if (Math.abs(s) < 2) continue   // the way to the door stays open
      let x = dx + ox * a - oz * s, z = dz + oz * a + ox * s, h = y
      if (!near(x, z)) continue
      if (!companionHubRoomFloor(level,x,h,z)) h++; else if (companionHubRoomFloor(level,x,h-1,z)) h--
      if (!companionHubRoomFloor(level,x,h,z) || !air(x, h + 1, z) || taken(x, h, z) || !solid(x, h - 1, z)) continue
      let under = String(level.getBlock(x, h - 1, z).id)
      if (/farmland|magma|cactus|campfire|leaves|_fence|_wall$|path$/.test(under) || companionHubTry(() => Boolean(level.getBlock(x, h - 1, z).entity)) === true) continue
      if ((companionHubCfg.protect || []).some(p => (!p.dim || p.dim == dim) && Math.abs(x - p.x) <= p.r && Math.abs(z - p.z) <= p.r && y >= p.y - 6 && y <= p.y + 12 && p.home != key)) continue
      if (tight(x, h, z)) continue
      spots.push([x, h, z, [0, -1, 0], -ox, -oz, 20 - a * 2 - Math.abs(s) + room(x, h, z)])
    }
  }
  spots.sort((a, b2) => b2[6] - a[6])
  let why = 'no room'
  for (let i = 0; i < spots.length && i < 10; i++) {
    let s = spots[i]
    let fits = (x, h, z) => !taken(x, h, z) && (outside ? !(Math.abs(ox1(x, z)) < 2) && !inn(x, z) : inn(x, z) && !(h <= y + 1 && way(x, z)))
    why = companionHubPutPiece(e, st, s[0], s[1], s[2], s[3], s[4], s[5], fits)
    if (why == 'error') break
    if (!why) {
      ev.ok = true; ev.x = s[0]; ev.y = s[1]; ev.z = s[2]
      if (want == 'crafting_table') companionHubTableAdd(dim, s[0], s[1], s[2])
      companionHubTry(() => { let a = companionHubFaceAngles(e, s[0] + 0.5, s[1] + 0.5, s[2] + 0.5); companionHubTurn(e, a[0], a[1], 180) })
      if (!companionHubHandEnum) companionHubHandEnum = companionHubTry(() => Java.loadClass('net.minecraft.world.InteractionHand')) || null
      if (companionHubHandEnum) companionHubTry(() => e.swing(companionHubHandEnum.MAIN_HAND, true))
      return end('')
    }
    st = companionHubStacks(e).find(t => t && !t.isEmpty() && companionHubShort(t.id) == want)
    if (!st) return end('not carrying it')
  }
  end(why)
  // how far beside the door's axis
  function ox1(x, z) { return (dx == x0 || dx == x1) ? z - dz : x - dx }
}
function companionHubBuildEnd(server, job, state, reason) {
  companionHubBaseHandEnd[String(job.name).toLowerCase()] = Date.now()   // v0.35.1: the base guard lets its work stand
  let e = companionHubByName(server, job.name)
  if (e && job.walking) companionHubTry(() => e.controller.cancelUserTask())
  if (state == 'done' && e && companionHubBlockCls) job.placedPos.forEach(p => companionHubTry(() => {
    let b = e.level.getBlock(p[0], p[1], p[2])
    let st = b.blockState
    let ns = companionHubBlockCls.updateFromNeighbourShapes(st, e.level, b.pos)
    if (ns && ns != st) e.level.setBlock(b.pos, ns, 3)
  }))
  companionHubEvent({ kind: 'build', state: state, resume: !!job.resumeDim, blocks: job.plan ? job.placedPos.filter(p => p[3]).slice(0, job.free ? 1200 : 400) : 0, free: job.free === true, op: job.id, name: job.name, bp: job.bp, label: job.label, placed: job.placed, skipped: job.skipped, total: job.cells.length, x: job.ox, y: job.oy, z: job.oz, w: job.w, d: job.d, h: job.h, facing: job.facing, door: job.door && job.ox !== undefined ? [job.ox + job.door[0], job.oy + job.door[1], job.oz + job.door[2]] : 0, dim: e ? companionHubDim(e) : '', reason: reason || '' })
  if (state == 'done') companionHubTell(server, '§7[허브] ' + job.name + ': ' + job.label + ' 완성 (' + job.ox + ', ' + job.oy + ', ' + job.oz + ')§r')
  else companionHubTell(server, '§7[허브] ' + job.name + ': ' + job.label + ' 짓기 중단 (' + (reason || state) + ')§r')
  return false
}
// A saved site may predate the current session. Verify its footprint before doing
// anything. Existing blocks (including player changes) never enter the placement queue.
function companionHubResumeHouse(job, level) {
  for (let cx = job.ox >> 4; cx <= (job.ox+job.w-1) >> 4; cx++)
    for (let cz = job.oz >> 4; cz <= (job.oz+job.d-1) >> 4; cz++)
      if (companionHubTry(() => level.hasChunk(cx,cz)) !== true) return false
  let floor = 0, walls = 0, changed = 0, missing = [], floorWant = 0
  for (let i = 0; i < job.cells.length; i++) {
    let c = job.cells[i]
    if (Number(c[5]) & 1) continue
    if (Number(c[1]) == 0) floorWant++   // v0.89.0: a house with a margin has no floor under its eaves
    let id = String(level.getBlock(job.ox+c[0],job.oy+c[1],job.oz+c[2]).id)
    if (id == 'minecraft:air') { missing.push(c); continue }
    let material = companionHubShort(id)
    if (!c[3].some(g => companionHubSlot(g) && companionHubSlot(g)(material))) {
      // Keep a few individually substituted blocks intact, never fill through fluid.
      if (++changed > 4 || material == 'water' || material == 'lava') return false
      continue
    }
    if (Number(c[1]) == 0) floor++
    else if (Number(c[1]) == 1) walls++
  }
  if (floor < floorWant*0.75 || walls < 4) return false
  job.cells = missing
  return true
}
function companionHubFreeStance(server, e, job) {
  let now = Date.now(), gap = Math.max(job.ox - e.x, e.x - (job.ox + job.w), job.oz - e.z, e.z - (job.oz + job.d))
  if (gap <= 12 && (job.decor || gap > 0.4)) {
    if (job.walking && (!job.decor || now - job.walkAt > 4000)) { companionHubTry(() => e.controller.cancelUserTask()); job.walking = false }
    job.walkFrom = 0
    return true
  }
  if (!job.walking && companionHubBusy(e)) { job.state = 'paused'; return false }   // a real job someone gave it
  job.state = 'walking'
  if (!job.walkFrom) job.walkFrom = now
  if (now - job.walkFrom > 12000 && gap <= 48) {
    if (gap > 0.4) { companionHubTry(() => e.controller.cancelUserTask()); job.walking = false; job.near = true; return true }
    let out = companionHubSpotNear(e.level, Math.floor(e.x), Math.floor(e.y + 0.05), Math.floor(e.z), 24, (x, y, z) => x < job.ox - 1 || x > job.ox + job.w || z < job.oz - 1 || z > job.oz + job.d)
    if (out) companionHubTp(server, e, { x: out[0] + 0.5, y: out[1], z: out[2] + 0.5, level: e.level })
    else job.near = true
    job.walkFrom = now
    return false
  }
  let sp = companionHubStand(job, Math.floor(e.x), Math.floor(e.z))
  if (now - job.walkFrom > 30000 && Number(companionHubCfg.giveTeleport || 0) > 0) {
    let gy = companionHubGround(e.level, sp[0], job.oy, sp[1])
    companionHubTp(server, e, { x: sp[0] + 0.5, y: gy === null ? job.oy : gy, z: sp[1] + 0.5, level: e.level })
    job.walkFrom = now
    return false
  }
  if (!job.walking || (companionHubBusy(e) === false && now - job.walkAt > 4000)) {
    job.walking = true; job.walkAt = now
    if (companionHubGoXZ) companionHubTry(() => e.controller.runUserTask(new companionHubGoXZ(sp[0], sp[1])))
  }
  return false
}
// The nearest cell to stand on within r blocks that passes ok(x, y, z).
function companionHubSpotNear(level, x, y, z, r, ok) {
  for (let d = 1; d <= r; d++) for (let dx = -d; dx <= d; dx++) for (let dz = -d; dz <= d; dz++) {
    if (Math.max(Math.abs(dx), Math.abs(dz)) != d) continue
    for (let k = 0; k < 9; k++) {
      let ny = y + [0, 1, -1, 2, -2, 3, -3, -4, -5][k]
      if (!companionHubStandable(level, x + dx, ny, z + dz) || companionHubLavaNear(level, x + dx, ny, z + dz) || companionHubHotSpot(level, x + dx, ny, z + dz)) continue
      if (ok(x + dx, ny, z + dz)) return [x + dx, ny, z + dz]
    }
  }
  return null
}
// v0.161.0: can one walk away from here? A wooden door or a gate counts as a way out, a step up of one block too.
// Returns null when 12 blocks away can be reached, else the closed-in cells.
let companionHubWayThrough = /_door$|_fence_gate$|_trapdoor$|_carpet$|_pressure_plate$|_button$|ladder$|vine|scaffolding$/
function companionHubShutIn(level, x, y, z) {
  let memo = {}, seen = {}, n = 0
  let at = (a, b, c) => {
    let k = a + ',' + b + ',' + c
    if (memo[k] === undefined) {
      let id = String(level.getBlock(a, b, c).id)
      if (id != 'minecraft:iron_door' && id != 'minecraft:iron_trapdoor' && companionHubWayThrough.test(id)) memo[k] = 1
      else { let f = companionHubFree(level, a, b, c); memo[k] = f == 'free' || f == 'water' ? 1 : /_fence$|_wall$|_pane$|iron_bars$/.test(id) ? 3 : 2 }
    }
    return memo[k]
  }
  if (at(x, y, z) != 1) y++
  let stack = [[x, y, z]]
  seen[x + ',' + y + ',' + z] = true
  while (stack.length) {
    let c = stack.pop()
    if (++n > 1500 || Math.abs(c[0] - x) > 12 || Math.abs(c[2] - z) > 12) return null
    ;[[1, 0], [0, 1], [-1, 0], [0, -1]].forEach(d => {
      let a = c[0] + d[0], b = c[1], g = c[2] + d[1]
      if (at(a, b, g) != 1) {
        if (at(a, b, g) == 3 || at(c[0], b + 2, c[2]) != 1) return
        b++
      }
      if (at(a, b, g) != 1 || at(a, b + 1, g) != 1) return
      for (let i = 0; i < 4 && at(a, b - 1, g) == 1; i++) b--
      let k = a + ',' + b + ',' + g
      if (!seen[k]) { seen[k] = true; stack.push([a, b, g]) }
    })
  }
  return seen
}
let companionHubShutSeen = {}
// Every 5 s: a companion closed in by a building (creative worlds: nobody digs there) twice in a row is set down outside.
function companionHubShutTick(server) {
  if (!companionHubCreative(server)) return
  companionHubNearby(server).forEach(e => {
    let name = companionHubName(e), key = name.toLowerCase()
    if (companionHubTry(() => e.isPassenger()) === true || companionHubTry(() => e.isSleeping()) === true || companionHubMatchBusy(name) || companionHubHandsBusy(name)) { delete companionHubShutSeen[key]; return }
    let level = e.level, x = Math.floor(e.x), y = Math.floor(e.y + 0.05), z = Math.floor(e.z)
    let cells = companionHubShutIn(level, x, y, z)
    if (!cells) { delete companionHubShutSeen[key]; return }
    if (!companionHubShutSeen[key]) { companionHubShutSeen[key] = 1; return }
    delete companionHubShutSeen[key]
    let tries = 0
    let out = companionHubSpotNear(level, x, y, z, 24, (a, b, c) => !cells[a + ',' + b + ',' + c] && tries++ < 40 && companionHubShutIn(level, a, b, c) === null)
    let ok = Boolean(out) && companionHubTp(server, e, { x: out[0] + 0.5, y: out[1], z: out[2] + 0.5, level: level }) === true
    companionHubEvent({ kind: 'letOut', name: name, ok: ok, from: [x, y, z], to: out || 0 })
    if (ok) companionHubTell(server, '§7[허브] ' + name + ': 나갈 길이 없어서 건물 밖으로 꺼냈어요§r')
  })
}
companionHubOnTick('shut in', event => { if (companionHubTicks % 100 == 57) companionHubShutTick(event.server) })
// Missing optional trim may be skipped. A hole in a required plan is unfinished.
function companionHubSkipBuild(job,flags) {
  job.skipped++
  if (job.plan && (!job.room || job.fill) && !job.decor && !(flags & 1)) job.incomplete=true
}
function companionHubBuildTick(server) {
  let baseStep = Math.max(1, Math.min(4, Math.round(Number(companionHubCfg.buildSpeed || 2) / 2)))
  companionHubBuilds = companionHubBuilds.filter(job => {
    let e = companionHubByName(server, job.name)
    if (!e) {
      if (!job.absentSince) job.absentSince = Date.now()
      if (Date.now()-job.absentSince < 15000) return true
      return companionHubBuildEnd(server, job, 'failed', 'companion not found')
    }
    job.absentSince = 0
    let perStep = job.free ? baseStep * 4 : baseStep   // v0.134.0: creative builds are bigger
    let level = e.level
    if (job.deckDim && companionHubDim(e)!=job.deckDim) return companionHubBuildEnd(server,job,'failed','different dimension')
    if (job.resumeDim) {
      if (companionHubDim(e) != job.resumeDim) return companionHubBuildEnd(server, job, 'failed', 'different dimension')
      if (job.state == 'site') {
        if (!job.house || !job.fixed || !companionHubResumeHouse(job,level))
          return companionHubBuildEnd(server, job, 'failed', 'existing house could not be verified')
        job.state = 'building'; job.progressAt = Date.now()
        companionHubEvent({ kind:'build', state:'resume', op:job.id, name:job.name, bp:job.bp, label:job.label, x:job.ox, y:job.oy, z:job.oz, total:job.cells.length })
      }
    }
    if (job.state == 'site') {
      if (!job.cand.length && job.slope && !job.wide) { job.cand.push([job.slope[0], job.slope[1]]); job.steep = 6; job.slope = null }   // v0.171.0: a slope near is better than flat land far off
      if (!job.cand.length && job.plan && !job.fixed && !job.wide && job.from) {
        job.steep = 0
        job.wide = true; job.progressAt = Date.now()
        for (let r = job.from[2] + 4; r <= 80; r += 4) for (let a = -r; a <= r; a += 4) {
          job.cand.push([job.from[0] + a, job.from[1] - r]); job.cand.push([job.from[0] + a, job.from[1] + r])
          if (Math.abs(a) < r) { job.cand.push([job.from[0] - r, job.from[1] + a]); job.cand.push([job.from[0] + r, job.from[1] + a]) }
        }
        companionHubTell(server, '§7[허브] ' + job.name + ': 근처에 자리가 없어서 ' + job.label + ' 지을 빈 땅을 더 멀리 찾아봐요§r')
      }
      // a few candidate spots per step, nearest first
      for (let k = 0; k < (job.wide ? 12 : 4) && job.cand.length; k++) {
        let c = job.cand.shift()
        let cx = c[0], cz = c[1]
        if (job.wide) {
          let hw = Math.ceil(job.w / 2) + 1, hd = Math.ceil(job.d / 2) + 1
          if ([[-hw, -hd], [hw, -hd], [-hw, hd], [hw, hd]].some(q => companionHubTry(() => level.hasChunk((cx + q[0]) >> 4, (cz + q[1]) >> 4)) !== true)) continue
        }
        let gy = job.marked ? job.fy-(job.sunk?1:0) : job.fixed ? (job.sunk ? companionHubSiteGround(level, cx, job.fy, cz, job) : job.fy) : companionHubSiteGround(level, cx, Math.floor(e.y), cz, job)
        if (gy === null) gy = job.fy
        if (gy === null || gy === undefined || isNaN(gy)) continue
        // v0.46.3: the floor goes into the ground's top layer (it stood one step up on the grass before)
        if (!job.marked && job.sunk && companionHubFloorGround(level, cx, gy - 1, cz)) gy = gy - 1
        let ox = cx - Math.floor(job.w / 2), oz = cz - Math.floor(job.d / 2)
        // never right on top of the player or the builder
        let inside = p => p && p.x > ox - 1 && p.x < ox + job.w + 1 && p.z > oz - 1 && p.z < oz + job.d + 1
        if (!job.fixed && (inside(companionHubOwner(server)) || inside(e))) continue
        if (job.plan ? !companionHubPlanSiteOk(level, ox, gy, oz, job) : !companionHubSiteOk(level, ox, gy, oz, job)) continue
        if (!job.fixed && !companionHubSiteClear(level, ox, gy, oz, job)) continue
        if (job.level && job.baseY !== null) gy = job.baseY   // v0.171.0
        job.ox = ox; job.oy = gy; job.oz = oz; job.state = job.room ? 'building' : 'clear'; job.progressAt = Date.now()
        if (job.fill) {   // v0.171.0
          let why = companionHubFillCheck(level, job)
          if (why) return companionHubBuildEnd(server, job, 'failed', why)
          companionHubEvent({ kind: 'build', state: 'resume', op: job.id, name: job.name, bp: job.bp, label: job.label, x: ox, y: gy, z: oz, total: job.left, dim: companionHubDim(e) })
          companionHubTell(server, '§7[허브] ' + job.name + ': ' + job.label + ' 이어 짓기 (남은 블록 ' + job.left + '개)§r')
          return true
        }
        // v0.171.0: where every block will stand, so the hub can go on with it days later
        let ys = 0, base = 0
        if (job.plan && !job.room) {
          ys = companionHubArr(job.cells).map(c => { if (!(Number(c[5]) & 4)) return gy + Number(c[1]); let g = job.gy[(ox + Number(c[0])) + ',' + (oz + Number(c[2]))]; return g === null || g === undefined ? null : g + Number(c[1]) })
          if (job.sup && job.sup.length) { base = job.sup; job.cells = job.sup.map(s => [s[0] - ox, s[1] - gy, s[2] - oz, s[3], 0, 0]).concat(companionHubArr(job.cells)); job.sup = null }
        }
        companionHubEvent({ kind: 'build', state: 'start', ys: ys, base: base, free: job.free === true, op: job.id, name: job.name, bp: job.bp, label: job.label, x: ox, y: gy, z: oz, w: job.w, d: job.d, h: job.h, facing: job.facing, door: job.door ? [ox + Number(job.door[0]), gy + Number(job.door[1]), oz + Number(job.door[2])] : 0, sunk: job.sunk, total: job.cells.length, dim: companionHubDim(e) })
        companionHubTell(server, '§7[허브] ' + job.name + ': ' + job.label + ' 짓기 시작 (' + ox + ', ' + gy + ', ' + oz + ')' + (job.note ? ' · ' + job.note : '') + '§r')
        return true
      }
      if (!job.cand.length && (job.wide || job.fixed || !job.plan || !job.from)) return companionHubBuildEnd(server, job, 'failed', job.fixed ? 'that spot is not free (blocks in the way or no ground)' : 'no free flat spot nearby')
      return true
    }
    // v0.89.0: the site is cleared first - plants and natural trees in the building's box (a plan: above each column's ground)
    if (job.state == 'clear') {
      if (!job.cleared) job.cleared = { plants: 0, trees: 0, logs: 0, i: 0 }
      let total = job.w * job.d * job.h, work = 0
      while (job.cleared.i < total && work < 240) {
        let i = job.cleared.i++
        let yy = i % job.h, xz = Math.floor(i / job.h), x = job.ox + (xz % job.w), z = job.oz + Math.floor(xz / job.w)
        let base = job.plan ? (job.gy ? job.gy[x + ',' + z] : null) : job.oy
        if (job.plan && (base === null || base === undefined)) { work++; continue }
        let kind = companionHubSiteSoft(level, x, base + yy, z, job)
        work++
        if (kind) { companionHubClearSoft(server, e, level, x, base + yy, z, kind, job); work += kind == 'tree' ? 60 : 3 }
      }
      if (job.cleared.i >= total) {
        let cl = job.cleared
        if (cl.plants || cl.trees) companionHubTell(server, '§7[허브] ' + job.name + ': 터 정리 - ' + (cl.trees ? '나무 ' + cl.trees + '그루 (원목 ' + cl.logs + '개)' + (cl.plants ? ', ' : '') : '') + (cl.plants ? '풀·꽃 ' + cl.plants + '개' : '') + '§r')
        job.state = 'building'; job.progressAt = Date.now()
      }
      return true
    }
    // v0.23: waiting for blocks or for another job to finish is not "stuck" (the 2026-11-22 hut was given up one minute
    // after its blocks arrived, because the 15 minutes had been spent fetching them). Those waits have their own limits.
    if (job.state == 'need' || job.state == 'paused') {
      if (!job.waitFrom || job.waitState != job.state) { job.waitFrom = Date.now(); job.waitState = job.state }
      if (Date.now() - job.waitFrom > (job.state == 'need' ? 1500000 : 1800000)) return companionHubBuildEnd(server, job, 'stalled', job.state == 'need' ? 'no blocks for 25 minutes' : 'busy with other jobs for 30 minutes')
      job.progressAt = Date.now()
    } else job.waitFrom = 0
    if (Date.now() - job.progressAt > 900000) return companionHubBuildEnd(server, job, 'stalled', 'no progress for 15 minutes')
    if (job.free && !job.near && !companionHubFreeStance(server, e, job)) return true   // v0.161.0
    let done = 0
    while (done < perStep && job.i < job.cells.length) {
      let c = job.cells[job.i]
      let flags = Number(c[5]) || 0
      let x = job.ox + c[0], y = job.oy + c[1], z = job.oz + c[2]
      if (flags & 4) {   // v0.89.0: on the ground of its column (build_plan)
        let g = job.gy ? job.gy[x + ',' + z] : null
        if (g === null || g === undefined) { companionHubSkipBuild(job,flags); job.prevOk = false; job.i++; continue }
        y = g + Number(c[1])
      }
      if ((flags & 2) && !job.prevOk) { job.i++; continue }
      if (job.up && !companionHubCanPlace(level, x, y, z) && companionHubCanPlace(level, x, y + 1, z)) y++   // v0.160.0: one block set down: on top of what is there
      // v0.160.0: changing a build that stands: takes a block away, turns it, or puts another one there (never a chest or what is unbreakable)
      if (job.over) {
        let old = level.getBlock(x, y, z), oldId = companionHubShort(String(old.id)), want = companionHubShort(String(c[3][0]).replace(/^=/, ''))
        let be0 = companionHubTry(() => old.entity)
        let hard = be0 && !/_banner$|_sign$|campfire$|^decorated_pot$/.test(oldId) && companionHubTry(() => be0.isEmpty()) !== true || oldId == 'bedrock' || oldId == 'water' || oldId == 'lava'
        if (oldId != 'air' && hard) { companionHubSkipBuild(job,flags); job.i++; done++; continue }
        if (want == 'air' || oldId == want) {
          if (want == 'air' && oldId == 'air') { job.placed++; job.placedPos.push([x, y, z, 'air']); job.i++; continue }
          let ok0 = companionHubTry(() => { if (want == 'air') old.set('minecraft:air'); else if (c[4]) old.set(companionHubFullId(want), c[4]); return true }) === true
          if (ok0 && want == 'air' && !job.free) companionHubTry(() => companionHubPut(e, [Item.of(companionHubFullId(oldId), 1)]))
          if (ok0) { job.placed++; job.placedPos.push([x, y, z, want]) } else companionHubSkipBuild(job,flags)
          job.i++; done++; job.progressAt = Date.now(); continue
        }
        if (oldId != 'air' && !companionHubCanPlace(level, x, y, z)) {
          let has = job.free || companionHubPick(e, c[3], null)   // first the new block, then the old one goes
          if (has) { companionHubTry(() => old.set('minecraft:air')); if (!job.free) companionHubTry(() => companionHubPut(e, [Item.of(companionHubFullId(oldId), 1)])) }
        }
      }
      if (job.fill) {   // v0.171.0: what stands already
        let has = companionHubFillHas(level, job, c)
        if (job.deckDim && (job.i<job.had ? !has : !companionHubRoomFloor(level,x,y,z))) return companionHubBuildEnd(server,job,'failed','platform changed')
        if (has) { job.placed++; job.placedPos.push([x, y, z, (flags & 2) ? '' : has]); job.lastItem = has; job.prevOk = true; job.i++; continue }
      }
      if (job.clean && !companionHubCanPlace(level, x, y, z) && companionHubPlanOwn(level, x, y, z, job)) {   // v0.171.0: a leftover of the first try
        let old = level.getBlock(x, y, z), oldId = companionHubShort(String(old.id))
        if (c[3].some(g => String(g) == '=' + oldId)) { job.placed++; job.placedPos.push([x, y, z, oldId]); job.lastItem = oldId; job.prevOk = true; job.i++; continue }
        if (companionHubTry(() => old.entity)) { companionHubSkipBuild(job,flags); job.prevOk = false; job.i++; continue }
        if (companionHubTry(() => { old.set('minecraft:air'); return true }) === true && !job.free) companionHubPut(e, [Item.of(companionHubFullId(oldId), 1)])
      }
      let floor=Number(c[1])==0
      let currentBlock = String(level.getBlock(x,y,z).id)
      let material=companionHubShort(currentBlock)
      if (job.resumeDim && currentBlock != 'minecraft:air')
        return companionHubBuildEnd(server, job, 'failed', 'existing house changed during work')
      let dig=job.sunk && floor && companionHubFloorAllowed(level,x,y,z,job)
      if (dig && job.marked && c[3].some(g=>companionHubSlot(g) && companionHubSlot(g)(material))) {
        job.placed++; job.placedPos.push([x,y,z]); job.i++; done++; job.prevOk=true; job.lastItem=material; continue
      }
      if (!dig && !companionHubCanPlace(level, x, y, z)) { let soft = companionHubSiteSoft(level, x, y, z, job); if (soft) companionHubClearSoft(server, e, level, x, y, z, soft, job) }   // v0.89.0
      if (!dig && !(floor && job.marked && material=='water') && !companionHubCanPlace(level, x, y, z)) { companionHubSkipBuild(job,flags); job.prevOk = false; job.i++; continue }
      if (companionHubOccupied(server, x, y, z)) {
        // the builder itself stands there: step out to the ring around the site first
        if (e.x > x - 0.3 && e.x < x + 1.3 && e.z > z - 0.3 && e.z < z + 1.3 && !job.walking && companionHubGoXZ) {
          let sp = companionHubStand(job, x, z)
          job.walking = true; job.walkAt = Date.now()
          companionHubTry(() => e.controller.runUserTask(new companionHubGoXZ(sp[0], sp[1])))
        }
        job.waitCell = (job.waitCell || 0) + 1
        if (job.waitCell > 40) { companionHubSkipBuild(job,flags); job.prevOk = false; job.i++; job.waitCell = 0 }
        break
      }
      let key = c[3].join('|')
      // v0.93.0: flag 8 = a hub prop (the contest stand): its own block, nothing taken from the pockets
      let item = (flags & 2) ? job.lastItem : (flags & 8) ? companionHubShort(String(c[3][0]).replace(/^=/, '')) : job.free ? companionHubFreeItem(e, c[3], job.chosen[key]) : companionHubPick(e, c[3], job.chosen[key])
      if (!item) {
        if (flags & 1) { companionHubSkipBuild(job,flags); job.prevOk = false; job.i++; continue }
        if (job.state != 'need' || job.needKey != key) {
          let n = 0
          for (let j = job.i; j < job.cells.length; j++) if (job.cells[j][3].join('|') == key && !(Number(job.cells[j][5]) & 2)) n++
          job.state = 'need'; job.needKey = key
          companionHubEvent({ kind: 'build', state: 'need', op: job.id, name: job.name, bp: job.bp, label: job.label, slots: key, count: n, placed: job.placed, total: job.cells.length, x: job.ox, y: job.oy, z: job.oz })
        }
        return true
      }
      let dx = e.x - (x + 0.5), dy = e.y - (y + 0.5), dz = e.z - (z + 0.5)
      // v0.89.0: reach measured across the ground; a roof ridge up to 14 above it still counts (the new roofs are high)
      // v0.134.0: it stands outside the site, so the middle of a wide creative build has to be in reach too
      let reach = job.free || job.decor ? Math.max(8.5, Math.min(job.w, job.d) / 2 + 4) : 8.5
      if (!job.near && !job.free && (Math.sqrt(dx * dx + dz * dz) > reach || Math.abs(dy) > (job.free ? 26 : 14))) {   // near: v0.159.0, it could not get closer
        if (!job.walking && companionHubBusy(e)) { job.state = 'paused'; return true }   // it is doing a real job someone gave it
        job.state = 'walking'
        let sp = companionHubStand(job, x, z)
        if (!job.walking || (companionHubBusy(e) === false && Date.now() - job.walkAt > 4000)) {
          job.walking = true
          if (!job.walkFrom) job.walkFrom = Date.now()
          job.walkAt = Date.now()
          if (companionHubGoXZ) companionHubTry(() => e.controller.runUserTask(new companionHubGoXZ(sp[0], sp[1])))
        }
        if (job.walkFrom && Date.now() - job.walkFrom > 30000 && Number(companionHubCfg.giveTeleport || 0) > 0) {
          let gy = companionHubGround(level, sp[0], job.oy, sp[1])
          companionHubTp(server, e, { x: sp[0] + 0.5, y: gy === null ? job.oy : gy, z: sp[1] + 0.5, level: level })
          job.walkFrom = Date.now()
        }
        return true
      }
      if (job.walking) { companionHubTry(() => e.controller.cancelUserTask()); job.walking = false }
      job.walkFrom = 0
      let taken = (flags & 10) || job.free ? [] : companionHubTake(e, item, 1)
      if (!(flags & 10) && !job.free && !taken.length) { job.chosen[key] = null; break }
      let blockId = companionHubFullId(item)
      let props = companionHubTry(() => c[4])
      if (!props || typeof props != 'object') props = null
      let ok = companionHubTry(() => { let b = level.getBlock(x, y, z); if (props) b.set(blockId, props); else b.set(blockId); return true }) === true
      if (ok && String(level.getBlock(x,y,z).id)!=blockId) ok=false
      // v0.137.0: a flower or a lantern that would not hold there is left out
      if (ok && job.decor && companionHubTry(() => { let b2 = level.getBlock(x, y, z); return b2.blockState.canSurvive(level, b2.pos) }) === false) { level.getBlock(x, y, z).set('minecraft:air'); ok = false }
      if (ok && dig) {
        let drop=companionHubNaturalDrop[material] || material
        companionHubTry(()=>companionHubPut(e,[Item.of('minecraft:'+drop,1)]))
      }
      if (ok && companionHubBlockCls && /_pane$|_stairs$|_fence$|_wall$|^iron_bars$/.test(item)) companionHubTry(() => { let b2 = level.getBlock(x, y, z); let st = b2.blockState; let ns = companionHubBlockCls.updateFromNeighbourShapes(st, level, b2.pos); if (ns && ns != st) level.setBlock(b2.pos, ns, 3) })   // v0.89.0: joined at once
      if (ok) { let txt = companionHubTry(() => c[6]); if (txt) companionHubTry(() => companionHubSignSetText(server, level, level.getBlock(x, y, z), companionHubStrs(txt))) }
      if (ok) { job.placed++; job.placedPos.push([x, y, z, (flags & 2) ? '' : item]); job.lastItem = item; job.chosen[key] = item; job.prevOk = true
        // v0.57.2: what the hub builds counts as built for the path-finder (its structure penalty), like the player's blocks
        companionHubTry(() => { let st = companionHubPlacedCls.get(); let d = String(level.dimension); let q = new companionHubPosCls(x, y, z); if (!st.contains(d, q)) st.add(d, q) }) }
      else { companionHubSkipBuild(job,flags); job.prevOk = false; if (taken.length) companionHubPut(e, taken) }
      job.i++; done++; job.waitCell = 0; job.progressAt = Date.now(); job.state = 'building'; job.needKey = null
    }
    if (job.i >= job.cells.length) {
      if (job.incomplete || (job.resumeDim && job.skipped)) return companionHubBuildEnd(server, job, 'failed', 'unfinished blocks remain')
      return companionHubBuildEnd(server, job, 'done', '')
    }
    return true
  })
}
// v0.137.0: decorating a building that stands: looks at the real blocks and finds the empty cells where each part goes.
// op.box = [x0, y0, z0, x1, y1, z1] around the building (y0 = the floor or the ground), op.parts = { light: [[id, props]] ... }
let companionHubSoil = /^(grass_block|dirt|coarse_dirt|podzol|moss_block|rooted_dirt)$/
let companionHubLowTop = /_fence$|_fence_gate$|_wall$|_pane$|_leaves$|_bed$|chest$|_table$|furnace$|_stairs$|_slab$|_carpet$|shulker_box$|^(barrel|smoker|hopper|cauldron|composter|lectern|farmland|dirt_path|magma_block|cactus|iron_bars|chain|lantern|campfire)$/
function companionHubDecorCells(level, op) {
  let b = op.box, x0 = Number(b[0]), y0 = Number(b[1]), z0 = Number(b[2]), x1 = Number(b[3]), z1 = Number(b[5])
  if (x1 - x0 > 31 || z1 - z0 > 31) return { why: 'too big (at most 32 x 32)' }
  if (x1 - x0 < 2 || z1 - z0 < 2) return { why: 'no building there (too small)' }
  let top = Math.min(y0 + 16, Math.max(Number(b[4]) + 2, y0 + 8)), memo = {}, ids = {}
  for (let cx = (x0 - 1) >> 4; cx <= (x1 + 1) >> 4; cx++) for (let cz = (z0 - 1) >> 4; cz <= (z1 + 1) >> 4; cz++) if (companionHubTry(() => level.hasChunk(cx, cz)) !== true) return { why: 'too far away (not loaded)' }
  // a = empty, s = solid, d = door, o = something else (a torch, a flower, water)
  let at = (x, y, z) => {
    let k = x + ',' + y + ',' + z
    if (memo[k]) return memo[k]
    let bl = level.getBlock(x, y, z), id = companionHubShort(String(bl.id)), c = 'o'
    ids[k] = id
    if (/_door$/.test(id)) c = 'd'
    else if (id == 'water' || id == 'lava') c = 'o'
    else if (companionHubCanPlace(level, x, y, z, bl)) c = 'a'
    else if (companionHubFree(level, x, y, z) == 'solid') c = 's'
    memo[k] = c
    return c
  }
  let idAt = (x, y, z) => { at(x, y, z); return ids[x + ',' + y + ',' + z] }
  let dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]]
  let inBox = (x, z) => x >= x0 && x <= x1 && z >= z0 && z <= z1
  // inside = a roof above and walls (or a door) on at least three sides; an open doorway does not matter
  let roomMemo = {}
  let inside = (x, y, z) => {
    if (!inBox(x, z)) return false
    let k = x + ',' + y + ',' + z
    if (roomMemo[k] !== undefined) return roomMemo[k]
    let roof = false, hits = 0
    for (let yy = y + 1; yy <= top && !roof; yy++) if (at(x, yy, z) == 's') roof = true
    if (roof) dirs.forEach(d => { for (let xx = x + d[0], zz = z + d[1]; inBox(xx, zz); xx += d[0], zz += d[1]) { let c = at(xx, y, zz); if (c == 's' || c == 'd') { hits++; return } } })
    roomMemo[k] = roof && hits >= 3
    return roomMemo[k]
  }
  let ground = (x, z) => {
    for (let y = y0 + 3; y >= y0 - 2; y--) if (at(x, y, z) == 'a' && at(x, y + 1, z) == 'a' && at(x, y - 1, z) == 's') return companionHubLowTop.test(idAt(x, y - 1, z)) ? null : y
    return null
  }
  let doors = []
  for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) for (let y = y0; y <= y0 + 3; y++) {
    if (at(x, y, z) != 'd' || at(x, y - 1, z) == 'd') continue
    dirs.forEach(d => { if (!inside(x + d[0], y, z + d[1]) && at(x + d[0], y, z + d[1]) != 's' && inside(x - d[0], y, z - d[1])) doors.push([x, y, z, d[0], d[1]]) })
  }
  // the way to a door stays free: 4 out and 3 in
  let way = (x, z, wide) => doors.some(d => {
    let out = (x - d[0]) * d[3] + (z - d[2]) * d[4], side = Math.abs((x - d[0]) * d[4]) + Math.abs((z - d[2]) * d[3])
    return out >= -3 && out <= 4 && side <= wide
  })
  // (JsonIO gives Java lists: copied into plain arrays; props come as [name, value] pairs)
  let parts = {}
  ;['light', 'door', 'beds', 'edge', 'floor', 'inside'].forEach(k => { parts[k] = companionHubArr(op.parts ? op.parts[k] : null).map(c => [String(c[0]), companionHubArr(c[1]).map(p => [String(p[0]), String(p[1])])]) })
  let used = {}, cells = [], max = op.max || {}, count = {}
  let face = (dx, dz) => dx > 0 ? 'east' : dx < 0 ? 'west' : dz > 0 ? 'south' : 'north'
  let put = (part, x, y, z, i, extra) => {
    let list = parts[part], k = x + ',' + y + ',' + z
    if (!list || !list.length || used[k] || (count[part] || 0) >= Number(max[part] || 0) || at(x, y, z) != 'a') return false
    let c = list[i % list.length], props = {}
    c[1].forEach(p => { props[p[0]] = p[1] })
    if (extra) Object.keys(extra).forEach(p => { props[p] = extra[p] })
    used[k] = true; count[part] = (count[part] || 0) + 1
    cells.push([x, y, z, ['=' + String(c[0])], Object.keys(props).length ? props : 0, 0])
    return true
  }
  // both sides of each door, turned outward
  doors.forEach(d => { [1, -1].forEach(s => {
    let x = d[0] + d[3] + d[4] * s, z = d[2] + d[4] + d[3] * s, y = ground(x, z)
    if (y === null || Math.abs(y - d[1]) > 1 || way(x, z, 0) || inside(x, y, z) || !parts.door || !parts.door.length) return
    let id = String(parts.door[0][0]), f = face(d[3], d[4])
    put('door', x, y, z, 0, /_banner$/.test(id) ? { rotation: { south: '0', west: '4', north: '8', east: '12' }[f] } : /pumpkin$|^jack_o_lantern$/.test(id) && id != 'pumpkin' ? { facing: f } : null)
  }) })
  // lanterns under the eaves, a few steps apart; without eaves on the ground at the corners
  let lamp = parts.light && parts.light.length ? String(parts.light[0][0]) : '', lamps = []
  if (/^(soul_)?lantern$/.test(lamp)) {
    let cand = []
    for (let x = x0 - 1; x <= x1 + 1; x++) for (let z = z0 - 1; z <= z1 + 1; z++) {
      let g = ground(x, z)
      if (g === null || inside(x, g, z)) continue
      for (let y = g + 2; y <= g + 7 && at(x, y, z) == 'a'; y++) if (at(x, y + 1, z) == 's') {
        if (!/_leaves$|_fence|_wall$|_pane$/.test(idAt(x, y + 1, z)) && dirs.some(d => at(x + d[0], y, z + d[1]) == 's')) cand.push([x, y, z, Math.min(x - x0, x1 - x) + Math.min(z - z0, z1 - z)])
        break
      }
    }
    cand.sort((p, q) => p[3] - q[3])
    cand.forEach(p => { if (lamps.every(q => Math.abs(p[0] - q[0]) + Math.abs(p[2] - q[2]) >= 4) && put('light', p[0], p[1], p[2], lamps.length, { hanging: 'true' })) lamps.push(p) })
  }
  if (lamps.length < 2) [[x0 - 1, z0 - 1], [x1 + 1, z0 - 1], [x0 - 1, z1 + 1], [x1 + 1, z1 + 1]].forEach((p, i) => { let y = ground(p[0], p[1]); if (y !== null && !way(p[0], p[1], 1)) put('light', p[0], y, p[1], i, null) })
  // flowers along the walls, every fourth cell the edge block
  let ring = []
  for (let x = x0 - 1; x <= x1 + 1; x++) for (let z = z0 - 1; z <= z1 + 1; z++) {
    let y = ground(x, z)
    if (y === null || way(x, z, 1) || inside(x, y, z) || used[x + ',' + y + ',' + z]) continue
    if (dirs.some(d => inBox(x + d[0], z + d[1]) && at(x + d[0], y, z + d[1]) == 's' && at(x + d[0], y + 1, z + d[1]) == 's')) ring.push([x, y, z, Math.atan2(z - (z0 + z1) / 2, x - (x0 + x1) / 2)])
  }
  ring.sort((p, q) => p[3] - q[3])
  ring.forEach((p, i) => { if (i % 4 == 0) put('edge', p[0], p[1], p[2], i / 4, null); else if (companionHubSoil.test(idAt(p[0], p[1] - 1, p[2]))) put('beds', p[0], p[1], p[2], i, null) })
  // inside: something small in the corners, a rug away from the walls
  let floor = [], isFloor = {}
  for (let y = y0; y < top; y++) for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
    if (at(x, y, z) != 'a' || at(x, y - 1, z) != 's' || at(x, y + 1, z) != 'a' || !inside(x, y, z) || companionHubLowTop.test(idAt(x, y - 1, z))) continue
    floor.push([x, y, z]); isFloor[x + ',' + y + ',' + z] = true
  }
  let wall = (x, y, z) => at(x, y, z) == 's' && at(x, y + 1, z) == 's'
  floor.forEach(p => { if (!way(p[0], p[2], 1) && (wall(p[0] - 1, p[1], p[2]) || wall(p[0] + 1, p[1], p[2])) && (wall(p[0], p[1], p[2] - 1) || wall(p[0], p[1], p[2] + 1))) put('inside', p[0], p[1], p[2], count.inside || 0, null) })
  floor.forEach(p => { if (dirs.every(d => isFloor[(p[0] + d[0]) + ',' + p[1] + ',' + (p[2] + d[1])])) put('floor', p[0], p[1], p[2], Math.abs(p[0] + p[2]), null) })
  if (!cells.length) return { why: 'no free place for decoration found on that building' }
  let low = Math.min.apply(null, cells.map(c => c[1])), high = Math.max.apply(null, cells.map(c => c[1]))
  // by kind, so that in a survival world one kind of block is needed after the other
  return { x: x0 - 1, y: low, z: z0 - 1, w: x1 - x0 + 3, d: z1 - z0 + 3, h: high - low + 1, count: count, cells: cells.map(c => [c[0] - x0 + 1, c[1] - low, c[2] - z0 + 1, c[3], c[4], 0]) }
}
function companionHubBuildStart(server, op) {
  let e = companionHubByName(server, op.name)
  if (!e) { companionHubEvent({ kind: 'build', state: 'failed', op: Number(op.id), name: String(op.name), bp: String(op.bp || ''), label: String(op.label || ''), reason: 'companion not found' }); return }
  let name = companionHubName(e)
  companionHubBuilds = companionHubBuilds.filter(j => j.name.toLowerCase() != name.toLowerCase())
  // building is its new job: whatever it was doing (following, strolling) ends here
  companionHubTry(() => e.controller.cancelUserTask())
  let job = { id: Number(op.id), name: name, bp: String(op.bp || ''), label: String(op.label || op.bp || 'build'), w: Number(op.w), d: Number(op.d), h: Number(op.h), cells: op.cells || [], i: 0, placed: 0, skipped: 0, placedPos: [], chosen: {}, state: 'site', cand: [], walking: false, prevOk: true }
  // v0.46.3: floor into the ground, door / facing for the house sign, circles to stay out of, houses keep off roads
  job.sunk = op.sunk === true
  job.facing = String(op.facing || '')
  job.door = op.door && op.door.length == 3 ? [Number(op.door[0]), Number(op.door[1]), Number(op.door[2])] : null
  job.avoid = []
  ;(op.avoid || []).forEach(a => { if (a && a.length == 3) job.avoid.push([Number(a[0]), Number(a[1]), Number(a[2])]); else if (a && a.length == 4) job.avoid.push([Number(a[0]), Number(a[1]), Number(a[2]), Number(a[3])]) })
  job.house = /^(hut|cabin|workshop|lodge|tower)$/.test(job.bp)
  job.dim = companionHubDim(e)
  job.free = op.free === true && companionHubCreative(server)   // v0.134.0: never in a survival world
  job.plan = op.plan === true   // v0.89.0: a build_plan (cells on the ground of their column)
  job.note = String(op.note || '')   // v0.92.0: how long it stays, for the chat line
  job.cleared = { plants: 0, trees: 0, logs: 0, i: 0 }
  if (op.decor === true) {   // v0.137.0
    let D = op.dim && String(op.dim) != job.dim ? { why: 'different dimension' } : companionHubTry(() => companionHubDecorCells(e.level, op)) || { why: 'could not look at the building' }
    if (D.cells && op.optional === true) D.cells.forEach(c => { c[5] = 1 })   // v0.138.0: only what it carries
    if (!D.cells) { companionHubEvent({ kind: 'build', state: 'failed', op: job.id, name: name, bp: job.bp, label: job.label, placed: 0, skipped: 0, total: 0, reason: D.why }); return }
    job.decor = true; job.fixed = true; job.sunk = false
    job.ox = D.x; job.oy = D.y; job.oz = D.z; job.w = D.w; job.d = D.d; job.h = D.h; job.cells = D.cells
    job.state = 'building'; job.progressAt = Date.now()
    companionHubBuilds.push(job)
    companionHubEvent({ kind: 'build', state: 'start', decor: D.count, free: job.free === true, op: job.id, name: job.name, bp: job.bp, label: job.label, x: job.ox, y: job.oy, z: job.oz, w: job.w, d: job.d, h: job.h, facing: '', door: 0, sunk: false, total: job.cells.length, dim: job.dim })
    companionHubTell(server, '§7[허브] ' + job.name + ': ' + job.label + ' 시작 (' + job.cells.length + '개)' + (job.note ? ' · ' + job.note : '') + '§r')
    return
  }

  let fixed = op.x !== undefined && op.x !== null && op.z !== undefined && op.z !== null
  if (op.resumeDim) {
    job.resumeDim = String(op.resumeDim)
    job.ox = Number(op.x); job.oy = Number(op.y); job.oz = Number(op.z)
    job.sunk = false
  }
  job.room = fixed && op.room === true && job.plan   // v0.160.0: furniture inside a house: level, on the floor, what stands there stays
  job.over = job.room && op.over === true; job.up = job.room && op.up === true   // v0.160.0
  job.fill = job.room && op.fill === true; job.had = Number(op.had || 0); job.clean = job.plan && fixed && !job.room && op.clean === true   // v0.171.0
  job.deckDim = job.fill && op.deckDim ? String(op.deckDim) : ''
  job.level = null
  if (job.plan && !job.room && op.level) { let l = companionHubArr(op.level).map(q => [Number(q[0]), Number(q[1]), Number(q[2]), String(q[3] || '')]); if (l.length) job.level = l }
  job.marked=fixed && op.marked===true && job.cells.filter(c=>Number(c[1])==0).length==job.w*job.d
  if (fixed) { job.fixed = true; job.fy = Math.floor(Number(op.y)); job.cand = [[Math.floor(Number(op.x)) + Math.floor(job.w / 2), Math.floor(Number(op.z)) + Math.floor(job.d / 2)]] }
  else {
    // around a point 1-2 building widths in front of the companion, nearest first (v0.34: or around op.nx / op.nz)
    let near = op.nx !== undefined && op.nx !== null && op.nz !== undefined && op.nz !== null
    let cx = near ? Math.floor(Number(op.nx)) : Math.floor(e.x), cz = near ? Math.floor(Number(op.nz)) : Math.floor(e.z)
    let far = job.free ? 16 + Math.ceil(Math.max(job.w, job.d) / 2) : 16   // v0.134.0: a big one needs room beside its builder
    for (let r = 0; r <= far; r += 2) companionHubRing(r).forEach(p => job.cand.push([cx + p[0], cz + p[1]]))
    job.from = [cx, cz, far]
  }
  companionHubBuilds.push(job)
}
function companionHubUnbuildLook(level, blocks) {
  let out = [], last = ''
  companionHubArr(blocks).forEach(b => {
    let x = Number(b[0]), y = Number(b[1]), z = Number(b[2]), id = String(b[3] || ''), bl = companionHubTry(() => level.getBlock(x, y, z))
    let now = bl ? companionHubShort(String(bl.id)) : ''
    if (now && now != 'air' && now == (id || last)) {
      let be = /_sign$/.test(now) ? companionHubTry(() => bl.entity) : null, lines = 0
      if (be) lines = companionHubTry(() => { let t = be.getFrontText(), a = [0, 1, 2, 3].map(i => String(t.getMessage(i, false).getString())); return a.some(s => s) ? a : 0 }) || 0
      out.push([x, y, z, now, companionHubGateProps(bl), lines, id ? 0 : 2])
    }
    if (id) last = id
  })
  return out
}
let companionHubRebuilds = []
// "!철거 취소": everything stands again where it stood, from the pockets of the one who got the blocks. Somebody in the way: it waits a little.
function companionHubRebuildTick(server) {
  if (!companionHubRebuilds.length) return
  companionHubRebuilds = companionHubRebuilds.filter(op => {
    let name = String(op.name || ''), label = String(op.label || ''), free = op.free === true
    let fail = why => { companionHubEvent({ kind: 'rebuild', op: Number(op.id || 0), name: name, label: label, n: 0, why: why }); return false }
    let e = companionHubByName(server, name), level = companionHubLevelOf(server, String(op.dim || ''))
    let cells = companionHubArr(op.blocks)
    if (!level || !cells.length || cells.some(c => companionHubTry(() => level.hasChunk(Number(c[0]) >> 4, Number(c[2]) >> 4)) !== true)) return fail('far')
    if (!free && (!e || companionHubDim(e) != String(level.dimension))) return fail('builder')
    if (Date.now() < op.until && cells.some(c => companionHubOccupied(server, Number(c[0]), Number(c[1]), Number(c[2])))) {
      if (!op.told) { op.told = true; companionHubTell(server, '§7[허브] ' + label + ' 자리에 누가 서 있어요. 비켜 주면 바로 다시 세워요§r') }
      return true
    }
    let have = {}, used = {}, stand = [], blocked = 0, short = {}, half = false
    if (!free) { let c = companionHubCounts(e); Object.keys(c).forEach(k => { have[k] = c[k] }) }
    cells.forEach((c, i) => {
      let x = Number(c[0]), y = Number(c[1]), z = Number(c[2]), id = String(c[3]), second = Number(c[6]) == 2
      if (companionHubShort(String(level.getBlock(x, y, z).id)) == id) { stand.push(i); half = true; return }   // it stands already
      if (second && !half) return
      if (!second) half = false
      if (!companionHubCanPlace(level, x, y, z) || companionHubOccupied(server, x, y, z)) { blocked++; return }
      if (!second && !free && !(have[id] > 0)) { short[id] = (short[id] || 0) + 1; return }
      let props = c[4] && typeof c[4] == 'object' ? c[4] : null
      companionHubTry(() => { let b = level.getBlock(x, y, z); if (props) b.set(companionHubFullId(id), props); else b.set(companionHubFullId(id)); return true })
      if (companionHubShort(String(level.getBlock(x, y, z).id)) != id) { blocked++; return }
      if (c[5]) companionHubTry(() => companionHubSignSetText(server, level, level.getBlock(x, y, z), companionHubStrs(c[5])))
      if (!second) { half = true; if (!free) { have[id]--; used[id] = (used[id] || 0) + 1 } }
      stand.push(i)
      companionHubTry(() => { let st = companionHubPlacedCls.get(), d = String(level.dimension), q = new companionHubPosCls(x, y, z); if (!st.contains(d, q)) st.add(d, q) })
    })
    Object.keys(used).forEach(id => { companionHubTake(e, id, used[id]) })
    companionHubEvent({ kind: 'rebuild', op: Number(op.id || 0), name: name, label: label, n: stand.length, total: cells.length, stand: stand, blocked: blocked, short: short })
    return false
  })
}
function companionHubUnbuild(server, op) {
  let e = companionHubByName(server, String(op.name || ''))
  let level = e && companionHubDim(e) == String(op.dim || companionHubDim(e)) ? e.level : companionHubLevelOf(server, String(op.dim || ''))
  if (!level) { companionHubEvent({ kind: 'unbuild', name: String(op.name || ''), label: String(op.label || ''), ok: false, n: 0, why: 'world not loaded' }); return }
  let n = 0, got = {}, was = companionHubTry(() => companionHubUnbuildLook(level, op.blocks)) || []
  ;(op.blocks || []).forEach(b => {
    let x = Number(b[0]), y = Number(b[1]), z = Number(b[2]), id = String(b[3] || '')
    // only where it is still the block that was placed (a standing sign item makes a sign block of the same name)
    if (!id || id == 'air' || companionHubTry(() => companionHubShort(String(level.getBlock(x, y, z).id))) != id) return
    if (companionHubTry(() => { level.getBlock(x, y, z).set('minecraft:air'); return true }) !== true) return
    n++; got[id] = (got[id] || 0) + 1
  })
  if (op.noReturn !== true) Object.keys(got).forEach(id => { let k = got[id]; while (k > 0) { let c = Math.min(64, k); k -= c; let st = companionHubTry(() => Item.of(companionHubFullId(id), c)); if (!st) return; if (e) companionHubPut(e, [st]); else companionHubTry(() => companionHubBlockCls.popResource(level, new (Java.loadClass('net.minecraft.core.BlockPos'))(Number(op.x || 0), Number(op.y || 0), Number(op.z || 0)), st)) } })
  companionHubEvent({ kind: 'unbuild', op: Number(op.id || 0), name: String(op.name || ''), label: String(op.label || ''), ok: n > 0, n: n, temp: op.why == 'temp', was: n > 0 ? was : [] })
  companionHubTell(server, '§7[허브] ' + String(op.label || '') + (op.why == 'temp' ? ' 정리 (임시로 지은 것)' : ' 철거') + ': 블록 ' + n + '개' + (e && op.noReturn !== true ? ' → ' + companionHubName(e) + ' 주머니로' : '') + '§r')
}
function companionHubBuildBusy(name) {
  name = String(name || '').toLowerCase()
  return companionHubBuilds.some(j => j.name.toLowerCase() == name && j.state != 'need' && j.state != 'paused')
}

// v0.28: body life. (1) Companions look at the player: standing around they turn to face them, busy ones glance over
// when the player walks up. (2) Little habits when there is nothing to do (bouncing, hopping about, spinning, looking
// around, dozing off ...); how lively they are comes from the AI's "vibe" for each one (cfg vibes). (3) When the player
// climbs somewhere high (a pillar, a tree, a tower), followers wait at the bottom instead of climbing after them and
// getting stranded; they come up when the hub allows it (cfg climb: "올라와"). One stuck up high hops down by itself.
// (4) Soft landing: a falling companion never builds up enough fall to get hurt.
let companionHubBody = {}
let companionHubPerchWait = {}
let companionHubClimbUsed = {}
let companionHubClimbSeen = {}
let companionHubTrail = []
let companionHubUp = { on: false, offAt: 0, at: 0 }
let companionHubVibes = {
  hyper: { every: [60, 160], w: { bounce: 3, hop: 3, hopabout: 3, spin: 2, wiggle: 1, lookaround: 1 } },
  playful: { every: [100, 260], w: { bounce: 3, hop: 2, hopabout: 2, spin: 1, wiggle: 1, lookaround: 1, stare: 1 } },
  curious: { every: [120, 300], w: { lookaround: 4, lookup: 1, hopabout: 1, stare: 1, wiggle: 1 } },
  calm: { every: [240, 560], w: { lookaround: 2, stare: 2, lookup: 1, nod: 1, still: 2 } },
  proud: { every: [200, 460], w: { stare: 2, lookup: 1, hop: 1, wiggle: 1, spin: 1, still: 1 } },
  bored: { every: [160, 400], w: { lookaround: 2, wiggle: 2, sneak: 1, spin: 1, lookdown: 2, still: 1 } },
  shy: { every: [220, 500], w: { sneak: 3, lookdown: 2, lookaround: 1, stare: 1, still: 1 } },
  sad: { every: [260, 600], w: { lookdown: 3, sneak: 1, lookaround: 1, still: 3 } },
  sleepy: { every: [300, 700], w: { doze: 3, lookdown: 1, sneak: 2, still: 2 } },
  grumpy: { every: [300, 640], w: { lookdown: 1, wiggle: 2, shake: 1, still: 3, lookaround: 1 } }
}
function companionHubRand(a, b) { return a + Math.floor(Math.random() * (b - a + 1)) }
function companionHubWrap(a) { a = a % 360; if (a > 180) a -= 360; if (a < -180) a += 360; return a }
function companionHubEye(e) {
  let y = companionHubTry(() => Number(e.getEyeY()))
  return y === null || isNaN(y) ? Number(e.y) + 1.62 : y
}
function companionHubFaceAngles(e, tx, ty, tz) {
  let dx = tx - e.x, dy = ty - companionHubEye(e), dz = tz - e.z
  return [Math.atan2(-dx, dz) * 180 / companionHubPi, -Math.atan2(dy, Math.sqrt(dx * dx + dz * dz)) * 180 / companionHubPi]
}
// Turn toward yaw / pitch, at most 'rate' degrees per call. The whole body turns: the companion entity copies its body yaw
// into the head yaw every tick (AutomatoneEntity.aiStep), so a head-only turn never shows.
function companionHubTurn(e, yaw, pitch, rate) {
  let cur = companionHubTry(() => Number(e.getYRot()))
  if (cur === null || isNaN(cur)) cur = 0
  if (Math.abs(cur) >= 3600 && Math.abs(cur) < 1000000000) cur = companionHubWrap(cur)   // v0.159.0: whole turns taken off, the same direction
  let d = companionHubWrap(yaw - cur)
  if (d > rate) d = rate
  if (d < -rate) d = -rate
  let ny = cur + d
  if (!companionHubAngleOk(ny)) return
  let cp = companionHubTry(() => Number(e.getXRot()))
  if (cp === null || isNaN(cp)) cp = 0
  let dp = pitch - cp
  if (dp > rate) dp = rate
  if (dp < -rate) dp = -rate
  let np = Math.max(-80, Math.min(80, cp + dp))
  companionHubYaw(e, ny)
  if (companionHubAngleOk(np)) companionHubTry(() => e.setXRot(np))
}
function companionHubYaw(e, y) {
  if (!companionHubAngleOk(y)) return
  companionHubTry(() => e.setYRot(y)); companionHubTry(() => e.setYBodyRot(y)); companionHubTry(() => e.setYHeadRot(y))
}
// v0.46.4 (12-05 03:46): Steve, Noor and Sunny had a NaN head yaw when they were dismissed; Player2NPC saved it and
// then refused every summon ("persisted companion state rejected"). No turn ever sets a value that is not a plain
// number, and a companion found with a broken angle is set straight (every 2 s).
function companionHubAngleOk(a) { return typeof a == 'number' && !isNaN(a) && Math.abs(a) < 100000 }
// v0.159.0 (12-27 00:44 Steve shook its head without end): the mod never takes whole turns off, so a body that kept
// turning on one spot had a yaw of 380,000 degrees. That is a real direction, not a broken one, but the repair set it to 0
// and the mod's walk put it back a tick later, every 2 s. Now only the whole turns come off: it faces the same way.
let companionHubRotCls = null
function companionHubUnwind(e) {
  let big = a => typeof a == 'number' && Math.abs(a) >= 3600 && Math.abs(a) < 1000000000
  let y = companionHubTry(() => Number(e.getYRot())), h = companionHubTry(() => Number(e.getYHeadRot())), b = companionHubTry(() => Number(e.getVisualRotationYInDegrees()))
  if (big(y)) {
    let v = companionHubWrap(y); companionHubTry(() => e.setYRot(v))
    // v0.161.0 (12-27 12:51 Alex at -118,415 again): the mod sets the look it chose last tick at the start of the next
    // one, idle ones too, and that put the big number back. Its next look is the same direction in small numbers.
    if (!companionHubRotCls) companionHubRotCls = companionHubTry(() => Java.loadClass('com.player2.playerengine.automaton.api.utils.Rotation'))
    let p = companionHubTry(() => Number(e.getXRot()))
    if (companionHubRotCls) companionHubTry(() => { e.controller.getBaritone().getLookBehavior().updateTarget(new companionHubRotCls(v, companionHubAngleOk(p) ? p : 0), true) })
  }
  if (big(h)) { let v = companionHubWrap(h); companionHubTry(() => e.setYHeadRot(v)) }
  if (big(b)) { let v = companionHubWrap(b); companionHubTry(() => e.setYBodyRot(v)) }
}
function companionHubAngleHeal(server) {
  companionHubNearby(server).forEach(e => {
    companionHubUnwind(e)
    let bad = false
    ;[() => e.getYRot(), () => e.getYHeadRot(), () => e.getXRot(), () => e.getVisualRotationYInDegrees()].forEach(g => {
      let raw = companionHubTry(() => g())
      if (raw === null || raw === undefined) return
      if (!companionHubAngleOk(Number(raw))) bad = true
    })
    if (!bad) return
    let y = companionHubTry(() => Number(e.getYRot()))
    if (!companionHubAngleOk(y)) y = 0
    companionHubTry(() => e.setYRot(y)); companionHubTry(() => e.setYBodyRot(y)); companionHubTry(() => e.setYHeadRot(y))
    let p = companionHubTry(() => Number(e.getXRot()))
    if (!companionHubAngleOk(p)) companionHubTry(() => e.setXRot(0))
    companionHubEvent({ kind: 'angleFix', name: companionHubName(e) })
  })
}
// v0.159.0: a walk that turns round and round on one spot (seen on a field of half slabs: 45 degrees a tick for minutes).
// 5 whole turns within 4 s without getting 3 blocks away: a builder beside its site places from where it stands,
// everyone else is set down on a free cell next to it, at most 3 times a minute.
let companionHubSpins = {}
function companionHubSpinTick(server) {
  companionHubNearby(server).forEach(e => {
    let key = companionHubUuid(e) || companionHubName(e), name = companionHubName(e)
    let y = companionHubTry(() => Number(e.getYRot()))
    if (typeof y != 'number' || isNaN(y)) return
    let s = companionHubSpins[key]
    if (!s) { s = { yaw: y, turn: 0, x: e.x, z: e.z, from: companionHubTicks, fixes: [] }; companionHubSpins[key] = s; return }
    let d = Math.abs(companionHubWrap(y - s.yaw)); s.yaw = y
    let away = Math.abs(e.x - s.x) > 3 || Math.abs(e.z - s.z) > 3
    if (away || companionHubTicks - s.from > 80 || companionHubBusy(e) !== true || companionHubMatchBusy(name) || companionHubTry(() => e.isPassenger()) === true) {
      s.turn = 0; s.x = e.x; s.z = e.z; s.from = companionHubTicks; return
    }
    s.turn += d
    if (s.turn < 1800) return
    s.turn = 0; s.from = companionHubTicks
    s.fixes = s.fixes.filter(t => companionHubTicks - t < 1200)
    if (s.fixes.length >= 3) return
    s.fixes.push(companionHubTicks)
    let at = [Math.floor(e.x), Math.floor(e.y), Math.floor(e.z)], did = 'none'
    let job = companionHubBuilds.filter(j => j.name.toLowerCase() == name.toLowerCase() && j.walking)[0]
    if (job && e.x > job.ox - 12 && e.x < job.ox + job.w + 12 && e.z > job.oz - 12 && e.z < job.oz + job.d + 12) {
      job.near = true; job.walking = false; job.walkFrom = 0; did = 'build'
      companionHubTry(() => e.controller.cancelUserTask())
    } else {
      // on a half slab the feet are inside the slab's cell: the free cell is the one above it
      let level = e.level, fy = Math.ceil(e.y - 0.05), start = companionHubRand(0, 7)
      for (let i = 0; i < 8 && did == 'none'; i++) {
        let c = companionHubDirs[(start + i) % 8], nx = at[0] + c[1], nz = at[2] + c[2]
        if (companionHubFree(level, nx, fy, nz) != 'free' || companionHubFree(level, nx, fy + 1, nz) != 'free' || companionHubFree(level, nx, fy - 1, nz) != 'solid' || companionHubHotSpot(level, nx, fy, nz)) continue
        // not past a corner
        if (c[1] && c[2] && (companionHubFree(level, at[0] + c[1], fy, at[2]) != 'free' || companionHubFree(level, at[0], fy, at[2] + c[2]) != 'free')) continue
        companionHubTry(() => e.setPosition(nx + 0.5, fy, nz + 0.5)); did = 'step'
      }
    }
    companionHubEvent({ kind: 'spinFix', name: name, did: did, from: at, n: s.fixes.length })
  })
}
companionHubOnTick('spin watch', event => companionHubSpinTick(event.server))
function companionHubCrouch(e, down) {
  companionHubTry(() => e.setShiftKeyDown(down))
  companionHubTry(() => e.setPose(down ? 'crouching' : 'standing'))
}
function companionHubPush(e, x, y, z) {
  companionHubTry(() => e.setDeltaMovement(x, y, z))
  companionHubTry(() => { e.hurtMarked = true })
}
let companionHubSlides = []
function companionHubSlide(e, ux, uz, dist, ticks, report) {
  companionHubSlides = companionHubSlides.filter(s => s.e !== e)
  companionHubSlides.push({ e: e, ux: ux, uz: uz, step: dist / Math.max(1, ticks), left: Math.max(1, ticks), x0: e.x, z0: e.z, report: report || '' })
}
function companionHubSlideDone(s, why) {
  if (s.report) companionHubEvent({ kind: 'slidecheck', name: companionHubName(s.e), why: why, moved: Math.round(Math.sqrt(Math.pow(s.e.x - s.x0, 2) + Math.pow(s.e.z - s.z0, 2)) * 10) / 10, what: s.report })
  return false
}
function companionHubSlideTick() {
  if (!companionHubSlides.length) return
  companionHubSlides = companionHubSlides.filter(s => {
    let e = s.e
    if (companionHubTry(() => e.isAlive()) === false) return companionHubSlideDone(s, 'gone')
    let level = companionHubTry(() => e.level)
    let nx = e.x + s.ux * s.step, nz = e.z + s.uz * s.step, y = e.y
    if (level) {
      let fx = Math.floor(nx), fy = Math.floor(y + 0.05), fz = Math.floor(nz)
      let feet = companionHubTry(() => companionHubFree(level, fx, fy, fz)), head = companionHubTry(() => companionHubFree(level, fx, fy + 1, fz))
      if (feet == 'solid' || head == 'solid' || feet == 'lava' || head == 'lava') return companionHubSlideDone(s, 'wall')
    }
    companionHubTry(() => e.setPosition(nx, y, nz))
    s.left--
    return s.left > 0 ? true : companionHubSlideDone(s, 'done')
  })
}
companionHubOnTick('slide', event => companionHubSlideTick())
function companionHubOnGround(e) { return companionHubTry(() => Boolean(e.onGround())) === true }
function companionHubWet(e) { return companionHubTry(() => Boolean(e.isInWater() || e.isInLava())) === true }
// A short hop to the next block is safe: room for the body there, ground at most one block lower, nothing hot.
function companionHubHopOk(level, x, y, z, mine) {
  return (companionHubStandable(level,x,y,z) || (companionHubTerrain(level,x,y+1,z)==1 && companionHubStandable(level,x,y-1,z))) && (mine || !companionHubLavaNear(level,x,y,z))
}
// How many of the 8 cells around (x, y, z) open onto a drop of 3 or more (nothing at feet height, air below).
function companionHubDrops(level, x, y, z) {
  let n = 0
  companionHubDirs.forEach(d => {
    let nx = x + d[1], nz = z + d[2]
    if (companionHubFree(level, nx, y, nz) != 'free') return
    let k = 0
    while (k < 4 && companionHubFree(level, nx, y - 1 - k, nz) == 'free') k++
    if (k >= 3) n++
  })
  return n
}
let companionHubHot = /(?:^|[:_/])(?:lava|fire|magma_block|cactus|campfire|sweet_berry_bush|berry_bush|thorn_bush|thorns|brambles?|nettle|poison_ivy|powder_snow|wither_rose|pointed_dripstone)$/
function companionHubDanger(b) {
  let id = String(b.id)
  if (!companionHubHot.test(id)) return false
  if (/campfire$/.test(id) && companionHubTry(() => String(b.properties.get('lit'))) == 'false') return false
  if (/berry_bush$/.test(id) && companionHubTry(() => String(b.properties.get('age'))) == '0') return false
  return true
}
function companionHubHotSpot(level,x,y,z) {
  for (let h = -1; h <= 1; h++) if (companionHubDanger(level.getBlock(x,y+h,z))) return true
  return false
}
let companionHubEscapes = {}
function companionHubEscapeTick(server) {
  companionHubNearby(server).forEach(e => companionHubTry(() => {
    let name = companionHubName(e), now = Date.now(), level = e.level
    if (companionHubTry(() => e.isPassenger()) || companionHubMatchBusy(name) || now - (companionHubEscapes[name] || 0) < 1200) return
    let x = Math.floor(e.x), y = Math.floor(e.y), z = Math.floor(e.z)
    let danger = ''
    for (let xx = Math.floor(e.x-0.3); xx <= Math.floor(e.x+0.3); xx++)
      for (let zz = Math.floor(e.z-0.3); zz <= Math.floor(e.z+0.3); zz++)
        for (let yy = Math.floor(e.y-0.05); yy <= Math.floor(e.y+1.75); yy++) {
          let b = level.getBlock(xx,yy,zz)
          // v0.164.0: magma hurts only the feet standing on it; a body brushing past was put back to the middle of its
          // block again and again (12-27 15:21 Steve, eight times in 40 s) and never got through
          if (/magma_block$/.test(String(b.id)) && (xx!=x || zz!=z || yy>=Math.floor(e.y+0.05))) continue
          if (companionHubDanger(b) && !/lava$/.test(String(b.id))) danger = String(b.id)
        }
    if (!danger) return
    let nav = companionHubRoutes[companionHubUuid(e) || name.toLowerCase()]
    if (nav && nav.magma && nav.path.length && /magma_block$/.test(danger)) return
    companionHubEscapes[name] = now
    let dry = companionHubExit(level,x,y,z)
    if (!dry) return
    e.setPosition(dry[0],dry[1],dry[2])
    companionHubTry(() => e.setDeltaMovement(0,0,0))
    companionHubEvent({kind:'escape',name:name,block:danger,from:[x,y,z],to:dry})
  }))
}
// Where would a jump off (x, y, z) land? null = too deep or something that hurts.
function companionHubLanding(level, x, y, z) {
  for (let k = 0; k < 40; k++) {
    let yy = y - 1 - k
    let f = companionHubFree(level, x, yy, z)
    if (f == 'free') continue
    if (f == 'lava') return null
    if (f == 'water') return yy
    let id = String(level.getBlock(x, yy, z).id)
    return companionHubStandable(level,x,yy+1,z) && !companionHubLavaNear(level,x,yy+1,z) ? yy : null
  }
  return null
}
function companionHubPickW(w) {
  let total = 0
  Object.keys(w).forEach(k => { total += w[k] })
  let r = Math.random() * total
  let out = 'still'
  Object.keys(w).some(k => { r -= w[k]; if (r <= 0) { out = k; return true } return false })
  return out
}
function companionHubRep(st, n) { let a = []; for (let i = 0; i < n; i++) a.push(st); return a }
// The steps of one habit; one step every 2 ticks. Hops check their landing spot when they happen.
function companionHubHabit(kind, e) {
  let yaw = companionHubTry(() => Number(e.getYRot())) || 0
  let s = []
  if (kind == 'bounce') { let n = companionHubRand(3, 6); for (let i = 0; i < n; i++) s = s.concat([{ t: 'c', on: true }, { t: 'w' }, { t: 'c', on: false }, { t: 'w' }]) }
  else if (kind == 'hop') { let n = companionHubRand(2, 3); for (let i = 0; i < n; i++) s = s.concat([{ t: 'j' }], companionHubRep({ t: 'w' }, 7)) }
  else if (kind == 'hopabout') { let n = companionHubRand(3, 5); for (let i = 0; i < n; i++) s = s.concat([{ t: 'h' }], companionHubRep({ t: 'w' }, 8)) }
  else if (kind == 'spin') { for (let i = 1; i <= 8; i++) s.push({ t: 'y', yaw: yaw + i * 45 }); s = s.concat(companionHubRep({ t: 'f' }, 6)) }
  // v0.32: 'wiggle' (a little side-to-side turn) instead of swinging the arm - a swing could break the block in front
  else if (kind == 'wiggle') { let n = companionHubRand(2, 3); for (let i = 0; i < n; i++) s = s.concat([{ t: 'y', yaw: yaw + 20 }, { t: 'w' }, { t: 'y', yaw: yaw - 20 }, { t: 'w' }]); s.push({ t: 'y', yaw: yaw }) }
  else if (kind == 'lookaround') { let n = companionHubRand(2, 4); for (let i = 0; i < n; i++) s = s.concat(companionHubRep({ t: 'l', yaw: yaw + companionHubRand(-130, 130), pitch: companionHubRand(-25, 30), rate: 12 }, companionHubRand(8, 20))) }
  else if (kind == 'lookup') s = companionHubRep({ t: 'l', yaw: yaw + companionHubRand(-40, 40), pitch: -55, rate: 8 }, 25)
  else if (kind == 'lookdown') s = companionHubRep({ t: 'l', yaw: yaw + companionHubRand(-30, 30), pitch: 45, rate: 6 }, 30)
  else if (kind == 'doze') s = companionHubRep({ t: 'l', yaw: yaw, pitch: 55, rate: 2.5 }, 26).concat(companionHubRep({ t: 'l', yaw: yaw, pitch: 0, rate: 60 }, 2), companionHubRep({ t: 'w' }, 6))
  else if (kind == 'sneak') s = companionHubRep({ t: 'c', on: true }, companionHubRand(40, 90)).concat([{ t: 'c', on: false }])
  else if (kind == 'stare') s = companionHubRep({ t: 'f' }, 40)
  else if (kind == 'nod') s = [{ t: 'p', v: 25 }, { t: 'w' }, { t: 'p', v: 0 }, { t: 'w' }, { t: 'p', v: 25 }, { t: 'w' }, { t: 'p', v: 0 }]
  else if (kind == 'shake') s = [{ t: 'y', yaw: yaw + 30 }, { t: 'w' }, { t: 'y', yaw: yaw - 30 }, { t: 'w' }, { t: 'y', yaw: yaw + 30 }, { t: 'w' }, { t: 'y', yaw: yaw }]
  return s
}
function companionHubHabitStep(level, e, b, p) {
  let st = b.q.steps[b.q.i++]
  if (!st) return
  if (st.t == 'c') { companionHubCrouch(e, st.on); b.q.crouched = st.on }
  else if (st.t == 'j') { if (companionHubOnGround(e)) { companionHubPush(e, 0, 0.42, 0); b.q.hopped = companionHubTicks } }
  else if (st.t == 'h') {
    if (!companionHubOnGround(e)) return
    let x = Math.floor(e.x), y = Math.floor(e.y + 0.2), z = Math.floor(e.z)
    let start = companionHubRand(0, 7)
    for (let i = 0; i < 8; i++) {
      let d = companionHubDirs[(start + i) % 8]
      if (!companionHubHopOk(level, x + d[1], y, z + d[2])) continue
      let n = Math.sqrt(d[1] * d[1] + d[2] * d[2])
      let yaw = Math.atan2(-d[1], d[2]) * 180 / companionHubPi
      companionHubYaw(e, yaw)
      companionHubPush(e, d[1] / n * 0.22, 0.42, d[2] / n * 0.22)
      b.q.hopped = companionHubTicks
      return
    }
  }
  else if (st.t == 'y') companionHubYaw(e, st.yaw)
  else if (st.t == 'l') companionHubTurn(e, st.yaw, st.pitch, st.rate || 12)
  else if (st.t == 'f') { let a = companionHubFaceAngles(e, p.x, companionHubEye(p), p.z); companionHubTurn(e, a[0], a[1], 20) }
  else if (st.t == 'p' && companionHubAngleOk(st.v)) companionHubTry(() => e.setXRot(st.v))
}
function companionHubHabitEnd(e, b) {
  if (b.q && b.q.crouched) companionHubCrouch(e, false)
  b.q = null
}
// Every 2 ticks: looking and habits for the companions near the player.
function companionHubBodyTick(server) {
  let ps = server.getPlayerList().getPlayers()
  if (ps.size() == 0) return
  let p = ps.get(0)
  let level = p.level
  let look = companionHubCfg.lookAtPlayer !== false, habits = companionHubCfg.idleQuirks !== false
  let following = companionHubCfg.following || []
  let rate = Math.max(0.3, Math.min(3, Number(companionHubCfg.quirkRate || 1) || 1))
  let now = companionHubTicks
  companionHubNearby(server).forEach(e => {
    let dist = companionHubDist(e, p)
    if (dist > 40) return
    let name = companionHubName(e).toLowerCase()
    let key = companionHubUuid(e) || name
    let b = companionHubBody[key]
    if (!b) { b = { x: e.x, y: e.y, z: e.z, still: 0, gl: 0, glNext: 0, far: true, swung: -999, q: null, qNext: now + companionHubRand(100, 300) }; companionHubBody[key] = b }
    let mx = e.x - b.x, my = e.y - b.y, mz = e.z - b.z
    let moved = mx * mx + mz * mz > 0.0016 || Math.abs(my) > 0.08
    b.x = e.x; b.y = e.y; b.z = e.z
    b.still = moved ? 0 : b.still + 1
    if (companionHubTry(() => Boolean(e.swinging)) === true) b.swung = now
    if (!look && !habits) return
    if (companionHubActQueue[name] && companionHubActQueue[name].length) { if (b.q) companionHubHabitEnd(e, b); return }
    let hands = companionHubHandsBusy(name)
    let busy = companionHubBusy(e) === true
    let follower = following.indexOf(name) >= 0
    let free = !hands && (!busy || (follower && b.still >= 10) || Boolean(companionHubPerchWait[key]))
    // a habit that is playing
    if (b.q) {
      let hopping = b.q.hopped && now - b.q.hopped < 16
      if (!free || (moved && !hopping) || b.q.i >= b.q.steps.length) companionHubHabitEnd(e, b)
      else { companionHubHabitStep(level, e, b, p); return }
    }
    let swungLately = now - b.swung < 30
    // v0.50.0: the player pointed at something: everyone near looks there for a few seconds
    let pl = companionHubPingLook
    if (pl && companionHubTicks < pl.until && pl.dim == companionHubDim(e) && !hands) {
      let a2 = companionHubFaceAngles(e, pl.x, pl.y, pl.z)
      companionHubTurn(e, a2[0], a2[1], 25)
      return
    }
    // looking at the player
    if (look && b.still >= 3 && dist <= 10) {
      let a = companionHubFaceAngles(e, p.x, companionHubEye(p), p.z)
      if (free && dist <= 8) companionHubTurn(e, a[0], a[1], 18)
      else if (!free) {
        // busy but standing (at a furnace, a chest, waiting): a short glance when the player walks up, now and then after
        if (b.gl <= 0 && dist <= 5 && b.still >= 10 && !swungLately && (b.far || now >= b.glNext)) { b.gl = 22; b.glNext = now + companionHubRand(400, 800) }
        if (b.gl > 0) { companionHubTurn(e, a[0], a[1], 20); b.gl-- }
      }
    } else if (b.gl > 0 && (moved || swungLately)) b.gl = 0
    b.far = dist > 7
    // a new habit now and then
    if (!habits || !free || b.still < 15 || dist > 24 || !companionHubOnGround(e) || companionHubWet(e)) return
    let v = companionHubVibes[String((companionHubCfg.vibes || {})[name] || 'calm')] || companionHubVibes.calm
    if (now < b.qNext) return
    b.qNext = now + Math.floor(companionHubRand(v.every[0], v.every[1]) / rate)
    let kind = companionHubPickW(v.w)
    if ((kind == 'stare' || kind == 'nod') && dist > 10) kind = 'lookaround'
    let steps = companionHubHabit(kind, e)
    if (steps.length) b.q = { kind: kind, steps: steps, i: 0, crouched: false, hopped: 0 }
  })
}
let companionHubLingers = {}, companionHubLingerMe = { dim: '', trail: [], hands: -999, moved: 0, look: null, shift: false, ground: true, jumps: [], ducks: [] }
let companionHubLingerSteps = [3, 8, 24, 60]
function companionHubLingerWay(trail) {
  if (trail.length < 2) return [0, 0, 0]
  let a = trail[0], b = trail[trail.length - 1], path = 0
  for (let i = 1; i < trail.length; i++) path += Math.sqrt(Math.pow(trail[i][1] - trail[i - 1][1], 2) + Math.pow(trail[i][2] - trail[i - 1][2], 2))
  return [path, b[1] - a[1], b[2] - a[2]]
}
function companionHubLingerEvent(s, state) {
  let r = v => Math.round(v * 10) / 10
  companionHubEvent({ kind: 'linger', state: state, name: s.name, step: s.step, secs: r(s.held), d: r(s.d), min: r(s.min), touch: r(s.touch), close: r(s.close), look: r(s.look),
    fidget: companionHubTicks - s.fidAt <= 80 ? s.fid : '', behind: s.behind > s.held / 2, still: r((companionHubTicks - companionHubLingerMe.moved) / 20), came: s.came })
}
function companionHubLingerEnd(s) {
  if (s.step > 0) companionHubLingerEvent(s, 'end')
  s.on = false; s.step = 0; s.score = 0
}
function companionHubLingerTick(server) {
  let me = companionHubLingerMe, t = companionHubTicks, p = companionHubOwner(server)
  if (companionHubCfg.lingerReact === false || !p) { companionHubLingers = {}; me.trail = []; return }
  let dim = companionHubDim(p), px = Number(p.x), py = Number(p.y), pz = Number(p.z)
  let look = companionHubTry(() => { let l = p.getLookAngle(); return [Number(l.x()), Number(l.y()), Number(l.z())] })
  if (!look || isNaN(look[0]) || isNaN(look[1]) || isNaN(look[2])) return
  let last = me.trail[me.trail.length - 1]
  if (me.dim != dim || (last && Math.abs(last[1] - px) + Math.abs(last[2] - pz) > 8)) { me.dim = dim; me.trail = []; me.jumps = []; me.ducks = []; last = null }
  if (!last || !me.look || Math.abs(last[1] - px) + Math.abs(last[2] - pz) > 0.02 || Math.abs(me.look[0] - look[0]) + Math.abs(me.look[1] - look[1]) + Math.abs(me.look[2] - look[2]) > 0.004) me.moved = t
  me.look = look
  me.trail.push([t, px, pz])
  me.trail = me.trail.filter(r => t - r[0] <= 80)
  let shift = companionHubTry(() => Boolean(p.isShiftKeyDown())) === true, ground = companionHubTry(() => Boolean(p.onGround())) !== false
  if (shift && !me.shift) { me.ducks.push(t); me.moved = t }
  if (!ground && me.ground) { me.jumps.push(t); me.moved = t }
  me.shift = shift; me.ground = ground
  me.jumps = me.jumps.filter(x => t - x <= 80); me.ducks = me.ducks.filter(x => t - x <= 80)
  if (companionHubTry(() => Boolean(p.swinging)) === true || companionHubTry(() => Boolean(p.isUsingItem())) === true) me.hands = t
  let away = t - me.hands < 40 || companionHubTry(() => Number(p.containerMenu.containerId) > 0) === true || companionHubTry(() => Boolean(p.isSleeping())) === true ||
    companionHubTry(() => Boolean(p.isPassenger())) === true || companionHubTry(() => Boolean(p.isSpectator())) === true || companionHubTry(() => Boolean(p.isAlive())) === false
  let way = companionHubLingerWay(me.trail), net = Math.sqrt(way[1] * way[1] + way[2] * way[2])
  let fid = me.ducks.length >= 3 ? 'crouch' : me.jumps.length >= 3 ? 'jump' : way[0] >= 4 && net <= way[0] * 0.4 ? 'move' : ''
  let recent = companionHubLingerWay(me.trail.filter(r => t - r[0] <= 40))
  let best = null, seen = {}
  companionHubNearby(server).forEach(e => {
    let name = companionHubName(e), key = name.toLowerCase()
    if (companionHubDim(e) != dim) return
    let dx = Number(e.x) - px, dz = Number(e.z) - pz, dy = Number(e.y) - py, d = Math.sqrt(dx * dx + dz * dz)
    if (!(d <= 6) || Math.abs(dy) > 1.6) return
    seen[key] = true
    let s = companionHubLingers[key] || (companionHubLingers[key] = { name: name, on: false, step: 0, score: 0, trail: [], gone: 0 })
    s.trail.push([t, Number(e.x), Number(e.z)])
    s.trail = s.trail.filter(r => t - r[0] <= 40)
    if (away || d > 3.5 || companionHubMatchBusy(name) || companionHubTry(() => Boolean(e.isSleeping())) === true) return
    // both on the way in the same direction: walking together, not hanging about
    let w = companionHubLingerWay(s.trail)
    if (recent[1] * recent[1] + recent[2] * recent[2] > 2.2 && w[1] * w[1] + w[2] * w[2] > 1 && recent[1] * w[1] + recent[2] * w[2] > 0) return
    let c = -1, eye = companionHubEye(p)
    ;[1.5, 0.9].forEach(h => { let y = Number(e.y) + h - eye, n = Math.sqrt(d * d + y * y); if (n > 0.01) c = Math.max(c, (dx * look[0] + y * look[1] + dz * look[2]) / n) })
    let looked = d < 0.5 || c >= (d <= 1.2 ? 0.8 : d <= 2.2 ? 0.9 : 0.95)
    let yaw = companionHubTry(() => Number(e.getYRot())), front = true
    if (yaw !== null && !isNaN(yaw)) front = Math.abs(companionHubWrap(Math.atan2(dx, -dz) * 180 / companionHubPi - yaw)) <= 75
    if (!looked && !(fid && (front || d <= 1.2))) return
    let rank = (looked ? 10 + c : 0) - d * 0.1
    if (best && best.rank >= rank) return
    if (companionHubTry(() => Boolean(e.hasLineOfSight(p))) === false) return
    best = { e: e, s: s, d: d, looked: looked, front: front, rank: rank, w: w }
  })
  if (best) {
    let s = best.s, d = best.d
    if (!s.on) {
      let mine = Math.sqrt(recent[1] * recent[1] + recent[2] * recent[2]), its = Math.sqrt(best.w[1] * best.w[1] + best.w[2] * best.w[2])
      s.on = true; s.step = 0; s.score = 0; s.held = 0; s.touch = 0; s.close = 0; s.look = 0; s.behind = 0; s.d = d; s.min = d; s.fid = ''; s.fidAt = -999
      s.came = its > 1 && its > mine ? 'companion' : 'player'
    }
    let add = d <= 1.2 ? 2 : d <= 2.2 ? 1 : 0.5
    if (!best.looked) add *= 0.5
    else if (fid) add += 0.5
    if (s.came == 'companion' && d > 1.2 && !fid) add *= 0.5   // it came to the player (a follower): standing there says less
    s.gone = 0; s.held += 0.2; s.score += add * 0.2
    s.d += (d - s.d) * 0.15; s.min = Math.min(s.min, d)
    if (d <= 1.2) s.touch += 0.2
    else if (d <= 2.2) s.close += 0.2
    if (best.looked) s.look += 0.2
    if (!best.front) s.behind += 0.2
    if (fid) { s.fid = fid; s.fidAt = t }
    if (s.step < companionHubLingerSteps.length && s.score >= companionHubLingerSteps[s.step]) {
      s.step++
      let b = companionHubBody[companionHubUuid(best.e) || s.name.toLowerCase()]
      if (b && companionHubCfg.lookAtPlayer !== false) { if (b.q) companionHubHabitEnd(best.e, b); b.gl = 25; b.glNext = t + 400 }
      companionHubLingerEvent(s, 'on')
    }
  }
  Object.keys(companionHubLingers).forEach(k => {
    let s = companionHubLingers[k]
    if (best && s === best.s) return
    s.gone += 0.2
    if (s.on) {
      if (s.gone > 1) s.score = Math.max(0, s.score - 0.2)
      if (s.gone >= 4) companionHubLingerEnd(s)
    }
    if (!s.on && !seen[k]) delete companionHubLingers[k]
  })
}
companionHubOnTick('linger', event => { if (companionHubTicks % 4 == 3) companionHubLingerTick(event.server) })
// Is the player up somewhere high (standing on a pillar / tree / tower top, or building a pillar right now)?
function companionHubPlayerUp(level, p) {
  let t = companionHubTicks
  companionHubTrail.push([t, p.x, p.y, p.z])
  companionHubTrail = companionHubTrail.filter(r => t - r[0] <= 80)
  let x = Math.floor(p.x), y = Math.floor(p.y + 0.01), z = Math.floor(p.z)
  let ground = companionHubOnGround(p)
  // v0.30: only a straight-up pillar counts (2026-11-27: climbing a staircase out of a cave set it off again and again):
  // standing on top of a 1-wide column (open on all 8 sides, 3+ deep), or rising 2+ blocks within 4 s while staying on
  // the same spot (building a pillar, a ladder shaft)
  let perched = ground && companionHubDrops(level, x, y, z) >= 8
  let first = companionHubTrail[0], minX = p.x, maxX = p.x, minZ = p.z, maxZ = p.z
  companionHubTrail.forEach(r => { minX = Math.min(minX, r[1]); maxX = Math.max(maxX, r[1]); minZ = Math.min(minZ, r[3]); maxZ = Math.max(maxZ, r[3]) })
  let pillaring = first && p.y - first[2] >= 2 && maxX - minX <= 0.8 && maxZ - minZ <= 0.8
  // v0.37: standing on a narrow top only counts while the player stays there (11-28 19:57-20:11 walking over the
  // nether's ridges and bridges: wait / follow / wait every few seconds), and for 8 s after a wait ended only a real
  // pillar starts a new one
  let still = first && maxX - minX <= 2 && maxZ - minZ <= 2 && t - first[0] >= 40
  if (perched && (!still || t < (companionHubUp.coolUntil || 0))) perched = false
  let up = perched || pillaring
  // v0.29: two checks in a row before it counts, 4 s of calm before it ends (2026-11-26 in a cave: wait / follow / wait
  // / follow within 15 s while the player moved about on a ledge)
  companionHubUp.seen = up ? (companionHubUp.seen || 0) + 1 : 0
  if (up && (companionHubUp.seen >= 2 || pillaring)) { if (!companionHubUp.on) companionHubUp.at = t; companionHubUp.on = true; companionHubUp.offAt = 0 }
  else if (companionHubUp.on && !up) {
    if (!companionHubUp.offAt) companionHubUp.offAt = t
    if (t - companionHubUp.offAt > 80) { companionHubUp.on = false; companionHubUp.coolUntil = t + 160 }
  } else if (companionHubUp.on) companionHubUp.offAt = 0
  return companionHubUp.on
}
function companionHubClimbOk(name) {
  let until = Number((companionHubCfg.climb || {})[name] || 0)
  return until > Date.now() && companionHubClimbUsed[name] != until
}
function companionHubFollowAgain(e, target) {
  if (companionHubWorkHeld(companionHubName(e))) return false
  let ex = companionHubTry(() => e.controller.getCommandExecutor())
  if (!ex) return false
  return companionHubTry(() => { ex.execute(String(ex.getCommandPrefix()) + 'follow ' + String(target), () => {}, () => {}); return true }) === true
}
// Every 10 ticks: followers wait below a player who is up high; one stranded up high hops down toward the player.
function companionHubPerchTick(server) {
  let ps = server.getPlayerList().getPlayers()
  if (ps.size() == 0) return
  let p = ps.get(0)
  let level = p.level
  let on = companionHubCfg.perchWait !== false
  let up = on ? companionHubPlayerUp(level, p) : false
  let following = companionHubCfg.following || []
  companionHubNearby(server).forEach(e => {
    let name = companionHubName(e).toLowerCase()
    let key = companionHubUuid(e) || name
    let rec = companionHubPerchWait[key]
    let follower = following.indexOf(name)>=0 && (!companionHubCompany(name) || companionHubLeader(server,name)===p)
    if (rec && (!follower || companionHubHandsBusy(name) || !on)) { delete companionHubPerchWait[key]; return }
    if (!follower || companionHubHandsBusy(name) || companionHubDim(e) != companionHubDim(p)) return
    let hd = Math.sqrt((e.x - p.x) * (e.x - p.x) + (e.z - p.z) * (e.z - p.z))
    let climb = companionHubClimbOk(name)
    let target = String((companionHubCfg.followTo || {})[name] || p.username)
    if (up && !climb && p.y - e.y >= 2.5 && hd <= 24) {
      // a spot at the foot of the player's pillar, on this companion's side
      let ang = Math.atan2(e.z - p.z, e.x - p.x)
      let tx = Math.floor(p.x + Math.cos(ang) * 2.5), tz = Math.floor(p.z + Math.sin(ang) * 2.5)
      if (!rec) {
        rec = { at: Date.now(), target: target, walks: 0, tx: tx, tz: tz, last: 0 }
        companionHubPerchWait[key] = rec
        companionHubTry(() => e.controller.cancelUserTask())
        companionHubEvent({ kind: 'perch', name: companionHubName(e), state: 'wait', x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) })
      }
      let off = Math.sqrt((e.x - tx - 0.5) * (e.x - tx - 0.5) + (e.z - tz - 0.5) * (e.z - tz - 0.5))
      if (off > 3.5 && rec.walks < 4 && Date.now() - rec.last > 4000 && companionHubGoXZ) {
        rec.walks++; rec.last = Date.now()
        companionHubTry(() => e.controller.runIdleUserTask(new companionHubGoXZ(tx, tz)))
      }
      return
    }
    if (rec) {
      // the player came down (or it may climb now): follow again, the normal way
      if (up && !climb) return
      delete companionHubPerchWait[key]
      companionHubFollowAgain(e, rec.target)
      companionHubEvent({ kind: 'perch', name: companionHubName(e), state: climb ? 'climb' : 'follow' })
      return
    }
    // a climb that was allowed counts for one trip up: used up once the player is down again
    let until = Number((companionHubCfg.climb || {})[name] || 0)
    if (up && climb) companionHubClimbSeen[name] = until
    else if (!up && climb && companionHubClimbSeen[name] == until) companionHubClimbUsed[name] = until
    // stranded up high: hop down on the side toward the player (landing checked; soft landing keeps it unhurt)
    let b = companionHubBody[key]
    if (on && e.y - p.y >= 3.5 && hd <= 14 && b && b.still >= 30 && companionHubOnGround(e) && companionHubTicks - (b.jumpAt || -999) > 120) {
      let x = Math.floor(e.x), y = Math.floor(e.y + 0.2), z = Math.floor(e.z)
      if (companionHubDrops(level, x, y, z) < 3) return
      let want = Math.atan2(p.z - e.z, p.x - e.x)
      let best = null, bestD = 99
      companionHubDirs.forEach(d => {
        let nx = x + d[1], nz = z + d[2]
        if (companionHubFree(level, nx, y, nz) != 'free' || companionHubFree(level, nx, y + 1, nz) != 'free') return
        let land = companionHubLanding(level, nx, y, nz)
        if (land === null || y - land < 2) return
        let dd = Math.abs(companionHubWrap((Math.atan2(d[2], d[1]) - want) * 180 / companionHubPi))
        if (dd < bestD) { bestD = dd; best = d }
      })
      b.jumpAt = companionHubTicks
      if (!best) return
      let n = Math.sqrt(best[1] * best[1] + best[2] * best[2])
      let yaw = Math.atan2(-best[1], best[2]) * 180 / companionHubPi
      companionHubYaw(e, yaw)
      companionHubPush(e, best[1] / n * 0.3, 0.3, best[2] / n * 0.3)
      companionHubEvent({ kind: 'perch', name: companionHubName(e), state: 'jump' })
    }
  })
}
// The companions, looked up at most every 10 ticks (the full entity scan is not cheap enough for every tick).
let companionHubNearList = [], companionHubNearAt = -99
function companionHubPresent(e) {
  return companionHubTry(() => e.isAlive()) !== false && !companionHubTry(() => e.isRemoved())
}
function companionHubNearby(server) {
  if (companionHubTicks - companionHubNearAt >= 10) { companionHubNearList = companionHubCompanions(server).slice(); companionHubNearAt = companionHubTicks }
  return companionHubNearList.filter(companionHubPresent)
}
// Every tick: no fall damage for companions (a fall is capped below the 3 blocks where damage starts).
function companionHubSoftTick(server) {
  if (companionHubCfg.softLanding === false) return
  companionHubNearby(server).forEach(e => {
    let f = companionHubTry(() => Number(e.fallDistance))
    if (f === null || isNaN(f) || f <= 2) return
    if (companionHubTry(() => { e.fallDistance = 2; return true }) !== true) companionHubTry(() => e.resetFallDistance())
  })
}
let companionHubBodyTicks = 0
let companionHubBodyErrAt = {}
function companionHubBodyErr(what, err) {
  if (Date.now() - (companionHubBodyErrAt[what] || 0) < 60000) return
  companionHubBodyErrAt[what] = Date.now()
  console.log('Companion Hub ' + what + ' failed: ' + err)
}
companionHubOnTick('body tick', event => {
  companionHubBodyTicks++
  try { companionHubSoftTick(event.server) } catch (err) { companionHubBodyErr('soft landing', err) }
  if (companionHubBodyTicks % 2 == 0) { try { companionHubBodyTick(event.server) } catch (err) { companionHubBodyErr('body', err) } }
  if (companionHubBodyTicks % 10 == 3) { try { companionHubPerchTick(event.server) } catch (err) { companionHubBodyErr('perch', err) } }
  try { companionHubLavaEdgeTick(event.server) } catch (err) { companionHubBodyErr('lava edge', err) }
  if (companionHubBodyTicks % 10 == 7) { try { companionHubLavaScan(event.server) } catch (err) { companionHubBodyErr('lava scan', err) } }
  if (companionHubBodyTicks % 40 == 13) { try { companionHubAngleHeal(event.server) } catch (err) { companionHubBodyErr('angle heal', err) } }
})

// v0.29: crafting tables. Placed ones are remembered (also the ones the companions put down) and the area around the
// player is looked over now and then; the hub uses the list to know whether a craft can use a table that stands there.
let companionHubTableList = []
function companionHubTableAdd(dim, x, y, z) {
  if (companionHubTableList.some(t => t[0] == x && t[1] == y && t[2] == z && t[3] == dim)) return
  companionHubTableList.push([x, y, z, dim])
  if (companionHubTableList.length > 40) companionHubTableList.shift()
}
// Distinguish a real server-side return from a client-only ghost. Never rewrite a
// player's block for diagnosis and never load a chunk to inspect it.
let companionHubBreakChecks = {}
function companionHubBreakCheck(server) {
  Object.keys(companionHubBreakChecks).forEach(k => {
    let v=companionHubBreakChecks[k]
    if (companionHubTicks-v.tick<35) return
    delete companionHubBreakChecks[k]
    if (/:(air|cave_air|void_air)$/.test(v.id)) return
    let level=companionHubLevelOf(server,v.dim)
    if (!level || !level.hasChunk(v.x>>4,v.z>>4)) return
    let id=String(level.getBlock(v.x,v.y,v.z).id)
    if (id==v.id) {
      console.log('Companion Hub player break check: same block on server ' + k + ' ' + id)
      companionHubEvent({kind:'breakCheck',dim:v.dim,x:v.x,y:v.y,z:v.z,block:id})
    }
  })
}
if (typeof BlockEvents != 'undefined') {
  // A real player's break can be farther away than the owner by the next guard scan.
  let playerEdit = (event, breaking) => {
    let p = companionHubTry(() => event.player) || companionHubTry(() => event.entity), b = event.block
    if (!p || !b || String(p.type) != 'minecraft:player') return
    let server = companionHubTry(() => event.server) || p.server
    let real = server.getPlayerList().getPlayerByName(String(p.username))
    if (!real || (real !== p && (!companionHubUuid(p) || companionHubUuid(p) != companionHubUuid(real)))) return
    let x = Number(b.x), y = Number(b.y), z = Number(b.z), dim = String(b.level.dimension)
    let k = dim + '|' + x + ',' + y + ',' + z
    delete companionHubBreakChecks[k]
    // A replacement of the same material also transfers ownership to the player.
    companionHubScafLoad(server)
    let count = companionHubScafList.length
    companionHubScafList = companionHubScafList.filter(s => s.dim != dim || s.x != x || s.y != y || s.z != z)
    if (count != companionHubScafList.length) companionHubScafSave(server)
    Object.keys(companionHubScaf).forEach(n => {
      let st = companionHubScaf[n]
      if (st.dim == dim) {
        let pos=x + ',' + y + ',' + z
        delete st.cells[pos]
        if (st.placed) delete st.placed[pos]
      }
    })
    if (breaking && Object.keys(companionHubBreakChecks).length<32) {
      companionHubBreakChecks[k]={x:x,y:y,z:z,dim:dim,id:String(b.id),tick:companionHubTicks}
    }
    if (companionHubBuiltMem[k]) { delete companionHubBuiltMem[k]; companionHubBuiltN-- }
    companionHubForgetGround(k)
    delete companionHubFenceMem[k]
    companionHubFenceFix = companionHubFenceFix.filter(f => f.key != k)
    Object.keys(companionHubZones).forEach(id => {
      let zone = companionHubZones[id]
      if (zone.dim != dim || !zone.cells) return
      let g = zone.cells[x + ',' + y + ',' + z]
      if (g) g.playerEdit = true
    })
  }
  companionHubTry(() => BlockEvents.broken(event => {
    let actor = companionHubTry(() => event.entity) || companionHubTry(() => event.player)
    if (!actor || String(actor.type) != 'player2npc:aicompanion') return playerEdit(event,true)
    let b = event.block
    if (!b) return
    let id = companionHubShort(String(b.id))
    if (companionHubCfg.pathGuard!==false && (/_door$|_fence_gate$/.test(id) || companionHubButterfly(String(b.level.dimension),b.x,b.y,b.z,1))) return event.cancel()
    if (companionHubCfg.packSkills && companionHubCropAt(b)) return event.cancel()
    if (companionHubCfg.builtGuard !== false && !companionHubBaseGuardHand(companionHubName(actor)) &&
        (companionHubBuiltIs(b.level,b.x,b.y,b.z,id) || companionHubBuilt(String(b.level.dimension),b.x,b.y,b.z))) return event.cancel()
  }))
  companionHubTry(() => BlockEvents.placed(event => {
    try {
      let b = event.block
      if (String(b.id) == 'minecraft:crafting_table') companionHubTableAdd(String(b.level.dimension), Number(b.x), Number(b.y), Number(b.z))
      // v0.50.0: what the player builds (the companions come and look when a build pauses)
      let en = companionHubTry(() => event.entity)
      if (en && String(en.type)=='player2npc:aicompanion') return companionHubScafPlaced(en,b)
      if (en && (en.player === true || String(en.type)=='minecraft:player')) companionHubTry(() => playerEdit(event))
      if (en && en.player === true) companionHubPlacedAdd(String(b.level.dimension), Number(b.x), Number(b.y), Number(b.z), companionHubShort(String(b.id)))
      else if (String(b.id) == 'minecraft:enchanting_table') companionHubEnchAdd(String(b.level.dimension), Number(b.x), Number(b.y), Number(b.z))
    } catch (err) {}
  }))
}
// v0.50.0: the player's own placed blocks (last 10 minutes). When at least 40 of them lie within 16 blocks of each other
// (not mostly dirt / cobblestone: pillars, bridges) and the player has placed nothing for a minute -> event 'built'
let companionHubPlayerPlaced = [], companionHubBuiltSeen = []
function companionHubPlacedAdd(dim, x, y, z, id) {
  companionHubPlayerPlaced.push([companionHubTicks, x, y, z, id, dim])
  if (companionHubPlayerPlaced.length > 600) companionHubPlayerPlaced.shift()
}
function companionHubBuiltTick() {
  let t = companionHubTicks
  companionHubPlayerPlaced = companionHubPlayerPlaced.filter(r => t - r[0] <= 12000)
  let list = companionHubPlayerPlaced
  if (list.length < 40) return
  let last = list[list.length - 1]
  if (t - last[0] < 1200) return
  let near = list.filter(r => r[5] == last[5] && Math.abs(r[1] - last[1]) <= 16 && Math.abs(r[3] - last[3]) <= 16 && Math.abs(r[2] - last[2]) <= 16)
  if (near.length < 40) return
  let kinds = {}, filler = 0, sx = 0, sy = 0, sz = 0
  near.forEach(r => { kinds[r[4]] = (kinds[r[4]] || 0) + 1; sx += r[1]; sy += r[2]; sz += r[3]; if (/^(dirt|cobblestone|cobbled_deepslate|netherrack|gravel|sand|scaffolding)$/.test(r[4])) filler++ })
  let cx = Math.round(sx / near.length), cy = Math.round(sy / near.length), cz = Math.round(sz / near.length)
  companionHubPlayerPlaced = list.filter(r => near.indexOf(r) < 0)
  if (filler / near.length > 0.7) return
  if (companionHubBuiltSeen.some(s => s[3] == last[5] && Math.abs(s[0] - cx) <= 12 && Math.abs(s[2] - cz) <= 12 && t - s[4] < 36000)) return
  companionHubBuiltSeen.push([cx, cy, cz, last[5], t])
  if (companionHubBuiltSeen.length > 20) companionHubBuiltSeen.shift()
  let top = Object.keys(kinds).sort((a, b) => kinds[b] - kinds[a]).slice(0, 5).map(k => k + ' x' + kinds[k])
  companionHubEvent({ kind: 'built', x: cx, y: cy, z: cz, n: near.length, kinds: top, dim: last[5] })
}
companionHubOnTick('built watch', event => { if (companionHubTicks % 40 == 7 && companionHubCfg.buildVisit !== false) companionHubBuiltTick() })
// Spread the 3,087 block reads over the 21 ticks preceding the periodic state report.
let companionHubTableOrigin=null
companionHubOnTick('table survey',event=>{
  let col=companionHubStateTick%400-379
  if (col<0) return
  let p=companionHubOwner(event.server), dim=companionHubDim(p)
  if (!p || dim==companionHubCavern) { companionHubTableOrigin=null; return }
  if (!col) companionHubTableOrigin={dim:dim,x:Math.floor(p.x),y:Math.floor(p.y),z:Math.floor(p.z)}
  let q=companionHubTableOrigin
  if (!q || q.dim!=dim || Math.abs(p.x-q.x)>24 || Math.abs(p.z-q.z)>24) return
  let x=q.x+col-10, level=p.level
  for (let z=q.z-10;z<=q.z+10;z++) for (let y=q.y-3;y<=q.y+3;y++) {
    if (companionHubTry(()=>String(level.getBlock(x,y,z).id))=='minecraft:crafting_table') companionHubTableAdd(dim,x,y,z)
  }
})
function companionHubTablesNear(level, p) {
  let dim = String(level.dimension)
  let px = Math.floor(p.x), pz = Math.floor(p.z)
  // gone ones (broken, picked up) are dropped when their spot is loaded and shows something else
  companionHubTableList = companionHubTableList.filter(t => {
    if (t[3] != dim || Math.abs(t[0] - px) > 96 || Math.abs(t[2] - pz) > 96) return true
    let id = companionHubTry(() => String(level.getBlock(t[0], t[1], t[2]).id))
    return id === null || id == 'minecraft:crafting_table'
  })
  return companionHubTableList.filter(t => t[3] == dim && Math.abs(t[0] - px) <= 96 && Math.abs(t[2] - pz) <= 96).map(t => [t[0], t[1], t[2]])
}

// v0.29: borrowing - a crafting table, a log, planks ... straight from the player's (or a friend's) pockets into the
// companion's, when the hub sees a craft would otherwise send it off looking for trees (2026-11-26: deep underground
// with no table and no wood, the crafts went up to the surface for logs and the companions got lost).
function companionHubPlayerStacks(p) {
  let list = companionHubJList(companionHubTry(() => p.inventory.items))
  let n = list ? (companionHubTry(() => Number(list.size())) || 0) : 0
  let out = []
  for (let i = 0; i < n; i++) { let st = companionHubTry(() => list.get(i)); if (st && companionHubTry(() => st.isEmpty()) === false) out.push(st) }
  return out
}
// v0.41.1: a list from the hub's JSON file as a plain JS array of strings (a Java list does not take .map(String))
function companionHubStrs(l) {
  let a = []
  if (l === null || l === undefined) return a
  let n = companionHubTry(() => Number(l.length !== undefined ? l.length : l.size())) || 0
  for (let i = 0; i < n; i++) { let v = companionHubTry(() => l[i] !== undefined ? l[i] : l.get(i)); if (v !== null && v !== undefined) a.push(String(v)) }
  return a
}
// v0.46.6: the same for numbers (12-05 03:52-04:12 every houseSign op failed: "Cannot convert Number to java.util.function.Function")
function companionHubNums(l) { return companionHubStrs(l).map(x => Number(x)) }
function companionHubIdMatch(id, want) {
  if (id == want) return true
  if (want == 'log') return /_(log|stem)$/.test(id)
  if (want == 'planks') return /_planks$/.test(id)
  return id.endsWith('_' + want)
}
function companionHubBorrow(server, op) {
  let res = { kind: 'borrow', op: Number(op.id), name: String(op.name), from: String(op.from || ''), items: {}, ok: false, reason: '' }
  let e = companionHubByName(server, op.name)
  let d = op.from ? companionHubWho(server, op.from) : null
  if (!e || !d) { res.reason = 'not found'; companionHubEvent(res); return }
  if (companionHubDim(e) != companionHubDim(d) || companionHubDist(e, d) > Number(op.range || 64)) { res.reason = 'too far (' + Math.round(companionHubDist(e, d)) + ' blocks)'; companionHubEvent(res); return }
  let isPlayer = companionHubTry(() => Boolean(d.player)) === true
  let key = String(op.from || '').toLowerCase(), role = isPlayer ? '' : (companionHubCfg.roles || {})[key]
  if (role == 'free') { res.reason = 'ask first'; companionHubEvent(res); return }
  ;(op.items || []).forEach(it => {
    let want = String(it[0]).toLowerCase().replace('minecraft:', ''), need = Number(it[1]) || 1, got = 0
    let stacks = isPlayer ? companionHubPlayerStacks(d) : companionHubStacks(d)
    stacks.forEach(st => {
      if (got >= need || !st || st.isEmpty()) return
      let id = companionHubShort(st.id)
      if (!companionHubIdMatch(id, want)) return
      if (role == 'friend' && (!/_(log|planks|stem)$/.test(id) || ((companionHubCfg.jobItems || {})[key] || []).indexOf(id)>=0)) return
      let n = Math.min(need - got, Number(st.count) - (role == 'friend' ? 2 : 0))
      if (n <= 0) return
      let part = st.split(n)
      companionHubPut(e, [part])
      res.items[id] = (res.items[id] || 0) + n
      got += n
    })
  })
  res.ok = Object.keys(res.items).length > 0
  if (!res.ok) res.reason = 'they do not carry it'
  companionHubEvent(res)
  if (res.ok) companionHubTell(server, '§7[허브] ' + companionHubLabel(e) + ' ← ' + companionHubLabel(d) + ': ' + companionHubList2(res.items) + ' (빌려 감)§r')
}

// v0.29: full pockets. When a companion has at most one free slot, it throws away plain blocks and junk (keeping one
// stack of building blocks for pillaring); with nothing to throw away, the hub hears it (once in 3 minutes) so the
// companion can put things away or ask. 2026-11-26: Noor could not pick anything up ("gather failed: inventory full").
let companionHubJunkDefault = ['cobblestone', 'cobbled_deepslate', 'deepslate', 'dirt', 'coarse_dirt', 'gravel', 'tuff', 'diorite', 'andesite', 'granite', 'calcite', 'netherrack', 'rotten_flesh', 'poisonous_potato', 'wheat_seeds', 'beetroot_seeds', 'stone']
let companionHubBuildBlocks = ['cobblestone', 'cobbled_deepslate', 'dirt', 'netherrack', 'stone']
let companionHubFullAt = {}
let companionHubPackKeep = /_(pickaxe|axe|shovel|hoe|sword|fishing_rod|helmet|chestplate|leggings|boots)$|^(society:milk_pail|society:magic_shears|bow|crossbow|shield|trident|fishing_rod|shears|flint_and_steel|torch|soul_torch|bucket|water_bucket|lava_bucket|milk_bucket|compass|clock|spyglass|totem_of_undying|elytra)$|scythe|watering_can|sickle/
function companionHubFreeSlots(e) {
  let inv = companionHubTry(() => e.getLivingInventory())
  let list = inv ? inv.main : null
  let n = list ? (companionHubTry(() => Number(list.size())) || 0) : 0
  if (!n) return null
  let free = 0
  for (let i = 0; i < n; i++) { let st = companionHubTry(() => list.get(i)); if (!st || companionHubTry(() => st.isEmpty()) === true) free++ }
  return free
}
let companionHubJunkTag = 'companion_hub_junk', companionHubItemEntCls = null, companionHubTosses = [], companionHubTossWait = {}
let companionHubPickCls = null, companionHubLooseCls = null
companionHubTry(() => { companionHubItemEntCls = Java.loadClass('net.minecraft.world.entity.item.ItemEntity') })
companionHubTry(() => { companionHubPickCls = Java.loadClass('com.player2.playerengine.tasks.movement.PickupDroppedItemTask') })
companionHubTry(() => { companionHubLooseCls = Java.loadClass('com.player2.playerengine.tasks.agentic.GatherLooseItemsTask') })
function companionHubIsJunk(it) { return companionHubTry(() => it.getTags().contains(companionHubJunkTag)) === true }
// where a thrown item comes down: the flight of an ItemEntity (gravity 0.04, drag 0.98) through the real blocks
function companionHubTossFly(level, x, y, z, vx, vy, vz) {
  let r = { x: x, y: y, z: z, hot: false }
  for (let t = 0; t < 60; t++) {
    vy -= 0.04
    let nx = r.x + vx, ny = r.y + vy, nz = r.z + vz
    let what = companionHubTry(() => companionHubFree(level, Math.floor(nx), Math.floor(ny), Math.floor(nz)))
    if (what == 'lava') { r.hot = true; return r }
    if (what != 'free' && what != 'water') {
      // a wall stops it, then it falls on the spot
      if (vx == 0 && vz == 0) return r
      if (companionHubTry(() => companionHubFree(level, Math.floor(r.x), Math.floor(ny), Math.floor(r.z))) == 'solid') return r
      vx = 0; vz = 0; continue
    }
    r.x = nx; r.y = ny; r.z = nz
    if (what == 'water') return r
    vx *= 0.98; vy *= 0.98; vz *= 0.98
  }
  r.hot = true   // still falling after 3 s: the void or a very deep shaft
  return r
}
// the direction (radians) with nobody there; loose = any side will do, as long as it does not burn. null = nowhere
function companionHubTossAim(server, e, loose) {
  let dim = companionHubDim(e), people = []
  companionHubTry(() => server.getPlayerList().getPlayers().forEach(p => { if (companionHubDim(p) == dim && companionHubDist(p, e) < 32) people.push(p) }))
  companionHubCompanions(server).forEach(o => { if (companionHubName(o) != companionHubName(e) && companionHubDim(o) == dim && companionHubDist(o, e) < 32) people.push(o) })
  let best = null, top = -1e9
  for (let i = 0; i < 16; i++) {
    let a = i * companionHubPi / 8, dx = Math.cos(a), dz = Math.sin(a)
    let to = companionHubTossFly(e.level, e.x, e.y + 1.3, e.z, dx * 0.45, 0.3, dz * 0.45)
    if (to.hot) continue
    let gone = Math.hypot(to.x - e.x, to.z - e.z), near = 16, aimed = false
    people.forEach(p => {
      near = Math.min(near, Math.hypot(p.x - to.x, p.z - to.z))
      let d = Math.hypot(p.x - e.x, p.z - e.z)
      if (d > 0.3 && d < 14 && ((p.x - e.x) * dx + (p.z - e.z) * dz) / d > 0.8) aimed = true
    })
    if (!loose && (gone < 4 || near < 5 || aimed)) continue
    let score = near + gone * 0.5 - (aimed ? 12 : 0)
    if (score > top) { top = score; best = a }
  }
  return best
}
// one stack out into the world; true = it is there (only then it leaves the pockets)
function companionHubTossOut(e, st, angle) {
  if (!companionHubItemEntCls || !st || st.isEmpty()) return false
  return companionHubTry(() => {
    let a = angle + (Math.random() - 0.5) * 0.25, v = 0.42 + Math.random() * 0.06
    let it = new companionHubItemEntCls(e.level, e.x, e.y + 1.3, e.z, st, Math.cos(a) * v, 0.3, Math.sin(a) * v)
    it.addTag(companionHubJunkTag)
    it.setNeverPickUp()
    return e.level.addFreshEntity(it) !== false
  }) === true
}
function companionHubTossLook(e, angle) {
  companionHubTry(() => companionHubTurn(e, angle * 180 / companionHubPi - 90, 0, 180))
  if (!companionHubHandEnum) companionHubHandEnum = companionHubTry(() => Java.loadClass('net.minecraft.world.InteractionHand')) || null
  if (companionHubHandEnum) companionHubTry(() => e.swing(companionHubHandEnum.MAIN_HAND, true))
}
// n out of a stack in the pockets; how many went
function companionHubTossFrom(e, st, n, angle) {
  n = Math.min(n, Number(st.count))
  if (!(n > 0)) return 0
  let part = st.copy(); part.setCount(n)
  if (!companionHubTossOut(e, part, angle)) return 0
  st.shrink(n)
  return n
}
function companionHubJunkIds() {
  return Array.isArray(companionHubCfg.junk) && companionHubCfg.junk.length ? companionHubCfg.junk.map(j => String(j).toLowerCase().replace('minecraft:', '')) : companionHubJunkDefault
}
// worth keeping, whatever a model says
let companionHubDear = /diamond|emerald|netherite|ancient_debris|(^|_)gold|golden|(^|_)iron(_|$)|copper|lapis|redstone|quartz|amethyst|prismatic|ender|blaze|ghast|shulker|echo_shard|nether_star|elytra|totem|heart_of_the_sea|nautilus|coin|spur|_ore$|^raw_|_ingot$|_nugget$|_gem$|book|music_disc|map$|name_tag|saddle|spawn_egg|smithing_template|trophy|artifact|relic|backpack|chest$|^chest|crafting_table|furnace|sprinkler/
// why it stays ('' = may go)
function companionHubTossKeep(e, st, junk, mine) {
  let id = companionHubShort(st.id)
  if (mine.some(w => companionHubItemHit(id, w))) return 'a gift, or needed for your job'
  if (companionHubTry(() => Boolean(st.isEnchanted())) === true) return 'enchanted'
  if (junk.indexOf(id) >= 0) return ''
  if (companionHubTry(() => st.hasTag()) === true || companionHubIsPack(st)) return 'one of a kind'
  if (companionHubPackKeep.test(id) || companionHubKeep(st)) return 'gear or food'
  if (companionHubTry(() => st.isEdible()) === true) return 'food'
  return companionHubDear.test(id) ? 'valuable' : ''
}
// "toss <item> [n] …" - its own choice of what it does not need
function companionHubTossNow(server, j) {
  let e = companionHubByName(server, j.name)
  let ev = { kind: 'toss', op: j.op, name: j.name, items: {}, kept: {}, ok: false }
  if (!e) { ev.reason = 'companion not found'; companionHubEvent(ev); return true }
  let angle = companionHubTossAim(server, e, false)
  if (angle === null && Date.now() < j.loose) return false   // someone on every side: wait a little
  if (angle === null) angle = companionHubTossAim(server, e, true)
  if (angle === null) { ev.reason = 'nowhere to throw it here'; companionHubEvent(ev); return true }
  let junk = companionHubJunkIds().concat(companionHubTry(() => companionHubOutgrown(e)) || [])
  let mine = companionHubStrs((companionHubCfg.jobItems || {})[j.name.toLowerCase()])
  let may = st => {
    let why = j.force ? '' : companionHubTossKeep(e, st, junk, mine)
    if (why) ev.kept[companionHubShort(st.id)] = why
    return !why
  }
  let out = (id, n) => { if (n > 0) ev.items[id] = (ev.items[id] || 0) + n }
  j.items.forEach(w => {
    let want = String(w[0]).toLowerCase().replace('minecraft:', ''), left = Number(w[1]) || 9999
    let stacks = companionHubStacks(e).filter(st => st && !st.isEmpty())
    let hits = stacks.filter(st => companionHubShort(st.id) == want)
    if (want == 'junk') hits = stacks.filter(st => junk.indexOf(companionHubShort(st.id)) >= 0)
    else if (!hits.length) hits = stacks.filter(st => companionHubItemHit(companionHubShort(st.id), want))
    hits.filter(may).forEach(st => { let id = companionHubShort(st.id), n = companionHubTossFrom(e, st, left, angle); left -= n; out(id, n) })
    // the rest out of the backpack; what could not be thrown goes back in
    if (left > 0 && want != 'junk') companionHubPackTake(e, st => companionHubShort(st.id) == want && may(st), left).forEach(st => {
      let id = companionHubShort(st.id), n = Number(st.count)
      if (companionHubTossOut(e, st.copy(), angle)) out(id, n)
      else { let rest = companionHubPackStore(e, st); if (rest && !rest.isEmpty()) companionHubPut(e, [rest]) }
    })
  })
  ev.ok = Object.keys(ev.items).length > 0
  if (ev.ok) companionHubTossLook(e, angle)
  else ev.reason = Object.keys(ev.kept).length ? 'kept' : 'not carrying it'
  companionHubEvent(ev)
  return true
}
function companionHubTossTick(server) {
  if (companionHubTosses.length) companionHubTosses = companionHubTosses.filter(j => !companionHubTossNow(server, j))
  // a companion that looks for just this kind of thing now may have it back (else it would stand over it for good)
  companionHubCompanions(server).forEach(e => {
    let tasks = companionHubTry(() => e.controller.getUserTaskChain().getTasks())
    if (!tasks) return
    let pick = false, loose = false
    companionHubTry(() => tasks.forEach(t => { if (companionHubPickCls && t instanceof companionHubPickCls) pick = true; else if (companionHubLooseCls && t instanceof companionHubLooseCls) loose = true }))
    if (!pick && !loose) return
    companionHubTry(() => e.level.getEntitiesWithin(e.boundingBox.inflate(2)).forEach(it => {
      if (String(it.type) != 'minecraft:item' || !companionHubIsJunk(it) || companionHubDist(e, it) > 2.2) return
      if (!pick && Number(it.getAge()) < 1200) return
      it.removeTag(companionHubJunkTag)
      it.setPickUpDelay(0)
    }))
  })
}
// a player who walks over thrown-away things gets them, as with any dropped item (2 s after the throw)
function companionHubJunkTick(server) {
  server.getPlayerList().getPlayers().forEach(p => {
    if (companionHubTry(() => p.isSpectator()) === true || companionHubTry(() => p.isAlive()) === false) return
    companionHubTry(() => p.level.getEntitiesWithin(p.boundingBox.inflate(1)).forEach(it => {
      if (String(it.type) != 'minecraft:item' || !companionHubIsJunk(it) || companionHubDist(p, it) > 2 || Number(it.getAge()) < 40) return
      it.setPickUpDelay(0)
      companionHubTry(() => it.playerTouch(p))
      if (companionHubTry(() => it.isRemoved()) !== true) it.setNeverPickUp()
    }))
  })
}
function companionHubTidy(server, e) {
  let name = companionHubName(e)
  let free = companionHubFreeSlots(e)
  if (free !== null && free > 1) { delete companionHubFullSince[name.toLowerCase()]; delete companionHubTossWait[name.toLowerCase()] }
  if (free === null || free > 1) return
  // v0.52.0: full pockets go into the backpack first (tools, weapons, armor, food, torches, buckets and what its job
  // needs stay in the pockets; the biggest stacks go first) - nothing thrown while the backpack has room
  if (companionHubPackInv(e)) {
    let need = ((companionHubCfg.jobItems || {})[name.toLowerCase()] || [])
    let inv = companionHubTry(() => e.getLivingInventory())
    let rows = []
    for (let i = 0; inv && i < inv.main.size(); i++) {
      let st = companionHubTry(() => inv.main.get(i))
      if (!st || st.isEmpty()) continue
      let id = companionHubShort(st.id)
      if (companionHubPackKeep.test(id) || need.indexOf(id) >= 0 || companionHubTry(() => st.isEdible()) === true || companionHubIsPack(st)) continue
      rows.push([i, Number(st.count), id])
    }
    rows.sort((a, b) => b[1] - a[1])
    let moved = {}
    for (let r = 0; r < rows.length && (companionHubFreeSlots(e) || 0) < 4; r++) {
      let st = companionHubTry(() => inv.main.get(rows[r][0]))
      if (!st || st.isEmpty()) continue
      let before = Number(st.count)
      let rest = companionHubPackStore(e, st.copy())
      let left = rest ? Number(rest.count) : 0
      if (left >= before) continue
      inv.main.set(rows[r][0], left > 0 ? rest : companionHubEmpty)
      moved[rows[r][2]] = (moved[rows[r][2]] || 0) + before - left
    }
    if (Object.keys(moved).length) companionHubEvent({ kind: 'backpack', name: name, state: 'stored', items: moved, free: companionHubFreeSlots(e) })
    if ((companionHubFreeSlots(e) || 0) > 1) { delete companionHubFullSince[name.toLowerCase()]; return }
  }
  // v0.55.0: a clear that puts its gains away handles full pockets itself (nothing thrown away mid-job)
  if (companionHubCfg.clearStore !== false && companionHubBlockJobs.some(j => j.mode == 'clear' && !j.noStore && j.name.toLowerCase() == name.toLowerCase())) return
  let junk = companionHubJunkIds()
  let keepLeft = Number(companionHubCfg.keepBuild === undefined ? 64 : companionHubCfg.keepBuild)
  let busyWith = ((companionHubCfg.jobItems || {})[name.toLowerCase()] || [])
  // v0.35: outgrown gear (old armor / lower-tier tools) is junk too
  if (companionHubCfg.gearTidy !== false) { let og = companionHubTry(() => companionHubOutgrown(e)) || []; junk = junk.concat(og) }
  let stacks = companionHubStacks(e).filter(st => st && !st.isEmpty() && junk.indexOf(companionHubShort(st.id)) >= 0 && busyWith.indexOf(companionHubShort(st.id)) < 0)
  // keep the biggest stack of a building block (for pillaring / a quick wall), throw away the rest of the junk
  stacks.sort((a, b) => Number(b.count) - Number(a.count))
  let thrown = {}, go = []
  stacks.forEach(st => {
    let id = companionHubShort(st.id)
    let n = Number(st.count)
    if (keepLeft > 0 && companionHubBuildBlocks.indexOf(id) >= 0) { let keep = Math.min(keepLeft, n); keepLeft -= keep; n -= keep }
    if (n <= 0) return
    go.push([st, n, id])
  })
  let key = name.toLowerCase()
  // v0.168.0: thrown, not deleted: to the side with nobody there; with someone on every side it waits half a minute first
  if (go.length) {
    let angle = companionHubTossAim(server, e, false)
    if (angle === null) {
      if (!companionHubTossWait[key]) companionHubTossWait[key] = Date.now()
      if (Date.now() - companionHubTossWait[key] < 30000) return
      angle = companionHubTossAim(server, e, true)
    }
    if (angle !== null) go.forEach(g => { let n = companionHubTossFrom(e, g[0], g[1], angle); if (n > 0) thrown[g[2]] = (thrown[g[2]] || 0) + n })
    if (Object.keys(thrown).length) { delete companionHubTossWait[key]; companionHubTossLook(e, angle) }
  }
  if (Object.keys(thrown).length) {
    // v0.37: one report per 2 minutes, added up (11-28 21:14-21:17 Steve mined with full pockets: 60 reports of
    // "cobblestone x3" pushed everything else out of the companions' recent talk)
    let acc = companionHubTidyAcc[key] || (companionHubTidyAcc[key] = { at: 0, thrown: {} })
    Object.keys(thrown).forEach(k => { acc.thrown[k] = (acc.thrown[k] || 0) + thrown[k] })
    if (Date.now() - acc.at >= 120000) {
      companionHubEvent({ kind: 'tidy', name: name, thrown: acc.thrown, free: companionHubFreeSlots(e), again: acc.at > 0 })
      acc.at = Date.now(); acc.thrown = {}
    }
    return
  }
  // v0.37: nothing to throw away: a chest close by takes the things (its own chest, one in a protected place or right
  // by the player), else it makes a chest from its planks / logs and puts it down (11-28 20:38-21:18 Steve had full
  // pockets for 40 minutes; "get chest 2" failed again and again because the pockets were full)
  if (!companionHubFullSince[key]) companionHubFullSince[key] = Date.now()
  if (companionHubCfg.fullFix !== false && Date.now() - companionHubFullSince[key] > 30000 && Date.now() - (companionHubFullFixAt[key] || 0) > 120000 && !companionHubStores.some(j => j.name.toLowerCase() == key)) {
    companionHubFullFixAt[key] = Date.now()
    if (companionHubTry(() => companionHubFullFix(server, e))) return
  }
  if (Date.now() - (companionHubFullAt[key] || 0) < 180000) return
  companionHubFullAt[key] = Date.now()
  let c = companionHubCounts(e), top = Object.keys(c).sort((a, b) => c[b] - c[a]).slice(0, 8).map(k => [k, c[k]])
  companionHubEvent({ kind: 'full', name: name, top: top })
}
let companionHubTidyAcc = {}, companionHubFullFixAt = {}, companionHubFullSince = {}
function companionHubFullFix(server, e) {
  let name = companionHubName(e), level = e.level, dim = companionHubDim(e)
  let owner = companionHubOwner(server)
  let me = name.toLowerCase()
  let keepIds = companionHubStrs((companionHubCfg.jobItems || {})[me])   // what its job needs stays in the pockets
  if (companionHubCfg.packSkills && companionHubCfg.chestSigns!==false) {
    let j={id:Date.now(),mode:'store',name:name,items:[],until:Date.now()+60000,why:'full',keepIds:keepIds}
    j.preset=companionHubPickChest(e,j,server)
    if (!j.preset) return false
    companionHubStores.push(j)
    return true
  }
  let ok = c => {
    let info = companionHubChestCounts(c.be)
    if (info.free < 2) return false
    let own = companionHubArr(companionHubCfg.ownChests).find(o => Math.abs(o[0] - c.x) <= 1 && o[1] == c.y && Math.abs(o[2] - c.z) <= 1)
    if (own) return String(own[3]).toLowerCase() == me
    if (companionHubTry(() => companionHubProtected(dim, c.x, c.y, c.z))) return true
    return Boolean(owner) && companionHubDim(owner) == dim && Math.abs(owner.x - c.x) <= 8 && Math.abs(owner.z - c.z) <= 8 && Math.abs(owner.y - c.y) <= 4
  }
  let near = (companionHubTry(() => companionHubChests(level, e.x, e.y, e.z, 24)) || []).filter(ok)
  if (near.length) {
    let j={ id:Date.now(), mode:'store', name:name, items:[], until:Date.now()+60000, walking:false, why:'full', keepIds:keepIds }
    j.preset=(companionHubUseStock(j) && companionHubStockDestination(e,j,near)) || near[0]
    companionHubStores.push(j)
    return true
  }
  let c = companionHubCounts(e), made = false
  if (!((c['chest'] || 0) > 0)) {
    let planks = Object.keys(c).filter(k => /_planks$/.test(k)), have = 0
    planks.forEach(k => { have += c[k] })
    let logs = Object.keys(c).filter(k => /_(log|stem)$/.test(k) && !/^stripped_/.test(k))
    if (have >= 8) {
      let need = 8
      planks.forEach(k => { if (need > 0) { let n = Math.min(need, c[k]); companionHubTake(e, k, n); need -= n } })
    } else if (logs.length && logs.reduce((a, k) => a + c[k], 0) >= 2) {
      let need = 2
      logs.forEach(k => { if (need > 0) { let n = Math.min(need, c[k]); companionHubTake(e, k, n); need -= n } })
    } else return false
    made = true
  }
  let before = companionHubFullPlaced
  companionHubFullPlaced = null
  companionHubPlaceChest(server, { name: name, why: 'full', made: made })
  let spot = companionHubFullPlaced
  companionHubFullPlaced = before
  if (!spot) return false
  companionHubStores.push({ id: Date.now(), mode: 'store', name: name, items: [], at: spot, until: Date.now() + 30000, walking: false, why: 'full', keepIds: keepIds })
  return true
}
let companionHubFullPlaced = null
let companionHubTidyTicks = 0
companionHubOnTick('pockets tick', event => {
  companionHubTidyTicks++
  if (companionHubTidyTicks % 100 != 57 || companionHubCfg.pocketTidy === false) return
  companionHubNearby(event.server).forEach(e => {
    let name = companionHubName(e).toLowerCase()
    if (companionHubHandsBusy(name) || companionHubBuildBusy(name)) return
    try { companionHubTidy(event.server, e) } catch (err) { companionHubBodyErr('pocket tidy', err) }
  })
})

// Named butterfly enclosures stay closed even if a job points through them.
function companionHubButterfly(dim,x,y,z,margin) {
  return companionHubArr(companionHubCfg.butterfly).some(p=>(!p.dim || p.dim==dim) && Math.abs(y-p.y)<=9 &&
    Math.abs(x-p.x)<=Number(p.r)+margin && Math.abs(z-p.z)<=Number(p.r)+margin)
}
function companionHubPassage(b) {
  let id=String(b.id)
  if (/_fence_gate$/.test(id)) return 'gate'
  if (!/_door$/.test(id) || /(?:^|[:_])(iron|steel|locked|reinforced|metal)_door$/.test(id)) return ''
  // Only hand-operable doors. Vanilla wooden doors are also recognized by id on older wrappers.
  return companionHubTry(()=>b.hasTag('minecraft:wooden_doors')) ||
    /^minecraft:(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|bamboo|crimson|warped)_door$/.test(id) ? 'door' : ''
}
let companionHubGates = {}
function companionHubGateProps(b) {
  return companionHubTry(() => { let o = {}; let pr = b.properties; if (pr) pr.forEach((k, v) => { o[String(k)] = String(v) }); return o }) || companionHubProps(b)
}
function companionHubGateSet(level, x, y, z, open) {
  let b = level.getBlock(x, y, z)
  let id = String(b.id)
  let kind=companionHubPassage(b), pr=companionHubGateProps(b)
  if (!kind || !pr || pr.powered=='true' || pr.open!=(open?'false':'true')) return false
  if (kind=='door') {
    let top=level.getBlock(x,y+1,z)
    if (pr.half!='lower' || String(top.id)!=id || (companionHubGateProps(top)||{}).half!='upper') return false
  }
  pr.open = open ? 'true' : 'false'
  // Vanilla syncs the other half from the lower block on neighbour update.
  return companionHubTry(() => {
    b.set(id, pr)
    if (kind=='door') {
      let top=level.getBlock(x,y+1,z), other=companionHubGateProps(top)
      if (String(top.id)==id && other && other.half=='upper' && other.open!=pr.open) {
        other.open=pr.open; top.set(id,other)
      }
    }
    return (companionHubGateProps(level.getBlock(x,y,z))||{}).open==pr.open
  }) === true
}
let companionHubGateLast = {}
function companionHubGateSound(server, dim, x, y, z, open, kind) {
  companionHubTry(() => server.runCommandSilent('execute in ' + dim + ' run playsound minecraft:block.' + (kind=='door'?'wooden_door':'fence_gate') + '.' + (open ? 'open' : 'close') + ' block @a ' + (x + 0.5) + ' ' + (y + 0.5) + ' ' + (z + 0.5)))
}
function companionHubGateTick(server) {
  if (companionHubCfg.gateHand === false && !Object.keys(companionHubGates).length && !companionHubArr(companionHubCfg.butterfly).length) return
  let owner = companionHubOwner(server)
  let list = companionHubNearby(server)
  list.forEach(e => {
    let level = e.level, dim = companionHubDim(e)
    let name = companionHubName(e).toLowerCase()
    let last = companionHubGateLast[name] || { x: e.x, z: e.z, near: {} }
    let vx = e.x - last.x, vz = e.z - last.z
    companionHubGateLast[name] = { x: e.x, z: e.z, near: last.near }
    let follower = (companionHubCfg.following || []).indexOf(name) >= 0
    let busy = companionHubBusy(e) === true
    let task=companionHubTry(()=>e.controller.getUserTaskChain().getCurrentTask())
    let quiet=companionHubButterfly(dim,e.x,e.y,e.z,3)
    if (task && quiet && companionHubCfg.pathGuard!==false) companionHubSoftWalk(e,task,'boundary')
    if (companionHubCfg.gateHand===false || (!busy && !follower)) { companionHubGateLast[name].near={}; return }
    let yaw = (companionHubTry(() => Number(e.getYRot())) || 0) * companionHubPi / 180
    let fx = -Math.sin(yaw), fz = Math.cos(yaw)
    let ex = Math.floor(e.x), ey = Math.floor(e.y + 0.2), ez = Math.floor(e.z)
    let seenNow = {}
    for (let x = ex - 1; x <= ex + 1; x++) for (let z = ez - 1; z <= ez + 1; z++) for (let y = ey - 1; y <= ey; y++) {
      let b = level.getBlock(x, y, z)
      let kind=companionHubPassage(b)
      if (!kind) continue
      let gx = x + 0.5 - e.x, gz = z + 0.5 - e.z
      let d = Math.sqrt(gx * gx + gz * gz)
      if (d > 1.6) continue
      let key = dim + '|' + x + ',' + y + ',' + z
      seenNow[key] = (last.near[key] || 0) + 1
      let pr = companionHubGateProps(b)
      if (!pr || pr.powered=='true' || (kind=='door' && pr.half!='lower')) continue
      if (companionHubCfg.pathGuard!==false) {
        companionHubTry(()=>e.controller.getExtraBaritoneSettings().avoidBlockBreak(new companionHubPosCls(x,y,z)))
        if (kind=='door') companionHubTry(()=>e.controller.getExtraBaritoneSettings().avoidBlockBreak(new companionHubPosCls(x,y+1,z)))
        if (task) companionHubSoftWalk(e,task,'boundary')
      }
      if (pr.open == 'true') {
        // open already (the mod's path-finder opens gates itself but never closes them): one it walks through is closed after it
        if (!companionHubGates[key] && d < 0.8) companionHubGates[key] = { x: x, y: y, z: z, dim: dim, at: companionHubTicks, seen: companionHubTicks, name: companionHubName(e) }
        continue
      }
      // only when it is trying to get through: facing the gate and walking into it, or the player it follows is on
      // the other side, or a job keeps it pressed against the gate for a moment
      let tx = d > 0.01 ? gx / d : fx, tz = d > 0.01 ? gz / d : fz
      let facing = fx * tx + fz * tz > 0.5 || d < 0.6
      let moving = vx * tx + vz * tz > 0.02
      let beyond = owner && follower && companionHubDim(owner) == dim && ((owner.x - (x + 0.5)) * tx + (owner.z - (z + 0.5)) * tz) > 0.5 && companionHubDist(owner, e) > 3
      if (companionHubButterfly(dim,x,y,z,0)) continue
      let alongX=pr.facing=='east' || pr.facing=='west'
      if (Math.abs(alongX?gz:gx)>0.72) continue
      let t=companionHubTry(()=>companionHubRouteGoal(server,e,name,task))
      let across=t && (alongX ? (t[0]-x-0.5)*gx : (t[2]-z-0.5)*gz)>0.05
      let pressed = busy && !follower && seenNow[key] >= 4 && d<1.35
      let nav=companionHubRoutes[companionHubUuid(e) || name]
      let step=nav && nav.e===e && nav.task===task && nav.path[0]
      let entering=step && step[0]==x && step[1]==y && step[2]==z
      if (!(entering || across || beyond || (facing && (moving || pressed)))) continue
      if (companionHubGateSet(level, x, y, z, true)) {
        companionHubGates[key] = { x: x, y: y, z: z, dim: dim, at: companionHubTicks, seen: companionHubTicks, name: companionHubName(e) }
        companionHubGateSound(server, dim, x, y, z, true, kind)
      }
    }
    companionHubGateLast[name].near = seenNow
  })
  // close a gate it opened once nobody (companion, player) is in it or right next to it
  Object.keys(companionHubGates).forEach(key => {
    let g = companionHubGates[key]
    let level = companionHubLevelOf(server, g.dim)
    if (!level) { delete companionHubGates[key]; return }
    let near = (ent) => ent && companionHubDim(ent) == g.dim && Math.abs(ent.x - (g.x + 0.5)) < 0.88 && Math.abs(ent.z - (g.z + 0.5)) < 0.88 && Math.abs(ent.y - g.y) < 2.5
    let someone = list.some(near) || near(owner) || companionHubArr(companionHubTry(()=>server.getPlayerList().getPlayers())).some(near)
    if (someone) { g.crossing=true; g.seen = companionHubTicks; return }
    if (!g.crossing && companionHubTicks-g.at<16) return
    if (companionHubTicks - g.seen < 2) return
    if (!level.hasChunk(g.x>>4,g.z>>4)) { delete companionHubGates[key]; return }
    let b = level.getBlock(g.x, g.y, g.z)
    if (companionHubGateSet(level, g.x, g.y, g.z, false)) {
      companionHubGateSound(server, g.dim, g.x, g.y, g.z, false, companionHubPassage(b))
      companionHubEvent({ kind: 'gate', name: g.name, x: g.x, y: g.y, z: g.z })
    }
    delete companionHubGates[key]
  })
}
let companionHubGateTicks = 0
companionHubOnTick('gates tick', event => {
  companionHubGateTicks++
  if (companionHubGateTicks % 2 != 1) return
  try { companionHubGateTick(event.server) } catch (err) { companionHubBodyErr('gates', err) }
})

// v0.31: chests at the base. Every chest inside (and a little around) a protected place is read when its chunks are
// loaded, with everything in it, so the hub can remember the base's storage (ore chest, junk chest ...).
let companionHubBaseChests = null
function companionHubSignText(be) {
  let lines = []
  ;[() => be.getFrontText(), () => be.getBackText()].forEach(get => {
    let t = companionHubTry(get)
    if (!t) return
    for (let i = 0; i < 4; i++) {
      let m = companionHubTry(() => String(t.getMessage(i, false).getString())) || ''
      m = m.replace(/§./g, '').trim()
      if (m) lines.push(m)
    }
  })
  if (!lines.length) { let m = companionHubTry(() => String(be.getText().getString())) || ''; if (m.trim()) lines.push(m.trim()) }
  return lines.join(' ').slice(0, 40)
}
let companionHubSignJobs = []
let companionHubFaceVec = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] }
function companionHubSignClean(t) {
  let out = ''
  String(t || '').split('').forEach(ch => { let code = ch.codePointAt(0); if (code >= 32 && "'".indexOf(ch) < 0 && '"{}§'.indexOf(ch) < 0 && code != 92) out += ch })
  return out.trim().slice(0, 15)
}
function companionHubSignSpot(level, box, door, facing) {
  let x0 = box[0], y0 = box[1], z0 = box[2], x1 = box[3], y1 = box[4], z1 = box[5]
  let d = door
  if (!d) {
    for (let x = x0; x <= x1 && !d; x++) for (let z = z0; z <= z1 && !d; z++) {
      if (x > x0 && x < x1 && z > z0 && z < z1) continue
      for (let y = y0; y <= y1 && !d; y++) {
        let b = companionHubTry(() => level.getBlock(x, y, z))
        if (!b || !/_door$/.test(String(b.id))) continue
        let half = companionHubTry(() => String(b.properties.get('half'))) || 'lower'
        d = [x, half == 'upper' ? y - 1 : y, z]
      }
    }
  }
  if (!d) return null
  let f = companionHubFaceVec[facing] ? facing : ''
  if (!f) {
    if (d[2] >= z1) f = 'south'; else if (d[2] <= z0) f = 'north'; else if (d[0] >= x1) f = 'east'; else if (d[0] <= x0) f = 'west'
  }
  let v = companionHubFaceVec[f]
  if (!v) return null
  let side = [v[1], v[0]]   // along the wall
  let tries = [[1, 1], [-1, 1], [1, 0], [-1, 0], [2, 1], [-2, 1]]
  for (let i = 0; i < tries.length; i++) {
    let ax = d[0] + side[0] * tries[i][0], az = d[2] + side[1] * tries[i][0], ay = d[1] + tries[i][1]
    let wall = companionHubTry(() => companionHubShort(String(level.getBlock(ax, ay, az).id))) || ''
    if (!wall || /_door$|glass|air|sign|torch/.test(wall) || companionHubFree(level, ax, ay, az) != 'solid') continue
    let sx = ax + v[0], sz = az + v[1]
    if (!companionHubCanPlace(level, sx, ay, sz)) continue
    return { x: sx, y: ay, z: sz, facing: f, door: d }
  }
  return null
}
let companionHubSignTexts = []
let companionHubSignTextAt = 0
function companionHubSignSetText(server, level, b, lines) {
  let clean = [0, 1, 2, 3].map(i => companionHubSignClean(lines[i] || ''))
  let be = companionHubTry(() => b.entity)
  if (be) [true, false].forEach(front => companionHubTry(() => {
    let t = front ? be.getFrontText() : be.getBackText()
    for (let i = 0; i < 4; i++) t = t.setMessage(i, Text.of(clean[i]))
    be.setText(t, front)
    be.setChanged()
    return true
  }))
  let msgs = clean.map(c => "'{" + '"text":"' + c + '"' + "}'")
  companionHubTry(() => server.runCommandSilent('execute in ' + String(level.dimension) + ' run data merge block ' + b.x + ' ' + b.y + ' ' + b.z + ' {front_text:{messages:[' + msgs.join(',') + ']},back_text:{messages:[' + msgs.join(',') + ']}}'))
  be = companionHubTry(() => level.getBlock(b.x, b.y, b.z).entity) || be
  companionHubTry(() => { let st = b.blockState; level.sendBlockUpdated(b.pos, st, st, 3); return true })
  return be ? String(companionHubSignText(be) || '') : ''
}
// v0.93.1: the signs that came out blank before get their house's name: op signFix {place, box, lines, dim};
// only signs on or right around the house that are still empty, nothing else is touched
function companionHubSignFix(server, op) {
  let level = companionHubLevelOf(server, String(op.dim || '')) || companionHubTry(() => companionHubOwner(server).level)
  let b = companionHubNums(op.box)
  if (!level || b.length != 6) { companionHubEvent({ kind: 'signFix', place: String(op.place || ''), ok: false, n: 0, why: 'not loaded' }); return }
  let lines = companionHubStrs(op.lines).slice(0, 4), n = 0
  for (let x = b[0] - 1; x <= b[3] + 1; x++) for (let z = b[2] - 1; z <= b[5] + 1; z++) for (let y = b[1]; y <= b[4] + 1; y++) {
    let bl = companionHubTry(() => level.getBlock(x, y, z))
    if (!bl || !/sign/.test(String(bl.id))) continue
    let be = companionHubTry(() => bl.entity)
    if (!be || String(companionHubSignText(be) || '').trim()) continue
    companionHubSignSetText(server, level, bl, lines)
    n++
  }
  companionHubEvent({ kind: 'signFix', place: String(op.place || ''), ok: true, n: n })
}
function companionHubSignTextTick(server) {
  if (!companionHubSignTexts.length || Date.now() - companionHubSignTextAt < 1000) return
  companionHubSignTextAt = Date.now()
  companionHubSignTexts = companionHubSignTexts.filter(j => {
    let level = companionHubLevelOf(server, j.dim)
    if (!level) return Date.now() < j.until
    let cells = [[0, 0, 0], [0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]
    let b = null
    cells.some(c => {
      let x = companionHubTry(() => level.getBlock(j.x + c[0], j.y + c[1], j.z + c[2]))
      if (x && /sign/.test(String(x.id)) && companionHubTry(() => x.entity)) { b = x; return true }
      return false
    })
    if (!b) {
      if (Date.now() < j.until) return true
      companionHubEvent({ kind: 'signText', name: j.name, ok: false, x: j.x, y: j.y, z: j.z, why: 'no sign appeared there in 2 minutes' })
      return false
    }
    let read = companionHubSignSetText(server, level, b, j.lines)
    let want = j.lines.map(l => companionHubSignClean(l)).filter(Boolean)
    let ok = want.every(w => read.indexOf(w) >= 0)
    j.tries = (j.tries || 0) + 1
    if (!ok && j.tries < 3) {
      // read back empty: the block's own data as a second way, then one more look a second later
      let msgs = [0, 1, 2, 3].map(i => "'{" + '"text":"' + companionHubSignClean(j.lines[i] || '') + '"' + "}'")
      companionHubTry(() => b.mergeEntityData(NBT.toTagCompound('{front_text:{messages:[' + msgs.join(',') + ']}}')))
      return true
    }
    companionHubEvent({ kind: 'signText', name: j.name, ok: ok, x: b.x, y: b.y, z: b.z, read: read.slice(0, 60), want: want, tries: j.tries })
    return false
  })
}
companionHubOnTick('sign text', event => companionHubSignTextTick(event.server))
function companionHubSignWrite(server, level, spot, wood, lines) {
  let id = 'minecraft:' + wood + '_wall_sign'
  let ok = companionHubTry(() => { level.getBlock(spot.x, spot.y, spot.z).set(id, { facing: spot.facing }); return true }) === true
  if (!ok) ok = companionHubTry(() => { level.getBlock(spot.x, spot.y, spot.z).set('minecraft:oak_wall_sign', { facing: spot.facing }); return true }) === true
  if (!ok) return false
  let clean = [0, 1, 2, 3].map(i => companionHubSignClean(lines[i] || ''))
  let b = companionHubTry(() => level.getBlock(spot.x, spot.y, spot.z))
  let be = b ? companionHubTry(() => b.entity) : null
  if (be) [true, false].forEach(front => companionHubTry(() => {
    let t = front ? be.getFrontText() : be.getBackText()
    for (let i = 0; i < 4; i++) t = t.setMessage(i, Text.of(clean[i]))
    be.setText(t, front)
    be.setChanged()
    return true
  }))
  let msgs = clean.map(c => "'{" + '"text":"' + c + '"' + "}'")
  companionHubTry(() => server.runCommandSilent('execute in ' + String(level.dimension) + ' run data merge block ' + spot.x + ' ' + spot.y + ' ' + spot.z + ' {front_text:{messages:[' + msgs.join(',') + ']},back_text:{messages:[' + msgs.join(',') + ']}}'))
  if (be && b) companionHubTry(() => { let st = b.blockState; level.sendBlockUpdated(b.pos, st, st, 3); return true })
  return true
}
function companionHubSignStart(server, op) {
  let boxL = companionHubNums(op.box)
  let box = boxL.length == 6 && boxL.every(v => !isNaN(v)) ? boxL : null
  if (!box) return
  let job = { id: Number(op.id), name: String(op.name || ''), box: box, door: companionHubNums(op.door).length == 3 ? companionHubNums(op.door) : null, facing: String(op.facing || ''), item: String(op.item || ''), lines: companionHubStrs(op.lines).slice(0, 4), move: op.move === true, place: String(op.place || ''), dim: String(op.dim || ''), until: Date.now() + 60000, walking: false }
  companionHubSignJobs = companionHubSignJobs.filter(j => !(j.name && j.name.toLowerCase() == job.name.toLowerCase()))
  companionHubSignJobs.push(job)
}
function companionHubSignTick(server) {
  if (!companionHubSignJobs.length) return
  companionHubSignJobs = companionHubSignJobs.filter(job => {
    let end = (ok, reason, spot, extra) => {
      let e = job.name ? companionHubByName(server, job.name) : null
      if (e && job.walking) companionHubTry(() => e.controller.cancelUserTask())
      let ev = { kind: 'houseSign', op: job.id, name: job.name, place: job.place, ok: ok, move: job.move, reason: reason || '' }
      if (spot) { ev.x = spot.x; ev.y = spot.y; ev.z = spot.z; ev.facing = spot.facing }
      if (extra) Object.keys(extra).forEach(k => { ev[k] = extra[k] })
      companionHubEvent(ev)
      return false
    }
    if (job.move) {
      let level = companionHubLevelOf(server, job.dim) || companionHubTry(() => companionHubOwner(server).level)
      if (!level) return true
      let b = job.box, found = []
      for (let x = b[0] + 1; x < b[3]; x++) for (let z = b[2] + 1; z < b[5]; z++) for (let y = b[1]; y <= b[4]; y++) {
        let bl = companionHubTry(() => level.getBlock(x, y, z))
        let id = bl ? companionHubShort(String(bl.id)) : ''
        if (/_sign$/.test(id) && !/_wall_sign$|_hanging_sign$/.test(id)) found.push([x, y, z, id, bl])
      }
      if (!found.length) return end(false, 'no sign inside', null, { moved: 0 })
      let f = found[0]
      let text = companionHubTry(() => f[4].entity)
      let lines = []
      if (text) {
        let t = companionHubTry(() => text.getFrontText())
        for (let i = 0; i < 4; i++) lines.push(t ? (companionHubTry(() => String(t.getMessage(i, false).getString())) || '') : '')
      }
      let spot = companionHubSignSpot(level, job.box, job.door, job.facing)
      if (!spot) return end(false, 'no wall beside the door', null, { moved: 0 })
      companionHubTry(() => f[4].set('minecraft:air'))
      let wood = f[3].replace(/_sign$/, '')
      if (!companionHubSignWrite(server, level, spot, wood, lines)) return end(false, 'could not put it there', spot, { moved: 0 })
      return end(true, '', spot, { moved: 1, from: [f[0], f[1], f[2]], text: lines.join(' ').trim() })
    }
    let e = companionHubByName(server, job.name)
    if (!e) return end(false, 'companion not found')
    let level = e.level
    let spot = job.spot || (job.spot = companionHubSignSpot(level, job.box, job.door, job.facing))
    if (!spot) return end(false, 'no free wall beside the door')
    let counts = companionHubCounts(e)
    let item = job.item && counts[job.item] > 0 && /_sign$/.test(job.item) && !/hanging/.test(job.item) ? job.item : ''
    if (!item) Object.keys(counts).forEach(id => { if (!item && counts[id] > 0 && /_sign$/.test(id) && !/hanging/.test(id)) item = id })
    if (!item) return end(false, 'no sign in its pockets')
    let dx = e.x - (spot.x + 0.5), dz = e.z - (spot.z + 0.5)
    let far = Math.sqrt(dx * dx + dz * dz) > 5
    if (far && Date.now() < job.until) {
      if (!job.walking && companionHubGoXZ) { job.walking = true; companionHubTry(() => e.controller.runUserTask(new companionHubGoXZ(spot.x, spot.z))) }
      return true
    }
    if (!companionHubTake(e, item, 1).length) return end(false, 'no sign in its pockets')
    if (!companionHubSignWrite(server, level, spot, item.replace(/_sign$/, ''), job.lines)) { companionHubTry(() => companionHubPut(e, [Item.of('minecraft:' + item, 1)])); return end(false, 'could not put it there', spot) }
    companionHubTell(server, '§7[허브] ' + job.name + ': 표지판 → 문 옆 벽 (' + spot.x + ', ' + spot.y + ', ' + spot.z + ')§r')
    return end(true, '', spot, { text: job.lines.join(' ').trim() })
  })
}
// v0.58.0: also a wall sign on the block right above the chest (the usual place in a wall of chests), a hanging sign
// above it, and the sign of the other half of a double chest. A wall sign belongs to the block it hangs on (its
// facing points away from it): a sign hanging on the neighbouring chest is not this chest's.
function companionHubChestSign(level, x, y, z, half) {
  let isBox = id => /(chest|barrel)$/.test(String(id || ''))
  let upBox = isBox(companionHubTry(() => String(level.getBlock(x, y + 1, z).id)))
  let spots = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1]]
  for (let i = 0; i < spots.length; i++) {
    let s0 = spots[i]
    if (s0[1] == 1 && upBox) break
    let b = companionHubTry(() => level.getBlock(x + s0[0], y + s0[1], z + s0[2]))
    if (!b || !/sign/.test(String(b.id))) continue
    let wall = /wall/.test(String(b.id))
    let f = wall ? companionHubTry(() => String(b.properties.get('facing'))) : null
    let v = f ? companionHubFaceVec[f] : null
    if (s0[1] == 1 && (s0[0] || s0[2]) && (!wall || (v && (v[0] != s0[0] || v[1] != s0[2])))) continue
    if (s0[1] == 0 && wall && v && (v[0] != s0[0] || v[1] != s0[2])) continue
    let be = companionHubTry(() => b.entity)
    let t = be ? companionHubSignText(be) : ''
    if (t) return t
  }
  if (half) return ''
  let mate = companionHubTry(() => companionHubChestMate(level,x,y,z))
  return mate ? companionHubChestSign(level,mate[0],mate[1],mate[2],true) : ''
}
// v0.58.0: chest names (signs) as groups of items. The hub writes kubejs/companion_hub_labels.json: rules
// [key, words regex, item-id regex, tags "a|b", rank, "edible"], "stop" (words that name nothing: 상자, 창고 …) and
// "strip" (endings: 류, 들 …). A sign word that no rule knows matches the items whose name in the game (or id) has it
// ("당근" -> every item with 당근 in its name). Lower rank = more specific: the most specific sign gets the item.
let companionHubLabelCache = { at: 0, rules: [], stop: null, strip: null, tagIds: {}, names: {} }
function companionHubArr(l) {
  let a = []
  if (l === null || l === undefined) return a
  let n = companionHubTry(() => Number(l.length !== undefined ? l.length : l.size())) || 0
  for (let i = 0; i < n; i++) { let v = companionHubTry(() => l[i] !== undefined ? l[i] : l.get(i)); if (v !== null && v !== undefined) a.push(v) }
  return a
}
function companionHubLabelRules() {
  let L = companionHubLabelCache, now = Date.now()
  if (now - L.at < 30000) return L
  L.at = now
  let f = companionHubTry(() => JsonIO.read('kubejs/companion_hub_labels.json'))
  if (!f) return L
  let rows = companionHubArr(companionHubTry(() => f.rules)).map(r => companionHubStrs(r))
  L.rules = rows.filter(r => r.length >= 5).map(r => ({ key: r[0], words: companionHubTry(() => new RegExp(r[1], 'i')), items: r[2] ? companionHubTry(() => new RegExp(r[2])) : null, tags: r[3] ? r[3].split('|') : [], rank: Number(r[4]) || 5, edible: r[5] == 'edible' })).filter(r => r.words)
  L.stop = companionHubTry(() => f.stop ? new RegExp(String(f.stop), 'i') : null)
  L.strip = companionHubTry(() => f.strip ? new RegExp(String(f.strip)) : null)
  return L
}
function companionHubLabelOf(text) {
  let t = String(text || '').replace(/§./g, '').trim()
  if (!t) return null
  let L = companionHubLabelRules()
  let ms = [], keep = false, misc = false
  t.toLowerCase().split(/[\\s,.·•\\/\\\\|&+()\\[\\]{}<>:;~!?'"*#=_-]+/).forEach(w0 => {
    if (!w0) return
    let w = w0
    if (L.strip) { let s1 = w.replace(L.strip, ''); if (s1) w = s1 }
    if (L.stop && (L.stop.test(w) || L.stop.test(w0))) return
    let hit = false
    L.rules.forEach(r => {
      if (!(r.words.test(w) || r.words.test(w0))) return
      hit = true
      if (r.key == 'keep') keep = true
      else if (r.key == 'misc') misc = true
      else if (ms.indexOf(r) < 0) ms.push(r)
    })
    if (!hit && (/[가-힣]/.test(w) || w.length >= 3)) ms.push({ name: w, rank: 1 })
  })
  let key = t.replace(/\\s+/g, ' ').slice(0, 24)
  if (keep) return { key: key, keep: true }
  if (!ms.length && !misc) return null
  return { key: key, ms: ms, misc: misc, nameOnly: ms.length > 0 && ms.every(m => m.name) }
}
function companionHubTagHas(tag, id) {
  let L = companionHubLabelCache
  if (!L.tagIds[tag]) {
    let set = {}
    companionHubTry(() => { let it = Ingredient.of('#' + tag).getItemIds().iterator(); while (it.hasNext()) set[String(it.next())] = 1 })
    L.tagIds[tag] = set
  }
  return Boolean(L.tagIds[tag][id.indexOf(':') < 0 ? 'minecraft:' + id : id])
}
function companionHubLabelNameOf(id, st) {
  let L = companionHubLabelCache
  let v = L.names[id]
  if (v !== undefined) return v
  v = ((st ? companionHubStackName(st) : '') + ' ' + id).toLowerCase()
  if (st) L.names[id] = v
  return v
}
// how well an item fits a chest's name: 0 = not at all, else the rank (1 = by its very name)
function companionHubLabelHit(lab, id, st) {
  if (!lab || !lab.ms) return 0
  let best = 0
  lab.ms.forEach(m => {
    let r = 0
    if (m.name) { if (companionHubLabelNameOf(id, st).indexOf(m.name) >= 0) r = m.rank }
    else if ((m.items && m.items.test(id)) || (m.edible && st && companionHubTry(() => st.getItem().isEdible()) === true) || m.tags.some(tg => companionHubTagHas(tg, id))) r = m.rank
    if (r > 0 && (!best || r < best)) best = r
  })
  return best
}
// the name of one chest (its sign) as a group, remembered for the job
function companionHubChestLab(level, c, j) {
  if (!c) return null
  j.labAt = j.labAt || {}
  let k = c.x + ',' + c.y + ',' + c.z
  if (j.labAt[k] !== undefined) return j.labAt[k]
  let labels=companionHubCfg.chestLabels || {}
  let dim=String(level.dimension)
  let label=labels[dim+'|'+k]
  if (!label) {
    let mate=companionHubTry(()=>companionHubChestMate(level,c.x,c.y,c.z))
    if (mate) label=labels[dim+'|'+mate.join(',')]
  }
  let physical=companionHubLabelOf(companionHubChestSign(level,c.x,c.y,c.z))
  let lab=physical && physical.keep?physical:companionHubLabelOf(label) || physical
  if (lab && lab.nameOnly && companionHubLabelKeeps(lab, c.be)) lab = { key: lab.key, keep: true }
  j.labAt[k] = lab
  return lab
}
// a name the hub cannot place ("스티브 꺼", "포션 연구") on a chest whose things do not fit it: left as it is
function companionHubLabelKeeps(lab, be) {
  let n = companionHubTry(() => Number(be.getContainerSize())) || 0, any = false
  for (let i = 0; i < n; i++) {
    let st = companionHubTry(() => be.getItem(i))
    if (!st || st.isEmpty()) continue
    any = true
    if (companionHubLabelHit(lab, companionHubShort(st.id), st) > 0) return false
  }
  return any
}
function companionHubBaseScan(server) {
  let ps = server.getPlayerList().getPlayers()
  if (ps.size() == 0) return
  let p = ps.get(0)
  let level = p.level, dim = companionHubDim(p)
  let out = [], zones = [], seen = {}, atBase = false
  // v0.58.0 (12-11: the storage room 20 blocks from the base marker was never read - its signs unknown): 16 around a
  // protected place, and the 12 around the player while they are at the base
  let list = []
  ;(companionHubCfg.protect || []).forEach((zn, zi) => {
    if (zn.dim && zn.dim != dim) return
    if (Math.abs(p.x - zn.x) > 160 || Math.abs(p.z - zn.z) > 160) return
    if (Math.abs(p.x - zn.x) < 64 && Math.abs(p.z - zn.z) < 64) atBase = true
    list.push({ x: zn.x, y: zn.y, z: zn.z, r: Number(zn.r || 10), sr: Number(zn.r || 10) + 16, zi: zi })
  })
  if (atBase) list.push({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z), r: 10, sr: 12, zi: -1 })
  list.forEach(zn => {
    let zi = zn.zi
    zones.push({ x: zn.x, y: zn.y, z: zn.z, r: zn.r, sr: zn.sr, dim: dim })   // v0.36.4: what was really looked at
    companionHubChests(level, zn.x + 0.5, zn.y + 0.5, zn.z + 0.5, zn.sr).slice(0, 48).forEach(c => {
      let pk = c.x + ',' + c.y + ',' + c.z
      if (seen[pk]) return
      seen[pk] = 1
      let info = companionHubChestCounts(c.be)
      let mate=companionHubTry(()=>companionHubChestMate(level,c.x,c.y,c.z))
      out.push({ x: c.x, y: c.y, z: c.z, dim: dim, mate:mate?mate.join(','):'', items: info.items, free: info.free, size: companionHubTry(() => Number(c.be.getContainerSize())) || 0, id: companionHubTry(() => companionHubShort(level.getBlock(c.x, c.y, c.z).id)) || 'chest', zone: zi , sign: companionHubChestSign(level, c.x, c.y, c.z) })
    })
  })
  companionHubBaseChests = { at: Date.now(), chests: out, zones: zones, dim: dim }
}
let companionHubBaseTicks = 0
companionHubOnTick('base chests tick', event => {
  companionHubBaseTicks++
  if (companionHubBaseTicks % 600 != 77 || companionHubCfg.baseChests === false) return
  if (companionHubDim(companionHubOwner(event.server)) == companionHubCavern) return
  try { companionHubBaseScan(event.server) } catch (err) { companionHubBodyErr('base chests', err) }
})

// v0.59.1: Sunlit's shipping bin sells only what is in its price table (global.trades: full id -> { value, multiplier });
// the rest is refused. A pack without the table: null (nothing told).
let companionHubPriceMemo = {}
function companionHubPrice(id) {
  let full = String(id).indexOf(':') < 0 ? 'minecraft:' + id : String(id)
  if (companionHubPriceMemo[full] !== undefined) return companionHubPriceMemo[full]
  let v = companionHubTry(() => { let t = global.trades.get(full); return t ? Number(t.value) : 0 })
  return (companionHubPriceMemo[full] = v > 0 ? Math.round(v) : 0)
}
function companionHubSellOf(lists) {
  if (companionHubTry(() => Boolean(global.trades && global.trades.size > 0)) !== true) return null
  let o = {}
  lists.forEach(items => Object.keys(items || {}).forEach(k => { if (o[k] === undefined) o[k] = companionHubPrice(k) }))
  return o
}
let companionHubQuestState = null, companionHubQuestSeen = null, companionHubQuestCls = null, companionHubQuestTeam = null, companionHubQuestTitles = {}, companionHubQuestTry = 0, companionHubQuestKinds = {}, companionHubQuestProg = {}
// v0.59.1: the fish that bite this season (Sunlit's tables global.<season>Ocean / River / Fresh), id -> where / when
let companionHubFishMemo = { season: null, list: [] }
function companionHubFishNow(season) {
  if (!season) return []
  if (companionHubFishMemo.season == season) return companionHubFishMemo.list
  let by = {}
  ;['Ocean', 'River', 'Fresh'].forEach(w => {
    let tbl = companionHubTry(() => global[season + w])
    companionHubArr(tbl).forEach(e => {
      let id = companionHubTry(() => companionHubShort(String(e.fish)))
      if (!id) return
      let o = by[id] || (by[id] = { id: id, at: [], night: true, rain: true, day: true })
      if (o.at.indexOf(w.toLowerCase()) < 0) o.at.push(w.toLowerCase())
      let n = companionHubTry(() => Boolean(e.night)) === true, r = companionHubTry(() => Boolean(e.requiresRain)) === true
      if (!n) o.night = false
      if (n) o.day = false
      if (!r) o.rain = false
    })
  })
  let list = Object.keys(by).map(k => { let o = by[k]; return { id: o.id, at: o.at.join('/'), when: o.night ? 'night' : '', rain: o.rain } })
  companionHubFishMemo = { season: season, list: list }
  return list
}
function companionHubIter(x) {
  let a = []
  if (x === null || x === undefined) return a
  let it = companionHubTry(() => x.iterator())
  if (it) { while (companionHubTry(() => it.hasNext()) === true) { let v = companionHubTry(() => it.next()); if (v !== null && v !== undefined) a.push(v) } return a }
  return companionHubArr(x)
}
function companionHubQText(c) { return (companionHubTry(() => String(c.getString())) || '').replace(/§./g, '').replace(/\\s+/g, ' ').trim() }
// a quest id as FTB keeps it (signed long) from its code string (16 hex digits) - JS numbers would lose digits
function companionHubHexDec(hex) {
  hex = String(hex || '').toUpperCase()
  let dig = [0]
  for (let i = 0; i < hex.length; i++) {
    let carry = parseInt(hex.charAt(i), 16)
    if (isNaN(carry)) return ''
    for (let k = 0; k < dig.length; k++) { let x = dig[k] * 16 + carry; dig[k] = x % 10; carry = Math.floor(x / 10) }
    while (carry) { dig.push(carry % 10); carry = Math.floor(carry / 10) }
  }
  if (!(hex.length == 16 && parseInt(hex.charAt(0), 16) >= 8)) return dig.slice().reverse().join('')
  let two = '18446744073709551616'.split('').reverse().map(Number), out = [], b = 0
  for (let k = 0; k < two.length; k++) { let x = two[k] - (dig[k] || 0) - b; b = x < 0 ? 1 : 0; out.push(x < 0 ? x + 10 : x) }
  while (out.length > 1 && out[out.length - 1] == 0) out.pop()
  return '-' + out.reverse().join('')
}
function companionHubQuestRewards(q) {
  return companionHubIter(companionHubTry(() => q.getRewards())).slice(0, 6).map(r => {
    let o = { t: companionHubQText(companionHubTry(() => r.getTitle())).slice(0, 60) }
    let it = companionHubTry(() => r.getItem())
    if (it && companionHubTry(() => it.isEmpty()) === false) { o.item = companionHubShort(String(it.id)); o.n = companionHubTry(() => Number(r.getCount())) || companionHubTry(() => Number(it.count)) || 1 }
    let ty = companionHubTry(() => String(r.getType().getTypeId()))
    if (ty) o.type = ty.replace(/^ftbquests:/, '')
    return o
  })
}
let companionHubQuestJob = null
function companionHubQuestScan(server) {
  if (companionHubCfg.quests === false) { companionHubQuestState = null; return }
  if (companionHubQuestCls === null || (companionHubQuestCls === false && Date.now() - companionHubQuestTry > 300000)) {
    companionHubQuestTry = Date.now()   // a pack without FTB Quests: asked again every 5 minutes, nothing else
    companionHubQuestCls = companionHubTry(() => Java.loadClass('dev.ftb.mods.ftbquests.quest.ServerQuestFile')) || false
    companionHubQuestTeam = companionHubTry(() => Java.loadClass('dev.ftb.mods.ftbquests.quest.TeamData')) || false
  }
  if (!companionHubQuestCls) return
  let file = companionHubTry(() => companionHubQuestCls.INSTANCE)
  let p = companionHubOwner(server)
  if (!file || !p) return
  let data = (companionHubQuestTeam && companionHubTry(() => companionHubQuestTeam.get(p))) || companionHubTry(() => file.getOrCreateTeamData(p))
  if (!data) return
  let uuid = companionHubTry(() => p.getUUID())
  let pinned = {}
  ;((companionHubTry(() => String(data.getPinnedQuestIds(p))) || '').match(/-?\\d+/g) || []).forEach(x => { pinned[x] = 1 })
  let doneQ = {}, doneT = {}, open = [], total = 0, nDone = 0, unclaimed = [], events = [], colls = []
  let seen = companionHubQuestSeen, now = Date.now()
  let chapters=companionHubIter(companionHubTry(()=>file.getAllChapters()))
  let index=0, chapterStep=null
  function beginChapter(ch,ci) {
    let ctitle = companionHubQText(companionHubTry(() => ch.getTitle())).slice(0, 40)
    let quests = companionHubIter(companionHubTry(() => ch.getQuests()))
    let ccode = companionHubTry(() => String(ch.getCodeString())) || String(ci)
    let kind = companionHubQuestKinds[ccode]
    let single=0, classify=0, pos=0, coll=null
    function visit(q,qi) {
      total++
      let code = companionHubTry(() => String(q.getCodeString())) || ''
      if (!code) return
      if (coll) {
        coll.total++
        let cdone = companionHubTry(() => Boolean(data.isCompleted(q))) === true
        if (cdone) {
          coll.done++; nDone++; doneQ[code] = 1
          if (seen && !seen.q[code]) events.push({ kind: 'quest', state: 'done', qid: code, coll: true, title: companionHubQText(companionHubTry(() => q.getTitle())).slice(0, 60), chapter: ctitle, rewards: companionHubQuestRewards(q) })
          return
        }
        let t0 = companionHubIter(companionHubTry(() => q.getTasksAsList()))[0]
        let st1 = t0 ? companionHubTry(() => t0.getItemStack()) : null
        if (st1 && companionHubTry(() => st1.isEmpty()) === false && coll.missing.length < 200) coll.missing.push(companionHubShort(String(st1.id)))
        return
      }
      let title = companionHubQuestTitles[code]
      if (title === undefined) title = companionHubQuestTitles[code] = companionHubQText(companionHubTry(() => q.getTitle())).slice(0, 70)
      if (companionHubTry(() => Boolean(data.isCompleted(q))) === true) {
        nDone++
        doneQ[code] = 1
        let un = uuid && companionHubTry(() => Boolean(data.hasUnclaimedRewards(uuid, q))) === true
        if (un && unclaimed.length < 8) unclaimed.push(title)
        if (seen && !seen.q[code]) events.push({ kind: 'quest', state: 'done', qid: code, title: title, chapter: ctitle, rewards: companionHubQuestRewards(q), unclaimed: Boolean(un) })
        return
      }
      if (companionHubTry(() => Boolean(data.canStartTasks(q))) !== true) return
      if (companionHubTry(() => Boolean(q.isVisible(data))) === false) return
      let tasks = [], started = false, left = 0, realLeft = 0
      companionHubIter(companionHubTry(() => q.getTasksAsList())).forEach(t => {
        let tcode = companionHubTry(() => String(t.getCodeString())) || ''
        let tdone = companionHubTry(() => Boolean(data.isCompleted(t))) === true
        let max = companionHubTry(() => Number(t.getMaxProgress())) || 1
        let have = companionHubTry(() => Number(data.getProgress(t))) || 0
        if (tdone || have > 0) started = true
        if (!tdone) left++
        let tty = companionHubTry(() => String(t.getType().getTypeId())) || ''
        if (!tdone && !/(^|:)checkmark$/.test(tty)) realLeft++
        let ttitle = companionHubQText(companionHubTry(() => t.getTitle())).slice(0, 60)
        if (tdone && tcode) { doneT[tcode] = 1; if (seen && !seen.t[tcode] && seen.q[code] === undefined) events.push({ kind: 'quest', state: 'task', qid: code, title: title, chapter: ctitle, task: ttitle }) }
        if (tasks.length >= 6) return
        let o = { t: ttitle, n: max, have: Math.min(have, max), done: tdone }
        let ty = companionHubTry(() => String(t.getType().getTypeId()))
        if (ty) o.type = ty.replace(/^ftbquests:/, '')
        let st = companionHubTry(() => t.getItemStack())
        if (st && companionHubTry(() => st.isEmpty()) === false) o.item = companionHubShort(String(st.id))
        if (companionHubTry(() => Boolean(t.consumesResources())) === true) o.use = true
        tasks.push(o)
      })
      let desc = companionHubIter(companionHubTry(() => q.getDescription())).map(c => companionHubQText(c)).filter(x => x).join(' ').slice(0, 140)
      let pin = Boolean(pinned[companionHubHexDec(code)])
      // when its progress last moved (this game): what the player is working on now
      let sum = tasks.reduce((a, t) => a + t.have + (t.done ? 1000 : 0), 0)
      let pv = companionHubQuestProg[code]
      if (pv && pv.sum != sum) pv.at = now
      if (!pv) companionHubQuestProg[code] = pv = { sum: sum, at: 0 }
      pv.sum = sum
      let recent = pv.at > 0 && now - pv.at < 30 * 60000
      let info = left > 0 && realLeft == 0
      open.push({ id: code, title: title, chapter: ctitle, pin: pin, started: started, recent: recent, info: info, left: left, tasks: tasks, rewards: companionHubQuestRewards(q), desc: desc, o: ci * 10000 + qi })
    }
    return () => {
      if (kind === undefined) {
        if (quests.length>=15 && classify<quests.length) {
          let q=quests[classify++]
          let ts=companionHubIter(companionHubTry(()=>q.getTasksAsList()))
          let st0=ts.length==1 ? companionHubTry(()=>ts[0].getItemStack()) : null
          if (st0 && companionHubTry(()=>st0.isEmpty())===false && (companionHubTry(()=>Number(ts[0].getMaxProgress())) || 1)<=4 && companionHubTry(()=>Boolean(q.hasDependencies()))!==true) single++
          return false
        }
        kind=companionHubQuestKinds[ccode]=quests.length>=15 && single>=quests.length*0.7 ? 'coll' : 'story'
      }
      if (kind=='coll' && !coll) {
        coll={title:ctitle,done:0,total:0,missing:[]}
        colls.push(coll)
      }
      if (pos<quests.length) { visit(quests[pos],pos); pos++ }
      return pos>=quests.length
    }
  }
  function finish() {
    // tasks of a quest that got done in this same scan are told with the quest
    events = events.filter(ev => ev.state != 'task' || !events.some(d => d.state == 'done' && d.qid == ev.qid))
    open.sort((a, b) => (b.pin ? 1 : 0) - (a.pin ? 1 : 0) || (b.recent ? 1 : 0) - (a.recent ? 1 : 0) || (a.info ? 1 : 0) - (b.info ? 1 : 0) || (b.started ? 1 : 0) - (a.started ? 1 : 0) || a.o - b.o)
    let newOpen = seen ? open.filter(q => !seen.open[q.id]).map(q => q.title).slice(0, 4) : []
    events.forEach(ev => { if (ev.state == 'done') ev.next = newOpen; companionHubEvent(ev) })
    let openIds = {}
    open.forEach(q => { openIds[q.id] = 1 })
    companionHubQuestSeen = { q: doneQ, t: doneT, open: openIds }
    let season = companionHubSeason(p.level)
    companionHubQuestState = { at: Date.now(), total: total, done: nDone, nOpen: open.length, open: open.slice(0, 24).map(q => { delete q.o; return q }), unclaimed: unclaimed, coll: colls, season: season, fishNow: companionHubFishNow(season) }
  }
  // Publish and emit changes only after a complete pass. Never mix players or a reloaded book.
  return () => {
    let owner=companionHubOwner(server), book=companionHubQuestCls.INSTANCE
    if ((owner!=p && !companionHubTry(()=>p.equals(owner))) || (book!=file && !companionHubTry(()=>file.equals(book)))) return true
    let until=Date.now()+3
    for (let n=0;n<16 && index<chapters.length;n++) {
      if (!chapterStep) chapterStep=beginChapter(chapters[index],index)
      if (chapterStep()) { chapterStep=null; index++ }
      if (Date.now()>=until) break
    }
    if (index<chapters.length) return false
    finish()
    return true
  }
}
companionHubOnTick('quests tick', event => {
  if (companionHubCfg.quests===false) { companionHubQuestJob=null; companionHubQuestState=null; return }
  try {
    if (!companionHubQuestJob) {
      if (companionHubTicks%100!=37 || (companionHubCaveSample && (companionHubTicks<200 || companionHubTicks%400!=37))) return
      companionHubQuestJob=companionHubQuestScan(event.server)
    }
    if (companionHubQuestJob && companionHubQuestJob()) companionHubQuestJob=null
  } catch (err) { companionHubQuestJob=null; companionHubBodyErr('quests',err) }
})

let companionHubChops = []
let companionHubChopRing = null
let companionHubLogRe = /_(log|stem|wood|hyphae)$/
let companionHubTreeGround = /^(grass_block|dirt|coarse_dirt|rooted_dirt|podzol|mycelium|mud|moss_block|farmland|sand|red_sand|snow_block|crimson_nylium|warped_nylium|netherrack|soul_soil|clay|gravel)$/
function companionHubFullId(id) { id = String(id); return id.indexOf(':') >= 0 ? id : 'minecraft:' + id }
function companionHubTreeLogsAt(level, bx, by, bz, dim) {
  let seen = {}, out = [], q = [[bx, by, bz]]
  while (q.length && out.length < 160) {
    let c = q.shift(), k = c[0] + ',' + c[1] + ',' + c[2]
    if (seen[k]) continue
    seen[k] = 1
    if (Math.abs(c[0] - bx) > 8 || Math.abs(c[2] - bz) > 8 || c[1] < by || c[1] > by + 40) continue
    let id = companionHubTry(() => companionHubShort(String(level.getBlock(c[0], c[1], c[2]).id))) || ''
    if (!companionHubLogRe.test(id) || /^stripped_/.test(id)) continue
    if (companionHubBuilt(dim, c[0], c[1], c[2])) continue
    out.push([c[0], c[1], c[2], id])
    for (let dx = -1; dx <= 1; dx++) for (let dy = 0; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) if (dx || dy || dz) q.push([c[0] + dx, c[1] + dy, c[2] + dz])
  }
  return out
}
function companionHubFindTree(e, j) {
  let level = e.level, dim = companionHubDim(e)
  let ex = Math.floor(e.x), ey = Math.floor(e.y), ez = Math.floor(e.z)
  if (!companionHubChopRing) {
    // columns within 20 blocks, nearest first (the first tree found is the nearest)
    companionHubChopRing = []
    for (let dx = -20; dx <= 20; dx++) for (let dz = -20; dz <= 20; dz++) if (dx * dx + dz * dz <= 400) companionHubChopRing.push([dx, dz, dx * dx + dz * dz])
    companionHubChopRing.sort((a, b) => a[2] - b[2])
  }
  let scan=j.scan
  if (!scan || scan.dim!=dim || Math.hypot(ex-scan.x,ey-scan.y,ez-scan.z)>4)
    scan=j.scan={x:ex,y:ey,z:ez,dim:dim,index:0}
  let end=Math.min(scan.index+160,companionHubChopRing.length)
  for (let r = scan.index; r < end; r++) {
    let dx = companionHubChopRing[r][0], dz = companionHubChopRing[r][1]
    if (companionHubTry(()=>level.hasChunk((scan.x+dx)>>4,(scan.z+dz)>>4))===false) continue
    for (let dy = -3; dy <= 4; dy++) {
      let x = scan.x + dx, y = scan.y + dy, z = scan.z + dz
      let id = companionHubTry(() => companionHubShort(String(level.getBlock(x, y, z).id))) || ''
      if (!companionHubLogRe.test(id) || /^stripped_/.test(id) || (j.re && !j.re.test(id))) continue
      // down to the bottom log of this trunk
      let by = y
      while (by > y - 12 && companionHubLogRe.test(companionHubTry(() => companionHubShort(String(level.getBlock(x, by - 1, z).id))) || '')) by--
      let under = companionHubTry(() => companionHubShort(String(level.getBlock(x, by - 1, z).id))) || ''
      if (!companionHubTreeGround.test(under)) break
      let key = x + ',' + by + ',' + z
      if (companionHubChops.some(other => other !== j && other.state != 'find' && other.tree && other.tree[0]==x && other.tree[1]==by && other.tree[2]==z)) break
      if (j.skip[key] || companionHubBuilt(dim, x, by, z) || (companionHubProtected(dim, x, by, z) && !j.force)) break
      if (!companionHubTreeLog(level, x, by + 1, z, id, null) && !companionHubTreeLog(level, x, by + 3, z, id, null)) break
      j.scan=null
      return [x, by, z, id]
    }
  }
  scan.index=end
  if (end<companionHubChopRing.length) return false
  j.scan=null
  return null
}
function companionHubChopStart(server, op) {
  let e = companionHubByName(server, op.name)
  if (!e) { companionHubEvent({ kind: 'chop', state: 'failed', name: String(op.name), reason: 'not found', op: Number(op.id) }); return }
  let name = companionHubName(e)
  companionHubChops = companionHubChops.filter(j => j.name.toLowerCase() != name.toLowerCase())
  let re = op.want ? companionHubTry(() => new RegExp(String(op.want))) : null
  companionHubChops.push({ id: Number(op.id), name: name, re: re, n: Math.max(1, Math.min(256, Number(op.n) || 16)), force: op.force === true, state: 'find', got: {}, logs: 0, trees: 0, skip: {}, tree: null, walking: false, walkFrom: 0, chopUntil: 0, started: Date.now() })
}
function companionHubChopEnd(server, j, reason) {
  let e = companionHubByName(server, j.name)
  if (e && j.walking) companionHubTry(() => e.controller.cancelUserTask())
  if (j.along) {
    // a tree felled on the way: reported like a block taken on the way, then back to following
    if (e) companionHubFollowAgain(e, j.along)
    let a = companionHubAlong[j.name.toLowerCase()]
    if (a) a.at = Date.now()
    let first = Object.keys(j.got)[0] || 'log'
    companionHubEvent({ kind: 'along', name: j.name, state: j.logs > 0 ? 'done' : 'stopped', block: first, got: j.got, tree: true, reason: reason || '' })
    return false
  }
  companionHubEvent({ kind: 'chop', state: j.logs > 0 ? 'done' : 'failed', name: j.name, got: j.got, logs: j.logs, trees: j.trees, reason: reason || '', op: j.id })
  if (j.logs > 0) companionHubTell(server, '§7[허브] ' + j.name + ': 나무 ' + j.trees + '그루 베기 → ' + companionHubList2(j.got) + '§r')
  return false
}
let companionHubFallTree = undefined
function companionHubFallingTrees() {
  if (companionHubFallTree === undefined) companionHubFallTree = companionHubTry(() => ({ ent: Java.loadClass('me.pandamods.fallingtrees.entity.TreeEntity'), reg: Java.loadClass('me.pandamods.fallingtrees.registry.EntityRegistry'), trees: Java.loadClass('me.pandamods.fallingtrees.registry.TreeRegistry'), list: Java.loadClass('java.util.ArrayList') })) || null
  return companionHubFallTree
}
// the leaves hanging on these logs (not player-placed: persistent=false), for the falling tree
function companionHubTreeLeaves(level, logs) {
  let seen = {}, out = [], q = []
  logs.forEach(c => { seen[c[0] + ',' + c[1] + ',' + c[2]] = 1; q.push([c[0], c[1], c[2], 0]) })
  while (q.length && out.length < 260) {
    let c = q.shift()
    ;[[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].forEach(d => {
      let x = c[0] + d[0], y = c[1] + d[1], z = c[2] + d[2], k = x + ',' + y + ',' + z
      if (seen[k] || c[3] >= 4) return
      seen[k] = 1
      let blk = companionHubTry(() => level.getBlock(x, y, z))
      let id = blk ? companionHubShort(String(blk.id)) : ''
      if (!/_leaves$|^(azalea_leaves|flowering_azalea_leaves)$/.test(id)) return
      if (companionHubTry(() => String(blk.properties.get('persistent'))) == 'true') return
      out.push([x, y, z, id]); q.push([x, y, z, c[3] + 1])
    })
  }
  return out
}
// spawns the falling tree before the blocks go; true when it did (then the caller only clears the blocks)
function companionHubFallTreeNow(e, level, t, logs, leaves) {
  if (companionHubCfg.fallingTrees === false) return false
  let ft = companionHubFallingTrees()
  if (!ft) return false
  if (!companionHubBlockPos) companionHubBlockPos = Java.loadClass('net.minecraft.core.BlockPos')
  return companionHubTry(() => {
    let origin = new companionHubBlockPos(t[0], t[1], t[2])
    let type = ft.trees.getTree(level.getBlockState(origin))
    if (!type) return false
    let list = new ft.list()
    logs.concat(leaves).forEach(c => list.add(new companionHubBlockPos(c[0], c[1], c[2])))
    let ent = new ft.ent(ft.reg.TREE.get(), level)
    ent.setPos(t[0] + 0.5, t[1], t[2] + 0.5)
    ent.setData(e, type, origin, list, new ft.list())
    let air = companionHubBlockCls ? Java.loadClass('net.minecraft.world.level.block.Blocks').AIR.defaultBlockState() : null
    list.forEach(pos => { level.setBlock(pos, air, 18) })
    level.addFreshEntity(ent)
    return true
  }) === true
}
function companionHubChopTick(server) {
  companionHubChops = companionHubChops.filter(j => {
    let e = companionHubByName(server, j.name)
    if (!e) return companionHubChopEnd(server, j, 'companion not found')
    if (Date.now() - j.started > 900000) return companionHubChopEnd(server, j, 'took too long (15 min)')
    let level = e.level, dim = companionHubDim(e)
    if (j.state == 'find') {
      if (j.logs >= j.n) return companionHubChopEnd(server, j, '')
      let t = companionHubTry(() => companionHubFindTree(e, j))
      if (t===false) return true
      if (!t) return companionHubChopEnd(server,j,j.blocked ? 'could not reach a safe spot beside the trees' : j.logs > 0 ? 'no more trees within 20 blocks' : 'no tree within 20 blocks')
      j.tree = t; j.state = 'walk'; j.walkFrom = Date.now(); j.walking = false; j.triedFeet={}; j.routeTo=null
      return true
    }
    let t = j.tree
    let still = companionHubTry(() => companionHubShort(String(level.getBlock(t[0], t[1], t[2]).id))) || ''
    if (still!=t[3]) {
      if (j.walking) companionHubTry(()=>e.controller.cancelUserTask())
      j.walking=false; j.state='find'; return true
    }
    let dx = e.x - (t[0] + 0.5), dz = e.z - (t[2] + 0.5), dy = e.y - t[1]
    let dist = Math.sqrt(dx * dx + dz * dz)
    if (j.state == 'walk') {
      if (dist <= 2.6 && Math.abs(dy) <= 2.5) {
        if (j.walking) { companionHubTry(() => e.controller.cancelUserTask()); j.walking = false }
        let logs = companionHubTreeLogsAt(level, t[0], t[1], t[2], dim)
        let axe = companionHubTool(e,'axe',0)
        companionHubSelectTool(e,axe)
        let chops = Math.max(1, Math.min(12, Math.round(1 + 2 * Math.log(Math.max(1, logs.length)) / Math.log(2))))
        // The hand runs every ten ticks. Even a fast axe needs one visible swing per stroke.
        let duration = Math.ceil(chops * Math.max(10, 60 / axe.speed))
        j.state = 'chop'; j.chopUntil = companionHubTicks + duration; j.hitAt = 0
        return true
      }
      if (Date.now() - j.walkFrom > 40000) {
        j.blocked=true; j.skip[t[0]+','+t[1]+','+t[2]]=1; j.state='find'
        if (j.walking) companionHubTry(()=>e.controller.cancelUserTask())
        j.walking=false; return true
      }
      let d=Math.hypot(dist,dy)
      if (!j.walking || d<j.best-0.8) { j.best=d; j.progress=Date.now() }
      if (!j.walking || Date.now()-j.progress>8000 || (companionHubBusy(e)===false && Date.now()-j.walkAt>4000)) {
        if (j.routeTo) j.triedFeet[j.routeTo.map(v=>Math.floor(v)).join(',')]=1
        if (j.walking) companionHubTry(()=>e.controller.cancelUserTask())
        j.walking=true; j.walkAt=j.progress=Date.now(); j.routeTo=null
        if (companionHubGoXZ) companionHubTry(()=>companionHubApproach(e,j,t[0],t[1],t[2],2.5))
        if (!j.routeTo) {
          j.blocked=true; j.skip[t[0]+','+t[1]+','+t[2]]=1; j.state='find'; j.walking=false
        }
      }
      return true
    }
    // chopping: face the trunk, wood-hit sounds and chips now and then, then the whole tree comes down
    if (dist > 3.5 || Math.abs(dy) > 3) { j.state = 'walk'; return true }
    let a = companionHubFaceAngles(e, t[0] + 0.5, t[1] + 1, t[2] + 0.5)
    companionHubTurn(e, a[0], a[1], 30)
    if (!companionHubHandEnum) companionHubHandEnum = companionHubTry(() => Java.loadClass('net.minecraft.world.InteractionHand')) || null
    if (companionHubTicks >= j.hitAt) {
      j.hitAt = companionHubTicks + 10
      if (companionHubHandEnum) companionHubTry(() => e.swing(companionHubHandEnum.MAIN_HAND, true))
      companionHubTry(() => server.runCommandSilent('execute in ' + dim + ' run playsound minecraft:block.wood.hit block @a ' + (t[0] + 0.5) + ' ' + (t[1] + 1) + ' ' + (t[2] + 0.5) + ' 0.8 1'))
      companionHubTry(() => server.runCommandSilent('execute in ' + dim + ' run particle minecraft:block ' + companionHubFullId(t[3]) + ' ' + (t[0] + 0.5) + ' ' + (t[1] + 0.8) + ' ' + (t[2] + 0.5) + ' 0.3 0.3 0.3 0 6'))
    }
    if (companionHubTicks < j.chopUntil) return true
    let logs = companionHubTreeLogsAt(level, t[0], t[1], t[2], dim)
    let n = 0
    let leaves = companionHubCfg.fallingTrees === false ? [] : (companionHubTry(() => companionHubTreeLeaves(level, logs)) || [])
    let axe = companionHubTool(e,'axe',0).stack
    let leafLoot = axe && (companionHubEnchantLevel(axe,'BLOCK_FORTUNE') || companionHubEnchantLevel(axe,'SILK_TOUCH')) ?
      leaves.map(c => companionHubLootRoll(e,level.getBlock(c[0],c[1],c[2]),axe)) : null
    let fell = companionHubFallTreeNow(e, level, t, logs, leaves)
    logs.forEach(c => {
      if (!fell && companionHubTry(() => { level.getBlock(c[0], c[1], c[2]).set('minecraft:air'); return true }) !== true) return
      let st = companionHubTry(() => Item.of(companionHubFullId(c[3]), 1))
      if (st) { companionHubPut(e, [st]); j.got[c[3]] = (j.got[c[3]] || 0) + 1 }
      n++
    })
    // the leaves went with the falling tree: a sapling of that kind now and then (as decaying leaves would drop)
    if (fell && leafLoot && leafLoot.every(row => row != null)) {
      leafLoot.forEach(row => row.forEach(st => {
        let id = companionHubShort(st.id)
        j.got[id] = (j.got[id] || 0) + Number(st.count)
        companionHubPut(e,[st])
      }))
    } else if (fell && leaves.length) {
      let sap = String(leaves[0][3]).replace(/_leaves$/, '_sapling')
      let nSap = Math.floor(leaves.length / 40 + Math.random())
      if (nSap > 0) { let st = companionHubTry(() => Item.of(companionHubFullId(sap), nSap)); if (st && !st.isEmpty()) { companionHubPut(e, [st]); j.got[sap] = (j.got[sap] || 0) + nSap } }
      if (/^(oak|dark_oak)_leaves$/.test(leaves[0][3]) && Math.random() < leaves.length / 200) { let ap = companionHubTry(() => Item.of('minecraft:apple', 1)); if (ap) { companionHubPut(e, [ap]); j.got.apple = (j.got.apple || 0) + 1 } }
    }
    companionHubTry(() => server.runCommandSilent('execute in ' + dim + ' run playsound minecraft:block.wood.break block @a ' + (t[0] + 0.5) + ' ' + (t[1] + 1) + ' ' + (t[2] + 0.5) + ' 1 0.8'))
    companionHubWearTool(e,axe,Math.ceil(n/2))
    companionHubTry(() => companionHubChopPerks(server, e, j, logs.length))   // v0.53.0: skill books
    j.logs += n; j.trees++
    j.skip[t[0] + ',' + t[1] + ',' + t[2]] = 1
    j.state = 'find'
    return true
  })
}
let companionHubBookIds = ['alias_moss', 'animal_fancy', 'banana_karenina', 'brine_and_punishment', 'bluegill_meridian', 'bullfish_jobs', 'canadian_and_famous', 'debt_caverns', 'first_aid_guide', 'frogs_bounty_bazaar', 'hitting_hard_and_soft', 'intro_to_algorithms', 'no_name_for_the_sheep', 'paradise_crop', 'pond_house_five', 'the_quality_of_the_earth', 'the_red_and_the_black', 'phenomenology_of_treasure', 'slime_contain_protect', 'slouching_towards_artistry', 'the_spark_also_rises', 'universal_methods_of_farming', 'wuthering_logs', 'women_who_run_with_the_plushies', 'the_metamorphosize']
let companionHubSkills = null, companionHubSkillsWorld = '', companionHubSkillsDirty = false
function companionHubSkillsLoad(server) {
  let w = companionHubWorldKey(server)
  if (companionHubSkills && companionHubSkillsWorld == w) return companionHubSkills
  companionHubSkillsWorld = w
  companionHubSkills = {}
  let data = companionHubTry(() => JsonIO.read('kubejs/${SKILL_NAME}'))
  companionHubTry(() => (data && data.worlds ? data.worlds : []).forEach(row => {
    if (String(row.world) != w || !row.skills) return
    row.skills.forEach(p => { companionHubSkills[String(p[0]).toLowerCase()] = companionHubStrs(p[1]) })
  }))
  return companionHubSkills
}
function companionHubSkillsSave(server) {
  if (!companionHubSkillsDirty || !companionHubSkills) return
  companionHubSkillsDirty = false
  let data = companionHubTry(() => JsonIO.read('kubejs/${SKILL_NAME}'))
  let out = []
  companionHubTry(() => (data && data.worlds ? data.worlds : []).forEach(row => {
    if (String(row.world) == companionHubSkillsWorld) return
    let sk = []
    companionHubTry(() => row.skills.forEach(p => sk.push([String(p[0]), companionHubStrs(p[1])])))
    out.push({ world: String(row.world), skills: sk })
  }))
  out.push({ world: companionHubSkillsWorld, skills: Object.keys(companionHubSkills).map(k => [k, companionHubSkills[k]]) })
  companionHubTry(() => JsonIO.write('kubejs/${SKILL_NAME}', { worlds: out }))
}
function companionHubSkillsOf(server, name) { return (companionHubSkillsLoad(server)[String(name).toLowerCase()] || []).slice() }
function companionHubHasSkill(server, name, stage) { return companionHubCfg.botSkills !== false && companionHubSkillsOf(server, name).indexOf(stage) >= 0 }
// a book in its pockets is read (used up); one it already knows stays in the pockets
function companionHubLearn(server, e) {
  let name = companionHubName(e)
  let inv = companionHubTry(() => e.getLivingInventory())
  for (let i = 0; inv && i < inv.main.size(); i++) {
    let st = companionHubTry(() => inv.main.get(i))
    if (!st || st.isEmpty()) continue
    let id = String(st.id)
    if (id.indexOf('society:') != 0) continue
    let book = id.substring(8)
    if (companionHubBookIds.indexOf(book) < 0) continue
    let have = companionHubSkillsLoad(server)[name.toLowerCase()] || []
    if (have.indexOf(book) >= 0) {
      if (!companionHubSkillsQuiet[name.toLowerCase() + book]) { companionHubSkillsQuiet[name.toLowerCase() + book] = 1; companionHubEvent({ kind: 'learn', name: name, book: book, known: true }) }
      continue
    }
    st.shrink(1)
    have.push(book)
    companionHubSkills[name.toLowerCase()] = have
    companionHubSkillsDirty = true
    companionHubSkillsSave(server)
    companionHubTry(() => server.runCommandSilent('execute in ' + companionHubDim(e) + ' run playsound minecraft:block.enchantment_table.use block @a ' + e.x + ' ' + e.y + ' ' + e.z + ' 1 1'))
    companionHubTry(() => server.runCommandSilent('execute in ' + companionHubDim(e) + ' run particle minecraft:enchant ' + e.x + ' ' + (e.y + 1.2) + ' ' + e.z + ' 0.4 0.6 0.4 0.5 40'))
    companionHubEvent({ kind: 'learn', name: name, book: book, all: have.slice() })
    return
  }
}
let companionHubSkillsQuiet = {}
let companionHubSeasonCls = null
try { companionHubSeasonCls = Java.loadClass('sereneseasons.api.season.SeasonHelper') } catch (e) {}
function companionHubSeason(level) { return companionHubSeasonCls ? (companionHubTry(() => String(companionHubSeasonCls.getSeasonState(level).getSeason()).toLowerCase()) || '') : '' }
function companionHubItemOk(id, n) { let st = companionHubTry(() => Item.of(id, n || 1)); return st && !st.isEmpty() ? st : null }
// felling (v0.51) with books, as Sunlit's treechopSkill.js does for a player per chopped log
function companionHubChopPerks(server, e, j, n) {
  if (companionHubCfg.botSkills === false || !companionHubCfg.packSkills) return
  let autumn = companionHubSeason(e.level) == 'autumn'
  let wl = companionHubHasSkill(server, j.name, 'wuthering_logs'), am = companionHubHasSkill(server, j.name, 'alias_moss')
  let got = []
  for (let k = 0; k < n; k++) {
    if (!wl && Math.random() <= 0.005) { let b = companionHubItemOk('society:wuthering_logs'); if (b) { got.push(b); wl = true } }
    if (wl && Math.random() <= 0.15) { let f = companionHubItemOk('meadow:fire_log'); if (f) got.push(f) }
    if (autumn && !am && Math.random() <= 0.005) { let b = companionHubItemOk('society:alias_moss'); if (b) { got.push(b); am = true } }
    if ((am || autumn) && Math.random() <= 0.08) { let m = companionHubItemOk('society:mossberry'); if (m) got.push(m) }
  }
  got.forEach(st => { let id = companionHubShort(st.id); j.got[id] = (j.got[id] || 0) + Number(st.count) })
  companionHubStash(e, got)
}
// into the pockets, then the backpack, then the ground at its feet
function companionHubStash(e, stacks) {
  stacks.forEach(st => {
    if (!st || st.isEmpty()) return
    companionHubTry(() => e.getLivingInventory().insertStack(st))
    if (!st.isEmpty()) { let r = companionHubPackStore(e, st); if (r && !r.isEmpty() && companionHubBlockCls) companionHubTry(() => companionHubBlockCls.popResource(e.level, e.blockPosition(), r)) }
  })
}

// ---- the farm hand: harvest (and replant), plant, water (a watering can), pick fruit, sugar cane / bamboo / cactus
// above the bottom block, sprinklers at their spacing. Farmland itself is never broken, replaced or tilled.
let companionHubFarmlandRe = /(^|:)(farmland|[a-z_]*_farmland|tilled_sand|hyper_fertilized_sand)$/
function companionHubIsFarmland(id) { return companionHubFarmlandRe.test(String(id || '')) }
let companionHubSprinklerRe = /(^|:)([a-z]+_sprinkler|water_sprinkler)$/
function companionHubFarmGuardOn() { return companionHubCfg.farmGuard !== false }
let companionHubCropCls = null, companionHubBlockPosCls2 = null
try { companionHubCropCls = Java.loadClass('net.minecraft.world.level.block.CropBlock') } catch (e) {}
try { companionHubBlockPosCls2 = Java.loadClass('net.minecraft.core.BlockPos') } catch (e) {}
let companionHubFarmDenied = /(^|:)(tomatoes|budding_tomatoes|melon_stem|pumpkin_stem|attached_melon_stem|attached_pumpkin_stem|pitcher_crop|torchflower_crop|cocoa|flax|mana_fruit_crop)$/
let companionHubCaneRe = /^minecraft:(sugar_cane|bamboo|cactus)$/
let companionHubFruitRe = /^pamhc2trees:pam([a-z]+)$/
let companionHubFruitOdd = { apple: 'minecraft:apple', cherry: 'vinery:cherry', orange: 'atmospheric:orange', passionfruit: 'atmospheric:passion_fruit' }
let companionHubSprTier = { iron_sprinkler: 1, gold_sprinkler: 2, diamond_sprinkler: 3, netherite_sprinkler: 4, water_sprinkler: 4 }
${SUNLIT_RELAY}
let companionHubFarms = []
function companionHubProps(b) {
  let out = {}
  companionHubTry(() => { let it = b.properties.entrySet().iterator(); while (it.hasNext()) { let en = it.next(); out[String(en.getKey())] = String(en.getValue()) } })
  return out
}
function companionHubBlockIdOf(blk) { return companionHubTry(() => String(companionHubEnchRegs.BLOCK.getKey(blk))) || '' }
function companionHubSeedBlock(st) {
  // the crop a seed item plants ('' = not a seed)
  let blk = companionHubTry(() => st.getItem().getBlock())
  if (!blk || !companionHubCropCls || !(blk instanceof companionHubCropCls)) return ''
  let id = companionHubBlockIdOf(blk)
  return companionHubFarmDenied.test(id) ? '' : id
}
function companionHubCropAt(b) {
  // a crop block (CropBlock) and whether it is ripe
  let st = companionHubTry(() => b.blockState)
  let blk = st ? companionHubTry(() => st.getBlock()) : null
  if (!blk || !companionHubCropCls || !(blk instanceof companionHubCropCls)) return null
  if (companionHubFarmDenied.test(String(b.id))) return null
  return { ripe: companionHubTry(() => Boolean(blk.isMaxAge(st))) === true }
}
function companionHubFarmSeeds(e, want) {
  // seeds it carries (pockets, then backpack): [[itemId, cropId]]
  let seen = {}, out = []
  let add = st => {
    if (!st || st.isEmpty()) return
    let id = String(st.id)
    if (seen[id]) return
    seen[id] = 1
    let crop = companionHubSeedBlock(st)
    if (!crop) return
    if (want && id.indexOf(want) < 0 && crop.indexOf(want) < 0) return
    out.push([id, crop])
  }
  companionHubStacks(e).forEach(add)
  let h = companionHubPackInv(e)
  for (let i = 0; h && i < (companionHubTry(() => Number(h.getSlots())) || 0); i++) add(companionHubTry(() => h.getStackInSlot(i)))
  return out
}
function companionHubHasCan(e) {
  let ok = false
  companionHubStacks(e).forEach(st => { if (st && !st.isEmpty() && /watering_can$/.test(String(st.id))) ok = true })
  return ok
}
function companionHubFarmStart(server, op) {
  let e = companionHubByName(server, op.name)
  if (!e) { companionHubEvent({ kind: 'farm', state: 'failed', name: String(op.name), reason: 'not found', op: Number(op.id) }); return }
  let name = companionHubName(e)
  companionHubFarmStop(server,name)
  let jobs = companionHubStrs(op.jobs || ['harvest'])
  if (jobs.some(k=>/^(feed|pet|shear|milk|produce|collect|stock|returntools)$/.test(k)) && !companionHubCfg.packSkills) {
    companionHubEvent({kind:'farm',state:'failed',name:name,reason:'Sunlit Valley only',op:Number(op.id)}); return
  }
  let box = null
  if (op.box) box = companionHubBox(companionHubNums(op.box))
  else {
    let p = companionHubOwner(server)
    let c = p && companionHubDist(e, p) < 64 ? p : e
    let r = Math.max(2, Math.min(24, Number(op.around) || 12))
    box = [Math.floor(c.x) - r, Math.floor(c.y) - 4, Math.floor(c.z) - r, Math.floor(c.x) + r, Math.floor(c.y) + 3, Math.floor(c.z) + r]
  }
  let cycle=companionHubCfg.packSkills && op.cycle===true && jobs.indexOf('collect')>=0 && companionHubDim(e)=='minecraft:overworld'
  let deposit=companionHubCfg.packSkills && companionHubCfg.sunStore && companionHubDim(e)=='minecraft:overworld' &&
    jobs.some(k=>/^(harvest|fruit|cane|collect)$/.test(k))
  companionHubFarms.push({ cycle:cycle, products:[], initial:cycle||deposit?companionHubSunInventory(e):null, id: Number(op.id), name: name, dim: companionHubDim(e), jobs: jobs, box: box, seed: String(op.seed || ''), replant: op.replant !== false,
    areaKey:String(op.areaKey || ''), auto:op.auto===true, splitBarn:op.splitBarn===true, keep:companionHubStrs(op.keep || []), machine:String(op.machine || ''), input:String(op.input || ''),
    state: 'scan', loan:companionHubStrs(op.tools||[]), sx: box[0], cells: [], done: {}, n: { returntools:0,store:0,ship:0,feed:0, pet:0, shear:0, gift:0, milk:0, produce:0, stock:0, collect:0, harvest: 0, plant: 0, water: 0, fruit: 0, cane: 0, sprinklers: 0 }, got: {}, notes: [], skip: {},
    walkCell: null, walking: false, started: Date.now(), badSeed: {} })
}
function companionHubFarmEnd(server, j, reason) {
  let e = companionHubByName(server, j.name)
  if (e && companionHubDim(e)==j.dim && (j.borrowed || j.jobs.indexOf('returntools')>=0)) {
    if (j.state!='return') {
      companionHubSunStopWalk(e,j)
      j.state='return'; j.endReason=reason; j.toolAt=0; j.tools=[]
    }
    let moving=companionHubTry(()=>companionHubSunReturnTools(server,e,j,reason!='stopped'))
    if (moving) return true
    if (moving===null) companionHubFarmNote(j,'도구 반납 상태 확인 실패')
  }
  if (e && j.walking) companionHubSunStopWalk(e,j)
  let any = Object.keys(j.n).some(k => j.n[k] > 0 && (k!='returntools' || j.jobs.indexOf('returntools')>=0))
  companionHubEvent({ kind: 'farm', state: any ? 'done' : 'failed', name: j.name, n: j.n, got: j.got, cycle:!!j.cycle, delivered:!!j.delivering, notes: j.notes.slice(0, 6), reason: reason || '', jobs: j.cycle?['collect','stock']:j.jobs, op: j.id })
  if (any) {
    let parts = []
    if (j.n.returntools) parts.push('도구 반납 '+j.n.returntools)
    if (j.n.gift) parts.push('반려동물 선물 '+j.n.gift)
    if (j.n.shear) parts.push('마법가위 '+j.n.shear)
    if (j.n.pet) parts.push('쓰다듬기 '+j.n.pet)
    if (j.n.feed) parts.push('사료 '+j.n.feed); if (j.n.milk) parts.push('착유 '+j.n.milk); if (j.n.produce) parts.push('축산물 '+j.n.produce)
    if (j.n.store) parts.push('보관 '+j.n.store); if (j.n.ship) parts.push('출하 '+j.n.ship)
    if (j.n.collect) parts.push('완성품 '+j.n.collect); if (j.n.stock) parts.push('투입 '+j.n.stock)
    if (j.n.harvest) parts.push('수확 ' + j.n.harvest); if (j.n.plant) parts.push('심기 ' + j.n.plant); if (j.n.water) parts.push('물 ' + j.n.water)
    if (j.n.fruit) parts.push('과일 ' + j.n.fruit); if (j.n.cane) parts.push('사탕수수 등 ' + j.n.cane); if (j.n.sprinklers) parts.push('스프링클러 ' + j.n.sprinklers)
    companionHubTell(server, '§7[허브] ' + j.name + ' 농사: ' + parts.join(' · ') + '§r')
  }
  return false
}
function companionHubFarmNote(j, t) { if (j.notes.indexOf(t) < 0) j.notes.push(t) }
// what one spot needs now (k: farmland / fruit / cane / melon / spr)
function companionHubFarmScan(e, j) {
  let level = e.level, b = j.box, has = k => j.jobs.indexOf(k) >= 0, spr = []
  if (has('feed') || has('pet') || has('shear') || has('milk') || has('produce')) {
    if (!j.animalScan) {
      j.animalScan=true
      try { companionHubSunAnimals(level,j,null) } catch (err) { console.log('Companion Hub livestock scan: '+err); companionHubFarmNote(j,'가축 정보 확인 실패') }
    }
    if (j.jobs.every(k=>/^(feed|pet|shear|milk|produce)$/.test(k))) return true
  }
  let machines=has('collect') || has('stock')
  let grapes=companionHubCfg.packSkills && (has('fruit') || has('collect') || (!j.auto && has('harvest')))
  let probe=j.survey && j.areaKey && j.areaKey!='base' && j.areaKey.indexOf('@')<0
  let stop = Math.min(b[3], j.sx + (j.survey ? 0 : 3))
  if (j.survey) j.bankChecks=0
  for (; j.sx <= stop; j.sx++) for (let z = b[2]; z <= b[5]; z++) {
    if (!companionHubSunAllowed(level,j,j.sx,z)) continue
    for (let y = b[1]; y <= b[4] + (has('fruit') && (probe || !j.areaKey || j.areaKey=='base') ? 8 : 0); y++) {
      let id = companionHubTry(() => String(level.getBlock(j.sx, y, z).id)) || ''
      if (id == 'minecraft:air') continue
      if (probe && y>b[4]) {
        if (companionHubIsFarmland(id) || companionHubFruitRe.test(id) || companionHubSunMachines.test(id) || companionHubSunLattice.test(id)) j.above=true
        continue
      }
      if (j.survey) {
        if (id=='minecraft:water' && !j.bank && j.bankChecks<3) { j.bankChecks++; companionHubTry(()=>companionHubSunBank(level,j,j.sx,y,z)) }
        if (/shipping_bin$/.test(id)) j.bins++
      }
      if ((machines && companionHubSunMachines.test(id)) || (grapes && companionHubSunLattice.test(id))) { j.cells.push([j.sx,y,z,'artisan']); continue }
      if (companionHubIsFarmland(id)) { j.cells.push([j.sx, y, z, 'land']); continue }
      if (has('fruit') && companionHubFruitRe.test(id)) { j.cells.push([j.sx, y, z, 'fruit']); continue }
      if (has('cane') && companionHubCaneRe.test(id)) {
        let below = companionHubTry(() => String(level.getBlock(j.sx, y - 1, z).id)) || ''
        let above = companionHubTry(() => String(level.getBlock(j.sx, y + 1, z).id)) || ''
        if (below != id && above == id) j.cells.push([j.sx, y, z, 'cane'])
        continue
      }
      if (has('harvest') && /^minecraft:(melon|pumpkin)$/.test(id)) {
        let stem = false
        ;[[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(d => { if (level.hasChunk((j.sx+d[0])>>4,(z+d[1])>>4) && /attached_(melon|pumpkin)_stem$/.test(companionHubTry(() => String(level.getBlock(j.sx + d[0], y, z + d[1]).id)) || '')) stem = true })
        if (stem) j.cells.push([j.sx, y, z, 'melon'])
      }
      if (companionHubSprinklerRe.test(id)) j.sprHave = (j.sprHave || []).concat([[j.sx, y, z, companionHubSprTier[id.split(':')[1]] || 1]])
    }
  }
  if (j.sx <= b[3]) return false
  // sprinklers at their spacing over the farmland found
  if (has('sprinklers')) companionHubFarmSprinklers(e, j)
  return true
}
function companionHubFarmSprinklers(e, j) {
  let item = null, tier = 0
  let look = st => { if (!st || st.isEmpty()) return; let k = companionHubShort(st.id).split(':').pop(); if (companionHubSprTier[k] && (!j.seed || String(st.id).indexOf(j.seed) >= 0) && companionHubSprTier[k] > tier) { item = String(st.id); tier = companionHubSprTier[k] } }
  companionHubStacks(e).forEach(look)
  let h = companionHubPackInv(e)
  for (let i = 0; h && i < (companionHubTry(() => Number(h.getSlots())) || 0); i++) look(companionHubTry(() => h.getStackInSlot(i)))
  if (!item) { companionHubFarmNote(j, 'no sprinkler in the pockets'); return }
  let land = j.cells.filter(c => c[3] == 'land')
  if (!land.length) { companionHubFarmNote(j, 'no farmland in the area'); return }
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9
  land.forEach(c => { x0 = Math.min(x0, c[0]); x1 = Math.max(x1, c[0]); z0 = Math.min(z0, c[2]); z1 = Math.max(z1, c[2]) })
  let s = 2 * tier + 1, want = 0
  for (let gx = x0 + tier; gx <= x1 + tier; gx += s) for (let gz = z0 + tier; gz <= z1 + tier; gz += s) {
    // a sprinkler already near (same reach) -> this square is watered
    if ((j.sprHave || []).some(q => Math.abs(q[0] - gx) <= tier && Math.abs(q[2] - gz) <= tier)) continue
    // the farmland nearest to the grid point (inside its square)
    let best = null, bd = 1e9
    land.forEach(c => { let d = Math.max(Math.abs(c[0] - gx), Math.abs(c[2] - gz)); if (d <= tier && d < bd) { bd = d; best = c } })
    if (!best) continue
    j.cells.push([best[0], best[1], best[2], 'spr', item])
    want++
  }
  j.sprItem = item; j.sprWant = want
}
function companionHubFarmDo(server, e, j, c) {
  let level = e.level, has = k => j.jobs.indexOf(k) >= 0
  let x = c[0], y = c[1], z = c[2], kind = c[3]
  if (kind=='animal') return companionHubSunCare(server,e,j,c[4],true)
  if (kind=='artisan') return companionHubSunCraft(server,e,j,level.getBlock(x,y,z),true)
  if (kind == 'spr') {
    let top = level.getBlock(x, y + 1, z)
    if (String(top.id) != 'minecraft:air') { companionHubFarmNote(j, 'a sprinkler spot was not free'); return }
    let st = companionHubTake(e, companionHubShort(String(c[4])), 1)
    if (!st.length) { companionHubFarmNote(j, 'out of sprinklers (' + (j.sprWant - j.n.sprinklers) + ' more needed)'); return }
    if (companionHubTry(() => { top.set(String(c[4])); return true }) !== true) { companionHubStash(e, st); return }
    j.n.sprinklers++
    companionHubTry(() => server.runCommandSilent('execute in ' + j.dim + ' run playsound minecraft:block.metal.place block @a ' + x + ' ' + (y + 1) + ' ' + z + ' 0.8 1'))
    j.done[x + ',' + z + ',spr'] = 1
    return
  }
  if (kind == 'fruit') {
    let b = level.getBlock(x, y, z), pr = companionHubProps(b), m = companionHubFruitRe.exec(String(b.id))
    if (!m || !(Number(pr.age) >= 7)) return
    let fruit = companionHubFruitOdd[m[1]] || ('pamhc2trees:' + m[1] + 'item')
    let n = 1 + (m[1] == 'banana' && companionHubHasSkill(server, j.name, 'banana_karenina') ? 3 : 0)
    let st = companionHubItemOk(fruit, n)
    if (!st) return
    pr.age = '0'
    let oldId=String(b.id)
    b.set(oldId,pr)
    let reset=level.getBlock(x,y,z)
    if (String(reset.id)!=oldId || String(reset.properties.get('age'))!='0') return
    companionHubSunRecord(e,j,st)
    j.n.fruit++
    companionHubTry(() => server.runCommandSilent('execute in ' + j.dim + ' run playsound minecraft:block.sweet_berry_bush.pick_berries block @a ' + x + ' ' + y + ' ' + z + ' 0.7 1'))
    return
  }
  if (kind == 'cane') {
    let id = String(level.getBlock(x, y, z).id), top = y + 1
    while (top < y + 24 && String(level.getBlock(x, top + 1, z).id) == id) top++
    let k = 0
    for (let yy = top; yy > y; yy--) { if (companionHubTry(() => { level.getBlock(x, yy, z).set('minecraft:air'); return true }) === true) k++ }
    if (!k) return
    let st = companionHubItemOk(id, k)
    if (st) companionHubSunRecord(e,j,st)
    j.n.cane++
    companionHubTry(() => server.runCommandSilent('execute in ' + j.dim + ' run playsound minecraft:block.grass.break block @a ' + x + ' ' + y + ' ' + z + ' 0.7 1'))
    return
  }
  if (kind == 'melon') {
    let b = level.getBlock(x, y, z)
    let axe = companionHubTool(e,'axe',0).stack
    let drops = companionHubLootRoll(e,b,axe)
    if (drops == null) {
      let slices = String(b.id) == 'minecraft:melon' && !companionHubEnchantLevel(axe,'SILK_TOUCH')
      let st = companionHubItemOk(slices ? 'minecraft:melon_slice' : String(b.id), slices ? 5 : 1)
      drops = st ? [st] : []
    }
    if (companionHubTry(() => { b.set('minecraft:air'); return String(level.getBlock(x,y,z).id) == 'minecraft:air' }) !== true) return
    companionHubWearTool(e,axe,1)
    drops.forEach(d => { let k = companionHubShort(d.id); j.got[k] = (j.got[k] || 0) + Number(d.count) })
    companionHubHarvestPut(e,j,drops,companionHubStash)
    j.n.harvest++
    return
  }
  // farmland: harvest -> plant -> water (the farmland block itself is only ever read, or its moisture set)
  let top = level.getBlock(x, y + 1, z), tid = String(top.id)
  let crop = companionHubCropAt(top)
  if (crop && crop.ripe && has('harvest')) {
    let drops = companionHubLootRoll(e,top,companionHubTool(e,'hoe',0).stack)
    if (drops == null) return   // keep the crop if the loot API is unavailable
    // Repeat harvest changes only the age. Do not award loot for a failed reset.
    let regrow = companionHubCfg.packSkills === true
    if (companionHubTry(() => {
      if (regrow) {
        let props = companionHubProps(top)
        props.age = '0'
        top.set(tid, props)
        let after = level.getBlock(x, y + 1, z)
        return String(after.id) == tid && String(after.properties.get('age')) == '0'
      }
      top.set('minecraft:air')
      return String(level.getBlock(x, y + 1, z).id) == 'minecraft:air'
    }) === true) {
      // books (as Sunlit's farmingLoot.js for a player): Paradise Crop +1 of each crop item
      if (companionHubHasSkill(server, j.name, 'paradise_crop')) drops.forEach(d => { if (!/seeds?$|^minecraft:(beetroot_seeds|wheat_seeds)$/.test(String(d.id))) d.grow(1) })
      // the seed for this spot comes out of the harvest
      let seeded = false
      if (!regrow && j.replant) {
        let k = drops.findIndex(d => companionHubSeedBlock(d) == tid)
        if (k >= 0) { drops[k].shrink(1); seeded = true }
        else { let own = companionHubFarmSeeds(e, '').find(sd => sd[1] == tid); if (own && companionHubTake(e, companionHubShort(own[0]), 1).length) seeded = true }
        if (seeded) companionHubTry(() => top.set(tid))
      }
      drops.forEach(d => { if (!d.isEmpty()) { let k = companionHubShort(d.id); j.got[k] = (j.got[k] || 0) + Number(d.count) } })
      companionHubHarvestPut(e,j,drops,companionHubStash)
      j.n.harvest++
      companionHubTry(() => server.runCommandSilent('execute in ' + j.dim + ' run playsound minecraft:block.crop.break block @a ' + x + ' ' + (y + 1) + ' ' + z + ' 0.7 1'))
      tid = String(level.getBlock(x, y + 1, z).id)
    }
  }
  if (has('plant') && tid == 'minecraft:air') {
    let seeds = companionHubFarmSeeds(e, j.seed).filter(sd => !j.badSeed[sd[0]])
    for (let q = 0; q < seeds.length; q++) {
      let sd = seeds[q]
      if (companionHubTry(() => { level.getBlock(x, y + 1, z).set(sd[1]); return true }) !== true) continue
      let nb = level.getBlock(x, y + 1, z)
      let ok = companionHubTry(() => Boolean(nb.blockState.canSurvive(level, companionHubBlockPosCls2 ? new companionHubBlockPosCls2(x, y + 1, z) : nb.pos))) !== false
      // Serene Seasons: a crop with season tags is planted only in its season
      let season = companionHubSeason(level)
      if (ok && season) {
        let tagged = ['spring', 'summer', 'autumn', 'winter'].filter(s2 => companionHubTry(() => Boolean(nb.hasTag('sereneseasons:' + s2 + '_crops'))) === true)
        if (tagged.length && tagged.indexOf(season) < 0) { ok = false; companionHubFarmNote(j, sd[0].split(':').pop() + ' is not a ' + season + ' crop') }
      }
      if (!ok) { companionHubTry(() => level.getBlock(x, y + 1, z).set('minecraft:air')); j.badSeed[sd[0]] = 1; continue }
      if (!companionHubTake(e, companionHubShort(sd[0]), 1).length) { companionHubTry(() => level.getBlock(x, y + 1, z).set('minecraft:air')); j.badSeed[sd[0]] = 1; continue }
      j.n.plant++
      companionHubTry(() => server.runCommandSilent('execute in ' + j.dim + ' run playsound minecraft:item.crop.plant block @a ' + x + ' ' + (y + 1) + ' ' + z + ' 0.7 1'))
      break
    }
    if (!seeds.length) companionHubFarmNote(j, j.seed ? 'no ' + j.seed + ' seeds' : 'no seeds in the pockets')
  }
  if (has('water')) {
    if (!companionHubHasCan(e)) { companionHubFarmNote(j, 'no watering can'); return }
    let land = level.getBlock(x, y, z), pr = companionHubProps(land)
    if (j.auto && companionHubTry(()=>level.isRainingAt(land.pos.above()))) return
    if (pr.moisture !== undefined && Number(pr.moisture) < 7) {
      pr.moisture = '7'
      if (companionHubTry(() => { land.set(String(land.id), pr); return String(level.getBlock(x,y,z).properties.get('moisture'))=='7' }) === true) {
        j.n.water++
        if (j.n.water % 3 == 1) companionHubTry(() => server.runCommandSilent('execute in ' + j.dim + ' run particle minecraft:splash ' + (x + 0.5) + ' ' + (y + 1.1) + ' ' + (z + 0.5) + ' 0.3 0.1 0.3 0 8'))
        if (j.n.water % 6 == 1) companionHubTry(() => server.runCommandSilent('execute in ' + j.dim + ' run playsound minecraft:item.bucket.empty block @a ' + x + ' ' + y + ' ' + z + ' 0.3 1.6'))
      }
    }
  }
}
function companionHubFarmNeeds(e, j, c) {
  // does this spot need anything now (cheap check before walking there)
  let level = e.level, has = k => j.jobs.indexOf(k) >= 0, x = c[0], y = c[1], z = c[2]
  if (!companionHubSunAllowed(level,j,x,z)) return false
  if (c[3]=='animal') return companionHubSunCare(e.server,e,j,c[4],false)
  if (c[3]=='artisan') return companionHubSunCraft(e.server,e,j,level.getBlock(x,y,z),false)
  if (c[3] == 'spr') return !j.done[x + ',' + z + ',spr']
  if (c[3] == 'fruit') return Number(companionHubProps(level.getBlock(x, y, z)).age) >= 7
  if (c[3]=='cane') {
    let id=String(level.getBlock(x,y,z).id)
    return companionHubCaneRe.test(id) && String(level.getBlock(x,y+1,z).id)==id
  }
  if (c[3]=='melon') {
    let id=String(level.getBlock(x,y,z).id)
    return /^minecraft:(melon|pumpkin)$/.test(id) && [[1,0],[-1,0],[0,1],[0,-1]].some(d=>level.hasChunk((x+d[0])>>4,(z+d[1])>>4) && String(level.getBlock(x+d[0],y,z+d[1]).id)=='minecraft:attached_'+id.split(':')[1]+'_stem')
  }
  if (!companionHubIsFarmland(level.getBlock(x,y,z).id)) return false
  let top = level.getBlock(x, y + 1, z), tid = String(top.id)
  if (has('harvest')) { let cr = companionHubCropAt(top); if (cr && cr.ripe) return true }
  if (has('plant') && tid == 'minecraft:air' && !j.noSeeds) return true
  if (has('water') && !j.noCan) { let m = companionHubProps(level.getBlock(x, y, z)).moisture; if (m !== undefined && Number(m) < 7) return true }
  return false
}
function companionHubFarmTick(server) {
  if (!companionHubFarms.length) return
  companionHubFarms = companionHubFarms.filter(j => {
    let e = companionHubByName(server, j.name)
    if (!e) return companionHubFarmEnd(server, j, 'companion not found')
    if (companionHubDim(e)!=j.dim) return companionHubFarmEnd(server,j,'dimension changed')
    if (j.state=='return' || j.jobs.indexOf('returntools')>=0) return companionHubFarmEnd(server,j,j.endReason || '')
    if (j.areaKey && j.state!='deliver') {
      let p=companionHubOwner(server)
      if (!p || companionHubDim(p)!=j.dim || !companionHubSunClaims(p,!j.checkedLand,server).areas.some(a=>a.key==j.areaKey && a.y==j.box[1]+4 && a.x==j.box[0]+(a.key=='base'?12:8) && a.z==j.box[2]+(a.key=='base'?12:8)) ||
          !e.level.hasChunk(j.box[0]>>4,j.box[2]>>4)) return companionHubFarmEnd(server,j,'farm area unavailable')
      j.checkedLand=true
    }
    if (j.state!='deliver' && j.auto && ((!j.refill && companionHubFreeSlots(e)===0) || Date.now()-j.started>(j.cycle?240000:60000+30000*Math.min(6,j.jobs.length)))) {
      if (!j.cycle && !j.products.length) return companionHubFarmEnd(server,j,'free time limit')
      j.state='deliver'
    }
    if (j.state=='deliver') {
      if (!j.delivering) {
        companionHubSunStopWalk(e,j)
        j.delivering=true
        j.deliveryUntil=Date.now()+90000
      }
      let moving=companionHubTry(()=>companionHubSunDeliver(server,e,j))
      return moving || companionHubFarmEnd(server,j,moving===null?'보관 상태 확인 실패':'')
    }
    if (Date.now() - j.started > 1200000) return companionHubFarmEnd(server, j, 'took too long (20 min)')
    if (j.supply) {
      let pending=companionHubTry(()=>companionHubSunTripTick(server,e,j))
      if (!pending) {
        if (pending===null) companionHubFarmNote(j,'재료 운반 상태 확인 실패')
        companionHubSunStopWalk(e,j)
        j.supply=null
      }
      return true
    }
    if (j.state == 'scan') {
      if (!companionHubFarmScan(e, j)) return true
      if (j.animalScan) companionHubTry(()=>companionHubSunPlanTools(e,j))
      if (j.cycle) j.cells=j.cells.filter(c=>c[3]=='artisan')
      if (j.jobs.indexOf('water') >= 0 && !companionHubHasCan(e)) { j.noCan = true; companionHubFarmNote(j, 'no watering can') }
      if (j.jobs.indexOf('plant') >= 0 && !companionHubFarmSeeds(e, j.seed).length) { j.noSeeds = true; companionHubFarmNote(j, j.seed ? 'no ' + j.seed + ' seeds' : 'no seeds in the pockets') }
      // sprinkler spots first (nothing planted there), then the rest
      j.cells.sort((a, b) => (a[3] == 'spr' ? 0 : 1) - (b[3] == 'spr' ? 0 : 1))
      if (j.sprItem) j.cells.filter(c => c[3] == 'spr').forEach(c => { j.skip[c[0] + ',' + c[1] + ',' + c[2] + ',plant'] = 1 })
      j.state = 'work'
      return true
    }
    if (j.tools && j.tools.length) {
      let t=j.tools[0], moving=companionHubTry(()=>companionHubSunFetchTool(server,e,j,t))
      if (!moving) {
        companionHubSunStopWalk(e,j); j.toolAt=0; j.tools.shift()
        if (!companionHubCounts(e)[t.id]) companionHubFarmNote(j,'공용 도구를 가져오지 못함')
      }
      return true
    }
    // the nearest spot that still needs something
    let best = -1, bd = 1e9
    for (let i = 0; i < j.cells.length; i++) {
      let c = j.cells[i]
      if (j.skip[companionHubFarmKey(c)]) continue
      if (j.refill && best>=0 && c[4]!=j.cells[best][4]) break
      companionHubSunRefresh(e,j,c)
      let d = (c[0] + 0.5 - e.x) * (c[0] + 0.5 - e.x) + (c[2] + 0.5 - e.z) * (c[2] + 0.5 - e.z)
      if (d >= bd) continue
      let needed=companionHubTry(()=>companionHubFarmNeeds(e,j,c))
      if (!needed) {
        if (needed===null) companionHubFarmNote(j,'작업 대상 확인 실패')
        j.skip[companionHubFarmKey(c)]=1; continue
      }
      best = i; bd = d
    }
    if (best < 0) {
      if (!j.cycle) {
        if (!j.products.length) return companionHubFarmEnd(server, j, '')
        j.state='deliver'
        return true
      }
      if (!j.refill && companionHubCfg.sunStock) {
        j.refill=true; j.jobs=['stock']; j.skip={}; j.walkCell=null
        j.cells.forEach(c=>{ c[4]=companionHubSunRank(e.level,c) })
        j.cells=j.cells.filter(c=>c[4]>=0).sort((a,b)=>a[4]-b[4])
        if (!companionHubTry(()=>{ companionHubSunPlan(server,e,j); return true })) {
          j.supply=null; j.state='deliver'
          companionHubFarmNote(j,'재료 일괄 준비 실패 · 확보한 재료는 소지 중')
        }
      } else j.state='deliver'
      return true
    }
    let c = j.cells[best]
    let side = Math.sqrt(bd), up = c[1] - e.y
    let reach = c[3]=='animal' ? companionHubDist(e,c[4])<=4.5 && e.hasLineOfSight(c[4]) : side <= 4.5 && up >= -4 && up <= (c[3] == 'fruit' ? 10 : 4)
    if (!reach) {
      let key = companionHubFarmKey(c)
      if (j.walkCell != key) {
        if (j.walking) companionHubSunStopWalk(e,j)
        j.walkCell = key; j.walkFrom = j.progress = Date.now(); j.bestDistance=side
        j.walking = false; j.triedFeet={}; j.routeTo=null
      }
      if (side<j.bestDistance-1) { j.bestDistance=side; j.progress=Date.now() }
      let moved=c[3]=='animal' && j.routeTo && Math.hypot(c[0]+0.5-j.routeTo[0],c[2]+0.5-j.routeTo[2])>4
      if (j.walking && (Date.now()-j.progress>6000 || (moved && Date.now()-j.walkAt>2000))) {
        if (j.routeTo) j.triedFeet[j.routeTo.map(v=>Math.floor(v)).join(',')]=1
        companionHubTry(()=>e.controller.cancelUserTask())
        j.walking=false; j.progress=Date.now(); j.routeTo=null
      }
      if (Date.now() - j.walkFrom > 25000) { companionHubSunStopWalk(e,j); j.skip[key] = 1; companionHubFarmNote(j, '일부 작업 대상에 닿지 않음'); return true }
      if (companionHubGoXZ && (!j.walking || (companionHubBusy(e) === false && Date.now() - (j.walkAt || 0) > 3000))) {
        j.walking = true; j.walkAt = Date.now()
        companionHubTry(() => companionHubApproach(e,j,c[0],c[3]=='fruit' ? Math.min(c[1],Math.floor(e.y)+1) : c[1]+(c[3]=='land'?1:0),c[2]))
      }
      return true
    }
    if (j.walking) { companionHubTry(() => e.controller.cancelUserTask()); j.walking = false }
    // everything in reach now (up to 8 spots a step), the nearest first
    let k = 0
    for (let i = 0; i < j.cells.length && k < (j.refill?1:8); i++) {
      let q = j.cells[i], key = companionHubFarmKey(q)
      if (j.refill && q[4]!=c[4]) continue
      if (j.skip[key]) continue
      companionHubSunRefresh(e,j,q)
      let s2 = Math.sqrt((q[0] + 0.5 - e.x) * (q[0] + 0.5 - e.x) + (q[2] + 0.5 - e.z) * (q[2] + 0.5 - e.z)), u2 = q[1] - e.y
      if (q[3]=='animal' ? companionHubDist(e,q[4])>4.5 || !e.hasLineOfSight(q[4]) : !(s2 <= 4.5 && u2 >= -4 && u2 <= (q[3] == 'fruit' ? 10 : 4))) continue
      if (j.skip[q[0] + ',' + q[1] + ',' + q[2] + ',plant'] && q[3] == 'land') { let jobs0 = j.jobs; j.jobs = jobs0.filter(x2 => x2 != 'plant'); companionHubTry(() => companionHubFarmDo(server, e, j, q)); j.jobs = jobs0 }
      else if (!companionHubTry(() => {
        if (companionHubFarmNeeds(e,j,q)) companionHubFarmDo(server,e,j,q)
        return true
      })) companionHubFarmNote(j,'작업 처리 실패')
      j.skip[key] = 1
      k++
    }
    if (k) { let a = companionHubFaceAngles(e, c[0] + 0.5, c[1] + 0.8, c[2] + 0.5); companionHubTurn(e, a[0], a[1], 40); companionHubTry(() => e.swing(companionHubTry(() => Java.loadClass('net.minecraft.world.InteractionHand').MAIN_HAND))) }
    return true
  })
}
function companionHubFarmStop(server, name) {
  let n = String(name).toLowerCase()
  companionHubFarms = companionHubFarms.filter(j => j.name.toLowerCase() != n || companionHubFarmEnd(server, j, 'stopped'))
}

// v0.52.0: "unpack <item> [n]" (out of the backpack into the pockets - for the mod's own crafting / smelting / placing,
// which only sees the pockets) and "pack <item|all> [n]" (pockets -> backpack)
function companionHubPackOp(server, op) {
  let e = companionHubByName(server, op.name)
  let ev = { kind: 'backpack', name: String(op.name), state: String(op.op), op: Number(op.id), items: {} }
  if (!e) { ev.reason = 'companion not found'; companionHubEvent(ev); return }
  if (!companionHubPackInv(e)) { ev.reason = companionHubPackWorn(e) ? 'cannot open the backpack' : 'no backpack on its back'; companionHubEvent(ev); return }
  ;(op.items || []).forEach(it => {
    let want = String(it[0] || '').toLowerCase().replace('minecraft:', ''), n = Math.max(1, Number(it[1]) || 64)
    if (String(op.op) == 'unpack') {
      companionHubPackTake(e, want == 'all' ? (st => true) : want, want == 'all' ? 2304 : n).forEach(x => {
        let id = companionHubShort(x.id), c = Number(x.count)
        companionHubPut(e, [x])
        ev.items[id] = (ev.items[id] || 0) + c
      })
    } else {
      let inv = companionHubTry(() => e.getLivingInventory()), left = want == 'all' ? 1e9 : n
      for (let i = 0; inv && i < inv.main.size() && left > 0; i++) {
        let st = companionHubTry(() => inv.main.get(i))
        if (!st || st.isEmpty() || companionHubIsPack(st)) continue
        let id = companionHubShort(st.id)
        if (want == 'all' ? (companionHubPackKeep.test(id) || companionHubTry(() => st.isEdible()) === true) : !(id == want || id.endsWith('_' + want))) continue
        let part = st.copy(); let k = Math.min(left, Number(st.count)); part.setCount(k)
        let rest = companionHubPackStore(e, part), back = rest ? Number(rest.count) : 0
        if (back >= k) continue
        st.shrink(k - back); left -= k - back
        ev.items[id] = (ev.items[id] || 0) + k - back
      }
    }
  })
  ev.ok = Object.keys(ev.items).length > 0
  if (!ev.ok) ev.reason = String(op.op) == 'unpack' ? 'not in the backpack' : 'nothing went in (full, or not in the pockets)'
  companionHubEvent(ev)
}
let companionHubBanks = []
let companionHubBankSpots = {}
let companionHubBankRing = null
function companionHubBankApi() {
  return companionHubTry(() => Java.loadClass('dev.ithundxr.createnumismatics.Numismatics').BANK) || null
}
function companionHubBankStart(server, op) {
  let e = companionHubByName(server, op.name)
  if (!e) { companionHubEvent({ kind: 'bank', ok: false, name: String(op.name), reason: 'not found', op: Number(op.id) }); return }
  let name = companionHubName(e)
  companionHubBanks = companionHubBanks.filter(j => j.name.toLowerCase() != name.toLowerCase())
  companionHubBanks.push({ id: Number(op.id), name: name, state: 'find', r: 0, spot: null, walking: false, walkFrom: 0, started: Date.now() })
}
function companionHubBankEnd(server, j, ok, reason, info) {
  let e = companionHubByName(server, j.name)
  if (e && j.walking) companionHubTry(() => e.controller.cancelUserTask())
  let ev = { kind: 'bank', ok: ok, name: j.name, reason: reason || '', op: j.id }
  if (info) Object.keys(info).forEach(k => { ev[k] = info[k] })
  if (j.spot) { ev.x = j.spot[0]; ev.y = j.spot[1]; ev.z = j.spot[2] }
  companionHubEvent(ev)
  if (ok) companionHubTell(server, '§7[허브] ' + j.name + ': 은행 터미널에 동전 입금 ← ' + companionHubList2(info.coins) + ' (¤' + info.spurs + ')§r')
  return false
}
function companionHubIsBank(level, x, y, z) {
  return /bank_terminal$/.test(companionHubTry(() => String(level.getBlock(x, y, z).id)) || '')
}
function companionHubBankCoins(e) {
  // [stack, coin] for every numismatics coin in the pockets
  let out = []
  companionHubStacks(e).forEach(st => {
    if (!st || st.isEmpty()) return
    let c = companionHubTry(() => st.getItem().coin)
    if (c && companionHubTry(() => Number(c.value)) > 0) out.push([st, c])
  })
  return out
}
function companionHubBankTick(server) {
  companionHubBanks = companionHubBanks.filter(j => {
    let e = companionHubByName(server, j.name)
    if (!e) return companionHubBankEnd(server, j, false, 'companion not found')
    if (Date.now() - j.started > 180000) return companionHubBankEnd(server, j, false, 'took too long')
    let level = e.level, dim = companionHubDim(e)
    if (j.state == 'find') {
      if (!companionHubBankApi()) return companionHubBankEnd(server, j, false, 'no bank in this game (Create: Numismatics is not there)')
      if (!j.unpacked) { j.unpacked = true; companionHubTry(() => companionHubPut(e, companionHubPackTake(e, st => Boolean(companionHubTry(() => st.getItem().coin)), 2304))) }   // v0.52.0
      if (!companionHubBankCoins(e).length) return companionHubBankEnd(server, j, false, 'no coins in the pockets')
      // a terminal seen before (nearest one still standing, within 48)
      if (!j.r) {
        let best = null, bd = 48 * 48
        Object.keys(companionHubBankSpots).forEach(k => {
          let p = companionHubBankSpots[k]
          if (p[3] != dim) return
          let d = (p[0] - e.x) * (p[0] - e.x) + (p[2] - e.z) * (p[2] - e.z)
          if (d >= bd) return
          if (!companionHubIsBank(level, p[0], p[1], p[2])) { delete companionHubBankSpots[k]; return }
          best = p; bd = d
        })
        if (best) { j.spot = best; j.state = 'walk'; j.walkFrom = Date.now(); return true }
      }
      if (!companionHubBankRing) {
        companionHubBankRing = []
        for (let dx = -32; dx <= 32; dx++) for (let dz = -32; dz <= 32; dz++) if (dx * dx + dz * dz <= 1024) companionHubBankRing.push([dx, dz, dx * dx + dz * dz])
        companionHubBankRing.sort((a, b) => a[2] - b[2])
      }
      if (!j.base) j.base = [Math.floor(e.x), Math.floor(e.y), Math.floor(e.z)]
      let stop = Math.min(companionHubBankRing.length, j.r + 350)
      for (; j.r < stop; j.r++) {
        let x = j.base[0] + companionHubBankRing[j.r][0], z = j.base[2] + companionHubBankRing[j.r][1]
        for (let dy = -4; dy <= 5; dy++) {
          if (!companionHubIsBank(level, x, j.base[1] + dy, z)) continue
          j.spot = [x, j.base[1] + dy, z, dim]
          companionHubBankSpots[dim + '|' + x + ',' + (j.base[1] + dy) + ',' + z] = j.spot
          j.state = 'walk'; j.walkFrom = Date.now()
          return true
        }
      }
      if (j.r >= companionHubBankRing.length) return companionHubBankEnd(server, j, false, 'no bank terminal within 32 blocks')
      return true
    }
    let t = j.spot
    let dx = e.x - (t[0] + 0.5), dy = e.y - t[1], dz = e.z - (t[2] + 0.5)
    let dist = Math.sqrt(dx * dx + dz * dz)
    if (dist > 3 || Math.abs(dy) > 3) {
      if (Date.now() - j.walkFrom > 60000) return companionHubBankEnd(server, j, false, 'could not reach the bank terminal (' + Math.round(dist) + ' blocks)')
      if (companionHubGoXZ && (!j.walking || (companionHubBusy(e) === false && Date.now() - (j.walkAt || 0) > 4000))) {
        let al = dist || 1, sx = Math.round(dx / al), sz = Math.round(dz / al)
        if (!sx && !sz) sx = 1
        j.walking = true; j.walkAt = Date.now()
        companionHubTry(() => { let task = new companionHubGoXZ(t[0] + sx, t[2] + sz); companionHubSoftWalk(e, task); e.controller.runUserTask(task) })
      }
      return true
    }
    if (j.walking) { companionHubTry(() => e.controller.cancelUserTask()); j.walking = false }
    if (!companionHubIsBank(level, t[0], t[1], t[2])) return companionHubBankEnd(server, j, false, 'the bank terminal is gone')
    let a = companionHubFaceAngles(e, t[0] + 0.5, t[1] + 0.5, t[2] + 0.5)
    companionHubTurn(e, a[0], a[1], 60)
    let owner = companionHubOwner(server)
    let bank = companionHubBankApi()
    let acct = owner && bank ? companionHubTry(() => bank.getAccount(owner)) : null
    if (!acct) return companionHubBankEnd(server, j, false, owner ? 'the owner has no bank account' : 'the owner is not in the game')
    let coins = {}, spurs = 0
    companionHubBankCoins(e).forEach(pair => {
      let st = pair[0], n = Number(st.count), v = Number(pair[1].value) * n
      let id = companionHubShort(String(st.id))
      if (companionHubTry(() => { acct.deposit(v); return true }) !== true) return
      companionHubTry(() => st.shrink(n))
      coins[id] = (coins[id] || 0) + n; spurs += v
    })
    if (!spurs) return companionHubBankEnd(server, j, false, 'no coins went in')
    companionHubTry(() => server.runCommandSilent('execute in ' + dim + ' run playsound minecraft:block.chain.place block @a ' + (t[0] + 0.5) + ' ' + (t[1] + 0.5) + ' ' + (t[2] + 0.5) + ' 0.8 1.4'))
    return companionHubBankEnd(server, j, true, '', { coins: coins, spurs: spurs, balance: companionHubTry(() => Number(acct.getBalance())) })
  })
}
let companionHubSafeRes = null, companionHubSafeSrc = ''
function companionHubSafeMob(e) {
  let src = JSON.stringify(companionHubCfg.protectMobs || [])
  if (src != companionHubSafeSrc) { companionHubSafeSrc = src; companionHubSafeRes = companionHubStrs(companionHubCfg.protectMobs || []).map(r => companionHubTry(() => new RegExp(r))).filter(Boolean) }
  if (!companionHubSafeRes || !companionHubSafeRes.length || !e) return false
  let t = String(companionHubTry(() => e.type) || '')
  return companionHubSafeRes.some(r => r.test(t))
}
let companionHubSafeMod = null
function companionHubCalmMob(e) {
  let A = Java.loadClass('net.minecraft.world.entity.ai.attributes.Attributes')
  let inst = companionHubTry(() => e.getAttribute(A.ATTACK_DAMAGE))
  if (!inst) return false
  let UUIDc = Java.loadClass('java.util.UUID')
  let id = UUIDc.fromString('6c0a8a1e-2f43-4d7e-9a51-3e5d1c0b7a42')
  if (companionHubTry(() => inst.getModifier(id)) ) return false
  if (!companionHubSafeMod) {
    let AM = Java.loadClass('net.minecraft.world.entity.ai.attributes.AttributeModifier')
    let OP = Java.loadClass('net.minecraft.world.entity.ai.attributes.AttributeModifier$Operation')
    companionHubSafeMod = new AM(id, 'companion hub: ranch animal', -1.0, OP.MULTIPLY_TOTAL)
  }
  companionHubTry(() => inst.addTransientModifier(companionHubSafeMod))
  return true
}
companionHubOnTick('ranch mobs', event => {
  if (companionHubTicks % 40 != 13 || !(companionHubCfg.protectMobs || []).length) return
  let p = companionHubOwner(event.server)
  if (!p || companionHubDim(p) == companionHubCavern) return
  let n = 0
  companionHubTry(() => p.level.getEntitiesWithin(p.boundingBox.inflate(64)).forEach(e => { if (companionHubSafeMob(e) && companionHubCalmMob(e)) n++ }))
  if (n) companionHubEvent({ kind: 'ranchCalm', n: n })
})
function companionHubNamed(e) {
  return companionHubTry(()=>e.hasCustomName())===true || companionHubTry(()=>e.getCustomName()!=null)===true || companionHubTry(()=>e.customName!=null)===true
}
function companionHubFarmAnimal(e) {
  if (!e || String(e.type)=='player2npc:aicompanion' || companionHubTry(()=>!!e.player)) return false
  if (companionHubNamed(e) || /(?:^|[:_])(?:cow|sheep|pig|chicken|rabbit|mooshroom|horse|donkey|mule|goat|llama|camel|bee|duck|yak|alpaca|turkey)$/.test(String(e.type))) return true
  return companionHubTry(()=>global.checkEntityTag(e,'society:husbandry_animal') || global.checkEntityTag(e,'society:pet_animal'))===true
}
function companionHubIsPet(e) {
  if (!e) return false
  if (companionHubSafeMob(e)) return true
  if (companionHubTry(() => Boolean(e.isTame())) === true) return true
  if (companionHubTry(() => Boolean(e.isTamed())) === true) return true
  return companionHubTry(() => e.getOwnerUUID() != null) === true
}
let companionHubTagWatch = null
function companionHubTagName(p) {
  let hands = [companionHubTry(() => p.mainHandItem), companionHubTry(() => p.getOffhandItem())]
  for (let i = 0; i < 2; i++) {
    let st = hands[i]
    if (st && String(companionHubTry(() => st.id)) == 'minecraft:name_tag' && companionHubTry(() => Boolean(st.hasCustomHoverName())) === true) return companionHubTry(() => String(st.getHoverName().getString())) || ''
  }
  return ''
}
companionHubOnTick('name tag', event => {
  if (companionHubTicks % 2 != 1 || companionHubCfg.nameReact === false) return
  let p = companionHubOwner(event.server)
  if (!p) { companionHubTagWatch = null; return }
  let w = companionHubTagWatch, tag = companionHubTagName(p), dim = companionHubDim(p)
  if (w && (w.dim != dim || (!tag && Date.now() > w.until))) w = companionHubTagWatch = null
  if (!w && !tag) return
  if (!w) w = companionHubTagWatch = { dim: dim, seen: {}, tags: {}, until: 0 }
  if (tag) { w.until = Date.now() + 1500; w.tags[tag] = w.until }
  companionHubTry(() => p.level.getEntitiesWithin(p.boundingBox.inflate(8)).forEach(m => {
    let type = String(m.type)
    if (companionHubTry(() => Boolean(m.living)) !== true || companionHubTry(() => Boolean(m.player)) === true || type == 'player2npc:aicompanion' || type == 'minecraft:armor_stand') return
    let id = companionHubUuid(m)
    if (!id) return
    let now = companionHubTry(() => String(m.getCustomName().getString())) || '', was = w.seen[id]
    w.seen[id] = now
    if (was === undefined || was == now || !now || !(w.tags[now] >= Date.now())) return
    companionHubEvent({ kind: 'named', mob: companionHubShort(type), called: now, was: was, baby: companionHubTry(() => Boolean(m.isBaby())) === true, pet: companionHubIsPet(m), x: Math.floor(m.x), y: Math.floor(m.y), z: Math.floor(m.z), dim: dim })
  }))
})
let companionHubPetNoteAt = {}
if (typeof EntityEvents != 'undefined' && EntityEvents.hurt) {
  EntityEvents.hurt(event => {
    let stop = false   // v0.61.6: cancel() throws - called after the try, not inside it
    try {
      let target = event.entity
      let src = event.source
      let by = companionHubTry(() => src.getEntity()) || companionHubTry(() => src.actual)
      if (!by || !target) return
      let byC = String(by.type) == 'player2npc:aicompanion', tC = String(target.type) == 'player2npc:aicompanion'
      let farm=byC && companionHubFarmAnimal(target)
      if (!farm && companionHubCfg.protectPets === false) return
      if (farm || (byC && companionHubIsPet(target))) {
        stop = true
        if (farm) companionHubTry(()=>by.controller.cancelUserTask())
        let name = companionHubName(by), key = name.toLowerCase()
        if (Date.now() - (companionHubPetNoteAt[key] || 0) > 120000) {
          companionHubPetNoteAt[key] = Date.now()
          companionHubEvent({ kind: 'pet', name: name, pet: companionHubShort(String(target.type)), x: Math.floor(target.x), y: Math.floor(target.y), z: Math.floor(target.z) })
        }
        return
      }
      if (tC && companionHubIsPet(by)) stop = true
      // v0.58.0: the player hits a companion -> it turns round at once; the hub hears one 'poke' per burst of hits
      if (tC && companionHubCfg.pokeReact !== false && companionHubTry(() => Boolean(by.player)) === true) companionHubTry(() => companionHubPoked(target, by, event))
      // v0.32: guard - a monster hits the player (or the player hits one): free / following companions near jump in
      if (companionHubCfg.guard !== false && !byC && !tC) {
        let tP = companionHubTry(() => Boolean(target.player)) === true, bP = companionHubTry(() => Boolean(by.player)) === true
        if (tP && !bP && companionHubHostile(by)) companionHubTry(() => companionHubGuard(target.server || by.server, target, by))
        else if (bP && !tP && companionHubHostile(target)) companionHubTry(() => companionHubGuard(by.server || target.server, by, target))
      }
    } catch (err) {} finally { if (stop) event.cancel() }   // finally: also after a return inside the try
  })
}
let companionHubHitBack = {}, companionHubDefenseOwn = false
function companionHubField(o, n) { let f = o.getClass().getDeclaredField(n); f.setAccessible(true); return f }
function companionHubDefense(e) {
  let run = e.controller.getTaskRunner(), l = companionHubField(run, 'chains').get(run)
  for (let i = 0; i < l.size(); i++) if (String(l.get(i).getName()) == 'Player Defense') return l.get(i)
  return null
}
function companionHubDefenseOff(e) {
  let c = companionHubDefense(e)
  companionHubField(c, 'damageTargets').get(c).clear()
  companionHubField(c, 'currentlyAttackingPlayer').set(c, null)
}
function companionHubDefenseOn(e, p) {
  let c = companionHubDefense(e), who = String(p.getName().getString())
  let t = companionHubField(c, 'damageTargets').get(c).get(who)
  if (!t) return false
  companionHubField(t, 'attacking').setBoolean(t, true)
  companionHubField(t, 'forgetAttackTimer').get(t).reset()
  companionHubField(c, 'currentlyAttackingPlayer').set(c, who)
  return true
}
function companionHubDefending(e) {
  return companionHubTry(() => String(e.controller.getTaskRunner().getCurrentTaskChain().getName())) == 'Player Defense'
}
function companionHubHitBackMax() { let n = Number(companionHubCfg.hitBackStrikes); return n >= 0 ? n : 2 }
function companionHubHitTaken(e, p) {
  let key = companionHubName(e).toLowerCase(), now = Date.now()
  if (companionHubMatchBusy(key)) return
  let h = companionHubHitBack[key] || (companionHubHitBack[key] = { name: companionHubName(e), n: 0, last: 0, fight: null })
  if (h.fight || now - h.last < 450) return
  let slip = false
  companionHubTry(() => p.level.getEntitiesWithin(p.boundingBox.inflate(6)).forEach(m => { if (companionHubHostile(m) && companionHubTry(() => m.isAlive()) !== false) slip = true }))
  if (slip) return
  if (now - h.last > 6000) h.n = 0
  h.n++
  h.last = now
  if (!companionHubDefenseOwn || !companionHubHitBackMax() || h.n < Math.max(1, Number(companionHubCfg.hitBackHits) || 3)) return
  h.n = 0
  if (companionHubTry(() => companionHubDefenseOn(e, p)) === true) h.fight = { n: 0, at: now, last: 0, done: false }
}
// true = this strike of a companion on the player does not land
function companionHubStrike(e, p, dmg) {
  let key = companionHubName(e).toLowerCase(), now = Date.now()
  if (companionHubMatchBusy(key) || !companionHubDefending(e)) return false
  let h = companionHubHitBack[key] || (companionHubHitBack[key] = { name: companionHubName(e), n: 0, last: 0, fight: null })
  if (!h.fight && now < (h.peace || 0)) return true   // over, even if the mod's own fight could not be ended
  let f = h.fight || (h.fight = { n: 0, at: now, last: 0, done: false })
  if (now - f.last < 450) return f.done
  if (f.done || f.n >= companionHubHitBackMax() || Number(p.getHealth()) - (Number(dmg) || 0) < 6) { f.done = true; return true }
  f.n++
  f.last = now
  if (f.n >= companionHubHitBackMax()) f.done = true
  return false
}
if (typeof EntityEvents != 'undefined' && EntityEvents.hurt) {
  EntityEvents.hurt(event => {
    let stop = false
    try {
      let t = event.entity, by = companionHubTry(() => event.source.getEntity()) || companionHubTry(() => event.source.actual)
      if (!t || !by) return
      if (String(t.type) == 'player2npc:aicompanion') { if (companionHubTry(() => Boolean(by.player)) === true) companionHubHitTaken(t, by) }
      else if (String(by.type) == 'player2npc:aicompanion' && companionHubTry(() => Boolean(t.player)) === true) stop = companionHubStrike(by, t, companionHubTry(() => event.getDamage())) === true
    } catch (err) {} finally { if (stop) event.cancel() }
  })
}
companionHubOnTick('hit back', event => {
  if (companionHubTicks % 4 != 1) return
  if (!companionHubDefenseOwn && companionHubTicks % 40 == 1) {
    let e = companionHubCompanions(event.server)[0]
    // the mod's own count never gets there; it is one value for all companions
    if (e) companionHubTry(() => {
      let c = companionHubDefense(e)
      companionHubField(c, 'HITS_BEFORE_RETALIATION').setInt(null, 1000000)
      companionHubField(c, 'HITS_BEFORE_RETALIATION_LOW_HEALTH').setInt(null, 1000000)
      companionHubDefenseOwn = true
      companionHubEvent({ kind: 'hitBackReady' })
    })
  }
  let now = Date.now()
  Object.keys(companionHubHitBack).forEach(key => {
    let h = companionHubHitBack[key], f = h.fight
    if (!f) return
    let e = companionHubByName(event.server, h.name), p = companionHubOwner(event.server)
    if (e && p && !f.done && now - f.at < 6000 && companionHubDim(e) == companionHubDim(p) && companionHubDist(e, p) < 10 && Number(p.getHealth()) >= 6) return
    h.fight = null
    h.n = 0
    h.peace = now + 30000
    if (e) companionHubTry(() => companionHubDefenseOff(e))
    if (f.n) companionHubEvent({ kind: 'hitBack', name: h.name, n: f.n })
  })
})
let companionHubPokes = {}
function companionHubPoked(target, by, event) {
  let name = companionHubName(target), key = name.toLowerCase(), now = Date.now()
  let p = companionHubPokes[key]
  if (!p) p = companionHubPokes[key] = { name: name, n: 0, first: now, last: now, dmg: 0, item: '' }
  p.n++
  p.last = now
  p.dmg += companionHubTry(() => Number(event.getDamage())) || 0
  let it = companionHubTry(() => companionHubShort(String(by.mainHandItem.id)))
  if (it) p.item = it
  companionHubTry(() => { let dx = by.x - target.x, dz = by.z - target.z; companionHubYaw(target, Math.atan2(-dx, dz) * 180 / companionHubPi) })
}
companionHubOnTick('pokes', event => {
  if (companionHubTicks % 5 != 2) return
  let now = Date.now()
  Object.keys(companionHubPokes).forEach(key => {
    let p = companionHubPokes[key]
    if (now - p.last < 900) return
    delete companionHubPokes[key]
    let e = companionHubByName(event.server, p.name)
    let hp = e ? companionHubTry(() => Number(e.getHealth())) : null, max = e ? companionHubTry(() => Number(e.getMaxHealth())) : null
    companionHubEvent({ kind: 'poke', name: p.name, n: p.n, dmg: Math.round(p.dmg * 10) / 10, item: p.item || 'air', hp: hp === null ? -1 : Math.round(hp), max: max === null ? 20 : Math.round(max), ms: p.last - p.first })
  })
})
let companionHubOwnSnap = {}, companionHubOwnInv = null, companionHubOwnAcc = {}
function companionHubOwnDiff(a, b) {
  let out = {}
  Object.keys(a).forEach(k => { let d = (a[k] || 0) - (b[k] || 0); if (d > 0) out[k] = d })
  return out
}
companionHubOnTick('own chests', event => {
  if (companionHubTicks % 20 != 11) return
  let now = Date.now()
  Object.keys(companionHubOwnAcc).forEach(k => {
    let a = companionHubOwnAcc[k]
    if (now - a.last < 3000) return
    delete companionHubOwnAcc[k]
    if (Object.keys(a.took).length || Object.keys(a.put).length) companionHubEvent({ kind: 'ownChest', owner: a.owner, took: a.took, put: a.put, x: a.x, y: a.y, z: a.z })
  })
  let own = companionHubArr(companionHubCfg.ownChests)
  if (companionHubCfg.ownNotice === false || !own.length) { companionHubOwnSnap = {}; companionHubOwnInv = null; return }
  let players = companionHubTry(() => event.server.getPlayerList().getPlayers())
  if (!players || players.size() == 0) return
  let p = players.get(0), level = p.level
  let inv = {}
  companionHubTry(() => p.inventory.allItems.forEach(st => { if (!st || st.isEmpty()) return; let id = companionHubShort(String(st.id)); inv[id] = (inv[id] || 0) + Number(st.count) }))
  let chests = (companionHubTry(() => companionHubChests(level, Number(p.x), Number(p.y), Number(p.z), 8)) || [])
  let seen = {}
  chests.forEach(c => {
    let o = own.find(o => Math.abs(o[0] - c.x) <= 1 && o[1] == c.y && Math.abs(o[2] - c.z) <= 1)
    if (!o) return
    let key = c.x + ',' + c.y + ',' + c.z
    seen[key] = 1
    let cnt = (companionHubTry(() => companionHubChestCounts(c.be)) || { items: {} }).items
    let old = companionHubOwnSnap[key]
    companionHubOwnSnap[key] = cnt
    if (!old || !companionHubOwnInv) return
    let lost = companionHubOwnDiff(old, cnt), got = companionHubOwnDiff(cnt, old)
    let pGot = companionHubOwnDiff(inv, companionHubOwnInv), pLost = companionHubOwnDiff(companionHubOwnInv, inv)
    let took = {}, put = {}
    Object.keys(lost).forEach(k => { let n = Math.min(lost[k], pGot[k] || 0); if (n > 0) took[k] = n })
    Object.keys(got).forEach(k => { let n = Math.min(got[k], pLost[k] || 0); if (n > 0) put[k] = n })
    if (!Object.keys(took).length && !Object.keys(put).length) return
    let ak = String(o[3]).toLowerCase()
    let a = companionHubOwnAcc[ak] || (companionHubOwnAcc[ak] = { owner: String(o[3]), took: {}, put: {}, x: c.x, y: c.y, z: c.z, last: now })
    Object.keys(took).forEach(k => { a.took[k] = (a.took[k] || 0) + took[k] })
    Object.keys(put).forEach(k => { a.put[k] = (a.put[k] || 0) + put[k] })
    a.last = now
  })
  Object.keys(companionHubOwnSnap).forEach(k => { if (!seen[k]) delete companionHubOwnSnap[k] })
  companionHubOwnInv = inv
})
// v0.58.0: kills, only while the hub counts them for a hunting contest (cfg countKills)
EntityEvents.death(event => {
  try {
    if (!companionHubCfg.countKills) return
    let e = event.entity
    if (!e || companionHubTry(() => Boolean(e.player)) === true || String(e.type) == 'player2npc:aicompanion') return
    let by = companionHubTry(() => event.source.getEntity())
    if (!by) return
    let bP = companionHubTry(() => Boolean(by.player)) === true, bC = String(by.type) == 'player2npc:aicompanion'
    if (!bP && !bC) return
    companionHubEvent({ kind: 'kill', by: bP ? String(by.username) : companionHubName(by), player: bP, mob: companionHubShort(String(e.type)), hostile: companionHubTry(() => companionHubHostile(e)) === true })
  } catch (err) {}
})
// v0.32: 2026-11-27 a burning zombie on the player at the base and pillagers at the door: the companions only talked
// about it. Now a monster that hits the player (or that the player hits) is fought at once by the companions within
// guardRange of the player that are free or following - never one on a job (mining, a chest, a build). PlayerEngine's
// KillEntityTask does the fighting; afterwards a follower follows again. No model call; the hub hears how it ended.
let companionHubKillCls = null
try { companionHubKillCls = Java.loadClass('com.player2.playerengine.tasks.entity.KillEntityTask') } catch (e) {}
let companionHubGuards = []
function companionHubHostile(e) {
  if (!e) return false
  if (companionHubTry(() => Boolean(e.player)) === true || String(e.type) == 'player2npc:aicompanion' || companionHubIsPet(e) || companionHubFarmAnimal(e)) return false
  let cat = companionHubTry(() => String(e.getType().getCategory().getName()))
  if (cat && cat != 'null' && cat != 'undefined') return cat == 'monster'
  return /zombie|skeleton|creeper|spider|pillager|vindicator|evoker|witch|husk|stray|drowned|phantom|slime|magma_cube|blaze|ravager|vex|silverfish|endermite|guardian|hoglin|zoglin|piglin_brute|warden|wither_skeleton|shulker/.test(String(e.type))
}
function companionHubGuardFree(e) {
  if (companionHubHandsBusy(companionHubName(e))) return null
  let cur = companionHubTry(() => e.controller.getUserTaskChain().getCurrentTask())
  if (!cur) return { follow: false }
  if (companionHubFollowCls && companionHubTry(() => cur instanceof companionHubFollowCls) === true) return { follow: true }
  if (companionHubKillCls && companionHubTry(() => cur instanceof companionHubKillCls) === true) return null
  let n = companionHubTry(() => String(cur.getClass().getSimpleName())) || String(cur.constructor && cur.constructor.name || '')
  if (/Idle|LookAt|Wander|GetToXZ/.test(n)) return { follow: false }
  return null
}
function companionHubGuard(server, player, mob) {
  if (!companionHubKillCls || !server || !player || !mob) return 0
  // KillEntityTask paths to the target even after it flies away. Leave phantoms
  // to the mod's own close-range defense, including during a swoop.
  if (companionHubShort(String(mob.type)) == 'phantom') return 0
  if (companionHubTry(() => mob.isAlive()) === false) return 0
  let range = Math.max(4, Math.min(48, Number(companionHubCfg.guardRange || 16)))
  let n = 0
  companionHubCompanions(server).forEach(e => {
    let name = companionHubName(e)
    if (!name || companionHubGuards.some(g => g.name == name)) return
    if (companionHubDist(e, player) > range || companionHubDist(e, mob) > range + 8) return
    let free = companionHubGuardFree(e)
    if (!free) return
    let t = new companionHubKillCls(mob)
    if (companionHubTry(() => { e.controller.runUserTask(t); return true }) !== true) return
    companionHubGuards.push({ name: name, mob: mob, task: t, follow: free.follow ? String(player.username) : '', until: Date.now() + 30000 })
    companionHubEvent({ kind: 'guard', name: name, mob: companionHubShort(String(mob.type)), state: 'start' })
    n++
  })
  return n
}
function companionHubGuardTick(server) {
  if (!companionHubGuards.length) return
  companionHubGuards = companionHubGuards.filter(g => {
    let e = companionHubByName(server, g.name)
    if (!e) return false
    let dead = companionHubTry(() => g.mob.isAlive()) === false || companionHubTry(() => g.mob.isRemoved()) === true
    let far = companionHubDist(e, g.mob) > 40
    if (!dead && !far && Date.now() < g.until) return true
    let cur = companionHubTry(() => e.controller.getUserTaskChain().getCurrentTask())
    let mine=cur && (cur===g.task || companionHubTry(()=>cur.equals(g.task)))
    if (mine) companionHubTry(() => e.controller.cancelUserTask())
    if (g.follow && (!cur || mine) && !companionHubHandsBusy(g.name) && !companionHubCompany(g.name.toLowerCase())) companionHubFollowAgain(e,g.follow)
    companionHubEvent({ kind: 'guard', name: g.name, mob: companionHubShort(String(g.mob.type)), state: dead ? 'won' : 'gave up' })
    return false
  })
}
// v0.32: the hub's line above the hotbar ("Steve 2/4 smelt raw_iron · ALEX 1/3 …"): plan progress of the companions
function companionHubBarTick(server) {
  let t = String(companionHubCfg.progress || '')
  if (!t || companionHubCfg.progressBar === false) return
  let o = companionHubOwner(server)
  if (!o) return
  if (companionHubTry(() => { o.setStatusMessage(Text.of(t)); return true }) === true) return
  companionHubTry(() => o.displayClientMessage(Text.of(t), true))
}

// v0.33: experience and enchanting. Companions have no experience of their own in the mod: an orb only flies to a
// player, a mob a companion kills drops none (no player hit it), and under Forge ores broken by a companion drop
// none either. The script keeps their points instead: kills (the mob's own reward), ore drops that land in their
// pockets (vanilla amounts), orbs lying next to them with no player near, and levels the player gives them
// (op xpGive, chat !레벨). Saved per world in kubejs/${XP_NAME}. "enchant" (op) walks a companion to an enchanting
// table and enchants one of its items with its own levels and lapis, the way a player would (vanilla costs: the
// bookshelves around the table count, slot 1-3 needs that many lapis and takes that many levels).
let companionHubXp = null
let companionHubMendSum = {}   // v0.45: durability repaired by Mending per companion, reported every minute
let companionHubXpWorld = ''
let companionHubXpDirty = false
let companionHubXpLast = {}
let companionHubXpQuiet = {}
let companionHubXpTick2 = 0
let companionHubEnchHelper = null, companionHubRandCls = null, companionHubEnchRegs = null
try { companionHubEnchHelper = Java.loadClass('net.minecraft.world.item.enchantment.EnchantmentHelper') } catch (e) {}
try { companionHubRandCls = Java.loadClass('net.minecraft.util.RandomSource') } catch (e) {}
try { companionHubEnchRegs = Java.loadClass('net.minecraft.core.registries.BuiltInRegistries') } catch (e) {}
// vanilla experience per item that lands in the pockets (average of the block's drop, per item)
let companionHubOreXp = { coal: 1, diamond: 5, emerald: 5, lapis_lazuli: 0.6, redstone: 0.6, quartz: 3.5, nether_gold_ore: 0.5, gold_nugget: 0.1 }
function companionHubXpNeed(lv) { return lv >= 30 ? 112 + (lv - 30) * 9 : lv >= 15 ? 37 + (lv - 15) * 5 : 7 + lv * 2 }
function companionHubXpTotal(lv) {
  if (lv <= 16) return lv * lv + 6 * lv
  if (lv <= 31) return Math.floor(2.5 * lv * lv - 40.5 * lv + 360)
  return Math.floor(4.5 * lv * lv - 162.5 * lv + 2220)
}
function companionHubXpLevel(points) {
  let lv = 0
  while (lv < 1000 && companionHubXpTotal(lv + 1) <= points) lv++
  return lv
}
function companionHubXpLoad(server) {
  let w = companionHubWorldKey(server)
  if (companionHubXp && companionHubXpWorld == w) return companionHubXp
  companionHubXpWorld = w
  companionHubXp = {}
  let data = companionHubTry(() => JsonIO.read('kubejs/${XP_NAME}'))
  let worlds = data && data.worlds ? data.worlds : []
  companionHubTry(() => worlds.forEach(row => {
    if (String(row.world) != w || !row.xp) return
    row.xp.forEach(p => { companionHubXp[String(p[0]).toLowerCase()] = Math.max(0, Number(p[1]) || 0) })
  }))
  return companionHubXp
}
function companionHubXpSave(server) {
  if (!companionHubXpDirty || !companionHubXp) return
  companionHubXpDirty = false
  let data = companionHubTry(() => JsonIO.read('kubejs/${XP_NAME}'))
  let out = []
  companionHubTry(() => (data && data.worlds ? data.worlds : []).forEach(row => {
    if (String(row.world) == companionHubXpWorld) return
    let xp = []
    companionHubTry(() => row.xp.forEach(p => xp.push([String(p[0]), Number(p[1]) || 0])))
    out.push({ world: String(row.world), xp: xp })
  }))
  out.push({ world: companionHubXpWorld, xp: Object.keys(companionHubXp).map(k => [k, Math.round(companionHubXp[k])]) })
  companionHubTry(() => JsonIO.write('kubejs/${XP_NAME}', { worlds: out }))
}
function companionHubXpOf(server, name) {
  let xp = companionHubXpLoad(server)
  let pts = Number(xp[String(name).toLowerCase()]) || 0
  let lv = companionHubXpLevel(pts)
  return { points: Math.floor(pts), level: lv, into: Math.floor(pts - companionHubXpTotal(lv)), need: companionHubXpNeed(lv) }
}
let companionHubMendEnch = null
function companionHubMendable(st) {
  if (!st || companionHubTry(() => st.isEmpty()) !== false) return false
  if (companionHubTry(() => st.isDamaged()) !== true) return false
  if (!companionHubMendEnch) companionHubMendEnch = companionHubTry(() => Java.loadClass('net.minecraft.world.item.enchantment.Enchantments').MENDING)
  if (!companionHubMendEnch || !companionHubEnchHelper) return false
  return (companionHubTry(() => Number(companionHubEnchHelper.getItemEnchantmentLevel(companionHubMendEnch, st))) || 0) > 0
}
function companionHubMend(e, n) {
  if (companionHubCfg.companionMending === false || !(n > 0)) return { left: n, fixed: 0, items: [] }
  let inv = companionHubTry(() => e.getLivingInventory())
  let worn = []
  if (inv) {
    let mh = companionHubTry(() => inv.getMainHandStack())
    if (mh) worn.push(mh)
    ;[inv.offHand, inv.armor].forEach(list => {
      let m = list ? (companionHubTry(() => Number(list.size())) || 0) : 0
      for (let i = 0; i < m; i++) { let st = companionHubTry(() => list.get(i)); if (st) worn.push(st) }
    })
  }
  let left = n, fixed = 0, items = []
  for (let round = 0; round < 12 && left >= 0.5; round++) {
    let pick = worn.filter(companionHubMendable)
    if (!pick.length) pick = companionHubStacks(e).filter(companionHubMendable)
    if (!pick.length) break
    let st = pick[Math.floor(Math.random() * pick.length)]
    let ratio = companionHubTry(() => Number(st.getXpRepairRatio())) || 2
    let dmg = companionHubTry(() => Number(st.getDamageValue())) || 0
    let fix = Math.min(Math.floor(left * ratio), dmg)
    if (fix <= 0) break
    if (companionHubTry(() => { st.setDamageValue(dmg - fix); return true }) !== true) break
    left -= fix / ratio
    fixed += fix
    let id = companionHubShort(st.id)
    if (items.indexOf(id) < 0) items.push(id)
  }
  return { left: Math.max(0, left), fixed: fixed, items: items }
}
function companionHubXpAdd(server, e, n, why) {
  if (companionHubCfg.companionXp === false || !e || !(n > 0)) return
  let name = companionHubName(e), key = name.toLowerCase()
  if (!key) return
  if (why != 'from the player') {
    let m = companionHubMend(e, n)
    if (m.fixed > 0) {
      companionHubMendSum[key] = companionHubMendSum[key] || { fixed: 0, items: {} }
      companionHubMendSum[key].fixed += m.fixed
      m.items.forEach(id => { companionHubMendSum[key].items[id] = true })
    }
    n = m.left
    if (!(n > 0)) return
  }
  let xp = companionHubXpLoad(server)
  let before = companionHubXpLevel(Number(xp[key]) || 0)
  xp[key] = (Number(xp[key]) || 0) + n
  companionHubXpDirty = true
  let after = companionHubXpLevel(xp[key])
  if (after > before) {
    companionHubTry(() => server.runCommandSilent('execute in ' + companionHubDim(e) + ' run playsound minecraft:entity.player.levelup neutral @a ' + e.x.toFixed(1) + ' ' + e.y.toFixed(1) + ' ' + e.z.toFixed(1) + ' 0.6 1'))
    if (after % 5 == 0 || after >= 30) companionHubTell(server, '§7[허브] ' + name + ' 레벨 ' + after + '§r')
    companionHubEvent({ kind: 'xp', name: name, level: after, before: before, why: String(why || '') })
  }
}
// v0.45 (12-04 17:50 the game closed while Zuri fished): PlayerEngine's own fishing bobber has no renderer on the
// client, so the client crashes as soon as one is in sight ("entityrenderer is null"). It is stopped from appearing at
// all (also the ones saved in chunks); the hub does not run "fish" either. Switch: modFishing (cfg) lets it through.
if (typeof EntityEvents != 'undefined' && EntityEvents.spawned) {
  EntityEvents.spawned(event => {
    let stop = false   // v0.61.6: cancel() throws - called after the try, not inside it
    try {
      if (companionHubCfg.modFishing === true) return
      let e = event.entity
      if (!e || String(e.type) != 'playerengine:custom_fishing_bobber') return
      stop = true
      if (Date.now() - (companionHubBobberNote || 0) > 60000) { companionHubBobberNote = Date.now(); companionHubEvent({ kind: 'bobber', x: Math.floor(e.x), y: Math.floor(e.y), z: Math.floor(e.z) }) }
    } catch (err) {} finally { if (stop) event.cancel() }   // finally: also after a return inside the try
  })
}
let companionHubBobberNote = 0
// kills: the mob's own reward (or a guess by kind), only when a companion struck the last blow
EntityEvents.death(event => {
  try {
    if (companionHubCfg.companionXp === false) return
    let e = event.entity
    if (!e || companionHubTry(() => Boolean(e.player)) === true || String(e.type) == 'player2npc:aicompanion' || companionHubIsPet(e)) return
    let by = companionHubTry(() => event.source.getEntity()) || companionHubTry(() => event.source.actual)
    if (!by || String(by.type) != 'player2npc:aicompanion') return
    let n = companionHubTry(() => Number(e.getExperienceReward()))
    if (n === null || isNaN(n) || n < 0) {
      let t = String(e.type)
      n = /wither$|ender_dragon|warden|elder_guardian/.test(t) ? 50 : /blaze|evoker|ravager|piglin_brute/.test(t) ? 10 : companionHubHostile(e) ? 5 : /chicken|cow|pig|sheep|rabbit|horse|goat|fox|llama|mooshroom|cod|salmon|squid/.test(t) ? 2 : 1
    }
    companionHubXpAdd(e.server || event.server, by, n, 'kill ' + companionHubShort(String(e.type)))
  } catch (err) {}
})
// every 2 s: ore drops new in the pockets (not handed over), orbs next to a companion with no player near
function companionHubXpTick(server) {
  if (companionHubCfg.companionXp === false) return
  companionHubXpTick2++
  let p = companionHubOwner(server)
  companionHubCompanions(server).forEach(e => {
    let name = companionHubName(e), key = name.toLowerCase()
    if (!key) return
    // orbs: the ones the player is not standing at
    let box = companionHubTry(() => e.boundingBox) || companionHubTry(() => e.getBoundingBox())
    if (box) companionHubTry(() => e.level.getEntitiesWithin(box.inflate(2)).forEach(o => {
      if (String(o.type) != 'minecraft:experience_orb') return
      if (p && companionHubDist(o, p) < 6) return
      let v = companionHubTry(() => Number(o.getValue())) || 1
      if (companionHubTry(() => { o.discard(); return true }) === true) companionHubXpAdd(server, e, v, 'orb')
    }))
    let now = {}
    let c = companionHubCounts(e)
    Object.keys(companionHubOreXp).forEach(k => { now[k] = c[k] || 0 })
    let last = companionHubXpLast[key]
    companionHubXpLast[key] = now
    if (!last) return
    let handed = companionHubHandsBusy(name) || Date.now() < (companionHubXpQuiet[key] || 0) || companionHubGives.some(g => String(g.to).toLowerCase() == key)
    if (handed) return
    let add = 0
    Object.keys(now).forEach(k => { let d = now[k] - (last[k] || 0); if (d > 0 && d < 64) add += d * companionHubOreXp[k] })
    if (add > 0) companionHubXpAdd(server, e, add, 'mining')
  })
  if (companionHubXpTick2 % 5 == 0) companionHubXpSave(server)
  if (companionHubXpTick2 % 30 == 0) {
    Object.keys(companionHubMendSum).forEach(k => {
      let r = companionHubMendSum[k]
      if (r && r.fixed > 0) companionHubEvent({ kind: 'mend', name: k, fixed: r.fixed, items: Object.keys(r.items) })
    })
    companionHubMendSum = {}
  }
}
// the player gives some of their own levels to a companion (the points those levels are worth, from the top)
function companionHubXpGive(server, op) {
  let p = companionHubOwner(server), e = companionHubByName(server, op.to)
  if (!p || !e) { companionHubEvent({ kind: 'xpGive', to: String(op.to), ok: false, reason: !e ? 'not found' : 'no player' }); return }
  let have = companionHubTry(() => Number(p.experienceLevel)) || companionHubTry(() => Number(p.xpLevel)) || 0
  let n = Math.max(1, Math.min(have, Math.floor(Number(op.levels) || 1)))
  if (have <= 0) { companionHubEvent({ kind: 'xpGive', to: companionHubName(e), ok: false, reason: 'you have no levels' }); return }
  let pts = companionHubXpTotal(have) - companionHubXpTotal(have - n)
  if (companionHubTry(() => { p.giveExperienceLevels(-n); return true }) !== true) { companionHubEvent({ kind: 'xpGive', to: companionHubName(e), ok: false, reason: 'could not take your levels' }); return }
  let quiet = companionHubCfg.companionXp
  companionHubCfg.companionXp = true
  companionHubXpAdd(server, e, pts, 'from the player')
  companionHubCfg.companionXp = quiet
  let x = companionHubXpOf(server, companionHubName(e))
  companionHubTell(server, '§7[허브] ' + String(p.username) + ' → ' + companionHubName(e) + ': 레벨 ' + n + ' (이제 ' + x.level + ')§r')
  companionHubEvent({ kind: 'xpGive', to: companionHubName(e), ok: true, levels: n, level: x.level })
}

// enchanting tables: remembered when placed, looked for around the companion and the player
let companionHubEnchTables = []
function companionHubEnchAdd(dim, x, y, z) {
  if (companionHubEnchTables.some(t => t[0] == x && t[1] == y && t[2] == z && t[3] == dim)) return
  companionHubEnchTables.push([x, y, z, dim])
  if (companionHubEnchTables.length > 20) companionHubEnchTables.shift()
}
function companionHubEnchScan(level, c) {
  let dim = String(level.dimension), cx = Math.floor(c.x), cy = Math.floor(c.y), cz = Math.floor(c.z)
  for (let dx = -12; dx <= 12; dx++) for (let dz = -12; dz <= 12; dz++) for (let dy = -4; dy <= 4; dy++) {
    if (companionHubTry(() => String(level.getBlock(cx + dx, cy + dy, cz + dz).id)) == 'minecraft:enchanting_table') companionHubEnchAdd(dim, cx + dx, cy + dy, cz + dz)
  }
}
function companionHubEnchPick(server, e, at) {
  let level = e.level, dim = String(level.dimension)
  if (at) return { x: at[0], y: at[1], z: at[2] }
  companionHubEnchScan(level, e)
  let p = companionHubOwner(server)
  if (p && companionHubDim(p) == dim && companionHubDist(p, e) < 64) companionHubEnchScan(level, p)
  companionHubEnchTables = companionHubEnchTables.filter(t => t[3] != dim || companionHubTry(() => String(level.getBlock(t[0], t[1], t[2]).id)) !== 'minecraft:air')
  let best = null, bd = 1e9
  companionHubEnchTables.forEach(t => {
    if (t[3] != dim) return
    if (companionHubTry(() => String(level.getBlock(t[0], t[1], t[2]).id)) != 'minecraft:enchanting_table') return
    let ddx = t[0] + 0.5 - e.x, ddy = t[1] - e.y, ddz = t[2] + 0.5 - e.z, d = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz)
    if (d < bd && d < 96) { bd = d; best = { x: t[0], y: t[1], z: t[2] } }
  })
  return best
}
// vanilla: shelves two blocks out (same level and one up) with air (or grass ...) between them and the table
function companionHubShelves(level, x, y, z) {
  let power = 0
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
    if (Math.abs(dx) < 2 && Math.abs(dz) < 2) continue
    for (let dy = 0; dy <= 1; dy++) {
      let b = companionHubTry(() => level.getBlock(x + dx, y + dy, z + dz))
      if (!b) continue
      let id = String(b.id)
      let mid = companionHubTry(() => level.getBlock(x + ((dx / 2) | 0), y + dy, z + ((dz / 2) | 0)))
      let open = mid && (String(mid.id) == 'minecraft:air' || companionHubTry(() => Boolean(mid.blockState.isAir())) === true || companionHubTry(() => Boolean(mid.blockState.canBeReplaced())) === true)
      if (!open) continue
      let bonus = companionHubTry(() => Number(b.blockState.getEnchantPowerBonus(level, b.pos)))
      if (bonus === null || isNaN(bonus)) bonus = /bookshel/.test(id) && id.indexOf('chiseled') < 0 ? 1 : 0
      power += bonus
    }
  }
  return Math.min(15, power)
}
// the stack to enchant: one it names (pockets, hands, worn), else its best plain tool / weapon / armor piece
function companionHubEnchItem(e, want) {
  want = String(want || '').toLowerCase().replace('minecraft:', '')
  let all = []
  companionHubStacks(e).forEach(st => all.push(st))
  companionHubTry(() => e.getArmorSlots().forEach(st => all.push(st)))
  companionHubTry(() => all.push(e.mainHandItem))
  let ok = st => st && !st.isEmpty() && (companionHubTry(() => Boolean(st.isEnchantable())) === true)
  let named = !want || /^(best|any|something|아무거나)$/.test(want) ? '' : want
  if (named) return all.find(st => ok(st) && companionHubIdMatch(companionHubShort(st.id), named)) || all.find(st => ok(st) && companionHubShort(st.id).indexOf(named) >= 0) || null
  let tier = id => /netherite/.test(id) ? 6 : /diamond/.test(id) ? 5 : /iron|chainmail/.test(id) ? 4 : /trident|bow|crossbow|mace/.test(id) ? 4 : /gold/.test(id) ? 2 : /stone|leather/.test(id) ? 1 : 0
  let kind = id => /sword|_axe|bow|crossbow|trident/.test(id) ? 3 : /pickaxe|shovel|hoe/.test(id) ? 2 : /helmet|chestplate|leggings|boots/.test(id) ? 2 : id == 'book' ? 0 : 1
  let best = null, bs = -1
  all.forEach(st => {
    if (!ok(st)) return
    let id = companionHubShort(st.id), s = tier(id) * 10 + kind(id)
    if (s > bs) { bs = s; best = st }
  })
  return best
}
function companionHubEnchNames(st) {
  let out = []
  companionHubTry(() => companionHubEnchHelper.getEnchantments(st).forEach((ench, lv) => {
    let id = companionHubTry(() => String(companionHubEnchRegs.ENCHANTMENT.getKey(ench))) || companionHubTry(() => String(ench.getDescriptionId()).replace('enchantment.', '')) || '?'
    out.push(companionHubShort(id) + ' ' + Number(lv))
  }))
  return out
}
let companionHubEnchJobs = []
function companionHubEnchEnd(server, j, ok, reason, extra) {
  let x = companionHubXpOf(server, j.name)
  let ev = { kind: 'enchant', op: j.id, name: j.name, ok: ok, reason: reason || '', item: j.item || String(j.want || ''), level: x.level }
  if (j.table) { ev.x = j.table.x; ev.y = j.table.y; ev.z = j.table.z }
  if (extra) Object.keys(extra).forEach(k => { ev[k] = extra[k] })
  companionHubEvent(ev)
  return false
}
function companionHubEnchantNow(server, e, j) {
  if (!companionHubEnchHelper || !companionHubRandCls) return companionHubEnchEnd(server, j, false, 'enchanting is not available in this game version')
  let st = companionHubEnchItem(e, j.want)
  if (!st) return companionHubEnchEnd(server, j, false, j.want && !/^(best|any)$/.test(String(j.want)) ? 'you carry no ' + j.want + ' that can still be enchanted' : 'you carry nothing that can still be enchanted (an enchanted item cannot be enchanted again at a table)')
  j.item = companionHubShort(st.id)
  let level = e.level
  let power = companionHubShelves(level, j.table.x, j.table.y, j.table.z)
  let rnd = companionHubRandCls.create()
  let costs = [0, 1, 2].map(i => { let c = companionHubTry(() => Number(companionHubEnchHelper.getEnchantmentCost(rnd, i, power, st))) || 0; return c < i + 1 ? 0 : c })
  let x = companionHubXpOf(server, j.name)
  let lapis = companionHubCounts(e).lapis_lazuli || 0
  let pick = -1
  let want = Math.floor(Number(j.slot) || 0)
  for (let i = 2; i >= 0; i--) {
    if (want && i != want - 1) continue
    if (costs[i] > 0 && x.level >= costs[i] && lapis >= i + 1) { pick = i; break }
  }
  let info = { power: power, costs: costs, lapis: lapis }
  if (pick < 0) {
    let cheapest = costs.find(c => c > 0) || 0
    let r = !costs.some(c => c > 0) ? 'this item cannot be enchanted here'
      : lapis < (want || 1) ? 'you need ' + (want || 1) + ' lapis_lazuli (you have ' + lapis + ')'
      : 'you need level ' + (want ? costs[want - 1] : cheapest) + ' (you have ' + x.level + ')'
    return companionHubEnchEnd(server, j, false, r, info)
  }
  let isBook = companionHubShort(st.id) == 'book'
  let target = isBook ? st.split(1) : st
  let res = companionHubTry(() => companionHubEnchHelper.enchantItem(rnd, target, costs[pick], false))
  if (!res || res.isEmpty()) { if (isBook) companionHubPut(e, [target]); return companionHubEnchEnd(server, j, false, 'the table gave nothing', info) }
  if (isBook) companionHubPut(e, [res])
  companionHubTake(e, 'lapis_lazuli', pick + 1)
  // pay pick+1 levels, keep the progress into the level (like a player)
  let key = j.name.toLowerCase(), xp = companionHubXpLoad(server)
  let into = Math.min(x.into, companionHubXpNeed(Math.max(0, x.level - pick - 1)) - 1)
  xp[key] = companionHubXpTotal(Math.max(0, x.level - pick - 1)) + Math.max(0, into)
  companionHubXpDirty = true
  companionHubTry(() => server.runCommandSilent('execute in ' + String(level.dimension) + ' run playsound minecraft:block.enchantment_table.use block @a ' + (j.table.x + 0.5) + ' ' + (j.table.y + 0.5) + ' ' + (j.table.z + 0.5) + ' 1 1'))
  companionHubTry(() => server.runCommandSilent('execute in ' + String(level.dimension) + ' run particle minecraft:enchant ' + (j.table.x + 0.5) + ' ' + (j.table.y + 1.2) + ' ' + (j.table.z + 0.5) + ' 0.4 0.4 0.4 1 40'))
  let got = companionHubEnchNames(res)
  j.item = companionHubShort(res.id)
  companionHubTell(server, '§7[허브] ' + j.name + ' 인챈트: ' + j.item + ' → ' + got.join(', ') + '§r')
  companionHubXpSave(server)
  info.slot = pick + 1; info.cost = costs[pick]; info.spent = pick + 1; info.got = got
  return companionHubEnchEnd(server, j, true, '', info)
}
function companionHubEnchantStart(server, op) {
  let name = String(op.name || '')
  companionHubEnchJobs = companionHubEnchJobs.filter(j => j.name.toLowerCase() != name.toLowerCase())
  let j = { id: Number(op.id), name: name, want: String(op.item || ''), slot: Number(op.slot) || 0, until: Date.now() + 90000, walking: false }
  if (companionHubCfg.companionXp === false) { companionHubEnchEnd(server, j, false, 'companions have no levels here (switched off in the hub)'); return }
  let e = companionHubByName(server, name)
  if (!e) { companionHubEnchEnd(server, j, false, 'not found'); return }
  let at = op.x !== undefined && op.x !== null && op.z !== undefined && op.z !== null ? [Math.floor(Number(op.x)), Math.floor(Number(op.y)), Math.floor(Number(op.z))] : null
  j.table = companionHubEnchPick(server, e, at)
  if (!j.table) { companionHubEnchEnd(server, j, false, 'no enchanting table within 96 blocks'); return }
  companionHubEnchJobs.push(j)
}
function companionHubEnchantTick(server) {
  if (!companionHubEnchJobs.length) return
  companionHubEnchJobs = companionHubEnchJobs.filter(j => {
    let e = companionHubByName(server, j.name)
    if (!e) return companionHubEnchEnd(server, j, false, 'not found')
    let tdx = e.x - (j.table.x + 0.5), tdy = e.y - (j.table.y + 0.5), tdz = e.z - (j.table.z + 0.5), dist = Math.sqrt(tdx * tdx + tdy * tdy + tdz * tdz)
    if (dist <= 3.5) {
      if (j.walking) { companionHubTry(() => e.controller.cancelUserTask()); j.walking = false }
      return companionHubTry(() => companionHubEnchantNow(server, e, j)) || false
    }
    if (Date.now() > j.until) return companionHubEnchEnd(server, j, false, 'could not reach the enchanting table (' + Math.round(dist) + ' blocks)')
    // v0.47.1 (12-05 17:23 Noor stood on the base roof 8 blocks above the table: "get to x/z" was done at once, so it
    // never came down and the job timed out): walk to a free spot right beside the table, height included
    if (!j.walking || (companionHubBusy(e) === false && Date.now() - (j.walkAt || 0) > 4000)) {
      j.walking = true; j.walkAt = Date.now()
      let t = j.table, spot = j.stand
      if (!spot) {
        let best = null, bd = 1e9
        for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (let dy = -1; dy <= 1; dy++) {
          if (!dx && !dz) continue
          let x = t.x + dx, y = t.y + dy, z = t.z + dz
          if (companionHubFree(e.level, x, y - 1, z) != 'solid' || companionHubFree(e.level, x, y, z) != 'free' || companionHubFree(e.level, x, y + 1, z) != 'free') continue
          let d = dx * dx + dz * dz + dy * dy * 2
          if (d < bd) { bd = d; best = [x, y, z] }
        }
        spot = j.stand = best || [t.x, t.y + 1, t.z]
      }
      let ex = companionHubTry(() => e.controller.getCommandExecutor())
      let line = ex ? String(ex.getCommandPrefix()) + 'goto ' + spot[0] + ' ' + spot[1] + ' ' + spot[2] : ''
      let ok = ex ? companionHubTry(() => { ex.execute(line, () => {}, () => {}); return true }) === true : false
      if (!ok && companionHubGoXZ) companionHubTry(() => e.controller.runUserTask(new companionHubGoXZ(spot[0], spot[2])))
    }
    return true
  })
}

let companionHubVillagerLast = [], companionHubTradeJobs = []
function companionHubStackInfo(st) {
  if (!st || st.isEmpty()) return null
  let out = [companionHubShort(String(st.id)), Number(st.count)]
  let en = companionHubShort(String(st.id)) == 'enchanted_book' || companionHubTry(() => Boolean(st.isEnchanted())) === true ? companionHubTry(() => companionHubEnchNames(st)) : null
  if (en && en.length) out.push(en.join(', '))
  return out
}
function companionHubVillagerInfo(v) {
  let xp = companionHubTry(() => Number(v.getVillagerXp())) || 0
  if (xp <= 0) return null
  let data = companionHubTry(() => v.getVillagerData())
  let prof = companionHubTry(() => companionHubShort(String(data.getProfession()))) || '?'
  if (prof == 'none' || prof == 'nitwit') return null
  let offers = []
  let list = companionHubTry(() => v.getOffers())
  let n = list ? (companionHubTry(() => Number(list.size())) || 0) : 0
  for (let i = 0; i < n && i < 12; i++) {
    let o = companionHubTry(() => list.get(i))
    if (!o) continue
    let a = companionHubStackInfo(companionHubTry(() => o.getCostA()))
    let b = companionHubStackInfo(companionHubTry(() => o.getCostB()))
    let r = companionHubStackInfo(companionHubTry(() => o.getResult()))
    if (!a || !r) continue
    let left = (companionHubTry(() => Number(o.getMaxUses())) || 0) - (companionHubTry(() => Number(o.getUses())) || 0)
    offers.push({ i: i, a: a, b: b, r: r, left: Math.max(0, left), out: companionHubTry(() => Boolean(o.isOutOfStock())) === true })
  }
  return { id: companionHubTry(() => String(v.getUUID())) || '', x: Math.floor(v.x), y: Math.floor(v.y), z: Math.floor(v.z), prof: prof, lvl: companionHubTry(() => Number(data.getLevel())) || 1, busy: companionHubTry(() => Boolean(v.isTrading())) === true, offers: offers }
}
function companionHubVillagersNear(level, p) {
  let out = []
  companionHubTry(() => level.getEntitiesWithin(p.boundingBox.inflate(48)).forEach(v => {
    if (out.length >= 16 || String(v.type) != 'minecraft:villager') return
    let info = companionHubTry(() => companionHubVillagerInfo(v))
    if (info) out.push(info)
  }))
  return out
}
function companionHubVillagerById(level, near, id) {
  let hit = null
  companionHubTry(() => level.getEntitiesWithin(near.boundingBox.inflate(96)).forEach(v => { if (!hit && String(v.type) == 'minecraft:villager' && companionHubTry(() => String(v.getUUID())) == id) hit = v }))
  return hit
}
// exact item, plain stacks only (never an enchanted or renamed one as payment)
function companionHubPlainCount(e, id) {
  let n = 0
  companionHubStacks(e).forEach(st => { if (st && !st.isEmpty() && companionHubShort(String(st.id)) == id && companionHubTry(() => Boolean(st.isEnchanted())) !== true && companionHubTry(() => Boolean(st.hasCustomHoverName())) !== true) n += Number(st.count) })
  return n
}
function companionHubPlainTake(e, id, count) {
  let got = 0
  companionHubStacks(e).forEach(st => {
    if (got >= count || !st || st.isEmpty() || companionHubShort(String(st.id)) != id) return
    if (companionHubTry(() => Boolean(st.isEnchanted())) === true || companionHubTry(() => Boolean(st.hasCustomHoverName())) === true) return
    let k = Math.min(count - got, Number(st.count))
    st.shrink(k)
    got += k
  })
  return got
}
function companionHubTradeEnd(server, j, ok, reason) {
  let ev = { kind: 'trade', op: j.id, name: j.name, ok: ok, reason: reason || '', done: j.done || 0, want: j.times, got: j.got || {}, paid: j.paid || {}, prof: j.prof || '', label: j.label || '' }
  if (j.at) { ev.x = j.at[0]; ev.y = j.at[1]; ev.z = j.at[2] }
  companionHubEvent(ev)
  companionHubVillagerLast = []
  return false
}
function companionHubTradeOnce(server, e, v, j) {
  let o = companionHubTry(() => v.getOffers().get(j.i))
  if (!o) return 'that trade is gone'
  if (companionHubTry(() => Boolean(o.isOutOfStock())) === true) return 'sold out (the villager restocks at its workstation)'
  let a = companionHubTry(() => o.getCostA()), b = companionHubTry(() => o.getCostB())
  let aid = companionHubShort(String(a.id)), an = Number(a.count)
  let bid = b && !b.isEmpty() ? companionHubShort(String(b.id)) : '', bn = bid ? Number(b.count) : 0
  if (companionHubPlainCount(e, aid) < an) return 'not enough ' + aid + ' (need ' + an + ', have ' + companionHubPlainCount(e, aid) + ')'
  if (bid && companionHubPlainCount(e, bid) < bn) return 'not enough ' + bid + ' (need ' + bn + ', have ' + companionHubPlainCount(e, bid) + ')'
  let res = companionHubTry(() => o.assemble()) || companionHubTry(() => o.getResult().copy())
  if (!res || res.isEmpty()) return 'the villager gave nothing'
  companionHubPlainTake(e, aid, an)
  if (bid) companionHubPlainTake(e, bid, bn)
  j.paid[aid] = (j.paid[aid] || 0) + an
  if (bid) j.paid[bid] = (j.paid[bid] || 0) + bn
  let rid = companionHubShort(String(res.id)), rn = Number(res.count)
  let names = rid == 'enchanted_book' ? companionHubTry(() => companionHubEnchNames(res)) : null
  let key = names && names.length ? rid + ' (' + names.join(', ') + ')' : rid
  j.got[key] = (j.got[key] || 0) + rn
  companionHubPut(e, [res])
  let u0 = companionHubTry(() => Number(o.getUses())) || 0
  let xp0 = companionHubTry(() => Number(v.getVillagerXp())) || 0
  companionHubTry(() => { v.notifyTrade(o); return true })
  if ((companionHubTry(() => Number(o.getUses())) || 0) == u0) companionHubTry(() => o.increaseUses())
  if ((companionHubTry(() => Number(v.getVillagerXp())) || 0) == xp0) companionHubTry(() => v.setVillagerXp(xp0 + (Number(o.getXp()) || 1)))
  companionHubTry(() => server.runCommandSilent('execute in ' + String(v.level.dimension) + ' run playsound minecraft:entity.villager.yes neutral @a ' + v.x + ' ' + v.y + ' ' + v.z + ' 1 1'))
  j.done++
  return ''
}
function companionHubTradeStart(server, op) {
  let name = String(op.name || '')
  companionHubTradeJobs = companionHubTradeJobs.filter(j => j.name.toLowerCase() != name.toLowerCase())
  let j = { id: Number(op.id), name: name, vid: String(op.vid || ''), i: Math.floor(Number(op.i) || 0), times: Math.max(1, Math.min(64, Math.floor(Number(op.times) || 1))), label: String(op.label || ''), done: 0, got: {}, paid: {}, until: Date.now() + 120000, walking: false, next: 0 }
  let e = companionHubByName(server, name)
  if (!e) { companionHubTradeEnd(server, j, false, 'not found'); return }
  let v = companionHubVillagerById(e.level, e, j.vid)
  if (!v) { let p = companionHubOwner(server); if (p) v = companionHubVillagerById(p.level, p, j.vid) }
  if (!v) { companionHubTradeEnd(server, j, false, 'that villager is not around any more'); return }
  if (!(companionHubTry(() => Number(v.getVillagerXp())) > 0)) { companionHubTradeEnd(server, j, false, 'only villagers the player has traded with are used'); return }
  j.prof = companionHubTry(() => companionHubShort(String(v.getVillagerData().getProfession()))) || ''
  companionHubTradeJobs.push(j)
}
function companionHubTradeTick(server) {
  if (!companionHubTradeJobs.length) return
  companionHubTradeJobs = companionHubTradeJobs.filter(j => {
    let e = companionHubByName(server, j.name)
    if (!e) return companionHubTradeEnd(server, j, false, 'not found')
    let v = companionHubVillagerById(e.level, e, j.vid)
    if (!v) return companionHubTradeEnd(server, j, false, j.done ? 'the villager walked off' : 'that villager is not around any more')
    j.at = [Math.floor(v.x), Math.floor(v.y), Math.floor(v.z)]
    let dist = companionHubDist(e, v)
    if (dist <= 3.2) {
      if (j.walking) { companionHubTry(() => e.controller.cancelUserTask()); j.walking = false }
      if (companionHubTry(() => Boolean(v.isTrading())) === true) {
        if (Date.now() > j.until) return companionHubTradeEnd(server, j, j.done > 0, j.done ? '' : 'someone else is trading with that villager')
        return true
      }
      if (Date.now() < j.next) return true
      companionHubTry(() => v.getLookControl().setLookAt(e))
      let why = companionHubTry(() => companionHubTradeOnce(server, e, v, j))
      if (why === null) why = 'the trade did not work'
      if (why) return companionHubTradeEnd(server, j, j.done > 0, why)
      if (j.done >= j.times) return companionHubTradeEnd(server, j, true, '')
      j.next = Date.now() + 600
      return true
    }
    if (Date.now() > j.until) return companionHubTradeEnd(server, j, false, 'could not reach the villager (' + Math.round(dist) + ' blocks)')
    if (companionHubToEntity && (!j.walking || (companionHubBusy(e) === false && Date.now() - (j.walkAt || 0) > 4000))) {
      j.walking = true; j.walkAt = Date.now()
      companionHubTry(() => e.controller.runUserTask(new companionHubToEntity(v, 2)))
    }
    return true
  })
}

// v0.33.1: exploring / splitting up ("흩어져서 산 찾아봐"). Each companion walks off in its own direction
// (GetToXZTask, re-sent while it is not walking), watches the biome under its feet, and reports what it saw. When
// it stands in a biome it was sent to look for, it stops there and says so; at the end of its walk it also looks
// further out the way the game's /locate does (findClosestBiome3d, no chunks are loaded) and tells where the nearest
// one is. The others come back to the player when one has found it, or when their walk ends.
let companionHubExplores = []
function companionHubBiomeAt(e) { return companionHubTry(() => companionHubShort(String(e.block.biomeId))) || '' }
function companionHubBiomeHit(id, want) {
  id = String(id || '')
  return want.some(w => w && id.indexOf(String(w)) >= 0)
}
function companionHubFarBiome(e, want) {
  if (!want.length || !companionHubPosCls) return null
  let r = companionHubTry(() => e.level.findClosestBiome3d(h => {
    let id = companionHubTry(() => String(h.unwrapKey().get().location())) || ''
    return companionHubBiomeHit(companionHubShort(id), want)
  }, new companionHubPosCls(Math.floor(e.x), Math.floor(e.y), Math.floor(e.z)), 1600, 32, 64))
  if (!r) return null
  let pos = companionHubTry(() => r.getFirst())
  if (!pos) return null
  let id = companionHubTry(() => companionHubShort(String(r.getSecond().unwrapKey().get().location()))) || ''
  return { x: Number(pos.getX()), z: Number(pos.getZ()), biome: id }
}
// Observe reachable, exposed blocks without modifying the terrain.
function companionHubScoutResource(e, j) {
  let x = Math.floor(e.x), y = Math.floor(e.y), z = Math.floor(e.z), dim = companionHubDim(e)
  if (j.lastScanX == x && j.lastScanY == y && j.lastScanZ == z && Date.now() - j.lastScanAt < 5000) return null
  j.lastScanX = x; j.lastScanY = y; j.lastScanZ = z; j.lastScanAt = Date.now()
  if (companionHubSettlement(e)) return null
  for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
    let bx = x + dx, bz = z + dz
    if ((!dx && !dz) || dx * dx + dz * dz > 10 || j.avoid.some(a => Math.abs(bx-a.x) <= a.r && Math.abs(bz-a.z) <= a.r)) continue
    for (let by = y; by <= y+2; by++) {
      let id = companionHubTry(() => companionHubShort(String(e.level.getBlock(bx, by, bz).id)))
      let tree = /_(log|stem)$/.test(id)
      if (!id || (j.want.indexOf(id) < 0 && !(tree && j.want.indexOf('tree') >= 0))) continue
      if (companionHubProtected(dim, bx, by, bz) || companionHubBuilt(dim, bx, by, bz)) continue
      if (tree && !companionHubTreeLog(e.level, bx, by, bz, id)) continue
      let open = [[0,1,0],[1,0,0],[-1,0,0],[0,0,1],[0,0,-1]].some(d => /^(minecraft:)?(air|cave_air)$/.test(String(e.level.getBlock(bx+d[0], by+d[1], bz+d[2]).id)))
      if (open) return { block: id, bx: bx, by: by, bz: bz, dim: dim }
    }
  }
  return null
}
function companionHubExploreEnd(server, j, state, extra) {
  let e = companionHubByName(server, j.name)
  if (e && j.walking) companionHubTry(() => e.controller.cancelUserTask())
  let ev = { kind: 'explore', op: j.id, name: j.name, state: state, resource: j.resource, group: j.group, back: j.back, seen: j.seen.slice(0, 12), want: j.want, x: e ? Math.floor(e.x) : null, y: e ? Math.floor(e.y) : null, z: e ? Math.floor(e.z) : null }
  if (extra) Object.keys(extra).forEach(k => { ev[k] = extra[k] })
  if (e && state != 'found' && state != 'stopped-stay' && j.back) companionHubFollowAgain(e, j.back)
  companionHubEvent(ev)
  return false
}
function companionHubExploreStart(server, op) {
  let name = String(op.name || '')
  companionHubExplores = companionHubExplores.filter(j => j.name.toLowerCase() != name.toLowerCase())
  let e = companionHubByName(server, name)
  let want = (op.want || []).map(w => String(w).toLowerCase())
  let j = { id: Number(op.id), name: name, resource: String(op.resource || ''), avoid: op.avoid || [], group: op.group || null, want: want, seen: [], until: Date.now() + Math.max(60, Math.min(900, Number(op.sec) || 360)) * 1000, back: String(op.back || ''), walking: false, label: String(op.label || '') }
  if (!e) return companionHubExploreEnd(server, j, 'failed', { reason: 'not found' })
  let ang = Number(op.angle) || 0, dist = Math.max(16, Math.min(1500, Number(op.dist) || 300))
  // angle: 0 = south (+z), 90 = west (-x), like Minecraft's yaw
  let rad = ang * companionHubPi / 180
  j.tx = Math.floor(e.x - Math.sin(rad) * dist)
  j.tz = Math.floor(e.z + Math.cos(rad) * dist)
  j.start = [Math.floor(e.x), Math.floor(e.z)]
  companionHubTry(() => e.controller.cancelUserTask())
  let b = companionHubBiomeAt(e)
  if (b) j.seen.push(b)
  companionHubExplores.push(j)
  companionHubEvent({ kind: 'explore', op: j.id, name: name, state: 'start', tx: j.tx, tz: j.tz, want: want })
}
function companionHubExploreTick(server) {
  if (!companionHubExplores.length) return
  companionHubExplores = companionHubExplores.filter(j => {
    let e = companionHubByName(server, j.name)
    if (!e) return companionHubExploreEnd(server, j, 'failed', { reason: 'not found (too far away, not loaded)' })
    let b = companionHubBiomeAt(e)
    if (b && j.seen.indexOf(b) < 0) j.seen.push(b)
    if (j.resource) {
      let found = companionHubScoutResource(e, j)
      if (found) return companionHubExploreEnd(server, j, 'resource', found)
    }
    if (!j.resource && b && j.want.length && companionHubBiomeHit(b, j.want)) {
      companionHubTell(server, '§7[허브] ' + j.name + ': 찾았어요 — ' + b + ' (' + Math.floor(e.x) + ', ' + Math.floor(e.y) + ', ' + Math.floor(e.z) + ')§r')
      return companionHubExploreEnd(server, j, 'found', { biome: b })
    }
    let dx = e.x - (j.tx + 0.5), dz = e.z - (j.tz + 0.5)
    let left = Math.sqrt(dx * dx + dz * dz)
    if (left <= 6 || Date.now() > j.until) {
      if (j.resource) return companionHubExploreEnd(server, j, 'failed', { reason: 'no reachable exposed ' + j.label + ' on this route' })
      let far = j.want.length ? companionHubFarBiome(e, j.want) : null
      let extra = { reached: left <= 6 }
      if (far) { extra.farX = far.x; extra.farZ = far.z; extra.farBiome = far.biome; extra.farDist = Math.round(Math.sqrt((far.x - e.x) * (far.x - e.x) + (far.z - e.z) * (far.z - e.z))) }
      return companionHubExploreEnd(server, j, left <= 6 ? 'done' : 'timeout', extra)
    }
    if (companionHubGoXZ && (!j.walking || (companionHubBusy(e) === false && Date.now() - (j.walkAt || 0) > 4000))) {
      j.walking = true; j.walkAt = Date.now()
      companionHubTry(() => e.controller.runUserTask(new companionHubGoXZ(j.tx, j.tz)))
    }
    return true
  })
}
function companionHubExploreStop(server, name, stay, group, previous, replaced) {
  let n = String(name || '').toLowerCase()
  companionHubExplores = companionHubExplores.filter(j => {
    if ((previous && j.id != previous) || (group && j.group != group) || (n != 'all' && j.name.toLowerCase() != n)) return true
    if (replaced) j.walking = false // the next command owns the controller now
    return companionHubExploreEnd(server, j, stay ? 'stopped-stay' : 'stopped')
  })
}

// v0.34: the block hand - filling holes, clearing (pushing away) an area, replacing blocks, marking an area.
// op 'blocks' {name, mode: fill|clear|replace, box:[x1,y1,z1,x2,y2,z2], to, from:[group or id], force, all, depth}
//   fill    - every column of the box: air / water / lava / plants from the box top down to the first solid block
//             (at most depth) is filled with a block from the pockets (op.to, else dirt / cobblestone …), bottom up
//   clear   - everything in the box goes, top down, into the pockets (trees and plants too; ores give their drop);
//             never what someone built unless op.all, never a protected place unless op.force
//   replace - every block of the box that matches op.from (default: plain wall / floor blocks) is taken out into the
//             pockets and op.to from the pockets goes in its place; op.flood: only the blocks touching the start block
//             with the same id (the wall the player looks at)
// The companion walks to within 6 blocks of each cell; missing blocks -> state 'need' (event) and it waits for them.
// op 'mark' {n: 1|2} - the block the player looks at (or the feet) becomes corner n of the marked area (event 'mark').
let companionHubBlockJobs = []
let companionHubPlain = /^(cobblestone|cobbled_deepslate|stone|stone_bricks|mossy_cobblestone|mossy_stone_bricks|cracked_stone_bricks|bricks|sandstone|smooth_sandstone|red_sandstone|deepslate|deepslate_bricks|polished_deepslate|andesite|diorite|granite|polished_andesite|polished_diorite|polished_granite|blackstone|polished_blackstone|tuff|calcite|dirt|coarse_dirt|rooted_dirt|grass_block|podzol|mud|mud_bricks|packed_mud|gravel|sand|red_sand|clay|terracotta|[a-z_]+_terracotta|[a-z_]+_concrete|[a-z_]+_wool|[a-z_]+_planks|[a-z_]+_log|stripped_[a-z_]+_log|[a-z_]+_wood|netherrack|end_stone)$/
let companionHubTreeish = /_(log|wood|leaves|stem|hyphae)$|^(vine|cocoa|bee_nest|mangrove_roots|muddy_mangrove_roots|moss_carpet|azalea|flowering_azalea|[a-z_]+_sapling|bamboo|sugar_cane|cactus|pumpkin|melon|hay_block)$/
let companionHubWildGround = /^(grass_block|dirt|coarse_dirt|rooted_dirt|podzol|mycelium|mud|sand|red_sand|gravel|clay|stone|granite|diorite|andesite|tuff|calcite|deepslate|snow|snow_block|powder_snow|moss_carpet|short_grass|grass|tall_grass|fern|large_fern|dead_bush|dandelion|poppy|blue_orchid|allium|azure_bluet|[a-z]+_tulip|oxeye_daisy|cornflower|lily_of_the_valley|sunflower|lilac|rose_bush|peony|sweet_berry_bush|brown_mushroom|red_mushroom|pointed_dripstone|dripstone_block|vine|glow_lichen|cobweb)$/
let companionHubClearable = /^([a-z_]+_leaves|[a-z_]+_sapling|vine|glow_lichen|cobweb|cave_vines|cave_vines_plant|hanging_roots|lily_pad|seagrass|tall_seagrass|kelp|kelp_plant|sugar_cane|cactus|bamboo|netherrack|blackstone|basalt|soul_sand|soul_soil|end_stone|magma_block|obsidian|[a-z_]+_ore|budding_amethyst|amethyst_block|amethyst_cluster|[a-z_]+_amethyst_bud)$/
// a log with leaves close by is a tree (a log wall of a house has none)
function companionHubTreeLog(level, x, y, z, id, j) {
  if (!/_log$|_stem$|_wood$/.test(id)) return false
  // leaves this job already took count too (clearing goes from the top: the crown is gone before the trunk)
  if (j && j.leaves && j.leaves.some(p => Math.abs(p[0] - x) <= 3 && Math.abs(p[2] - z) <= 3 && p[1] >= y - 1 && p[1] <= y + 6)) return true
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (let dy = -1; dy <= 3; dy++) {
    let n = companionHubTry(() => companionHubShort(String(level.getBlock(x + dx, y + dy, z + dz).id))) || ''
    if (/_leaves$|^nether_wart_block$|^warped_wart_block$|^shroomlight$/.test(n)) return true
  }
  return false
}
let companionHubHardPick = /^(obsidian|crying_obsidian|ancient_debris|respawn_anchor|netherite_block)$/
let companionHubKeepAlways = /^(bedrock|end_portal_frame|end_portal|nether_portal|spawner|reinforced_deepslate|chest|trapped_chest|barrel|ender_chest|furnace|blast_furnace|smoker|crafting_table|enchanting_table|anvil|chipped_anvil|damaged_anvil|[a-z_]+_bed|[a-z_]+_shulker_box|shulker_box|beacon|lectern|brewing_stand|jukebox)$/
function companionHubBox(b) {
  return [Math.min(b[0], b[3]), Math.min(b[1], b[4]), Math.min(b[2], b[5]), Math.max(b[0], b[3]), Math.max(b[1], b[4]), Math.max(b[2], b[5])]
}
function companionHubOpenCell(id) { return id == 'air' || id == 'cave_air' || id == 'void_air' || id == 'water' || id == 'lava' || companionHubSoft.test(id) || /^(short_grass|grass|tall_grass|fern|large_fern|seagrass|tall_seagrass|kelp|kelp_plant|snow|bubble_column)$/.test(id) }
function companionHubBuilt(dim, x, y, z) {
  if (companionHubMarks[dim + '|' + x + ',' + y + ',' + z]) return false   // v0.35.1: our own protection mark, not built by anyone
  let store = companionHubPlacedCls ? companionHubTry(() => companionHubPlacedCls.get()) : null
  return Boolean(store && companionHubPosCls && companionHubTry(() => store.contains(dim, new companionHubPosCls(x, y, z))) === true)
}
function companionHubFromHit(id, from) {
  if (!from || !from.length) return companionHubPlain.test(id)
  return from.some(f => { f = String(f); return f.charAt(0) == '=' ? id == f.slice(1) : companionHubGroups[f] ? companionHubGroups[f](id) : id == f || id.endsWith('_' + f) })
}
// what a broken block gives (the same rules as levelling and the stairs)
function companionHubDropFor(e, id) {
  if (/_leaves$/.test(id) || /^(short_grass|grass|tall_grass|fern|large_fern|vine|seagrass|tall_seagrass|snow|glass|glass_pane)$/.test(id)) return ['', 0]
  let drop = id in companionHubDropOf ? companionHubDropOf[id] : id
  let base = id.replace(/^deepslate_/, '')
  if (companionHubOreDrop[base]) { let tier = companionHubPickTier(e); return tier >= companionHubOreDrop[base][1] ? [companionHubOreDrop[base][0], base == 'redstone_ore' ? 4 : base == 'lapis_ore' ? 5 : base == 'copper_ore' ? 3 : 1] : ['', 0] }
  return [drop, drop ? 1 : 0]
}
function companionHubBlocksStart(server, op) {
  let e = companionHubByName(server, op.name)
  let mode = String(op.mode || '')
  let fail = r => companionHubEvent({ kind: 'blocks', state: 'failed', op: Number(op.id), name: String(op.name), mode: mode, reason: r })
  if (!e) return fail('companion not found')
  // v0.34: no marked area: around the player (op.around = radius) or the block the player looks at (op.look)
  let pl = companionHubOwner(server)
  if (mode == 'clear' && op.look && !op.box) op.one = true
  if (op.one) {
    let at = Array.isArray(op.at) && op.at.length >= 3 ? op.at.map(Number) : null
    if (!at && pl) { let hit = companionHubTry(() => pl.rayTrace(24).block); if (hit && !/air$/.test(String(hit.id))) at = [Number(hit.x), Number(hit.y), Number(hit.z)] }
    if (!at || at.some(v => isNaN(v))) return fail('the player is not looking at a block')
    at = at.map(Math.floor)
    let oid = companionHubTry(() => companionHubShort(String(e.level.getBlock(at[0], at[1], at[2]).id))) || ''
    if (!oid || companionHubOpenCell(oid)) return fail('nothing solid at ' + at.join(' ') + ' (' + (oid || '?') + ')')
    if (companionHubKeepAlways.test(oid)) return fail(oid + ' at ' + at.join(' ') + ' is never broken by the hub (things inside would be lost) - the player breaks it')
    if (companionHubHardPick.test(oid) && companionHubPickTier(e) < 3) return fail(oid + ' needs a diamond pickaxe (none in the pockets) - nothing was broken')
    op.box = [at[0], at[1], at[2], at[0], at[1], at[2]]; op.all = true; op.force = true; op.oneId = oid
  }
  if ((!op.box || op.box.length < 6) && pl && (op.around || op.look)) {
    let px = Math.floor(pl.x), py = Math.floor(pl.y + 0.2), pz = Math.floor(pl.z)
    // v0.50.2: "싹 밀어" reaches further (up to 20) and clears whole trees (default 12 up)
    let r = Math.max(1, Math.min(20, Math.floor(Number(op.around) || 4))), h = Math.max(1, Math.min(24, Math.floor(Number(op.h) || (String(op.mode) == 'clear' ? 12 : 6))))
    if (op.look) {
      let hit = companionHubTry(() => pl.rayTrace(8).block)
      if (!hit || String(hit.id) == 'minecraft:air') return fail('the player is not looking at a block')
      op.sx = Number(hit.x); op.sy = Number(hit.y); op.sz = Number(hit.z)
      op.box = [op.sx - 8, op.sy - 8, op.sz - 8, op.sx + 8, op.sy + 8, op.sz + 8]
      op.flood = true
    } else if (String(op.mode) == 'fill') op.box = [px - r, py - 1, pz - r, px + r, py - 1, pz + r]
    else op.box = [px - r, py, pz - r, px + r, py + h - 1, pz + r]
  }
  if (!op.box || op.box.length < 6) return fail('no area')
  let name = companionHubName(e), level = e.level, dim = companionHubDim(e)
  companionHubBlockJobs = companionHubBlockJobs.filter(j => j.name.toLowerCase() != name.toLowerCase())
  let bx = companionHubBox([0, 1, 2, 3, 4, 5].map(i => Math.floor(Number(op.box[i]))))
  let vol = (bx[3] - bx[0] + 1) * (bx[4] - bx[1] + 1) * (bx[5] - bx[2] + 1)
  let volMax = mode == 'clear' ? 160000 : 40000   // v0.55.0: a levelled field 100 x 100 x 13 (mostly air, looked at 400 a step)
  if (op.level) vol = (bx[3] - bx[0] + 1) * (Math.max(bx[4], bx[1] + 12) - bx[1] + 1) * (bx[5] - bx[2] + 1)
  if (vol > volMax) return fail('the area is too big (' + vol + ' blocks; at most ' + volMax + ')')
  let cells = []
  let wetSkipped = 0
  if (mode == 'fill') {
    let depth = Math.max(1, Math.min(24, Math.floor(Number(op.depth) || 12)))
    // v0.36: a river or a pond is not a hole (11-28 16:31 "fill around 12" by a river = 2074 cells for 32 dirt).
    // Water at the top of a column that joins 10+ wet columns (inside the box and 4 blocks around it) is left alone,
    // unless the player asked for water (op.water); puddles and lava are still filled.
    let wetTop = (x, z) => {
      // the first thing below the box top that is not air or a plant (a river bank: air over water)
      for (let y = bx[4]; y >= bx[1] - 4; y--) {
        if (companionHubWetAt(level, x, y, z)) return true
        let id = companionHubShort(String(level.getBlock(x, y, z).id))
        if (!(id == 'air' || id == 'cave_air' || companionHubSoft.test(id))) return false
      }
      return false
    }
    let wetBig = {}
    if (!op.water) {
      let seen = {}
      for (let x = bx[0]; x <= bx[3]; x++) for (let z = bx[2]; z <= bx[5]; z++) {
        let k0 = x + ',' + z
        if (seen[k0] || !wetTop(x, z)) continue
        let q = [[x, z]], comp = []
        seen[k0] = true
        while (q.length && comp.length < 400) {
          let c = q.shift()
          comp.push(c)
          ;[[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(d => {
            let nx = c[0] + d[0], nz = c[1] + d[1], k = nx + ',' + nz
            if (seen[k] || nx < bx[0] - 4 || nx > bx[3] + 4 || nz < bx[2] - 4 || nz > bx[5] + 4) return
            seen[k] = true
            if (wetTop(nx, nz)) q.push([nx, nz])
          })
        }
        if (comp.length >= 10) comp.forEach(c => { wetBig[c[0] + ',' + c[1]] = true })
      }
    }
    for (let x = bx[0]; x <= bx[3]; x++) for (let z = bx[2]; z <= bx[5]; z++) {
      if (wetBig[x + ',' + z]) { wetSkipped++; continue }
      let col = []
      for (let y = bx[4]; y >= bx[1] - depth; y--) {
        let id = companionHubShort(String(level.getBlock(x, y, z).id))
        if (!companionHubOpenCell(id)) { if (y < bx[1]) break; continue }
        col.push([x, y, z])
      }
      col.reverse().forEach(c => cells.push(c))
    }
    cells.sort((a, b) => a[1] - b[1])
    // v0.36: around the player (no marked area): the 400 cells nearest to the player, not a whole valley
    if (op.around && cells.length > 400 && pl) {
      let ox = Math.floor(pl.x), oz = Math.floor(pl.z)
      cells = cells.map(c => [c, Math.abs(c[0] - ox) + Math.abs(c[2] - oz)]).sort((a, b) => a[1] - b[1]).slice(0, 400).map(a => a[0]).sort((a, b) => a[1] - b[1])
    }
  } else if (mode == 'clear') {
    let floorKeep = Boolean(op.keepFloor)
    if (op.level) bx[4] = Math.max(bx[4], bx[1] + Math.max(1, Math.min(24, Math.floor(Number(op.h) || 12))))
    for (let y = bx[4]; y >= bx[1]; y--) for (let x = bx[0]; x <= bx[3]; x++) for (let z = bx[2]; z <= bx[5]; z++) {
      if (floorKeep && y == bx[1]) { let fid = companionHubTry(() => companionHubShort(String(level.getBlock(x, y, z).id))) || ''; if (!fid || companionHubOpenCell(fid) || companionHubWildGround.test(fid)) continue }
      cells.push([x, y, z])
    }
  } else if (mode == 'replace') {
    let from = (op.from || []).map(String)
    if (op.flood) {
      // the wall the player looks at: same block id, touching, inside the box
      let sx = Math.floor(Number(op.sx)), sy = Math.floor(Number(op.sy)), sz = Math.floor(Number(op.sz))
      let sid = companionHubShort(String(level.getBlock(sx, sy, sz).id))
      if (companionHubOpenCell(sid)) return fail('nothing solid where you look')
      from = ['=' + sid]
      let seen = {}, q = [[sx, sy, sz]]
      while (q.length && cells.length < 600) {
        let c = q.shift(), k = c.join(',')
        if (seen[k]) continue
        seen[k] = true
        if (c[0] < bx[0] || c[0] > bx[3] || c[1] < bx[1] || c[1] > bx[4] || c[2] < bx[2] || c[2] > bx[5]) continue
        if (companionHubShort(String(level.getBlock(c[0], c[1], c[2]).id)) != sid) continue
        cells.push(c)
        ;[[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].forEach(d => q.push([c[0] + d[0], c[1] + d[1], c[2] + d[2]]))
      }
    } else {
      for (let y = bx[1]; y <= bx[4]; y++) for (let x = bx[0]; x <= bx[3]; x++) for (let z = bx[2]; z <= bx[5]; z++) {
        let id = companionHubShort(String(level.getBlock(x, y, z).id))
        if (!companionHubOpenCell(id) && companionHubFromHit(id, from)) cells.push([x, y, z])
      }
    }
    op.from = from
  } else return fail('unknown mode ' + mode)
  if (!cells.length) return companionHubEvent({ kind: 'blocks', state: 'done', op: Number(op.id), name: name, mode: mode, done: 0, skipped: 0, got: {}, wet: wetSkipped, reason: mode == 'fill' ? (wetSkipped ? 'no holes there (only a river / pond, left alone)' : 'no holes there') : mode == 'replace' ? 'nothing to replace there' : 'nothing to clear there', box: bx })
  companionHubTry(() => e.controller.cancelUserTask())
  let to = String(op.to || '').toLowerCase().replace('minecraft:', '')
  companionHubBlockJobs.push({ id: Number(op.id), level: Boolean(op.level), name: name, mode: mode, box: bx, cells: cells, i: 0, done: 0, skipped: 0, got: {}, used: {}, to: to, from: op.from || [], force: Boolean(op.force), all: Boolean(op.all), walking: false, progressAt: Date.now(), dim: dim, state: 'work', along: op.along ? String(op.along) : '', alongId: String(op.alongId || ''), one: Boolean(op.one) })
  if (op.along) return
  companionHubEvent({ kind: 'blocks', state: 'start', op: Number(op.id), name: name, mode: mode, total: cells.length, box: bx, to: to, wet: wetSkipped, one: Boolean(op.one), block: op.oneId || '' })
  companionHubTell(server, '§7[허브] ' + name + ': ' + (op.one ? (op.oneId || '블록') + ' 캐기 (' + bx[0] + ', ' + bx[1] + ', ' + bx[2] + ')' : (mode == 'fill' ? '구멍 메우기' : mode == 'clear' ? '밀기' : '블록 바꾸기') + ' 시작 (' + cells.length + '칸)') + '§r')
}
function companionHubBlocksEnd(server, j, state, reason) {
  companionHubBaseHandEnd[String(j.name).toLowerCase()] = Date.now()   // v0.35.1: the base guard lets its work stand
  let e = companionHubByName(server, j.name)
  if (e && j.walking) companionHubTry(() => e.controller.cancelUserTask())
  if (j.along) {
    // v0.36.2: picked up on the way - quiet, then back to following
    if (e) companionHubFollowAgain(e, j.along)
    let a = companionHubAlong[String(j.name).toLowerCase()]
    if (a && state == 'done') a.at = Date.now() - 4000   // the next one (the rest of a vein) soon
    companionHubEvent({ kind: 'along', name: j.name, state: state, block: j.alongId || '', got: j.got, reason: reason || '' })
    return false
  }
  if (!reason && j.hardSkip) reason = j.hardSkip + ' left alone: it needs a diamond pickaxe'
  companionHubEvent({ kind: 'blocks', state: state, op: j.id, name: j.name, mode: j.mode, done: j.done, skipped: j.skipped, total: j.cells.length, got: j.got, used: j.used, reason: reason || '', box: j.box, to: j.to, one: Boolean(j.one) })
  companionHubTell(server, '§7[허브] ' + j.name + ': ' + (j.one ? '블록 캐기' : j.mode == 'fill' ? '구멍 메우기' : j.mode == 'clear' ? '밀기' : '블록 바꾸기') + ' ' + (state == 'done' ? (j.one ? (j.done ? '끝' : '못 함 (' + (reason || '그대로 둠') + ')') : '끝 (' + j.done + '칸)') : '멈춤 (' + (reason || state) + ')') + '§r')
  return false
}
// the block it puts in: op.to when it has it, else (fill) a plain filler
function companionHubBlockItem(e, j) {
  let c = companionHubCounts(e)
  if (j.to) {
    if (c[j.to] > 0) return j.to
    if (companionHubGroups[j.to]) { let best = companionHubPick(e, [j.to]); if (best) return best }
    return null
  }
  if (j.mode == 'fill') { if (c.dirt > 0) return 'dirt'; return companionHubFiller(e) }
  return null
}
function companionHubBlocksTick(server) {
  if (!companionHubBlockJobs.length) return
  let perStep = Math.max(1, Math.min(6, Math.round(Number(companionHubCfg.buildSpeed || 2))))
  companionHubBlockJobs = companionHubBlockJobs.filter(j => {
    let e = companionHubByName(server, j.name)
    if (!e) return companionHubBlocksEnd(server, j, 'failed', 'companion not found')
    let level = e.level, dim = j.dim
    if (j.state == 'need') { if (!j.needFrom) j.needFrom = Date.now(); if (Date.now() - j.needFrom > 1500000) return companionHubBlocksEnd(server, j, 'stalled', 'no blocks for 25 minutes'); j.progressAt = Date.now() }
    // v0.37.2: it went to fetch blocks for this job: let the fetching run until it has enough (or ends, or 4 minutes)
    if (j.gatherUntil) {
      let have = j.gatherItem ? (companionHubCounts(e)[j.gatherItem] || 0) : 0
      let running = companionHubBusy(e) !== false && Date.now() - (j.gatherFrom || 0) > 1500
      if (Date.now() < j.gatherUntil && have < j.gatherWant && (running || Date.now() - (j.gatherFrom || 0) < 6000)) { j.progressAt = Date.now(); return true }
      j.gatherUntil = 0
    }
    if (Date.now() - j.progressAt > 300000) return companionHubBlocksEnd(server, j, 'stalled', 'no progress for 5 minutes')
    // v0.55.0: putting things away mid-clear - wait for that trip, then go on where it stopped
    if (j.storeWait) {
      if (companionHubStores.some(s2 => s2.name.toLowerCase() == j.name.toLowerCase()) && Date.now() - j.storeWait < 240000) { j.progressAt = Date.now(); return true }
      j.storeWait = 0; j.walking = false
    }
    let n = 0, scan = 0
    while (n < perStep && j.i < j.cells.length) {
      if (++scan > 400) break   // v0.50.2: a big clear is mostly air - at most 400 cells looked at per step (no lag spike)
      let c = j.cells[j.i], x = c[0], y = c[1], z = c[2]
      let b = level.getBlock(x, y, z)
      let id = companionHubShort(String(b.id))
      let prot = companionHubProtected(dim, x, y, z)
      // what this cell needs
      let take = false, put = false
      if (j.mode == 'fill') put = companionHubOpenCell(id)
      else if (j.mode == 'clear') take = !companionHubOpenCell(id) || (id != 'air' && id != 'cave_air' && id != 'water' && id != 'lava')
      else take = put = !companionHubOpenCell(id) && companionHubFromHit(id, j.from) && id != j.to
      if (id == 'air' || id == 'cave_air') take = false
      if (take && x == Math.floor(e.x) && z == Math.floor(e.z) && y < Math.floor(e.y)) {
        j.skipped++; j.i++
        if (j.one) return companionHubBlocksEnd(server, j, 'failed', 'the block is directly below my feet')
        continue
      }
      if (j.mode == 'clear' && (id == 'water' || id == 'lava')) take = false
      let wildOk = j.one || j.mode != 'clear' || (prot ? (companionHubWildGround.test(id) || (j.force && (/_leaves$|_sapling$|^(vine|glow_lichen|cobweb)$/.test(id) || companionHubTreeLog(level, x, y, z, id, j)))) : (j.all || companionHubNatural.test(id) || companionHubClearable.test(id) || companionHubTreeLog(level, x, y, z, id, j)))
      if (take && !j.one && companionHubFarmGuardOn() && (companionHubIsFarmland(id) || companionHubSprinklerRe.test(id) || companionHubIsFarmland(companionHubTry(() => String(level.getBlock(x, y - 1, z).id)) || ''))) { j.skipped++; j.i++; continue }
      if (take && (companionHubKeepAlways.test(id) || !wildOk || (prot && !j.force) || (j.mode == 'clear' && !j.all && companionHubBuilt(dim, x, y, z)))) { j.skipped++; j.i++; continue }
      // v0.38.3: obsidian & co. only with a diamond pickaxe (it would just vanish otherwise)
      if (take && companionHubHardPick.test(id) && companionHubPickTier(e) < 3) { j.skipped++; j.i++; j.hardSkip = id; continue }
      if (!take && !put) { j.i++; continue }
      if (companionHubOccupied(server, x, y, z) && put) { j.waitCell = (j.waitCell || 0) + 1; if (j.waitCell > 40) { j.skipped++; j.i++; j.waitCell = 0 } ; break }
      let item = put ? companionHubBlockItem(e, j) : null
      if (put && !item) {
        if (j.state != 'need') {
          let left = j.cells.length - j.i
          j.state = 'need'; j.needFrom = Date.now()
          companionHubEvent({ kind: 'blocks', state: 'need', op: j.id, name: j.name, mode: j.mode, to: j.to || 'dirt or cobblestone', count: left, done: j.done, total: j.cells.length })
        }
        return true
      }
      j.state = 'work'; j.needFrom = 0
      let dx = e.x - (x + 0.5), dy = e.y - (y + 0.5), dz = e.z - (z + 0.5)
      // v0.51.1 (12-08 22:47-22:53: a clear 12 high stood still for minutes - the tree tops 8-11 above the ground were
      // never "within 7" from any spot on the ground, so it walked to each one for 40 s): reach = near enough on the
      // ground (6 sideways) and from 6 below to 13 above its feet (whole trees, like felling); straight above or below
      // beyond that cannot be reached by walking - left at once
      let side = Math.sqrt(dx * dx + dz * dz), up = (y + 0.5) - e.y
      let reach = side <= 6 && up >= -6 && up <= 13
      if (!reach && side <= 3) { j.skipped++; j.i++; continue }
      if (!reach) {
        if (j.walkCell != j.i) { j.walkCell = j.i; j.walkFrom = Date.now(); j.walkTry = 0 }
        // v0.35.2: a walk that gets nowhere (11-28 16:32 Steve stood 5 minutes by a crafting table: the spot next to the
        // hole could not be reached, the walk never ended, and the old 25 s give-up only ran once the walk had ended)
        let stale = j.walking && Date.now() - (j.walkAt || 0) > 12000
        if (!j.walking || stale || (companionHubBusy(e) === false && Date.now() - (j.walkAt || 0) > 4000)) {
          if (Date.now() - (j.walkFrom || 0) > 40000) { j.skipped++; j.i++; j.walking = false; companionHubTry(() => e.controller.cancelUserTask()); continue }
          if (stale) j.walkTry = (j.walkTry || 0) + 1
          j.walking = true; j.walkAt = Date.now()
          // stand two blocks off the cell on its own side (not inside the wall it works on); each try that gets nowhere
          // turns the side by 90 degrees
          let ax = e.x - (x + 0.5), az = e.z - (z + 0.5), al = Math.sqrt(ax * ax + az * az) || 1
          ax /= al; az /= al
          for (let r = 0; r < (j.walkTry || 0) % 4; r++) { let t = ax; ax = -az; az = t }
          let tx = Math.floor(x + 0.5 + ax * 2), tz = Math.floor(z + 0.5 + az * 2)
          if (companionHubGoXZ) companionHubTry(() => { let t = new companionHubGoXZ(tx, tz); companionHubSoftWalk(e, t); e.controller.runUserTask(t) })
        }
        return true
      }
      if (j.walking) { companionHubTry(() => e.controller.cancelUserTask()); j.walking = false }
      if (take && j.mode == 'clear' && !j.noStore && companionHubCfg.clearStore !== false) {
        let free = companionHubFreeSlots(e)
        if (free !== null && free <= 1) {
          companionHubTry(() => companionHubTidyPack(e))
          free = companionHubFreeSlots(e)
          if (free !== null && free <= 1) {
            let how = companionHubTry(() => companionHubClearStore(server, e, j)) || ''
            if (how) { j.storeWait = Date.now(); j.stores = (j.stores || 0) + 1; companionHubTell(server, '§7[허브] ' + j.name + ': 주머니가 꽉 차서 ' + how + '에 넣고 올게요§r'); return true }
            j.noStore = true
            companionHubTell(server, '§7[허브] ' + j.name + ': 주머니가 꽉 찼는데 넣을 상자가 없어서 나머지는 바닥에 둬요§r')
          }
        }
      }
      let ok = true
      if (take) {
        if (companionHubCfg.blockFx !== false) companionHubTry(() => companionHubBreakFx(e, level, x, y, z, b, n == 0))
        ok = companionHubHarvestBlock(e,b,id,j.got)
        if (ok && /_leaves$|_wart_block$/.test(id)) { if (!j.leaves) j.leaves = []; if (j.leaves.length < 400) j.leaves.push([x, y, z]) }
      }
      if (ok && put) {
        let got = companionHubTake(e, item, 1)
        if (!got.length) { j.state = 'need'; break }
        ok = companionHubTry(() => { level.getBlock(x, y, z).set('minecraft:' + item); return true }) === true
        if (ok) j.used[item] = (j.used[item] || 0) + 1
        else companionHubPut(e, got)
      }
      if (ok) j.done++; else j.skipped++
      j.i++; n++; j.progressAt = Date.now(); j.waitCell = 0
    }
    if (j.i >= j.cells.length) return companionHubBlocksEnd(server, j, 'done', '')
    return true
  })
}
// v0.55.0: a block taken by the hub looks like a block broken by hand - the arm swings, the block's own break sound and
// crumbs (vanilla level event 2001); one swing per step is enough
let companionHubBlockPos = null, companionHubHandEnum = null
function companionHubBreakFx(e, level, x, y, z, b, swing) {
  if (!companionHubBlockPos) companionHubBlockPos = Java.loadClass('net.minecraft.core.BlockPos')
  if (!companionHubHandEnum) companionHubHandEnum = companionHubTry(() => Java.loadClass('net.minecraft.world.InteractionHand')) || null
  let a = companionHubFaceAngles(e, x + 0.5, y + 0.5, z + 0.5)
  companionHubTurn(e, a[0], a[1], 40)
  if (swing && companionHubHandEnum) companionHubTry(() => e.swing(companionHubHandEnum.MAIN_HAND, true))
  let pos = new companionHubBlockPos(x, y, z)
  companionHubTry(() => level.levelEvent(2001, pos, companionHubBlockCls.getId(level.getBlockState(pos))))
}
// full pockets during a clear: the backpack first (the same rules as companionHubTidy) …
function companionHubTidyPack(e) {
  if (!companionHubPackInv(e)) return
  let inv = companionHubTry(() => e.getLivingInventory())
  for (let i = 0; inv && i < inv.main.size() && (companionHubFreeSlots(e) || 0) < 4; i++) {
    let st = companionHubTry(() => inv.main.get(i))
    if (!st || st.isEmpty()) continue
    let id = companionHubShort(st.id)
    if (companionHubPackKeep.test(id) || companionHubTry(() => st.isEdible()) === true || companionHubIsPack(st)) continue
    let before = Number(st.count), rest = companionHubPackStore(e, st.copy()), left = rest ? Number(rest.count) : 0
    if (left < before) inv.main.set(i, left > 0 ? rest : companionHubEmpty)
  }
}
// … then a chest: the one it used last time in this job, one near by it may use, one it makes, or the base's chests
// (protected places) within 96. Returns where it goes ('' = nowhere).
function companionHubClearStore(server, e, j) {
  let level = e.level, dim = companionHubDim(e), me = String(j.name).toLowerCase()
  let keepIds = ((companionHubCfg.jobItems || {})[me] || []).map(String)
  let roomy = c => companionHubChestCounts(c.be).free >= 2
  let go = (c, why) => {
    companionHubStores = companionHubStores.filter(s2 => s2.name.toLowerCase() != me)
    companionHubStores.push({ id: Date.now(), mode: 'store', name: j.name, items: [], at: [c.x, c.y, c.z], preset: c, until: Date.now() + 150000, walking: false, why: 'full', keepIds: keepIds })
    j.chestAt = [c.x, c.y, c.z]
    return why
  }
  let near = companionHubTry(() => companionHubChests(level, e.x, e.y, e.z, 24)) || []
  if (j.chestAt) { let c = near.find(c2 => c2.x == j.chestAt[0] && c2.y == j.chestAt[1] && c2.z == j.chestAt[2]); if (c && roomy(c)) return go(c, '아까 그 상자') }
  let own = companionHubArr(companionHubCfg.ownChests)
  let mine = near.find(c => roomy(c) && own.some(o => Math.abs(o[0] - c.x) <= 1 && o[1] == c.y && Math.abs(o[2] - c.z) <= 1 && String(o[3]).toLowerCase() == me))
  if (mine) return go(mine, '내 상자')
  if (companionHubCfg.fullFix !== false) {
    let before = companionHubFullPlaced
    companionHubFullPlaced = null
    let made = companionHubTry(() => companionHubMakeChestHere(server, e)) === true
    let spot = companionHubFullPlaced
    companionHubFullPlaced = before
    if (made && spot) {
      let c = (companionHubTry(() => companionHubChests(level, spot[0], spot[1], spot[2], 2)) || [])[0]
      if (c) return go(c, '새로 만든 상자')
      companionHubStores = companionHubStores.filter(s2 => s2.name.toLowerCase() != me)
      companionHubStores.push({ id: Date.now(), mode: 'store', name: j.name, items: [], at: spot, until: Date.now() + 60000, walking: false, why: 'full', keepIds: keepIds })
      j.chestAt = spot
      return '새로 만든 상자'
    }
  }
  let base = (companionHubTry(() => companionHubChests(level, e.x, e.y, e.z, 96)) || []).filter(c => roomy(c) && companionHubTry(() => companionHubProtected(dim, c.x, c.y, c.z)) && !own.some(o => Math.abs(o[0] - c.x) <= 1 && o[1] == c.y && Math.abs(o[2] - c.z) <= 1 && String(o[3]).toLowerCase() != me))
  if (base.length) return go(base[0], '기지 상자')
  return ''
}
${companionHubWoodPlan.toString()}
function companionHubMakeWood(server,op) {
  let item=String(op.item), e=companionHubByName(server,op.name)
  let res={kind:'craft',name:String(op.name),item:item,op:Number(op.id),ok:false,n:0}
  let fail=reason=>{ res.reason=reason; companionHubEvent(res) }
  if (!e) return fail('not found')
  let plan=companionHubWoodPlan(companionHubCounts(e),item,Number(op.n))
  if (!plan) return fail('missing recipe ingredients in pockets')
  let output=[Item.of('minecraft:'+item,plan.n)]
  if (plan.spare) output.push(Item.of('minecraft:'+plan.plank,plan.spare))
  if (output.some(s=>!s || s.isEmpty()) || companionHubFreeSlots(e)<output.length) return fail('check recipe or free inventory slots')
  Object.keys(plan.take).forEach(k=>companionHubTake(e,k,plan.take[k]))
  companionHubPut(e,output)
  res.ok=true; res.n=plan.n; res.logs=plan.logs; res.planks=plan.planks
  companionHubEvent(res)
}
// v0.133.0: an ordinary recipe the hub worked out from the pockets (handcraft.mjs): exact ingredients out, result in
function companionHubMakeItem(server, op) {
  let item = String(op.item), e = companionHubByName(server, op.name)
  let res = { kind: 'craft', hand: true, name: String(op.name), item: item, op: Number(op.id) || 0, ok: false, n: 0 }
  let fail = reason => { res.reason = reason; companionHubEvent(res) }
  if (!e) return fail('not found')
  let take = companionHubArr(op.take).map(t => [String(t[0]), Number(t[1]) || 0]), put = companionHubArr(op.put).map(t => [String(t[0]), Number(t[1]) || 0])
  let c = companionHubCounts(e)
  let short = take.filter(t => !(t[1] > 0) || !((c[t[0]] || 0) >= t[1]))
  let free = op.free === true && companionHubCreative(server)   // v0.160.0: furniture costs nothing in a creative world
  if ((!take.length && !free) || !put.length) return fail('no recipe')
  if (short.length) return fail('the pockets changed, now short of ' + short.map(t => t[0]).join(', '))
  let out = []
  put.forEach(t => {
    let one = companionHubTry(() => Item.of('minecraft:' + t[0], 1)), max = one ? companionHubTry(() => Number(one.getMaxStackSize())) || 64 : 0
    if (!one || companionHubTry(() => one.isEmpty()) === true) { out.push(null); return }
    for (let left = t[1]; left > 0; left -= max) out.push(Item.of('minecraft:' + t[0], Math.min(left, max)))
  })
  if (out.some(s => !s || s.isEmpty())) return fail('unknown result')
  if (companionHubFreeSlots(e) < out.length) return fail('no free pocket')
  take.forEach(t => companionHubTake(e, t[0], t[1]))
  companionHubPut(e, out)
  companionHubTry(() => e.swing(companionHubTry(() => Java.loadClass('net.minecraft.world.InteractionHand').MAIN_HAND), true))
  res.ok = true; res.n = Number(op.n) || 1
  companionHubEvent(res)
  companionHubTell(server, '§7[허브] ' + companionHubLabel(e) + ': ' + item + ' ' + res.n + '개 만듦§r')
}
function companionHubCraftChests(server, op) {
  let res = { kind: 'craft', name: String(op.name), item: 'chest', n: 0, ok: false, reason: '', op: Number(op.id) || 0, planks: 0, logs: 0 }
  let e = companionHubByName(server, op.name)
  if (!e) { res.reason = 'not found'; companionHubEvent(res); return }
  let want = Math.max(1, Math.min(8, Math.floor(Number(op.n) || 1)))
  let c = companionHubCounts(e)
  let planks = Object.keys(c).filter(k => /_planks$/.test(k))
  let logs = Object.keys(c).filter(k => /_(log|stem|wood|hyphae)$/.test(k) && !/fire_log/.test(k)).sort((a, b) => (a.indexOf(':') < 0 ? 0 : 1) - (b.indexOf(':') < 0 ? 0 : 1))
  let havePlanks = planks.reduce((a, k) => a + c[k], 0), haveLogs = logs.reduce((a, k) => a + c[k], 0)
  let n = Math.min(want, Math.floor((havePlanks + haveLogs * 4) / 8))
  if (n < 1) { res.reason = 'not enough wood (8 planks or 2 logs a chest; carries ' + havePlanks + ' planks, ' + haveLogs + ' logs)'; companionHubEvent(res); return }
  let needPlanks = 8 * n
  let fromPlanks = Math.min(havePlanks, needPlanks), left = fromPlanks
  planks.forEach(k => { if (left > 0) { let n2 = Math.min(left, c[k]); companionHubTake(e, k, n2); left -= n2 } })
  let rest = needPlanks - fromPlanks, logsNeed = Math.ceil(rest / 4), firstLog = ''
  left = logsNeed
  logs.forEach(k => { if (left > 0) { let n2 = Math.min(left, c[k]); if (!firstLog) firstLog = k; companionHubTake(e, k, n2); left -= n2 } })
  let spare = logsNeed * 4 - rest
  if (spare > 0) {
    let pid = firstLog.replace(/^stripped_/, '').replace(/:stripped_/, ':').replace(/_(log|wood)$/, '_planks').replace(/_(stem|hyphae)$/, '_planks')
    let st = companionHubTry(() => Item.of(pid.indexOf(':') < 0 ? 'minecraft:' + pid : pid, spare))
    if (!st || companionHubTry(() => st.isEmpty()) === true) st = companionHubTry(() => Item.of('minecraft:oak_planks', spare))
    if (st) companionHubPut(e, [st])
  }
  let chests = companionHubTry(() => Item.of('minecraft:chest', n))
  if (chests) companionHubPut(e, [chests])
  companionHubTry(() => e.swing(companionHubTry(() => Java.loadClass('net.minecraft.world.InteractionHand').MAIN_HAND), true))
  companionHubTry(() => server.runCommandSilent('playsound minecraft:block.wood.place player @a ' + Math.floor(e.x) + ' ' + Math.floor(e.y) + ' ' + Math.floor(e.z) + ' 0.6 1'))
  res.n = n; res.ok = true; res.planks = fromPlanks; res.logs = logsNeed
  companionHubEvent(res)
  companionHubTell(server, '§7[허브] ' + companionHubLabel(e) + ': 상자 ' + n + '개 만듦 (판자 ' + fromPlanks + (logsNeed ? ' · 원목 ' + logsNeed : '') + ')§r')
}
// v0.66.2: a bed from 3 wool of one colour + 3 planks (a log = 4 planks), the plain recipe - in modpacks the mod's
// craft planner picks a re-dye recipe (any bed + dye) and never gets there
function companionHubCraftBeds(server, op) {
  let color = String(op.color || 'white').replace(/[^a-z_]/g, '')
  let res = { kind: 'craft', name: String(op.name), item: color + '_bed', n: 0, ok: false, reason: '', op: Number(op.id) || 0, planks: 0, logs: 0 }
  let e = companionHubByName(server, op.name)
  if (!e) { res.reason = 'not found'; companionHubEvent(res); return }
  let want = Math.max(1, Math.min(4, Math.floor(Number(op.n) || 1)))
  let c = companionHubCounts(e)
  let wool = c[color + '_wool'] || 0
  let planks = Object.keys(c).filter(k => /_planks$/.test(k))
  let logs = Object.keys(c).filter(k => /_(log|stem|wood|hyphae)$/.test(k) && !/fire_log/.test(k)).sort((a, b) => (a.indexOf(':') < 0 ? 0 : 1) - (b.indexOf(':') < 0 ? 0 : 1))
  let havePlanks = planks.reduce((a, k) => a + c[k], 0), haveLogs = logs.reduce((a, k) => a + c[k], 0)
  let n = Math.min(want, Math.floor(wool / 3), Math.floor((havePlanks + haveLogs * 4) / 3))
  if (n < 1) { res.reason = 'needs 3 ' + color + '_wool + 3 planks a bed (carries ' + wool + ' wool, ' + havePlanks + ' planks, ' + haveLogs + ' logs)'; companionHubEvent(res); return }
  companionHubTake(e, color + '_wool', 3 * n)
  let needPlanks = 3 * n
  let fromPlanks = Math.min(havePlanks, needPlanks), left = fromPlanks
  planks.forEach(k => { if (left > 0) { let n2 = Math.min(left, c[k]); companionHubTake(e, k, n2); left -= n2 } })
  let rest = needPlanks - fromPlanks, logsNeed = Math.ceil(rest / 4), firstLog = ''
  left = logsNeed
  logs.forEach(k => { if (left > 0) { let n2 = Math.min(left, c[k]); if (!firstLog) firstLog = k; companionHubTake(e, k, n2); left -= n2 } })
  let spare = logsNeed * 4 - rest
  if (spare > 0) {
    let pid = firstLog.replace(/^stripped_/, '').replace(/:stripped_/, ':').replace(/_(log|wood)$/, '_planks').replace(/_(stem|hyphae)$/, '_planks')
    let st = companionHubTry(() => Item.of(pid.indexOf(':') < 0 ? 'minecraft:' + pid : pid, spare))
    if (!st || companionHubTry(() => st.isEmpty()) === true) st = companionHubTry(() => Item.of('minecraft:oak_planks', spare))
    if (st) companionHubPut(e, [st])
  }
  let beds = companionHubTry(() => Item.of('minecraft:' + color + '_bed', n))
  if (beds) companionHubPut(e, [beds])
  companionHubTry(() => e.swing(companionHubTry(() => Java.loadClass('net.minecraft.world.InteractionHand').MAIN_HAND), true))
  companionHubTry(() => server.runCommandSilent('playsound minecraft:block.wool.place player @a ' + Math.floor(e.x) + ' ' + Math.floor(e.y) + ' ' + Math.floor(e.z) + ' 0.6 1'))
  res.n = n; res.ok = true; res.planks = fromPlanks; res.logs = logsNeed
  companionHubEvent(res)
  companionHubTell(server, '§7[허브] ' + companionHubLabel(e) + ': 침대 ' + n + '개 만듦 (' + color + ' 양털 ' + (3 * n) + ' · 판자 ' + fromPlanks + (logsNeed ? ' · 원목 ' + logsNeed : '') + ')§r')
}
// a chest from its planks / logs (or one it carries), put down right here
function companionHubMakeChestHere(server, e) {
  let c = companionHubCounts(e), made = false
  if (!((c['chest'] || 0) > 0)) {
    let planks = Object.keys(c).filter(k => /_planks$/.test(k)), have = 0
    planks.forEach(k => { have += c[k] })
    let logs = Object.keys(c).filter(k => /_(log|stem)$/.test(k) && !/^stripped_/.test(k))
    if (have >= 8) { let need = 8; planks.forEach(k => { if (need > 0) { let n2 = Math.min(need, c[k]); companionHubTake(e, k, n2); need -= n2 } }) }
    else if (logs.length && logs.reduce((a, k) => a + c[k], 0) >= 2) { let need = 2; logs.forEach(k => { if (need > 0) { let n2 = Math.min(need, c[k]); companionHubTake(e, k, n2); need -= n2 } }) }
    else return false
    made = true
  }
  companionHubPlaceChest(server, { name: companionHubName(e), why: 'full', made: made })
  return Boolean(companionHubFullPlaced)
}
let companionHubTypingNow = {}
function companionHubTypingTag(name) { return 'chub_t_' + String(name).toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 24) }
function companionHubTypingOff(server, key) {
  let t = companionHubTypingNow[key]
  delete companionHubTypingNow[key]
  if (t) companionHubTry(() => server.runCommandSilent('kill @e[type=minecraft:text_display,tag=' + t.tag + ']'))
}
function companionHubTyping(server, op) {
  let e = companionHubByName(server, op.name)
  let key = String(op.name || '').toLowerCase()
  if (!e || op.on === false || companionHubCfg.typingBubble === false) return companionHubTypingOff(server, key)
  let tag = companionHubTypingTag(companionHubName(e))
  let cur = companionHubTypingNow[key]
  if (cur && cur.alive) { cur.until = Date.now() + 45000; return }
  companionHubTry(() => server.runCommandSilent('kill @e[type=minecraft:text_display,tag=' + tag + ']'))
  let y = Number(e.y) + 2.15
  let nbt = '{Tags:["chub_typing","' + tag + '"],billboard:"center",see_through:0b,shadow:0b,background:1610612736,line_width:60,text:' + "'" + '{"text":"···","color":"white"}' + "'" + ',transformation:{translation:[0f,0.32f,0f],left_rotation:[0f,0f,0f,1f],right_rotation:[0f,0f,0f,1f],scale:[0.75f,0.75f,0.75f]}}'
  companionHubTry(() => server.runCommandSilent('execute in ' + companionHubDim(e) + ' run summon minecraft:text_display ' + Number(e.x).toFixed(2) + ' ' + y.toFixed(2) + ' ' + Number(e.z).toFixed(2) + ' ' + nbt))
  let d = null
  companionHubTry(() => { let it = e.level.getAllEntities().iterator(); while (it.hasNext()) { let x = it.next(); if (x && companionHubTry(() => x.getTags().contains(tag))) { d = x; break } } })
  if (d) companionHubTry(() => d.startRiding(e, true))
  companionHubTypingNow[key] = { tag: tag, until: Date.now() + 45000, n: 0, alive: Boolean(d) }
}
let companionHubTypingClean = false
function companionHubTypingTick(server) {
  // bubbles left from before a /reload or a crash go first
  if (!companionHubTypingClean) { companionHubTypingClean = true; companionHubTry(() => server.runCommandSilent('kill @e[type=minecraft:text_display,tag=chub_typing]')) }
  let where = companionHubCfg.typingBubble === false ? 'off' : String(companionHubCfg.typingWhere || 'chat')
  let list = where == 'off' ? [] : companionHubStrs(companionHubCfg.typing || [])
  companionHubTry(() => { global.companionHubTyping = list.map(n => { let e = companionHubByName(server, n); return e ? companionHubName(e) : n }) })
  let want = where == 'head' ? list : []
  want.forEach(n => { if (!companionHubTypingNow[n]) companionHubTyping(server, { name: n, on: true }) })
  Object.keys(companionHubTypingNow).forEach(key => { if (!companionHubTypingNow[key].op && want.indexOf(key) < 0) companionHubTypingOff(server, key) })
  Object.keys(companionHubTypingNow).forEach(key => {
    let t = companionHubTypingNow[key]
    if (!t) return
    if (Date.now() > t.until || !companionHubByName(server, key)) return companionHubTypingOff(server, key)
    t.n = (t.n + 1) % 3
    let dots = ['·  ', '·· ', '···'][t.n]
    companionHubTry(() => server.runCommandSilent('data merge entity @e[type=minecraft:text_display,tag=' + t.tag + ',limit=1] {text:' + "'" + '{"text":"' + dots + '","color":"white"}' + "'" + '}'))
  })
}
// marking an area: the block the player looks at (or where they stand)
function companionHubMark(server, op) {
  let p = companionHubOwner(server)
  if (!p) return
  // For building marks only, use a fluid-aware hit so a lake selects its surface.
  let hit = op.surface && companionHubTry(()=>{
    let picked=p.pick(96,1,true)
    return String(picked.getType())=='BLOCK' ? p.level.getBlock(picked.getBlockPos()) : null
  })
  if (!hit) hit=companionHubTry(() => p.rayTrace(96).block)
  let x, y, z, id = '', feet = false
  if (hit && companionHubTry(() => String(hit.id)) && !/air$/.test(String(hit.id))) { x = Number(hit.x); y = Number(hit.y); z = Number(hit.z); id = companionHubShort(String(hit.id)) }
  else { feet = true; x = Math.floor(p.x); y = Math.floor(p.y) - 1; z = Math.floor(p.z); id = companionHubTry(() => companionHubShort(String(p.level.getBlock(x, y, z).id))) || '' }
  companionHubTry(() => server.runCommandSilent('execute in ' + companionHubDim(p) + ' run particle minecraft:end_rod ' + (x + 0.5) + ' ' + (y + 1.1) + ' ' + (z + 0.5) + ' 0.2 0.4 0.2 0.01 20'))
  let yaw = companionHubFacingYaw(p)
  if (yaw != null) yaw = Math.round(yaw)
  companionHubEvent({ kind: 'mark', n: Number(op.n) || 1, x: x, y: y, z: z, block: id, dim: companionHubDim(p), look: Boolean(op.look), feet: feet, yaw: yaw, px: companionHubTry(() => Math.floor(p.x)), pz: companionHubTry(() => Math.floor(p.z)) })
}
// v0.50.0: "!여기봐" / "저기 봐" - the spot the player points at (up to 96 blocks): a little column of particles, the
// companions near by turn to look at it for a few seconds, and the hub hears where it is (event 'ping')
let companionHubPingLook = null
function companionHubPing(server, op) {
  let p = companionHubOwner(server)
  if (!p) return
  let hit = companionHubTry(() => p.rayTrace(96).block)
  let x, y, z, id = ''
  if (hit && companionHubTry(() => String(hit.id)) && !/air$/.test(String(hit.id))) { x = Number(hit.x); y = Number(hit.y); z = Number(hit.z); id = companionHubShort(String(hit.id)) }
  else {
    let lk = p.getLookAngle()
    x = Math.floor(Number(p.x) + Number(lk.x()) * 48); y = Math.floor(companionHubEye(p) + Number(lk.y()) * 48); z = Math.floor(Number(p.z) + Number(lk.z()) * 48); id = 'sky'
  }
  let dim = companionHubDim(p)
  if (op.show !== false) for (let k = 0; k < 4; k++) companionHubTry(() => server.runCommandSilent('execute in ' + dim + ' run particle minecraft:end_rod ' + (x + 0.5) + ' ' + (y + 1.2 + k * 0.6) + ' ' + (z + 0.5) + ' 0.15 0.2 0.15 0.01 6 force'))
  companionHubPingLook = { x: x + 0.5, y: y + 0.5, z: z + 0.5, dim: dim, until: companionHubTicks + 80 }
  let d = Math.round(Math.sqrt((x - p.x) * (x - p.x) + (z - p.z) * (z - p.z)))
  companionHubEvent({ kind: 'ping', x: x, y: y, z: z, block: id, dist: d, dim: dim, quiet: Boolean(op.quiet) })
}
// the marked area shown for a few seconds (corners and edges in particles)
function companionHubShowBox(server, op) {
  let bx = companionHubBox((op.box || []).map(Number))
  let p = companionHubOwner(server)
  if (!p || bx.length < 6) return
  let pts = []
  let step = Math.max(1, Math.round(Math.max(bx[3] - bx[0], bx[5] - bx[2], bx[4] - bx[1]) / 12))
  for (let x = bx[0]; x <= bx[3] + 1; x += step) { pts.push([x, bx[1], bx[2]]); pts.push([x, bx[1], bx[5] + 1]); pts.push([x, bx[4] + 1, bx[2]]); pts.push([x, bx[4] + 1, bx[5] + 1]) }
  for (let z = bx[2]; z <= bx[5] + 1; z += step) { pts.push([bx[0], bx[1], z]); pts.push([bx[3] + 1, bx[1], z]); pts.push([bx[0], bx[4] + 1, z]); pts.push([bx[3] + 1, bx[4] + 1, z]) }
  for (let y = bx[1]; y <= bx[4] + 1; y += step) { pts.push([bx[0], y, bx[2]]); pts.push([bx[3] + 1, y, bx[2]]); pts.push([bx[0], y, bx[5] + 1]); pts.push([bx[3] + 1, y, bx[5] + 1]) }
  pts.slice(0, 160).forEach(q => companionHubTry(() => server.runCommandSilent('execute in ' + companionHubDim(p) + ' run particle minecraft:end_rod ' + q[0] + ' ' + q[1] + ' ' + q[2] + ' 0 0 0 0 1 force')))
}

// v0.34.1: back to the world spawn, the player's bed (respawn point) or a saved place - the player, and with
// "다같이" the companions too (next tick, next to the player). Runs as the server, so it works without cheats.
let companionHubHomeLater = []
function companionHubHome(server, op) {
  let p = companionHubOwner(server)
  if (!p) return
  let how = String(op.kind || 'spawn'), x = null, y = null, z = null, dim = 'minecraft:overworld', note = ''
  if (how == 'pos') { x = Math.floor(Number(op.x)) + 0.5; y = Math.floor(Number(op.y)); z = Math.floor(Number(op.z)) + 0.5; dim = String(op.dim || companionHubDim(p)) }
  // v0.35: "spawn" = where the player respawns (the bed they slept in), like the game; 'world' = the world spawn
  if (how == 'spawn' && !op.world) how = 'bed'
  if (how == 'world') how = 'spawn'
  if (how == 'bed') {
    let bed = companionHubTry(() => p.getRespawnPosition())
    if (bed) { x = Number(bed.getX()) + 0.5; y = Number(bed.getY()) + 0.6; z = Number(bed.getZ()) + 0.5; dim = companionHubTry(() => String(p.getRespawnDimension().location())) || 'minecraft:overworld' }
    else { how = 'spawn'; note = String(op.kind) == 'bed' || (String(op.kind) == 'spawn' && !op.world) ? 'no bed set' : '' }
  }
  if (how == 'spawn') {
    let ow = companionHubTry(() => server.overworld()) || p.level
    let sp = companionHubTry(() => ow.getSharedSpawnPos())
    if (!sp) { companionHubEvent({ kind: 'home', how: how, ok: false, reason: 'world spawn unknown' }); return }
    x = Number(sp.getX()) + 0.5; y = Number(sp.getY()); z = Number(sp.getZ()) + 0.5; dim = 'minecraft:overworld'
  }
  let ok = companionHubTry(() => { server.runCommandSilent('execute in ' + dim + ' run tp ' + String(p.username) + ' ' + x.toFixed(2) + ' ' + Number(y).toFixed(2) + ' ' + z.toFixed(2)); return true }) === true
  let label = how == 'pos' ? String(op.label || '') : how == 'bed' ? '리스폰 지점(침대)' : '월드 스폰'
  companionHubTell(server, '§7[허브] ' + (ok ? label + '(으)로 이동 (' + Math.floor(x) + ', ' + Math.floor(y) + ', ' + Math.floor(z) + ')' + (note ? ' · 잔 침대가 없어서 월드 스폰으로' : '') : '이동 실패') + '§r')
  companionHubHomeLater.push({ wait: 2, names: (op.with || []).map(String), fix: ok })
  companionHubEvent({ kind: 'home', how: how, ok: ok, x: Math.floor(x), y: Math.floor(y), z: Math.floor(z), dim: dim, label: String(op.label || ''), with: (op.with || []).map(String), note: note })
}
// after the jump: out of any block it landed in, and the companions brought next to the player
function companionHubHomeTick(server) {
  if (!companionHubHomeLater.length) return
  companionHubHomeLater = companionHubHomeLater.filter(h => {
    if (h.wait-- > 0) return true   // two hand ticks (~1 s): the player has arrived
    let p = companionHubOwner(server)
    if (!p) return false
    if (h.fix) {
      let level = p.level, bx = Math.floor(p.x), by = Math.floor(p.y), bz = Math.floor(p.z), up = 0
      while (up < 40 && (!companionHubCanPlace(level, bx, by + up, bz) || !companionHubCanPlace(level, bx, by + up + 1, bz))) up++
      if (up > 0 && up < 40) companionHubTry(() => server.runCommandSilent('execute in ' + companionHubDim(p) + ' run tp ' + String(p.username) + ' ' + (bx + 0.5) + ' ' + (by + up) + ' ' + (bz + 0.5)))
    }
    h.names.forEach(n => { let c = companionHubByName(server, n); if (c) companionHubTp(server, c, p); else companionHubSummon(server, n, 'home') })
    return false
  })
}

// v0.35: "come" - walk over to the player and stop there (a plan step that ends, unlike follow, which never ends:
// 2026-11-27 plans "follow Ari, then mine" stood still at follow until the player spoke). Far away -> teleported near
// the player when op.tpFar is set (the follow teleport distance).
let companionHubComes = []
function companionHubComeStart(server, op) {
  let name = String(op.name || '')
  companionHubComes = companionHubComes.filter(j => j.name.toLowerCase() != name.toLowerCase())
  companionHubComes.push({ id: Number(op.id), name: name, to: String(op.to || ''), dist: Math.max(2, Math.min(12, Number(op.dist) || 4)), until: Date.now() + Math.max(20, Math.min(300, Number(op.sec) || 120)) * 1000, tpFar: Number(op.tpFar) || 0, walking: false })
}
function companionHubComeTick(server) {
  if (!companionHubComes.length) return
  companionHubComes = companionHubComes.filter(j => {
    let e = companionHubByName(server, j.name)
    let p = (j.to && companionHubTry(() => server.getPlayerList().getPlayerByName(j.to))) || companionHubOwner(server)
    let end = (state, extra) => {
      if (e && j.walking) companionHubTry(() => e.controller.cancelUserTask())
      let ev = { kind: 'come', op: j.id, name: j.name, state: state }
      if (extra) Object.keys(extra).forEach(k => { ev[k] = extra[k] })
      companionHubEvent(ev)
      return false
    }
    if (!e) return end('failed', { reason: 'not found' })
    if (!p) return end('failed', { reason: 'the player is not in the game' })
    let same = companionHubDim(e) == companionHubDim(p)
    let d = same ? companionHubDist(e, p) : 1e9
    if (d <= j.dist) return end('done', { dist: Math.round(d) })
    if (j.tpFar > 0 && d > j.tpFar && companionHubCfg.allowTeleport !== false) {
      if (companionHubDim(p) == companionHubCavern && !same && !companionHubCaveRoom(j.name.toLowerCase())) {
        companionHubCaveStay(companionHubName(e))
        return end('failed', { reason: 'only ' + Number(companionHubCfg.caveMax) + ' companions go to the Skull Cavern together' })
      }
      companionHubTp(server, e, p)
      return end('done', { dist: 2, teleported: true })
    }
    if (Date.now() > j.until) return end('failed', { reason: 'could not get there (' + Math.round(d) + ' blocks away)', dist: Math.round(d) })
    if (companionHubToEntity && (!j.walking || (companionHubBusy(e) === false && Date.now() - (j.walkAt || 0) > 3000))) {
      j.walking = true; j.walkAt = Date.now()
      companionHubTry(() => e.controller.runUserTask(new companionHubToEntity(p, Math.max(1.5, j.dist - 1.5))))
    }
    return true
  })
}
// v0.35: gear it has outgrown - armor in the pockets no better than what it wears (the armor hand puts the old piece
// there), and tools of a lower tier than the best of the same kind it carries. Enchanted pieces are kept. The hub puts
// them in a base chest when the companion is at the base; full pockets throw them away first.
let companionHubToolTier = id => /netherite/.test(id) ? 5 : /diamond/.test(id) ? 4 : /iron/.test(id) ? 3 : /stone/.test(id) ? 2 : /golden|wooden/.test(id) ? 1 : 0
function companionHubOutgrown(e) {
  let out = []
  let stacks = companionHubStacks(e).filter(st => st && !st.isEmpty())
  let enchanted = st => companionHubTry(() => Boolean(st.isEnchanted())) === true
  stacks.forEach(st => {
    if (!companionHubArmorItem || !(companionHubTry(() => st.getItem() instanceof companionHubArmorItem) === true) || enchanted(st)) return
    let slot = companionHubTry(() => st.getItem().getEquipmentSlot())
    let cur = slot ? companionHubTry(() => e.getItemBySlot(slot)) : null
    if (cur && !cur.isEmpty() && companionHubArmorScore(cur) >= companionHubArmorScore(st)) out.push(companionHubShort(st.id))
  })
  let hand = companionHubTry(() => e.mainHandItem)
  let all = stacks.concat(hand && !hand.isEmpty() ? [hand] : [])
  ;['pickaxe', 'axe', 'shovel', 'hoe', 'sword'].forEach(kind => {
    let mine = all.filter(st => { let id = companionHubShort(st.id); return kind == 'axe' ? /_axe$/.test(id) : id.endsWith('_' + kind) })
    if (mine.length < 2) return
    let best = Math.max.apply(null, mine.map(st => companionHubToolTier(companionHubShort(st.id))))
    stacks.forEach(st => {
      let id = companionHubShort(st.id)
      if (!(kind == 'axe' ? /_axe$/.test(id) : id.endsWith('_' + kind)) || enchanted(st)) return
      if (companionHubToolTier(id) < best) out.push(id)
    })
  })
  return out.filter((v, i) => out.indexOf(v) == i)
}

// v0.38: the resource map. Every 3 s one 16x16 chunk around the player or a companion (one not looked at for 10
// minutes) is sampled (every second column, 14 above to 10 below the one standing there): tree logs, exposed sand /
// gravel / clay / dirt / stone / ores, plants, how much of it is open water, and signs of buildings (villages, bases).
// The hub keeps the counts per world and sends companions to the nearest good spot instead of letting the mod search
// blindly (11-28: 12 minutes for 40 logs it could not reach, dirt dug right next to the hole being filled).
let companionHubResSeen = {}, companionHubResOut = [], companionHubResSent = 0, companionHubResTurn = 0
let companionHubResExposed = /^(sand|red_sand|gravel|clay|dirt|grass_block|coarse_dirt|rooted_dirt|podzol|mud|stone|deepslate|andesite|diorite|granite|tuff|calcite|sandstone|red_sandstone|terracotta|snow_block|netherrack|blackstone|basalt|soul_sand|soul_soil|obsidian|[a-z_]*_ore|ancient_debris|glowstone|magma_block)$/
let companionHubResPlant = /^(sugar_cane|pumpkin|melon|cactus|bamboo|brown_mushroom|red_mushroom|sweet_berry_bush|kelp_plant|kelp)$/
let companionHubResBuilt = /(^bell$|_bed$|^lectern$|^composter$|^dirt_path$|^crafting_table$|^furnace$|^chest$|_door$|_pane$|^farmland$|^hay_block$|_planks$|^cobblestone_stairs$|^torch$|^wall_torch$)/
function companionHubResScan(level, cx, cz, ry) {
  let counts = {}, spots = {}, water = 0, built = 0, cols = 0
  let top = Math.floor(ry) + 14, bot = Math.floor(ry) - 10
  for (let ix = 1; ix < 16; ix += 2) for (let iz = 1; iz < 16; iz += 2) {
    let x = cx * 16 + ix, z = cz * 16 + iz
    cols++
    let above = companionHubTry(() => companionHubShort(String(level.getBlock(x, top + 1, z).id))) || ''
    let open = /^(air|cave_air)$/.test(above), firstSeen = false, aboveTree = false
    for (let y = top; y >= bot; y--) {
      let id = companionHubTry(() => companionHubShort(String(level.getBlock(x, y, z).id)))
      if (!id) { open = false; above = ''; aboveTree = false; continue }
      let air = id == 'air' || id == 'cave_air' || companionHubSoft.test(id) || /_leaves$/.test(id)
      if (!firstSeen && !air) { firstSeen = true; if (id == 'water') water++ }
      // v0.39: only logs of trees count (leaves, open air, vines or more tree trunk above them) - a house pillar or
      // beam has a roof on top, and 11-29 the village's houses made the hub send everyone 100 blocks away
      let isLog = /_(log|stem)$/.test(id) && !/^stripped_/.test(id)
      // v0.42.1: leaves (or a nether cap) on top or beside the top log, or more of a tree's trunk - open air above is
      // not enough (12-03 the village houses' posts and the base's walls counted as trees)
      let canopy = isLog && (/_leaves$|_wart_block$|shroomlight/.test(above) || (!aboveTree && [[1,0],[-1,0],[0,1],[0,-1]].some(d => {
        let side = companionHubTry(() => companionHubShort(String(level.getBlock(x+d[0], y+1, z+d[1]).id)))
        return /_leaves$|_wart_block$/.test(side || '')
      })))
      let tree = isLog && (canopy || aboveTree)
      above = id; aboveTree = tree
      if (tree) { counts[id] = (counts[id] || 0) + 1; if (!spots[id]) spots[id] = [x, y, z] }
      else if (companionHubResPlant.test(id)) { counts[id] = (counts[id] || 0) + 1; if (!spots[id]) spots[id] = [x, y, z] }
      else if (!air && companionHubResExposed.test(id)) {
        let face = !open && y >= Math.floor(ry) && y <= Math.floor(ry) + 1 && [[1,0],[-1,0],[0,1],[0,-1]].some(d => {
          let side = companionHubTry(() => companionHubShort(String(level.getBlock(x + d[0], y, z + d[1]).id)))
          return side == 'air' || side == 'cave_air'
        })
        if (open || face) { let k = id == 'grass_block' ? 'dirt' : id; counts[k] = (counts[k] || 0) + 1; if (!spots[k] || face) spots[k] = [x, y, z] }
      }
      if (companionHubResBuilt.test(id)) built++
      open = air
    }
  }
  let village = companionHubTry(() => level.isCloseToVillage(new companionHubPosCls(cx * 16 + 8, Math.floor(ry), cz * 16 + 8), 2)) === true
  return { cx: cx, cz: cz, y: Math.floor(ry), c: counts, s: spots, w: water, b: built, village: village, n: cols, t: 2 }
}
function companionHubResTick(server) {
  if (companionHubCfg.resMap === false) return
  let who = []
  let p = companionHubOwner(server)
  if (p && companionHubDim(p) == companionHubCavern) return
  if (p) who.push(p)
  companionHubNearby(server).forEach(e => who.push(e))
  if (!who.length) return
  let e = who[companionHubResTurn++ % who.length]
  let dim = companionHubDim(e), level = e.level
  if (dim == companionHubCavern) return
  let ecx = Math.floor(e.x) >> 4, ecz = Math.floor(e.z) >> 4
  let order = [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1], [2, 0], [0, 2], [-2, 0], [0, -2]]
  for (let r = 4; r <= 6; r += 2) order.push([r,0],[-r,0],[0,r],[0,-r],[r,r],[-r,r],[r,-r],[-r,-r])
  for (let i = 0; i < order.length; i++) {
    let cx = ecx + order[i][0], cz = ecz + order[i][1]
    let key = dim + '|' + cx + '|' + cz
    if (Date.now() - (companionHubResSeen[key] || 0) < 600000) continue
    if (companionHubTry(() => level.hasChunk(cx, cz)) === false) continue
    companionHubResSeen[key] = Date.now()
    let r = companionHubResScan(level, cx, cz, e.y)
    r.dim = dim
    if (r.b >= 3 || r.village) companionHubVillageChunks[dim + '|' + cx + '|' + cz] = Date.now()   // v0.42: the village ground guard
    else delete companionHubVillageChunks[dim + '|' + cx + '|' + cz]
    companionHubResOut.push(r)
    break
  }
  if (companionHubResOut.length && (companionHubResOut.length >= 8 || Date.now() - companionHubResSent > 15000)) {
    companionHubResSent = Date.now()
    companionHubEvent({ kind: 'res', scans: companionHubResOut.splice(0, 8) })
  }
}

// v0.38.2: houses anywhere (villages, the player's base, beyond a protected place's radius). 11-29 00:24 Steve's
// "get oak_planks" took the logs out of the new house's wall right outside the protected radius, and inside it the
// base guard let it go because the player stood within 7 blocks. Every 2 s, around each companion (5 across, 2 down to
// 5 up), blocks that belong to a building are remembered: planks, stairs, slabs, glass, doors, fences, bricks, wool …
// always, and logs / cobblestone when they touch one of those. They go on the companion's own "avoid breaking" list
// (the mod clears that list whenever a task starts or ends, so it is put back), and one that a companion broke anyway
// (a companion within 6, the player not within 5.5) is put back and the drop taken out of its pockets.
let companionHubBuiltMem = {}, companionHubBuiltN = 0, companionHubBuiltAvoid = {}, companionHubBuiltFixed = {}
let companionHubBuiltAlways = /(_planks|_stairs|_slab|_door|_trapdoor|_fence|_fence_gate|_wall|_bricks|_wool|_carpet|_bed|_pane|_concrete|_terracotta|_glass|^glass|^bricks$|^bookshelf$|^crafting_table$|^furnace$|^chest$|^barrel$|^lantern$|^ladder$|^smooth_stone$|^polished_|^chiseled_|^cut_|^composter$|^lectern$|^bell$|^cauldron$|^hay_block$|^white_terracotta$)/
let companionHubBuiltMaybe = /^((stripped_)?[a-z_]+_(log|wood|stem|hyphae)|cobblestone|mossy_cobblestone|stone)$/
function companionHubBuiltIs(level, x, y, z, id) {
  if (companionHubBuiltAlways.test(id) || companionHubPathAvoidRe.test(id) || companionHubFixture(id)) return true
  if (!companionHubBuiltMaybe.test(id)) return false
  if (/^stripped_/.test(id) || companionHubBuilt(String(level.dimension),x,y,z)) return true
  let dirs = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
  for (let i = 0; i < 6; i++) {
    let n = companionHubTry(() => companionHubShort(String(level.getBlock(x + dirs[i][0], y + dirs[i][1], z + dirs[i][2]).id))) || ''
    if (companionHubBuiltAlways.test(n) || companionHubPathAvoidRe.test(n) || companionHubFixture(n)) return true
  }
  return false
}
// v0.42.1: is someone (a companion or the player) standing in this block cell? A block put back there suffocates them.
function companionHubCellTaken(list, p, dim, x, y, z) {
  let all = p ? list.concat([p]) : list
  return all.some(e => companionHubDim(e) == dim && Math.abs(e.x - (x + 0.5)) < 0.85 && Math.abs(e.z - (z + 0.5)) < 0.85 && y >= Math.floor(e.y) - 0 && y <= Math.floor(e.y + 1.85))
}
let companionHubPathAvoid = null, companionHubPathAt = 0, companionHubPathSec = {}, companionHubPathMine = {}, companionHubPathSecCount = 0
const companionHubPathAvoidRe = /(_planks|_stairs|_slab|bricks|_concrete|_wool|_carpet|_door|_trapdoor|_fence_gate|_gate|_fence|lattice|_wall|_bed|glass|_pane|_window|chest|barrel|furnace|smoker|crafting_table|_table|bookshelf|_shelf|cabinet|drawer|_sign|lantern|shipping_bin|_crate|farmland|beehive|bee_nest|_planter|flower_pot|_counter)$/
let companionHubPathIndex = null
// v0.165.0: blocks known by their shape, not their name. The mod's path-finder walks "through" every block that is not a
// full cube (isPathfindable LAND, e.g. society:feeding_trough, 12 of 16 high) and then pushes against it. Every kind
// with a body too high to step on goes on its avoid list; they stay breakable (ores, boulders).
let companionHubOddIds = {}, companionHubShapeKit = null
function companionHubOddShape(b,id) {
  if (/door|gate|ladder|scaffold|portal|curtain|leaves|rope|vine|:snow$/.test(id)) return false
  return companionHubTry(() => {
    if (!companionHubShapeKit) companionHubShapeKit={level:Java.loadClass('net.minecraft.world.level.EmptyBlockGetter').INSTANCE,
      pos:companionHubPosCls.ZERO,land:Java.loadClass('net.minecraft.world.level.pathfinder.PathComputationType').LAND}
    let k=companionHubShapeKit, st=b.defaultBlockState()
    if (!st.isPathfindable(k.level,k.pos,k.land)) return false
    let shape=st.getCollisionShape(k.level,k.pos)
    if (shape.isEmpty()) return false
    return Number(shape.bounds().maxY) > 0.6
  }) === true
}
function companionHubPathAvoidList() {
  if (companionHubPathAvoid) return companionHubPathAvoid
  if (!companionHubPathIndex) {
    let reg = Java.loadClass('net.minecraft.core.registries.BuiltInRegistries').BLOCK
    let AL = Java.loadClass('java.util.ArrayList')
    companionHubPathIndex={reg:reg,it:reg.keySet().iterator(),out:new AL(),ids:[],avoid:new AL(),marker:null}
  }
  let j=companionHubPathIndex, reg=j.reg, it=j.it, out=j.out, ids=j.ids, avoid=j.avoid
  let until=Date.now()+5
  for (let i=0;i<512 && it.hasNext();i++) {
    if (i && i%32==0 && Date.now()>=until) return null
    let key = it.next(), id = String(key), path = id.replace(/^[^:]*:/, '')
    let hazard = companionHubHot.test(id) || companionHubVines.test(id) || companionHubFurniture.test(id)
    let protect = companionHubPathAvoidRe.test(path) || companionHubBuiltAlways.test(path) || companionHubFixture(id)
    let b = companionHubTry(() => reg.get(key))
    if (!b) continue
    let odd = companionHubOddShape(b,id)
    if (odd) { companionHubOddIds[id]=true; j.odd=(j.odd||0)+1 }
    if (!protect && !hazard && !odd) continue
    if (protect) { out.add(b); ids.push(id) }
    if (hazard || odd) { avoid.add(b); j.marker=b }
  }
  if (it.hasNext()) return null
  let HS = Java.loadClass('java.util.HashSet'), marker=j.marker
  console.log('Companion Hub path guard: '+(j.odd||0)+' kinds of blocks known by their shape as something to walk round')
  companionHubPathAvoid = { list: out, set: new HS(out), ids: ids, marker: ids.length ? out.get(0) : null, avoid:avoid, hazard:marker }
  companionHubPathIndex=null
  console.log('Companion Hub path guard: ' + ids.length + ' kinds of blocks the companions never break for a path (doors, fences, chests ...)')
  return companionHubPathAvoid
}
// the never-break positions of one 16x16x16 map section (cached a minute)
function companionHubPathSection(level, dim, cx, sy, cz, av, now, job) {
  let key = dim + '|' + cx + ',' + sy + ',' + cz
  let c = companionHubPathSec[key]
  if (c && now - c.at < 60000) { job.partial=null; return c.list }
  let partial=job.partial || {i:0,list:[]}, list=partial.list
  job.partial=null
  companionHubTry(() => {
    let chunk = companionHubTry(() => level.getChunkSource().getChunkNow(cx, cz))
    if (!chunk) return
    let sec = chunk.getSection(chunk.getSectionIndexFromSectionY(sy))
    if (!sec || sec.hasOnlyAir()) return
    if (!partial.i && sec.maybeHas(st => av.set.contains(st.getBlock())) !== true) return
    // Keep only coordinates across ticks, never the chunk or a section.
    let end=partial.i+512
    for (;partial.i<end;partial.i++) {
      let x=partial.i&15, z=(partial.i>>4)&15, y=partial.i>>8
      if (av.set.contains(sec.getBlockState(x, y, z).getBlock())) list.push([cx * 16 + x, sy * 16 + y, cz * 16 + z])
    }
    if (partial.i<4096) job.partial=partial
  })
  if (job.partial) return null
  if (!c && companionHubPathSecCount >= 4000) { companionHubPathSec = {}; companionHubPathSecCount = 0 }
  if (!c) companionHubPathSecCount++
  companionHubPathSec[key] = { at: now, list: list }
  return list
}
function companionHubMergeGuard(setting,values,marker,quick) {
  let cur=setting.get()
  if (!marker || (cur && cur.contains(marker) && cur.contains(values.get(0)) && cur.size() >= values.size())) return
  let AL=Java.loadClass('java.util.ArrayList'), merged=new AL(values)
  if (cur) { let ci=cur.iterator(); while (ci.hasNext()) { let b=ci.next(); if (!merged.contains(b)) merged.add(b) } }
  // the path-finder asks contains() for every block it looks at: a set-backed list answers at once however long it is
  let fast=quick && companionHubTry(() => Java.loadClass('com.google.common.collect.ImmutableSet').copyOf(merged).asList())
  setting.set(fast || merged)
}
// Start with the current section, then expand outwards. Block-type protection remains active
// during the more expensive pass that adds individual positions to the pathfinder.
let companionHubGuardOffsets = [], companionHubGuardQueue = []
for (let r=0;r<=3;r++) for (let layer=0;layer<3;layer++) {
  let dy=[0,-1,1][layer]
  for (let x=-r;x<=r;x++) for (let z=-r;z<=r;z++) {
    if (Math.max(Math.abs(x),Math.abs(z))==r) companionHubGuardOffsets.push([x,dy,z])
  }
}
function companionHubPathGuardTick(server,av) {
  companionHubCompanions(server).forEach(e => {
    let s = companionHubTry(() => e.controller.getBaritone().settings())
    if (s && av) {
      companionHubTry(() => companionHubMergeGuard(s.blocksToAvoidBreaking,av.list,av.ids.length ? av.list.get(av.ids.length-1) : null))
      companionHubTry(() => companionHubMergeGuard(s.blocksToAvoid,av.avoid,av.hazard,true))
    }
    let pen = Number(companionHubCfg.structurePenalty || 999999)
    if (s) companionHubTry(() => { if (Number(s.respectStructuresBreakPenalty.get()) < pen) s.respectStructuresBreakPenalty.set(pen) })
    if (s) companionHubTry(() => { if (String(s.respectStructuresEnabled.get()) != 'true') s.respectStructuresEnabled.set(true) })
    // positions: never broken
    let extra = companionHubTry(() => e.controller.getExtraBaritoneSettings())
    if (!extra || !av || !companionHubPosCls) return
    let name = companionHubName(e).toLowerCase(), dim = companionHubDim(e)
    // Block-type protections above stay active. Avoid 147 section scans in the regenerating cavern.
    if (dim==companionHubCavern) return
    let mine = companionHubPathMine[name]
    // the mod clears its list on a task change: start over when our first position is gone from it
    if (!mine || mine.dim != dim || (mine.first && companionHubTry(() => extra.shouldAvoidBreaking(mine.first)) === false)) mine = companionHubPathMine[name] = { dim: dim, seen: {}, first: null, n: 0 }
    let cx0 = Math.floor(e.x) >> 4, cz0 = Math.floor(e.z) >> 4, sy0 = Math.floor(e.y) >> 4
    companionHubGuardQueue.push({e:e,name:name,mine:mine,cx:cx0,sy:sy0,cz:cz0,i:0})
  })
}
companionHubOnTick('path guard',event=>{
  if (companionHubCfg.pathGuard===false) { companionHubGuardQueue=[]; return }
  if (!companionHubPathAvoid && !companionHubPathIndex && companionHubTicks%40!=6) return
  let av=companionHubPathAvoid || companionHubTry(()=>companionHubPathAvoidList())
  if (!av) return
  let now=Date.now()
  if (!companionHubGuardQueue.length) {
    if (companionHubTicks%10!=6 || now-companionHubPathAt<5000) return
    companionHubPathAt=now
    companionHubPathGuardTick(event.server,av)
  }
  for (let n=0; n<32 && companionHubGuardQueue.length && Date.now()-now<5; n++) {
    let job=companionHubGuardQueue.shift(), e=job.e, mine=job.mine
    if (!companionHubPresent(e) || companionHubDim(e)!=mine.dim) continue
    let extra=companionHubTry(()=>e.controller.getExtraBaritoneSettings())
    if (!extra) continue
    let d=companionHubGuardOffsets[job.i], resumed=!!job.partial
    let points=companionHubPathSection(e.level,mine.dim,job.cx+d[0],job.sy+d[1],job.cz+d[2],av,now,job)
    if (points) {
      let end=Math.min(points.length,(job.at || 0)+96)
      for (let i=job.at || 0;i<end;i++) {
        let q=points[i]
        let k = q[0] + ',' + q[1] + ',' + q[2]
        if (mine.seen[k]) continue
        let pos = new companionHubPosCls(q[0], q[1], q[2])
        if (companionHubTry(() => { extra.avoidBlockBreak(pos); return true }) !== true) continue
        mine.seen[k] = 1; mine.n++
        if (!mine.first) mine.first = pos
      }
      job.at=end
      if (end>=points.length) { job.i++; job.at=0 }
    }
    if (!points) { companionHubGuardQueue.unshift(job); return }
    if (mine.n>20000) delete companionHubPathMine[job.name]
    else if (job.i<companionHubGuardOffsets.length) companionHubGuardQueue.push(job)
    if (resumed) return
  }
})
// A restored block must not become an endless source for the same gather task.
let companionHubGuardHits = {}, companionHubGuardNoticeAt = 0
function companionHubGuardNotice(server, kind, g) {
  if (Date.now()-companionHubGuardNoticeAt < 12000) return
  companionHubGuardNoticeAt = Date.now()
  companionHubTell(server, '§e[허브] ' + kind + ' 보호로 ' + g.id + ' 복구 (' + g.x + ', ' + g.y + ', ' + g.z + ')§r')
}
function companionHubGuardRepeat(g, dim, near, drop) {
  let now = Date.now()
  let dist = e => Math.pow(e.x-g.x-0.5,2) + Math.pow(e.y+1.1-g.y,2) + Math.pow(e.z-g.z-0.5,2)
  let candidates = near.filter(e => companionHubDim(e)==dim && dist(e)<=30.25 && companionHubBusy(e))
  let matching = candidates.filter(e => {
    let items = (companionHubCfg.jobItems || {})[companionHubName(e).toLowerCase()] || []
    return items.some(it => String(it)==drop || String(it)==g.id || (String(it)=='cobblestone' && g.id=='stone'))
  })
  if (matching.length) candidates = matching
  candidates.sort((a,b) => dist(a)-dist(b))
  let e = candidates[0]
  if (!e || (candidates.length>1 && dist(candidates[1])-dist(e)<1)) return null
  let name = companionHubName(e)
  let task = companionHubTry(() => e.controller.getUserTaskChain().getCurrentTask())
  if (!task || companionHubMatchBusy(name) || companionHubBaseGuardHand(name)) return null
  let last = companionHubGuardHits[name]
  let cells = last && last.task === task ? last.cells.filter(c => now-c.at < 15000) : []
  let repeat = cells.some(c => c.g === g)
  cells.push({g:g, at:now})
  companionHubGuardHits[name] = {cells:cells.slice(-24), at:now, task:task}
  if (repeat) {
    companionHubTry(() => e.controller.getExtraBaritoneSettings().avoidBlockBreak(new companionHubPosCls(g.x,g.y,g.z)))
    if (companionHubTry(() => { e.controller.cancelUserTask(); return true })) {
      delete companionHubGuardHits[name]
      companionHubEvent({kind:'guardStop',name:name,block:g.id,dim:dim,x:g.x,y:g.y,z:g.z})
    }
  }
  return e
}
// Snapshot positions once per pass. Thousands of remembered cells can otherwise each call through
// Rhino to the same living entities, including their dimension and position getters.
function companionHubGuardPositions(list) {
  let positions={}
  list.forEach(e=>{
    let dim=companionHubDim(e)
    let local=positions[dim] || (positions[dim]=[])
    local.push({e:e,x:Number(e.x),y:Number(e.y),z:Number(e.z)})
  })
  return positions
}
function companionHubGuardNear(local,g,height) {
  let near=null
  for (let i=0;i<local.length;i++) {
    let q=local[i]
    if (Math.abs(q.x-g.x-0.5)>6 || Math.abs(q.z-g.z-0.5)>6 || Math.abs(q.y+height-g.y-0.5)>6) continue
    if (!near) near=[]
    near.push(q.e)
  }
  return near
}
function companionHubBuiltGuardTick(server,part) {
  if (!part) Object.keys(companionHubGuardHits).forEach(k => { if (Date.now()-companionHubGuardHits[k].at>15000) delete companionHubGuardHits[k] })
  if (companionHubCfg.builtGuard === false || !companionHubPosCls) return
  let now = Date.now()
  let list = companionHubNearby(server)
  list.forEach((e,index) => {
    if (index%5!=part) return
    let name = companionHubName(e), key = name.toLowerCase()
    if (companionHubBaseGuardHand(name)) return   // a hub hand that breaks / places on purpose
    let level = e.level, dim = companionHubDim(e)
    let x0 = Math.floor(e.x), y0 = Math.floor(e.y), z0 = Math.floor(e.z)
    if (!companionHubBuiltAvoid[key] || companionHubBuiltAvoid[key].dim != dim) companionHubBuiltAvoid[key] = { dim: dim, list: [], seen: {} }
    let mine = companionHubBuiltAvoid[key]
    let radius=dim==companionHubCavern?2:5
    for (let x = x0 - radius; x <= x0 + radius; x++) for (let z = z0 - radius; z <= z0 + radius; z++) for (let y = y0 - 1; y <= y0 + 4; y++) {
      let k = dim + '|' + x + ',' + y + ',' + z
      if (companionHubBuiltMem[k]) { companionHubBuiltMem[k].at = now; if (!mine.seen[k]) { mine.seen[k] = 1; mine.list.push(new companionHubPosCls(x, y, z)) } continue }
      let b = companionHubTry(() => level.getBlock(x, y, z))
      if (!b) continue
      let id = companionHubShort(String(b.id))
      // v0.42.1: the ground is the village ground guard's (open ground only, never into an occupied cell); GPT's v0.42.0
      // floor rule here put grass back where Alex stood in its pit (12-03 22:39 "suffocated in a wall")
      if (id == 'air' || id == 'cave_air' || id == 'water' || id == 'grass_block' || id == 'dirt' || /_leaves$/.test(id)) continue
      if (dim==companionHubCavern && /^(stone|deepslate|society:cavern_air)$/.test(id)) continue
      if (!companionHubBuiltIs(level, x, y, z, id)) continue
      if (companionHubBuiltN > 8000) continue
      companionHubBuiltMem[k] = { dim: dim, x: x, y: y, z: z, id: id, st: companionHubTry(() => b.blockState), hasEntity: companionHubFixture(id) || !!companionHubTry(() => b.blockState.hasBlockEntity()), at: now }
      companionHubBuiltN++
      mine.seen[k] = 1; mine.list.push(new companionHubPosCls(x, y, z))
    }
    if (mine.list.length > 1500) { mine.list = mine.list.slice(-1500); mine.seen = {} ; mine.list.forEach(q => { mine.seen[dim + '|' + q.getX() + ',' + q.getY() + ',' + q.getZ()] = 1 }) }
    // the mod refills the list on every task change: put ours back when the first one is gone
    let extra = companionHubTry(() => e.controller.getExtraBaritoneSettings())
    if (extra && mine.list.length) {
      let has = companionHubTry(() => Boolean(extra.getBlocksToAvoidBreaking().contains(mine.list[mine.list.length - 1])))
      if (!has) mine.list.forEach(q => companionHubTry(() => extra.avoidBlockBreak(q)))
    }
  })
  if (part!=4) return
  let p=companionHubOwner(server)
  // Avoid entity lookups for cached blocks in other dimensions.
  let byDim=companionHubGuardPositions(list)
  Object.keys(companionHubBuiltMem).forEach(k => {
    let g = companionHubBuiltMem[k], local=byDim[g.dim]
    if (!local) {
      if (now-g.at>600000) { delete companionHubBuiltMem[k]; companionHubBuiltN-- }
      return
    }
    let near = companionHubGuardNear(local,g,1.6)
    if (!near) {
      // far from every companion and the player: forget it
      if (now - g.at > 600000 && !local.some(q => Math.abs(q.x - g.x) < 64 && Math.abs(q.z - g.z) < 64)) { delete companionHubBuiltMem[k]; companionHubBuiltN-- }
      return
    }
    let level = near[0].level
    let id = companionHubTry(() => companionHubShort(String(level.getBlock(g.x, g.y, g.z).id))) || ''
    if (id == g.id) return
    let byPlayer = p && companionHubDim(p) == g.dim && Math.sqrt((p.x - g.x - 0.5) * (p.x - g.x - 0.5) + (p.y + 1.6 - g.y - 0.5) * (p.y + 1.6 - g.y - 0.5) + (p.z - g.z - 0.5) * (p.z - g.z - 0.5)) <= 5.5
    // fences have their own guard (it waits until the companion is through the gap); tables and furnaces may be its own
    if (byPlayer || /(_fence|_fence_gate|crafting_table|furnace|chest|barrel|smoker|cabinet|drawer|shipping_bin|_crate|beehive|bee_nest|_sign|_planter|_shelf|chiseled_bookshelf|lectern)$/.test(g.id) || g.hasEntity || near.some(e => companionHubBaseGuardHand(companionHubName(e))) || !(id == 'air' || id == 'cave_air')) { delete companionHubBuiltMem[k]; companionHubBuiltN--; return }
    if (companionHubCellTaken(list, p, g.dim, g.x, g.y, g.z)) return   // v0.42.1: never put a block back where someone stands (12-03 22:39 Alex suffocated)
    let restored = () => companionHubShort(String(level.getBlock(g.x,g.y,g.z).id)) == g.id
    let ok = g.st ? companionHubTry(() => { level.setBlockAndUpdate(new companionHubPosCls(g.x, g.y, g.z), g.st); return restored() }) === true : false
    if (!ok) ok = companionHubTry(() => { level.getBlock(g.x, g.y, g.z).set(g.id.indexOf(':') < 0 ? 'minecraft:' + g.id : g.id); return restored() }) === true
    if (!ok) return
    companionHubGuardNotice(server, '건물', g)
    let drop = g.id
    let actor = companionHubGuardRepeat(g,g.dim,near,drop) || (near.length == 1 ? near[0] : null)
    if (actor) companionHubTry(() => companionHubTake(actor, drop, 1))
    let who = companionHubName(actor || near[0])
    let f = companionHubBuiltFixed[who] || (companionHubBuiltFixed[who] = { n: 0, at: now, id: g.id, x: g.x, y: g.y, z: g.z })
    f.n++
  })
  Object.keys(companionHubBuiltFixed).forEach(n => {
    let f = companionHubBuiltFixed[n]
    if (now - f.at < 10000) return
    companionHubEvent({ kind: 'builtGuard', name: n, n: f.n, block: f.id, x: f.x, y: f.y, z: f.z })
    delete companionHubBuiltFixed[n]
  })
}

let companionHubVillageChunks = {}, companionHubGroundMem = {}, companionHubGroundN = 0, companionHubGroundAvoid = {}, companionHubGroundFixed = {}, companionHubGroundAt = {}
// Keep the full position key for block events. The periodic guard only needs nearby 8x8 columns.
let companionHubGroundAreas = {}, companionHubGroundSweep = 0
function companionHubRememberGround(k,g) {
  let x=g.x>>3, z=g.z>>3, key=g.dim+'|'+x+'|'+z
  let a=companionHubGroundAreas[key] || (companionHubGroundAreas[key]={cells:{},n:0,part:(x+5*z)&15})
  g.area=key
  a.cells[k]=true
  a.n++
  companionHubGroundMem[k]=g
  companionHubGroundN++
}
function companionHubForgetGround(k) {
  let g=companionHubGroundMem[k]
  if (!g) return
  let a=companionHubGroundAreas[g.area]
  if (a) {
    delete a.cells[k]
    if (--a.n==0) delete companionHubGroundAreas[g.area]
  }
  delete companionHubGroundMem[k]
  companionHubGroundN--
}
function companionHubGroundVisit(byDim,now,visit) {
  let nearby={}, part=companionHubGroundSweep++ & 15
  Object.keys(byDim).forEach(dim=>byDim[dim].forEach(q=>{
    for (let x=Math.floor(q.x-6.5)>>3;x<=Math.floor(q.x+5.5)>>3;x++)
      for (let z=Math.floor(q.z-6.5)>>3;z<=Math.floor(q.z+5.5)>>3;z++)
        nearby[dim+'|'+x+'|'+z]=true
  }))
  // Expire distant cells in batches, even if everyone has left their dimension.
  Object.keys(companionHubGroundAreas).forEach(key=>{
    let a=companionHubGroundAreas[key]
    if (!nearby[key] && a.part!=part) return
    Object.keys(a.cells).forEach(k=>{
      let g=companionHubGroundMem[k], local=byDim[g.dim]
      let near=nearby[key] && companionHubGuardNear(local,g,1)
      if (near) visit(k,g,near)
      else if (now-g.at>600000 && (!local || !local.some(q=>Math.abs(q.x-g.x)<64 && Math.abs(q.z-g.z)<64))) companionHubForgetGround(k)
    })
  })
}
let companionHubGroundIds = /^(dirt|grass_block|coarse_dirt|podzol|rooted_dirt|mud|mycelium|dirt_path|farmland|sand|red_sand|gravel|clay|stone|deepslate|andesite|diorite|granite|tuff|calcite|sandstone|red_sandstone|moss_block|snow_block|[a-z_]*_ore)$/
let companionHubGroundDrop = { grass_block: 'dirt', dirt_path: 'dirt', farmland: 'dirt', podzol: 'dirt', mycelium: 'dirt', rooted_dirt: 'rooted_dirt', stone: 'cobblestone', deepslate: 'cobbled_deepslate', coal_ore: 'coal', iron_ore: 'raw_iron', copper_ore: 'raw_copper', gold_ore: 'raw_gold', clay: 'clay_ball', snow_block: 'snowball' }
function companionHubNearVillage(dim, x, z) {
  let cx = Math.floor(x) >> 4, cz = Math.floor(z) >> 4
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if (companionHubVillageChunks[dim + '|' + (cx + dx) + '|' + (cz + dz)]) return true
  return Object.keys(companionHubZones).some(k => { let zn = companionHubZones[k]; return zn.dim == dim && Math.abs(zn.x - x) <= zn.r + 16 && Math.abs(zn.z - z) <= zn.r + 16 })
}
function companionHubGroundScan(server,part) {
  if (companionHubCfg.villageGround === false || !companionHubPosCls) return
  let now = Date.now()
  companionHubNearby(server).forEach((e,index) => {
    if (index%5!=part) return
    let name = companionHubName(e), key = name.toLowerCase()
    if (companionHubBaseGuardHand(name)) return
    let level = e.level, dim = companionHubDim(e)
    if (!companionHubNearVillage(dim, e.x, e.z) && !companionHubSettlement(e)) return
    let x0 = Math.floor(e.x), y0 = Math.floor(e.y + 0.2), z0 = Math.floor(e.z)
    let last = companionHubGroundAt[key]
    if (!companionHubGroundAvoid[key] || companionHubGroundAvoid[key].dim!=dim) companionHubGroundAvoid[key]={dim:dim,list:[],seen:{}}
    let mine = companionHubGroundAvoid[key]
    if (!last || last.dim != dim || Math.abs(last.x - x0) >= 2 || Math.abs(last.z - z0) >= 2 || Math.abs(last.y - y0) >= 2 || now - last.at > 10000) {
      companionHubGroundAt[key] = { dim: dim, x: x0, y: y0, z: z0, at: now }
      for (let x = x0 - 4; x <= x0 + 4; x++) for (let z = z0 - 4; z <= z0 + 4; z++) {
        let top = null, topId = ''
        for (let y = y0 + 3; y >= y0 - 6; y--) {
          let id = companionHubTry(() => companionHubShort(String(level.getBlock(x, y, z).id))) || 'air'
          if (id == 'air' || id == 'cave_air' || id == 'water' || id == 'snow' || companionHubSoft.test(id) || /_leaves$/.test(id)) continue
          top = y; topId = id
          break
        }
        if (top === null || !companionHubGroundIds.test(topId)) continue
        if (companionHubTry(() => Boolean(level.canSeeSky(new companionHubPosCls(x, top + 1, z)))) !== true) continue
        for (let y = top; y >= top - 2; y--) {
          let k = dim + '|' + x + ',' + y + ',' + z
          if (companionHubGroundMem[k]) { if (!mine.seen[k]) { mine.seen[k] = 1; mine.list.push(new companionHubPosCls(x, y, z)) } continue }
          let b = companionHubTry(() => level.getBlock(x, y, z))
          let id = b ? companionHubShort(String(b.id)) : ''
          if (!companionHubGroundIds.test(id) || companionHubGroundN >= 6000) continue
          companionHubRememberGround(k,{ dim: dim, x: x, y: y, z: z, id: id, st: companionHubTry(() => b.blockState), at: now })
          mine.seen[k] = 1; mine.list.push(new companionHubPosCls(x, y, z))
        }
      }
      if (mine.list.length > 1500) { mine.list = mine.list.slice(-1500); mine.seen = {}; mine.list.forEach(q => { mine.seen[dim + '|' + q.getX() + ',' + q.getY() + ',' + q.getZ()] = 1 }) }
    }
    let extra = companionHubTry(() => e.controller.getExtraBaritoneSettings())
    if (extra && mine.list.length) {
      let has = companionHubTry(() => Boolean(extra.getBlocksToAvoidBreaking().contains(mine.list[mine.list.length - 1])))
      if (!has) mine.list.forEach(q => companionHubTry(() => extra.avoidBlockBreak(q)))
    }
  })
}
function companionHubGroundTick(server) {
  if (companionHubCfg.villageGround === false || !companionHubPosCls) return
  let now=Date.now(), p=companionHubOwner(server), list=companionHubNearby(server)
  companionHubGroundVisit(companionHubGuardPositions(list),now,(k,g,near)=>{
    let level = near[0].level
    let id = companionHubTry(() => companionHubShort(String(level.getBlock(g.x, g.y, g.z).id))) || ''
    if (id == g.id || companionHubBaseGuardSame(g.id, id)) return
    let byPlayer = p && companionHubDim(p) == g.dim && Math.sqrt((p.x - g.x - 0.5) * (p.x - g.x - 0.5) + (p.y + 1.6 - g.y - 0.5) * (p.y + 1.6 - g.y - 0.5) + (p.z - g.z - 0.5) * (p.z - g.z - 0.5)) <= 5.5
    if (byPlayer || near.some(e => companionHubBaseGuardHand(companionHubName(e))) || !(id == 'air' || id == 'cave_air' || id == 'water')) { companionHubForgetGround(k); return }
    if (companionHubCellTaken(list, p, g.dim, g.x, g.y, g.z)) return   // v0.42.1: never put a block back where someone stands (12-03 22:39 Alex suffocated)
    let ok = g.st ? companionHubTry(() => { level.setBlockAndUpdate(new companionHubPosCls(g.x, g.y, g.z), g.st); return true }) === true : false
    if (!ok) ok = companionHubTry(() => { level.getBlock(g.x, g.y, g.z).set('minecraft:' + g.id); return true }) === true
    if (!ok) return
    companionHubGuardNotice(server, '지면', g)
    let drop = companionHubGroundDrop[g.id] || g.id
    let actor = companionHubGuardRepeat(g,g.dim,near,drop) || (near.length == 1 ? near[0] : null)
    if (actor) companionHubTry(() => companionHubTake(actor, drop, 1))
    let who = companionHubName(actor || near[0])
    let f = companionHubGroundFixed[who] || (companionHubGroundFixed[who] = { n: 0, at: now, id: g.id, x: g.x, y: g.y, z: g.z })
    f.n++
  })
  Object.keys(companionHubGroundFixed).forEach(n => {
    let f = companionHubGroundFixed[n]
    if (now - f.at < 10000) return
    companionHubEvent({ kind: 'groundGuard', name: n, n: f.n, block: f.id, x: f.x, y: f.y, z: f.z })
    delete companionHubGroundFixed[n]
  })
}

// v0.38.2: blocks a companion's path-finder put down to climb or bridge (dirt, cobblestone … from its pockets) are
// taken away again once nobody stands near them (11-29 00:20 Steve pillared up the new house with dirt to reach the
// roof beams for planks, then stood up there; the dirt stayed on the house). A block counts when a cell around its
// feet turned from air / replaceable vegetation into a throwaway block while its pockets lost one of that block, and it was not on a
// hub hand (fill, build …). After 15 s with nobody within 3 blocks, and nothing but air or other such blocks on top,
// it goes back into that companion's pockets. Tracked up to one day.
let companionHubScaf = {}, companionHubScafList = [], companionHubScafDone = {}
let companionHubScafBlock = /^(dirt|cobblestone|cobbled_deepslate|netherrack|stone|andesite|diorite|granite|tuff|blackstone|end_stone|sandstone|gravel|sand)$/
let companionHubScafOpen = /^(air|cave_air|short_grass|grass|tall_grass|fern|snow|dead_bush)$/
function companionHubForgetScaffold(s) {
  // The village, building and base scans can all have sampled this temporary block.
  let pos = s.x + ',' + s.y + ',' + s.z, k = s.dim + '|' + pos
  if (companionHubGroundMem[k] && companionHubGroundMem[k].id == s.id) companionHubForgetGround(k)
  if (companionHubBuiltMem[k] && companionHubBuiltMem[k].id == s.id) { delete companionHubBuiltMem[k]; companionHubBuiltN-- }
  Object.keys(companionHubZones).forEach(id => {
    let zone = companionHubZones[id], g = zone.dim == s.dim && zone.cells && zone.cells[pos]
    if (g && g.id == s.id) { g.id = 'air'; g.st = null }
  })
}
// Confirmed placements belong to this save, not to every world opened with the same modpack.
let companionHubScafServer=null, companionHubScafDirty=false
function companionHubScafLoad(server) {
  if (companionHubScafServer === server) return
  companionHubScafServer=server; companionHubScaf={}; companionHubScafList=[]; companionHubScafDone={}; companionHubScafDirty=false
  let saved=companionHubTry(() => String(server.persistentData.getString('companionHubScaffolds')))
  let rows=saved && companionHubTry(() => JSON.parse(saved))
  if (!Array.isArray(rows)) return
  companionHubScafList=rows.slice(-256).filter(s => s && typeof s.name=='string' && s.name && typeof s.dim=='string' && s.dim &&
    typeof s.id=='string' && companionHubScafBlock.test(s.id) && [s.x,s.y,s.z,s.at].every(n => typeof n=='number' && isFinite(n) && n==Math.floor(n)) &&
    Math.abs(s.x)<30000000 && Math.abs(s.z)<30000000 && s.y>=-2048 && s.y<2048 && s.at<=Date.now())
}
function companionHubScafSave(server) {
  companionHubScafDirty=companionHubTry(() => {
    server.persistentData.putString('companionHubScaffolds',JSON.stringify(companionHubScafList))
    return true
  }) !== true
}
// Keep direct placement evidence when the companion crosses the sampling area between ticks.
// Inventory loss and the actual block are still checked at the next sample.
function companionHubScafPlaced(e,b) {
  let name=companionHubName(e), key=name.toLowerCase(), st=companionHubScaf[key]
  if (!st || companionHubCfg.scaffoldCleanup===false || st.dim!=String(b.level.dimension) || Date.now()-st.at>=4000) return
  let id=companionHubShort(String(b.id)), x=Number(b.x), y=Number(b.y), z=Number(b.z)
  if (!companionHubScafBlock.test(id) || String(b.id)!='minecraft:'+id || !st.counts[id]) return
  if (!(Math.hypot(x+0.5-e.x,z+0.5-e.z)<=3.5 && y<=e.y+0.2 && y>=e.y-2.5)) return
  if (companionHubBaseGuardHand(name) || companionHubSorts.some(j=>j.name.toLowerCase()==key) || companionHubMatchBusy(name)) return
  let k=x+','+y+','+z
  if (st.cells[k]!==undefined && !companionHubScafOpen.test(st.cells[k])) return
  if (!st.placed) st.placed={}
  st.placed[k]=id
}
function companionHubScafTick(server) {
  companionHubScafLoad(server)
  if (companionHubCfg.scaffoldCleanup === false) {
    companionHubScaf={}
    if (companionHubScafList.length) { companionHubScafList=[]; companionHubScafSave(server) }
    return
  }
  let now = Date.now()
  companionHubNearby(server).forEach(e => {
    let name = companionHubName(e), key = name.toLowerCase()
    // Pure movement hands (come, take, fish) can pillar too. Skip intentional building and sorting.
    if (companionHubBaseGuardHand(name) || companionHubSorts.some(j => j.name.toLowerCase() == key) || companionHubMatchBusy(name)) { delete companionHubScaf[key]; return }
    let level = e.level, dim = companionHubDim(e)
    let c = companionHubCounts(e)
    let x0 = Math.floor(e.x), y0 = Math.floor(e.y + 0.2), z0 = Math.floor(e.z)
    let cells = {}
    // Sample a second step ahead at foot level for pathfinders that skip the place event.
    for (let dx=-2; dx<=2; dx++) for (let dz=-2; dz<=2; dz++) {
      let x=x0+dx, z=z0+dz, edge=Math.abs(dx)==2 || Math.abs(dz)==2
      if (((x>>4)!=(x0>>4) || (z>>4)!=(z0>>4)) && companionHubTry(()=>level.hasChunk(x>>4,z>>4))!==true) continue
      for (let dy=edge?-1:-2; dy<=(edge?0:1); dy++) {
        let y=y0+dy
        cells[x + ',' + y + ',' + z] = companionHubTry(() => companionHubShort(String(level.getBlock(x, y, z).id))) || ''
      }
    }
    let st = companionHubScaf[key]
    if (st && st.dim == dim && now - st.at < 4000 && Object.keys(st.counts).some(id=>st.counts[id]>(c[id]||0))) {
      let placed=st.placed || {}, candidates=Object.assign({},st.cells,placed), changed={}, matches=[]
      Object.keys(candidates).forEach(k => {
        if (!placed[k] && !companionHubScafOpen.test(st.cells[k])) return
        let p=k.split(',').map(Number), id=cells[k]
        if (id===undefined) {
          let limit=placed[k]?12:4
          if (Math.abs(p[0]-x0)>limit || Math.abs(p[2]-z0)>limit || Math.abs(p[1]-y0)>limit) return
          if (companionHubTry(()=>level.hasChunk(p[0]>>4,p[2]>>4))!==true) return
          id=companionHubTry(()=>companionHubShort(String(level.getBlock(p[0],p[1],p[2]).id)))
        }
        if (!companionHubScafBlock.test(id) || (placed[k] && placed[k]!=id)) return
        // A player and a bot can place the same material during one sample.
        if (companionHubBuilt(dim,p[0],p[1],p[2])) return
        changed[id] = (changed[id] || 0) + 1
        if (p[1]<=y0 || placed[k]) matches.push({p:p,id:id})
      })
      matches.forEach(m => {
        let p=m.p, id=m.id
        if (changed[id] != (st.counts[id] || 0) - (c[id] || 0)) return
        if (String(level.getBlock(p[0],p[1],p[2]).id)!='minecraft:'+id) return
        if (companionHubScafList.some(s => s.dim == dim && s.x == p[0] && s.y == p[1] && s.z == p[2])) return
        if (companionHubScafList.length>=256) return
        companionHubScafList.push({ dim:dim, x:p[0], y:p[1], z:p[2], id:id, name:name, owner:companionHubUuid(e), at:now })
        companionHubScafDirty=true
      })
    }
    let counts = {}
    Object.keys(c).forEach(k => { if (companionHubScafBlock.test(k)) counts[k] = c[k] })
    companionHubScaf[key] = { dim: dim, cells: cells, counts: counts, at: now }
  })
  Object.keys(companionHubScafDone).forEach(n => {
    let d = companionHubScafDone[n]
    if (now - d.at < 20000) return
    companionHubEvent({ kind: 'scaffold', name: n, n: d.n, block: d.id, x: d.x, y: d.y, z: d.z })
    delete companionHubScafDone[n]
  })
  if (!companionHubScafList.length) { if (companionHubScafDirty) companionHubScafSave(server); return }
  let before=companionHubScafList.length
  let people = []
  server.getPlayerList().getPlayers().forEach(p => people.push(p))
  companionHubNearby(server).forEach(e => people.push(e))
  // Top down so an occupied or modified upper block keeps the column under it intact.
  companionHubScafList.sort((a,b) => b.y - a.y)
  companionHubScafList = companionHubScafList.filter(s => {
    if (now-s.at>86400000) return false
    if (now - s.at < 15000) return true
    let level = companionHubLevelOf(server, s.dim)
    if (!level || companionHubTry(() => level.hasChunk(s.x >> 4, s.z >> 4)) !== true) return true
    let e = companionHubByName(server,s.name)
    if (!e || (s.owner && companionHubUuid(e)!=s.owner)) return true
    let actual=companionHubTry(() => String(level.getBlock(s.x,s.y,s.z).id))
    if (!actual) return true
    if (actual!='minecraft:'+s.id || companionHubBuilt(s.dim,s.x,s.y,s.z)) return false
    if (people.some(q => companionHubDim(q) == s.dim && Math.abs(q.x - (s.x + 0.5)) < 3 && Math.abs(q.z - (s.z + 0.5)) < 3 && Math.abs(q.y - s.y) < 4)) return true
    // v0.46.2: a block over lava or holding lava back is a bridge / a wall: it stays (12-05 the nether bridges went away)
    if (companionHubLavaBelow(level,s.x,s.y-1,s.z,6) || companionHubLavaNear(level,s.x,s.y,s.z)) return false
    let up=companionHubTry(() => companionHubShort(String(level.getBlock(s.x,s.y+1,s.z).id))) || ''
    if (!/^(air|cave_air|void_air)$/.test(up)) return true
    for (let i=0;i<5;i++) {
      let a=companionHubAxes[i] || [0,0], x=s.x+a[0], z=s.z+a[1]
      if (companionHubTry(() => level.hasChunk(x>>4,z>>4))!==true) return true
      let b=companionHubTry(() => level.getBlock(x,s.y-(i==4?1:0),z))
      if (!b || /(?:torch|button|lever|sign|ladder|banner|tripwire_hook|lantern|chain|vine|water|lava)$/.test(String(b.id)) ||
          companionHubTry(() => !b.blockState.getFluidState().isEmpty())) return true
    }
    if (companionHubTry(() => { level.getBlock(s.x, s.y, s.z).set('minecraft:air'); return String(level.getBlock(s.x, s.y, s.z).id) == 'minecraft:air' }) !== true) return true
    companionHubForgetScaffold(s)
    companionHubTry(() => companionHubPut(e, [Item.of('minecraft:' + s.id, 1)]))
    let d = companionHubScafDone[s.name] || (companionHubScafDone[s.name] = { n: 0, at: now, x: s.x, y: s.y, z: s.z, id: s.id })
    d.n++
    return false
  })
  if (companionHubScafDirty || before!=companionHubScafList.length) companionHubScafSave(server)
}

let companionHubMatchNow = null
let companionHubRally = null
// An absent or distant companion gets one normal, dismissal-aware recall. No direct bot tp.
// Wait for the actual body before starting the countdown. Spread recalls over separate ticks.
function companionHubMatchFloor(level,x,y,z) {
  if (!isFinite(x) || !isFinite(y) || !isFinite(z) || !companionHubTry(() => level.hasChunk(x >> 4,z >> 4))) return false
  if (/leaves|fence|wall|fire|ice_spikes/.test(String(level.getBlock(x,y-1,z).id))) return false
  return companionHubStandable(level,x,y,z)
}
function companionHubStartSpot(level, op, i, count, used) {
  let sumo = String(op.kind) == 'sumo', r = Number(op.r)
  let radius = sumo ? r * 0.65 : Math.min(28, r * 0.65)
  let angle = 2 * companionHubPi * i / count
  let offsets = [0, 0.25, -0.25, 0.5, -0.5], scales = [1, 0.8, 1.15, 0.55]
  if (sumo) offsets.push(1,-1,1.5,-1.5,2,-2)
  let heights = sumo ? [0,1,-1] : [0,1,-1,2,-2,3,-3]
  for (let oi=0; oi<offsets.length; oi++) for (let si=0; si<scales.length; si++) {
    let offset = offsets[oi], scale = scales[si]
    let a = angle + offset * Math.min(1, 6.28/count)
    let x = Math.floor(Number(op.cx) + Math.cos(a)*radius*scale)
    let z = Math.floor(Number(op.cz) + Math.sin(a)*radius*scale)
    if (Math.pow(x+0.5-op.cx,2)+Math.pow(z+0.5-op.cz,2) >= Math.pow(r-0.4,2)) continue
    if (used.some(p => Math.pow(p[0]-x-0.5,2)+Math.pow(p[2]-z-0.5,2) < (sumo ? 4 : 16))) continue
    for (let hi=0; hi<heights.length; hi++) {
      let y = Math.floor(op.cy) + heights[hi]
      if (companionHubMatchFloor(level,x,y,z)) return [x+0.5,y,z+0.5]
    }
  }
  return null
}
function companionHubDropRally() {
  let q = companionHubRally
  companionHubRally = null
  if (q) Object.keys(q.walks).forEach(k => {
    let w = q.walks[k]
    companionHubTry(() => { if (w.e.controller.getUserTaskChain().getCurrentTask() === w.task) w.e.controller.cancelUserTask() })
  })
}
function companionHubGather(server) {
  let q = companionHubRally, now = Date.now()
  if (!q || now < q.next) return
  q.next = now + 500
  let owner = companionHubOwner(server), op = q.op
  if (!owner || companionHubDim(owner) != q.dim) {
    companionHubDropRally()
    companionHubEvent({kind:'match', state:'failed', op:Number(op.id), reason:'경기 장소를 떠났어요'})
    return
  }
  let ready = [], walk = [], missing = [], r = Number(op.r), near = String(op.kind) == 'sumo' ? 48 : r
  for (let i = 0; i < q.names.length; i++) {
    let n = q.names[i], e = companionHubByName(server, n)
    let dx = e ? e.x - op.cx : 0, dz = e ? e.z - op.cz : 0
    let d = e && companionHubDim(e) == q.dim ? Math.sqrt(dx*dx + dz*dz) : 1e9
    if (d <= near) ready.push(n)
    else {
      if (d <= (String(op.kind) == 'sumo' ? 96 : r + 64)) walk.push(n)
      missing.push(n)
    }
  }
  // Start walking as each body appears. No equipment task or countdown during this phase.
  let sumo = String(op.kind) == 'sumo', join = op.player === true && sumo
  let arrived = [], used = [], waiting = false
  if (!q.spots) {
    q.spots = {}
    let total = q.names.length + (join ? 1 : 0)
    for (let i = 0; i < total; i++) {
      let p = companionHubStartSpot(owner.level, op, i, total, used)
      if (!p) continue
      used.push(p)
      q.spots[i == q.names.length ? '@player' : q.keys[i]] = p
    }
  }
  q.names.forEach(n => {
    if (ready.indexOf(n) < 0 && (walk.indexOf(n) < 0 || (op.recall !== false && now < q.until))) return
    let k = n.toLowerCase(), p = q.spots[k], e = companionHubByName(server,n)
    if (!p || !e) return
    let close = Math.pow(e.x-p[0],2) + Math.pow(e.z-p[2],2) <= (sumo ? 1.6 : 4) && Math.abs(e.y-p[1]) < 1.6
    if (close && !arrived.some(other => {
      let a = companionHubByName(server,other)
      return Math.pow(a.x-e.x,2) + Math.pow(a.z-e.z,2) < (sumo ? 2.25 : 9)
    })) { arrived.push(n); return }
    waiting = true
    if (now >= q.deadline || !companionHubGoXZ || (q.walks[k] && now-q.walks[k].at < 3000)) return
    companionHubTry(() => {
      let task = new companionHubGoXZ(Math.floor(p[0]),Math.floor(p[2]))
      companionHubSoftWalk(e,task,true)
      e.controller.runUserTask(task)
      q.walks[k] = {task:task, e:e, at:now}
    })
  })
  if (op.recall !== false && missing.length && now < q.until) {
    for (let i = 0; i < missing.length; i++) {
      let n = missing[i], k = 'bot:' + n.toLowerCase()
      if (q.tried[k]) continue
      q.tried[k] = true
      companionHubSummon(server, n, 'match')
      break
    }
    return
  }
  if (waiting && now < q.deadline) return
  companionHubDropRally()
  if (join && op.recall !== false) {
    let start = q.spots['@player']
    if (!start || !companionHubMatchFloor(owner.level,Math.floor(start[0]),start[1],Math.floor(start[2]))) {
      let occupied = arrived.map(n => q.spots[n.toLowerCase()])
      q.spots['@player'] = companionHubStartSpot(owner.level,op,q.names.length,q.names.length+1,occupied)
    }
  }
  if (join && op.recall !== false && !q.spots['@player']) {
    companionHubEvent({kind:'match', state:'failed', op:Number(op.id), reason:'플레이어 시작 자리가 안전하지 않아요'})
    return
  }
  companionHubMatchStart(server, op, arrived, q.spots)
}

let companionHubAttrCls = null
function companionHubMatchBusy(name) {
  if (companionHubRally && companionHubRally.keys.indexOf(String(name || '').toLowerCase()) >= 0) return true
  let m = companionHubMatchNow
  if (!m || m.phase == 'prep' && m.kind == 'br') return false
  let k = String(name || '').toLowerCase()
  return Boolean(m.alive[k])
}
function companionHubMatchIn(m, key) { return Boolean(m && m.alive[String(key || '').toLowerCase()]) }
function companionHubMatchKey(e) { return companionHubTry(() => Boolean(e.player)) === true ? String(e.username).toLowerCase() : companionHubName(e).toLowerCase() }
function companionHubMatchEnt(server, m, key) {
  if (m.playerKey && key == m.playerKey) return companionHubOwner(server)
  return companionHubByName(server, m.names[key] || key)
}
function companionHubMatchRadius(m) {
  if (m.kind != 'br' || m.phase == 'prep') return m.r0
  let t = Math.max(0, Math.min(1, (Date.now() - m.fightAt) / Math.max(1, m.shrinkMs)))
  return m.r0 + (m.rEnd - m.r0) * t
}
function companionHubMatchWeapon(e) {
  let id = companionHubTry(() => companionHubShort(String(e.mainHandItem.id))) || 'air'
  // damage, cooldown ms (vanilla values)
  let t = { wooden_sword: [4, 625], golden_sword: [4, 625], stone_sword: [5, 625], iron_sword: [6, 625], diamond_sword: [7, 625], netherite_sword: [8, 625],
    wooden_axe: [7, 1250], golden_axe: [7, 1000], stone_axe: [9, 1250], iron_axe: [9, 1100], diamond_axe: [9, 1000], netherite_axe: [10, 1000], trident: [9, 1100] }
  if (t[id]) return t[id]
  if (/_sword$/.test(id)) return [6, 625]
  if (/_axe$/.test(id)) return [8, 1100]
  if (/_pickaxe$/.test(id)) return [3, 850]
  if (/_shovel$/.test(id)) return [3.5, 1000]
  return [1, 400]
}
// the best weapon it carries goes into its hand when the fight starts
function companionHubMatchKB(st) {
  return Math.max(0, Math.min(2, companionHubEnchantLevel(st, 'KNOCKBACK')))
}
function companionHubMatchArm(e, sumo) {
  let inv = companionHubTry(() => e.getLivingInventory())
  if (!inv) return
  let best = -1, bestV = 0
  for (let i = 0; i < inv.main.size(); i++) {
    let st = companionHubTry(() => inv.main.get(i))
    if (!st || st.isEmpty()) continue
    let id = companionHubShort(st.id)
    let v = /netherite_sword/.test(id) ? 8 : /diamond_sword/.test(id) ? 7 : /iron_sword/.test(id) ? 6 : /stone_sword/.test(id) ? 5 : /_sword$/.test(id) ? 4 : /_axe$/.test(id) ? 3.5 : /trident/.test(id) ? 5 : 0
    if (v > 0) v += companionHubMatchKB(st) * (sumo ? 5 : 0.6)
    if (v > bestV) { bestV = v; best = i }
  }
  if (best < 0) return
  if (best < 9) companionHubTry(() => { inv.selectedSlot = best }); else companionHubTry(() => inv.swapSlotWithHotbar(best))
}
function companionHubMatchOp(server, op) {
  let a = String(op.action || '')
  if (op.matchId && Number(op.matchId) != Number(companionHubRally ? companionHubRally.op.id : companionHubMatchNow ? companionHubMatchNow.id : 0)) return
  if (a == 'stop') { companionHubDropRally(); if (companionHubMatchNow) companionHubMatchEnd(server, companionHubMatchNow, '', 'stopped'); return }
  if (a == 'target') {
    let m = companionHubMatchNow
    if (m) m.tgt[String(op.name || '').toLowerCase()] = String(op.target || '').toLowerCase()
    return
  }
  if (a != 'start') return
  if (companionHubMatchNow) companionHubMatchEnd(server, companionHubMatchNow, '', 'replaced')
  companionHubDropRally()
  let owner = companionHubOwner(server), names = companionHubStrs(op.players)
  if (!owner) { companionHubEvent({kind:'match',state:'failed',op:Number(op.id),reason:'플레이어가 없어요'}); return }
  if (op.rally === true) {
    companionHubRally = {op:op, names:names, keys:names.map(n => n.toLowerCase()), tried:{}, walks:{}, deadline:Date.now()+35000, next:0, until:Date.now() + 6000 + names.length * 500, dim:companionHubDim(owner)}
    companionHubGather(server)
    return
  }
  companionHubMatchStart(server, op, names)
}
function companionHubMatchStart(server, op, participants, spots) {
  let owner = companionHubOwner(server)
  if (!owner) return
  let kind = String(op.kind) == 'sumo' ? 'sumo' : 'br'
  let m = { id: Number(op.id) || Date.now(), kind: kind, phase: 'prep', dim: companionHubDim(owner), cx: Number(op.cx), cy: Number(op.cy), cz: Number(op.cz),
    r0: Math.max(3, Number(op.r) || (kind == 'sumo' ? 5 : 150)), rEnd: Math.max(3, Number(op.rEnd) || 8), shrinkMs: Math.max(60000, Number(op.shrinkMs) || 600000),
    alive: {}, names: {}, spot: {}, out: [], tgt: {}, cd: {}, walkAt: {}, idleAt: {}, flee: {}, hits: {}, by: {}, playerKey: '', startedAt: Date.now(), fightAt: Date.now() + Math.max(5000, Number(op.prepMs) || (kind == 'sumo' ? 5000 : 600000)), saidAt: 0, borderHurt: 0, lastCount: -1 }
  if (isNaN(m.cx) || isNaN(m.cz)) { m.cx = owner.x; m.cy = owner.y; m.cz = owner.z }
  if (isNaN(m.cy)) m.cy = owner.y
  let roster = companionHubStrs(op.players), styles = companionHubStrs(op.styles || [])
  m.staged = Boolean(spots)
  m.styles = {}; m.picks = {}; m.borderAt = {}
  participants.forEach(n => {
    let e = companionHubByName(server, n)
    if (!e || companionHubDim(e) != m.dim) return
    let k = companionHubName(e).toLowerCase()
    m.alive[k] = true; m.names[k] = companionHubName(e)
    m.styles[k] = styles[roster.indexOf(n)] || 'steady'
    if (spots && spots[k]) m.spot[k] = spots[k]
    if (!spots && kind == 'br' && companionHubGoXZ && Math.sqrt(Math.pow(e.x - m.cx, 2) + Math.pow(e.z - m.cz, 2)) > m.r0) {
      companionHubTry(() => e.controller.runUserTask(new companionHubGoXZ(Math.floor(m.cx), Math.floor(m.cz))))
    }
  })
  if (op.player === true) { m.playerKey = String(owner.username).toLowerCase(); m.alive[m.playerKey] = true; m.names[m.playerKey] = String(owner.username) }
  let keys = Object.keys(m.alive)
  if (keys.length < 2) { companionHubEvent({ kind: 'match', state: 'failed', match: kind, reason: '실제로 모인 참가자가 두 명 미만이에요', op: m.id }); return }
  companionHubMatchNow = m
  if (kind == 'sumo') {
    // everyone to a spot on the ring, facing the middle
    for (let i = 0; i < keys.length; i++) {
      let k = keys[i], e = companionHubMatchEnt(server, m, k)
      if (!e) continue
      let ang = i * 6.283185307179586 / keys.length, rr = m.r0 * 0.6
      let x = m.cx + Math.cos(ang) * rr, z = m.cz + Math.sin(ang) * rr
      let chosen = spots && spots[k == m.playerKey ? '@player' : k]
      if (chosen) { x = chosen[0]; z = chosen[2] }
      m.spot[k] = chosen || [x, m.cy + 0.1, z]
      let id = companionHubTry(() => Boolean(e.player)) === true ? String(e.username) : companionHubUuid(e)
      let walk = companionHubTry(() => Boolean(e.player)) !== true
      if (walk) { if (!chosen && companionHubGoXZ) companionHubTry(() => e.controller.runUserTask(new companionHubGoXZ(Math.floor(x), Math.floor(z)))); m.walkAt[k] = 0 }
      else if (id && op.recall !== false) companionHubTry(() => server.runCommandSilent('execute in ' + m.dim + ' run tp ' + id + ' ' + x.toFixed(2) + ' ' + (m.spot[k][1]+0.05).toFixed(2) + ' ' + z.toFixed(2)))
      companionHubYaw(e, Math.atan2(-(m.cx - x), m.cz - z) * 180 / companionHubPi)
    }
  }
  console.log('Companion Hub match: ' + kind + ' start, ' + keys.length + ' in it, ring ' + m.r0 + ' at ' + Math.floor(m.cx) + ' ' + Math.floor(m.cz))
  companionHubEvent({ kind: 'match', state: 'start', match: kind, players: keys.map(k => m.names[k]), cx: Math.floor(m.cx), cy: Math.floor(m.cy), cz: Math.floor(m.cz), r: m.r0, fightAt: m.fightAt, op: m.id })
}
function companionHubMatchHold(server, m) {
  Object.keys(m.spot || {}).forEach(k => {
    if (!m.alive[k] || (m.playerKey && k == m.playerKey)) return
    let e = companionHubMatchEnt(server, m, k), p = m.spot[k]
    if (!e || !p) return
    let dx = e.x - p[0], dz = e.z - p[2]
    let dd = Math.sqrt(dx * dx + dz * dz)
    if (dd <= (m.staged ? 1.3 : 2.5)) { companionHubYaw(e, Math.atan2(-(m.cx - e.x), m.cz - e.z) * 180 / companionHubPi); return }
    // v0.61.5: never jumped back (the game froze twice at the sumo start) - it walks back to its spot
    if (Date.now() - (m.walkAt[k] || 0) > 2500 && companionHubGoXZ) {
      m.walkAt[k] = Date.now()
      companionHubTry(() => {
        let task=new companionHubGoXZ(Math.floor(p[0]), Math.floor(p[2]))
        companionHubSoftWalk(e,task,true)
        e.controller.runUserTask(task)
      })
    }
  })
}
function companionHubMatchTitle(server, m, title, sub) {
  let cmd = 'title @a title ' + JSON.stringify({ text: String(title), color: 'gold', bold: true })
  companionHubTry(() => server.runCommandSilent(cmd))
  if (sub) companionHubTry(() => server.runCommandSilent('title @a subtitle ' + JSON.stringify({ text: String(sub), color: 'white' })))
}
function companionHubMatchEnd(server, m, winner, why) {
  companionHubMatchNow = null
  global.companionHubArena = ''
  Object.keys(m.names).forEach(k => {
    if (m.playerKey && k == m.playerKey) return
    let e = companionHubByName(server, m.names[k])
    if (e) companionHubTry(() => e.controller.cancelUserTask())
  })
  if (winner) {
    companionHubMatchTitle(server, m, '🏆 ' + winner, m.kind == 'sumo' ? '스모 우승!' : '배틀로얄 우승!')
    let w = companionHubMatchEnt(server, m, winner.toLowerCase())
    if (w) companionHubTry(() => server.runCommandSilent('execute in ' + m.dim + ' run summon minecraft:firework_rocket ' + w.x.toFixed(1) + ' ' + (w.y + 1).toFixed(1) + ' ' + w.z.toFixed(1) + ' {LifeTime:20}'))
  }
  companionHubEvent({ kind: 'match', state: 'end', match: m.kind, winner: winner || '', why: why || '', out: m.out, op: m.id })
}
function companionHubMatchOut(server, m, key, byKey, why) {
  key = String(key).toLowerCase()
  if (!m.alive[key]) return
  delete m.alive[key]
  let name = m.names[key] || key, by = byKey ? (m.names[byKey] || byKey) : ''
  m.out.push(name)
  let left = Object.keys(m.alive)
  let e = companionHubMatchEnt(server, m, key)
  if (e) {
    companionHubTry(() => e.setHealth(Number(e.getMaxHealth())))
    companionHubTry(() => e.clearFire())
    if (!(m.playerKey && key == m.playerKey)) {
      companionHubTry(() => e.controller.cancelUserTask())
      // to the side: next to the player when the player watches, else just outside the ring
      let o = companionHubOwner(server)
      let id = companionHubUuid(e)
      // v0.61.5: only short moves (a far one is left where it is - see the freeze above)
      if (why == 'late' || (o && companionHubDist(e, o) > 48)) id = ''
      if (o && !companionHubMatchIn(m, String(o.username).toLowerCase()) && id) companionHubTry(() => server.runCommandSilent('execute in ' + companionHubDim(o) + ' run tp ' + id + ' ' + (o.x + 1.5).toFixed(2) + ' ' + o.y.toFixed(2) + ' ' + (o.z + 1.5).toFixed(2)))
      // (sumo: a companion out of the ring just stays where it landed - v0.61.5, no jumps)
    }
  }
  companionHubTell(server, '§c⚔ §f' + (by ? by + ' → ' : '') + name + ' §7탈락' + (why == 'ring' ? ' (링 밖)' : why == 'border' ? ' (자기장)' : why == 'fall' ? ' (떨어짐)' : why == 'late' ? ' (링에 못 옴)' : why == 'died' ? ' (죽음)' : '') + ' · 남은 ' + left.length + '명§r')
  companionHubEvent({ kind: 'match', state: 'out', match: m.kind, name: name, by: by, why: why || '', left: left.map(k => m.names[k]), op: m.id })
  if (left.length <= 1 && m.phase == 'fight') companionHubMatchEnd(server, m, left.length ? m.names[left[0]] : '', 'won')
}
function companionHubMatchRing(server, m, r) {
  let pts = []
  if (m.kind == 'sumo') {
    let points = []
    Object.keys(m.alive).forEach(k => {
      let e = companionHubMatchEnt(server, m, k)
      if (!e) return
      let x = (e.x-m.cx)/r, z = (e.z-m.cz)/r, scale = Math.max(1,Math.sqrt(x*x+z*z))
      points.push([x/scale,z/scale,k == m.playerKey])
    })
    global.companionHubArena = JSON.stringify({until:Date.now()+1600,points:points})
    let level = companionHubLevelOf(server, m.dim)
    if (!m.hy) m.hy = {}
    let n = Math.max(24, Math.min(90, Math.ceil(6.283185307179586 * r)))
    for (let i = 0; i < n; i++) {
      let a = i * 6.283185307179586 / n, x = m.cx + Math.cos(a) * r, z = m.cz + Math.sin(a) * r, key = Math.floor(x) + ',' + Math.floor(z)
      if (m.hy[key] === undefined) {
        let h = companionHubTry(() => {
          if (!companionHubHmType) companionHubHmType = Java.loadClass('net.minecraft.world.level.levelgen.Heightmap$Types').MOTION_BLOCKING_NO_LEAVES
          return Number(level.getHeight(companionHubHmType, Math.floor(x), Math.floor(z)))
        })
        m.hy[key] = h != null && !isNaN(h) && Math.abs(h - m.cy) < 6 ? h : m.cy
      }
      pts.push([x, m.hy[key] + 0.2, z], [x, m.hy[key] + 1.0, z])
    }
  } else {
    let o = companionHubOwner(server)
    let level = companionHubLevelOf(server, m.dim)
    if (!m.hy) m.hy = {}
    let near = (x, z) => !o || companionHubDim(o) != m.dim || Math.abs(x - o.x) < 80 && Math.abs(z - o.z) < 80
    let around = 6.283185307179586 * r, n = Math.max(24, Math.ceil(around / 1.6)), cand = []
    for (let i = 0; i < n; i++) { let a = i * 6.283185307179586 / n, x = m.cx + Math.cos(a) * r, z = m.cz + Math.sin(a) * r; if (near(x, z)) cand.push([x, z]) }
    let step = Math.max(1, Math.ceil(cand.length * 3 / 240))
    for (let i = 0; i < cand.length; i += step) {
      let x = cand[i][0], z = cand[i][1], key = Math.floor(x) + ',' + Math.floor(z)
      if (m.hy[key] === undefined) {
        let h = companionHubTry(() => {
          if (!companionHubHmType) companionHubHmType = Java.loadClass('net.minecraft.world.level.levelgen.Heightmap$Types').MOTION_BLOCKING_NO_LEAVES
          return Number(level.getHeight(companionHubHmType, Math.floor(x), Math.floor(z)))
        })
        m.hy[key] = h != null && !isNaN(h) && h > -60 ? h : m.cy
      }
      let y = m.hy[key]
      // under the ground where the fight is (a cave) -> the fight's own height
      if (o && o.y < y - 6) y = Math.floor(o.y)
      pts.push([x, y + 0.3, z], [x, y + 1.5, z], [x, y + 2.7, z])
    }
  }
  let p = m.kind == 'sumo' ? 'minecraft:dust 1 0.8 0.1 1.6' : 'minecraft:dust 1 0.15 0.15 2.5'
  let drawn = 0
  for (let i=0; i<Math.min(260,pts.length); i++) {
    let c = pts[i]
    if (!isFinite(c[0]) || !isFinite(c[1]) || !isFinite(c[2])) continue
    let prefix = 'execute in ' + m.dim + ' run particle '
    let suffix = ' ' + Number(c[0]).toFixed(2) + ' ' + Number(c[1]).toFixed(2) + ' ' + Number(c[2]).toFixed(2) + ' 0 0.08 0 0 ' + (m.kind == 'sumo' ? 2 : 1) + ' force'
    let ok = companionHubTry(() => server.runCommandSilent(prefix + (m.simple ? 'minecraft:end_rod' : p) + suffix))
    if (!m.simple && (ok === 0 || ok === null)) {
      m.simple = true
      ok = companionHubTry(() => server.runCommandSilent(prefix + 'minecraft:end_rod' + suffix))
    }
    if (ok !== 0 && ok !== null) drawn++
  }
  if (!m.ringReported && pts.length) {
    m.ringReported = true
    console.log('Companion Hub ring check: ' + drawn + '/' + pts.length + ' posts, ' + (m.simple ? 'end_rod' : 'dust'))
  }
}
function companionHubMatchHit(server, m, e, t, key, tk) {
  let w = companionHubMatchWeapon(e)
  if (!companionHubHandEnum) companionHubHandEnum = companionHubTry(() => Java.loadClass('net.minecraft.world.InteractionHand')) || null
  if (companionHubHandEnum) companionHubTry(() => e.swing(companionHubHandEnum.MAIN_HAND, true))
  let dx = t.x - e.x, dz = t.z - e.z, d = Math.sqrt(dx * dx + dz * dz) || 1
  m.by[tk] = key
  let kb = companionHubMatchKB(e.mainHandItem)
  if (m.kind == 'sumo') {
    companionHubPush(t, dx / d * 0.4, 0.38, dz / d * 0.4)
    m.diag = (m.diag || 0) + 1
    companionHubSlide(t, dx / d, dz / d, 2.6 + kb * 0.65, 6 + kb, m.diag <= 3 ? 'sumo push by ' + companionHubName(e) + ' KB ' + kb : '')   // v0.61.4: the push that really moves it
    companionHubTry(() => server.runCommandSilent('execute in ' + m.dim + ' run playsound minecraft:entity.player.attack.knockback player @a ' + t.x.toFixed(1) + ' ' + t.y.toFixed(1) + ' ' + t.z.toFixed(1) + ' 1 1'))
    return
  }
  companionHubMatchDamage(server, m, t, tk, w[0], 'minecraft:mob_attack', e)
  if (m.alive[tk]) {
    companionHubPush(t, dx / d * 0.4, 0.32, dz / d * 0.4)
    if (kb) companionHubSlide(t, dx / d, dz / d, kb * 0.65, 2 + kb, '')
  }
}
function companionHubMatchDamage(server, m, t, tk, amount, type, by) {
  let id = companionHubTry(() => Boolean(t.player)) === true ? String(t.username) : companionHubUuid(t)
  let byId = by ? companionHubUuid(by) : ''
  let hp0 = companionHubTry(() => Number(t.getHealth()))
  let way = 'command'
  if (id) companionHubTry(() => server.runCommandSilent('execute in ' + m.dim + ' run damage ' + id + ' ' + Number(amount).toFixed(1) + ' ' + type + (byId ? ' by ' + byId : '')))
  let hp1 = companionHubTry(() => Number(t.getHealth()))
  if (m.alive[tk] && hp0 != null && hp1 != null && hp1 >= hp0 && companionHubTry(() => Number(t.invulnerableTime)) <= 10) {
    way = 'hurt'
    let src = companionHubTry(() => by ? by.damageSources().mobAttack(by) : t.damageSources().generic())
    if (src) companionHubTry(() => t.hurt(src, amount))
    hp1 = companionHubTry(() => Number(t.getHealth()))
  }
  m.diag = (m.diag || 0) + 1
  if (m.diag <= 3) companionHubEvent({ kind: 'matchdiag', target: m.names[tk] || tk, by: by ? companionHubName(by) : '', type: type, amount: amount, hp0: hp0, hp1: hp1, way: way, out: !m.alive[tk], found: Boolean(id) })
}
function companionHubMatchTick(server) {
  let m = companionHubMatchNow
  if (!m) return
  let now = Date.now()
  let r = companionHubMatchRadius(m)
  // prep: a countdown, nothing else (the companions gear up on their own)
  if (m.phase == 'prep') {
    let left = Math.ceil((m.fightAt - now) / 1000)
    if (m.kind == 'sumo' && (now - (m.holdAt || 0) >= 500 || left <= 0)) { m.holdAt = now; companionHubMatchHold(server, m) }
    if (now - (m.ringAt || 0) >= (m.kind == 'sumo' ? 500 : 1000)) { m.ringAt = now; companionHubMatchRing(server, m, r) }
    if (m.kind == 'sumo' && left <= 0) {
      let away = Object.keys(m.spot || {}).filter(k => {
        if (!m.alive[k] || (m.playerKey && k == m.playerKey)) return false
        let e = companionHubMatchEnt(server, m, k), p = m.spot[k]
        return e && p && Math.sqrt(Math.pow(e.x - p[0], 2) + Math.pow(e.z - p[2], 2)) > (m.staged ? 1.6 : 3.5)
      })
      if (!m.checkSaid) { m.checkSaid = true; console.log('Companion Hub match: countdown over - ' + Object.keys(m.spot || {}).map(k => { let e = companionHubMatchEnt(server, m, k), p = m.spot[k]; return m.names[k] + (e && p ? ' ' + Math.round(Math.sqrt(Math.pow(e.x - p[0], 2) + Math.pow(e.z - p[2], 2))) + ' from its spot' : ' ?') }).join(', ')) }
      if (away.length && now - m.startedAt < 45000) {
        if (!m.waitSaid) { m.waitSaid = true; companionHubTell(server, '§6⚔ 링으로 오는 중: ' + away.map(k => m.names[k]).join(', ') + '§r') }
        m.fightAt = now + 500
        return
      }
      away.forEach(k => companionHubMatchOut(server, m, k, '', 'late'))
      if (!companionHubMatchNow) return
      if (Object.keys(m.alive).length < 2) return companionHubMatchEnd(server, m, '', 'not enough')
      left = 0
    }
    if (left > 0) {
      let say = [600, 300, 120, 60, 30, 10, 5, 4, 3, 2, 1].indexOf(left) >= 0 && m.saidAt != left
      if (say) { m.saidAt = left; if (left <= 5) companionHubMatchTitle(server, m, String(left), ''); else companionHubTell(server, '§6⚔ ' + (m.kind == 'sumo' ? '스모' : '배틀로얄') + ' 시작까지 ' + (left >= 60 ? Math.round(left / 60) + '분' : left + '초') + '§r') }
      return
    }
    m.phase = 'fight'; m.fightAt = now
    Object.keys(m.alive).forEach(k => {
      if (m.playerKey && k == m.playerKey) return
      let e = companionHubMatchEnt(server, m, k)
      if (!e) return
      companionHubTry(() => e.controller.cancelUserTask())
      companionHubMatchArm(e, m.kind == 'sumo')
    })
    companionHubMatchTitle(server, m, m.kind == 'sumo' ? '스모!' : '싸움 시작!', m.kind == 'br' ? '자기장이 줄어들어요' : '링 밖으로 밀어내요')
    companionHubEvent({ kind: 'match', state: 'fight', match: m.kind, players: Object.keys(m.alive).map(k => m.names[k]), r: Math.round(r), op: m.id })
    return
  }
  if (now - (m.ringAt || 0) >= (m.kind == 'sumo' ? 500 : 1000)) { m.ringAt = now; companionHubMatchRing(server, m, r) }
  let keys = Object.keys(m.alive)
  // out of the ring / off the edge, or gone
  keys.forEach(k => {
    if (!m.alive[k]) return
    let e = companionHubMatchEnt(server, m, k)
    if (!e || companionHubDim(e) != m.dim || companionHubTry(() => e.isAlive()) === false) return companionHubMatchOut(server, m, k, '', 'gone')
    let dx = e.x - m.cx, dz = e.z - m.cz, d = Math.sqrt(dx * dx + dz * dz)
    if (m.kind == 'sumo') {
      // v0.61.6: in the first 4 s nobody is out for standing outside - it walks in (12-12 14:53:11: four out at once)
      if (d > r + 0.4 && now - m.fightAt < 4000 && !m.by[k]) {
        if (now - (m.walkAt[k] || 0) > 1000 && companionHubGoXZ) { m.walkAt[k] = now; companionHubTry(() => e.controller.runUserTask(new companionHubGoXZ(Math.floor(m.cx - dx / d * r * 0.5), Math.floor(m.cz - dz / d * r * 0.5)))) }
        return
      }
      if (d > r + 0.4) return companionHubMatchOut(server, m, k, m.by[k] || '', 'ring')
      if (e.y < m.cy - 1.4) return companionHubMatchOut(server, m, k, m.by[k] || '', 'fall')
    } else if (d > r && now - (m.borderAt[k] || 0) >= 1000) {
      m.borderAt[k] = now
      // outside the ring: pushed back in and hurt a little
      companionHubMatchDamage(server, m, e, k, 1.5, 'minecraft:outside_border', null)
      if (m.alive[k] && !(m.playerKey && k == m.playerKey)) {
        companionHubPush(e, -dx / d * 0.5, 0.2, -dz / d * 0.5)
        // and walks back in (its own tasks do not get it out of there)
        if (companionHubGoXZ) companionHubTry(() => e.controller.runUserTask(new companionHubGoXZ(Math.floor(m.cx - dx / d * r * 0.6), Math.floor(m.cz - dz / d * r * 0.6))))
      }
    }
  })
  if (!companionHubMatchNow) return
  keys = Object.keys(m.alive)
  let bodies = {}
  keys.forEach(k => { bodies[k] = companionHubMatchEnt(server, m, k) })
  keys.forEach(k => {
    if (!m.alive[k] || (m.playerKey && k == m.playerKey)) return
    let e = companionHubMatchEnt(server, m, k)
    if (!e) return
    // Keep a choice briefly so a moving neighbour does not reset pathfinding every tick.
    let style = m.styles[k] || 'steady', pick = m.picks[k], rival = m.tgt[k]
    if (!pick || !m.alive[pick.key] || now >= pick.until || pick.rival != rival) {
      let best = '', score = 1e9
      for (let i = 0; i < keys.length; i++) {
        let o = keys[i], x = bodies[o]
        if (o == k || !m.alive[o] || !x) continue
        let dist = companionHubDist(e,x), value = dist
        if (o == rival) value -= style == 'bold' ? 18 : 6
        let crowded = 0
        keys.forEach(j => { if (j != k && m.picks[j] && m.picks[j].key == o) crowded++ })
        value += crowded * (style == 'bold' ? 2 : style == 'careful' ? 10 : 6)
        if (style == 'nimble' && m.kind == 'sumo') value -= 0.6 * Math.sqrt(Math.pow(x.x-m.cx,2)+Math.pow(x.z-m.cz,2))
        if (style == 'nimble' && m.kind == 'br') value += (companionHubTry(() => Number(x.getHealth())) || 20) * 0.25
        if (pick && pick.key == o) value -= 1.5
        if (value < score) { best = o; score = value }
      }
      pick = {key:best, until:now+1800, rival:rival}
      m.picks[k] = pick
    }
    let tk = pick.key, t = bodies[tk]
    if (!t) return
    let dx = t.x - e.x, dz = t.z - e.z, dy = t.y - e.y, d = Math.sqrt(dx * dx + dz * dz)
    let hp = companionHubTry(() => Number(e.getHealth())) || 20
    // low on health: back off for a moment (once every 20 s), like a player would
    let danger = style == 'careful' ? 10 : style == 'bold' ? 3 : 6
    if (m.kind == 'br' && hp <= danger && now - (m.flee[k] || 0) > 20000) m.flee[k] = now
    let rim = Math.sqrt(Math.pow(e.x-m.cx,2)+Math.pow(e.z-m.cz,2))
    if (m.kind == 'sumo' && style == 'careful' && rim > 0.75*r && now - (m.flee[k] || 0) > 5500) m.flee[k] = now
    let fleeing = m.kind == 'br' && now - (m.flee[k] || 0) < 3000
    let yaw = Math.atan2(-dx, dz) * 180 / companionHubPi
    if (fleeing || (m.kind == 'sumo' && now - (m.flee[k] || 0) < 1250)) {
      if (now - (m.walkAt[k] || 0) > 1000 && companionHubGoXZ) {
        m.walkAt[k] = now
        let ux = dx / (d || 1), uz = dz / (d || 1)
        let tx = e.x - ux*8, tz = e.z - uz*8
        if (m.kind == 'sumo' || Math.pow(tx-m.cx,2) + Math.pow(tz-m.cz,2) > (r-1)*(r-1)) { tx = m.cx; tz = m.cz }
        companionHubTry(() => e.controller.runUserTask(new companionHubGoXZ(Math.floor(tx), Math.floor(tz))))
      }
      return
    }
    if (d > 2.2) {
      if (now - (m.walkAt[k] || 0) > (d > 14 ? 3000 : 900) && companionHubGoXZ) {
        m.walkAt[k] = now
        let tx = t.x, tz = t.z
        if (style == 'nimble' && d > 4 && d < 12 && keys.length > 2) {
          let side = keys.indexOf(k) % 2 ? 1.8 : -1.8
          let x = tx + dz/d*side, z = tz - dx/d*side
          if (Math.pow(x-m.cx,2)+Math.pow(z-m.cz,2) < (r-1)*(r-1)) { tx = x; tz = z }
        }
        companionHubTry(() => e.controller.runUserTask(new companionHubGoXZ(Math.floor(tx), Math.floor(tz))))
      }
    } else if (m.walkAt[k] || now - (m.idleAt[k] || 0) > 1000) {
      // right there: stand and fight (whatever it started on its own is dropped, once a second)
      m.walkAt[k] = 0; m.idleAt[k] = now
      companionHubTry(() => e.controller.cancelUserTask())
    }
    if (d > 4) return
    companionHubYaw(e, yaw)
    let ground = companionHubOnGround(e)
    if (ground && dy > 0.6 && d < 3 && companionHubTry(() => Boolean(e.horizontalCollision)) === true) companionHubTry(() => e.setDeltaMovement(dx / (d || 1) * 0.2, 0.42, dz / (d || 1) * 0.2))
    if (d <= 2.8 && Math.abs(dy) < 2.5 && now >= (m.cd[k] || 0)) {
      if (companionHubMatchWeapon(e)[0] < 3.5) companionHubMatchArm(e, m.kind == 'sumo')
      m.cd[k] = now + companionHubMatchWeapon(e)[1] + Math.floor(Math.random() * 150)
      companionHubMatchHit(server, m, e, t, k, tk)
    }
  })
  if (companionHubMatchNow && Object.keys(m.alive).length <= 1) companionHubMatchEnd(server, m, Object.keys(m.alive).length ? m.names[Object.keys(m.alive)[0]] : '', 'won')
}
companionHubOnTick('match', event => {
  if (companionHubRally) companionHubGather(event.server)
  if (!companionHubMatchNow || companionHubTicks % 2 != 0) return
  companionHubMatchTick(event.server)
})
function companionHubMatchHurt(event) {
  let m = companionHubMatchNow
  if (!m || m.phase != 'fight') return false
  let t = event.entity
  if (!t) return false
  let tk = companionHubMatchKey(t)
  if (!m.alive[tk]) return false
  let by = companionHubTry(() => event.source.getEntity())
  let bk = by ? companionHubMatchKey(by) : ''
  if (m.kind == 'sumo') {
    if (by && m.alive[bk] && bk != tk) {
      m.by[tk] = bk
      if (bk == m.playerKey && Date.now() >= (m.cd[bk] || 0)) {
        let dx = t.x - by.x, dz = t.z - by.z, d = Math.sqrt(dx*dx + dz*dz) || 1
        let kb = companionHubMatchKB(by.mainHandItem)
        m.cd[bk] = Date.now() + companionHubMatchWeapon(by)[1]
        companionHubSlide(t,dx/d,dz/d,2.6 + kb*0.65,6+kb,'')
      }
    }
    return true
  }
  if (by && m.alive[bk] && bk != tk) m.by[tk] = bk
  let dmg = companionHubTry(() => Number(event.getDamage())) || 0
  let hp = companionHubTry(() => Number(t.getHealth())) || 0
  if (dmg < hp - 0.5) return false
  let msg = companionHubTry(() => String(event.source.getMsgId())) || ''
  let srv = companionHubTry(() => t.server) || companionHubTry(() => event.server)
  companionHubTry(() => t.setHealth(Number(t.getMaxHealth())))
  if (srv) companionHubMatchOut(srv, m, tk, by && m.alive[bk] ? bk : m.by[tk] || '', msg == 'outsideBorder' ? 'border' : '')
  else delete m.alive[tk]
  return true
}
if (typeof EntityEvents != 'undefined' && EntityEvents.hurt) {
  EntityEvents.hurt(event => {
    let stop = false
    try { stop = companionHubMatchHurt(event) === true } catch (err) { console.log('Companion Hub match hurt failed: ' + err) }
    if (stop) event.cancel()
  })
}
// Ops from the hub, plus the loops above.
let companionHubOpLast = -1
let companionHubOpReadAt = 0
let companionHubRelayLoadedAt = Date.now()
let companionHubHandsTick = 0
function companionHubHandsBusy(name) {
  name = String(name || '').toLowerCase()
  return companionHubFarms.some(j=>j.name.toLowerCase()==name) || companionHubGives.some(g => String(g.from).toLowerCase() == name) || companionHubFetches.some(f => String(f.name).toLowerCase() == name) || companionHubBuildBusy(name) ||
    companionHubStores.some(j => j.name.toLowerCase() == name) || companionHubFlats.some(j => j.name.toLowerCase() == name) || companionHubStairsBusy(name) ||
    companionHubMachineJobs.some(j => j.name.toLowerCase() == name) || companionHubEnchJobs.some(j => j.name.toLowerCase() == name) || companionHubExplores.some(j => j.name.toLowerCase() == name) || companionHubBlockJobs.some(j => j.name.toLowerCase() == name) || companionHubComes.some(j => j.name.toLowerCase() == name) || companionHubSorts.some(j => j.name.toLowerCase() == name) ||
    companionHubChops.some(j => j.name.toLowerCase() == name) || companionHubFishers.some(j => j.name.toLowerCase() == name) || companionHubSmelts.some(j => j.name.toLowerCase() == name && j.state != 'loaded') || companionHubMatchBusy(name)
}
// Consensual local exchanges. Stage every slot first, then apply both sides on the same server tick.
// No fuzzy matching, backpacks, armor, dropped stacks, teleport or chase.
function companionHubPeerAct(server, op) {
  let a = companionHubByName(server, op.from), b = companionHubByName(server, op.to)
  if (!a || !b || a == b || !(Number(op.until) > Date.now()) || companionHubCfg.freeActivities === false) return false
  if (companionHubDim(a) != op.dim || companionHubDim(b) != op.dim || !(companionHubDist(a,b) <= Math.min(6,Number(companionHubCfg.giveRange || 6)))) return false
  let allowed = e => {
    let key = companionHubName(e).toLowerCase(), role = (companionHubCfg.roles || {})[key]
    return (role == 'friend' || role == 'free') && Number(e.health)>8 && !companionHubHandsBusy(key) && companionHubBusy(e) === false &&
      !companionHubTry(() => e.isInWater()) && !companionHubTry(() => e.isOnFire())
  }
  if (!allowed(a) || !allowed(b)) return false
  if (op.fish) {
    let lava = op.liquid == 'lava', find = lava ? companionHubLavaSpot : companionHubFishSpot
    if (!companionHubFishRod(a,lava) || !companionHubFishRod(b,lava)) return false
    let first = find(a.level,a), second = find(b.level,b)
    if (!first || !second) return false
    companionHubFishStart(server, {id:op.id,name:op.from,n:3}, first)
    companionHubFishStart(server, {id:op.id,name:op.to,n:3}, second)
    return true
  }
  if (companionHubCfg.peerDeals === false || (op.loan && companionHubCfg.peerLoans !== true) || !op.want || (op.pay && op.want[0] == op.pay[0])) return false
  let edits = []
  let stage = (from,to,it) => {
    let id = String(it[0]), n = Number(it[1]), key = companionHubName(from).toLowerCase()
    if (!/^(?:[a-z_]+_(?:planks|log|wool)|stone|cobblestone|stone_bricks|dirt|sand|glass|iron_ingot|copper_ingot|coal|torch|bread|carrot|potato|wheat|apple|cookie|stick|string|leather|paper|clay_ball|brick|flint|sugar_cane|bamboo)$/.test(id) ||
        !(n >= 1 && n <= 16 && n == Math.floor(n)) || ((companionHubCfg.jobItems || {})[key] || []).indexOf(id)>=0) return false
    let src=from.getLivingInventory().main, dst=to.getLivingInventory().main
    let keep = id == 'torch' ? 4 : /^(bread|apple|cookie|carrot|potato)$/.test(id) ? 3 : 1
    let empty=-1
    for (let i=0;i<dst.size();i++) { let s=dst.get(i); if (s && s.isEmpty()) { empty=i; break } }
    if (empty<0) return false
    for (let i=0;i<src.size();i++) {
      let s=src.get(i)
      if (!s || s.isEmpty() || String(s.id) != 'minecraft:'+id || Number(s.count)<n+keep) continue
      let rest=s.copy(), part=rest.split(n)
      if (Number(part.count)!=n || Number(rest.count)!=Number(s.count)-n) return false
      edits.push([src,i,s,rest],[dst,empty,dst.get(empty),part])
      return true
    }
    return false
  }
  if (!stage(b,a,op.want) || (op.pay && !stage(a,b,op.pay))) return false
  try {
    edits.forEach(x => x[0].set(x[1],x[3]))
    for (let i=0;i<edits.length;i++) {
      let x=edits[i], now=x[0].get(x[1])
      if (String(now.id)!=String(x[3].id) || Number(now.count)!=Number(x[3].count)) throw new Error('slot changed')
    }
    return true
  } catch (err) {
    edits.forEach(x => companionHubTry(() => x[0].set(x[1],x[2])))
    return false
  }
}
// PlayerEngine 1.4 clearPendingWorkFor takes an OWNER id and can stop all of that
// player's queues. Work exclusively on this controller's AgentConversationData.
function companionHubWake(server,op) {
  let name=String(op.name || ''), e=companionHubByName(server,name)
  let report=(ok,reason)=>companionHubEvent({kind:'unstick',name:name,ok:ok,reason:reason})
  if (!e || !companionHubCM || !companionHubInfoMsg) return report(false,'unavailable')
  if (op.expires && Number(op.expires)<Date.now()) return report(false,'expired')
  let stage='queue'
  try {
    let q=companionHubCM.getOrCreateEventQueueData(e.controller)
    let uuid=String(q.getUUID()).toLowerCase()
    if (!op.uuid || uuid!=String(op.uuid).toLowerCase() || uuid!=String(companionHubUuid(e)).toLowerCase()) return report(false,'identity changed')
    stage='enable'
    q.setEnabled(true)
    // Never clear pending player messages or disrupt a reply already being spoken.
    let waiting=op.playerWaiting || Date.now()-companionHubLastChat<15000
    if (op.reset===true && !waiting && typeof q.resetForClear=='function' &&
        Number(q.getPriority())<=0 && !q.getPendingChunks().size() && !q.getPendingSegmentActions().size()) {
      stage='reset'
      q.resetForClear()
    }
    let reset=stage=='reset'
    stage='wake'
    if (!waiting || Number(q.getPriority())<=0)
      q.onEvent(new companionHubInfoMsg('[hub] (wake) Answer any waiting player message first. Check the current job before continuing.'))
    report(true,reset?'queue reset':'queue enabled')
  } catch (err) {
    console.log('Companion Hub conversation '+stage+' failed for '+name+': '+err)
    report(false,stage+' failed')
  }
}
// v0.176: config survives a stalled inbox, a server restart or a late spawn.
// Stop only the individual controller. No forced relocation, despawn or container edits.
let companionHubHolds = {}, companionHubStopped = {}, companionHubFaults = {}
// The Java guard belongs to one controller. Mirror its cooldown locally even
// before the next hub poll, and report each fault once. Older jars have no marker.
function companionHubReadFaults(server, holds) {
  let now = Date.now()
  companionHubCompanions(server).forEach(e => companionHubTry(() => {
    let at = Number(e.controller.companionHubFaultAt)
    if (!(at > 0) || at > now || now-at > 180000) return
    let name = companionHubName(e)
    if (!name) return
    let k = '#' + name.toLowerCase(), prev = companionHubFaults[k]
    let wait = Math.max(5000, Math.min(120000, Number(e.controller.companionHubWaitMs) || 5000))
    if (!prev || prev.at < at) {
      companionHubFaults[k] = { name:name, at:at, until:at+wait }
      if (now-at < 15000) {
        companionHubEvent({kind:'bodyFault', name:name, faultAt:at, wait:wait})
        companionHubTry(() => companionHubResetStroll(e, Math.ceil(wait/50)))
      }
    }
    let h = companionHubFaults[k]
    if (h.until > now && (!holds[k] || (holds[k].until && holds[k].until < h.until))) holds[k] = h
  }))
  Object.keys(companionHubFaults).forEach(k => { if (now-companionHubFaults[k].at > 180000) delete companionHubFaults[k] })
}
function companionHubWorkHeld(name) {
  let h = companionHubHolds['#' + String(name || '').toLowerCase()]
  return h && (!h.until || Number(h.until) > Date.now())
}
function companionHubReadStops(server, rows) {
  let holds = {}
  rows.forEach(r => { if (r && r.name && (!Number(r.until) || Number(r.until)>Date.now())) holds['#'+String(r.name).toLowerCase()] = r })
  companionHubTry(() => companionHubReadFaults(server, holds))
  companionHubHolds = holds
  Object.keys(companionHubStopped).forEach(k => { if (!holds[k]) delete companionHubStopped[k] })
  Object.keys(holds).forEach(k => {
    let r = holds[k], name = String(r.name), n = name.toLowerCase()
    let e = companionHubByName(server, name)
    let old = companionHubStopped[k]
    if (old && old.at == Number(r.at) && old.e === e) return
    let keep = j => String(j.name || '').toLowerCase() != n
    // End jobs with their regular cleanup (including the unfinished build receipt).
    if (n != 'all') ['buildStop','blocksStop','flattenStop','fishStop','chopStop','farmStop','tradeStop','machineStop','exploreStop'].forEach(op => {
      companionHubTry(() => companionHubOp(server,{op:op, name:name, stay:true, cleanup:true}))
    })
    companionHubStairs = companionHubStairs.filter(j => keep(j) || companionHubTry(() => companionHubStairsEnd(server,j,'stopped','stopped')))
    companionHubComes = companionHubComes.filter(keep)
    companionHubStores = companionHubStores.filter(keep)
    companionHubSorts = companionHubSorts.filter(keep)
    companionHubEnchJobs = companionHubEnchJobs.filter(keep)
    companionHubFetches = companionHubFetches.filter(keep)
    companionHubGives = companionHubGives.filter(j => String(j.from).toLowerCase() != n)
    companionHubRebuilds = companionHubRebuilds.filter(keep)
    companionHubBuckets = companionHubBuckets.filter(keep)
    companionHubBanks = companionHubBanks.filter(keep)
    companionHubSmelts = companionHubSmelts.filter(j => keep(j) || j.state == 'loaded')
    companionHubAlongDigs = companionHubAlongDigs.filter(keep)
    companionHubHunts = companionHubHunts.filter(keep)
    delete companionHubGrabs[n]
    if (e && (!companionHubFaults[k] || companionHubFaults[k].at != Number(r.at))) {
      companionHubTry(() => e.controller.cancelUserTask())
      companionHubTry(() => e.controller.getBaritone().getPathingBehavior().forceCancel())
      companionHubTry(() => e.controller.getBaritone().getInputOverrideHandler().clearAllKeys())
      companionHubTry(() => companionHubResetStroll(e, 100))
    }
    companionHubStopped[k] = { at:Number(r.at), e:e }
  })
}
function companionHubOp(server, op) {
  let kind = String(op.op || '')
  if (!op.cleanup && (companionHubWorkHeld(op.name) || companionHubWorkHeld(op.from) || companionHubWorkHeld(op.who))) return
  if (kind == 'tpPos') {
    // v0.37: a long goto that got stuck (11-28 21:24-22:00 Alex's "goto 1290 65 52" stood 30 min at a coast) is
    // finished by a jump to the place, in the companion's own dimension, onto free ground at or above the given height
    let e = companionHubByName(server, op.name)
    let ok = false, y = Math.floor(Number(op.y))
    // v0.45: never in another dimension than the one the place is in (12-04 16:56 Noor had walked into a nether portal;
    // "goto 1867 63 1161" was then done in the nether, 1900 blocks out, and the body was lost)
    if (e && op.dim && companionHubDim(e) != String(op.dim)) {
      companionHubEvent({ kind: 'tpPos', name: String(op.name), ok: false, reason: 'other dimension', dim: companionHubDim(e), x: Math.floor(Number(op.x)), y: y, z: Math.floor(Number(op.z)), why: String(op.why || '') })
      return
    }
    if (e && !isNaN(Number(op.x)) && !isNaN(Number(op.z))) {
      let x = Math.floor(Number(op.x)), z = Math.floor(Number(op.z)), id = companionHubUuid(e)
      if (isNaN(y)) y = 70
      // Check a standable destination before moving. Prefer the requested floor over a rooftop.
      let level = e.level, spot = null
      for (let h = 0; h <= (op.exactY ? 4 : 40) && !spot; h++) {
        let sy = y + (op.exactY ? [0,1,-1,2,-2][h] : h)
        if (companionHubStandable(level,x,sy,z) && !companionHubLavaNear(level,x,sy,z) && !companionHubHotSpot(level,x,sy,z)) spot = [x+0.5,sy,z+0.5]
        if (!spot && h == 1) spot = companionHubDryLand(level,x,y,z,2,op.exactY)
      }
      if (spot && id) {
        y = spot[1]
        companionHubGetOut(e)
        let cmd = 'execute in ' + companionHubDim(e) + ' run tp ' + id + ' ' + spot.join(' ')
        ok = companionHubTry(() => {
          let result = server.runCommandSilent(cmd)
          return Number(result) > 0 || (Math.abs(e.x-spot[0]) < 1 && Math.abs(e.y-y) < 1 && Math.abs(e.z-spot[2]) < 1)
        }) === true
      }
    }
    if (ok) companionHubResetStroll(e, 100)
    companionHubEvent({ kind: 'tpPos', name: String(op.name), ok: ok, x: Math.floor(ok ? e.x : Number(op.x)), y: y, z: Math.floor(ok ? e.z : Number(op.z)), why: String(op.why || '') })
    return
  }
  if (kind == 'tp') {
    let who = companionHubWho(server, op.who), to = companionHubWho(server, op.to)
    // v0.36.2: to the player in another dimension = Player2NPC's summon (see companionHubTp)
    let cross = Boolean(who && to) && companionHubDim(who) != companionHubDim(to) && companionHubTry(() => Boolean(who.player)) !== true
    let cave = cross && companionHubDim(to) == companionHubCavern, caveName = String(op.who).toLowerCase()
    if (cave && String(op.by || '') == 'player') companionHubCaveCrew[caveName] = Date.now()   // the player's own call
    let caveFull = cave && !companionHubCaveRoom(caveName)
    let ok = Boolean(who && to && companionHubTp(server, who, to, String(op.by || '') == 'player'))
    let how = cross ? 'summon' : 'tp', reason = caveFull ? 'only ' + Number(companionHubCfg.caveMax) + ' companions go to the Skull Cavern together' : cross && !ok ? (companionHubTry(() => Boolean(to.player)) ? 'the summon did not work' : 'cannot move a companion to another dimension except to the player') : ''
    let stayOnArrival=()=>{
      let check=companionHubSummonCheck.find(c=>c.n==String(op.who).toLowerCase())
      if (check && op.stay===true) check.stay=true
    }
    if (cross) {
      if (ok) stayOnArrival()
      companionHubEvent({ kind: 'tp', who: String(op.who), to: String(op.to), ok: ok, by: String(op.by || ''), how: how, reason: reason })
      return
    }
    // v0.23: /tp cannot reach a companion outside the loaded area; to the player it can still be summoned
    if (to && companionHubTry(() => Boolean(to.player)) && (!who || companionHubDist(who, to) > 160) && !companionHubTry(() => Boolean(who && who.player))) {
      ok = companionHubSummon(server, op.who, String(op.by || '') == 'player' ? 'player' : 'tp')
      how = 'summon'
      if (!ok) reason = 'too far away to reach (not loaded) and the summon did not work'
    } else if (!ok) reason = !who ? 'not found (too far away, not loaded)' : !to ? 'target not found' : 'teleport failed'
    if (how == 'summon' && ok) { stayOnArrival(); who = companionHubByName(server, op.who) }
    companionHubEvent({ kind: 'tp', who: String(op.who), to: String(op.to), ok: ok, by: String(op.by || ''), how: how, reason: reason })
    if (ok && how == 'tp') companionHubTell(server, '§7[허브] ' + companionHubLabel(who) + ' → ' + companionHubLabel(to) + ' 순간이동§r')
    // v0.17: a companion called to the player drops the job it was walking to (it kept walking off after the teleport)
    // and follows instead. Run straight through the command executor, so the mod asks the model nothing.
    if (ok && op.follow && !companionHubTry(() => Boolean(who.player)) && !companionHubBuildBusy(companionHubName(who))) {
      let ex = companionHubTry(() => who.controller.getCommandExecutor())
      companionHubTry(() => who.controller.cancelUserTask())
      if (ex) companionHubTry(() => { ex.execute(String(ex.getCommandPrefix()) + 'follow ' + String(op.follow), () => {}, () => {}); return true })
    } else if (ok && op.stay === true && !companionHubTry(() => Boolean(who.player)) && !companionHubBuildBusy(companionHubName(who))) {
      // v0.61.5: called over without following - the old job is dropped, it stays where it was put
      companionHubTry(() => who.controller.cancelUserTask())
    }
  } else if (kind == 'follow') {
    // v0.32: the hub calls a companion back (it wandered too far on a job it picked itself): follow, no model call
    let e = companionHubByName(server, op.name)
    let ok = Boolean(e) && !companionHubBuildBusy(String(op.name)) && companionHubTry(() => { e.controller.cancelUserTask(); return true }) === true && companionHubFollowAgain(e, String(op.to || ''))
    companionHubEvent({ kind: 'follow', name: String(op.name), to: String(op.to || ''), ok: Boolean(ok), why: String(op.why || '') })
  } else if (kind == 'chestScan') {
    companionHubTry(() => companionHubBaseScan(server))
  } else if (kind == 'makeWood') {
    companionHubMakeWood(server,op)
  } else if (kind == 'makeItem') {
    companionHubTry(() => companionHubMakeItem(server, op))
  } else if (kind == 'makeChest') {
    companionHubTry(() => companionHubCraftChests(server, op))
  } else if (kind == 'makeBed') {
    companionHubTry(() => companionHubCraftBeds(server, op))
  } else if (kind == 'borrow') {
    companionHubXpQuiet[String(op.name || '').toLowerCase()] = Date.now() + 6000
    companionHubTry(() => companionHubBorrow(server, op))
  } else if (kind == 'peerAct') {
    let ok = companionHubTry(() => companionHubPeerAct(server, op)) === true
    companionHubEvent({ kind:'peerAct', op:Number(op.id), from:String(op.from), to:String(op.to), ok:ok })
  } else if (kind == 'give') {
    let items = (op.items || []).map(it => [String(it[0]), Number(it[1]) || 1])
    companionHubGives.push({ op: Number(op.id), from: String(op.from), to: String(op.to), items: items, until: Date.now() + 120000, tag: String(op.tag || '') })
  } else if (kind == 'toss') {
    companionHubTosses.push({ op: Number(op.id), name: String(op.name), items: (op.items || []).map(it => [String(it[0]), Number(it[1]) || 0]), force: op.force === true, loose: Date.now() + 10000 })
  } else if (kind == 'fetch') {
    if (!companionHubFetch(server, { name: String(op.name), owner: String(op.owner || ''), back: String(op.back || ''), x: Math.floor(op.x), y: Math.floor(op.y), z: Math.floor(op.z), dim: String(op.dim || '') })) companionHubEvent({ kind: 'fetch', name: String(op.name), got: {}, ok: false, reason: 'could not start' })
  } else if (kind == 'furnace') {
    companionHubXpQuiet[String(op.name || '').toLowerCase()] = Date.now() + 6000
    let e = companionHubByName(server, op.name)
    let r = e ? (companionHubTry(() => companionHubFurnace(e, String(op.item || ''))) || { ok: false, reason: 'error' }) : { ok: false, reason: 'not found' }
    r.kind = 'furnace'; r.op = Number(op.id); r.name = String(op.name); r.item = String(op.item || '')
    companionHubEvent(r)
  } else if (kind == 'catalog') {
    let n = 0
    try { n = companionHubCatalog(server) } catch (err) { console.log('Companion Hub catalog failed: ' + err) }
    if (companionHubCatJob) companionHubCatJob.op = Number(op.id)   // v0.57.1: told when the recipes are written
    else companionHubEvent({ kind: 'catalog', op: Number(op.id), ok: n > 0, items: n })
  } else if (kind == 'eat') {
    let e = companionHubByName(server, op.name)
    if (e) companionHubEat(server, e, 'asked'); else companionHubEvent({ kind: 'eat', name: String(op.name), ok: false, reason: 'not found' })
  } else if (kind == 'info') {
    let e = companionHubByName(server, op.name)
    if (e) companionHubSay(e, op.text)
  } else if (kind == 'warehouse') {
    companionHubWarehouseScan(server,op)
  } else if (kind == 'sort') {
    companionHubTry(() => companionHubSortStart(server, op))
  } else if (kind == 'placeChest') {
    // v0.36.4: a companion puts down a chest of its own (from its pockets) right next to where it stands
    companionHubTry(() => companionHubPlaceChest(server, op))
  } else if (kind == 'grab') {
    // v0.36.3: what this companion picks up while it follows (the AI's follow_grab)
    // v0.41.1: the lists are read one by one (11-29 23:07 / 23:25 ".map(String)" on the list from the file failed:
    // "Cannot convert String to java.util.function.Function", so follow_grab never started)
    companionHubGrabs[String(op.name || '').toLowerCase()] = { to: String(op.to || ''), blocks: companionHubStrs(op.blocks), mobs: companionHubStrs(op.mobs), label: String(op.label || ''), at: Date.now() }
  } else if (kind == 'unstick') {
    companionHubWake(server,op)
  } else if (kind == 'dryNow') {
    // v0.42: the game log says PlayerEngine started its unstuck routine for this companion: if it is in water, take
    // it out before the mod's water escape searches for a shore (that search froze the server, see the water tick)
    let e = companionHubByName(server, op.name)
    if (e && companionHubCfg.underwaterSave !== false) {
      let level = e.level, fx = Math.floor(e.x), fy = Math.floor(e.y + 0.2), fz = Math.floor(e.z)
      let wet = companionHubWetAt(level, fx, fy, fz) || companionHubWetAt(level, fx, fy + 1, fz)
      let boat = companionHubTry(() => Boolean(e.isPassenger())) === true
      if (wet && !boat) {
        let top = companionHubSurface(level, fx, fy, fz), sy = top ? Math.round(top[1] + 0.8) : fy
        let dry = companionHubDryLand(level, fx, sy, fz, 12) || (sy != fy ? companionHubDryLand(level, fx, fy, fz, 12) : null), onLand = Boolean(dry)
        if (!dry) dry = companionHubSurface(level, fx, fy, fz)
        if (dry) {
          companionHubTry(() => e.setPosition(dry[0], dry[1], dry[2]))
          companionHubTry(() => e.setAirSupply(companionHubTry(() => Number(e.getMaxAirSupply())) || 300))
          companionHubEvent({ kind: 'dryOut', name: companionHubName(e), from: [fx, fy, fz], to: dry, why: 'unstuck', dry: onLand, pause: false })
        }
      }
    }
  } else if (kind == 'grabStop') {
    delete companionHubGrabs[String(op.name || '').toLowerCase()]
  } else if (kind == 'tell') {
    // v0.36: a hub line in the player's chat (e.g. "no model answered")
    companionHubTell(server, String(op.text || '').slice(0, 300))
  } else if (kind == 'build') {
    companionHubBuildStart(server, op)
  } else if (kind == 'yard') {
    companionHubYard(server,op)
  } else if (kind == 'furnish') {
    companionHubRoom(server, op)
  } else if (kind == 'setOut') {
    companionHubSetOut(server, op)
  } else if (kind == 'houseSign') {
    companionHubSignStart(server, op)
  } else if (kind == 'signFix') {
    companionHubSignFix(server, op)
  } else if (kind == 'signText') {
    // v0.61.7: the text of a sign the mod puts up (its own place_sign leaves it blank) - written once the sign stands
    companionHubSignTexts = companionHubSignTexts.filter(j => !(j.x == Number(op.x) && j.y == Number(op.y) && j.z == Number(op.z)))
    companionHubSignTexts.push({ x: Number(op.x), y: Number(op.y), z: Number(op.z), lines: companionHubStrs(op.lines).slice(0, 4), dim: String(op.dim || 'minecraft:overworld'), name: String(op.name || ''), until: Date.now() + 120000 })
  } else if (kind == 'store' || kind == 'take') {
    let items = companionHubArr(op.items).map(it => [String(it[0]).toLowerCase().replace('minecraft:', ''), Number(it[1]) || 0])
    if (kind == 'take' && !items.length) { companionHubEvent({ kind: 'take', name: String(op.name), ok: false, items: {}, want: [], reason: 'nothing named', op: Number(op.id) }); return }
    let at = op.x !== undefined && op.x !== null && op.z !== undefined && op.z !== null ? [Math.floor(Number(op.x)), Math.floor(Number(op.y)), Math.floor(Number(op.z))] : null
    let name = String(op.name)
    companionHubStores = companionHubStores.filter(j => j.name.toLowerCase() != name.toLowerCase())
    // v0.37: a chest by the player can be far from the companion: more time to walk there
    companionHubStores.push({ id: Number(op.id), mode: kind, name: name, items: items, at: at, until: Date.now() + (op.nearPlayer ? 180000 : 90000), walking: false, why: String(op.why || ''), nearPlayer: Boolean(op.nearPlayer), pack: Boolean(op.pack), keepIds: companionHubStrs(op.keepIds).map(x => x.toLowerCase().replace('minecraft:', '')) })
    if (!at && !op.nearPlayer && op.hints) {
      let j=companionHubStores[companionHubStores.length-1]
      j.hints=companionHubArr(op.hints).slice(0,8)
      j.hintDim=String(op.hintDim)
    }
  } else if (kind == 'come') {
    companionHubComeStart(server, op)
  } else if (kind == 'home') {
    companionHubTry(() => companionHubHome(server, op))
  } else if (kind == 'gatherWait') {
    // v0.38: the next step of a fetch for a paused block job - keep the job waiting
    companionHubBlockJobs.forEach(j => { if (j.name.toLowerCase() == String(op.name).toLowerCase()) { j.gatherUntil = Date.now() + 240000; j.gatherItem = String(op.item || ''); j.gatherWant = Number(op.want) || 32; j.gatherFrom = Date.now() } })
  } else if (kind == 'cmd') {
    // v0.37.2: a mod command without a model call (the hub's own fix, e.g. "mine dirt 48" when a fill ran out). With
    // op.forBlocks the companion's paused block job waits until it carries op.want of op.item (or 4 minutes).
    let e = companionHubByName(server, op.name)
    let ex = e ? companionHubTry(() => e.controller.getCommandExecutor()) : null
    let line = String(op.line || ''), name = String(op.name), started = Number(op.started) || 0
    let done = false
    let finish = (ok, reason) => {
      if (done) return
      done = true
      companionHubEvent({ kind: 'commandDone', op: Number(op.id), name: name, line: line, ok: ok, reason: String(reason || ''), started: started })
    }
    let ok = Boolean(ex) && companionHubTry(() => { ex.execute(String(ex.getCommandPrefix()) + line, () => finish(true, ''), reason => finish(false, reason)); return true }) === true
    if (ok && op.forBlocks) companionHubBlockJobs.forEach(j => { if (j.name.toLowerCase() == String(op.name).toLowerCase()) { j.gatherUntil = Date.now() + 240000; j.gatherItem = String(op.item || ''); j.gatherWant = Number(op.want) || 32; j.gatherFrom = Date.now() } })
    companionHubEvent({ kind: 'cmd', op: Number(op.id), name: String(op.name), line: String(op.line || ''), ok: ok })
    if (!ok) finish(false, 'command was not accepted')
  } else if (kind == 'blocks') {
    companionHubTry(() => companionHubBlocksStart(server, op))
  } else if (kind == 'blocksStop') {
    let n = String(op.name || '').toLowerCase()
    companionHubBlockJobs = companionHubBlockJobs.filter(j => (n != 'all' && j.name.toLowerCase() != n) || companionHubBlocksEnd(server, j, 'stopped', 'stopped'))
  } else if (kind == 'title') {   // v0.135.0: big text on the screen
    companionHubMatchTitle(server, null, String(op.title || ''), String(op.sub || ''))
  } else if (kind == 'mark') {
    companionHubTry(() => companionHubMark(server, op))
  } else if (kind == 'showBox') {
    companionHubTry(() => companionHubShowBox(server, op))
  } else if (kind == 'ping') {
    companionHubTry(() => companionHubPing(server, op))
  } else if (kind == 'explore') {
    companionHubTry(() => companionHubExploreStart(server, op))
  } else if (kind == 'exploreStop') {
    companionHubExploreStop(server, op.name, Boolean(op.stay), op.group, op.previous, op.replaced)
  } else if (kind == 'enchant') {
    companionHubEnchantStart(server, op)
  } else if (kind == 'trade') {
    companionHubTradeStart(server, op)
  } else if (kind == 'tradeStop') {
    let n = String(op.name || '').toLowerCase()
    companionHubTradeJobs = companionHubTradeJobs.filter(j => j.name.toLowerCase() != n || companionHubTradeEnd(server, j, j.done > 0, 'stopped'))
  } else if (kind == 'modAuth') {
    companionHubModAuth(server)
  } else if (kind == 'xpGive') {
    companionHubXpGive(server, op)
  } else if (kind == 'machine') {
    companionHubMachineStart(server, op)
  } else if (kind == 'machineStop') {
    let n = String(op.name || '').toLowerCase()
    companionHubMachineJobs = companionHubMachineJobs.filter(j => j.name.toLowerCase() != n || companionHubMachineEnd(server, j, false, 'stopped', {}, {}))
  } else if (kind == 'flatten') {
    companionHubFlatStart(server, op)
  } else if (kind == 'mineReport') {
    if (!companionHubStairs.length) companionHubTell(server,'§7[허브] 진행 중인 공동 채굴이 없어요.§r')
    companionHubStairs.forEach(j => { if (!op.names || op.names.indexOf(j.name) >= 0) companionHubMineReport(server,j,'진행 중','') })
  } else if (kind == 'stairs') {
    companionHubStairsStart(server, op)
  } else if (kind == 'caveResume') {
    companionHubStrs(op.names||[]).forEach(name=>{ delete companionHubCavePaused[name.toLowerCase()] })
  } else if (kind == 'stairsStop') {
    let n = String(op.name || '').toLowerCase()
    if (companionHubDim(companionHubOwner(server))==companionHubCavern) {
      if (n=='all') (companionHubCfg.caveParty||companionHubCfg.following||[]).forEach(k=>{ companionHubCavePaused[k]=true })
      else companionHubCavePaused[n]=true
    }
    companionHubStairs = companionHubStairs.filter(j => (n != 'all' && j.name.toLowerCase() != n) || companionHubStairsEnd(server, j, 'stopped', 'stopped'))
  } else if (kind == 'bucket') {
    companionHubBucketStart(server, op)
  } else if (kind == 'fish') {
    companionHubFishStart(server, op)
  } else if (kind == 'farm') {
    companionHubTry(() => companionHubFarmStart(server, op))
  } else if (kind == 'farmStop') {
    companionHubTry(() => companionHubFarmStop(server, op.name))
  } else if (kind == 'unpack' || kind == 'pack') {
    companionHubTry(() => companionHubPackOp(server, op))
  } else if (kind == 'bank') {
    companionHubTry(() => companionHubBankStart(server, op))
  } else if (kind == 'chop') {
    companionHubTry(() => companionHubChopStart(server, op))
  } else if (kind == 'chopStop') {
    companionHubChops.filter(j => j.name.toLowerCase() == String(op.name).toLowerCase()).forEach(j => companionHubChopEnd(server, j, 'stopped'))
    companionHubChops = companionHubChops.filter(j => j.name.toLowerCase() != String(op.name).toLowerCase())
  } else if (kind == 'match') {
    companionHubMatchOp(server, op)
  } else if (kind == 'typing') {
    companionHubTyping(server, op)
    if (companionHubTypingNow[String(op.name || '').toLowerCase()]) companionHubTypingNow[String(op.name || '').toLowerCase()].op = true
  } else if (kind == 'smeltGo') {
    companionHubSmeltStart(server, op)
  } else if (kind == 'smeltCollect') {
    companionHubSmeltCollect(server, op)
  } else if (kind == 'fishStop') {
    let n = String(op.name || '').toLowerCase()
    companionHubFishers = companionHubFishers.filter(j => j.name.toLowerCase() != n || companionHubFishEnd(server, j, 'stopped'))
  } else if (kind == 'flattenStop') {
    let n = String(op.name || '').toLowerCase()
    companionHubFlats = companionHubFlats.filter(j => j.name.toLowerCase() != n || companionHubFlatEnd(server, j, 'stopped', 'stopped'))
  } else if (kind == 'arrive') {
    companionHubArrive(server, op)   // v0.94.0
  } else if (kind == 'bed') {
    // v0.107: going to bed = Player2NPC's own dismiss: it keeps everything the companion carries until it comes back
    let bp = companionHubOwner(server), bn = String(op.name || '').toLowerCase(), bc = companionHubChars[bn]
    let bok = bp && bc && companionHubCompMgr && companionHubTry(() => { companionHubCompMgr.get(bp).dismissCompanion(bc); return true }) === true
    if (bok) companionHubTell(server, '§e' + String(op.name) + ' 님이 자러 갔어요§r')
    companionHubEvent({ kind: 'bed', name: String(op.name || ''), ok: bok === true })
  } else if (kind == 'summon') {
    companionHubSummon(server, op.name, String(op.why || 'asked'))
  } else if (kind == 'unbuild') {
    companionHubUnbuild(server, op)
  } else if (kind == 'rebuild') {   // v0.175.0
    op.until = Date.now() + 20000
    companionHubRebuilds.push(op)
  } else if (kind == 'buildStop') {
    let n = String(op.name || '').toLowerCase()
    companionHubBuilds = companionHubBuilds.filter(j => j.name.toLowerCase() != n || companionHubBuildEnd(server, j, 'stopped', 'stopped'))
  }
}
companionHubOnTick('hands tick', event => {
  companionHubHandsTick++
  if (companionHubHandsTick % 10 != 5) return
  let server = event.server
  let data = null
  try { data = JsonIO.read('kubejs/${IN_NAME}') } catch (e) { data = null }
  let ops = data && data.ops ? data.ops : []
  let first = companionHubOpLast < 0
  if (first) companionHubOpLast = 0
  let processed = 0
  ops.forEach(op => {
    let id = Number(op.id)
    if (processed >= 8 || id <= companionHubOpLast) return
    companionHubOpLast = id
    if (id <= companionHubRelayLoadedAt || Date.now() - id > 60000) return
    processed++
    companionHubOpReadAt = Date.now()
    companionHubDispatch = id
    try { companionHubOp(server, op) } catch (err) {
      companionHubEvent({ kind: 'dispatchFailed', op: id, name: String(op.name || ''), reason: String(err) })
    } finally { companionHubDispatch = 0 }
  })
  companionHubStageDone(server)
})
// v0.47.1 (12-05 17:12 "Error in 'ServerEvents.tick': null" again - a Rhino NPE that no try/catch stops, reading a
// Java list element that is null): every part of the hands tick runs in its own tick handler, so such an error only
// loses that one part for that run (before: everything after it - the base guard, water, chests …), and the part that
// died is named in the KubeJS log (once a minute).
let companionHubStageNow = '', companionHubStageDied = {}
function companionHubStageDone(server) {
  if (companionHubStageNow) {
    let n = companionHubStageNow
    let rec = companionHubStageDied[n] || (companionHubStageDied[n] = { c: 0, at: 0 })
    rec.c++
    if (Date.now() - rec.at > 60000) { rec.at = Date.now(); console.log('Companion Hub: hands part "' + n + '" died without an error it could catch (x' + rec.c + ')'); companionHubEvent({ kind: 'stageDied', stage: n, count: rec.c }); rec.c = 0 }
    companionHubStageNow = ''
  }
}
function companionHubStage(name, every, at, fn) {
  // Only optional job handlers can sleep. Keep the inbox, heartbeat and safety checks alive.
  let canRest = /^(give|fetch|build|rebuild|chest|machine|enchant|trade|blocks|sort|fishing|chop|bank|farm|bucket|smelting|along|explore|flatten)$/.test(name)
  let errors = 0, retryAt = 0
  companionHubOnTick('hands ' + name, event => {
    companionHubStageDone(event.server)
    if (retryAt && Date.now() < retryAt) return
    companionHubStageNow = name
    try { fn(event.server); errors = 0; retryAt = 0 } catch (err) {
      console.log('Companion Hub ' + name + ' failed: ' + err)
      if (canRest && ++errors >= 3) {
        let seconds = retryAt ? 120 : 30
        retryAt = Date.now() + seconds * 1000
        companionHubTry(() => companionHubEvent({ kind:'stageRest', stage:name, seconds:seconds }))
      }
    }
    companionHubStageNow = ''
  }, every, at)
}
companionHubStage('give', 10, 5, server => companionHubGiveTick(server))
companionHubStage('fetch', 10, 5, server => companionHubFetchTick(server))
companionHubStage('thrown', 5, 2, server => companionHubThrownTick(server))
companionHubStage('toss', 10, 7, server => companionHubTossTick(server))
companionHubStage('junk', 5, 3, server => companionHubJunkTick(server))
companionHubStage('build', 10, 5, server => companionHubBuildTick(server))
companionHubStage('rebuild', 20, 7, server => companionHubRebuildTick(server))
companionHubStage('house sign', 10, 5, server => companionHubSignTick(server))
companionHubStage('chest', 10, 5, server => companionHubStoreTick(server))
companionHubStage('machine', 10, 5, server => companionHubMachineTick(server))
companionHubStage('enchant', 10, 5, server => companionHubEnchantTick(server))
companionHubStage('trade', 10, 5, server => companionHubTradeTick(server))
companionHubStage('blocks', 10, 5, server => companionHubBlocksTick(server))
companionHubStage('home', 10, 5, server => companionHubHomeTick(server))
companionHubStage('player break check', 10, 5, server => companionHubBreakCheck(server))
companionHubStage('base guard', 10, 5, server => companionHubBaseGuardTick(server))
companionHubStage('dimension follow', 10, 5, server => companionHubDimTick(server))
companionHubStage('spots', 10, 5, server => companionHubSpotsTick(server))
companionHubOnTick('contact hazard', event => { if (companionHubTicks % 5 == 2) companionHubEscapeTick(event.server) })
companionHubStage('water', 10, 5, server => companionHubWaterTick(server))
companionHubStage('unwall', 10, 5, server => companionHubWallTick(server))
companionHubStage('seat', 40, 35, server => companionHubSeatTick(server))
companionHubStage('come', 10, 5, server => companionHubComeTick(server))
companionHubStage('care', 40, 25, server => companionHubCareTick(server))
companionHubStage('sort', 10, 5, server => companionHubSortTick(server))
companionHubStage('fishing', 10, 5, server => companionHubFishTick(server))
companionHubStage('chop', 10, 5, server => companionHubChopTick(server))
companionHubStage('typing', 10, 5, server => companionHubTypingTick(server))
companionHubStage('bank', 10, 5, server => companionHubBankTick(server))
companionHubStage('farm', 10, 5, server => companionHubFarmTick(server))
companionHubStage('survey', 2, 0, server => companionHubSunSurvey(server))
companionHubStage('mine return', 40, 25, server => companionHubSunReturn(server))
companionHubStage('learn', 40, 25, server => { if (companionHubCfg.botSkills !== false) companionHubCompanions(server).forEach(e => companionHubTry(() => companionHubLearn(server, e))) })
companionHubStage('bucket', 10, 5, server => companionHubBucketTick(server))
companionHubStage('smelting', 10, 5, server => companionHubSmeltTick(server))
companionHubStage('along', 20, 15, server => companionHubAlongTick(server))
companionHubStage('explore', 40, 15, server => companionHubExploreTick(server))
companionHubStage('xp', 40, 5, server => companionHubXpTick(server))
companionHubStage('resources', 60, 34, server => companionHubResTick(server))
// Retain a 40-tick protection cycle without scanning every companion on the same tick.
companionHubOnTick('building guard', event=>{
  let part=companionHubHandsTick%40-11
  if (part>=0 && part<=4) companionHubBuiltGuardTick(event.server,part)
})
companionHubOnTick('village ground scan',event=>{
  let part=companionHubHandsTick%40-26
  if (part>=0 && part<5) companionHubGroundScan(event.server,part)
})
companionHubStage('village ground guard', 40, 39, server => companionHubGroundTick(server))
companionHubStage('scaffold', 10, 5, server => companionHubScafTick(server))
companionHubStage('flatten', 10, 5, server => companionHubFlatTick(server))
companionHubStage('protect', 10, 5, server => companionHubProtectTick(server))
companionHubOnTick('mining', event => {
  if (companionHubTicks%10==3 && (companionHubCaveSample || companionHubCaveScan || Object.keys(companionHubCavePaused).length))
    companionHubCaveJoin(event.server)
  if (companionHubStairs.length) companionHubStairsTick(event.server)
})
companionHubStage('guard', 10, 5, server => companionHubGuardTick(server))
companionHubStage('bar', 40, 5, server => companionHubBarTick(server))
companionHubStage('fences', 20, 5, server => companionHubFenceTick(server))
companionHubStage('death fetch', 10, 5, server => {
  // v0.47.2: the player's death: the nearest companion fetches the things - only when something really dropped
  companionHubDeathChecks = companionHubDeathChecks.filter(c => {
    if (Date.now() - c.at < 1500) return true
    let d = c.d
    if (c.before<0 || companionHubDropsIn(c.lv,c.box)<=c.before || companionHubInventoryKept(server,c.lv)) { companionHubEvent({ kind: 'deathKept', who: c.who, player: true }); return false }
    let best = null, bestScore = 1e9
    companionHubCompanions(server).forEach(m => {
      if (companionHubDim(m) != d.dim) return
      let dist = Math.sqrt((m.x - d.x) * (m.x - d.x) + (m.y - d.y) * (m.y - d.y) + (m.z - d.z) * (m.z - d.z))
      if (dist > 160) return
      let score = dist + (companionHubBusy(m) ? 48 : 0)
      if (score < bestScore) { bestScore = score; best = m }
    })
    if (best) companionHubFetch(server, { name: companionHubName(best), owner: c.who, back: c.who, x: d.x, y: d.y, z: d.z, dim: d.dim })
    return false
  })
  // A companion that died fetches its own things once it is back (within 5 minutes) - when it dropped any.
  Object.keys(companionHubDeaths).forEach(n => {
    let rec = companionHubDeaths[n]
    if (Date.now() - rec.at > 300000) { delete companionHubDeaths[n]; return }
    if (rec.kept === undefined && Date.now() - rec.at >= 1500) {
      rec.kept = rec.before<0 || companionHubDropsIn(rec.lv,rec.box)<=rec.before || companionHubInventoryKept(server,rec.lv)
      if (rec.kept) { delete companionHubDeaths[n]; companionHubEvent({ kind: 'deathKept', who: rec.d.who, player: false }); return }
    }
    if (Date.now() - rec.at < 3000) return
    let e = companionHubByName(server, n)
    if (!e) return
    delete companionHubDeaths[n]
    companionHubFetch(server, { name: companionHubName(e), owner: companionHubName(e), back: '', x: rec.d.x, y: rec.d.y, z: rec.d.z, dim: rec.d.dim })
  })
})
companionHubStage('equip', 40, 5, server => { if (companionHubCfg.autoEquip !== false) companionHubCompanions(server).forEach(e => companionHubTry(() => companionHubEquip(server, e))) })
companionHubStage('health', 20, 5, server => companionHubRegenTick(server))
companionHubStage('skin', 100, 15, server => companionHubSkinTick(server))
// v0.26: every item (its id and the name the game shows, in the game's language) and the recipes, for the hub's
// item-name matching and crafting prep. Reuse a recent valid catalog on rejoin. An explicit request always refreshes.
let companionHubCatalogTick = 0
let companionHubCatalogDone = false
function companionHubStackName(st) {
  let n = companionHubTry(() => String(st.getHoverName().getString()))
  if (!n) n = companionHubTry(() => String(st.hoverName.string))
  if (!n) n = companionHubTry(() => String(Text.translate(String(st.getDescriptionId())).getString()))
  return n && n != 'null' && n != 'undefined' ? n : ''
}
function companionHubIngIds(ing) {
  let out = []
  let st = companionHubTry(() => ing.getItems())
  if (st && st.length) { for (let i = 0; i < st.length && out.length < 8; i++) { let id = companionHubTry(() => String(st[i].id)); if (id && out.indexOf(id) < 0 && id != 'minecraft:air') out.push(id) } }
  if (!out.length) {
    let ids = companionHubTry(() => ing.getItemIds())
    let it = ids ? companionHubTry(() => ids.iterator()) : null
    while (it && it.hasNext() && out.length < 8) { let id = String(it.next()); if (out.indexOf(id) < 0) out.push(id) }
  }
  return out
}
// v0.29: Java's own immutable lists (List.of -> ImmutableCollections$ListN) cannot be read from Rhino ("cannot access a
// member of class java.util.ImmutableCollections$ListN", 2026-11-26): copy such a collection into an ArrayList first.
let companionHubArrayListCls = null
function companionHubJList(x) {
  if (x === null || x === undefined) return null
  try { x.size(); return x } catch (err) {}
  try {
    if (!companionHubArrayListCls) companionHubArrayListCls = Java.loadClass('java.util.ArrayList')
    return new companionHubArrayListCls(x)
  } catch (err) { return null }
}
// v0.48.0: [[templates], [bases]] of a smithing upgrade (by the recipe's own tests), or null
function companionHubSmithIns(r, outId, items) {
  if (!companionHubSmithCands || companionHubSmithCands.n != items.length) {
    let tpl = [], groups = {}
    items.forEach(it => {
      let id = String(it[0]), k = '$'+id.split(':').pop().split('_').pop()
      if (k=='$pick') k='$pickaxe'
      if (!groups[k]) groups[k]=[]
      groups[k].push(id)
      if (/template|tribute|^numismatics:(cog|spur|bevel|sprocket|crown|sun)$|token|upgrade_kit/.test(id)) tpl.push(id)
    })
    companionHubSmithCands = { n: items.length, tpl: tpl, groups: groups }
  }
  let path = outId.split(':').pop()
  let kind = path.split('_').pop()
  let test = (fn, id) => companionHubTry(() => Boolean(fn(Item.of(id)))) === true
  let tpl = [], base = []
  companionHubSmithCands.tpl.forEach(id => { if (tpl.length < 4 && test(st => r.isTemplateIngredient(st), id)) tpl.push(id) })
  let candidates = companionHubSmithCands.groups['$'+(kind=='pick'?'pickaxe':kind)] || []
  candidates.forEach(id => {
    if (base.length >= 4 || id == outId) return
    if (test(st => r.isBaseIngredient(st), id)) base.push(id)
  })
  if (!base.length) return null
  return [[tpl.join('|') || 'minecraft:air', 1], [base.join('|'), 1]]
}
let companionHubSmithCands = null
function companionHubCatalog(server) {
  if (companionHubCatJob) return companionHubCatJob.items.length
  companionHubCatalogDone = true
  companionHubSmithCands = null
  let list = companionHubJList(companionHubTry(() => Item.getList()))
  companionHubCatJob = {
    items:[], recipes:[], typeOf:{}, anyType:false, skipped:0, n:0,
    prep:{list:list, size:companionHubTry(()=>Number(list.size())) || 0, i:0, seen:{}, source:0},
    rm:companionHubTry(()=>server.getRecipeManager()), ra:companionHubTry(()=>server.registryAccess())
  }
  return 0
}
// Bound the expensive initial name lookups and recipe type index as well as the recipe extraction.
// Drop each Java list when finished. The broken ExtrudingRecipe.getType must never be called.
function companionHubCatalogPrepare(j) {
  let p=j.prep, until=Date.now()+5
  for (let step=0;step<250;step++) {
    if (step && step%8==0 && Date.now()>=until) return
    if (p.source<3) {
      let st=null, id=''
      if (!p.source && p.i<p.size) {
        st=companionHubTry(()=>p.list.get(p.i++))
        id=st && companionHubTry(()=>String(st.id))
      } else if (p.ids && p.ids.hasNext()) id=String(p.ids.next())
      else {
        p.list=null; p.ids=null
        p.source=j.items.length>=50 ? 3 : p.source+1
        if (p.source==1) p.ids=companionHubTry(()=>companionHubJList(Ingredient.all.getItemIds()).iterator())
        if (p.source==2) p.ids=companionHubTry(()=>Java.loadClass('net.minecraft.core.registries.BuiltInRegistries').ITEM.keySet().iterator())
        if (p.source==3) {
          p.seen=null; p.size=0
          p.reg=companionHubTry(()=>Java.loadClass('net.minecraft.core.registries.BuiltInRegistries').RECIPE_TYPE)
          p.keys=companionHubTry(()=>p.reg.keySet().iterator())
        }
        continue
      }
      if (id && !p.seen[id] && id!='minecraft:air' && id!='null') {
        p.seen[id]=1
        companionHubTry(()=>j.items.push([id,companionHubStackName(st || Item.of(id))]))
      }
    } else if (p.i<p.size) {
      let r=companionHubTry(()=>p.list.get(p.i++))
      if (r) companionHubTry(()=>{ j.typeOf[String(r.getId())]=p.key; j.anyType=true })
    } else if (p.keys && p.keys.hasNext()) {
      let key=p.keys.next()
      p.key=String(key); p.i=0
      p.list=companionHubTry(()=>j.rm.getAllRecipesFor(p.reg.get(key)))
      p.size=companionHubTry(()=>Number(p.list.size())) || 0
    } else {
      j.it=companionHubTry(()=>j.rm.getRecipes().iterator())
      j.rm=null; j.prep=null
      return
    }
  }
}
let companionHubCatJob = null
let companionHubExtruding = null
function companionHubRecipeType(j,r,rid) {
  if (rid && j.typeOf[rid] !== undefined) return j.typeOf[rid]
  if (j.anyType || rid.startsWith('create_mechanical_extruder:extruding/')) return null
  // Custom recipes may have a different namespace. The Java AbstractMethodError bypasses Rhino's catch.
  if (companionHubExtruding === null) companionHubExtruding = companionHubTry(() => Java.loadClass('com.oierbravo.createmechanicalextruder.components.extruder.recipe.ExtrudingRecipe')) || false
  if (companionHubExtruding && r instanceof companionHubExtruding) return null
  return companionHubTry(() => String(r.getType()))
}
// Bound both the recipe count and elapsed time of a slice on the server thread.
function companionHubCatalogSlice() {
  let j = companionHubCatJob
  if (!j) return true
  if (j.prep) { companionHubCatalogPrepare(j); return false }
  let items = j.items, recipes = j.recipes, ra = j.ra, rit = j.it, end = j.n + 250, until = Date.now()+6
  while (rit && rit.hasNext() && recipes.length < 40000 && j.n < end) {
    if (j.n % 8 == 0 && Date.now() >= until) break
    j.n++
    let r = rit.next()
    let rid = String(companionHubTry(() => String(r.getId())) || '')
    let rtype = companionHubRecipeType(j,r,rid)
    if (rtype === null) { j.skipped++; continue }
    companionHubTry(() => {
      let out = companionHubTry(() => r.getResultItem(ra))
      if (!out || companionHubTry(() => out.isEmpty()) === true) return
      let outId = String(out.id)
      if (!outId || outId == 'minecraft:air') return
      let ins = {}, order = []
      // v0.48.0: smithing upgrades list no ingredients; the template and the base are found by asking the recipe about
      // likely items (templates / cogs / tributes; items of the same kind as the result) - a few thousand checks once
      if (/smithing/.test(rtype)) {
        let sm = companionHubSmithIns(r, outId, items)
        if (sm) recipes.push([outId, Number(out.count) || 1, rtype, sm])
        return
      }
      let list = companionHubJList(r.getIngredients())
      if (!list) return
      for (let i = 0; i < list.size(); i++) {
        let alts = companionHubIngIds(list.get(i))
        if (!alts.length) continue
        let key = alts.join('|')
        if (ins[key] === undefined) { ins[key] = 0; order.push(key) }
        ins[key]++
      }
      if (!order.length) return
      recipes.push([outId, Number(out.count) || 1, rtype, order.map(k => [k, ins[k]])])
    })
  }
  if (rit && rit.hasNext() && recipes.length < 40000) return false
  companionHubCatJob = null
  companionHubSmithCands = null
  j.typeOf = null
  JsonIO.write('kubejs/${ITEMS_NAME}', { v: 1, at: Date.now(), items: items, recipes: recipes })
  console.log('Companion Hub: wrote ' + items.length + ' items and ' + recipes.length + ' recipes for the hub' + (j.skipped ? ' (' + j.skipped + ' recipes without a known type skipped)' : ''))
  if (j.op) companionHubEvent({ kind: 'catalog', op: j.op, ok: items.length > 0, items: items.length })
  return true
}
companionHubOnTick('catalog tick', event => {
  companionHubCatalogTick++
  if (companionHubCatJob) {
    if (companionHubCatJob.op || companionHubDim(companionHubOwner(event.server)) != companionHubCavern) companionHubCatalogSlice()
    return
  }
  if (companionHubCatalogDone || companionHubCatalogTick < 300 || companionHubCatalogTick % 100 != 0) return
  if (companionHubDim(companionHubOwner(event.server)) == companionHubCavern) return
  companionHubCatalogDone = true
  let cfg = companionHubTry(() => JsonIO.read('kubejs/${CFG_NAME}'))
  if (cfg && (cfg.catalog === false || Number(cfg.catalogFreshUntil)>Date.now())) return
  try { companionHubCatalog(event.server) } catch (err) { console.log('Companion Hub catalog failed: ' + err) }
})
// v0.35.2: a companion that comes into the world standing in water is put on dry land first. PlayerEngine's
// "get out of water" path search reads blocks from a worker thread; right after joining (chunks still loading) that
// froze the whole server (11-28 16:43:54: "A single server tick has taken 40001 ms", PlayerEngine Worker waiting for
// a chunk in GetOutOfWaterTask$EscapeFromWaterGoal.isWater while the server thread waited for the worker) - the game
// had to be closed, the chat could not be sent.
EntityEvents.spawned(event => {
  try {
    let e = event.entity
    if (!e || String(e.type) != 'player2npc:aicompanion') return
    companionHubListTick = -1; companionHubNearAt = -99
    if (companionHubCfg.dryOut === false) return
    let level = e.level
    let x = Math.floor(e.x), y = Math.floor(e.y + 0.2), z = Math.floor(e.z)
    if (!companionHubWetAt(level, x, y, z) && !companionHubWetAt(level, x, y + 1, z)) return
    let spot = companionHubDryLand(level, x, y, z, 10)
    if (!spot) return
    e.setPosition(spot[0], spot[1], spot[2])
    console.log('Companion Hub: ' + companionHubName(e) + ' came into the world in water at ' + x + ' ' + y + ' ' + z + ' -> dry land ' + spot.join(' '))
    companionHubEvent({ kind: 'dryOut', name: companionHubName(e), from: [x, y, z], to: spot })
  } catch (err) { console.log('Companion Hub dry-out failed: ' + err) }
})
`;
// v0.35.2: the script carries a stamp of its own text; it puts the stamp into the state file, so the hub can tell
// that the game runs an older script (installed but the game not restarted, or never updated).
export const RELAY_STAMP = crypto.createHash("sha1").update(RELAY_RAW).digest("hex").slice(0, 10);
export const RELAY_SCRIPT = RELAY_RAW.replace("__HUB_SCRIPT_STAMP__", RELAY_STAMP);

/** Switches the game scripts read while running (no game restart needed). `extra`: { following: [names], shot: number }. */
// v0.47.1 (12-05 17:12 the hands tick died on a null inside a list of the game config: Rhino's list wrapper cannot
// unwrap a null element and the error cannot be caught): no nulls in the file the game reads
export function cfgNoNulls(v) {
  if (Array.isArray(v)) return v.filter((x) => x !== null && x !== undefined && !(typeof x === "number" && !Number.isFinite(x))).map(cfgNoNulls);
  if (v && typeof v === "object") { const o = {}; for (const [k, x] of Object.entries(v)) if (x !== null && x !== undefined) o[k] = cfgNoNulls(x); return o; }
  return typeof v === "number" && !Number.isFinite(v) ? 0 : v;
}
export const LABELS_NAME = "companion_hub_labels.json";
const labelsWritten = new Map();
// Reuse the hub's parsed catalog without loading the whole file into the game's heap.
function catalogFreshUntil(dir) {
  try {
    const mtime = fs.statSync(path.join(dir,"kubejs",ITEMS_NAME)).mtimeMs;
    const until = mtime + 2 * 60 * 60_000;
    if (until <= Date.now() || mtime > Date.now()) return 0;
    for (const sub of ["mods","kubejs/server_scripts","kubejs/startup_scripts"]) {
      if (fs.statSync(path.join(dir,sub),{throwIfNoEntry:false})?.mtimeMs > mtime) return 0;
    }
    const cat = Catalog.forInstance(dir);
    return cat.loaded && cat.recipes.size ? until : 0;
  } catch { return 0; }
}
export function writeGameCfg(instanceDir, config, extra = {}) {
  try {
    if (!instanceDir || !fs.existsSync(path.join(instanceDir, "kubejs", "server_scripts", RELAY_NAME))) return false;
    const mc = config.game.minecraft;
    const file = path.join(instanceDir, "kubejs", CFG_NAME);
    // v0.58.0: the sign words for the chest groups (static; written when missing or changed)
    try {
      const lf = path.join(instanceDir, "kubejs", LABELS_NAME), lt = JSON.stringify(labelsFile());
      if (labelsWritten.get(lf) !== lt) { let old = ""; try { old = fs.readFileSync(lf, "utf8"); } catch {} if (old !== lt) fs.writeFileSync(lf, lt); labelsWritten.set(lf, lt); }
    } catch {}
    const text = JSON.stringify(cfgNoNulls({
      evRead: Number(extra.evRead) || 0,
      clearLeaves: mc.clearLeaves !== false,
      senses: mc.senses !== false,
      followBoost: mc.followBoost !== false,
      followTeleport: mc.allowTeleport === false ? 0 : Math.max(0, Number(mc.followTeleport ?? 48) || 0),
      wander: mc.wander !== false,
      autoEquip: mc.autoEquip !== false,
      backpacks: mc.backpacks !== false,   // v0.52.0
      farmGuard: mc.farmGuard !== false,   // v0.53.0
      botSkills: mc.botSkills !== false,
      packSkills: Boolean(extra.packSkills),
      caveMining: mc.stairsHand!==false,
      caveMax: Math.max(0,Math.min(20,Math.floor(Number(mc.caveMax ?? 2) || 0))),   // v0.94.3 (0 = any number)
      caveParty: extra.caveParty || [],
      sunStorage: extra.packSkills ? (extra.sunStorage || []) : [],
      sunGeneral: extra.packSkills ? (extra.sunGeneral || []) : [],
      chestHomes: extra.chestHomes || {},
      chestLabels: extra.chestLabels || {},
      sunDeposit: extra.packSkills ? (extra.sunDeposit || extra.sunStorage || []) : [],
      sunBase: extra.sunBase || [],
      butterfly: extra.butterfly || [],
      sunReserve: Math.max(0,Math.min(9999,Math.floor(Number(mc.sunlitReserve ?? 1)))),
      sunPantry: Boolean(extra.packSkills && mc.sunlitPantry!==false && mc.chestHand!==false),
      sunStock: Boolean(extra.packSkills && mc.sunlitStock!==false),
      sunStore: Boolean(extra.packSkills && mc.sunlitStore!==false && mc.chestHand!==false),
      sunReturn: Boolean(extra.packSkills && mc.sunlitReturn!==false && mc.chestHand!==false),
      sunSmelt: Boolean(extra.packSkills && mc.smeltGo!==false && mc.sunlitSmelt!==false),
      sunShip: Boolean(extra.packSkills && mc.sunlitHelp!==false && mc.sunlitShip===true && mc.shipHand!==false),
      sunlitSurvey: Boolean(extra.packSkills && mc.sunlitHelp!==false && (mc.farmHand!==false || mc.hubFishing!==false)),
      deathFetch: mc.deathFetch !== false,
      giveRange: Math.max(2, Number(mc.giveRange ?? 6) || 6),
      buildSpeed: Math.max(1, Math.min(8, Number(mc.buildSpeed ?? 2) || 2)),
      allowTeleport: mc.allowTeleport !== false,
      giveTeleport: mc.allowTeleport === false ? 0 : Math.max(0, Number(mc.giveTeleport ?? 64) || 0),
      following: (extra.following || []).map((n) => String(n).toLowerCase()),
      followDistance: Math.max(0, Math.min(10, Number(mc.followDistance ?? 4) || 0)),
      company: extra.company || {},
      tripNames: extra.trip?.names || [],     // v0.172.0: who crosses with the player (empty = whoever follows)
      tripPicked: extra.trip?.picked || [],
      companyUntil: Object.keys(extra.company || {}).length ? Math.floor(Date.now()/5000)*5000+30000 : 0,
      companyPickup: mc.followLively!==false && mc.grabHand!==false && Number(mc.alongGatherMin ?? 4)>0,
      followTo: Object.fromEntries(Object.entries(extra.followTo || {}).map(([k, v]) => [String(k).toLowerCase(), String(v)])),
      restUntil: extra.restUntil || {},
      workStops: extra.workStops || [],
      roles: extra.roles || {},
      freeActivities: mc.freeActivities !== false,
      peerDeals: mc.peerDeals !== false && mc.pocketGive !== false,
      peerLoans: mc.peerLoans !== false,
      ownGarden: mc.ownGarden === true,
      ownPath: mc.ownPath === true,
      roam: (extra.roam || []).map((n) => String(n).toLowerCase()),
      regenSec: mc.companionRegen === false || extra.modHunger ? 0 : Math.max(1, Math.min(60, Number(mc.regenSec ?? 4) || 4)),
      autoEatHp: mc.companionAutoEat === false || extra.modHunger ? 0 : Math.max(1, Math.min(19, Number(mc.autoEatHp ?? 8) || 8)),
      placeFurnace: mc.placeFurnace !== false,
      allowBuild: mc.allowBuild !== false,
      fenceGuard: mc.fenceGuard !== false,
      catalog: mc.itemCatalog !== false,
      catalogFreshUntil: mc.itemCatalog !== false ? catalogFreshUntil(instanceDir) : 0,
      machineHand: mc.machineHand !== false,
      // v0.28: body life
      lookAtPlayer: mc.lookAtPlayer !== false,
      // v0.49.0: structures around the player (for the followers) and crouch signals (follow / stop following)
      structures: mc.followLively !== false && mc.alongStructures !== false,
      campfire: mc.campfire !== false,       // v0.50.0
      buildVisit: mc.buildVisit !== false || mc.story !== false,   // the chronicle notes it too; the visit itself is decided in moments.onBuilt   // v0.50.0
      sneakFollow: mc.sneakFollow !== false,
      protectMobs: (extra.protectMobs || []).map(String),   // v0.50.2: livestock / pets by type (never hurt, never chased)
      idleQuirks: mc.idleQuirks !== false,
      quirkRate: Math.max(0.3, Math.min(3, Number(mc.quirkRate ?? 1) || 1)),
      perchWait: mc.perchWait !== false,
      softLanding: mc.softLanding !== false,
      // v0.31: gates, base chests, pets
      gateHand: mc.gateHand !== false,
      baseChests: mc.baseChests !== false,
      sortByKind: mc.sortByKind !== false,
      // v0.44: chat tidy (startup script)
      chatTidy: mc.chatTidy !== false,
      chatProgress: mc.chatShowProgress ? "gray" : "hide",
      chatDedupeSec: Math.max(0, Math.min(300, Number(mc.chatDedupeSec ?? 20) || 0)),
      chatErrorsToBar: mc.chatErrorsToBar !== false,
      companionArmorWear: mc.companionArmorWear !== false,   // v0.45 (startup script)
      modFishing: mc.modFishing === true,                   // v0.45: the mod's fishing bobber crashes the client
      companionMending: mc.companionMending !== false,       // v0.45
      protectPets: mc.protectPets !== false,
      // v0.32: guard reflex, plan progress line
      guard: mc.guard !== false,
      guardRange: Math.max(4, Math.min(48, Number(mc.guardRange ?? 16) || 16)),
      progressBar: mc.progressBar !== false,
      // v0.33: experience and enchanting
      companionXp: mc.companionXp !== false,
      gearTidy: mc.gearTidy !== false,
      baseGuard: mc.baseGuard !== false,
      dimFollow: mc.dimFollow !== false,
      dismissRespect: mc.dismissRespect !== false,
      lavaGuard: mc.lavaGuard !== false,
      fireResist: String(mc.fireResist || "off"),
      softWalk: mc.softWalk !== false,
      dryOut: mc.dryOut !== false,
      keepSpots: mc.keepSpots !== false,
      swim: mc.swim !== false,
      waterOut: mc.waterOut !== false,
      waterStuckSec: Math.max(3, Math.min(120, Number(mc.waterStuckSec ?? 10) || 10)),   // v0.37.1
      drownSave: mc.drownSave !== false,   // v0.38.3
      underwaterSave: mc.underwaterSave !== false,   // v0.42
      unwall: mc.unwall !== false,                   // v0.42.1
      giveWorn: mc.giveWorn !== false,               // v0.42.3
      swimAssist: mc.swimAssist !== false,           // v0.42.4
      swimSpeed: Number(mc.swimSpeed) || 0.2,
      swimTo: Object.fromEntries(Object.entries(extra.swimTo || {}).map(([k, v]) => [String(k).toLowerCase(), (v || []).map((n) => (n === null ? null : Number(n)))])),
      villageGround: mc.villageGround !== false,     // v0.42
      wetFetch: mc.wetFetch !== false,
      enchantHand: mc.enchantHand !== false,
      // v0.36: looking after each other
      autoTorch: mc.autoTorch !== false,
      torchUnderOnly: mc.torchUnderOnly !== false,   // v0.57.4
      feedPlayer: mc.feedPlayer !== false,
      supplyTorch: mc.supplyTorch !== false,
      grabAlong: !extra.packSkills && mc.grabAlong === true && mc.grabHand !== false,
      grabLeash: Math.max(12, Math.min(96, Number(mc.grabLeash ?? 40) || 40)),
      ownChests: (extra.ownChests || []).map((c) => [Math.floor(c[0]), Math.floor(c[1]), Math.floor(c[2]), String(c[3])]),
      freeChests: (extra.freeChests || []).map((c) => [Math.floor(c[0]), Math.floor(c[1]), Math.floor(c[2])]),
      nameColors: Object.fromEntries(Object.entries(extra.nameColors || {}).filter(([, v]) => /^§[0-9a-f]$/.test(String(v))).map(([k, v]) => [String(k).toLowerCase(), String(v)])),
      progress: String(extra.progress || "").slice(0, 400),   // v0.66.1: was 160 - five companions did not fit
      // v0.29: full pockets
      pocketTidy: mc.pocketTidy !== false,
      fullFix: mc.fullFix !== false,
      clearStore: mc.clearStore !== false,     // v0.55.0: a clear puts its gains away when the pockets are full
      blockFx: mc.blockFx !== false,           // v0.55.0: arm swing + break sound / crumbs for the hub's block work
      fallingTrees: mc.fallingTrees !== false, // v0.55.0: a felled tree falls over (Falling Trees mod, when the pack has it)
      typingBubble: mc.typingBubble !== false, // v0.55.0: a typing sign while its answer is written
      typingWhere: ["chat", "head"].includes(mc.typingWhere) ? mc.typingWhere : "chat",   // v0.55.1: above the chat box (default) or over the head
      typing: (extra.typing || []).map((n) => String(n).toLowerCase()).slice(0, 12),
      resMap: mc.resMap !== false,     // v0.38: the resource map scan
      tradeHand: mc.tradeHand !== false,   // v0.41: villager list + trading
      swimBoost: mc.swimBoost !== false,   // v0.41.1: Dolphin's Grace in water
      scaffoldCleanup: mc.scaffoldCleanup !== false,   // v0.38.2
      pathGuard: mc.pathGuard !== false,   // v0.57.2
      ownNotice: mc.ownNotice !== false,   // v0.59.3: the player at a companion's own chest
      nameReact: mc.nameReact !== false || mc.story !== false,   // v0.95.6: the player names an animal with a name tag
      lingerReact: mc.lingerReact !== false,   // v0.163.0: the player hanging about right in front of a companion
      pokeReact: mc.pokeReact !== false,   // v0.58.0: a companion the player hits turns round (and says something)
      hitBackHits: Math.max(1, Math.min(20, Math.round(Number(mc.hitBackHits ?? 3)) || 3)), hitBackStrikes: Math.max(0, Math.min(10, Math.round(Number(mc.hitBackStrikes ?? 2)) || 0)),   // v0.94.7
      preferStocked: mc.preferStocked !== false,
      chestSigns: mc.chestSigns !== false, // v0.58.0
      quests: mc.quests !== false,         // v0.59.0: read the FTB Quests book (open quests, progress, rewards): chest signs as the player's own groups (sorting, putting away)
      chatCommands: mc.chatCommands !== false,
      matchNames: (extra.matchNames || []).join(","),
      chatPlaces: (extra.chatPlaces || []).join("\n"), chatWorks: (extra.chatWorks || []).join("\n"), chatUndone: (extra.chatUndone || []).join("\n"),   // v0.174.0: names for the chat preview
      countKills: Boolean(extra.countKills),   // v0.58.0: a hunting contest is on
      builtGuard: mc.builtGuard !== false,             // v0.38.2   // v0.37: full pockets and no junk -> a chest close by / one made from planks
      junk: String(mc.junkItems ?? "").split(/[\s,]+/).map((t) => t.trim().toLowerCase().replace(/^minecraft:/, "")).filter(Boolean),
      keepBuild: Math.max(0, Math.min(256, Number(mc.keepBuildBlocks ?? 64) || 0)),
      jobItems: Object.fromEntries(Object.entries(extra.jobItems || {}).map(([k, v]) => [String(k).toLowerCase(), (v || []).map(String)])),
      vibes: Object.fromEntries(Object.entries(extra.vibes || {}).map(([k, v]) => [String(k).toLowerCase(), String(v)])),
      climb: Object.fromEntries(Object.entries(extra.climb || {}).map(([k, v]) => [String(k).toLowerCase(), Number(v) || 0])),
      ...(extra.skins ? { skins: extra.skins } : {}),
      // v0.23: protected places (the base) and character ids (to summon a companion that is out of the loaded area)
      protect: mc.protectPlaces === false ? [] : (extra.protect || []).map((z) => ({ home: z.home || "", x: Math.floor(z.x), y: Math.floor(z.y), z: Math.floor(z.z), r: Math.max(2, Math.min(16, Number(z.r) || 10)), dim: String(z.dim || "") })),
      arriving: (extra.arriving || []).map(String),   // v0.94.0
      charIds: Object.fromEntries(Object.entries(extra.charIds || {}).map(([k, v]) => [String(k).toLowerCase(), String(v)])),
      acts: (extra.acts || []).slice(-6),
      shot: Number(extra.shot) || 0,
    }));
    if (!same(file, text)) fs.writeFileSync(file, text, "utf8");
    return true;
  } catch { return false; }
}

function runningStamp(instanceDir) {
  const st = readGameState(instanceDir, 30_000);
  if (!st) return "";
  return typeof st.script === "string" ? st.script : "old";
}
function same(file, text) { try { return fs.readFileSync(file, "utf8") === text; } catch { return false; } }

// v0.56.0: KubeJS put in but the game not started yet (no kubejs folder so far) still counts: the hub makes the folders
function kubeJar(instanceDir) { try { return fs.readdirSync(path.join(instanceDir, "mods")).some((f) => /^kubejs-.*\.jar$/i.test(f)); } catch { return false; } }
export function hasChatScript(instanceDir, relay = false) {
  return Boolean(instanceDir && fs.existsSync(path.join(instanceDir, "kubejs", relay ? "server_scripts" : "client_scripts", relay ? RELAY_NAME : SCRIPT_NAME)));
}
export function chatStatus(instanceDir) {
  if (!instanceDir) return { instance: "", hasKubeJS: false, installed: false, current: false };
  const kube = path.join(instanceDir, "kubejs");
  const relay = path.join(kube, "server_scripts", RELAY_NAME);
  const bundle = Object.entries(connectionScripts());
  const installed = bundle.some(([file]) => fs.existsSync(path.join(instanceDir, file)));
  return {
    instance: instanceDir,
    hasKubeJS: fs.existsSync(path.join(kube, "client_scripts")) || kubeJar(instanceDir),
    installed,
    relay: fs.existsSync(relay),
    current: installed && bundle.every(([file, text]) => same(path.join(instanceDir, file), text)),
    // v0.35.2: the script the running game reports (state file of the last 30 s): "" = no game running / too old to say
    running: runningStamp(instanceDir),
    stamp: RELAY_STAMP,
  };
}

export function connectionScripts() {
  return {
    ["kubejs/client_scripts/" + SCRIPT_NAME]: CHAT_SCRIPT,
    ["kubejs/server_scripts/" + RELAY_NAME]: RELAY_SCRIPT,
    ["kubejs/startup_scripts/" + TIDY_NAME]: TIDY_SCRIPT,
    ["kubejs/startup_scripts/" + WEAR_NAME]: WEAR_SCRIPT,
  };
}
export function installChat(instanceDir) {
  const st = chatStatus(instanceDir);
  if (!st.instance) throw new Error("게임 폴더를 찾지 못했어요. '읽을 게임'을 먼저 골라 주세요.");
  if (!st.hasKubeJS) throw new Error("이 게임(인스턴스)에는 KubeJS 모드가 없어서 이 방법을 쓸 수 없어요.");
  const kube = path.join(instanceDir, "kubejs");
  for (const [file, text] of Object.entries(connectionScripts())) {
    const target = path.join(instanceDir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (!same(target, text)) fs.writeFileSync(target, text, "utf8");
  }
  if (!fs.existsSync(path.join(kube, OUT_NAME))) writeChatLines(instanceDir, []);
  return chatStatus(instanceDir);
}

export function removeChat(instanceDir) {
  if (!instanceDir) return chatStatus(instanceDir);
  fs.rmSync(path.join(instanceDir, "kubejs", "client_scripts", SCRIPT_NAME), { force: true });
  fs.rmSync(path.join(instanceDir, "kubejs", "server_scripts", RELAY_NAME), { force: true });
  fs.rmSync(path.join(instanceDir, "kubejs", "startup_scripts", TIDY_NAME), { force: true });
  fs.rmSync(path.join(instanceDir, "kubejs", "startup_scripts", WEAR_NAME), { force: true });
  fs.rmSync(path.join(instanceDir, "kubejs", OUT_NAME), { force: true });
  fs.rmSync(path.join(instanceDir, "kubejs", STATE_NAME), { force: true });
  fs.rmSync(path.join(instanceDir, "kubejs", IN_NAME), { force: true });
  fs.rmSync(path.join(instanceDir, "kubejs", CFG_NAME), { force: true });
  fs.rmSync(path.join(instanceDir, "kubejs", EV_NAME), { force: true });
  fs.rmSync(path.join(instanceDir, "kubejs", ITEMS_NAME), { force: true });
  return chatStatus(instanceDir);
}

export const NAME_PALETTE = ["§b", "§a", "§e", "§d", "§6", "§9", "§3", "§2", "§5", "§c"];
export function nameColors(characters = []) {
  const out = {};
  characters.forEach((c, i) => { if (c?.name) out[String(c.name).toLowerCase()] = NAME_PALETTE[i % NAME_PALETTE.length]; });
  return out;
}
/** lines: [{id, who, text}] -> file the script reads. */
export function writeChatLines(instanceDir, lines, colors = {}) {
  const out = { lines: lines.map((l) => ({ id: l.id, text: l.system ? String(l.text) : `§8${CHAT_PREFIX.trim()}§r ${colors[String(l.who || "").toLowerCase()] || "§b"}${l.who}§r: ${l.text}` })) };
  try { fs.writeFileSync(path.join(instanceDir, "kubejs", OUT_NAME), JSON.stringify(out), "utf8"); } catch { /* game may hold the file for a moment */ }
}

// ---------- mod link (Player2 port file) ----------
export function p2Dir() {
  if (process.env.HUB_P2_DIR) return process.env.HUB_P2_DIR;
  return process.env.APPDATA ? path.join(process.env.APPDATA, "game.player2.client") : "";
}
const portFile = () => path.join(p2Dir(), "api.port");
const backupFile = () => path.join(p2Dir(), "api.port.before-companion-hub");

export function modStatus(port) {
  const dir = p2Dir();
  if (!dir) return { available: false, linked: false, file: "", other: "" };
  let current = "";
  try { current = fs.readFileSync(portFile(), "utf8").trim(); } catch {}
  return { available: true, linked: current === String(port), file: portFile(), other: current && current !== String(port) ? current : "" };
}

export function linkMod(port) {
  const st = modStatus(port);
  if (!st.available) throw new Error("이 PC에서는 모드 연결 파일 위치(APPDATA)를 찾지 못했어요.");
  if (st.linked) return st;
  fs.mkdirSync(p2Dir(), { recursive: true });
  if (st.other && !fs.existsSync(backupFile())) fs.writeFileSync(backupFile(), st.other, "utf8"); // keep the Player2 app's own value
  fs.writeFileSync(portFile(), String(port), "utf8");
  return modStatus(port);
}

export function unlinkMod(port) {
  const st = modStatus(port);
  if (!st.available || !st.linked) return st;
  if (fs.existsSync(backupFile())) { fs.copyFileSync(backupFile(), portFile()); fs.rmSync(backupFile(), { force: true }); }
  else fs.rmSync(portFile(), { force: true });
  return modStatus(port);
}

// ---------- small stand-ins for Player2 services ----------
/** Free local "embedding": hashed character n-grams, unit length, as base64 float32 (OpenAI base64 format). */
export function pseudoEmbedding(text, dim = 1536) {
  const v = new Float32Array(dim);
  const s = String(text || "").toLowerCase();
  for (let n = 2; n <= 3; n++) {
    for (let i = 0; i + n <= s.length; i++) {
      let h = 2166136261;
      for (let k = 0; k < n; k++) h = Math.imul(h ^ s.charCodeAt(i + k), 16777619);
      v[(h >>> 0) % dim] += h & 1 ? 1 : -1;
    }
  }
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < dim; i++) v[i] /= norm;
  return Buffer.from(v.buffer).toString("base64");
}

/** 0.1 s of silence as WAV (the mod wants some audio back; the real voice plays from the hub). */
export function silentWavBase64() {
  const rate = 8000, n = 800, buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write("WAVEfmt ", 8); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write("data", 36); buf.writeUInt32LE(n * 2, 40);
  return buf.toString("base64");
}

/** Latest player state from the game script, or null when missing / older than maxAgeMs. */
export function readGameState(instanceDir, maxAgeMs = 30_000) {
  try {
    const file = path.join(instanceDir, "kubejs", STATE_NAME);
    if (Date.now() - fs.statSync(file).mtimeMs > maxAgeMs) return null;
    const s = JSON.parse(fs.readFileSync(file, "utf8"));
    return s && typeof s === "object" ? s : null;
  } catch { return null; }
}

/** lines: [{id, text}] the game script hands to the companions as player chat; ops: [{id, op, ...}] things the script does (teleport, give, fetch, info). */
export function writeModInbox(instanceDir, lines, ops = []) {
  const file = path.join(instanceDir, "kubejs", IN_NAME);
  const tmp = file + "." + process.pid + ".tmp";
  try {
    // Rhino can throw while iterating a Java JSON map containing a null optional field (solo explore).
    fs.writeFileSync(tmp, JSON.stringify({ lines, ops }, (key,value) => value === null ? undefined : value), "utf8");
    for (let i = 0; ; i++) {
      try { fs.renameSync(tmp, file); return true; }
      catch (e) { if (i >= 7 || !/^(EPERM|EACCES|EBUSY)$/.test(e.code)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15); }
    }
  } catch { try { fs.unlinkSync(tmp); } catch {} return false; }
}

/** What the game script reported (deaths, hand-overs, fetches, armor put on): [{id, kind, ...}], oldest first. */
export function readGameEvents(instanceDir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(instanceDir, "kubejs", EV_NAME), "utf8"));
    return Array.isArray(j?.events) ? j.events.filter((e) => e && Number.isFinite(Number(e.id))) : [];
  } catch { return []; }
}

// ---------- the mod's own settings files (edited from the hub) ----------
const WOODS = ["oak", "spruce", "birch", "jungle", "acacia", "dark_oak", "mangrove", "cherry", "bamboo", "crimson", "warped"];
const COLORS = ["white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray", "light_gray", "cyan", "purple", "blue", "brown", "green", "red", "black"];
/** v0.23: blocks the path-finder never breaks (the mod's default four plus doors, gates, beds, glass and work blocks). */
export const AVOID_BREAKING = [
  "crafting_table", "furnace", "blast_furnace", "smoker", "chest", "trapped_chest", "barrel", "ender_chest", "enchanting_table", "bookshelf", "anvil",
  ...WOODS.map((w) => `${w}_door`), ...WOODS.map((w) => `${w}_fence_gate`), ...WOODS.map((w) => `${w}_trapdoor`),
  ...COLORS.map((c) => `${c}_bed`), "glass", "glass_pane",
  "farmland",
].map((id) => `minecraft:${id}`).join(",");
export const MOD_SETTINGS = [
  { file: "server_player2.json", key: "callByNameChat", type: "bool", label: "이름을 부른 채팅에만 반응", note: "켜면 채팅에 캐릭터 이름이 있어야 들어요. 끄는 걸 권해요." },
  { file: "server_player2.json", key: "ragTopK", type: "num", label: "모드가 요청에 넣는 명령 설명 수", note: "v0.36.3부터 허브가 명령 설명을 이름만 남기고 자기 명령 목록을 써서, 많을 필요가 없어요. 몸 모드는 요청 하나를 약 2만 5천 자로 자르는데 명령 설명이 길수록 대화 기록이 더 많이 잘려요 → 8~12 추천 (게임을 끈 상태에서)." },
  { file: "server_player2.json", key: "ragFallbackToFullList", type: "bool", label: "명령을 못 고르면 전체 명령 설명을 넣기", note: "켜져 있으면 내 말과 맞는 명령을 못 찾을 때마다 명령 23개 설명 전부(약 2만 3천 자)를 넣어서 대화 기록이 잘려요. 끄는 걸 권해요 (허브가 명령 목록을 따로 줘요)." },
  { file: "server_player2.json", key: "maxSpawnedCompanionsPerPlayer", type: "num", label: "한 번에 소환할 수 있는 캐릭터 수" },
  { file: "server_player2.json", key: "enableGraphRagMemory", type: "bool", label: "모드 자체 기억", note: "모드가 대화를 따로 정리해 기억해요. 그만큼 모델 호출이 늘어요." },
  { file: "server_player2.json", key: "enableCompanionMood", type: "bool", label: "모드 자체 기분 시스템" },
  { file: "server_player2.json", key: "chatCompletionMaxOutputTokens", type: "num", label: "모드가 요청하는 최대 출력 토큰" },
  { file: "playerengine_settings.json", key: "enableAgenticPlanner", type: "bool", label: "여러 단계 계획 (실험)", note: "한 번의 지시를 여러 단계로 나눠 이어서 해요." },
  { file: "playerengine_settings.json", key: "agenticPlannerMaxSteps", type: "num", label: "계획 최대 단계 수" },
  { file: "playerengine_settings.json", key: "mobDefense", type: "bool", label: "몹에게서 스스로 방어" },
  { file: "playerengine_settings.json", key: "autoEat", type: "bool", label: "알아서 먹기" },
  { file: "playerengine_settings.json", key: "hungerEnabled", type: "bool", label: "동료 배고픔 (모드 자체)", note: "꺼져 있으면 동료의 배고픔이 안 닳는 대신 모드가 체력도 안 채워요. 그동안은 허브가 체력을 채우고 먹게 해 줘요 (마인크래프트 설정의 '이동과 전투' → 싸움과 체력). 켜면 진짜 플레이어처럼 배고파지고, 배가 부를 때 체력이 차고, 스스로 음식을 먹어요 (음식이 없으면 굶어요)." },
  { file: "playerengine_settings.json", key: "collectPickaxeFirst", type: "bool", label: "채굴 전에 곡괭이부터 마련" },
  { file: "playerengine_settings.json", key: "enableLookAtOwnerIdle", type: "bool", label: "한가할 때 나를 바라보기" },
  { file: "playerengine_settings.json", key: "mineBlockRadius", type: "num", label: "채굴: 블록을 찾는 반경 (블록)", note: "'돌 캐줘' 같은 채굴 명령이 이 거리 안에서만 대상을 찾아요. 기본 32. 멀리 가 버리면 12~16으로 줄여 보세요. 너무 작으면 '범위 안에 없음'으로 끝나요." },
  { file: "playerengine_settings.json", key: "mineBlockTimeoutSeconds", type: "num", label: "채굴: 포기까지 시간 (초)", note: "기본 120. 이 시간 안에 못 캐면 'timed out' 메시지가 떠요." },
  { file: "playerengine_settings.json", key: "resourceMineRange", type: "num", label: "재료 수집: 찾으러 가는 최대 거리 (블록)", note: "나무·재료를 구하러 갈 때의 범위예요. 기본 100. 눈앞에서 사라지는 게 싫으면 40~50으로." },
  { file: "playerengine_settings.json", key: "agenticMaxTravelRadius", type: "num", label: "여러 단계 계획: 최대 이동 거리 (블록)", note: "기본 96." },
  { file: "settings.txt", key: "blockBreakAdditionalPenalty", type: "num", def: 2, label: "길찾기: 블록을 부수고 지나갈 때의 추가 비용", note: "기본 2. 높일수록 벽을 뚫는 대신 뚫려 있는 길(동굴, 통로)로 돌아가요. 8~12 권장. 너무 높으면 조금만 파면 되는 곳도 멀리 돌아가요." },
  { file: "settings.txt", key: "allowSprint", type: "bool", def: true, label: "길찾기: 달리기 허용" },
  { file: "settings.txt", key: "allowParkour", type: "bool", def: false, label: "길찾기: 한 칸 틈 뛰어넘기 허용", note: "기본 꺼짐. 켜면 빠르지만 떨어질 수 있어요." },
  // v0.23 (2026-11-22 run: shafts dug straight down, the base floor dug up, a door broken)
  { file: "settings.txt", key: "allowDownward", type: "bool", def: true, label: "길찾기: 바로 아래로 파 내려가기 허용", note: "끄면 아래로 갈 때 계단처럼 파 내려가요 (수직 구멍이 안 생겨서 빠질 일이 없어요). 끄는 걸 권해요." },
  { file: "settings.txt", key: "respectStructuresBreakPenalty", type: "num", def: 500, label: "길찾기: 플레이어가 놓은 블록을 부술 때의 비용", note: "기본 500 (그래도 가끔 부숴요). 999999로 하면 내가 지은 벽·문·바닥을 길을 내려고 부수지 않아요." },
  { file: "settings.txt", key: "blocksToAvoidBreaking", type: "bool", def: false, on: AVOID_BREAKING, label: "길찾기: 문·침대·상자·화로·유리는 절대 안 부수기", note: "켜면 이 블록들은 길을 내려고 부수지 않아요 (문은 열고 지나가요)." },
  { file: "playerengine_settings.json", key: "showTaskChains", type: "bool", label: "작업 진행 메시지 표시", note: "모드가 채팅에 띄우는 진행 안내예요 (정확히 어떤 줄이 사라지는지는 확인 못 했어요)." },
];

const LINE_FILE = "settings.txt";   // the pathfinder's own file: one "name value" per line, only non-default values
function readLines(full) {
  const map = {};
  try {
    for (const line of fs.readFileSync(full, "utf8").split(/\r?\n/)) {
      const m = /^([^ #/][^ ]*) +(.+)$/.exec(line.trim());
      if (m) map[m[1]] = m[2].trim();
    }
  } catch {}
  return map;
}

// PlayerEngine may rewrite its JSON on exit. Only restore an explicit selection for this instance.
export function syncCommandFallback(store,dir,selection) {
  if (!dir || !store?.read) return;
  const file="command-preferences.json", key=path.resolve(dir);
  const prefs=store.read(file,{});
  if (typeof selection==="boolean" && prefs[key]!==selection) {
    prefs[key]=selection;
    store.write(file,prefs);
  }
  if (typeof prefs[key]!=="boolean") return;
  const ms=readModSettings(dir);
  if (typeof ms.values.ragFallbackToFullList==="boolean" && ms.values.ragFallbackToFullList!==prefs[key])
    writeModSettings(dir,{ragFallbackToFullList:prefs[key]});
  return prefs[key];
}

export function readModSettings(instanceDir) {
  const dir = instanceDir ? path.join(instanceDir, "playerengine") : "";
  if (!dir || !fs.existsSync(dir)) return { available: false, values: {}, fields: MOD_SETTINGS };
  const cache = {}, values = {};
  const lines = readLines(path.join(dir, LINE_FILE));
  for (const f of MOD_SETTINGS) {
    if (f.file === LINE_FILE) {
      if (f.on) { values[f.key] = f.key in lines && lines[f.key].includes("_door"); continue; }   // a list switched on / off as a whole
      values[f.key] = f.key in lines ? (f.type === "bool" ? lines[f.key] === "true" : Number(lines[f.key])) : f.def; continue;
    }
    if (!(f.file in cache)) { try { cache[f.file] = JSON.parse(fs.readFileSync(path.join(dir, f.file), "utf8")); } catch { cache[f.file] = null; } }
    if (cache[f.file] && f.key in cache[f.file]) values[f.key] = cache[f.file][f.key];
  }
  return { available: true, dir, values, fields: MOD_SETTINGS.filter((f) => f.key in values) };
}

/** Change only known keys, keep everything else; a backup of each file is made once per day. */
export function writeModSettings(instanceDir, changes) {
  const cur = readModSettings(instanceDir);
  if (!cur.available) throw new Error("이 게임에서 모드 설정 폴더(playerengine)를 찾지 못했어요. 모드를 넣고 게임을 한 번 실행해 주세요.");
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  for (const file of new Set(MOD_SETTINGS.map((f) => f.file))) {
    const full = path.join(cur.dir, file);
    if (file === LINE_FILE) {
      const lines = readLines(full);
      let changed = false;
      for (const f of MOD_SETTINGS) {
        if (f.file !== file || !(f.key in changes)) continue;
        const v = f.type === "bool" ? Boolean(changes[f.key]) : Number(changes[f.key]);
        if (f.type === "num" && !Number.isFinite(v)) continue;
        if (f.on) {
          if (v && lines[f.key] !== f.on) { lines[f.key] = f.on; changed = true; }
          else if (!v && f.key in lines) { delete lines[f.key]; changed = true; }
          continue;
        }
        const text = f.type === "bool" ? String(v) : Number.isInteger(v) ? v.toFixed(1) : String(v);
        if (v === f.def) { if (f.key in lines) { delete lines[f.key]; changed = true; } }
        else if (lines[f.key] !== text) { lines[f.key] = text; changed = true; }
      }
      if (!changed) continue;
      const bak = `${full}.bak-${day}`;
      if (fs.existsSync(full) && !fs.existsSync(bak)) fs.copyFileSync(full, bak);
      fs.writeFileSync(full, Object.entries(lines).map(([k, v]) => `${k} ${v}`).join("\n") + (Object.keys(lines).length ? "\n" : ""), "utf8");
      continue;
    }
    let data; try { data = JSON.parse(fs.readFileSync(full, "utf8")); } catch { continue; }
    let changed = false;
    for (const f of MOD_SETTINGS) {
      if (f.file !== file || !(f.key in changes) || !(f.key in data)) continue;
      const v = f.type === "bool" ? Boolean(changes[f.key]) : Number(changes[f.key]);
      if (f.type === "num" && !Number.isFinite(v)) continue;
      if (data[f.key] !== v) { data[f.key] = v; changed = true; }
    }
    if (!changed) continue;
    const bak = `${full}.bak-${day}`;
    if (!fs.existsSync(bak)) fs.copyFileSync(full, bak);
    fs.writeFileSync(full, JSON.stringify(data, null, 2), "utf8");
  }
  return readModSettings(instanceDir);
}
